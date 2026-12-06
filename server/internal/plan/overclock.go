package plan

import (
	"encoding/json"
	"maps"
	"math"
	"slices"
	"strings"

	"github.com/CaeliaEve/NeoNEI/server/internal/store"
)

// VoltageTiers lists GregTech tiers in ascending order (ULV = 0 .. MAX = 14).
var VoltageTiers = []string{
	"ULV", "LV", "MV", "HV", "EV", "IV", "LuV", "ZPM", "UV", "UHV", "UEV", "UIV", "UMV", "UXV", "MAX",
}

// GTValues.V[0..14] exact per-amp voltages in GTNH 2.9.2.
var tierVoltages = []int64{
	8, 32, 128, 512, 2048, 8192, 32768, 131072, 524288,
	2097152, 8388608, 33554432, 134217728, 536870912, 2147483640,
}

func tierRank(tier string) int { return slices.Index(VoltageTiers, tier) }

// TierVoltage returns the single-amp EU/t of a GregTech voltage tier, or 0 if invalid.
func TierVoltage(tier string) int64 {
	idx := tierRank(tier)
	if idx < 0 {
		return 0
	}
	return tierVoltages[idx]
}

// TierForVoltage returns the lowest voltage tier whose voltage >= euPerTick.
func TierForVoltage(euPerTick int64) string {
	for i, v := range tierVoltages {
		if euPerTick <= v {
			return VoltageTiers[i]
		}
	}
	return VoltageTiers[len(VoltageTiers)-1]
}

// CoilSpec mirrors gregtech.api.enums.HeatingCoilLevel in GTNH 2.9.2.
type CoilSpec struct {
	ID     string `json:"id"`
	Tier   string `json:"tier"`
	Heat   int    `json:"heat"`
	NameEN string `json:"nameEn"`
	NameZH string `json:"nameZh"`
}

// HeatingCoils lists GTNH 2.9.2 coils in exact HeatingCoilLevel ordinal order (heat = ordinal*900 + 1).
var HeatingCoils = []CoilSpec{
	{ID: "none", Tier: "", Heat: 0, NameEN: "None", NameZH: "无线圈"},
	{ID: "cupronickel", Tier: "LV", Heat: 1801, NameEN: "Cupronickel", NameZH: "白铜"},
	{ID: "kanthal", Tier: "MV", Heat: 2701, NameEN: "Kanthal", NameZH: "坎塔尔"},
	{ID: "nichrome", Tier: "HV", Heat: 3601, NameEN: "Nichrome", NameZH: "镍铬"},
	{ID: "tpv", Tier: "EV", Heat: 4501, NameEN: "TPV-Alloy", NameZH: "钨钢"},
	{ID: "hssg", Tier: "IV", Heat: 5401, NameEN: "HSS-G", NameZH: "HSS-G"},
	{ID: "hsss", Tier: "LuV", Heat: 6301, NameEN: "HSS-S", NameZH: "HSS-S"},
	{ID: "naquadah", Tier: "ZPM", Heat: 7201, NameEN: "Naquadah", NameZH: "硅岩"},
	{ID: "naquadah_alloy", Tier: "UV", Heat: 8101, NameEN: "Naquadah Alloy", NameZH: "硅岩合金"},
	{ID: "trinium", Tier: "UHV", Heat: 9001, NameEN: "Trinium", NameZH: "凯金"},
	{ID: "electrum_flux", Tier: "UEV", Heat: 9901, NameEN: "Electrum Flux", NameZH: "富通量琥珀金"},
	{ID: "awakened_draconium", Tier: "UIV", Heat: 10801, NameEN: "Awakened Draconium", NameZH: "觉醒龙"},
	{ID: "infinity", Tier: "UMV", Heat: 11701, NameEN: "Infinity", NameZH: "无尽"},
	{ID: "hypogen", Tier: "UXV", Heat: 12601, NameEN: "Hypogen", NameZH: "海珀珍"},
	{ID: "eternal", Tier: "MAX", Heat: 13501, NameEN: "Eternal", NameZH: "永恒"},
}

