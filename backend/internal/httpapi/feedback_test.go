package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/rs/zerolog"

	"github.com/risqyy/visualise-ai/backend/internal/health"
	"github.com/risqyy/visualise-ai/backend/internal/readapi"
	"github.com/risqyy/visualise-ai/backend/internal/store"
)

func TestFeedbackRESTWrites(t *testing.T) {
	f := newIngestFixture(t, defaultTestMaxEventBytes)
	f.startRun()
	env := f.event("orchestrator-root", nil, store.TypeProposalSaved, `{"expectedModelRevision":0,"expectedProposalRevision":0,"proposal":{"proposalId":"classes","title":"Classes","summary":"Why.","operations":[],"annotations":[],"diagrams":[{"diagramId":"main","title":"Main","kind":"class","relations":[],"classes":[{"classId":"a","name":"A","kind":"class","attributes":[],"methods":[]}]}]}}`)
	env.SchemaVersion = "2.0"
	if response := f.post(strings.Replace(f.encode(env), `"schemaVersion":"2.0",`, `"schemaVersion":"2.0","parentAgentId":null,`, 1)); response.Code != http.StatusCreated {
		t.Fatal(response.Code, response.Body)
	}
	position := f.lastPosition()
	checker := health.NewChecker(nil)
	checker.MarkBootstrapped()
	router := New(Options{Health: checker, Read: readapi.New(f.db), Feedback: store.New(f.db), Logger: zerolog.Nop()})
	send := func(path, contentType, body string) *httptest.ResponseRecorder {
		request := httptest.NewRequest(http.MethodPost, APIPrefix+"/projects/"+f.projectID+"/proposal-feedback/"+path, strings.NewReader(body))
		request.Header.Set("Content-Type", contentType)
		recorder := httptest.NewRecorder()
		router.ServeHTTP(recorder, request)
		return recorder
	}
	const jsonType = "application/json; charset=utf-8"
	thread := uuid.NewString()
	comment := `{"proposalId":"classes","proposalRevision":1,"threadId":"` + thread + `","messageId":"` + uuid.NewString() + `","anchor":{"type":"class","diagramId":"main","classId":"a"},"body":"Too broad"}`
	requireProblem(t, send("threads", "text/plain", comment), http.StatusUnsupportedMediaType, "unsupported_media_type")
	requireProblem(t, send("threads", jsonType, strings.Replace(comment, `"body"`, `"author":"agent","body"`, 1)), http.StatusBadRequest, "invalid_input")
	requireProblem(t, send("threads", jsonType, comment+"{}"), http.StatusBadRequest, "invalid_input")
	requireProblem(t, send("threads", jsonType, strings.Replace(comment, `"Too broad"`, `"  "`, 1)), http.StatusBadRequest, "invalid_input")
	requireProblem(t, send("threads", jsonType, strings.Replace(comment, `,"classId":"a"`, ``, 1)), http.StatusBadRequest, "invalid_input")
	requireProblem(t, send("threads", jsonType, strings.Replace(comment, `"proposalId":"classes"`, `"proposalId":"other"`, 1)), http.StatusNotFound, "proposal_not_found")
	if response := send("threads", jsonType, comment); response.Code != http.StatusOK {
		t.Fatal(response.Code, response.Body)
	}
	if response := send("messages", jsonType, `{"proposalId":"classes","threadId":"`+thread+`","messageId":"`+uuid.NewString()+`","body":"Also rename it"}`); response.Code != http.StatusOK {
		t.Fatal(response.Code, response.Body)
	}
	requireProblem(t, send("status", jsonType, `{"proposalId":"classes","threadId":"`+thread+`","status":"addressed"}`), http.StatusBadRequest, "invalid_input")
	requireProblem(t, send("reviews", jsonType, `{"proposalId":"classes","proposalRevision":7,"reviewId":"`+uuid.NewString()+`","decision":"accepted","note":null}`), http.StatusConflict, "revision_conflict")
	response := send("reviews", jsonType, `{"proposalId":"classes","proposalRevision":1,"reviewId":"`+uuid.NewString()+`","decision":"changes_requested","note":null}`)
	var feedback store.ProposalFeedback
	if err := json.Unmarshal(response.Body.Bytes(), &feedback); err != nil || response.Code != http.StatusOK || feedback.ReviewStatus != "changes_requested" || len(feedback.Threads[0].Messages) != 2 || feedback.Threads[0].Messages[1].Author != "user" {
		t.Fatal(response.Code, response.Body, err)
	}
	if f.lastPosition() != position {
		t.Fatal("user feedback entered the agent event log")
	}
}
