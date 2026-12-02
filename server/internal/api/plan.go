package api

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"

	"github.com/CaeliaEve/NeoNEI/server/internal/plan"
)

func (h *catalogAPI) plan(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST, OPTIONS")
		h.writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "Only POST and OPTIONS are supported.")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	var req *plan.Request
	if err := decoder.Decode(&req); err != nil || req == nil || decoder.Decode(new(any)) != io.EOF {
		h.invalid(w, "Expected a single valid plan request object of at most 64 KiB.")
		return
	}
	data, err := plan.Build(h.store, *req)
	if errors.Is(err, plan.ErrInvalid) {
		h.invalid(w, err.Error())
		return
	}
	h.writeJSON(w, r, data, err)
}
