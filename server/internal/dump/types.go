// Package dump reads the Dumb Dump v1 interchange format.
package dump

import "encoding/json"

type Manifest struct {
	Format          string      `json:"format"`
	Version         int         `json:"version"`
	DumpID          string      `json:"dumpId"`
	Mode            string      `json:"mode"`
	Locale          string      `json:"locale"`
	CreatedAt       string      `json:"createdAt"`
	ExporterVersion string      `json:"exporterVersion"`
	Environment     Environment `json:"environment"`
	Counts          Counts      `json:"counts"`
}
type Environment struct {
	MCVersion       string `json:"mcVersion"`
	JavaVersion     string `json:"javaVersion"`
	ModCount        int    `json:"modCount"`
	WorldName       string `json:"worldName"`
	ModsFingerprint string `json:"modsFingerprint"`
}
type Counts struct {
	Items       int `json:"items"`
	Fluids      int `json:"fluids"`
	OreGroups   int `json:"oreGroups"`
	Groups      int `json:"groups"`
	Categories  int `json:"categories"`
	Recipes     int `json:"recipes"`
	Domains     int `json:"domains"`
	Locales     int `json:"locales"`
	Icons       int `json:"icons"`
	Diagnostics int `json:"diagnostics"`
}
type Item struct {
	Key        string          `json:"key"`
	Registry   string          `json:"registry"`
	Meta       int32           `json:"meta"`
	NBT        json.RawMessage `json:"nbt"`
	ModID      string          `json:"modId"`
	NEIOrder   int             `json:"neiOrder"`
	GroupKey   *string         `json:"groupKey"`
	StackLimit int32           `json:"stackLimit"`
	Durability int32           `json:"durability"`
	Ores       []string        `json:"ores"`
	IconKey    string          `json:"iconKey"`
	Hidden     bool            `json:"hidden,omitempty"`
	HasEffect  bool            `json:"hasEffect,omitempty"`
}
type SpriteAnimation struct {
	Frames       []string `json:"frames"`
	FrameTimesMs []int    `json:"frameTimesMs"`
}
type Fluid struct {
	Key         string          `json:"key"`
	Registry    string          `json:"registry"`
	NBT         json.RawMessage `json:"nbt"`
	ModID       string          `json:"modId"`
	Temperature int32           `json:"temperature"`
	IsGas       bool            `json:"isGas"`
	Viscosity   int32           `json:"viscosity"`
	Luminosity  int32           `json:"luminosity"`
	Density     int32           `json:"density"`
	IconKey     string          `json:"iconKey"`
}
type OreGroup struct {
	Ore     string   `json:"ore"`
	Members []string `json:"members"`
}
type ItemGroup struct {
	Key            string   `json:"key"`
	Order          int      `json:"order"`
	Representative string   `json:"representative"`
	Members        []string `json:"members"`
}
type Category struct {
	ID        string   `json:"id"`
	Order     int      `json:"order"`
	Handler   string   `json:"handler"`
	Adapter   string   `json:"adapter"`
	IconKey   string   `json:"iconKey"`
	Catalysts []string `json:"catalysts"`
}
type Recipe struct {
	Category      string          `json:"category"`
	Order         int             `json:"order"`
	Adapter       string          `json:"adapter"`
	Inputs        []RecipeInput   `json:"inputs"`
	Outputs       []RecipeOutput  `json:"outputs"`
	Grid          *RecipeGrid     `json:"grid"`
	DurationTicks *int64          `json:"durationTicks"`
	EUPerTick     *int64          `json:"euPerTick"`
	VoltageTier   *string         `json:"voltageTier"`
	Properties    json.RawMessage `json:"properties"`
	Notes         []string        `json:"notes"`
}
type RecipeInput struct {
	Slot    int            `json:"slot"`
	Kind    string         `json:"kind"`
	Choices []RecipeChoice `json:"choices"`
}
type RecipeChoice struct {
	Key     string        `json:"key"`
	Amount  int64         `json:"amount"`
	Consume string        `json:"consume"`
	Chance  int           `json:"chance"`
	Match   string        `json:"match"`
	Returns []ReturnStack `json:"returns,omitempty"`
}
type ReturnStack struct {
	Kind   string `json:"kind"`
	Key    string `json:"key"`
	Amount int64  `json:"amount"`
}
type RecipeOutput struct {
	Slot   int    `json:"slot"`
	Kind   string `json:"kind"`
	Key    string `json:"key"`
	Amount int64  `json:"amount"`
	Min    int64  `json:"min"`
	Max    int64  `json:"max"`
	Chance int    `json:"chance"`
	Role   string `json:"role"`
}
type RecipeGrid struct {
	Width  int    `json:"width"`
	Height int    `json:"height"`
	Shaped bool   `json:"shaped"`
	Cells  []*int `json:"cells"`
}
type LocaleEntry struct {
	Kind    string   `json:"kind"`
	Key     string   `json:"key"`
	Name    string   `json:"name"`
	Tooltip []string `json:"tooltip"`
}
type DomainRecord struct {
	Domain      string          `json:"domain"`
	ID          string          `json:"id"`
	Name        string          `json:"name"`
	SearchText  string          `json:"searchText"`
	LinkedItems []string        `json:"linkedItems"`
	Data        json.RawMessage `json:"data"`
}
type Diagnostic struct {
	Stage    string `json:"stage"`
	Severity string `json:"severity"`
	Handler  string `json:"handler"`
	Index    int    `json:"index"`
	Code     string `json:"code"`
	Message  string `json:"message"`
}
