package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/CaeliaEve/NeoNEI/server/internal/api"
	"github.com/CaeliaEve/NeoNEI/server/internal/compile"
	"github.com/CaeliaEve/NeoNEI/server/internal/store"
)

const (
	compileUsage = "compile --dump <dir> [--locale <dir-or-file>]... [--icons <dir-or-tar>] --out <catalog-root>"
	inspectUsage = "inspect --catalog <catalog-root>"
	serveUsage   = "serve --catalog <catalog-root> [--addr 127.0.0.1:3002] [--reload-interval 2s] [--web-dir <dist-dir>]"
)

func main() {
	if err := run(os.Args[1:]); err != nil && !errors.Is(err, flag.ErrHelp) {
		fmt.Fprintln(os.Stderr, "neonei:", err)
		os.Exit(1)
	}
}

func run(args []string) error {
	if len(args) == 0 {
		return errors.New("expected compile, inspect, or serve; see neonei --help")
	}
	switch args[0] {
	case "help", "-h", "--help":
		fmt.Fprintf(os.Stderr, "Usage:\n  neonei %s\n  neonei %s\n  neonei %s\n", compileUsage, inspectUsage, serveUsage)
		return nil
	case "compile":
		return compileCatalog(args[1:])
	case "inspect", "serve":
		return useCatalog(args[0], args[1:])
	default:
		return fmt.Errorf("unknown command %q; see neonei --help", args[0])
	}
}

type localeInputs []string

func (l *localeInputs) String() string { return strings.Join(*l, ", ") }
func (l *localeInputs) Set(value string) error {
	*l = append(*l, value)
	return nil
}

func parseFlags(fs *flag.FlagSet, args []string, syntax string) error {
	fs.SetOutput(io.Discard)
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			fmt.Fprintln(os.Stderr, "Usage: neonei", syntax)
		}
		return err
	}
	if fs.NArg() != 0 {
		return fmt.Errorf("%s: unexpected argument %q", fs.Name(), fs.Arg(0))
	}
	return nil
}

func compileCatalog(args []string) error {
	var opts compile.Options
	var locales localeInputs
	fs := flag.NewFlagSet("compile", flag.ContinueOnError)
	fs.StringVar(&opts.DumpDir, "dump", "", "main dump directory")
	fs.Var(&locales, "locale", "additional locale dump directory or .jsonl.gz file (repeatable)")
	fs.StringVar(&opts.IconsInput, "icons", "", "icons dump directory or tar file")
	fs.StringVar(&opts.OutDir, "out", "", "catalog output directory")
	if err := parseFlags(fs, args, compileUsage); err != nil {
		return err
	}
	if opts.DumpDir == "" || opts.OutDir == "" {
		return errors.New("compile requires --dump and --out")
	}
	opts.LocaleInputs = locales
	result, err := compile.Compile(opts)
	if err != nil {
		return err
	}
	return json.NewEncoder(os.Stdout).Encode(result)
}

func useCatalog(command string, args []string) error {
	fs := flag.NewFlagSet(command, flag.ContinueOnError)
	root := fs.String("catalog", "", "catalog root directory")
	usage, address := inspectUsage, "127.0.0.1:3002"
	var reloadInterval time.Duration
	var webDir string
	var webDirSet bool
	if command == "serve" {
		usage = serveUsage
		fs.StringVar(&address, "addr", address, "HTTP listen address")
		fs.DurationVar(&reloadInterval, "reload-interval", 2*time.Second, "catalog pointer check interval (0 disables)")
		fs.Func("web-dir", "built frontend directory (auto-detected; empty or none disables)", func(value string) error {
			webDir, webDirSet = value, true
			return nil
		})
	}
	if err := parseFlags(fs, args, usage); err != nil {
		return err
	}
	if *root == "" {
		return fmt.Errorf("%s requires --catalog", command)
	}
	if command == "serve" {
		if reloadInterval < 0 {
			return errors.New("--reload-interval cannot be negative")
		}
		webRoot, err := resolveWebRoot(webDir, webDirSet)
		if err != nil {
			return err
		}
		if webRoot != nil {
			defer webRoot.Close()
		}
		return serve(*root, address, reloadInterval, webRoot)
	}
	st, err := store.OpenCatalog(*root)
	if err != nil {
		return err
	}
	defer st.Close()
	meta, err := st.Meta()
	if err != nil {
		return err
	}
	return json.NewEncoder(os.Stdout).Encode(meta)
}

func resolveWebRoot(dir string, explicit bool) (*os.Root, error) {
	if explicit {
		if dir == "" || dir == "none" {
			return nil, nil
		}
		root, err := openWebRoot(dir)
		if err != nil {
			return nil, fmt.Errorf("--web-dir %q: %w", dir, err)
		}
		return root, nil
	}
	if root, err := openWebRoot(filepath.Join("web", "dist")); err == nil {
		return root, nil
	}
	if exe, err := os.Executable(); err == nil {
		if root, err := openWebRoot(filepath.Join(filepath.Dir(exe), "..", "web", "dist")); err == nil {
			return root, nil
		}
	}
	return nil, nil
}

func openWebRoot(dir string) (*os.Root, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	info, err := root.Stat("index.html")
	if err != nil {
		root.Close()
		return nil, fmt.Errorf("expected index.html in the frontend directory: %w", err)
	}
	if !info.Mode().IsRegular() {
		root.Close()
		return nil, errors.New("index.html is not a regular file")
	}
	return root, nil
}

func serve(root, address string, reloadInterval time.Duration, webRoot *os.Root) error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	reloader, err := api.NewReloader(ctx, root)
	if err != nil {
		return err
	}
	defer reloader.Close()
	listener, err := net.Listen("tcp", address)
	if err != nil {
		return err
	}
	srv := &http.Server{
		Handler:           api.NewWebHandler(reloader, webRoot),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
	fmt.Fprintf(os.Stderr, "neonei: listening on %s (catalogId=%s)\n", listener.Addr(), reloader.CatalogID())
	watched := make(chan struct{})
	go func() {
		defer close(watched)
		reloader.Watch(ctx, reloadInterval)
	}()
	defer func() {
		stop()
		<-watched
	}()
	served := make(chan error, 1)
	go func() { served <- srv.Serve(listener) }()
	select {
	case err := <-served:
		return err
	case <-ctx.Done():
		stop()
		shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := srv.Shutdown(shutdown); err != nil {
			_ = srv.Close()
			return err
		}
		if err := <-served; !errors.Is(err, http.ErrServerClosed) {
			return err
		}
		return nil
	}
}