// LookupCoil finds a coil by ID or by GT voltage tier name (case-insensitive).
func LookupCoil(id string) (CoilSpec, bool) {
	needle := strings.ToLower(strings.TrimSpace(id))
	for _, c := range HeatingCoils {
		if c.ID == needle || (c.Tier != "" && strings.ToLower(c.Tier) == needle) {
			return c, true
		}
	}
	return CoilSpec{}, false
}

// MinimumCoilForHeat returns the lowest HeatingCoilLevel ID satisfying requiredHeat (accounting for EBF hatch tier bonus).
func MinimumCoilForHeat(requiredHeat int, machineTier string, ebfTierBonus bool) string {
	if requiredHeat <= 0 {
		return ""
	}
	bonus := 0
	if ebfTierBonus {
		if rank := tierRank(machineTier); rank > 2 {
			bonus = (rank - 2) * 100
		}
	}
	for _, c := range HeatingCoils {
		if c.Heat > 0 && c.Heat+bonus >= requiredHeat {
			return c.ID
		}
	}
	return HeatingCoils[len(HeatingCoils)-1].ID
}

// MachinePreset describes a canonical GTNH 2.9.2 machine overclock profile.
type MachinePreset struct {
	ID                    string  `json:"id"`
	NameEN                string  `json:"nameEn"`
	NameZH                string  `json:"nameZh"`
	OCMode                string  `json:"ocMode"` // "standard" | "perfect" | "none"
	Parallel              int     `json:"parallel"`
	Amperage              int     `json:"amperage"`
	SpeedMultiplier       float64 `json:"speedMultiplier"`
	EutDiscount           float64 `json:"eutDiscount"`
	HeatOC                bool    `json:"heatOC"`
	HeatDiscount          bool    `json:"heatDiscount"`
	ApplyEbfTierHeatBonus bool    `json:"applyEbfTierHeatBonus"`
	AmperageOC            bool    `json:"amperageOC"`
	AllowSubTick          bool    `json:"allowSubTick"`
}

var BuiltinPresets = []MachinePreset{
	{
		ID: "singleblock", NameEN: "GT Singleblock", NameZH: "格雷单方块机器",
		OCMode: "standard", Parallel: 1, Amperage: 1, SpeedMultiplier: 1, EutDiscount: 1,
	},
	{
		ID: "lcr", NameEN: "Large Chemical Reactor (LCR)", NameZH: "大型化学反应釜 (LCR)",
		OCMode: "perfect", Parallel: 1, Amperage: 2, SpeedMultiplier: 1, EutDiscount: 1,
		AllowSubTick: true,
	},
	{
		ID: "ebf", NameEN: "Electric Blast Furnace (EBF)", NameZH: "电力高炉 (EBF)",
		OCMode: "standard", Parallel: 1, Amperage: 2, SpeedMultiplier: 1, EutDiscount: 1,
		HeatOC: true, HeatDiscount: true, ApplyEbfTierHeatBonus: true,
	},
	{
		ID: "mebf", NameEN: "Mega Electric Blast Furnace (Mega EBF)", NameZH: "巨型电力高炉 (Mega EBF)",
		OCMode: "standard", Parallel: 256, Amperage: 2, SpeedMultiplier: 1, EutDiscount: 1,
		HeatOC: true, HeatDiscount: true, ApplyEbfTierHeatBonus: true, AmperageOC: true, AllowSubTick: true,
	},
	{
		ID: "distillation_tower", NameEN: "Distillation Tower", NameZH: "蒸馏塔",
		OCMode: "standard", Parallel: 1, Amperage: 2, SpeedMultiplier: 1, EutDiscount: 1,
		AllowSubTick: true,
	},
	{
		ID: "assembly_line", NameEN: "Assembly Line", NameZH: "装配线",
		OCMode: "standard", Parallel: 1, Amperage: 2, SpeedMultiplier: 1, EutDiscount: 1,
	},
	{
		ID: "gtpp_multi", NameEN: "GT++ Multiblock", NameZH: "GT++ 多方块",
		OCMode: "standard", Parallel: 4, Amperage: 2, SpeedMultiplier: 1.5, EutDiscount: 0.9,
		AmperageOC: true, AllowSubTick: true,
	},
}

func LookupPreset(id string) (MachinePreset, bool) {
	needle := strings.ToLower(strings.TrimSpace(id))
	for _, p := range BuiltinPresets {
		if p.ID == needle {
			return p, true
		}
	}
	return MachinePreset{}, false
}

