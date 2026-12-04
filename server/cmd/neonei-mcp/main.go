package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/CaeliaEve/NeoNEI/server/internal/mcp"
)

func main() {
	api := flag.String("api", "http://127.0.0.1:3002", "NeoNEI HTTP API base URL")
	exporter := flag.String("exporter-dir", "", "optional directory containing exporter connection.json")
	timeout := flag.Duration("timeout", 30*time.Second, "HTTP request timeout")
	flag.Parse()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	bridge, err := mcp.New(*api, *exporter, *timeout)
	if err == nil {
		// Closing stdin also unblocks the stdio reader on shutdown.
		go func() {
			<-ctx.Done()
			_ = os.Stdin.Close()
		}()
		err = bridge.Serve(ctx, os.Stdin, os.Stdout)
	}
	if err != nil && ctx.Err() == nil {
		fmt.Fprintln(os.Stderr, "neonei-mcp:", err)
		os.Exit(1)
	}
}
