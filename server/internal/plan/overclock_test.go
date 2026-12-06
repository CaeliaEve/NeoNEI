package plan

import (
	"encoding/json"
	"maps"
	"math"
	"slices"
	"testing"

	"github.com/CaeliaEve/NeoNEI/server/internal/store"
)

func almostEqual(a, b, tol float64) bool {
	return math.Abs(a-b) <= tol
}

func TestVoltageAndCoilTables(t *testing.T) {
	if TierVoltage("ULV") != 8 || TierVoltage("LV") != 32 || TierVoltage("IV") != 8192 || TierVoltage("MAX") != 2147483640 {
		t.Fatalf("unexpected tier voltages: ULV=%d LV=%d IV=%d MAX=%d",
			TierVoltage("ULV"), TierVoltage("LV"), TierVoltage("IV"), TierVoltage("MAX"))
	}
	if TierVoltage("INVALID") != 0 {
		t.Fatalf("invalid tier should return 0")
	}
	if c, ok := LookupCoil("cupronickel"); !ok || c.Heat != 1801 || c.Tier != "LV" {
		t.Fatalf("cupronickel coil: %+v (%v)", c, ok)
	}
	if c, ok := LookupCoil("hssg"); !ok || c.Heat != 5401 || c.Tier != "IV" {
		t.Fatalf("hssg coil: %+v (%v)", c, ok)
	}
	if c, ok := LookupCoil("eternal"); !ok || c.Heat != 13501 || c.Tier != "MAX" {
		t.Fatalf("eternal coil: %+v (%v)", c, ok)
	}
}

func TestOverclockStandardAndULVFloor(t *testing.T) {
	// 1) ULV 8 EU/t recipe in LV machine -> 0 overclocks (32 EU/t LV floor!)
	res := CalculateOverclock(
		RecipePhysics{EUPerTick: 8, BaseDurationTicks: 100, HasDuration: true},
		MachineConfig{Preset: "singleblock", VoltageTier: "LV"},
	)
	if res.Overclocks != 0 || res.EUPerTick != 8 || res.DurationTicks != 100 || res.Underpowered {
		t.Fatalf("ULV in LV floor failed: %+v", res)
	}

	// 2) ULV 8 EU/t recipe in MV machine -> 1 overclock (128 / 32 = 4 => 1 OC)
	res = CalculateOverclock(
		RecipePhysics{EUPerTick: 8, BaseDurationTicks: 100, HasDuration: true},
		MachineConfig{Preset: "singleblock", VoltageTier: "MV"},
	)
	if res.Overclocks != 1 || res.EUPerTick != 32 || res.DurationTicks != 50 {
		t.Fatalf("ULV in MV failed: %+v", res)
	}

	// 3) LV 30 EU/t, 200t recipe in HV singleblock -> 2 standard OCs (4^2=16x EU, 2^2=4x speed)
	res = CalculateOverclock(
		RecipePhysics{EUPerTick: 30, BaseDurationTicks: 200, HasDuration: true},
		MachineConfig{Preset: "singleblock", VoltageTier: "HV"},
	)
	if res.Overclocks != 2 || res.EUPerTick != 480 || res.DurationTicks != 50 || !almostEqual(res.RunsPerSec1, 0.4, 1e-9) {
		t.Fatalf("LV in HV standard OC failed: %+v", res)
	}

	// 4) Underpowered: HV 480 EU/t in LV machine
	res = CalculateOverclock(
		RecipePhysics{EUPerTick: 480, BaseDurationTicks: 100, HasDuration: true},
		MachineConfig{Preset: "singleblock", VoltageTier: "LV"},
	)
	if !res.Underpowered || res.TiersAbove != -1 {
		t.Fatalf("expected underpowered: %+v", res)
	}
}

