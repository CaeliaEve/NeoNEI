package mcp

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

type wireResponse struct {
	Version string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  json.RawMessage `json:"result"`
	Error   *rpcError       `json:"error"`
}

func exchange(t *testing.T, b *Bridge, messages string) []wireResponse {
	t.Helper()
	var out bytes.Buffer
	if err := b.Serve(t.Context(), strings.NewReader(messages), &out); err != nil {
		t.Fatal(err)
	}
	var responses []wireResponse
	for _, line := range bytes.Split(bytes.TrimSpace(out.Bytes()), []byte("\n")) {
		if len(line) == 0 {
			continue
		}
		var r wireResponse
		if err := json.Unmarshal(line, &r); err != nil || r.Version != "2.0" {
			t.Fatalf("invalid response: %q: %v", line, err)
		}
		responses = append(responses, r)
	}
	return responses
}

func resultAs[T any](t *testing.T, response wireResponse) T {
	t.Helper()
	var result T
	if response.Error != nil {
		t.Fatalf("unexpected RPC error: %+v", response.Error)
	}
	if err := json.Unmarshal(response.Result, &result); err != nil {
		t.Fatalf("invalid result %s: %v", response.Result, err)
	}
	return result
}

func TestStdioLifecycleAndToolHTTP(t *testing.T) {
	const planner = `{"amount":2.5,"baseBus":["minecraft:coal@0"],"defaultCoil":"nichrome","defaultPreset":"lcr","excludeCategories":["recycling"],"lang":"zh_CN","maxDepth":3,"maxInputs":{"minecraft:coal@0":10},"maxNodes":40,"maxTotalEu":8192,"maxVoltageTier":"LV","mode":"rate","objective":"min_eu","overrides":{"i_plate":"r_preferred"},"preferAdapters":["witchery"],"target":"i_plate","timeUnit":"s"}`
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		wantQuery := ""
		switch r.URL.EscapedPath() {
		case "/api/v1/meta":
		case "/api/v1/search":
			wantQuery = "lang=zh_CN&limit=5&q=%E9%92%A2+%26+oil"
		case "/api/v1/items/f_oil":
			wantQuery = "lang=zh_CN"
		case "/api/v1/items/i_plate/recipes":
			wantQuery = "adapter=witchery&category=brew&direction=produce&lang=zh_CN&limit=4&page=2&voltageTier=LV"
		case "/api/v1/domains":
		case "/api/v1/domains/gt_underground_fluids":
			wantQuery = "lang=zh_CN&limit=4&page=2&q=oil"
		case "/api/v1/domains/cropsnh_crops/mod:crop%2Fvariant%23x":
			wantQuery = "lang=zh_CN"
		case "/api/v1/flow/expand":
			body, err := io.ReadAll(r.Body)
			if err != nil || string(body) != planner || r.Method != "POST" || r.Header.Get("Content-Type") != "application/json" {
				t.Errorf("planner request %s %s (%v)", r.Method, body, err)
			}
		default:
			t.Errorf("unexpected route %s", r.URL)
			http.NotFound(w, r)
			return
		}
		if r.URL.RawQuery != wantQuery || r.Header.Get("Authorization") != "" {
			t.Errorf("route %s: expected query %q and no token", r.URL, wantQuery)
		}
		if r.URL.Path != "/api/v1/flow/expand" && r.Method != "GET" {
			t.Errorf("expected GET: %s %s", r.Method, r.URL)
		}
		_ = json.NewEncoder(w).Encode(map[string]string{"path": r.URL.EscapedPath()})
	}))
	defer api.Close()

	exporter := t.TempDir()
	writeConnection := func(server, token string) {
		t.Helper()
		u, _ := url.Parse(server)
		port, _ := strconv.Atoi(u.Port())
		data, _ := json.Marshal(map[string]any{"protocol": 1, "port": port, "token": token})
		if err := os.WriteFile(filepath.Join(exporter, "connection.json"), data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	runExporter := func(token string) *httptest.Server {
		return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("Authorization") != "Bearer "+token {
				t.Errorf("incorrect authorization on %s", r.URL)
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			switch r.URL.Path {
			case "/status":
				if r.Method != "GET" {
					t.Errorf("status method: %s", r.Method)
				}
			case "/export":
				raw, _ := io.ReadAll(r.Body)
				if r.Method != "POST" || string(raw) != `{"handlers":["witchery_brewing"],"mode":"data"}` {
					t.Errorf("unexpected export payload: %s %s", r.Method, raw)
				}
			case "/job":
				if r.Method != "GET" || r.URL.Query().Get("id") != "job & one" {
					t.Errorf("unexpected job request: %s %s", r.Method, r.URL)
				}
			default:
				t.Errorf("unexpected exporter route: %s", r.URL)
			}
			_ = json.NewEncoder(w).Encode(map[string]bool{"ok": true})
		}))
	}
	first := runExporter("first")
	defer first.Close()
	writeConnection(first.URL, "first")
	b, err := New(api.URL, exporter, 2*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	responses := exchange(t, b, `
{"jsonrpc":"2.0","id":"init","method":"initialize","params":{"protocolVersion":"2024-11-05"}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"ping"}
{"jsonrpc":"2.0","id":3,"method":"tools/list"}
{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"neonei_meta"}}
{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"neonei_search","arguments":{"q":"钢 & oil","lang":"zh_CN","limit":5}}}
{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"neonei_item","arguments":{"id":"f_oil","lang":"zh_CN"}}}
{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"neonei_recipes","arguments":{"id":"i_plate","direction":"produce","category":"brew","adapter":"witchery","voltageTier":"LV","lang":"zh_CN","page":2,"limit":4}}}
{"jsonrpc":"2.0","id":8,"method":"tools/call","params":{"name":"neonei_domain"}}
{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"neonei_domain","arguments":{"domain":"gt_underground_fluids","q":"oil","lang":"zh_CN","page":2,"limit":4}}}
{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"neonei_domain","arguments":{"domain":"cropsnh_crops","id":"mod:crop/variant#x","lang":"zh_CN"}}}
{"jsonrpc":"2.0","id":11,"method":"tools/call","params":{"name":"neonei_plan","arguments":`+planner+`}}
{"jsonrpc":"2.0","id":12,"method":"tools/call","params":{"name":"exporter_status"}}
{"jsonrpc":"2.0","id":13,"method":"tools/call","params":{"name":"exporter_export","arguments":{"mode":"data","handlers":["witchery_brewing"]}}}
{"jsonrpc":"2.0","id":14,"method":"tools/call","params":{"name":"exporter_job","arguments":{"id":"job & one"}}}`)
	if len(responses) != 14 {
		t.Fatalf("expected 14 responses for 14 requests and one notification; got %d", len(responses))
	}
	init := resultAs[struct {
		ProtocolVersion string                     `json:"protocolVersion"`
		Capabilities    map[string]json.RawMessage `json:"capabilities"`
		ServerInfo      map[string]string          `json:"serverInfo"`
	}](t, responses[0])
	if string(responses[0].ID) != `"init"` || init.ProtocolVersion != "2024-11-05" ||
		string(init.Capabilities["tools"]) != "{}" || init.ServerInfo["name"] != "neonei-mcp" ||
		init.ServerInfo["version"] != "0.1.0" || string(responses[1].Result) != "{}" {
		t.Fatalf("unexpected initialize/ping: %s %s", responses[0].Result, responses[1].Result)
	}
	list := resultAs[struct{ Tools []tool }](t, responses[2])
	if len(list.Tools) != 9 || list.Tools[5].Name != "neonei_plan" ||
		list.Tools[5].Input.Properties["overrides"].Additional.Type != "string" ||
		list.Tools[5].Input.Properties["targets"].Items.Properties["entityId"].Type != "string" {
		t.Fatalf("unexpected tool definitions: %s", responses[2].Result)
	}
	for i, response := range responses[3:] {
		result := resultAs[callResult](t, response)
		if string(response.ID) != strconv.Itoa(i+4) || result.IsError || len(result.Content) != 1 ||
			result.Content[0].Type != "text" || !json.Valid([]byte(result.Content[0].Text)) {
			t.Fatalf("call %s: %+v", response.ID, result)
		}
	}
	second := runExporter("second")
	defer second.Close()
	first.Close()
	writeConnection(second.URL, "second")
	reloaded := exchange(t, b, `{"jsonrpc":"2.0","id":15,"method":"tools/call","params":{"name":"exporter_status"}}`)
	if result := resultAs[callResult](t, reloaded[0]); result.IsError {
		t.Fatalf("did not follow updated connection file: %+v", result)
	}
}

