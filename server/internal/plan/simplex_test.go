package plan

import (
	"testing"
)

func TestSimplexDistillationMultiOutput(t *testing.T) {
	// 1 crude -> 2 diesel + 1 naphtha + 1 gas; demand diesel >= 10, naphtha >= 3
	// Variables: r0 (distillation), w_diesel, w_naphtha, w_gas
	lp := LinearProgram{
		NumVars: 4,
		Cost:    []float64{10, 0.001, 0.001, 0.001},
		Rows: []LPConstraint{
			{Op: LPEq, RHS: 10, Terms: []LPTerm{{0, 2}, {1, -1}}},
			{Op: LPEq, RHS: 3, Terms: []LPTerm{{0, 1}, {2, -1}}},
			{Op: LPEq, RHS: 0, Terms: []LPTerm{{0, 1}, {3, -1}}},
		},
	}
	res := SolveLP(lp)
	if res.Status != LPOptimal {
		t.Fatalf("status=%s", res.Status)
	}
	if !almostEqual(res.X[0], 5, 1e-7) || !almostEqual(res.X[1], 0, 1e-7) ||
		!almostEqual(res.X[2], 2, 1e-7) || !almostEqual(res.X[3], 5, 1e-7) {
		t.Fatalf("unexpected solution: %+v", res.X)
	}
}

func TestSimplexChemicalRecyclingLoop(t *testing.T) {
	// Main recipe r0: consumes 100 acid + 10 raw -> produces 10 product + 95 dilute
	// Recovery recipe r1: consumes 95 dilute -> produces 95 acid
	// Demand: 10 product. Net external acid makeup must be 5, r0=1, r1=1!
	// Vars: 0:r0, 1:r1, 2:u_acid, 3:u_dilute, 4:u_product, 5:w_acid, 6:w_dilute, 7:w_product
	lp := LinearProgram{
		NumVars: 8,
		Cost:    []float64{1, 1, 10, 1e6, 1e6, 1e-3, 1e-3, 1e-3},
		Rows: []LPConstraint{
			// product: 10*r0 + u_product - w_product = 10
			{Op: LPEq, RHS: 10, Terms: []LPTerm{{0, 10}, {4, 1}, {7, -1}}},
			// acid: -100*r0 + 95*r1 + u_acid - w_acid = 0
			{Op: LPEq, RHS: 0, Terms: []LPTerm{{0, -100}, {1, 95}, {2, 1}, {5, -1}}},
			// dilute: 95*r0 - 95*r1 + u_dilute - w_dilute = 0
			{Op: LPEq, RHS: 0, Terms: []LPTerm{{0, 95}, {1, -95}, {3, 1}, {6, -1}}},
		},
	}
	res := SolveLP(lp)
	if res.Status != LPOptimal {
		t.Fatalf("status=%s", res.Status)
	}
	if !almostEqual(res.X[0], 1, 1e-7) || !almostEqual(res.X[1], 1, 1e-7) || !almostEqual(res.X[2], 5, 1e-7) {
		t.Fatalf("loop balance mismatch: r0=%.4f r1=%.4f u_acid=%.4f", res.X[0], res.X[1], res.X[2])
	}
}

func TestSimplexObjectivesAndReverseMaxTarget(t *testing.T) {
	// Two producers for X: r0 costs 100 EU, 1 machine; r1 costs 20 EU, 4 machines. Demand X = 10.
	minEU := SolveLP(LinearProgram{
		NumVars: 2, Cost: []float64{100, 20},
		Rows: []LPConstraint{{Op: LPEq, RHS: 10, Terms: []LPTerm{{0, 1}, {1, 1}}}},
	})
	if minEU.Status != LPOptimal || !almostEqual(minEU.X[1], 10, 1e-7) {
		t.Fatalf("minEU: %+v", minEU)
	}
	minMach := SolveLP(LinearProgram{
		NumVars: 2, Cost: []float64{1, 4},
		Rows: []LPConstraint{{Op: LPEq, RHS: 10, Terms: []LPTerm{{0, 1}, {1, 1}}}},
	})
	if minMach.Status != LPOptimal || !almostEqual(minMach.X[0], 10, 1e-7) {
		t.Fatalf("minMach: %+v", minMach)
	}

	// Reverse max_target: maximize lambda (var 1) subject to 2*r0 - 10*lambda = 0 and 128*r0 <= 8192
	rev := SolveLP(LinearProgram{
		NumVars: 2, Cost: []float64{0, -1},
		Rows: []LPConstraint{
			{Op: LPEq, RHS: 0, Terms: []LPTerm{{0, 2}, {1, -10}}},
			{Op: LPLE, RHS: 8192, Terms: []LPTerm{{0, 128}}},
		},
	})
	if rev.Status != LPOptimal || !almostEqual(rev.X[0], 64, 1e-7) || !almostEqual(rev.X[1], 12.8, 1e-7) {
		t.Fatalf("reverse max_target: %+v", rev)
	}
}

func TestSimplexInfeasibleUnboundedAndRedundant(t *testing.T) {
	// Conflicting pins: x0 = 5 AND x0 <= 2
	inf := SolveLP(LinearProgram{
		NumVars: 1, Cost: []float64{1},
		Rows: []LPConstraint{
			{Op: LPEq, RHS: 5, Terms: []LPTerm{{0, 1}}},
			{Op: LPLE, RHS: 2, Terms: []LPTerm{{0, 1}}},
		},
	})
	if inf.Status != LPInfeasible {
		t.Fatalf("expected infeasible, got %+v", inf)
	}

	// Unbounded: minimize -x0 with x0 >= 0
	unb := SolveLP(LinearProgram{
		NumVars: 1, Cost: []float64{-1},
		Rows: []LPConstraint{{Op: LPGE, RHS: 1, Terms: []LPTerm{{0, 1}}}},
	})
	if unb.Status != LPUnbounded {
		t.Fatalf("expected unbounded, got %+v", unb)
	}

	// Duplicate/redundant equality rows (degenerate artificial cleanup)
	red := SolveLP(LinearProgram{
		NumVars: 2, Cost: []float64{3, 2},
		Rows: []LPConstraint{
			{Op: LPEq, RHS: 4, Terms: []LPTerm{{0, 1}, {1, 1}}},
			{Op: LPEq, RHS: 4, Terms: []LPTerm{{0, 1}, {1, 1}}},
		},
	})
	if red.Status != LPOptimal || !almostEqual(red.X[1], 4, 1e-7) {
		t.Fatalf("redundant rows failed: %+v", red)
	}
}
