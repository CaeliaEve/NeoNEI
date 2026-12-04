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
	integer := schema{Type: "integer"}
	list := schema{Type: "array", Items: &str}
	entity := schema{Type: "string", Description: "Item or fluid ID from catalog search results"}
	lang := schema{Type: "string", Description: "Locale, e.g. en_US or zh_CN"}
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
		makeTool("neonei_plan", "Plan how to make a target and estimate its inputs, catalysts and byproducts.",
			map[string]schema{"target": entity, "amount": {Type: "number"}, "lang": lang, "maxDepth": integer,
				"maxNodes": integer, "maxVoltageTier": str, "preferAdapters": list, "excludeCategories": list,
				"baseItems": list, "overrides": {Type: "object", Additional: &str}}, "target"),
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
	return nil
}

func (s schema) accepts(value any) bool {
	switch v := value.(type) {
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
		if s.Type != "object" || s.Additional == nil {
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