// DefaultPresetForCategory infers the appropriate GTNH machine preset from a recipe category ID.
func DefaultPresetForCategory(categoryID string) string {
	low := strings.ToLower(categoryID)
	switch {
	case strings.Contains(low, "largechemicalreactor"):
		return "lcr"
	case strings.Contains(low, "blastfurnace") && !strings.Contains(low, "primitive"):
		return "ebf"
	case strings.Contains(low, "alloyblastsmelter"):
		return "ebf"
	case strings.Contains(low, "distillationtower"):
		return "distillation_tower"
	case strings.Contains(low, "assemblyline"):
		return "assembly_line"
	default:
		return "singleblock"
	}
}

// MachineConfig configures a NeoFlow node's machine, voltage, coil, and modifiers.
// Zero/nil fields inherit defaults from Preset (defaulting to "singleblock").
type MachineConfig struct {
	Preset                string  `json:"preset,omitempty"`
	VoltageTier           string  `json:"voltageTier,omitempty"`
	Amperage              int     `json:"amperage,omitempty"`
	OCMode                string  `json:"ocMode,omitempty"` // "standard" | "perfect" | "none"
	Parallel              int     `json:"parallel,omitempty"`
	SpeedMultiplier       float64 `json:"speedMultiplier,omitempty"`
	EutDiscount           float64 `json:"eutDiscount,omitempty"`
	CoilTier              string  `json:"coilTier,omitempty"`
	MachineHeat           int     `json:"machineHeat,omitempty"`
	HeatOC                *bool   `json:"heatOC,omitempty"`
	HeatDiscount          *bool   `json:"heatDiscount,omitempty"`
	ApplyEbfTierHeatBonus *bool   `json:"applyEbfTierHeatBonus,omitempty"`
	AmperageOC            *bool   `json:"amperageOC,omitempty"`
	AllowSubTick          *bool   `json:"allowSubTick,omitempty"`
}

// RecipePhysics captures the numeric fields extracted from a catalog recipe for overclock calculation.
type RecipePhysics struct {
	EUPerTick         int64
	BaseDurationTicks int64
	RecipeHeat        int
	RecipeAmperage    int
	VoltageTier       string
	HasDuration       bool
}

// ExtractRecipePhysics extracts EU/t, duration, amperage, and coil_heat from a store.RecipeSummary.
func ExtractRecipePhysics(r store.RecipeSummary) RecipePhysics {
	p := RecipePhysics{RecipeAmperage: 1}
	if r.EUPerTick != nil && *r.EUPerTick > 0 {
		p.EUPerTick = *r.EUPerTick
	}
	if r.DurationTicks != nil && *r.DurationTicks > 0 {
		p.BaseDurationTicks = *r.DurationTicks
		p.HasDuration = true
	}
	if r.VoltageTier != nil {
		p.VoltageTier = *r.VoltageTier
	}
	if len(r.Properties) > 0 {
		var props struct {
			CoilHeat float64 `json:"coil_heat"`
			Amperage float64 `json:"amperage"`
		}
		if json.Unmarshal(r.Properties, &props) == nil {
			if props.CoilHeat > 0 {
				p.RecipeHeat = int(math.Round(props.CoilHeat))
			}
			if props.Amperage >= 1 {
				p.RecipeAmperage = int(math.Round(props.Amperage))
			}
		}
	}
	return p
}

// OverclockResult holds the solved single-machine physics for one recipe node.
type OverclockResult struct {
	Preset           string  `json:"preset"`
	VoltageTier      string  `json:"voltageTier"`
	MachineVoltage   int64   `json:"machineVoltage"`
	Amperage         int     `json:"amperage"`
	OCMode           string  `json:"ocMode"`
	CoilTier         string  `json:"coilTier,omitempty"`
	EffectiveHeat    int     `json:"effectiveHeat,omitempty"`
	RecipeHeat       int     `json:"recipeHeat,omitempty"`
	MaxParallel      int     `json:"maxParallel"`
	ActualParallel   int     `json:"actualParallel"`
	TiersAbove       int     `json:"tiersAbove"`
	Overclocks       int     `json:"overclocks"`
	PerfectHeatOCs   int     `json:"perfectHeatOCs,omitempty"`
	EUPerTick        int64   `json:"euPerTick"`
	DurationTicks    int64   `json:"durationTicks"`
	SubTickBatch     float64 `json:"subTickBatch"`
	RunsPerSec1      float64 `json:"runsPerSec1"`
	HasDuration      bool    `json:"hasDuration"`
	Underpowered     bool    `json:"underpowered,omitempty"`
	InsufficientHeat bool    `json:"insufficientHeat,omitempty"`
}

