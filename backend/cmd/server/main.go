// Command server runs the single internal backend instance of the cockpit.
package main

import (
	"context"
	"errors"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/rs/zerolog"

	"github.com/risqyy/visualise-ai/backend/internal/config"
	"github.com/risqyy/visualise-ai/backend/internal/database"
	"github.com/risqyy/visualise-ai/backend/internal/health"
	"github.com/risqyy/visualise-ai/backend/internal/httpapi"
	"github.com/risqyy/visualise-ai/backend/internal/ingest"
	"github.com/risqyy/visualise-ai/backend/internal/logging"
	"github.com/risqyy/visualise-ai/backend/internal/mcptools"
	"github.com/risqyy/visualise-ai/backend/internal/mcptransport"
	"github.com/risqyy/visualise-ai/backend/internal/readapi"
	"github.com/risqyy/visualise-ai/backend/internal/render"
	"github.com/risqyy/visualise-ai/backend/internal/sse"
	"github.com/risqyy/visualise-ai/backend/internal/store"
)

// version is overridden at build time via -ldflags.
var version = "dev"

func main() {
	if err := run(); err != nil {
		// The logger may not exist yet when configuration fails.
		os.Stderr.WriteString("fatal: " + err.Error() + "\n")
		os.Exit(1)
	}
}

func run() error {
	cfg, err := config.Load()
	if err != nil {
		return err
	}

	logger := logging.New(cfg.LogLevel, cfg.LogFormat)
	logger.Info().Str("version", version).Str("addr", cfg.HTTPAddr).Msg("starting backend")

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	db, err := database.Open(ctx, cfg.DatabaseURL, cfg.DatabaseConnectTimeout, logger)
	if err != nil {
		return err
	}
	defer func() {
		if closeErr := database.Close(db); closeErr != nil {
			logger.Error().Err(closeErr).Msg("closing database failed")
		}
	}()

	checker := health.NewChecker(func(ctx context.Context) error {
		return database.Ping(ctx, db)
	})

	// The broker is the single publisher of the instance: ingestion calls it
	// once per committed event, and every open SSE connection fans out from it.
	// It is process-local by design — v0 runs exactly one backend, and anything
	// a subscriber misses is replayed from PostgreSQL rather than from memory.
	broker := sse.NewBroker(sse.BrokerOptions{Logger: logger})

	ingestHandler, err := ingest.NewHandler(ingest.HandlerOptions{
		Store:         store.New(db),
		Publisher:     broker,
		MaxEventBytes: cfg.MaxEventBytes,
		Logger:        logger,
	})
	if err != nil {
		return err
	}

	commandService, err := ingest.NewService(ingest.HandlerOptions{Store: store.New(db), Publisher: broker, MaxEventBytes: cfg.MaxEventBytes, Logger: logger})
	if err != nil {
		return err
	}
	var renderer *render.Service
	toolOptions := mcptools.Options{}
	if cfg.RenderEntryURL != "" {
		browser, err := render.NewChromium(cfg.RenderBrowserPath, cfg.RenderEntryURL)
		if err != nil {
			return err
		}
		renderer = render.New(store.New(db), browser, logger)
		toolOptions.Renderer = renderer
		defer func() {
			cleanup, cancel := context.WithTimeout(context.Background(), cfg.ShutdownTimeout)
			defer cancel()
			_ = renderer.Shutdown(cleanup)
		}()
	}
	domainTools, err := mcptools.New(db, commandService, toolOptions)
	if err != nil {
		return err
	}
	mcpHandler, err := mcptransport.New(mcptransport.Options{
		Register:       domainTools.Register,
		Version:        version,
		AllowedHosts:   cfg.MCPAllowedHosts,
		AllowedOrigins: cfg.MCPAllowedOrigins,
		RequestTimeout: cfg.MCPRequestTimeout,
		SessionTimeout: cfg.MCPSessionTimeout,
	})
	if err != nil {
		return err
	}
	router := httpapi.New(httpapi.Options{
		MCP:      mcpHandler,
		Logger:   logger,
		Health:   checker,
		Version:  version,
		Ingest:   ingestHandler,
		Read:     readapi.New(db),
		Feedback: store.New(db),
		Stream: sse.NewHandler(sse.HandlerOptions{
			Broker: broker,
			Reader: sse.NewEventReader(db),
			Logger: logger,
		}),
	})

	server := &http.Server{
		Addr:    cfg.HTTPAddr,
		Handler: router,
		// SSE connections are long lived, so no global write timeout is set.
		ReadHeaderTimeout: 10 * time.Second,
	}

	// Also close the listener/connections on a startup failure or a failed
	// graceful shutdown, before the deferred database cleanup runs.
	defer server.Close()
	defer checker.MarkNotBootstrapped()

	serverErr := make(chan error, 1)
	go func() {
		if listenErr := server.ListenAndServe(); listenErr != nil && !errors.Is(listenErr, http.ErrServerClosed) {
			serverErr <- listenErr
			return
		}
		serverErr <- nil
	}()

	// The router admits only probes until all startup work succeeds.
	if err := bootstrap(func() error { return store.Migrate(db.WithContext(ctx)) }, checker, logger); err != nil {
		return err
	}

	select {
	case err := <-serverErr:
		return err
	case <-ctx.Done():
		logger.Info().Msg("shutdown signal received")
	}

	checker.MarkNotBootstrapped()

	// Every open stream blocks on its subscription, so an SSE connection never
	// goes idle on its own and Shutdown would wait for the full timeout. Ending
	// the subscriptions first closes the streams in an orderly way and lets the
	// in-flight read and write requests drain normally.
	logger.Info().Int("streams", broker.Subscribers()).Msg("closing open event streams")
	broker.Shutdown()

	shutdownCtx, cancel := context.WithTimeout(context.Background(), cfg.ShutdownTimeout)
	defer cancel()
	if renderer != nil {
		if err := renderer.Shutdown(shutdownCtx); err != nil {
			return err
		}
	}
	if err := mcpHandler.Shutdown(shutdownCtx); err != nil {
		return err
	}
	if err := server.Shutdown(shutdownCtx); err != nil {
		return err
	}
	logger.Info().Msg("backend stopped")
	return <-serverErr
}

// bootstrap performs the startup work that must succeed before the backend is
// routed to.
//
// The schema is owned by the backend: GORM AutoMigrate is the only migration
// mechanism in v0. A failing migration returns an error, so the instance never
// marks itself bootstrapped, application routes and /readyz keep answering 503,
// and the process exits non-zero instead of serving against an unknown schema.
func bootstrap(migrate func() error, checker *health.Checker, logger zerolog.Logger) error {
	if err := migrate(); err != nil {
		logger.Error().Err(err).Msg("schema migration failed")
		return err
	}
	logger.Info().Msg("schema migrated")

	checker.MarkBootstrapped()
	logger.Info().Msg("backend is ready")
	return nil
}
