package store

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// Feedback is what the user says about a proposal. It is the only user-written
// data of the system and deliberately lives beside the event log: the log stays
// a record of what agents reported, and a comment can neither open a run nor
// move projectPosition.

const (
	ReviewPending          = "pending"
	ReviewChangesRequested = "changes_requested"
	ReviewAccepted         = "accepted"
	ReviewRejected         = "rejected"

	ThreadOpen      = "open"
	ThreadAddressed = "addressed"
	ThreadResolved  = "resolved"

	AuthorUser  = "user"
	AuthorAgent = "agent"

	maxFeedbackBody       = 4000
	maxProposalThreads    = 500
	maxMessagesPerThread  = 100
	maxIdentifierRunes    = 128
	feedbackConflictError = "client_event_id_conflict"
)

// FeedbackAnchor points at any part of a proposal by stable ID. Which fields are
// set depends on Type; see the contract.
type FeedbackAnchor struct {
	Type       string `json:"type"`
	ID         string `json:"id,omitempty"`
	DiagramID  string `json:"diagramId,omitempty"`
	ClassID    string `json:"classId,omitempty"`
	MemberID   string `json:"memberId,omitempty"`
	RelationID string `json:"relationId,omitempty"`
}

func (a FeedbackAnchor) valid() bool {
	given := [5]bool{a.ID != "", a.DiagramID != "", a.ClassID != "", a.MemberID != "", a.RelationID != ""}
	want, known := map[string][5]bool{
		"proposal":     {},
		"component":    {0: true},
		"relationship": {0: true},
		"diagram":      {1: true},
		"class":        {1: true, 2: true},
		"member":       {1: true, 2: true, 3: true},
		"relation":     {1: true, 4: true},
	}[a.Type]
	if !known || given != want {
		return false
	}
	for _, id := range []string{a.ID, a.DiagramID, a.ClassID, a.MemberID, a.RelationID} {
		if utf8.RuneCountInString(id) > maxIdentifierRunes {
			return false
		}
	}
	return true
}

// in reports whether the proposal still contains the anchored point.
func (a FeedbackAnchor) in(proposal Proposal, current, proposed modelGraph) bool {
	switch a.Type {
	case "proposal":
		return true
	case "component", "relationship":
		return current.has(a.Type, a.ID) || proposed.has(a.Type, a.ID)
	}
	for _, diagram := range proposal.Diagrams {
		if diagram.DiagramID != a.DiagramID {
			continue
		}
		if a.Type == "diagram" {
			return true
		}
		for _, relation := range diagram.Relations {
			if a.Type == "relation" && relation.RelationID == a.RelationID {
				return true
			}
		}
		for _, class := range diagram.Classes {
			if class.ClassID != a.ClassID {
				continue
			}
			if a.Type == "class" {
				return true
			}
			for _, members := range [][]ClassMember{class.Attributes, class.Methods} {
				for _, member := range members {
					if member.MemberID == a.MemberID {
						return true
					}
				}
			}
		}
	}
	return false
}

type ProposalThread struct {
	ProjectID        string `gorm:"primaryKey;type:text"`
	ThreadID         string `gorm:"primaryKey;type:uuid"`
	ProposalID       string `gorm:"type:text;not null;index:idx_proposal_threads_proposal"`
	Anchor           JSON   `gorm:"type:jsonb;not null"`
	ProposalRevision int64  `gorm:"not null"`
	Status           string `gorm:"type:text;not null"`
	Sequence         int64  `gorm:"not null"`
}

func (ProposalThread) TableName() string { return "proposal_threads" }

type ProposalMessage struct {
	ProjectID string    `gorm:"primaryKey;type:text"`
	MessageID string    `gorm:"primaryKey;type:uuid"`
	ThreadID  string    `gorm:"type:uuid;not null;index:idx_proposal_messages_thread"`
	Author    string    `gorm:"type:text;not null"`
	RunID     *string   `gorm:"type:text"`
	AgentID   *string   `gorm:"type:text"`
	Body      string    `gorm:"type:text;not null"`
	Sequence  int64     `gorm:"not null"`
	CreatedAt time.Time `gorm:"not null"`
}

