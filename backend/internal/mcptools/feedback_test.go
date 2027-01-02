package mcptools

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/risqyy/visualise-ai/backend/internal/readapi"
	"github.com/risqyy/visualise-ai/backend/internal/store"
)

func class(id string, fields map[string]any) map[string]any {
	value := map[string]any{"classId": id, "name": id, "kind": "class", "attributes": []any{}, "methods": []any{}}
	for key, field := range fields {
		value[key] = field
	}
	return value
}

func diagram(classes, relations []any) map[string]any {
	return map[string]any{"diagramId": "classes", "title": "Classes", "kind": "class", "classes": classes, "relations": relations}
}

func storeDiagram(methodID string) map[string]any {
	return diagram([]any{
		class("order-store", map[string]any{"kind": "interface", "componentId": "node-aa", "methods": []any{map[string]any{
			"memberId": methodID, "name": "find", "visibility": "public", "returns": "Order | null", "change": "modify", "previous": "find(id): Order",
			"parameters": []any{map[string]any{"name": "id", "type": "OrderId"}},
		}}}),
		class("archive", map[string]any{"change": "add", "attributes": []any{map[string]any{"memberId": "client", "name": "client", "type": "Blob", "visibility": "private"}}}),
	}, []any{map[string]any{"relationId": "implements", "sourceClassId": "archive", "targetClassId": "order-store", "kind": "realization"}})
}

func (f *fixture) propose(diagrams []any, revision int, code string) map[string]any {
	args := proposalArgs(f, "order-storage", 1, revision, []any{}, []any{})
	args["proposal"].(map[string]any)["diagrams"] = diagrams
	return f.call("visualise_proposal_put", args, code)
}

func TestSDKClassDiagramsAreCheckedAsAWhole(t *testing.T) {
	f := setup(t)
	f.open("root-agent")
	f.call("visualise_model_mutate", f.mutate(0, component("node-aa")), "")
	member := map[string]any{"memberId": "same", "name": "a"}
	relation := map[string]any{"relationId": "r", "sourceClassId": "a", "targetClassId": "missing", "kind": "association"}
	for name, rejected := range map[string]struct {
		code     string
		diagrams []any
	}{
		"duplicate class":    {"invalid_input", []any{diagram([]any{class("a", nil), class("a", nil)}, []any{})}},
		"duplicate diagram":  {"invalid_input", []any{storeDiagram("find"), storeDiagram("find")}},
		"duplicate member":   {"invalid_input", []any{diagram([]any{class("a", map[string]any{"attributes": []any{member}, "methods": []any{member}})}, []any{})}},
		"dangling relation":  {"reference_invalid", []any{diagram([]any{class("a", nil)}, []any{relation})}},
		"unknown component":  {"element_not_found", []any{diagram([]any{class("a", map[string]any{"componentId": "nope"})}, []any{})}},
		"unknown class kind": {"invalid_input", []any{diagram([]any{class("a", map[string]any{"kind": "table"})}, []any{})}},
	} {
		t.Log(name)
		f.propose(rejected.diagrams, 0, rejected.code)
	}
	f.propose([]any{storeDiagram("find")}, 0, "")
	get := f.readArgs()
	get["proposalId"] = "order-storage"
	got := f.call("visualise_proposal_get", get, "")
	stored := got["proposal"].(map[string]any)["diagrams"].([]any)[0].(map[string]any)["classes"].([]any)[0].(map[string]any)["methods"].([]any)[0].(map[string]any)
	if stored["previous"] != "find(id): Order" || stored["returns"] != "Order | null" || got["reviewStatus"] != "pending" {
		t.Fatal(got)
	}
}

