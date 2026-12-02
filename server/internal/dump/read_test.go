package dump

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestStreamLineLimit(t *testing.T) {
	dir := t.TempDir()
	const start, end = `{"message":"`, `"}`
	for _, size := range []int{16 << 20, 16<<20 + 1} {
		message := strings.Repeat("x", size-len(start)-len(end))
		path := filepath.Join(dir, "diagnostics.jsonl")
		if err := os.WriteFile(path, []byte(start+message+end+"\r\n"), 0644); err != nil {
			t.Fatal(err)
		}
		visited := false
		err := StreamDiagnostics(dir, func(d Diagnostic) error {
			visited = true
			if d.Message != message {
				t.Error("message changed while reading")
			}
			return nil
		})
		if size == 16<<20 && (err != nil || !visited) {
			t.Fatalf("16 MiB line: %v, visited: %v", err, visited)
		}
		if size > 16<<20 && (err == nil || visited) {
			t.Fatalf("oversized line: %v, visited: %v", err, visited)
		}
	}
}

func TestReadManifestValidation(t *testing.T) {
	dir := t.TempDir()
	if _, err := ReadManifest(dir); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("missing manifest: %v", err)
	}
	for _, raw := range []string{
		`{"format":"other","version":1}`, `{"format":"neonei.dump","version":2}`, `{"format":"neonei.dump","version":1,"dumpId":"../outside"}`,
	} {
		if err := os.WriteFile(filepath.Join(dir, "manifest.json"), []byte(raw), 0644); err != nil {
			t.Fatal(err)
		}
		if _, err := ReadManifest(dir); err == nil {
			t.Errorf("accepted manifest %s", raw)
		}
	}
	for _, path := range []string{"../dump", `dump\..\other`, `C:..\dump`} {
		if err := CheckPath(path); err == nil {
			t.Errorf("accepted path traversal %q", path)
		}
	}
}