func TestOverclockLCRPerfectAndSubTick(t *testing.T) {
	// LCR (4x/4x perfect OC, 2A hatch): LV 30 EU/t, 160t in HV (512V) -> 2 perfect OCs -> 480 EU/t, 10t
	res := CalculateOverclock(
		RecipePhysics{EUPerTick: 30, BaseDurationTicks: 160, HasDuration: true},
		MachineConfig{Preset: "lcr", VoltageTier: "HV"},
	)
	if res.Overclocks != 2 || res.EUPerTick != 480 || res.DurationTicks != 10 || !almostEqual(res.SubTickBatch, 1.0, 1e-9) {
		t.Fatalf("LCR HV perfect OC failed: %+v", res)
	}

	// Sub-tick clamp: LV 30 EU/t, 20t in IV LCR (8192V, 4 perfect OCs -> 20 / 256 = 0.078125t)
	res = CalculateOverclock(
		RecipePhysics{EUPerTick: 30, BaseDurationTicks: 20, HasDuration: true},
		MachineConfig{Preset: "lcr", VoltageTier: "IV"},
	)
	if res.DurationTicks != 1 || !almostEqual(res.SubTickBatch, 256.0/20.0, 1e-6) {
		t.Fatalf("LCR sub-tick failed: %+v", res)
	}

	// Singleblock clamps to 1t WITHOUT sub-tick batching
	sb := CalculateOverclock(
		RecipePhysics{EUPerTick: 30, BaseDurationTicks: 2, HasDuration: true},
		MachineConfig{Preset: "singleblock", VoltageTier: "EV"},
	)
	if sb.DurationTicks != 1 || !almostEqual(sb.SubTickBatch, 1.0, 1e-9) {
		t.Fatalf("singleblock should not sub-tick: %+v", sb)
	}
}

func TestOverclockEBFCoilBonusesAndParallelHelperClamping(t *testing.T) {
	// Titanium-like EBF recipe: 480 EU/t, 400t, 1700K
	// EBF on HV (512V, 2A -> +100K hatch bonus) with Nichrome coil (3601K) => effectiveHeat = 3701K.
	// heatSurplus = 3701 - 1700 = 2001K => floor(2001/900) = 2 EU discounts (0.95^2 = 0.9025),
	// floor(2001/1800) = 1 heat perfect OC upgrade!
	// singleParallelEUt = 480 * 0.9025 = 433.2. On EV (2048V, 2A -> 1 OC):
	// effectiveHeat on EV = 3601 + 100*(4-2) = 3801K, surplus = 2101K -> 2 discounts (0.9025), 1 perfect heat OC.
	// 1 OC -> perfectHeatOCs=1, regularOCs=0 -> euPerTick=ceil(433.2 * 4)=1733, ticks=floor(400/4)=100.
	res := CalculateOverclock(
		RecipePhysics{EUPerTick: 480, BaseDurationTicks: 400, RecipeHeat: 1700, HasDuration: true},
		MachineConfig{Preset: "ebf", VoltageTier: "EV", CoilTier: "nichrome"},
	)
	if res.EffectiveHeat != 3801 || res.Overclocks != 1 || res.PerfectHeatOCs != 1 ||
		res.EUPerTick != 1733 || res.DurationTicks != 100 || res.InsufficientHeat {
		t.Fatalf("EBF coil bonus mismatch: %+v", res)
	}

	// Insufficient heat check (including explicit coilTier: "none")
	cold := CalculateOverclock(
		RecipePhysics{EUPerTick: 480, BaseDurationTicks: 400, RecipeHeat: 3000, HasDuration: true},
		MachineConfig{Preset: "ebf", VoltageTier: "HV", CoilTier: "cupronickel"},
	)
	if !cold.InsufficientHeat {
		t.Fatalf("expected insufficient heat: %+v", cold)
	}
	noCoil := CalculateOverclock(
		RecipePhysics{EUPerTick: 480, BaseDurationTicks: 400, RecipeHeat: 1700, HasDuration: true},
		MachineConfig{Preset: "ebf", VoltageTier: "HV", CoilTier: "none"},
	)
	if !noCoil.InsufficientHeat || noCoil.EffectiveHeat != 0 {
		t.Fatalf("explicit none coil should fail heat check: %+v", noCoil)
	}

	// Mega EBF (256 max parallel, amperageOC=true) on 2A IV (16,384 EU/t) running 1920 EU/t recipe (2000K) with TPV coil (4501+300=4801K):
	// heatSurplus = 2801 => 3 discounts (0.95^3 = 0.857375) => singleParallelEUt = 1646.16.
	// ParallelHelper clamps actualParallel = floor(16384 / 1646.16) = 9 (NOT underpowered!).
	mebf := CalculateOverclock(
		RecipePhysics{EUPerTick: 1920, BaseDurationTicks: 200, RecipeHeat: 2000, HasDuration: true},
		MachineConfig{Preset: "mebf", VoltageTier: "IV", Amperage: 2, CoilTier: "tpv"},
	)
	if mebf.Underpowered || mebf.ActualParallel != 9 {
		t.Fatalf("Mega EBF ParallelHelper clamping failed: %+v", mebf)
	}
}