func (ProposalMessage) TableName() string { return "proposal_messages" }

type ProposalReview struct {
	ProjectID        string  `gorm:"primaryKey;type:text" json:"-"`
	ReviewID         string  `gorm:"primaryKey;type:uuid" json:"reviewId"`
	ProposalID       string  `gorm:"type:text;not null;index:idx_proposal_reviews_proposal" json:"-"`
	Number           int64   `gorm:"not null" json:"number"`
	ProposalRevision int64   `gorm:"not null" json:"proposalRevision"`
	Decision         string  `gorm:"type:text;not null" json:"decision"`
	Note             *string `gorm:"type:text" json:"note"`
	// The agent that recorded a decision given in chat; nil for the cockpit.
	RunID     *string   `gorm:"type:text" json:"runId"`
	AgentID   *string   `gorm:"type:text" json:"agentId"`
	CreatedAt time.Time `gorm:"not null" json:"createdAt"`
}

func (ProposalReview) TableName() string { return "proposal_reviews" }

type FeedbackMessage struct {
	MessageID string    `json:"messageId"`
	Author    string    `json:"author"`
	RunID     *string   `json:"runId"`
	AgentID   *string   `json:"agentId"`
	Body      string    `json:"body"`
	CreatedAt time.Time `json:"createdAt"`
}

type FeedbackThread struct {
	ThreadID         string            `json:"threadId"`
	Anchor           FeedbackAnchor    `json:"anchor"`
	AnchorMissing    bool              `json:"anchorMissing"`
	ProposalRevision int64             `json:"proposalRevision"`
	Status           string            `json:"status"`
	Messages         []FeedbackMessage `json:"messages"`
}

type ProposalFeedback struct {
	ProjectID        string           `json:"projectId"`
	ProposalID       string           `json:"proposalId"`
	ProposalRevision int64            `json:"proposalRevision"`
	FeedbackRevision int64            `json:"feedbackRevision"`
	ReviewStatus     string           `json:"reviewStatus"`
	Reviews          []ProposalReview `json:"reviews"`
	Threads          []FeedbackThread `json:"threads"`

	// Counters for the MCP adapter; the REST body does not repeat the project head.
	ModelRevision   int64 `json:"-"`
	ProjectPosition int64 `json:"-"`
}

type ThreadRequest struct {
	ProposalID       string         `json:"proposalId"`
	ProposalRevision int64          `json:"proposalRevision"`
	ThreadID         string         `json:"threadId"`
	MessageID        string         `json:"messageId"`
	Anchor           FeedbackAnchor `json:"anchor"`
	Body             string         `json:"body"`
}

// MessageRequest carries a user answer, or an agent reply when AgentID is set.
type MessageRequest struct {
	ProposalID string `json:"proposalId"`
	ThreadID   string `json:"threadId"`
	MessageID  string `json:"messageId"`
	Body       string `json:"body"`

	RunID     string `json:"-"`
	AgentID   string `json:"-"`
	Addressed bool   `json:"-"`
}

type ThreadStatusRequest struct {
	ProposalID string `json:"proposalId"`
	ThreadID   string `json:"threadId"`
	Status     string `json:"status"`
}

// ReviewRequest carries a decision made in the cockpit, or one an agent relays
// from chat when AgentID is set.
type ReviewRequest struct {
	ProposalID       string  `json:"proposalId"`
	ProposalRevision int64   `json:"proposalRevision"`
	ReviewID         string  `json:"reviewId"`
	Decision         string  `json:"decision"`
	Note             *string `json:"note"`

	RunID   string `json:"-"`
	AgentID string `json:"-"`
}

func validBody(pointer, body string) error {
	if strings.TrimSpace(body) == "" || utf8.RuneCountInString(body) > maxFeedbackBody {
		return domainError("invalid_input", pointer, "expected 1–%d characters", maxFeedbackBody)
	}
	return nil
}