func resolveMachineConfig(cfg MachineConfig, recipe RecipePhysics) (MachinePreset, string, int, string, int) {
	presetID := strings.TrimSpace(cfg.Preset)
	if presetID == "" {
		presetID = "singleblock"
	}
	p, ok := LookupPreset(presetID)
	if !ok {
		p = BuiltinPresets[0]
	}
	if cfg.OCMode != "" {
		p.OCMode = cfg.OCMode
	}
	if cfg.Parallel > 0 {
		p.Parallel = cfg.Parallel
	}
	if cfg.Amperage > 0 {
		p.Amperage = cfg.Amperage
	}
	if cfg.SpeedMultiplier > 0 {
		p.SpeedMultiplier = cfg.SpeedMultiplier
	}
	if cfg.EutDiscount > 0 {
		p.EutDiscount = cfg.EutDiscount
	}
	if cfg.HeatOC != nil {
		p.HeatOC = *cfg.HeatOC
	}
	if cfg.HeatDiscount != nil {
		p.HeatDiscount = *cfg.HeatDiscount
	}
	if cfg.ApplyEbfTierHeatBonus != nil {
		p.ApplyEbfTierHeatBonus = *cfg.ApplyEbfTierHeatBonus
	}
	if cfg.AmperageOC != nil {
		p.AmperageOC = *cfg.AmperageOC
	}
	if cfg.AllowSubTick != nil {
		p.AllowSubTick = *cfg.AllowSubTick
	}
	if p.Parallel < 1 {
		p.Parallel = 1
	}
	if p.Amperage < 1 {
		p.Amperage = 1
	}
	if p.SpeedMultiplier <= 0 {
		p.SpeedMultiplier = 1
	}
	if p.EutDiscount <= 0 {
		p.EutDiscount = 1
	}

	tier := cfg.VoltageTier
	if tier == "" {
		if recipe.VoltageTier != "" {
			tier = recipe.VoltageTier
		} else if recipe.EUPerTick > 0 {
			tier = TierForVoltage(recipe.EUPerTick)
		} else {
			tier = "LV"
		}
	}
	rank := tierRank(tier)
	if rank < 0 {
		tier = "LV"
		rank = 1
	}

	coilID := strings.ToLower(strings.TrimSpace(cfg.CoilTier))
	heat := cfg.MachineHeat
	if heat <= 0 && coilID != "" {
		if c, found := LookupCoil(coilID); found {
			coilID = c.ID
			heat = c.Heat
		}
	}
	if heat <= 0 && coilID == "" && recipe.RecipeHeat > 0 && p.HeatOC {
		// Auto-select minimum valid coil when caller didn't pick one explicitly.
		coilID = MinimumCoilForHeat(recipe.RecipeHeat, tier, p.ApplyEbfTierHeatBonus)
		if c, found := LookupCoil(coilID); found {
			heat = c.Heat
		}
	}
	if heat > 0 && p.ApplyEbfTierHeatBonus && rank > 2 {
		heat += (rank - 2) * 100
	}
	return p, tier, p.Amperage, coilID, heat
}

