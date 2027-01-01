// Package httpapi wires the Gin HTTP surface of the backend.
//
// v0 exposes two internal probe routes plus the versioned API prefix carrying
// event ingestion, the read models and the SSE stream.
package httpapi

import (
	"context"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/rs/zerolog"

	"github.com/risqyy/visualise-ai/backend/internal/health"
	"github.com/risqyy/visualise-ai/backend/internal/ingest"
	"github.com/risqyy/visualise-ai/backend/internal/readapi"
	"github.com/risqyy/visualise-ai/backend/internal/sse"
	"github.com/risqyy/visualise-ai/backend/internal/store"
)

// APIPrefix is the single versioned prefix Nginx proxies to the backend.
const APIPrefix = "/api/v1"

// readinessCheckTimeout bounds a single readiness probe.
const readinessCheckTimeout = 3 * time.Second

// Options carries the collaborators required to build the router.
type Options struct {
	Logger  zerolog.Logger
	Health  *health.Checker
	Version string
	// Ingest serves POST /api/v1/events. Nil leaves the route unregistered.
	Ingest *ingest.Handler
	// Read serves the project scoped read models. A nil value leaves the read
	// routes unmounted, which keeps the probe-only router usable in tests.
	// Feedback stores what the user says about proposals. Nil leaves its routes out.
	Feedback *store.Store
	Read     *readapi.Service
	// Stream serves the project SSE endpoint. Nil leaves the route
	// unregistered, so a router without a broker stays usable in tests.
	Stream *sse.Handler
	// MCP serves the official Streamable HTTP transport at /mcp.
	MCP http.Handler
}

// New builds the Gin engine.
func New(opts Options) *gin.Engine {
	gin.SetMode(gin.ReleaseMode)

	engine := gin.New()
	engine.RedirectTrailingSlash = false
	engine.Use(RequestLogger(opts.Logger), Recovery(opts.Logger), requireBootstrap(opts.Health))

	engine.GET("/healthz", liveHandler(opts.Version))
	engine.GET("/readyz", readyHandler(opts.Health, opts.Version))

	// The versioned API group exists from the start so Nginx, the OpenAPI
	// contract and the frontend agree on one stable prefix.
	engine.Group(APIPrefix)

	registerIngestRoutes(engine, opts.Ingest)
	registerRead(engine, opts.Read, opts.Logger)
	registerFeedback(engine, opts.Feedback, opts.Logger)
	registerStream(engine, opts.Stream)
	if opts.MCP != nil {
		engine.Any("/mcp", gin.WrapH(opts.MCP))
	}

	engine.NoRoute(notFoundHandler())

	return engine
}

// requireBootstrap is shared by every application route, including MCP and
// long-lived SSE requests. Probes stay available while migration is running.
// Nginx may already be forwarding requests after a backend-only restart.
func requireBootstrap(checker *health.Checker) gin.HandlerFunc {
	return func(c *gin.Context) {
		if c.Request.Method == http.MethodGet && (c.FullPath() == "/healthz" || c.FullPath() == "/readyz") {
			return
		}
		if !checker.Bootstrapped() {
			writeProblem(c, http.StatusServiceUnavailable, "backend_unavailable", "Service Unavailable",
				"The backend is starting or shutting down.")
		}
	}
}

func liveHandler(version string) gin.HandlerFunc {
	return func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"status": "ok", "version": version})
	}
}

func readyHandler(checker *health.Checker, version string) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), readinessCheckTimeout)
		defer cancel()

		if err := checker.Ready(ctx); err != nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{
				"status":  "unavailable",
				"version": version,
				"reason":  err.Error(),
			})
			return
		}
		c.JSON(http.StatusOK, gin.H{"status": "ready", "version": version})
	}
}

func notFoundHandler() gin.HandlerFunc {
	return func(c *gin.Context) {
		c.JSON(http.StatusNotFound, gin.H{
			"type":   "about:blank",
			"title":  "Not Found",
			"status": http.StatusNotFound,
			"detail": "no route matches " + c.Request.Method + " " + c.Request.URL.Path,
		})
	}
}
