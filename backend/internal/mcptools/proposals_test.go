package mcptools

import (
	"context"
	"encoding/json"
	"reflect"
	"testing"

	"github.com/risqyy/visualise-ai/backend/internal/readapi"
	"github.com/risqyy/visualise-ai/backend/internal/store"
)

func proposalArgs(f *fixture, id string, modelRevision, proposalRevision any, operations, annotations []any) map[string]any {
	args := f.identity("root-agent")
	args["expectedModelRevision"], args["expectedProposalRevision"] = modelRevision, proposalRevision
	args["proposal"] = map[string]any{"proposalId": id, "title": "Title of " + id, "summary": "Because.", "operations": operations, "annotations": annotations, "diagrams": []any{}}
	return args
}
func annotation(kind, id string) map[string]any {
	return map[string]any{"target": map[string]any{"type": kind, "id": id}, "note": "Shrink retention"}
}
func conflictPointers(result map[string]any) []string {
	pointers := []string{}
	for _, item := range result["conflicts"].([]any) {
		conflict := item.(map[string]any)
		pointers = append(pointers, conflict["pointer"].(string)+" "+conflict["code"].(string))
	}
	return pointers
}

// The point of the feature: everything a proposal says is visible, and the
// applied model is identical before and after.
func TestSDKProposalsNeverTouchTheAppliedModel(t *testing.T) {
	f := setup(t)
	f.open("root-agent")
	edge := map[string]any{"op": "relationship.add", "relationship": map[string]any{"relationshipId": "edge-aa", "sourceComponentId": "node-aa", "targetComponentId": "node-bb", "kind": "dependency"}}
	f.call("visualise_model_mutate", f.mutate(0, component("node-aa"), component("node-bb"), edge), "")
	before, err := store.New(f.db).ReadModel(context.Background(), f.project)
	if err != nil {
		t.Fatal(err)
	}

	operations := []any{
		component("node-new"),
		map[string]any{"op": "component.update", "componentId": "node-aa", "set": map[string]any{"name": "Renamed", "parentComponentId": "node-new"}},
		map[string]any{"op": "relationship.remove", "relationshipId": "edge-aa"},
		map[string]any{"op": "component.remove", "componentId": "node-bb"},
	}
	first := proposalArgs(f, "restructure", 1, json.Number("0.0"), operations, []any{annotation("component", "node-new"), annotation("component", "node-bb")})
	receipt := f.call("visualise_proposal_put", first, "")
	if receipt["modelRevision"] != float64(1) || receipt["proposalRevision"] != float64(1) || receipt["viewRevision"] != nil {
		t.Fatal(receipt)
	}
	if affected := receipt["affected"].(map[string]any); len(affected["componentIds"].([]any)) != 0 {
		t.Fatal("a proposal must not report affected components", affected)
	}
	// Annotations alone are a valid general change.
	f.call("visualise_proposal_put", proposalArgs(f, "general-note", 1, 0, []any{}, []any{annotation("relationship", "edge-aa")}), "")

	after, err := store.New(f.db).ReadModel(context.Background(), f.project)
	if err != nil {
		t.Fatal(err)
	}
	after.ProjectPosition = before.ProjectPosition
	if !reflect.DeepEqual(before, after) {
		t.Fatalf("proposal changed the model\nbefore %+v\nafter  %+v", before, after)
	}

	get := f.readArgs()
	get["proposalId"] = "restructure"
	got := f.call("visualise_proposal_get", get, "")
	if got["baseModelRevision"] != float64(1) || got["agentId"] != "root-agent" || len(conflictPointers(got)) != 0 {
		t.Fatal(got)
	}
	if stored := got["proposal"].(map[string]any)["operations"].([]any); len(stored) != 4 {
		t.Fatal(stored)
	}

	// Proposed IDs are not reserved: the agent can still apply the operations.
	f.call("visualise_model_mutate", f.mutate(1, operations...), "")
	got = f.call("visualise_proposal_get", get, "")
	want := []string{"/operations/0 element_exists", "/operations/2 element_not_found", "/operations/3 element_not_found", "/annotations/1 element_not_found"}
	if got["modelRevision"] != float64(2) || got["baseModelRevision"] != float64(1) || !reflect.DeepEqual(conflictPointers(got), want) {
		t.Fatalf("conflicts %v, want %v", conflictPointers(got), want)
	}
}