func TestDefaultPresetForCategory(t *testing.T) {
	if DefaultPresetForCategory("gt.recipe.blastfurnace") != "ebf" {
		t.Fatalf("expected ebf")
	}
	if DefaultPresetForCategory("gt.recipe.largechemicalreactor") != "lcr" {
		t.Fatalf("expected lcr")
	}
	if DefaultPresetForCategory("gt.recipe.distillationtower") != "distillation_tower" {
		t.Fatalf("expected distillation_tower")
	}
	if DefaultPresetForCategory("gt.recipe.assembler") != "singleblock" {
		t.Fatalf("expected singleblock")
	}
}

func TestOverclockModifiersAndAmperage(t *testing.T) {
	eut, ticks := int64(30), int64(5)
	recipe := ExtractRecipePhysics(store.RecipeSummary{
		EUPerTick: &eut, DurationTicks: &ticks,
		Properties: json.RawMessage(`{"coil_heat":1801,"amperage":2}`),
	})
	if recipe.RecipeHeat != 1801 || recipe.RecipeAmperage != 2 || !recipe.HasDuration {
		t.Fatalf("unexpected recipe physics: %+v", recipe)
	}
	// Two recipe amps at 30 EU/t, a 50% EU discount, and 2A LV can run two
	// parallels at 30 EU/t each. No-OC duration rounds up from 2.5 ticks.
	res := CalculateOverclock(recipe, MachineConfig{
		VoltageTier: "LV", Amperage: 2, Parallel: 4, OCMode: "none",
		SpeedMultiplier: 2, EutDiscount: .5, MachineHeat: 1801,
	})
	if res.Underpowered || res.InsufficientHeat || res.ActualParallel != 2 ||
		res.EUPerTick != 60 || res.DurationTicks != 3 || res.Overclocks != 0 ||
		!almostEqual(res.RunsPerSec1, 40.0/3, 1e-9) {
		t.Fatalf("unexpected no-OC result: %+v", res)
	}

	// On 4A LV, a 32 EU/t recipe can overclock only with amperage OC enabled.
	recipe = RecipePhysics{EUPerTick: 32, BaseDurationTicks: 10, HasDuration: true}
	cfg := MachineConfig{VoltageTier: "LV", Amperage: 4}
	if r := CalculateOverclock(recipe, cfg); r.Overclocks != 0 || r.EUPerTick != 32 {
		t.Fatalf("amperage OC disabled: %+v", r)
	}
	enabled := true
	cfg.AmperageOC = &enabled
	if r := CalculateOverclock(recipe, cfg); r.Overclocks != 1 || r.EUPerTick != 128 || r.DurationTicks != 5 {
		t.Fatalf("amperage OC enabled: %+v", r)
	}

	// Zero EU/t never overclocks, and all requested parallels fit.
	free := CalculateOverclock(RecipePhysics{BaseDurationTicks: 1, HasDuration: true},
		MachineConfig{Preset: "lcr", VoltageTier: "IV", Parallel: 4, SpeedMultiplier: 2})
	if free.ActualParallel != 4 || free.EUPerTick != 0 || free.Overclocks != 0 || free.DurationTicks != 1 ||
		free.SubTickBatch != 1 || free.RunsPerSec1 != 80 {
		t.Fatalf("unexpected zero-EU recipe: %+v", free)
	}
}

