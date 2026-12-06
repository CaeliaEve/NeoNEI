package plan

import "testing"

func TestSimplexDistillationMultiOutput(t *testing.T) {
	// One unit of crude feeds a tower with six outputs. Meet the diesel and
	// naphtha targets and leave the other four products in the surplus columns.
	assertLPOptimum(t, SolveLP(LinearProgram{
		NumVars: 8,
		Cost:    []float64{10, 0.001, 0.001, 0.001, 0.001, 0.001, 0.001, 1},
		Rows: []LPConstraint{
			{Op: LPEq, RHS: 0, Terms: []LPTerm{{0, -1}, {7, 1}}},
			{Op: LPEq, RHS: 10, Terms: []LPTerm{{0, 2}, {1, -1}}},
			{Op: LPEq, RHS: 3, Terms: []LPTerm{{0, 1}, {2, -1}}},
			{Op: LPEq, RHS: 0, Terms: []LPTerm{{0, 1}, {3, -1}}},
			{Op: LPEq, RHS: 0, Terms: []LPTerm{{0, 3}, {4, -1}}},
			{Op: LPEq, RHS: 0, Terms: []LPTerm{{0, 2}, {5, -1}}},
			{Op: LPEq, RHS: 0, Terms: []LPTerm{{0, 4}, {6, -1}}},
		},
	}), 55.052, 5, 0, 2, 5, 15, 10, 20, 5)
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
	assertLPOptimum(t, SolveLP(lp), 52, 1, 1, 5, 0, 0, 0, 0, 0)

	// A loop that loses acid cannot keep delivering product with zero makeup.
	lp.Rows = append(lp.Rows,
		LPConstraint{Op: LPLE, Terms: []LPTerm{{2, 1}}},
		LPConstraint{Op: LPLE, Terms: []LPTerm{{3, 1}}},
		LPConstraint{Op: LPLE, Terms: []LPTerm{{4, 1}}},
	)
	if res := SolveLP(lp); res.Status != LPInfeasible {
		t.Fatalf("expected infeasible closed loop, got %+v", res)
	}
}

