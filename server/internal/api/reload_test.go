package api_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/CaeliaEve/NeoNEI/server/internal/api"
	"github.com/CaeliaEve/NeoNEI/server/internal/compile"
	"github.com/CaeliaEve/NeoNEI/server/internal/dump"
	"github.com/CaeliaEve/NeoNEI/server/internal/store"
)

func TestCatalogReload(t *testing.T) {
	root := t.TempDir()
	publish := func(id, key, name string) string {
		t.Helper()
		dir := t.TempDir()
		check(t, os.MkdirAll(filepath.Join(dir, "locales"), 0755))
		manifest := dump.Manifest{Format: "neonei.dump", Version: 1, DumpID: id, Mode: "data", Locale: "en_US"}
		check(t, os.WriteFile(filepath.Join(dir, "manifest.json"), must(json.Marshal(manifest))(t), 0644))
		writeLines(t, dir, "items.jsonl.gz", dump.Item{Key: key, Registry: "fixture:" + id, ModID: "fixture"})
		writeLines[dump.Fluid](t, dir, "fluids.jsonl.gz")
		writeLines[dump.OreGroup](t, dir, "ore_dict.jsonl.gz")
		writeLines[dump.Category](t, dir, "categories.jsonl.gz")
		writeLines[dump.Recipe](t, dir, "recipes.jsonl.gz")
		writeLines(t, dir, "locales/en_US.jsonl.gz", dump.LocaleEntry{Kind: "item", Key: key, Name: name})
		return must(compile.Compile(compile.Options{DumpDir: dir, OutDir: root}))(t).CatalogID
	}
	const aKey, bKey, cKey = "fixture:a@0", "fixture:b@0", "fixture:c@0"
	itemPath := func(key string) string { return itemsPath + "/" + entityID("i_", key) }
	a := publish("a", aKey, "Snapshot A")
	r := must(api.NewReloader(t.Context(), root))(t)
	t.Cleanup(func() { _ = r.Close() })

	get := func(path string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		return rec
	}
	assertSnapshot := func(id, key, name string) {
		t.Helper()
		health := get("/api/v1/health")
		var state map[string]string
		check(t, json.Unmarshal(health.Body.Bytes(), &state))
		if health.Code != http.StatusOK || state["catalogId"] != id || health.Header().Get("ETag") != `"`+id+`"` {
			t.Fatalf("health: %d %s (%s)", health.Code, health.Body, health.Header().Get("ETag"))
		}
		item := get(itemPath(key))
		var data store.ItemDetail
		check(t, json.Unmarshal(item.Body.Bytes(), &data))
		if item.Code != http.StatusOK || data.Name != name {
			t.Fatalf("item: %d %s", item.Code, item.Body)
		}
	}
	assertSnapshot(a, aKey, "Snapshot A")
	b := publish("b", bKey, "Snapshot B")

	// Hold a response open while the replacement is verified and swapped.
	rec := &heldResponse{httptest.NewRecorder(), make(chan struct{}), make(chan struct{})}
	go r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, itemPath(aKey), nil))
	select {
	case <-rec.started:
	case <-time.After(5 * time.Second):
		close(rec.release)
		t.Fatal("request did not start")
	}
	done := make(chan error, 1)
	go func() { done <- r.Check(t.Context()) }()
	select {
	case err := <-done:
		close(rec.release)
		t.Fatalf("reload completed before the request drained: %v", err)
	case <-time.After(50 * time.Millisecond):
		close(rec.release)
	}
	check(t, <-done)
	if rec.Code != http.StatusOK || rec.Header().Get("ETag") != `"`+a+`"` {
		t.Fatalf("in-flight response changed snapshots: %d %s", rec.Code, rec.Body)
	}
	assertSnapshot(b, bKey, "Snapshot B")
	if outdated := get(itemPath(aKey)); outdated.Code != http.StatusNotFound {
		t.Fatalf("old item still served: %d %s", outdated.Code, outdated.Body)
	}

	broken := filepath.Join(root, "snapshots", "broken")
	check(t, os.MkdirAll(broken, 0755))
	check(t, os.WriteFile(filepath.Join(broken, "catalog.db"), []byte("not a SQLite database"), 0644))
	check(t, os.WriteFile(filepath.Join(root, "current.json"), []byte(`{"catalogId":"broken"}`), 0644))
	if err := r.Check(t.Context()); err == nil {
		t.Fatal("accepted a damaged snapshot")
	}
	assertSnapshot(b, bKey, "Snapshot B")

	partial := filepath.Join(root, "snapshots", "partial")
	check(t, os.MkdirAll(partial, 0755))
	db := must(store.CreateDB(filepath.Join(partial, "catalog.db")))(t)
	_, err := db.Exec(`INSERT INTO meta VALUES ('defaultLocale', 'en_US'); DROP TABLE items`)
	check(t, err)
	check(t, db.Close())
	check(t, os.WriteFile(filepath.Join(root, "current.json"), []byte(`{"catalogId":"partial"}`), 0644))
	if err := r.Check(t.Context()); err == nil {
		t.Fatal("accepted a partial catalog with readable metadata")
	}
	assertSnapshot(b, bKey, "Snapshot B")

	c := publish("c", cKey, "Snapshot C")
	watchCtx, cancel := context.WithCancel(t.Context())
	watchDone := make(chan struct{})
	go func() {
		defer close(watchDone)
		r.Watch(watchCtx, time.Millisecond)
	}()
	defer func() { cancel(); <-watchDone }()
	deadline := time.Now().Add(5 * time.Second)
	for r.CatalogID() != c && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	assertSnapshot(c, cKey, "Snapshot C")
}

type heldResponse struct {
	*httptest.ResponseRecorder
	started, release chan struct{}
}

func (w *heldResponse) Write(p []byte) (int, error) {
	close(w.started)
	<-w.release
	return w.ResponseRecorder.Write(p)
}
