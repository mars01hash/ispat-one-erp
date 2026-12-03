// Exact linear-programming solver (two-phase primal simplex, Bland's anti-cycling rule). No dependencies.
// minimise c·x subject to rows a·x {<=,>=,=} b and x >= 0. Used by the PPC charge-mix optimiser.
import type { ModuleDef } from '../modules.ts';

export type LpOp = '<=' | '>=' | '=';
export interface LpConstraint { a: number[]; op: LpOp; b: number; name?: string }
export interface LpResult {
  status: 'optimal' | 'infeasible' | 'unbounded';
  x: number[];
  objective: number;
  /** |a·x − b| for every constraint, in input order. */
  slack: number[];
  iterations: number;
}

const EPS = 1e-9;

export function solveLP(c: number[], constraints: LpConstraint[], maxIter = 5000): LpResult {
  const n = c.length;
  // Normalise to b >= 0.
  const rows = constraints.map((k) => {
    if (k.a.length !== n) throw new Error(`Constraint ${k.name ?? ''} has ${k.a.length} coefficients, expected ${n}`);
    return k.b < 0 ? { a: k.a.map((v) => -v), op: (k.op === '<=' ? '>=' : k.op === '>=' ? '<=' : '=') as LpOp, b: -k.b } : { a: [...k.a], op: k.op, b: k.b };
  });
  const m = rows.length;
  const nSlack = rows.filter((r) => r.op !== '=').length;
  const nArt = rows.filter((r) => r.op !== '<=').length;
  const N = n + nSlack + nArt; // columns excluding RHS
  const T: number[][] = rows.map(() => new Array(N + 1).fill(0));
  const basis: number[] = new Array(m).fill(-1);
  const isArt = new Array(N).fill(false);
  let s = n, art = n + nSlack;
  rows.forEach((r, i) => {
    for (let j = 0; j < n; j++) T[i][j] = r.a[j];
    T[i][N] = r.b;
    if (r.op === '<=') { T[i][s] = 1; basis[i] = s++; }
    else if (r.op === '>=') { T[i][s++] = -1; T[i][art] = 1; isArt[art] = true; basis[i] = art++; }
    else { T[i][art] = 1; isArt[art] = true; basis[i] = art++; }
  });

  let iterations = 0;
  const pivot = (pr: number, pc: number) => {
    const p = T[pr][pc];
    const row = T[pr];
    for (let j = 0; j <= N; j++) row[j] /= p;
    for (let i = 0; i < m; i++) {
      if (i === pr) continue;
      const f = T[i][pc];
      if (Math.abs(f) < EPS) continue;
      const ri = T[i];
      for (let j = 0; j <= N; j++) ri[j] -= f * row[j];
    }
    basis[pr] = pc;
  };

  /** Runs simplex for the cost vector; returns false if unbounded. Bland's rule: lowest-index entering/leaving. */
  const simplex = (cost: number[], allowed: (j: number) => boolean) => {
    for (;;) {
      if (++iterations > maxIter) throw new Error('LP iteration limit reached');
      let enter = -1;
      for (let j = 0; j < N; j++) {
        if (!allowed(j) || basis.includes(j)) continue;
        let d = cost[j];
        for (let i = 0; i < m; i++) d -= cost[basis[i]] * T[i][j];
        if (d < -1e-10) { enter = j; break; }
      }
      if (enter < 0) return true;
      let leave = -1, best = Infinity;
      for (let i = 0; i < m; i++) {
        if (T[i][enter] > EPS) {
          const ratio = T[i][N] / T[i][enter];
          if (ratio < best - 1e-12 || (Math.abs(ratio - best) <= 1e-12 && basis[i] < basis[leave])) { best = ratio; leave = i; }
        }
      }
      if (leave < 0) return false;
      pivot(leave, enter);
    }
  };

  const evalSlack = (x: number[]) => constraints.map((k) => Math.abs(k.a.reduce((acc, v, j) => acc + v * x[j], 0) - k.b));
  const fail = (status: 'infeasible' | 'unbounded'): LpResult => ({ status, x: new Array(n).fill(0), objective: NaN, slack: [], iterations });

  // Phase 1: minimise the sum of artificials.
  if (nArt) {
    const c1 = new Array(N).fill(0).map((_, j) => (isArt[j] ? 1 : 0));
    simplex(c1, () => true);
    const infeas = basis.reduce((acc, b, i) => acc + (isArt[b] ? T[i][N] : 0), 0);
    if (infeas > 1e-7 * Math.max(1, ...rows.map((r) => r.b))) return fail('infeasible');
    // Drive zero-level artificials out of the basis where possible.
    for (let i = 0; i < m; i++) {
      if (!isArt[basis[i]]) continue;
      for (let j = 0; j < N; j++) if (!isArt[j] && Math.abs(T[i][j]) > 1e-9) { pivot(i, j); break; }
    }
  }
  // Phase 2: the real objective; artificials may never re-enter.
  const c2 = new Array(N).fill(0).map((_, j) => (j < n ? c[j] : 0));
  if (!simplex(c2, (j) => !isArt[j])) return fail('unbounded');
  const x = new Array(n).fill(0);
  basis.forEach((b, i) => { if (b < n) x[b] = Math.abs(T[i][N]) < 1e-11 ? 0 : T[i][N]; });
  return { status: 'optimal', x, objective: c.reduce((acc, v, j) => acc + v * x[j], 0), slack: evalSlack(x), iterations };
}

export default [] as ModuleDef[];