func TestOverclockEBFHeatThresholds(t *testing.T) {
	recipe := RecipePhysics{EUPerTick: 480, BaseDurationTicks: 401, RecipeHeat: 1801, HasDuration: true}
	for _, tc := range []struct {
		surplus, perfectOCs int
		eut, ticks          int64
	}{
		{899, 0, 1920, 200},
		{900, 0, 1824, 200},
		{1799, 0, 1824, 200},
		{1800, 1, 1733, 100},
	} {
		res := CalculateOverclock(recipe, MachineConfig{
			Preset: "ebf", VoltageTier: "EV", MachineHeat: recipe.RecipeHeat + tc.surplus - 200,
		})
		if res.EffectiveHeat != recipe.RecipeHeat+tc.surplus || res.Overclocks != 1 ||
			res.PerfectHeatOCs != tc.perfectOCs || res.EUPerTick != tc.eut || res.DurationTicks != tc.ticks {
			t.Errorf("%dK surplus: unexpected overclock result %+v", tc.surplus, res)
		}
	}
	if coil := MinimumCoilForHeat(1901, "HV", true); coil != "cupronickel" {
		t.Errorf("minimum coil accounting for HV hatch bonus = %q", coil)
	}
}

func TestPresetsHydratesCatalogIDs(t *testing.T) {
	catalog := &testPresetCatalog{t: t}
	got, err := Presets(catalog, "zh_CN")
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Machines) != 7 || len(got.Coils) != 15 || len(got.VoltageTiers) != 15 {
		t.Fatalf("incomplete preset tables: %+v", got)
	}
	var tiers []string
	for _, bus := range got.BaseBuses {
		tiers = append(tiers, bus.Tier)
		if !slices.Contains(bus.EntityIDs, "f_fixture_water") {
			t.Errorf("%s bus missing resolved water: %v", bus.Tier, bus.EntityIDs)
		}
		for _, id := range bus.EntityIDs {
			if _, ok := got.Entities[id]; !ok {
				t.Errorf("%s bus has unhydrated ID %q", bus.Tier, id)
			}
		}
	}
	if !slices.Equal(tiers, []string{"LV", "MV", "HV", "EV", "IV", "LuV", "ZPM"}) {
		t.Errorf("base bus tiers: %v", tiers)
	}
	if !slices.Equal(got.BaseBuses[0].EntityIDs, []string{"f_fixture_water", "i_fixture_iron"}) ||
		got.Entities["f_fixture_water"].Name != "水" {
		t.Fatalf("lost localized catalog entries: %+v", got)
	}
}

type testPresetCatalog struct{ t *testing.T }

func (c *testPresetCatalog) EntityIDsByKeys(keys []string) (map[string]string, error) {
	c.t.Helper()
	known := map[string]string{"fluid:water": "f_fixture_water", "minecraft:iron_ingot@0": "i_fixture_iron"}
	found := make(map[string]string)
	for _, key := range keys {
		if id := known[key]; id != "" {
			found[key] = id
		}
	}
	return found, nil
}

func (c *testPresetCatalog) Hydrate(refs map[string]string, lang string) (map[string]store.ItemSummary, error) {
	c.t.Helper()
	want := map[string]string{"f_fixture_water": "fluid", "i_fixture_iron": "item"}
	if lang != "zh_CN" || !maps.Equal(refs, want) {
		c.t.Fatalf("hydrate called with %v, %q", refs, lang)
	}
	return map[string]store.ItemSummary{
		"f_fixture_water": {ID: "f_fixture_water", Kind: "fluid", Name: "水", Locale: lang},
		"i_fixture_iron":  {ID: "i_fixture_iron", Kind: "item", Name: "铁锭", Locale: lang},
	}, nil
}
