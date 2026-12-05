package api

import (
	"errors"
	"io/fs"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
)

// NewWebHandler serves the built frontend alongside the catalog handler.
// The caller owns root; a nil root leaves the catalog handler unchanged.
func NewWebHandler(catalog http.Handler, root *os.Root) http.Handler {
	if root == nil {
		return catalog
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := r.URL.Path
		if p == "/api/v1" || strings.HasPrefix(p, "/api/v1/") ||
			p == "/assets/atlases" || strings.HasPrefix(p, "/assets/atlases/") {
			catalog.ServeHTTP(w, r)
			return
		}
		const allow = "GET, HEAD, OPTIONS"
		switch r.Method {
		case http.MethodGet, http.MethodHead:
		case http.MethodOptions:
			w.Header().Set("Allow", allow)
			w.WriteHeader(http.StatusNoContent)
			return
		default:
			w.Header().Set("Allow", allow)
			http.Error(w, "Method not allowed.", http.StatusMethodNotAllowed)
			return
		}

		// Check the decoded path before looking up files or applying SPA fallback.
		if !strings.HasPrefix(p, "/") || p != path.Clean(p) || strings.ContainsAny(p, "\\\x00") {
			http.NotFound(w, r)
			return
		}
		name := strings.TrimPrefix(p, "/")
		if name == "" {
			name = "index.html"
		}
		err := serveWebFile(w, r, root, name)
		if errors.Is(err, fs.ErrNotExist) && !isStaticAssetPath(name) {
			err = serveWebFile(w, r, root, "index.html")
		}
		if err != nil {
			http.NotFound(w, r)
		}
	})
}

func isStaticAssetPath(name string) bool {
	if name == "assets" || strings.HasPrefix(name, "assets/") {
		return true
	}
	switch strings.ToLower(path.Ext(name)) {
	case ".js", ".mjs", ".css", ".map", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".ico",
		".woff", ".woff2", ".ttf", ".eot", ".json", ".txt", ".xml", ".wasm", ".html", ".htm":
		return true
	default:
		return false
	}
}

func serveWebFile(w http.ResponseWriter, r *http.Request, root *os.Root, name string) error {
	local, err := filepath.Localize(name)
	if err != nil {
		// Unrepresentable OS filenames (e.g. colons in SPA routes on Windows) cannot match any static file.
		return fs.ErrNotExist
	}
	// Skip directories and special files, including FIFOs that can block on open.
	info, err := root.Stat(local)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return fs.ErrInvalid
	}
	f, err := root.Open(local)
	if err != nil {
		return err
	}
	defer f.Close()
	info, err = f.Stat()
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return fs.ErrInvalid
	}
	switch {
	case strings.EqualFold(name, "index.html"):
		w.Header().Set("Cache-Control", "no-cache")
	case strings.HasPrefix(name, "assets/"):
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	}
	http.ServeContent(w, r, path.Base(name), info.ModTime(), f)
	return nil
}