// CalculateOverclock ports GTNH 2.9.2 gregtech.api.util.OverclockCalculator + ParallelHelper clamping.
func CalculateOverclock(recipe RecipePhysics, cfg MachineConfig) OverclockResult {
	p, tier, amps, coilID, effHeat := resolveMachineConfig(cfg, recipe)
	voltage := TierVoltage(tier)
	out := OverclockResult{
		Preset:         p.ID,
		VoltageTier:    tier,
		MachineVoltage: voltage,
		Amperage:       amps,
		OCMode:         p.OCMode,
		CoilTier:       coilID,
		EffectiveHeat:  effHeat,
		RecipeHeat:     recipe.RecipeHeat,
		MaxParallel:    p.Parallel,
		ActualParallel: p.Parallel,
		SubTickBatch:   1.0,
		HasDuration:    recipe.HasDuration,
	}

	if recipe.RecipeHeat > 0 && effHeat < recipe.RecipeHeat {
		out.InsufficientHeat = true
	}

	if !recipe.HasDuration {
		out.ActualParallel = 1
		return out
	}

	recipeEUt := float64(recipe.EUPerTick) * float64(max(1, recipe.RecipeAmperage))
	heatSurplus := max(0, effHeat-recipe.RecipeHeat)
	heatDiscountMult := 1.0
	if p.HeatDiscount && recipe.RecipeHeat > 0 {
		heatDiscountMult = math.Pow(0.95, float64(heatSurplus/900))
	}
	singleParallelEUt := recipeEUt * p.EutDiscount * heatDiscountMult
	maxAvailableEUt := float64(voltage) * float64(amps)

	if recipeEUt > 0 && singleParallelEUt > maxAvailableEUt {
		out.Underpowered = true
		out.TiersAbove = -1
		out.ActualParallel = 1
		out.EUPerTick = int64(math.Ceil(singleParallelEUt))
		out.DurationTicks = max(int64(1), int64(math.Ceil(float64(recipe.BaseDurationTicks)/p.SpeedMultiplier)))
		out.RunsPerSec1 = 20.0 / float64(out.DurationTicks)
		return out
	}

	if singleParallelEUt > 0 {
		fit := math.Floor(maxAvailableEUt / singleParallelEUt)
		if fit < float64(out.ActualParallel) {
			out.ActualParallel = max(1, int(fit))
		}
	}

	effectiveRecipeEUt := singleParallelEUt * float64(out.ActualParallel)
	durationModifier := 1.0 / p.SpeedMultiplier

	usedAmps := amps
	if !p.AmperageOC {
		usedAmps = min(amps, out.ActualParallel)
	}
	machineEUt := float64(voltage) * float64(usedAmps)

	// GTNH OverclockCalculator.getTiersAbove: floor(log4(round(machineEUt*100) / max(3200, round(effectiveRecipeEUt*100))))
	num := math.Round(machineEUt * 100.0)
	den := math.Max(3200.0, math.Round(effectiveRecipeEUt*100.0))
	_, exp := math.Frexp(num / den)
	out.TiersAbove = (exp - 1) >> 1 // floor(log4(ratio)), including exact powers of four

	if p.OCMode == "none" || recipeEUt <= 0 {
		out.EUPerTick = int64(math.Ceil(effectiveRecipeEUt))
		out.DurationTicks = max(int64(1), int64(math.Ceil(float64(recipe.BaseDurationTicks)*durationModifier)))
		out.RunsPerSec1 = 20.0 * float64(out.ActualParallel) / float64(out.DurationTicks)
		return out
	}

	overclocks := max(0, out.TiersAbove)
	if !p.AmperageOC {
		machineTierIdx := max(1, log4Ceil(float64(voltage)/8.0))
		recipeTierIdx := max(1, log4Ceil(recipeEUt/8.0))
		overclocks = min(overclocks, max(0, machineTierIdx-recipeTierIdx))
	}
	out.Overclocks = overclocks

	perfectHeatOCs := 0
	if p.HeatOC && recipe.RecipeHeat > 0 {
		perfectHeatOCs = min(overclocks, heatSurplus/1800)
	}
	regularOCs := overclocks - perfectHeatOCs
	out.PerfectHeatOCs = perfectHeatOCs

	durDec := 2.0
	if p.OCMode == "perfect" {
		durDec = 4.0
	}
	out.EUPerTick = int64(math.Ceil(effectiveRecipeEUt * math.Pow(4.0, float64(overclocks))))
	rawTicks := (float64(recipe.BaseDurationTicks) * durationModifier) /
		(math.Pow(4.0, float64(perfectHeatOCs)) * math.Pow(durDec, float64(regularOCs)))
	out.DurationTicks = max(int64(1), int64(math.Floor(rawTicks)))
	if rawTicks > 0 && rawTicks < 1 && p.AllowSubTick {
		out.SubTickBatch = 1 / rawTicks
	}
	out.RunsPerSec1 = 20.0 * float64(out.ActualParallel) * out.SubTickBatch / float64(out.DurationTicks)
	return out
}