func validUUID(pointer string, id *string) error {
	parsed, err := uuid.Parse(*id)
	if err != nil {
		return domainError("invalid_input", pointer, "expected a UUID")
	}
	*id = parsed.String()
	return nil
}

// changeFeedback locks the proposal row, so feedback writes of one proposal are
// serial among themselves and against a new proposal revision. change reports
// whether it wrote anything; a recognised retry does not.
func (s *Store) changeFeedback(ctx context.Context, projectID, proposalID string, change func(tx *gorm.DB, proposal *ArchitectureProposal) (bool, error)) (ProposalFeedback, error) {
	var result ProposalFeedback
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var proposal ArchitectureProposal
		err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("project_id = ? AND proposal_id = ? AND NOT removed", projectID, proposalID).Take(&proposal).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return domainError("proposal_not_found", "/proposalId", "proposal %q does not exist", proposalID)
		}
		if err != nil {
			return err
		}
		proposal.FeedbackRevision++
		changed, err := change(tx, &proposal)
		if err != nil {
			return err
		}
		if changed {
			err = tx.Model(&ArchitectureProposal{}).Where("project_id = ? AND proposal_id = ?", projectID, proposalID).
				Updates(map[string]any{"feedback_revision": proposal.FeedbackRevision, "review_status": proposal.ReviewStatus, "review_number": proposal.ReviewNumber}).Error
			if err != nil {
				return err
			}
		}
		result, err = readFeedback(tx, projectID, proposalID)
		return err
	})
	return result, err
}

func (s *Store) CreateFeedbackThread(ctx context.Context, projectID string, request ThreadRequest) (ProposalFeedback, error) {
	for _, err := range []error{validUUID("/threadId", &request.ThreadID), validUUID("/messageId", &request.MessageID), validBody("/body", request.Body)} {
		if err != nil {
			return ProposalFeedback{}, err
		}
	}
	if !request.Anchor.valid() {
		return ProposalFeedback{}, domainError("invalid_input", "/anchor", "the anchor does not name one point of a proposal")
	}
	return s.changeFeedback(ctx, projectID, request.ProposalID, func(tx *gorm.DB, proposal *ArchitectureProposal) (bool, error) {
		var existing ProposalThread
		err := tx.Where("project_id = ? AND thread_id = ?", projectID, request.ThreadID).Take(&existing).Error
		if err == nil {
			var anchor FeedbackAnchor
			if err := json.Unmarshal(existing.Anchor, &anchor); err != nil {
				return false, err
			}
			if existing.ProposalID != request.ProposalID || existing.ProposalRevision != request.ProposalRevision || anchor != request.Anchor {
				return false, domainError(feedbackConflictError, "/threadId", "thread %s exists with different content", request.ThreadID)
			}
			return s.addMessage(tx, projectID, request.ThreadID, proposal.FeedbackRevision, FeedbackMessage{MessageID: request.MessageID, Author: AuthorUser, Body: request.Body})
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return false, err
		}
		// A comment written while the agent saved a new revision stays valid: it
		// keeps the revision the user saw, and reads report a vanished anchor.
		if request.ProposalRevision < 1 || request.ProposalRevision > proposal.Revision {
			return false, domainError("invalid_input", "/proposalRevision", "revision %d does not exist", request.ProposalRevision)
		}
		if request.ProposalRevision == proposal.Revision {
			present, err := anchorChecker(tx, *proposal)
			if err != nil {
				return false, err
			}
			if !present(request.Anchor) {
				return false, domainError("element_not_found", "/anchor", "the proposal has no such point")
			}
		}
		var count int64
		if err := tx.Model(&ProposalThread{}).Where("project_id = ? AND proposal_id = ?", projectID, request.ProposalID).Count(&count).Error; err != nil {
			return false, err
		}
		if count >= maxProposalThreads {
			return false, domainError("invalid_input", "/threadId", "a proposal holds at most %d threads", maxProposalThreads)
		}
		anchor, err := json.Marshal(request.Anchor)
		if err != nil {
			return false, err
		}
		thread := ProposalThread{ProjectID: projectID, ThreadID: request.ThreadID, ProposalID: request.ProposalID, Anchor: JSON(anchor), ProposalRevision: request.ProposalRevision, Status: ThreadOpen, Sequence: proposal.FeedbackRevision}
		if err := tx.Create(&thread).Error; err != nil {
			return false, err
		}
		return s.addMessage(tx, projectID, request.ThreadID, proposal.FeedbackRevision, FeedbackMessage{MessageID: request.MessageID, Author: AuthorUser, Body: request.Body})
	})
}

