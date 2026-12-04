package api

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"sync"
	"time"

	"github.com/CaeliaEve/NeoNEI/server/internal/store"
)

type snapshot struct {
	store   *store.Store
	handler http.Handler
	id      string
}

// Reloader owns the active immutable snapshot. Requests hold a read lock until
// they finish; opening and checking a replacement doesn't take that lock.
type Reloader struct {
	root   string
	check  sync.Mutex // serialize checks and shutdown
	mu     sync.RWMutex
	active *snapshot
}

func NewReloader(ctx context.Context, root string) (*Reloader, error) {
	r := &Reloader{root: root}
	id, err := store.CurrentCatalogID(root)
	if err != nil {
		return nil, err
	}
	r.active, err = r.open(ctx, id)
	return r, err
}

func (r *Reloader) open(ctx context.Context, id string) (*snapshot, error) {
	st, err := store.OpenSnapshot(ctx, r.root, id)
	if err != nil {
		return nil, err
	}
	if err := st.Verify(ctx); err != nil {
		_ = st.Close()
		return nil, fmt.Errorf("verify catalog %q: %w", id, err)
	}
	return &snapshot{st, NewHandler(st), id}, nil
}

func (r *Reloader) CatalogID() string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	if r.active == nil {
		return ""
	}
	return r.active.id
}

func (r *Reloader) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	if r.active == nil {
		http.Error(w, "Catalog is closed.", http.StatusServiceUnavailable)
		return
	}
	r.active.handler.ServeHTTP(w, req)
}

// Check follows current.json. An invalid candidate leaves the active snapshot
// untouched; the next check can retry it or load a newer publication.
func (r *Reloader) Check(ctx context.Context) error {
	r.check.Lock()
	defer r.check.Unlock()
	old := r.active
	if old == nil {
		return nil
	}
	id, err := store.CurrentCatalogID(r.root)
	if err != nil || id == old.id {
		return err
	}
	next, err := r.open(ctx, id)
	if err != nil {
		return err
	}
	// A compile can publish again while SQLite is checking the candidate.
	// Skip a superseded snapshot and follow the latest one on the next tick.
	current, err := store.CurrentCatalogID(r.root)
	if err != nil || current != id || ctx.Err() != nil {
		_ = next.store.Close()
		if err != nil {
			return err
		}
		return ctx.Err()
	}
	r.mu.Lock()
	r.active = next
	r.mu.Unlock()
	return old.store.Close()
}

func (r *Reloader) Watch(ctx context.Context, interval time.Duration) {
	if interval <= 0 {
		return
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	var lastError string
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if err := r.Check(ctx); err != nil && ctx.Err() == nil {
				if lastError != err.Error() {
					log.Printf("reload catalog (serving %q): %v", r.CatalogID(), err)
					lastError = err.Error()
				}
			} else {
				lastError = ""
			}
		}
	}
}

func (r *Reloader) Close() error {
	r.check.Lock()
	defer r.check.Unlock()
	r.mu.Lock()
	old := r.active
	r.active = nil
	r.mu.Unlock()
	if old == nil {
		return nil
	}
	return old.store.Close()
}