func log4Ceil(v float64) int {
	if v <= 1.0 {
		return 0
	}
	fraction, exp := math.Frexp(v)
	floor := (exp - 1) >> 1
	if exp%2 == 1 && fraction == 0.5 {
		return floor
	}
	return floor + 1
}

// EraBaseBusPreset defines an era-curated base supply list.
type EraBaseBusPreset struct {
	ID        string   `json:"id"`
	Tier      string   `json:"tier"`
	NameEN    string   `json:"nameEn"`
	NameZH    string   `json:"nameZh"`
	EntityIDs []string `json:"entityIds"`
}

type eraBusSpec struct {
	id, tier, nameEN, nameZH string
	keys                     []string
}

const (
	steelIngotKey = "gregtech:gt.metaitem.01@11305"
	steelDustKey  = "gregtech:gt.metaitem.01@2305"
)

var eraBusSpecs = []eraBusSpec{
	{
		id: "lv", tier: "LV", nameEN: "LV Base Bus", nameZH: "LV 基础母线",
		keys: []string{
			"fluid:water", "fluid:air", "fluid:steam",
			"minecraft:cobblestone@0", "minecraft:sand@0", "minecraft:coal@0",
			"minecraft:iron_ingot@0", "minecraft:gold_ingot@0", "minecraft:redstone@0", "minecraft:clay_ball@0", steelIngotKey,
		},
	},
	{
		id: "mv", tier: "MV", nameEN: "MV Chemical Bus", nameZH: "MV 化工母线",
		keys: []string{
			"fluid:water", "fluid:air", "fluid:oxygen", "fluid:hydrogen", "fluid:nitrogen", "fluid:oil", "fluid:methane",
			"minecraft:cobblestone@0", "minecraft:sand@0", "minecraft:coal@0",
			"minecraft:iron_ingot@0", "minecraft:gold_ingot@0", "minecraft:redstone@0", "minecraft:diamond@0", "minecraft:glowstone_dust@0",
			steelIngotKey, steelDustKey,
		},
	},
	{
		id: "hv", tier: "HV", nameEN: "HV Petrochemical Bus", nameZH: "HV 石化母线",
		keys: []string{
			"fluid:water", "fluid:ic2distilledwater", "fluid:air", "fluid:oxygen", "fluid:hydrogen", "fluid:nitrogen",
			"fluid:chlorine", "fluid:fluorine", "fluid:ethylene", "fluid:methane", "fluid:sulfuricacid",
			"fluid:hydrochloricacid_gt5u", "fluid:lubricant", "fluid:oil",
			"minecraft:coal@0", "minecraft:iron_ingot@0", "minecraft:gold_ingot@0", "minecraft:redstone@0", "minecraft:diamond@0",
		},
	},
	{
		id: "ev", tier: "EV", nameEN: "EV Refinery Bus", nameZH: "EV 精炼母线",
		keys: []string{
			"fluid:water", "fluid:ic2distilledwater", "fluid:oxygen", "fluid:hydrogen", "fluid:nitrogen",
			"fluid:chlorine", "fluid:fluorine", "fluid:ethylene", "fluid:methane", "fluid:sulfuricacid",
			"fluid:hydrochloricacid_gt5u", "fluid:lubricant", "fluid:oil", "fluid:ammonia",
			"minecraft:iron_ingot@0", "minecraft:gold_ingot@0", "minecraft:redstone@0", steelIngotKey, steelDustKey,
		},
	},
	{
		id: "iv", tier: "IV", nameEN: "IV Industrial Bus", nameZH: "IV 工业母线",
		keys: []string{
			"fluid:water", "fluid:ic2distilledwater", "fluid:air", "fluid:liquidair", "fluid:oxygen", "fluid:hydrogen",
			"fluid:nitrogen", "fluid:chlorine", "fluid:fluorine", "fluid:ammonia", "fluid:nitricacid",
			"fluid:ethylene", "fluid:methane", "fluid:sulfuricacid", "fluid:hydrochloricacid_gt5u", "fluid:lubricant",
			"fluid:argon", "fluid:helium", "fluid:molten.polytetrafluoroethylene",
			"minecraft:coal@0", "minecraft:iron_ingot@0", "minecraft:gold_ingot@0", "minecraft:redstone@0", "minecraft:diamond@0",
		},
	},
	{
		id: "luv", tier: "LuV", nameEN: "LuV Chemical Bus", nameZH: "LuV 化工母线",
		keys: []string{
			"fluid:water", "fluid:ic2distilledwater", "fluid:liquidair", "fluid:oxygen", "fluid:hydrogen", "fluid:nitrogen",
			"fluid:chlorine", "fluid:fluorine", "fluid:ammonia", "fluid:nitricacid", "fluid:sulfuricacid",
			"fluid:hydrochloricacid_gt5u", "fluid:argon", "fluid:helium", "fluid:molten.polytetrafluoroethylene",
			"minecraft:iron_ingot@0", "minecraft:gold_ingot@0", "minecraft:redstone@0", steelIngotKey, steelDustKey,
		},
	},
	{
		id: "zpm", tier: "ZPM", nameEN: "ZPM Industrial Bus", nameZH: "ZPM 工业母线",
		keys: []string{
			"fluid:water", "fluid:ic2distilledwater", "fluid:liquidair", "fluid:oxygen", "fluid:hydrogen", "fluid:nitrogen",
			"fluid:chlorine", "fluid:fluorine", "fluid:ammonia", "fluid:nitricacid", "fluid:sulfuricacid",
			"fluid:hydrochloricacid_gt5u", "fluid:argon", "fluid:helium", "fluid:neon", "fluid:krypton", "fluid:xenon",
			"fluid:molten.polytetrafluoroethylene", "minecraft:iron_ingot@0", "minecraft:gold_ingot@0", steelIngotKey, steelDustKey,
		},
	},
}

