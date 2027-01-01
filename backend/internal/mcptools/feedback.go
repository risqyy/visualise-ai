package mcptools

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/risqyy/visualise-ai/backend/internal/store"
)

func (s *Service) feedback(ctx context.Context, args map[string]any) (any, error) {
	project, proposal := args["projectId"].(string), args["proposalId"].(string)
	feedbackStore := store.New(s.db)
	if wait, ok := args["waitSeconds"]; ok {
		after := int64(0)
		if value, ok := args["afterReview"]; ok {
			after = integer(value)
		}
		if err := feedbackStore.WaitForReview(ctx, project, proposal, after, time.Duration(integer(wait))*time.Second); err != nil {
			return nil, err
		}
	}
	feedback, err := feedbackStore.ReadFeedback(ctx, project, proposal)
	if err != nil {
		return nil, err
	}
	status, _ := args["status"].(string)
	items := []keyed{}
	for i, thread := range feedback.Threads {
		if status == "all" || thread.Status == store.ThreadOpen {
			// Threads are in order of creation and never deleted, so the padded
			// index is a stable key for one snapshot.
			items = append(items, keyed{fmt.Sprintf("%06d", i), thread})
		}
	}
	head := counters(project, feedback.ModelRevision, feedback.ProjectPosition)
	head["proposalId"], head["proposalRevision"], head["feedbackRevision"] = proposal, feedback.ProposalRevision, feedback.FeedbackRevision
	head["reviewStatus"], head["latestReview"] = feedback.ReviewStatus, nil
	if count := len(feedback.Reviews); count > 0 {
		head["latestReview"] = feedback.Reviews[count-1]
	}
	snapshot := decimal(feedback.ProposalRevision) + "/" + decimal(feedback.FeedbackRevision)
	return s.page(args, cursor{Operation: "feedback:" + status, Project: project, Run: proposal, Snapshot: snapshot}, head, items)
}

func (s *Service) replyToFeedback(ctx context.Context, args map[string]any) (any, error) {
	text := func(key string) string { value, _ := args[key].(string); return value }
	addressed, _ := args["addressed"].(bool)
	feedback, err := store.New(s.db).AddFeedbackMessage(ctx, text("projectId"), store.MessageRequest{
		ProposalID: text("proposalId"), ThreadID: text("threadId"), MessageID: text("messageId"), Body: text("body"),
		RunID: text("runId"), AgentID: text("agentId"), Addressed: addressed,
	})
	if err != nil {
		return nil, err
	}
	result := counters(feedback.ProjectID, feedback.ModelRevision, feedback.ProjectPosition)
	result["proposalId"], result["feedbackRevision"] = feedback.ProposalID, feedback.FeedbackRevision
	for _, thread := range feedback.Threads {
		for _, message := range thread.Messages {
			if strings.EqualFold(message.MessageID, text("messageId")) {
				result["thread"] = thread
			}
		}
	}
	return result, nil
}
