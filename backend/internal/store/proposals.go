package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"

	"gorm.io/gorm"
)

const (
	TypeProposalSaved   = "proposal.saved"
	TypeProposalRemoved = "proposal.removed"
)

// maxProposalConflicts is the bound published by the contract.
const maxProposalConflicts = 200

// Proposal is the closed definition from contract 2.0.0. Its operations use the
// vocabulary of a model mutation but are only ever evaluated in memory: nothing
// in this package writes them to components, relationships or identities.
type Proposal struct {
	ProposalID  string               `json:"proposalId"`
	Title       string               `json:"title"`
	Summary     string               `json:"summary"`
	Operations  []ModelOperation     `json:"operations"`
	Annotations []ProposalAnnotation `json:"annotations"`
	Diagrams    []ClassDiagram       `json:"diagrams"`
}

// ProposalAnnotation describes a general change on one element.
type ProposalAnnotation struct {
	Target ModelTarget `json:"target"`
	Note   string      `json:"note"`
}

// ArchitectureProposal keeps a removed ID and its last revision forever, like a
// saved view. BaseModelRevision is the model the definition was validated
// against; it is a historical fact and does not move with the model.
type ArchitectureProposal struct {
	ProjectID         string    `gorm:"primaryKey;type:text"`
	ProposalID        string    `gorm:"primaryKey;type:text"`
	Definition        JSON      `gorm:"type:jsonb;not null"`
	Revision          int64     `gorm:"not null"`
	BaseModelRevision int64     `gorm:"not null"`
	RunID             string    `gorm:"type:text;not null"`
	AgentID           string    `gorm:"type:text;not null"`
	ReportedAt        time.Time `gorm:"not null"`
	Position          int64     `gorm:"not null"`
	Removed           bool      `gorm:"not null;default:false"`
	// Feedback head. ReviewStatus describes the current revision only, so a new
	// revision returns to pending while ReviewNumber keeps counting.
	FeedbackRevision int64  `gorm:"not null;default:0"`
	ReviewNumber     int64  `gorm:"not null;default:0"`
	ReviewStatus     string `gorm:"type:text;not null;default:pending"`
}

func (ArchitectureProposal) TableName() string { return "architecture_proposals" }

// ProposalMetadata states where a proposal came from and what it was checked against.
type ProposalMetadata struct {
	ProposalRevision  int64     `json:"proposalRevision"`
	BaseModelRevision int64     `json:"baseModelRevision"`
	RunID             string    `json:"runId"`
	AgentID           string    `json:"agentId"`
	ReportedAt        time.Time `json:"reportedAt"`
	ReviewStatus      string    `json:"reviewStatus"`
	OpenThreadCount   int64     `json:"openThreadCount"`
}

type ProposalSummary struct {
	ProposalID      string `json:"proposalId"`
	Title           string `json:"title"`
	OperationCount  int    `json:"operationCount"`
	AnnotationCount int    `json:"annotationCount"`
	DiagramCount    int    `json:"diagramCount"`
	ProposalMetadata
}

type ProposalsSnapshot struct {
	ProjectID       string            `json:"projectId"`
	ModelRevision   int64             `json:"modelRevision"`
	ProjectPosition int64             `json:"projectPosition"`
	Items           []ProposalSummary `json:"items"`
}

type ProposalResponse struct {
	ProjectID       string `json:"projectId"`
	ModelRevision   int64  `json:"modelRevision"`
	ProjectPosition int64  `json:"projectPosition"`
	// Proposal is the stored document itself, so a reader gets exactly what was
	// reported instead of a re-encoding of it.
	Proposal json.RawMessage `json:"proposal"`
	ProposalMetadata
	Conflicts []ProposalConflict `json:"conflicts"`
}

