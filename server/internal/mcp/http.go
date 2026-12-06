package mcp

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
)

type Bridge struct {
	api, exporterDir string
	client           *http.Client
	tools            []tool
}

func New(api, exporterDir string, timeout time.Duration) (*Bridge, error) {
	base, err := url.Parse(api)
	if err != nil || (base.Scheme != "http" && base.Scheme != "https") || base.Hostname() == "" ||
		base.User != nil || base.RawQuery != "" || base.Fragment != "" || base.ForceQuery {
		return nil, errors.New("--api must be an HTTP(S) base URL without credentials, query or fragment")
	}
	if timeout <= 0 {
		return nil, errors.New("--timeout must be positive")
	}
	return &Bridge{strings.TrimRight(base.String(), "/"), exporterDir, &http.Client{
		Timeout: timeout,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}, tools(exporterDir != "")}, nil
}

func (b *Bridge) exporter() (string, string, error) {
	raw, err := os.ReadFile(filepath.Join(b.exporterDir, "connection.json"))
	if err != nil {
		return "", "", fmt.Errorf("read exporter connection: %w", err)
	}
	var conn struct {
		Protocol int    `json:"protocol"`
		Port     int    `json:"port"`
		Token    string `json:"token"`
	}
	if json.Unmarshal(raw, &conn) != nil || conn.Protocol != 1 ||
		conn.Port < 1 || conn.Port > 65535 || strings.TrimSpace(conn.Token) == "" ||
		strings.ContainsAny(conn.Token, "\r\n") {
		return "", "", errors.New("invalid exporter connection.json")
	}
	return fmt.Sprintf("http://127.0.0.1:%d", conn.Port), conn.Token, nil
}

func (b *Bridge) call(ctx context.Context, name string, args map[string]any) callResult {
	method, base, path, token := http.MethodGet, b.api, "/api/v1", ""
	query := url.Values{}
	addQuery := func(keys ...string) {
		for _, key := range keys {
			if v, ok := args[key]; ok {
				query.Set(key, fmt.Sprint(v))
			}
		}
	}
	addSegment := func(key string) bool {
		v, ok := args[key].(string)
		if !ok || v == "" || v == "." || v == ".." {
			return false
		}
		path += "/" + url.PathEscape(v)
		return true
	}
	switch name {
	case "neonei_meta":
		path += "/meta"
	case "neonei_search":
		path += "/search"
		addQuery("q", "lang", "limit")
	case "neonei_item", "neonei_recipes":
		path += "/items"
		if !addSegment("id") {
			return textResult("Invalid item ID", true)
		}
		addQuery("lang")
		if name == "neonei_recipes" {
			path += "/recipes"
			addQuery("direction", "category", "adapter", "voltageTier", "page", "limit")
		}
	case "neonei_domain":
		path += "/domains"
		if args["domain"] != nil {
			if !addSegment("domain") {
				return textResult("Invalid domain", true)
			}
			addQuery("lang")
			if args["id"] != nil {
				if !addSegment("id") {
					return textResult("Invalid domain record ID", true)
				}
			} else {
				addQuery("q", "page", "limit")
			}
		}
	case "neonei_plan":
		method, path = http.MethodPost, path+"/flow/expand"
	case "exporter_status", "exporter_export", "exporter_job":
		var err error
		base, token, err = b.exporter()
		if err != nil {
			return textResult(err.Error(), true)
		}
		path = "/" + strings.TrimPrefix(name, "exporter_")
		if name == "exporter_export" {
			method = http.MethodPost
		} else if name == "exporter_job" {
			addQuery("id")
		}
	}
	endpoint := base + path
	if len(query) != 0 {
		endpoint += "?" + query.Encode()
	}
	var body io.Reader
	if method == http.MethodPost {
		raw, err := json.Marshal(args)
		if err != nil {
			return textResult(err.Error(), true)
		}
		body = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, endpoint, body)
	if err != nil {
		return textResult(err.Error(), true)
	}
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	res, err := b.client.Do(req)
	if err != nil {
		return textResult(err.Error(), true)
	}
	defer res.Body.Close()
	const maxResponse = 16 << 20
	raw, err := io.ReadAll(io.LimitReader(res.Body, maxResponse+1))
	switch {
	case err != nil:
		return textResult(err.Error(), true)
	case len(raw) > maxResponse:
		return textResult("HTTP response exceeded 16 MiB", true)
	case res.StatusCode < 200 || res.StatusCode >= 300:
		return textResult(fmt.Sprintf("HTTP %d: %s", res.StatusCode, raw), true)
	default:
		return textResult(string(raw), false)
	}
}