// PresetsResponse is returned by GET /api/v1/flow/presets.
type PresetsResponse struct {
	VoltageTiers []VoltageTierSpec            `json:"voltageTiers"`
	Coils        []CoilSpec                   `json:"coils"`
	Machines     []MachinePreset              `json:"machines"`
	BaseBuses    []EraBaseBusPreset           `json:"baseBuses"`
	Entities     map[string]store.ItemSummary `json:"entities"`
}

type VoltageTierSpec struct {
	Tier    string `json:"tier"`
	Voltage int64  `json:"voltage"`
}

type presetCatalog interface {
	EntityIDsByKeys([]string) (map[string]string, error)
	Hydrate(map[string]string, string) (map[string]store.ItemSummary, error)
}

// Presets builds the full NeoFlow presets response hydrated against the active catalog.
func Presets(db presetCatalog, lang string) (*PresetsResponse, error) {
	allKeySet := map[string]struct{}{}
	for _, spec := range eraBusSpecs {
		for _, k := range spec.keys {
			allKeySet[k] = struct{}{}
		}
	}
	keyList := slices.Sorted(maps.Keys(allKeySet))
	resolved, err := db.EntityIDsByKeys(keyList)
	if err != nil {
		return nil, err
	}
	refs := make(map[string]string, len(resolved))
	buses := make([]EraBaseBusPreset, 0, len(eraBusSpecs))
	for _, spec := range eraBusSpecs {
		ids := make([]string, 0, len(spec.keys))
		for _, k := range spec.keys {
			if id := resolved[k]; id != "" {
				ids = append(ids, id)
				if strings.HasPrefix(k, "fluid:") || strings.HasPrefix(id, "f_") {
					refs[id] = "fluid"
				} else {
					refs[id] = "item"
				}
			}
		}
		buses = append(buses, EraBaseBusPreset{
			ID: spec.id, Tier: spec.tier, NameEN: spec.nameEN, NameZH: spec.nameZH, EntityIDs: ids,
		})
	}
	entities := map[string]store.ItemSummary{}
	if len(refs) > 0 {
		entities, err = db.Hydrate(refs, lang)
		if err != nil {
			return nil, err
		}
	}
	vt := make([]VoltageTierSpec, len(VoltageTiers))
	for i, name := range VoltageTiers {
		vt[i] = VoltageTierSpec{Tier: name, Voltage: tierVoltages[i]}
	}
	return &PresetsResponse{
		VoltageTiers: vt,
		Coils:        slices.Clone(HeatingCoils),
		Machines:     slices.Clone(BuiltinPresets),
		BaseBuses:    buses,
		Entities:     entities,
	}, nil
}