func TestSimplexObjectivesAndReverseMaxTarget(t *testing.T) {
	// Three routes produce X. Each wins with a different objective.
	lp := LinearProgram{
		NumVars: 3,
		Rows:    []LPConstraint{{Op: LPEq, RHS: 10, Terms: []LPTerm{{0, 1}, {1, 1}, {2, 1}}}},
	}
	lp.Cost = []float64{100, 20, 60}
	assertLPOptimum(t, SolveLP(lp), 200, 0, 10, 0)
	lp.Cost = []float64{1, 4, 2}
	assertLPOptimum(t, SolveLP(lp), 10, 10, 0, 0)
	lp.Cost = []float64{30, 20, 10}
	assertLPOptimum(t, SolveLP(lp), 100, 0, 0, 10)

	// Maximize lambda (var 1) subject to 2*r0 = 10*lambda and 128*r0 <= 8192.
	reverse := LinearProgram{
		NumVars: 2, Cost: []float64{0, -1},
		Rows: []LPConstraint{
			{Op: LPEq, RHS: 0, Terms: []LPTerm{{0, 2}, {1, -10}}},
			{Op: LPLE, RHS: 8192, Terms: []LPTerm{{0, 128}}},
		},
	}
	assertLPOptimum(t, SolveLP(reverse), -12.8, 64, 12.8)
	// Each run consumes three raw inputs; an input cap of 60 binds before power.
	reverse.Rows = append(reverse.Rows, LPConstraint{Op: LPLE, RHS: 60, Terms: []LPTerm{{0, 3}}})
	assertLPOptimum(t, SolveLP(reverse), -4, 20, 4)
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

func TestSimplexBlandCyclingExample(t *testing.T) {
	// Beale's LP cycles with the most-negative reduced cost rule.
	assertLPOptimum(t, SolveLP(LinearProgram{
		NumVars: 4, Cost: []float64{-10, 57, 9, 24}, MaxIterations: 20,
		Rows: []LPConstraint{
			{Op: LPLE, Terms: []LPTerm{{0, .5}, {1, -5.5}, {2, -2.5}, {3, 9}}},
			{Op: LPLE, Terms: []LPTerm{{0, .5}, {1, -1.5}, {2, -.5}, {3, 1}}},
			{Op: LPLE, RHS: 1, Terms: []LPTerm{{0, 1}}},
		},
	}), -1, 1, 0, 1, 0)
}

func TestSimplexPivotBudget(t *testing.T) {
	// Phase I needs one improving pivot and one zero-RHS cleanup pivot on a
	// negative coefficient. Phase II needs a third pivot to maximize the second variable.
	lp := LinearProgram{
		NumVars: 3, Cost: []float64{0, -1, 0},
		Rows: []LPConstraint{
			{Op: LPEq, RHS: 1, Terms: []LPTerm{{0, 1}}},
			{Op: LPEq, Terms: []LPTerm{{2, -1}}},
			{Op: LPLE, RHS: 2, Terms: []LPTerm{{1, 1}, {2, -1}}},
		},
	}
	for _, limit := range []int{1, 2} {
		lp.MaxIterations = limit
		if res := SolveLP(lp); res.Status != LPIterLimit || res.Iterations != limit {
			t.Fatalf("budget %d: got %+v", limit, res)
		}
	}
	lp.MaxIterations = 3
	res := SolveLP(lp)
	assertLPOptimum(t, res, -2, 1, 2, 0)
	if res.Iterations != lp.MaxIterations {
		t.Fatalf("expected optimal on last allowed pivot, got %+v", res)
	}
}

func TestSimplexNegativeRHSAndStrictRatio(t *testing.T) {
	// Normalizing negative right-hand sides reverses both inequality signs.
	assertLPOptimum(t, SolveLP(LinearProgram{
		NumVars: 1, Cost: []float64{-1},
		Rows: []LPConstraint{
			{Op: LPLE, RHS: -1, Terms: []LPTerm{{0, -1}}},
			{Op: LPGE, RHS: -2, Terms: []LPTerm{{0, -1}}},
		},
	}), -2, 2)

	// The ratios differ by only 1e-12, but choosing the looser row violates
	// the tighter constraint by one whole unit after the pivot.
	res := SolveLP(LinearProgram{
		NumVars: 1, Cost: []float64{-1},
		Rows: []LPConstraint{
			{Op: LPLE, RHS: 1e12 + 1, Terms: []LPTerm{{0, 1e12}}},
			{Op: LPLE, RHS: 1e12, Terms: []LPTerm{{0, 1e12}}},
		},
	})
	if res.Status != LPOptimal || len(res.X) != 1 || res.X[0] != 1 {
		t.Fatalf("expected the tighter bound, got %+v", res)
	}
}

func TestSimplexTrivialAndSmallInfeasible(t *testing.T) {
	assertLPOptimum(t, SolveLP(LinearProgram{Rows: []LPConstraint{{Op: LPGE, RHS: -1}}}), 0)
	assertLPOptimum(t, SolveLP(LinearProgram{NumVars: 2, Cost: []float64{1, 2}}), 0, 0, 0)
	if res := SolveLP(LinearProgram{NumVars: 1, Cost: []float64{-1}}); res.Status != LPUnbounded {
		t.Fatalf("expected unbounded without constraints, got %+v", res)
	}
	// Even a small positive artificial residual above tolerance is infeasible.
	lp := LinearProgram{NumVars: 1, Rows: []LPConstraint{{Op: LPEq, RHS: 1e-8}}}
	if res := SolveLP(lp); res.Status != LPInfeasible {
		t.Fatalf("expected infeasible constant equality, got %+v", res)
	}
}

func assertLPOptimum(t *testing.T, res LPResult, objective float64, want ...float64) {
	t.Helper()
	if res.Status != LPOptimal || len(res.X) != len(want) || !almostEqual(res.Objective, objective, 1e-7) {
		t.Fatalf("got %+v, want optimal with objective %g and x=%v", res, objective, want)
	}
	for i, w := range want {
		if !almostEqual(res.X[i], w, 1e-7) {
			t.Fatalf("got x=%v, want %v", res.X, want)
		}
	}
}
