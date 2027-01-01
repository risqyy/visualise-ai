package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/rs/zerolog"

	"github.com/risqyy/visualise-ai/backend/internal/health"
	"github.com/risqyy/visualise-ai/backend/internal/readapi"
	"github.com/risqyy/visualise-ai/backend/internal/store"
)

func TestProposalRESTCommandAndReads(t *testing.T) {
	f := newIngestFixture(t, defaultTestMaxEventBytes)
	f.startRun()
	const id = "team/cache idea"
	env := f.event("orchestrator-root", nil, store.TypeProposalSaved, `{"expectedModelRevision":0,"expectedProposalRevision":0,"proposal":{"proposalId":"`+id+`","title":"Cache","summary":"Faster reads.","operations":[{"op":"component.add","component":{"componentId":"cache","name":"Cache","kind":"datastore","parentComponentId":null}}],"annotations":[],"diagrams":[]}}`)
	env.SchemaVersion = "2.0"
	body := strings.Replace(f.encode(env), `"schemaVersion":"2.0",`, `"schemaVersion":"2.0","parentAgentId":null,`, 1)
	response := f.post(body)
	if response.Code != http.StatusCreated {
		t.Fatal(response.Code, response.Body)
	}
	conflict := f.post(strings.Replace(body, env.ClientEventID, "9321c9e1-1079-4cc1-8d72-d6f8c35ef461", 1))
	requireProblem(t, conflict, http.StatusConflict, "revision_conflict")
	if !strings.Contains(conflict.Body.String(), `"currentProposalRevision":1`) {
		t.Fatal(conflict.Body)
	}

	checker := health.NewChecker(nil)
	checker.MarkBootstrapped()
	router := New(Options{Health: checker, Read: readapi.New(f.db), Logger: zerolog.Nop()})
	get := func(path string) *httptest.ResponseRecorder {
		recorder := httptest.NewRecorder()
		router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, APIPrefix+"/projects/"+f.projectID+path, nil))
		return recorder
	}
	var list struct {
		Items []store.ProposalSummary `json:"items"`
	}
	listing := get("/proposals")
	if err := json.Unmarshal(listing.Body.Bytes(), &list); err != nil || listing.Code != http.StatusOK || len(list.Items) != 1 || list.Items[0].OperationCount != 1 {
		t.Fatal(listing.Code, listing.Body, err)
	}
	var read store.ProposalResponse
	single := get("/proposal?proposalId=" + url.QueryEscape(id))
	if err := json.Unmarshal(single.Body.Bytes(), &read); err != nil || single.Code != http.StatusOK || read.ProposalRevision != 1 || len(read.Conflicts) != 0 {
		t.Fatal(single.Code, single.Body, err)
	}
	if architecture := get("/architecture"); strings.Contains(architecture.Body.String(), "Cache") {
		t.Fatal("the proposed component leaked into the applied architecture", architecture.Body)
	}
	requireProblem(t, get("/proposal?proposalId=missing"), http.StatusNotFound, "proposal_not_found")
}