// ProposalConflict names one part of a proposal the current model rejects. The
// pointer is relative to the proposal document.
type ProposalConflict struct {
	Pointer string `json:"pointer"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

type proposalCommand struct {
	ExpectedModelRevision    int64
	ExpectedProposalRevision int64
	Proposal                 Proposal
	Definition               json.RawMessage
	ProposalID               string
}

func decodeProposalCommand(kind string, raw []byte) (proposalCommand, error) {
	var wire struct {
		ExpectedModelRevision    json.RawMessage `json:"expectedModelRevision"`
		ExpectedProposalRevision json.RawMessage `json:"expectedProposalRevision"`
		Proposal                 json.RawMessage `json:"proposal"`
		ProposalID               string          `json:"proposalId"`
	}
	var command proposalCommand
	if err := json.Unmarshal(raw, &wire); err != nil {
		return command, err
	}
	var err error
	if command.ExpectedProposalRevision, err = parseRevision(wire.ExpectedProposalRevision, "expectedProposalRevision"); err != nil {
		return command, err
	}
	command.ProposalID = wire.ProposalID
	if kind != TypeProposalSaved {
		return command, nil
	}
	if command.ExpectedModelRevision, err = parseRevision(wire.ExpectedModelRevision, "expectedModelRevision"); err != nil {
		return command, err
	}
	if err = json.Unmarshal(wire.Proposal, &command.Proposal); err != nil {
		return command, err
	}
	command.Definition, command.ProposalID = wire.Proposal, command.Proposal.ProposalID
	return command, nil
}

// prepareProposalWrite runs under the project row lock, like prepareViewWrite.
// It reports the revision the command will produce; nil for every other event.
func prepareProposalWrite(tx *gorm.DB, env Envelope, project Project) (*int64, error) {
	if env.Type != TypeProposalSaved && env.Type != TypeProposalRemoved {
		return nil, nil
	}
	command, err := decodeProposalCommand(env.Type, env.Payload)
	if err != nil {
		return nil, err
	}
	var existing ArchitectureProposal
	err = tx.Where("project_id = ? AND proposal_id = ?", env.ProjectID, command.ProposalID).Take(&existing).Error
	found := err == nil
	if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, err
	}
	saving := env.Type == TypeProposalSaved
	if !saving && (!found || existing.Removed) {
		return nil, domainError("proposal_not_found", "/payload/proposalId", "proposal %q does not exist", command.ProposalID)
	}
	if saving && existing.Removed {
		return nil, domainError("element_exists", "/payload/proposal/proposalId", "proposal ID %q is retired and cannot be reused", command.ProposalID)
	}
	current := existing.Revision
	stale := ""
	if command.ExpectedProposalRevision != current {
		stale = "/payload/expectedProposalRevision"
	}
	if saving && command.ExpectedModelRevision != project.ModelRevision {
		stale = "/payload/expectedModelRevision"
	}
	if stale != "" {
		return nil, &DomainError{Code: "revision_conflict", Detail: "model or proposal revision changed; read and reconcile", Field: stale, CurrentModelRevision: &project.ModelRevision, CurrentProposalRevision: &current}
	}
	if saving {
		if err := validateProposal(tx, env.ProjectID, command.Proposal); err != nil {
			return nil, err
		}
	}
	revision := current + 1
	return &revision, nil
}

// validateProposal accepts operations exactly when a model mutation at the same
// revision would, so a stored proposal is always one an agent could apply.
func validateProposal(tx *gorm.DB, projectID string, proposal Proposal) error {
	if len(proposal.Operations)+len(proposal.Annotations)+len(proposal.Diagrams) == 0 {
		return domainError("invalid_input", "/payload/proposal", "a proposal needs at least one operation, annotation or diagram")
	}
	if problems := diagramProblems(proposal.Diagrams); len(problems) > 0 {
		return domainError(problems[0].Code, "/payload/proposal"+problems[0].Pointer, "%s", problems[0].Message)
	}
	current, err := loadGraph(tx, projectID)
	if err != nil {
		return err
	}
	conflicts, proposed, err := evaluateProposal(tx, projectID, current, proposal)
	if err != nil {
		return err
	}
	if len(conflicts) > 0 {
		first := conflicts[0]
		return domainError(first.Code, "/payload/proposal"+first.Pointer, "%s", first.Message)
	}
	if len(proposal.Operations) > 0 {
		if diagnostics := graphDiagnostics(proposed); len(diagnostics) > 0 {
			return domainError("reference_invalid", "/payload/proposal/operations", "%s", diagnostics[0].Message)
		}
	}
	return nil
}

// evaluateProposal plays the operations on a copy of the graph. Operations that
// no longer fit are reported and skipped, so one conflict does not hide the next.
func evaluateProposal(tx *gorm.DB, projectID string, current modelGraph, proposal Proposal) ([]ProposalConflict, modelGraph, error) {
	conflicts := []ProposalConflict{}
	proposed := modelGraph{components: maps.Clone(current.components), relationships: maps.Clone(current.relationships)}
	problems, err := operationProblems(tx, projectID, current, proposal.Operations)
	if err != nil {
		return nil, proposed, err
	}
	rejected := map[int]bool{}
	for _, problem := range problems {
		rejected[problem.Index] = true
		conflicts = append(conflicts, ProposalConflict{fmt.Sprintf("/operations/%d", problem.Index), problem.Code, problem.Message})
	}
	for i, op := range proposal.Operations {
		if rejected[i] {
			continue
		}
		if err := proposed.apply(current, op); err != nil {
			return nil, proposed, err
		}
	}
	for i, annotation := range proposal.Annotations {
		if target := annotation.Target; !current.has(target.Type, target.ID) && !proposed.has(target.Type, target.ID) {
			conflicts = append(conflicts, ProposalConflict{fmt.Sprintf("/annotations/%d", i), "element_not_found", fmt.Sprintf("%s %q does not exist", target.Type, target.ID)})
		}
	}
	return append(conflicts, componentConflicts(proposal.Diagrams, current, proposed)...), proposed, nil
}

// apply changes only the in-memory graph. Updates patch the element as it is in
// current, which matches a mutation because every target occurs once.
func (g modelGraph) apply(current modelGraph, op ModelOperation) error {
	kind, id := op.target()
	if strings.HasSuffix(op.Op, ".remove") {
		if kind == "component" {
			delete(g.components, id)
		} else {
			delete(g.relationships, id)
		}
		return nil
	}
	raw, err := current.descriptor(op)
	if err != nil {
		return err
	}
	if kind == "component" {
		var c componentDescriptor
		if err := json.Unmarshal(raw, &c); err != nil {
			return err
		}
		g.components[id] = c
		return nil
	}
	var r relationshipDescriptor
	if err := json.Unmarshal(raw, &r); err != nil {
		return err
	}
	g.relationships[id] = r
	return nil
}

func applyProposalCommand(tx *gorm.DB, ev *Event) error {
	command, err := decodeProposalCommand(ev.Type, ev.Payload)
	if err != nil {
		return err
	}
	revision := command.ExpectedProposalRevision + 1
	scope := tx.Model(&ArchitectureProposal{}).Where("project_id = ? AND proposal_id = ?", ev.ProjectID, command.ProposalID)
	if ev.Type == TypeProposalRemoved {
		return scope.Updates(map[string]any{"removed": true, "revision": revision, "position": ev.Position}).Error
	}
	row := ArchitectureProposal{
		ProjectID: ev.ProjectID, ProposalID: command.ProposalID, Definition: JSON(command.Definition), Revision: revision,
		ReviewStatus: ReviewPending, BaseModelRevision: command.ExpectedModelRevision, RunID: ev.RunID, AgentID: ev.AgentID, ReportedAt: ev.OccurredAt, Position: ev.Position,
	}
	if revision == 1 {
		return tx.Create(&row).Error
	}
	return scope.Updates(map[string]any{
		"definition": row.Definition, "revision": row.Revision, "base_model_revision": row.BaseModelRevision,
		"run_id": row.RunID, "agent_id": row.AgentID, "reported_at": row.ReportedAt, "position": row.Position, "review_status": ReviewPending,
	}).Error
}

func (row ArchitectureProposal) metadata(openThreads int64) ProposalMetadata {
	return ProposalMetadata{ProposalRevision: row.Revision, BaseModelRevision: row.BaseModelRevision, RunID: row.RunID, AgentID: row.AgentID, ReportedAt: row.ReportedAt.UTC(), ReviewStatus: row.ReviewStatus, OpenThreadCount: openThreads}
}

// openThreadCount correlates with the architecture_proposals row being read.
const openThreadCount = "(SELECT count(*) FROM proposal_threads t WHERE t.project_id = architecture_proposals.project_id " +
	"AND t.proposal_id = architecture_proposals.proposal_id AND t.status = 'open')"

// ListProposals counts inside the database, so a listing never loads definitions.
func (s *Store) ListProposals(ctx context.Context, projectID string) (ProposalsSnapshot, error) {
	result := ProposalsSnapshot{ProjectID: projectID, Items: []ProposalSummary{}}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var project Project
		if err := tx.Where("project_id = ?", projectID).Take(&project).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return domainError("project_not_found", "/projectId", "project %q does not exist", projectID)
			}
			return err
		}
		result.ModelRevision, result.ProjectPosition = project.ModelRevision, project.LastPosition
		var rows []struct {
			ArchitectureProposal
			Title                                         string
			OperationCount, AnnotationCount, DiagramCount int
			OpenThreadCount                               int64
		}
		err := tx.Model(&ArchitectureProposal{}).
			Select("proposal_id, revision, base_model_revision, run_id, agent_id, reported_at, review_status, "+
				"definition->>'title' AS title, "+
				"jsonb_array_length(definition->'operations') AS operation_count, "+
				"jsonb_array_length(definition->'annotations') AS annotation_count, "+
				"jsonb_array_length(definition->'diagrams') AS diagram_count, "+
				openThreadCount+" AS open_thread_count").
			Where("project_id = ? AND NOT removed", projectID).Scan(&rows).Error
		if err != nil {
			return err
		}
		for _, row := range rows {
			result.Items = append(result.Items, ProposalSummary{row.ProposalID, row.Title, row.OperationCount, row.AnnotationCount, row.DiagramCount, row.metadata(row.OpenThreadCount)})
		}
		return nil
	}, snapshotRead)
	// Pages search by ID in Go, so they need Go's byte order and not the
	// collation of the database.
	slices.SortFunc(result.Items, func(a, b ProposalSummary) int { return strings.Compare(a.ProposalID, b.ProposalID) })
	return result, err
}

// snapshotRead gives a multi-statement read one consistent state.
var snapshotRead = &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true}

func readProposalRow(tx *gorm.DB, projectID, proposalID string) (Project, ArchitectureProposal, error) {
	var project Project
	var row ArchitectureProposal
	err := tx.Where("project_id = ?", projectID).Take(&project).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		err = domainError("project_not_found", "/projectId", "project %q does not exist", projectID)
	}
	if err != nil {
		return project, row, err
	}
	err = tx.Where("project_id = ? AND proposal_id = ? AND NOT removed", projectID, proposalID).Take(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		err = domainError("proposal_not_found", "/proposalId", "proposal %q does not exist", proposalID)
	}
	return project, row, err
}

// ReadProposal re-evaluates the definition against the current model, because
// the model may have moved on since it was stored.
func (s *Store) ReadProposal(ctx context.Context, projectID, proposalID string) (ProposalResponse, error) {
	var result ProposalResponse
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		project, row, err := readProposalRow(tx, projectID, proposalID)
		if err != nil {
			return err
		}
		var proposal Proposal
		if err := json.Unmarshal(row.Definition, &proposal); err != nil {
			return err
		}
		current, err := loadGraph(tx, projectID)
		if err != nil {
			return err
		}
		conflicts, proposed, err := evaluateProposal(tx, projectID, current, proposal)
		if err != nil {
			return err
		}
		// A defect the applied model already has is not a conflict of this proposal.
		known := map[ModelDiagnostic]bool{}
		for _, diagnostic := range graphDiagnostics(current) {
			known[diagnostic] = true
		}
		for _, diagnostic := range graphDiagnostics(proposed) {
			if !known[diagnostic] {
				conflicts = append(conflicts, ProposalConflict{"/operations", "reference_invalid", diagnostic.Message})
			}
		}
		if len(conflicts) > maxProposalConflicts {
			conflicts = conflicts[:maxProposalConflicts]
		}
		var openThreads int64
		if err := tx.Model(&ProposalThread{}).Where("project_id = ? AND proposal_id = ? AND status = ?", projectID, proposalID, ThreadOpen).Count(&openThreads).Error; err != nil {
			return err
		}
		result = ProposalResponse{
			ProjectID: projectID, ModelRevision: project.ModelRevision, ProjectPosition: project.LastPosition,
			Proposal: json.RawMessage(row.Definition), ProposalMetadata: row.metadata(openThreads), Conflicts: conflicts,
		}
		return nil
	}, snapshotRead)
	return result, err
}
