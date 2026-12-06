package plan

import "math"

type LPCompareOp int

const (
	LPEq LPCompareOp = iota
	LPLE
	LPGE
)

type LPStatus string

const (
	LPOptimal    LPStatus = "optimal"
	LPInfeasible LPStatus = "infeasible"
	LPUnbounded  LPStatus = "unbounded"
	LPIterLimit  LPStatus = "iteration_limit"
)

type LPTerm struct {
	Col   int
	Coeff float64
}

type LPConstraint struct {
	Terms []LPTerm
	Op    LPCompareOp
	RHS   float64
}

type LinearProgram struct {
	NumVars       int
	Cost          []float64
	Rows          []LPConstraint
	MaxIterations int
}

type LPResult struct {
	Status     LPStatus
	Objective  float64
	X          []float64
	Iterations int
}

const (
	lpEps       = 1e-9
	lpMaxPivots = 10_000
)

// SolveLP minimizes Cost^T * x subject to Rows and x >= 0 using Two-Phase Simplex with Bland's rule.
func SolveLP(lp LinearProgram) LPResult {
	n := lp.NumVars
	if n < 0 {
		return LPResult{Status: LPInfeasible}
	}
	m := len(lp.Rows)
	if n == 0 {
		for _, row := range lp.Rows {
			ok := (row.Op == LPEq && math.Abs(row.RHS) <= lpEps) ||
				(row.Op == LPLE && row.RHS >= -lpEps) ||
				(row.Op == LPGE && row.RHS <= lpEps)
			if !ok {
				return LPResult{Status: LPInfeasible}
			}
		}
		return LPResult{Status: LPOptimal, X: []float64{}}
	}
	if m == 0 {
		x := make([]float64, n)
		for j := 0; j < n; j++ {
			if j < len(lp.Cost) && lp.Cost[j] < -lpEps {
				return LPResult{Status: LPUnbounded}
			}
		}
		return LPResult{Status: LPOptimal, X: x}
	}

	maxIter := lp.MaxIterations
	if maxIter <= 0 || maxIter > lpMaxPivots {
		maxIter = lpMaxPivots
	}

	// Canonicalize rows so RHS >= 0 and count slack/surplus/artificial columns.
	type normRow struct {
		terms []LPTerm
		op    LPCompareOp
		rhs   float64
	}
	rows := make([]normRow, m)
	numSlacks := 0
	numArtificial := 0
	for i, r := range lp.Rows {
		sign := 1.0
		op := r.Op
		rhs := r.RHS
		if rhs < 0 {
			sign = -1.0
			rhs = -rhs
			switch op {
			case LPLE:
				op = LPGE
			case LPGE:
				op = LPLE
			}
		}
		terms := make([]LPTerm, len(r.Terms))
		for k, t := range r.Terms {
			terms[k] = LPTerm{Col: t.Col, Coeff: sign * t.Coeff}
		}
		rows[i] = normRow{terms: terms, op: op, rhs: rhs}
		switch op {
		case LPLE:
			numSlacks++
		case LPGE:
			numSlacks++
			numArtificial++
		case LPEq:
			numArtificial++
		default:
			return LPResult{Status: LPInfeasible}
		}
	}

	firstSlack := n
	firstArt := n + numSlacks
	totalCols := firstArt + numArtificial
	rhsCol := totalCols

	// Dense tableau: rows 0..m-1 are constraints, row m is objective reduced costs.
	tab := make([][]float64, m+1)
	for i := range tab {
		tab[i] = make([]float64, totalCols+1)
	}
	basis := make([]int, m)
	active := make([]bool, m)
	for i := range active {
		active[i] = true
	}

	nextSlack := firstSlack
	nextArt := firstArt
	for i, r := range rows {
		for _, t := range r.terms {
			if t.Col >= 0 && t.Col < n {
				tab[i][t.Col] += t.Coeff
			}
		}
		tab[i][rhsCol] = r.rhs
		switch r.op {
		case LPLE:
			tab[i][nextSlack] = 1.0
			basis[i] = nextSlack
			nextSlack++
		case LPGE:
			tab[i][nextSlack] = -1.0
			nextSlack++
			tab[i][nextArt] = 1.0
			basis[i] = nextArt
			nextArt++
		case LPEq:
			tab[i][nextArt] = 1.0
			basis[i] = nextArt
			nextArt++
		}
	}

	totalIters := 0
	pivot := func(leave, enter, numCols int) {
		p := tab[leave][enter]
		invP := 1.0 / p
		lrow := tab[leave]
		for j := 0; j < numCols; j++ {
			lrow[j] *= invP
		}
		lrow[rhsCol] *= invP
		lrow[enter] = 1.0

		for r := 0; r <= m; r++ {
			if r == leave || (r < m && !active[r]) {
				continue
			}
			factor := tab[r][enter]
			if factor == 0 {
				continue
			}
			trow := tab[r]
			for j := 0; j < numCols; j++ {
				trow[j] -= factor * lrow[j]
			}
			trow[rhsCol] -= factor * lrow[rhsCol]
			trow[enter] = 0.0
		}
		basis[leave] = enter
		totalIters++
	}

	runSimplex := func(numCols int) LPStatus {
		for {
			// Bland's rule: first column with reduced cost < -lpEps enters.
			enter := -1
			for j := 0; j < numCols; j++ {
				if tab[m][j] < -lpEps {
					enter = j
					break
				}
			}
			if enter == -1 {
				return LPOptimal
			}

			// Minimum ratio test with Bland's tie-breaker (smallest basic variable index).
			leave := -1
			bestRatio := math.Inf(1)
			for i := 0; i < m; i++ {
				if !active[i] {
					continue
				}
				a := tab[i][enter]
				if a <= lpEps {
					continue
				}
				rhs := tab[i][rhsCol]
				if rhs < 0 && rhs >= -lpEps {
					rhs = 0
				}
				ratio := rhs / a
				if leave == -1 || ratio < bestRatio || (ratio == bestRatio && basis[i] < basis[leave]) {
					leave = i
					bestRatio = ratio
				}
			}
			if leave == -1 {
				return LPUnbounded
			}
			if totalIters == maxIter {
				return LPIterLimit
			}
			pivot(leave, enter, numCols)
		}
	}

	// Phase I: minimize sum of artificial variables.
	if numArtificial > 0 {
		for j := firstArt; j < totalCols; j++ {
			tab[m][j] = 1.0
		}
		for i := 0; i < m; i++ {
			if basis[i] >= firstArt {
				for j := 0; j < totalCols; j++ {
					tab[m][j] -= tab[i][j]
				}
				tab[m][rhsCol] -= tab[i][rhsCol]
			}
		}
		status := runSimplex(totalCols)
		if status != LPOptimal {
			return LPResult{Status: status, Iterations: totalIters}
		}
		// Read the remaining artificial values directly to avoid cancellation
		// in the Phase I objective after pivoting.
		for i, b := range basis {
			if b >= firstArt {
				if math.Abs(tab[i][rhsCol]) > lpEps {
					return LPResult{Status: LPInfeasible, Iterations: totalIters}
				}
				tab[i][rhsCol] = 0
			}
		}
		// Drive any remaining degenerate artificial variables out of the basis.
		for i := 0; i < m; i++ {
			if !active[i] || basis[i] < firstArt {
				continue
			}
			pivotCol := -1
			bestAbs := lpEps
			for j := 0; j < firstArt; j++ {
				if v := math.Abs(tab[i][j]); v > bestAbs {
					bestAbs = v
					pivotCol = j
				}
			}
			if pivotCol >= 0 {
				if totalIters == maxIter {
					return LPResult{Status: LPIterLimit, Iterations: totalIters}
				}
				pivot(i, pivotCol, firstArt)
			} else {
				// Redundant 0 == 0 row.
				active[i] = false
			}
		}
	}

	// Phase II: install true objective on columns 0..firstArt-1.
	for j := 0; j <= totalCols; j++ {
		tab[m][j] = 0
	}
	for j := 0; j < n && j < len(lp.Cost); j++ {
		tab[m][j] = lp.Cost[j]
	}
	for i := 0; i < m; i++ {
		if !active[i] {
			continue
		}
		b := basis[i]
		if b < n && b < len(lp.Cost) && lp.Cost[b] != 0 {
			c := lp.Cost[b]
			for j := 0; j < firstArt; j++ {
				tab[m][j] -= c * tab[i][j]
			}
			tab[m][rhsCol] -= c * tab[i][rhsCol]
		}
	}

	status := runSimplex(firstArt)
	if status != LPOptimal {
		return LPResult{Status: status, Iterations: totalIters}
	}
	x := make([]float64, n)
	for i := 0; i < m; i++ {
		if active[i] && basis[i] < n {
			val := tab[i][rhsCol]
			if val < 0 && val >= -lpEps {
				val = 0
			}
			x[basis[i]] = val
		}
	}
	return LPResult{
		Status:     LPOptimal,
		Objective:  -tab[m][rhsCol],
		X:          x,
		Iterations: totalIters,
	}
}
