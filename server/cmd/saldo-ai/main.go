// Command saldo-ai is the Saldo AI gateway: a small Home Assistant add-on that
// asks one AI provider for a category suggestion on behalf of Saldo.
//
// Usage:
//
//	saldo-ai [serve]     run the gateway (default)
//	saldo-ai healthcheck exit 0 when the local gateway answers /healthz
//	saldo-ai version     print the version
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/aigateway"
)

// version is set at build time: -ldflags "-X main.version=0.1.0".
var version = "0.1.0-dev"

const (
	listenAddr  = ":8099"
	optionsFile = "/data/options.json" // written by Home Assistant
	limitFile   = "/data/limit.json"   // the daily counter
)

func main() {
	cmd := "serve"
	if len(os.Args) > 1 {
		cmd = os.Args[1]
	}
	var err error
	switch cmd {
	case "serve":
		err = serve()
	case "healthcheck":
		err = healthcheck("127.0.0.1" + listenAddr)
	case "version", "--version", "-v":
		fmt.Println(version)
	default:
		fmt.Fprintf(os.Stderr, "usage: saldo-ai [serve|healthcheck|version]\n")
		os.Exit(2)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "saldo-ai:", err)
		os.Exit(1)
	}
}

func serve() error {
	ln, err := net.Listen("tcp", listenAddr)
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	log := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	slog.SetDefault(log)
	return run(ctx, ln, optionsFile, limitFile, log)
}

// run serves on ln until ctx ends. Options that are set but wrong (a missing
// key, a plain-http URL off the local network) stop it with an error in the
// log; no provider at all is a valid state: it runs and answers "off".
func run(ctx context.Context, ln net.Listener, optionsPath, limitPath string, log *slog.Logger) error {
	defer ln.Close()
	cfg, err := aigateway.LoadConfig(optionsPath)
	if err != nil {
		return err
	}
	p, err := cfg.Build()
	if err != nil {
		return err
	}
	if p == nil {
		log.Info("saldo-ai is off: no provider is chosen in the options", "version", version, "addr", ln.Addr().String())
	} else {
		log.Info("saldo-ai starting", "version", version, "addr", ln.Addr().String(), "provider", p.Name, "model", p.Model,
			"leaves_network", p.LeavesNetwork, "daily_limit", cfg.DailyLimit)
	}

	srv := &http.Server{
		Handler:           aigateway.NewHandler(cfg.SharedSecret, p, aigateway.NewLimiter(limitPath, cfg.DailyLimit, time.Now), log),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      90 * time.Second, // a classify waits up to 60 s for the provider
		IdleTimeout:       120 * time.Second,
		ErrorLog:          slog.NewLogLogger(log.Handler(), slog.LevelWarn),
	}
	errc := make(chan error, 1)
	go func() { errc <- srv.Serve(ln) }()
	select {
	case err := <-errc:
		return err
	case <-ctx.Done():
	}
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		return err
	}
	if err := <-errc; err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	log.Info("stopped")
	return nil
}

// healthcheck is for the Docker HEALTHCHECK: it calls /healthz on addr.
func healthcheck(addr string) error {
	client := &http.Client{Timeout: 3 * time.Second}
	resp, err := client.Get("http://" + addr + "/healthz")
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("healthz answered %s", resp.Status)
	}
	return nil
}