// AddFeedbackMessage answers in a thread. A user message hands it to the agent;
// an agent decides with Addressed whether the user is next.
func (s *Store) AddFeedbackMessage(ctx context.Context, projectID string, request MessageRequest) (ProposalFeedback, error) {
	for _, err := range []error{validUUID("/threadId", &request.ThreadID), validUUID("/messageId", &request.MessageID), validBody("/body", request.Body)} {
		if err != nil {
			return ProposalFeedback{}, err
		}
	}
	return s.changeFeedback(ctx, projectID, request.ProposalID, func(tx *gorm.DB, proposal *ArchitectureProposal) (bool, error) {
		message := FeedbackMessage{MessageID: request.MessageID, Author: AuthorUser, Body: request.Body}
		if request.AgentID != "" {
			if err := requireAgent(tx, projectID, request.RunID, request.AgentID); err != nil {
				return false, err
			}
			message.Author, message.RunID, message.AgentID = AuthorAgent, &request.RunID, &request.AgentID
		}
		thread, err := findThread(tx, projectID, request.ProposalID, request.ThreadID)
		if err != nil {
			return false, err
		}
		added, err := s.addMessage(tx, projectID, request.ThreadID, proposal.FeedbackRevision, message)
		if err != nil || !added {
			return false, err
		}
		status := ThreadOpen
		if request.Addressed {
			status = ThreadAddressed
		}
		return true, setThreadStatus(tx, thread, status)
	})
}

func (s *Store) SetFeedbackThreadStatus(ctx context.Context, projectID string, request ThreadStatusRequest) (ProposalFeedback, error) {
	if err := validUUID("/threadId", &request.ThreadID); err != nil {
		return ProposalFeedback{}, err
	}
	if request.Status != ThreadOpen && request.Status != ThreadResolved {
		return ProposalFeedback{}, domainError("invalid_input", "/status", "expected open or resolved")
	}
	return s.changeFeedback(ctx, projectID, request.ProposalID, func(tx *gorm.DB, _ *ArchitectureProposal) (bool, error) {
		thread, err := findThread(tx, projectID, request.ProposalID, request.ThreadID)
		if err != nil || thread.Status == request.Status {
			return false, err
		}
		return true, setThreadStatus(tx, thread, request.Status)
	})
}