// One full round: the user challenges a method, the agent waits, answers and
// revises, the user resolves and accepts.
func TestSDKFeedbackRoundTrip(t *testing.T) {
	f := setup(t)
	f.open("root-agent")
	f.call("visualise_model_mutate", f.mutate(0, component("node-aa")), "")
	f.propose([]any{storeDiagram("find")}, 0, "")
	ctx := context.Background()
	user := store.New(f.db)
	positionBefore := f.call("visualise_proposals_list", f.readArgs(), "")["projectPosition"]

	read := f.readArgs()
	read["proposalId"], read["afterReview"], read["waitSeconds"] = "order-storage", 0, 20
	type answer struct {
		result map[string]any
		at     time.Time
	}
	waited := make(chan answer, 1)
	go func() {
		result := f.call("visualise_proposal_feedback_read", read, "")
		waited <- answer{result, time.Now()}
	}()

	thread := store.ThreadRequest{ProposalID: "order-storage", ProposalRevision: 1, ThreadID: uuid.NewString(), MessageID: uuid.NewString(),
		Anchor: store.FeedbackAnchor{Type: "member", DiagramID: "classes", ClassID: "order-store", MemberID: "find"}, Body: "Why nullable?"}
	first, err := user.CreateFeedbackThread(ctx, f.project, thread)
	if err != nil || len(first.Threads) != 1 || first.Threads[0].AnchorMissing {
		t.Fatal(first, err)
	}
	retry, err := user.CreateFeedbackThread(ctx, f.project, thread)
	if err != nil || retry.FeedbackRevision != first.FeedbackRevision || len(retry.Threads[0].Messages) != 1 {
		t.Fatal("retry wrote again", retry, err)
	}
	changed := thread
	changed.Body = "Something else"
	if _, err = user.CreateFeedbackThread(ctx, f.project, changed); err == nil {
		t.Fatal("a reused message ID with another text must conflict")
	}
	unknown := thread
	unknown.ThreadID, unknown.MessageID, unknown.Anchor.MemberID = uuid.NewString(), uuid.NewString(), "nope"
	if _, err = user.CreateFeedbackThread(ctx, f.project, unknown); err == nil {
		t.Fatal("an anchor that does not exist must be refused")
	}
	select {
	case early := <-waited:
		t.Fatal("a comment alone must not end the wait", early.result)
	default:
	}
	note := "Please justify"
	sent := time.Now()
	if _, err = user.CreateProposalReview(ctx, f.project, store.ReviewRequest{ProposalID: "order-storage", ProposalRevision: 1, ReviewID: uuid.NewString(), Decision: "changes_requested", Note: &note}); err != nil {
		t.Fatal(err)
	}
	got := <-waited
	if got.at.Sub(sent) > 5*time.Second || got.result["reviewStatus"] != "changes_requested" || len(got.result["items"].([]any)) != 1 {
		t.Fatal(got.at.Sub(sent), got.result)
	}
	if review := got.result["latestReview"].(map[string]any); review["number"] != float64(1) || review["note"] != note {
		t.Fatal(review)
	}

	reply := map[string]any{"contractVersion": "2.0.0", "projectId": f.project, "proposalId": "order-storage", "threadId": thread.ThreadID, "messageId": uuid.NewString(), "runId": "run-one", "agentId": "root-agent", "body": "Archived orders are absent.", "addressed": true}
	replied := f.call("visualise_proposal_feedback_reply", reply, "")
	answered := replied["thread"].(map[string]any)
	if answered["status"] != "addressed" || len(answered["messages"].([]any)) != 2 || replied["modelRevision"] != float64(1) || replied["projectPosition"] != positionBefore {
		t.Fatal(replied)
	}
	if again := f.call("visualise_proposal_feedback_reply", reply, ""); again["feedbackRevision"] != replied["feedbackRevision"] {
		t.Fatal(again)
	}
	stranger := map[string]any{}
	for key, value := range reply {
		stranger[key] = value
	}
	stranger["messageId"], stranger["agentId"] = uuid.NewString(), "nobody"
	f.call("visualise_proposal_feedback_reply", stranger, "unknown_agent")
	stranger["agentId"], stranger["threadId"] = "root-agent", uuid.NewString()
	f.call("visualise_proposal_feedback_reply", stranger, "thread_not_found")

	// The revision drops the method: the decision is open again and the comment
	// survives with its anchor reported as missing.
	f.propose([]any{storeDiagram("lookup")}, 1, "")
	feedback, err := user.ReadFeedback(ctx, f.project, "order-storage")
	if err != nil || feedback.ReviewStatus != "pending" || !feedback.Threads[0].AnchorMissing || len(feedback.Reviews) != 1 {
		t.Fatal(feedback, err)
	}
	projects, err := readapi.New(f.db).Projects(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, project := range projects.Projects {
		if project.ProjectID == f.project && project.AwaitingReviewCount != 1 {
			t.Fatal(project)
		}
	}
	if _, err = user.CreateProposalReview(ctx, f.project, store.ReviewRequest{ProposalID: "order-storage", ProposalRevision: 1, ReviewID: uuid.NewString(), Decision: "accepted"}); err == nil {
		t.Fatal("a decision on an old revision must conflict")
	}
	if _, err = user.SetFeedbackThreadStatus(ctx, f.project, store.ThreadStatusRequest{ProposalID: "order-storage", ThreadID: thread.ThreadID, Status: "resolved"}); err != nil {
		t.Fatal(err)
	}
	accepted, err := user.CreateProposalReview(ctx, f.project, store.ReviewRequest{ProposalID: "order-storage", ProposalRevision: 2, ReviewID: uuid.NewString(), Decision: "accepted"})
	if err != nil || accepted.ReviewStatus != "accepted" || accepted.Reviews[1].Number != 2 {
		t.Fatal(accepted, err)
	}
	read["afterReview"], read["waitSeconds"] = 2, 0
	if open := f.call("visualise_proposal_feedback_read", read, ""); len(open["items"].([]any)) != 0 || open["reviewStatus"] != "accepted" {
		t.Fatal(open)
	}
	read["status"] = "all"
	if all := f.call("visualise_proposal_feedback_read", read, ""); len(all["items"].([]any)) != 1 {
		t.Fatal(all)
	}

	if accepted.Reviews[1].AgentID != nil {
		t.Fatal("a cockpit decision names no agent", accepted.Reviews[1])
	}

	// Another project never sees any of it.
	other := f.readArgs()
	other["projectId"], other["proposalId"] = "mcp-"+uuid.NewString(), "order-storage"
	f.call("visualise_proposal_feedback_read", other, "project_not_found")
}

// The user answers in chat: the agent records the decision, which ends the
// review exactly like one made in the cockpit but names who recorded it.
func TestSDKAgentRecordsDecisionFromChat(t *testing.T) {
	f := setup(t)
	f.open("root-agent")
	f.call("visualise_model_mutate", f.mutate(0, component("node-aa")), "")
	f.propose([]any{storeDiagram("find")}, 0, "")
	positionBefore := f.call("visualise_proposals_list", f.readArgs(), "")["projectPosition"]
	decide := func(changes map[string]any, code string) map[string]any {
		args := f.readArgs()
		for key, value := range map[string]any{"proposalId": "order-storage", "proposalRevision": 1, "reviewId": uuid.NewString(), "runId": "run-one", "agentId": "root-agent", "decision": "accepted", "note": "Yes, build it"} {
			args[key] = value
		}
		for key, value := range changes {
			args[key] = value
		}
		return f.call("visualise_proposal_decide", args, code)
	}

	decide(map[string]any{"agentId": "nobody"}, "unknown_agent")
	decide(map[string]any{"proposalId": "nope"}, "proposal_not_found")
	decide(map[string]any{"proposalRevision": 2}, "revision_conflict")
	decide(map[string]any{"decision": "pending"}, "invalid_input")
	decide(map[string]any{"note": ""}, "invalid_input")

	id := uuid.NewString()
	recorded := decide(map[string]any{"reviewId": id}, "")
	review := recorded["review"].(map[string]any)
	if recorded["reviewStatus"] != "accepted" || review["number"] != float64(1) || review["agentId"] != "root-agent" || review["runId"] != "run-one" || review["note"] != "Yes, build it" {
		t.Fatal(recorded)
	}
	if recorded["modelRevision"] != float64(1) || recorded["projectPosition"] != positionBefore {
		t.Fatal("a decision must not touch the model or the log", recorded)
	}
	if again := decide(map[string]any{"reviewId": id}, ""); again["feedbackRevision"] != recorded["feedbackRevision"] {
		t.Fatal("retry wrote again", again)
	}
	decide(map[string]any{"reviewId": id, "decision": "rejected"}, "client_event_id_conflict")

	read := f.readArgs()
	read["proposalId"], read["afterReview"], read["waitSeconds"] = "order-storage", 0, 20
	if got := f.call("visualise_proposal_feedback_read", read, ""); got["latestReview"].(map[string]any)["reviewId"] != id {
		t.Fatal(got)
	}
	projects, err := readapi.New(f.db).Projects(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	for _, project := range projects.Projects {
		if project.ProjectID == f.project && project.AwaitingReviewCount != 0 {
			t.Fatal(project)
		}
	}
}