func TestStdioErrorsAndDisabledExporter(t *testing.T) {
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNotFound)
		_, _ = io.WriteString(w, `{"error":{"code":"not_found"}}`)
	}))
	defer api.Close()
	b, err := New(api.URL, "", time.Second)
	if err != nil {
		t.Fatal(err)
	}
	responses := exchange(t, b, `
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"unsupported"}}
{"jsonrpc":"2.0","id":2,"method":"tools/list"}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"exporter_status"}}
{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"neonei_domain","arguments":{"id":"record-without-domain"}}}
{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"neonei_plan","arguments":{"mode":"rate"}}}
{"jsonrpc":"2.0","id":6,"method":"not/a/method"}
{"unclosed"
{"jsonrpc":"2.0","id":8,"method":"tools/call","params":{"name":"neonei_item","arguments":{"id":"missing"}}}`)
	init := resultAs[struct{ ProtocolVersion string }](t, responses[0])
	if init.ProtocolVersion != protocolVersion {
		t.Fatalf("unsupported version was not negotiated: %s", responses[0].Result)
	}
	list := resultAs[struct{ Tools []tool }](t, responses[1])
	if len(list.Tools) != 6 {
		t.Fatal("exporter tools should be hidden")
	}
	for i, code := range []int{-32602, -32602, -32602, -32601, -32700} {
		if got := responses[i+2].Error; got == nil || got.Code != code {
			t.Fatalf("response %d: got %+v, expected %d", i+2, got, code)
		}
	}
	failure := resultAs[callResult](t, responses[7])
	if !failure.IsError || !strings.Contains(failure.Content[0].Text, "HTTP 404") {
		t.Fatalf("expected upstream HTTP error as tool result: %+v", failure)
	}
}

func TestStdioBatchSharesOneLineAndOmitsNotificationResponses(t *testing.T) {
	b, err := New("http://127.0.0.1:3002", "", time.Second)
	if err != nil {
		t.Fatal(err)
	}
	in := strings.NewReader(`[{"jsonrpc":"2.0","method":"notifications/initialized"}]
[{"jsonrpc":"2.0","id":1,"method":"ping"},{"jsonrpc":"2.0","method":"notifications/initialized"},{"jsonrpc":"2.0","id":"2","method":"ping"}]`)
	var out bytes.Buffer
	if err := b.Serve(t.Context(), in, &out); err != nil {
		t.Fatal(err)
	}
	if bytes.Count(out.Bytes(), []byte("\n")) != 1 {
		t.Fatalf("expected one response line: %q", out.String())
	}
	var batch []wireResponse
	if err := json.Unmarshal(out.Bytes(), &batch); err != nil || len(batch) != 2 ||
		string(batch[0].ID) != "1" || string(batch[1].ID) != `"2"` {
		t.Fatalf("invalid batch response: %q (%v)", out.String(), err)
	}
}
