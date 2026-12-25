// Command museums runs the museums backend (MiC cultural places compared with OSM):
// the HTTP API and the worker.
//
//	museums serve                    HTTP API on LISTEN_ADDR (default :8000)
//	museums worker [--once]          job loop: import, comparison, export
//	museums worker mic               download and import the MiC list now
//	museums worker osm-feed          register the OSM feed again and show its state
//	museums worker conflate|export   rebuild the comparison / write a PBF snapshot now
//	museums import LIST.json         import a local copy of the MiC list
//	museums healthcheck              exit 0 if the local API answers /healthz
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/giopera/museum-viewer/backend/internal/api"
	"github.com/giopera/museum-viewer/backend/internal/config"
	"github.com/giopera/museum-viewer/backend/internal/conflate"
	"github.com/giopera/museum-viewer/backend/internal/db"
	"github.com/giopera/museum-viewer/backend/internal/export"
	"github.com/giopera/museum-viewer/backend/internal/mic"
	"github.com/giopera/museum-viewer/backend/internal/osmfeed"
	"github.com/giopera/museum-viewer/backend/internal/worker"
)

const usage = `usage: museums serve | museums worker [--once] [loop|mic|osm-feed|conflate|export] | museums import LIST.json | museums healthcheck`

func main() {
	slog.SetDefault(slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelInfo})))
	args := os.Args[1:]
	if len(args) == 0 {
		fmt.Fprintln(os.Stderr, usage)
		os.Exit(2)
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	var err error
	switch args[0] {
	case "serve", "api":
		err = serve(ctx)
	case "worker":
		err = runWorker(ctx, args[1:])
	case "import":
		err = importFile(ctx, args[1:])
	case "healthcheck":
		err = healthcheck()
	default:
		fmt.Fprintln(os.Stderr, usage)
		os.Exit(2)
	}
	if err != nil && !errors.Is(err, context.Canceled) {
		slog.Error("fatal", "err", err)
		os.Exit(1)
	}
}

func serve(ctx context.Context) error {
	cfg := config.Load()
	// Create/upgrade the schema before serving (waits for the database).
	pool, err := db.Connect(ctx, poolURL(cfg.DatabaseURL), 10, 0)
	if err != nil {
		return err
	}
	defer pool.Close()
	if err := db.Migrate(ctx, pool); err != nil {
		return err
	}
	srv := &http.Server{
		Addr:              cfg.ListenAddr,
		Handler:           api.New(cfg, pool),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
	}
	go func() {
		<-ctx.Done()
		sctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		srv.Shutdown(sctx)
	}()
	slog.Info("API listening", "addr", cfg.ListenAddr)
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

// poolURL adds a short connect timeout for the API (a down database answers 503 quickly).
func poolURL(u string) string {
	if strings.Contains(u, "connect_timeout") {
		return u
	}
	sep := "?"
	if strings.Contains(u, "?") {
		sep = "&"
	}
	if strings.HasPrefix(u, "postgres://") || strings.HasPrefix(u, "postgresql://") {
		return u + sep + "connect_timeout=5"
	}
	return u + " connect_timeout=5"
}

func printJSON(v any) {
	b, _ := json.MarshalIndent(v, "", "  ")
	fmt.Println(string(b))
}

func runWorker(ctx context.Context, args []string) error {
	once := false
	cmd := "loop"
	for _, a := range args {
		switch a {
		case "--once":
			once = true
		case "loop", "mic", "osm-feed", "conflate", "export":
			cmd = a
		default:
			return fmt.Errorf("unknown worker argument %q\n%s", a, usage)
		}
	}
	cfg := config.Load()
	if err := os.MkdirAll(cfg.DataDir, 0o755); err != nil {
		return err
	}
	pool, err := db.Connect(ctx, cfg.DatabaseURL, 4, 0)
	if err != nil {
		return err
	}
	defer pool.Close()
	if err := db.Migrate(ctx, pool); err != nil {
		return err
	}
	switch cmd {
	case "mic":
		_, err = mic.Run(ctx, cfg, pool, true)
		return err
	case "osm-feed":
		sub, err := osmfeed.Register(ctx, cfg)
		if err != nil {
			return err
		}
		printJSON(sub)
		if _, err := osmfeed.EnsureView(ctx, cfg, pool); err != nil {
			return err
		}
		st, err := osmfeed.Sync(ctx, cfg, pool)
		fmt.Println(st)
		return err
	case "conflate":
		stats, err := conflate.Run(ctx, cfg, pool)
		if err == nil {
			printJSON(stats)
		}
		return err
	case "export":
		path, err := export.Run(ctx, cfg, pool)
		if err == nil {
			fmt.Println(path)
		}
		return err
	}
	worker.New(cfg, pool).Loop(ctx, once)
	return nil
}

func healthcheck() error {
	addr := config.Load().ListenAddr
	if strings.HasPrefix(addr, ":") {
		addr = "127.0.0.1" + addr
	}
	c := &http.Client{Timeout: 5 * time.Second}
	resp, err := c.Get("http://" + addr + "/healthz")
	if err != nil {
		return err
	}
	resp.Body.Close()
	if resp.StatusCode != 200 {
		return fmt.Errorf("healthz: HTTP %d", resp.StatusCode)
	}
	return nil
}

// importFile imports a local copy of the MiC list (for tests).
func importFile(ctx context.Context, args []string) error {
	if len(args) != 1 {
		return fmt.Errorf("%s", usage)
	}
	cfg := config.Load()
	pool, err := db.Connect(ctx, cfg.DatabaseURL, 4, 0)
	if err != nil {
		return err
	}
	defer pool.Close()
	if err := db.Migrate(ctx, pool); err != nil {
		return err
	}
	f, err := os.Open(args[0])
	if err != nil {
		return err
	}
	defer f.Close()
	places, err := mic.Parse(f)
	if err != nil {
		return err
	}
	_, err = mic.Store(ctx, cfg, pool, places, "", "", true)
	return err
}