// CreateProposalReview records the decision an agent waits for. It must name the
// current revision: nobody can decide on a version they have not seen.
func (s *Store) CreateProposalReview(ctx context.Context, projectID string, request ReviewRequest) (ProposalFeedback, error) {
	if err := validUUID("/reviewId", &request.ReviewID); err != nil {
		return ProposalFeedback{}, err
	}
	if request.Decision != ReviewChangesRequested && request.Decision != ReviewAccepted && request.Decision != ReviewRejected {
		return ProposalFeedback{}, domainError("invalid_input", "/decision", "unknown decision")
	}
	if request.Note != nil {
		if err := validBody("/note", *request.Note); err != nil {
			return ProposalFeedback{}, err
		}
	}
	return s.changeFeedback(ctx, projectID, request.ProposalID, func(tx *gorm.DB, proposal *ArchitectureProposal) (bool, error) {
		review := ProposalReview{ProjectID: projectID, ReviewID: request.ReviewID, ProposalID: request.ProposalID, ProposalRevision: request.ProposalRevision, Decision: request.Decision, Note: request.Note}
		if request.AgentID != "" {
			if err := requireAgent(tx, projectID, request.RunID, request.AgentID); err != nil {
				return false, err
			}
			review.RunID, review.AgentID = &request.RunID, &request.AgentID
		}
		var existing ProposalReview
		err := tx.Where("project_id = ? AND review_id = ?", projectID, request.ReviewID).Take(&existing).Error
		if err == nil {
			review.Number, review.CreatedAt = existing.Number, existing.CreatedAt
			if !reflect.DeepEqual(existing, review) {
				return false, domainError(feedbackConflictError, "/reviewId", "review %s exists with different content", request.ReviewID)
			}
			return false, nil
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return false, err
		}
		if request.ProposalRevision != proposal.Revision {
			return false, &DomainError{Code: "revision_conflict", Field: "/proposalRevision", Detail: "the proposal has a newer revision; read it before deciding", CurrentProposalRevision: &proposal.Revision}
		}
		proposal.ReviewNumber++
		proposal.ReviewStatus = request.Decision
		review.Number, review.CreatedAt = proposal.ReviewNumber, s.now()
		return true, tx.Create(&review).Error
	})
}

func (s *Store) addMessage(tx *gorm.DB, projectID, threadID string, sequence int64, message FeedbackMessage) (bool, error) {
	var existing ProposalMessage
	err := tx.Where("project_id = ? AND message_id = ?", projectID, message.MessageID).Take(&existing).Error
	if err == nil {
		if existing.ThreadID != threadID || existing.Body != message.Body || existing.Author != message.Author || !reflect.DeepEqual(existing.AgentID, message.AgentID) || !reflect.DeepEqual(existing.RunID, message.RunID) {
			return false, domainError(feedbackConflictError, "/messageId", "message %s exists with different content", message.MessageID)
		}
		return false, nil
	}
	if !errors.Is(err, gorm.ErrRecordNotFound) {
		return false, err
	}
	var count int64
	if err := tx.Model(&ProposalMessage{}).Where("project_id = ? AND thread_id = ?", projectID, threadID).Count(&count).Error; err != nil {
		return false, err
	}
	if count >= maxMessagesPerThread {
		return false, domainError("invalid_input", "/threadId", "a thread holds at most %d messages", maxMessagesPerThread)
	}
	return true, tx.Create(&ProposalMessage{ProjectID: projectID, MessageID: message.MessageID, ThreadID: threadID, Author: message.Author, RunID: message.RunID, AgentID: message.AgentID, Body: message.Body, Sequence: sequence, CreatedAt: s.now()}).Error
}

func requireAgent(tx *gorm.DB, projectID, runID, agentID string) error {
	var known int64
	if err := tx.Model(&Agent{}).Where("project_id = ? AND run_id = ? AND agent_id = ?", projectID, runID, agentID).Count(&known).Error; err != nil {
		return err
	}
	if known == 0 {
		return domainError("unknown_agent", "/agentId", "agent %q never reported in run %q", agentID, runID)
	}
	return nil
}

func findThread(tx *gorm.DB, projectID, proposalID, threadID string) (ProposalThread, error) {
	var thread ProposalThread
	err := tx.Where("project_id = ? AND proposal_id = ? AND thread_id = ?", projectID, proposalID, threadID).Take(&thread).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		err = domainError("thread_not_found", "/threadId", "thread %s does not exist", threadID)
	}
	return thread, err
}

func setThreadStatus(tx *gorm.DB, thread ProposalThread, status string) error {
	return tx.Model(&ProposalThread{}).Where("project_id = ? AND thread_id = ?", thread.ProjectID, thread.ThreadID).Update("status", status).Error
}

