package mcp

import (
	"encoding/json"
	"fmt"
	"slices"
)

type schema struct {
	Type        string            `json:"type"`
	Description string            `json:"description,omitempty"`
	Properties  map[string]schema `json:"properties,omitempty"`
	Items       *schema           `json:"items,omitempty"`
	Additional  *schema           `json:"additionalProperties,omitempty"`
	Required    []string          `json:"required,omitempty"`
	Enum        []string          `json:"enum,omitempty"`
}

type tool struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Input       schema `json:"inputSchema"`
}

func tools(includeExporter bool) []tool {
	str := schema{Type: "string"}
	num := schema{Type: "number"}
	integer := schema{Type: "integer"}
	list := schema{Type: "array", Items: &str}
	entity := schema{Type: "string", Description: "Item or fluid ID from catalog search results"}
	lang := schema{Type: "string", Description: "Locale, e.g. en_US or zh_CN"}
	targetObj := schema{
		Type: "object",
		Properties: map[string]schema{
			"entityId": entity,
			"amount":   num,
		},
		Required: []string{"entityId", "amount"},
	}
	makeTool := func(name, help string, properties map[string]schema, required ...string) tool {
		return tool{name, help, schema{Type: "object", Properties: properties, Required: required}}
	}
	all := []tool{
		makeTool("neonei_meta", "Read the active catalog's metadata and available locales.", nil),
		makeTool("neonei_search", "Search items, fluids, categories and domain records by name or key.",
			map[string]schema{"q": str, "lang": lang, "limit": integer}, "q"),
		makeTool("neonei_item", "Read an item or fluid, including recipe counts and domain links.",
			map[string]schema{"id": entity, "lang": lang}, "id"),
		makeTool("neonei_recipes", "List recipes that produce or use an item or fluid.",
			map[string]schema{"id": entity, "direction": {Type: "string", Enum: []string{"produce", "use"}},
				"category": str, "adapter": str, "voltageTier": str, "lang": lang, "page": integer, "limit": integer}, "id"),
		makeTool("neonei_domain", "List domains, search within a domain, or read a record by its domain and ID.",
			map[string]schema{"domain": str, "id": str, "q": str, "lang": lang, "page": integer, "limit": integer}),
		makeTool("neonei_plan", "Plan a GTNH production flow graph with NeoFlow LP conservation, overclocking, recycling loops, and machine/EU budgets.",
			map[string]schema{
				"target":            entity,
				"amount":            num,
				"targets":           {Type: "array", Items: &targetObj},
				"mode":              {Type: "string", Enum: []string{"rate", "batch"}},
				"timeUnit":          {Type: "string", Enum: []string{"t", "s", "m"}},
				"objective":         {Type: "string", Enum: []string{"min_eu", "min_machines", "min_raw", "max_target"}},
				"lang":              lang,
				"maxDepth":          integer,
				"maxNodes":          integer,
				"maxVoltageTier":    str,
				"defaultPreset":     str,
				"defaultCoil":       str,
				"preferAdapters":    list,
				"excludeCategories": list,
				"baseBus":           list,
				"overrides":         {Type: "object", Additional: &str},
				"maxTotalEu":        num,
				"maxInputs":         {Type: "object", Additional: &num},
			}),
	}
	if includeExporter {
		all = append(all,
			makeTool("exporter_status", "Read the local Minecraft exporter's status.", nil),
			makeTool("exporter_export", "Start an export in the running local Minecraft client.",
				map[string]schema{"mode": {Type: "string", Enum: []string{"data", "all", "locale", "icons"}},
					"handlers": list}, "mode"),
			makeTool("exporter_job", "Read progress for an export job, or the latest job when ID is omitted.",
				map[string]schema{"id": str}))
	}
	return all
}

func (t tool) validate(args map[string]any) error {
	for _, key := range t.Input.Required {
		if value, ok := args[key]; !ok || value == "" {
			return fmt.Errorf("missing argument %q", key)
		}
	}
	for key, value := range args {
		s, ok := t.Input.Properties[key]
		if !ok || !s.accepts(value) {
			return fmt.Errorf("invalid argument %q", key)
		}
	}
	if t.Name == "neonei_domain" && args["id"] != nil && (args["domain"] == nil || args["domain"] == "") {
		return fmt.Errorf("domain is required when id is supplied")
	}
	if t.Name == "neonei_plan" {
		target, _ := args["target"].(string)
		targets, _ := args["targets"].([]any)
		if target == "" && len(targets) == 0 {
			return fmt.Errorf("target or targets is required")
		}
	}
	return nil
}

func (s schema) accepts(value any) bool {
	switch v := value.(type) {
	case bool:
		return s.Type == "boolean"
	case string:
		return s.Type == "string" && (s.Enum == nil || slices.Contains(s.Enum, v))
	case json.Number:
		switch s.Type {
		case "integer":
			_, err := v.Int64()
			return err == nil
		case "number":
			_, err := v.Float64()
			return err == nil
		}
	case []any:
		return s.Type == "array" && s.Items != nil && !slices.ContainsFunc(v, func(item any) bool {
			return !s.Items.accepts(item)
		})
	case map[string]any:
		if s.Type != "object" {
			return false
		}
		if s.Properties != nil {
			for _, req := range s.Required {
				if val, ok := v[req]; !ok || val == "" {
					return false
				}
			}
			for key, entry := range v {
				prop, ok := s.Properties[key]
				if !ok || !prop.accepts(entry) {
					return false
				}
			}
			return true
		}
		if s.Additional == nil {
			return false
		}
		for _, entry := range v {
			if !s.Additional.accepts(entry) {
				return false
			}
		}
		return true
	}
	return false
}
