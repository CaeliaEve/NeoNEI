// Package store opens and queries published NeoNEI catalogs.
package store

import (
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
	if err := dump.CheckPath(catalogRoot); err != nil {
		return nil, err
	}
	path := filepath.Join(catalogRoot, "current.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var current struct {
		CatalogID string `json:"catalogId"`
	}
	if err := json.Unmarshal(raw, &current); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	if err := dump.CheckName(current.CatalogID); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	snapshot := filepath.Join(catalogRoot, "snapshots", current.CatalogID)
	// Recipe lookups touch scattered pages. Map immutable snapshots so repeated
	// reads can use the OS page cache without copying pages into SQLite's cache.
	db, err := openDB(filepath.Join(snapshot, "catalog.db"), "mode=ro&immutable=1&_pragma=mmap_size(1073741824)")
	if err != nil {
		return nil, err
	}
	s := &Store{db: db, id: current.CatalogID, atlasDir: filepath.Join(snapshot, "atlases")}
	if err := db.QueryRow(`SELECT value FROM meta WHERE key='defaultLocale'`).Scan(&s.defaultLocale); err != nil {
		db.Close()
		return nil, fmt.Errorf("open catalog %q: %w", s.id, err)
	}
	return s, nil
}

func (s *Store) CatalogID() string { return s.id }
func (s *Store) AtlasDir() string  { return s.atlasDir }
func (s *Store) Close() error      { return s.db.Close() }