func TestSDKProposalValidationCASPagingAndRemoval(t *testing.T) {
	f := setup(t)
	f.open("root-agent")
	f.call("visualise_model_mutate", f.mutate(0, component("node-aa"), component("node-old")), "")
	f.call("visualise_model_mutate", f.mutate(1, map[string]any{"op": "component.remove", "componentId": "node-old"}), "")

	update := map[string]any{"op": "component.update", "componentId": "node-aa", "set": map[string]any{"name": "Next"}}
	for name, rejected := range map[string]struct {
		code                    string
		operations, annotations []any
	}{
		"existing ID":        {"element_exists", []any{component("node-aa")}, []any{}},
		"retired ID":         {"element_exists", []any{component("node-old")}, []any{}},
		"unknown target":     {"element_not_found", []any{map[string]any{"op": "component.remove", "componentId": "node-zz"}}, []any{}},
		"duplicate target":   {"invalid_input", []any{update, update}, []any{}},
		"missing endpoint":   {"reference_invalid", []any{map[string]any{"op": "relationship.add", "relationship": map[string]any{"relationshipId": "edge-aa", "sourceComponentId": "node-aa", "targetComponentId": "node-zz", "kind": "data"}}}, []any{}},
		"parent cycle":       {"reference_invalid", []any{map[string]any{"op": "component.update", "componentId": "node-aa", "set": map[string]any{"parentComponentId": "node-aa"}}}, []any{}},
		"unknown annotation": {"element_not_found", []any{}, []any{annotation("component", "node-zz")}},
		"nothing proposed":   {"invalid_input", []any{}, []any{}},
	} {
		t.Log(name)
		f.call("visualise_proposal_put", proposalArgs(f, "proposal-aa", 2, 0, rejected.operations, rejected.annotations), rejected.code)
	}

	args := proposalArgs(f, "proposal-aa", 2, 0, []any{update}, []any{})
	first := f.call("visualise_proposal_put", args, "") // the rejected attempts reserved nothing
	if retry := f.call("visualise_proposal_put", args, ""); retry["duplicate"] != true || retry["projectPosition"] != first["projectPosition"] {
		t.Fatal(retry)
	}
	stale := f.call("visualise_proposal_put", proposalArgs(f, "proposal-aa", 2, 0, []any{update}, []any{}), "revision_conflict")
	if stale["currentProposalRevision"] != float64(1) || stale["currentModelRevision"] != float64(2) {
		t.Fatal(stale)
	}
	f.call("visualise_proposal_put", proposalArgs(f, "proposal-aa", 1, 1, []any{update}, []any{}), "revision_conflict")
	f.call("visualise_proposal_put", proposalArgs(f, "proposal-aa", 2, 1, []any{}, []any{annotation("component", "node-aa")}), "")
	f.call("visualise_proposal_put", proposalArgs(f, "proposal-bb", 2, 0, []any{update}, []any{}), "")

	list := f.readArgs()
	list["limit"] = 1
	page := f.call("visualise_proposals_list", list, "")
	item := page["items"].([]any)[0].(map[string]any)
	if item["proposalId"] != "proposal-aa" || item["proposalRevision"] != float64(2) || item["operationCount"] != float64(0) || item["annotationCount"] != float64(1) || page["nextCursor"] == nil {
		t.Fatal(page)
	}
	rest := readapi.New(f.db)
	restPage, err := rest.Proposals(context.Background(), f.project, "1", "")
	if err != nil || len(restPage.Items) != 1 || restPage.NextCursor == nil {
		t.Fatal(restPage, err)
	}
	restNext, err := rest.Proposals(context.Background(), f.project, "1", *restPage.NextCursor)
	if err != nil || restNext.Items[0].ProposalID != "proposal-bb" || restNext.NextCursor != nil {
		t.Fatal(restNext, err)
	}

	remove := f.identity("root-agent")
	remove["proposalId"], remove["expectedProposalRevision"] = "proposal-aa", 2
	if removed := f.call("visualise_proposal_remove", remove, ""); removed["proposalRevision"] != float64(3) || removed["modelRevision"] != float64(2) {
		t.Fatal(removed)
	}
	list["cursor"] = page["nextCursor"]
	f.call("visualise_proposals_list", list, "stale_cursor")
	get := f.readArgs()
	get["proposalId"] = "proposal-aa"
	f.call("visualise_proposal_get", get, "proposal_not_found")
	f.call("visualise_proposal_put", proposalArgs(f, "proposal-aa", 2, 3, []any{update}, []any{}), "element_exists")
}
