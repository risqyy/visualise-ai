package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/rs/zerolog"

	"github.com/risqyy/visualise-ai/backend/internal/store"
)

// maxFeedbackBytes is far above the largest valid request: one 4000 character
// text plus identifiers.
const maxFeedbackBytes = 64 << 10

// registerFeedback offers the only routes a user writes through.
func registerFeedback(engine *gin.Engine, feedback *store.Store, logger zerolog.Logger) {
	if feedback == nil {
		return
	}
	group := engine.Group(APIPrefix + "/projects/:projectId/proposal-feedback")
	group.GET("", func(c *gin.Context) {
		response, err := feedback.ReadFeedback(c.Request.Context(), c.Param("projectId"), c.Query("proposalId"))
		if err != nil {
			failRead(c, logger, err)
			return
		}
		c.JSON(http.StatusOK, response)
	})
	group.POST("/threads", feedbackHandler(feedback.CreateFeedbackThread, logger))
	group.POST("/messages", feedbackHandler(feedback.AddFeedbackMessage, logger))
	group.POST("/status", feedbackHandler(feedback.SetFeedbackThreadStatus, logger))
	group.POST("/reviews", feedbackHandler(feedback.CreateProposalReview, logger))
}

func feedbackHandler[T any](write func(context.Context, string, T) (store.ProposalFeedback, error), logger zerolog.Logger) gin.HandlerFunc {
	return func(c *gin.Context) {
		// Insisting on JSON is also the cross-site guard: a foreign page cannot
		// send this media type without a preflight, and no CORS header allows it.
		if mediaType, _, err := mime.ParseMediaType(c.GetHeader("Content-Type")); err != nil || mediaType != "application/json" {
			writeProblem(c, http.StatusUnsupportedMediaType, "unsupported_media_type", "Unsupported media type", "Expected application/json.")
			return
		}
		decoder := json.NewDecoder(http.MaxBytesReader(c.Writer, c.Request.Body, maxFeedbackBytes))
		decoder.DisallowUnknownFields()
		var request T
		if err := decoder.Decode(&request); err != nil {
			writeProblem(c, http.StatusBadRequest, "invalid_input", "Invalid request", "The body does not match the contract.")
			return
		}
		if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
			writeProblem(c, http.StatusBadRequest, "invalid_input", "Invalid request", "Expected exactly one JSON object.")
			return
		}
		response, err := write(c.Request.Context(), c.Param("projectId"), request)
		if err != nil {
			failRead(c, logger, err)
			return
		}
		c.JSON(http.StatusOK, response)
	}
}
