// Package store opens and queries published NeoNEI catalogs.
package store

import (
	"context"
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"github.com/CaeliaEve/NeoNEI/server/internal/dump"
	_ "modernc.org/sqlite"
)

//go:embed schema.sql
var schema string

var ErrNotFound = errors.New("catalog record not found")

type Store struct {
	db                          *sql.DB
	id, atlasDir, defaultLocale string
	producers                   recipeMetadataCache
	domains                     domainIconCache
}

func openDB(path, params string) (*sql.DB, error) {
	abs, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	slash := filepath.ToSlash(abs)
	if !strings.HasPrefix(slash, "/") {
		slash = "/" + slash
	}
	uri := url.URL{Scheme: "file", Path: slash, RawQuery: params}
	return sql.Open("sqlite", uri.String())
}

// CreateDB initializes a database in a new, unpublished snapshot directory.
func CreateDB(path string) (*sql.DB, error) {
	db, err := openDB(path, "mode=rwc")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(`PRAGMA page_size = 16384`); err != nil {
		db.Close()
		return nil, err
	}
	if _, err := db.Exec(schema); err != nil {
		db.Close()
		return nil, err
	}
	return db, nil
}

func OpenCatalog(catalogRoot string) (*Store, error) {
	id, err := CurrentCatalogID(catalogRoot)
	if err != nil {
		return nil, err
	}
	return OpenSnapshot(context.Background(), catalogRoot, id)
}

func CurrentCatalogID(catalogRoot string) (string, error) {
	if err := dump.CheckPath(catalogRoot); err != nil {
		return "", err
	}
	path := filepath.Join(catalogRoot, "current.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	var current struct {
		CatalogID string `json:"catalogId"`
	}
	if err := json.Unmarshal(raw, &current); err != nil {
		return "", fmt.Errorf("%s: %w", path, err)
	}
	if err := dump.CheckName(current.CatalogID); err != nil {
		return "", fmt.Errorf("%s: %w", path, err)
	}
	return current.CatalogID, nil
}

func OpenSnapshot(ctx context.Context, catalogRoot, id string) (*Store, error) {
	if err := dump.CheckPath(catalogRoot); err != nil {
		return nil, err
	}
	if err := dump.CheckName(id); err != nil {
		return nil, err
	}
	snapshot := filepath.Join(catalogRoot, "snapshots", id)
	// Recipe lookups touch scattered pages. Map immutable snapshots so repeated
	// reads can use the OS page cache without copying pages into SQLite's cache.
	db, err := openDB(filepath.Join(snapshot, "catalog.db"), "mode=ro&immutable=1&_pragma=mmap_size(1073741824)")
	if err != nil {
		return nil, err
	}
	s := &Store{db: db, id: id, atlasDir: filepath.Join(snapshot, "atlases")}
	if err := db.QueryRowContext(ctx, `SELECT value FROM meta WHERE key='defaultLocale'`).Scan(&s.defaultLocale); err != nil {
		db.Close()
		return nil, fmt.Errorf("open catalog %q: %w", s.id, err)
	}
	return s, nil
}

// Verify checks a candidate before it replaces a serving snapshot.
func (s *Store) Verify(ctx context.Context) error {
	var result string
	if err := s.db.QueryRowContext(ctx, `PRAGMA quick_check(1)`).Scan(&result); err != nil {
		return err
	}
	if result != "ok" {
		return fmt.Errorf("SQLite quick_check: %s", result)
	}
	// Resolve every catalog table as well: an otherwise valid empty or partial
	// database can pass quick_check. LIMIT 0 avoids reading the catalog rows.
	rows, err := s.db.QueryContext(ctx, `SELECT 1 FROM items, fluids, i18n, search_fts, ore_dict,
		groups, categories, recipes, recipe_edges, domain_records, domain_item_links LIMIT 0`)
	if err != nil {
		return err
	}
	return rows.Close()
}

func (s *Store) CatalogID() string { return s.id }
func (s *Store) AtlasDir() string  { return s.atlasDir }
func (s *Store) Close() error      { return s.db.Close() }