// anchorChecker evaluates the stored definition once and answers for any anchor.
func anchorChecker(tx *gorm.DB, row ArchitectureProposal) (func(FeedbackAnchor) bool, error) {
	var proposal Proposal
	if err := json.Unmarshal(row.Definition, &proposal); err != nil {
		return nil, err
	}
	current, err := loadGraph(tx, row.ProjectID)
	if err != nil {
		return nil, err
	}
	_, proposed, err := evaluateProposal(tx, row.ProjectID, current, proposal)
	return func(anchor FeedbackAnchor) bool { return anchor.in(proposal, current, proposed) }, err
}

func (s *Store) ReadFeedback(ctx context.Context, projectID, proposalID string) (ProposalFeedback, error) {
	var result ProposalFeedback
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var err error
		result, err = readFeedback(tx, projectID, proposalID)
		return err
	}, snapshotRead)
	return result, err
}

// WaitForReview returns once the user sent a review newer than after, or when
// the time is up. Either way the caller reads the feedback afterwards.
//
// It polls the database instead of subscribing to anything: reviews are rare,
// waits are short and the answer stays correct across restarts.
func (s *Store) WaitForReview(ctx context.Context, projectID, proposalID string, after int64, wait time.Duration) error {
	deadline := time.NewTimer(wait)
	defer deadline.Stop()
	tick := time.NewTicker(reviewPollInterval)
	defer tick.Stop()
	for {
		var numbers []int64
		err := s.db.WithContext(ctx).Model(&ArchitectureProposal{}).Where("project_id = ? AND proposal_id = ? AND NOT removed", projectID, proposalID).Pluck("review_number", &numbers).Error
		if err != nil {
			return err
		}
		if len(numbers) == 0 || numbers[0] > after {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-deadline.C:
			return nil
		case <-tick.C:
		}
	}
}

const reviewPollInterval = 500 * time.Millisecond

func readFeedback(tx *gorm.DB, projectID, proposalID string) (ProposalFeedback, error) {
	result := ProposalFeedback{ProjectID: projectID, ProposalID: proposalID, Reviews: []ProposalReview{}, Threads: []FeedbackThread{}}
	project, row, err := readProposalRow(tx, projectID, proposalID)
	if err != nil {
		return result, err
	}
	result.ModelRevision, result.ProjectPosition = project.ModelRevision, project.LastPosition
	result.ProposalRevision, result.FeedbackRevision, result.ReviewStatus = row.Revision, row.FeedbackRevision, row.ReviewStatus
	if err := tx.Where("project_id = ? AND proposal_id = ?", projectID, proposalID).Order("number").Find(&result.Reviews).Error; err != nil {
		return result, err
	}
	for i := range result.Reviews {
		result.Reviews[i].CreatedAt = result.Reviews[i].CreatedAt.UTC()
	}
	var threads []ProposalThread
	if err := tx.Where("project_id = ? AND proposal_id = ?", projectID, proposalID).Order("sequence, thread_id").Find(&threads).Error; err != nil || len(threads) == 0 {
		return result, err
	}
	ids := make([]string, len(threads))
	for i, thread := range threads {
		ids[i] = thread.ThreadID
	}
	var messages []ProposalMessage
	if err := tx.Where("project_id = ? AND thread_id IN ?", projectID, ids).Order("sequence, message_id").Find(&messages).Error; err != nil {
		return result, err
	}
	byThread := map[string][]FeedbackMessage{}
	for _, m := range messages {
		byThread[m.ThreadID] = append(byThread[m.ThreadID], FeedbackMessage{m.MessageID, m.Author, m.RunID, m.AgentID, m.Body, m.CreatedAt.UTC()})
	}
	present, err := anchorChecker(tx, row)
	if err != nil {
		return result, err
	}
	for _, thread := range threads {
		var anchor FeedbackAnchor
		if err := json.Unmarshal(thread.Anchor, &anchor); err != nil {
			return result, err
		}
		result.Threads = append(result.Threads, FeedbackThread{thread.ThreadID, anchor, !present(anchor), thread.ProposalRevision, thread.Status, byThread[thread.ThreadID]})
	}
	return result, nil
}
