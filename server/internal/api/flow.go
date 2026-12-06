package api

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"

	"github.com/CaeliaEve/NeoNEI/server/internal/plan"
)

const maxFlowBodyBytes = 256 << 10

func (h *catalogAPI) flowPresets(w http.ResponseWriter, r *http.Request, q url.Values) {
	data, err := plan.Presets(h.store, q.Get("lang"))
	h.writeJSON(w, r, data, err)
}

func (h *catalogAPI) flowExpand(w http.ResponseWriter, r *http.Request) {
	req, ok := decodeFlowBody[plan.ExpandRequest](h, w, r, "flow expand")
	if !ok {
		return
	}
	data, err := plan.Expand(h.store, req)
	if errors.Is(err, plan.ErrInvalid) {
		h.invalid(w, err.Error())
		return
	}
	h.writeJSON(w, r, data, err)
}

func (h *catalogAPI) flowSolve(w http.ResponseWriter, r *http.Request) {
	req, ok := decodeFlowBody[plan.FlowRequest](h, w, r, "flow solve")
	if !ok {
		return
	}
	data, err := plan.Solve(h.store, req)
	if errors.Is(err, plan.ErrInvalid) {
		h.invalid(w, err.Error())
		return
	}
	h.writeJSON(w, r, data, err)
}

func decodeFlowBody[T any](h *catalogAPI, w http.ResponseWriter, r *http.Request, label string) (T, bool) {
	var zero T
	w.Header().Set("Cache-Control", "no-store")
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST, OPTIONS")
		h.writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "Only POST and OPTIONS are supported.")
		return zero, false
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxFlowBodyBytes)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	var req *T
	if err := decoder.Decode(&req); err != nil || req == nil || decoder.Decode(new(any)) != io.EOF {
		h.invalid(w, "Expected a single valid "+label+" request object of at most 256 KiB.")
		return zero, false
	}
	return *req, true
}
