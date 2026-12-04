// Package mcp exposes the NeoNEI HTTP API over newline-delimited MCP stdio.
package mcp

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
)

const protocolVersion = "2025-03-26"

type request struct {
	Version string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type response struct {
	Version string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  any             `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

type textContent struct {
	Type string `json:"type"`
	Text string `json:"text"`
}

type callResult struct {
	Content []textContent `json:"content"`
	IsError bool          `json:"isError,omitempty"`
}

func textResult(text string, failed bool) callResult {
	return callResult{[]textContent{{"text", text}}, failed}
}

// Serve reads one JSON-RPC message per line; stdout is reserved for responses.
func (b *Bridge) Serve(ctx context.Context, in io.Reader, out io.Writer) error {
	lines := bufio.NewScanner(in)
	lines.Buffer(make([]byte, 4096), 4<<20)
	writer := json.NewEncoder(out)
	for lines.Scan() {
		if err := ctx.Err(); err != nil {
			return err
		}
		if line := bytes.TrimSpace(lines.Bytes()); len(line) > 0 {
			if resp := b.handleLine(ctx, line); resp != nil {
				if err := writer.Encode(resp); err != nil {
					return err
				}
			}
		}
	}
	return lines.Err()
}

func (b *Bridge) handleLine(ctx context.Context, line []byte) any {
	if line[0] == '[' {
		var batch []json.RawMessage
		if json.Unmarshal(line, &batch) == nil && len(batch) > 0 {
			var responses []*response
			for _, message := range batch {
				if resp := b.handle(ctx, message); resp != nil {
					responses = append(responses, resp)
				}
			}
			if len(responses) > 0 {
				return responses
			}
			return nil
		}
	}
	if resp := b.handle(ctx, line); resp != nil {
		return resp
	}
	return nil
}

func (b *Bridge) handle(ctx context.Context, line []byte) *response {
	resp := &response{Version: "2.0"}
	fail := func(code int, text string) *response {
		resp.Error = &rpcError{code, text}
		return resp
	}
	if !json.Valid(line) {
		return fail(-32700, "Parse error")
	}
	var req request
	if line[0] != '{' || json.Unmarshal(line, &req) != nil || req.Version != "2.0" || req.Method == "" {
		return fail(-32600, "Invalid Request")
	}
	if len(req.ID) == 0 {
		// Includes notifications/initialized. Notifications have no response.
		return nil
	}
	switch req.ID[0] {
	case '{', '[', 't', 'f':
		return fail(-32600, "Invalid request ID")
	}
	resp.ID = req.ID
	switch req.Method {
	case "initialize":
		var params struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		if len(req.Params) > 0 && json.Unmarshal(req.Params, &params) != nil {
			return fail(-32602, "Invalid initialize parameters")
		}
		version := protocolVersion
		if params.ProtocolVersion == "2024-11-05" {
			version = params.ProtocolVersion
		}
		resp.Result = map[string]any{
			"protocolVersion": version,
			"capabilities":    map[string]any{"tools": struct{}{}},
			"serverInfo":      map[string]string{"name": "neonei-mcp", "version": "0.1.0"},
		}
	case "ping":
		resp.Result = struct{}{}
	case "tools/list":
		resp.Result = map[string]any{"tools": b.tools}
	case "tools/call":
		var params struct {
			Name      string         `json:"name"`
			Arguments map[string]any `json:"arguments"`
		}
		dec := json.NewDecoder(bytes.NewReader(req.Params))
		dec.UseNumber()
		if err := dec.Decode(&params); err != nil || params.Name == "" {
			return fail(-32602, "Expected a tool name and optional arguments object")
		}
		var selected *tool
		for i := range b.tools {
			if b.tools[i].Name == params.Name {
				selected = &b.tools[i]
				break
			}
		}
		if selected == nil {
			return fail(-32602, fmt.Sprintf("Unknown tool %q", params.Name))
		}
		if err := selected.validate(params.Arguments); err != nil {
			return fail(-32602, err.Error())
		}
		resp.Result = b.call(ctx, selected.Name, params.Arguments)
	default:
		return fail(-32601, "Method not found")
	}
	return resp
}
