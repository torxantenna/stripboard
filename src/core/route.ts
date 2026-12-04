import { geometry } from './footprints';
import type { Problem } from './problem';
import { routePerfboard } from './perfroute';
import { DEFAULT_PERF, DEFAULT_WEIGHTS, type CostWeights, type Cut, type Hole, type Layout, type Link, type RouteOptions, type RouteResult, type Segment, type Unrouted, type Violation } from './types';

export const EMPTY = -2;
export const NC = -1;

/** Occupancy flags per hole. */
export const F_PIN = 1;
export const F_BODY = 2;
const F_LINK = 4; // a link wire passes over / ends at this hole
const F_LINK_END = 8; // a link is soldered here

interface Run {
  net: number;
  y: number;
  pinMin: number;
  pinMax: number;
  /** Copper this run must keep: its pins and its link ends. */
  claimLo: number;
  claimHi: number;
  /** Range a link endpoint may use, before cut placement (inclusive). */
  rangeLo: number;
  rangeHi: number;
  /** Gap index to the left / right on the same strip, or -1 at the strip end. */
  gapL: number;
  gapR: number;
  /** A stretch of otherwise unused strip that relays a net between two links. */
  bus?: boolean;
}

interface Gap {
  y: number;
  left: number; // run index
  right: number; // run index
  /** Furthest copper the left run must keep, and nearest the right run must keep. */
  leftMax: number;
  rightMin: number;
  shorted: boolean;
}

class UnionFind {
  parent: Int32Array;
  constructor(n: number) {
    this.parent = new Int32Array(n);
    for (let i = 0; i < n; i++) this.parent[i] = i;
  }
  find(a: number): number {
    const p = this.parent;
    while (p[a] !== a) {
      p[a] = p[p[a]];
      a = p[a];
    }
    return a;
  }
  union(a: number, b: number): boolean {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return false;
    this.parent[ra] = rb;
    return true;
  }
}

export { UnionFind };

/** Per-hole occupancy of a placement, with overlap and off-board problems. */
export interface Occupancy {
  /** F_PIN / F_BODY flags per hole. */
  flags: Uint8Array;
  /** Net index of the pin in each hole, NC (-1) for an unconnected pin, EMPTY (-2) for none. */
  pinNet: Int32Array;
  violations: Violation[];
}

export function occupancy(problem: Problem, layout: Layout): Occupancy {
  const { holes: W, strips: H } = problem.board;
  const N = W * H;
  const flags = new Uint8Array(N);
  const pinNet = new Int32Array(N).fill(EMPTY);
  const pinCount = new Uint8Array(N);
  const bodyCount = new Uint8Array(N);
  const violations: Violation[] = [];
  for (let ci = 0; ci < layout.length; ci++) {
    const pl = layout[ci];
    const g = geometry(problem.fps[ci], pl.rot, pl.span);
    if (pl.x < 0 || pl.y < 0 || pl.x + g.w > W || pl.y + g.h > H) {
      violations.push({
        type: 'bounds',
        message: `${problem.netlist.components[ci].ref} is off the board`,
        holes: [{ x: pl.x, y: pl.y }],
      });
    }
    const nets = problem.pinNets[ci];
    for (let pi = 0; pi < g.pins.length; pi++) {
      const x = g.pins[pi].x + pl.x;
      const y = g.pins[pi].y + pl.y;
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      const h = y * W + x;
      flags[h] |= F_PIN;
      pinCount[h]++;
      // If two pins land in one hole keep the first; overlap is reported below.
      if (pinNet[h] === EMPTY) pinNet[h] = nets[pi];
    }
    for (const b of g.body) {
      const x = b.x + pl.x;
      const y = b.y + pl.y;
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      const h = y * W + x;
      flags[h] |= F_BODY;
      bodyCount[h]++;
    }
  }
  for (let h = 0; h < N; h++) {
    const p = pinCount[h];
    const b = bodyCount[h];
    if (p > 1 || b > 1 || (p >= 1 && b >= 1)) {
      violations.push({
        type: 'overlap',
        message: `parts overlap at ${holeName(h % W, (h / W) | 0)}`,
        holes: [{ x: h % W, y: (h / W) | 0 }],
      });
    }
  }
  return { flags, pinNet, violations };
}

/**
 * Route a placement on the board type in `opts` (stripboard by default). On perfboard the
 * weights steer the choice between traces and jumpers.
 */
export function route(problem: Problem, layout: Layout, opts: RouteOptions, weights: CostWeights = DEFAULT_WEIGHTS): RouteResult {
  if (opts.board === 'perfboard') return routePerfboard(problem, layout, opts.perf ?? DEFAULT_PERF, weights);
  return routeStripboard(problem, layout, opts);
}

/**
 * Derive track cuts and wire links for a placement.
 *
 * 1. Lay all pins and bodies on an occupancy grid; flag overlaps and out-of-board parts.
 * 2. On each strip, group consecutive pins of the same net into runs. Every change of net
 *    between neighbouring runs needs one cut in the gap between them.
 * 3. For each net with several runs, join the runs with vertical wire links (Kruskal over
 *    run pairs, shortest links first). A link's ends must be free holes in each run's
 *    copper, its path must not cross pins, bodies or other links, and each gap must keep a
 *    cuttable hole between the two sides.
 * 4. Runs still apart (no straight link fits, or both are on one strip) are joined through
 *    a bus: a free stretch of another strip, reached by one straight link from each run and
 *    cut off from whatever else is on that strip. Buses are tried only after every net's
 *    straight links, so they use what space is left.
 * 5. Place one cut in each gap.
 */
export function routeStripboard(problem: Problem, layout: Layout, opts: RouteOptions): RouteResult {
  const { holes: W, strips: H } = problem.board;
  // --- 1. occupancy -------------------------------------------------------
  const { flags, pinNet, violations } = occupancy(problem, layout);

  // --- 2. runs and gaps -----------------------------------------------------
  const runs: Run[] = [];
  const gaps: Gap[] = [];
  /** Run indices on each strip, left to right. */
  const stripRuns: number[][] = [];
  for (let y = 0; y < H; y++) {
    stripRuns.push([]);
    let cur: Run | null = null;
    const row = y * W;
    for (let x = 0; x < W; x++) {
      const net = pinNet[row + x];
      if (net === EMPTY || net === NC) continue;
      if (cur && cur.net === net) {
        cur.pinMax = cur.claimHi = x;
        continue;
      }
      const run: Run = { net, y, pinMin: x, pinMax: x, claimLo: x, claimHi: x, rangeLo: 0, rangeHi: W - 1, gapL: -1, gapR: -1 };
      if (cur) {
        const gi = gaps.length;
        gaps.push({ y, left: runs.length - 1, right: runs.length, leftMax: cur.pinMax, rightMin: x, shorted: false });
        cur.gapR = gi;
        run.gapL = gi;
        cur.rangeHi = x - 1;
        run.rangeLo = cur.pinMax + 1;
      }
      stripRuns[y].push(runs.length);
      runs.push(run);
      cur = run;
    }
  }

  const cuttable = (g: Gap, leftMax: number, rightMin: number): boolean => {
    if (rightMin <= leftMax) return false;
    if (opts.cutMode === 'between') return true;
    const row = g.y * W;
    for (let x = leftMax + 1; x < rightMin; x++) {
      if (!(flags[row + x] & (F_PIN | F_LINK_END))) return true;
    }
    return false;
  };

  for (const g of gaps) {
    if (!cuttable(g, g.leftMax, g.rightMin)) {
      g.shorted = true;
      const a = problem.nets[runs[g.left].net];
      const b = problem.nets[runs[g.right].net];
      violations.push({
        type: 'short',
        message: `no room to cut between ${a} and ${b} on strip ${stripName(g.y)}`,
        holes: [
          { x: g.leftMax, y: g.y },
          { x: g.rightMin, y: g.y },
        ],
      });
    }
  }

  /** Can run r take a link endpoint at column x (ignoring path checks)? */
  const endpointOk = (r: Run, x: number): boolean => {
    if (x < r.rangeLo || x > r.rangeHi) return false;
    if (flags[r.y * W + x] & (F_PIN | F_BODY | F_LINK)) return false;
    if (x > r.pinMax && r.gapR >= 0) {
      const g = gaps[r.gapR];
      if (!g.shorted && !cuttable(g, Math.max(g.leftMax, x), g.rightMin)) return false;
    } else if (x < r.pinMin && r.gapL >= 0) {
      const g = gaps[r.gapL];
      if (!g.shorted && !cuttable(g, g.leftMax, Math.min(g.rightMin, x))) return false;
    }
    return true;
  };

  const claimEndpoint = (r: Run, x: number) => {
    flags[r.y * W + x] |= F_LINK_END;
    r.claimLo = Math.min(r.claimLo, x);
    r.claimHi = Math.max(r.claimHi, x);
    if (x > r.pinMax && r.gapR >= 0) gaps[r.gapR].leftMax = Math.max(gaps[r.gapR].leftMax, x);
    else if (x < r.pinMin && r.gapL >= 0) gaps[r.gapL].rightMin = Math.min(gaps[r.gapL].rightMin, x);
  };

  const pathClear = (x: number, ya: number, yb: number): boolean => {
    for (let y = ya + 1; y < yb; y++) {
      if (flags[y * W + x] & (F_PIN | F_BODY | F_LINK)) return false;
    }
    return true;
  };

  // --- 3. straight links ----------------------------------------------------
  const runsByNet: number[][] = problem.nets.map(() => []);
  runs.forEach((r, i) => runsByNet[r.net].push(i));
  const netOrder = runsByNet
    .map((rs, net) => ({ net, n: rs.length }))
    .filter((e) => e.n > 1)
    .sort((a, b) => b.n - a.n || a.net - b.net);

  const links: Link[] = [];
  const unrouted: Unrouted[] = [];
  const outside = (r: Run, x: number) => (x < r.pinMin ? r.pinMin - x : x > r.pinMax ? x - r.pinMax : 0);
  /** Area in use so far: every pin and body, then each link as it is added. */
  const box = { x0: W, y0: H, x1: -1, y1: -1 };
  for (let h = 0; h < W * H; h++) {
    if (!(flags[h] & (F_PIN | F_BODY))) continue;
    const x = h % W;
    const y = (h / W) | 0;
    box.x0 = Math.min(box.x0, x);
    box.x1 = Math.max(box.x1, x);
    box.y0 = Math.min(box.y0, y);
    box.y1 = Math.max(box.y1, y);
  }
  const addLink = (net: number, x: number, ya: number, yb: number) => {
    const y1 = Math.min(ya, yb);
    const y2 = Math.max(ya, yb);
    box.x0 = Math.min(box.x0, x);
    box.x1 = Math.max(box.x1, x);
    box.y0 = Math.min(box.y0, y1);
    box.y1 = Math.max(box.y1, y2);
    for (let y = y1; y <= y2; y++) flags[y * W + x] |= F_LINK;
    links.push({ net: problem.nets[net], x, y1, y2 });
  };

  interface NetState {
    net: number;
    /** The net's runs (indices into `runs`). */
    rs: number[];
    uf: UnionFind;
    /** Run pairs (indices into `rs`), nearest first. */
    pairs: { i: number; j: number }[];
    joined: number;
  }
  const states: NetState[] = [];

  for (const { net } of netOrder) {
    const rs = runsByNet[net];
    const k = rs.length;
    const uf = new UnionFind(k);
    const pairs: { i: number; j: number; d: number }[] = [];
    for (let i = 0; i < k; i++) {
      for (let j = i + 1; j < k; j++) {
        const a = runs[rs[i]];
        const b = runs[rs[j]];
        const gapX = Math.max(0, Math.max(a.pinMin, b.pinMin) - Math.min(a.pinMax, b.pinMax));
        pairs.push({ i, j, d: Math.abs(a.y - b.y) * 4 + gapX });
      }
    }
    pairs.sort((p, q) => p.d - q.d || p.i - q.i || p.j - q.j);
    const st: NetState = { net, rs, uf, pairs, joined: 1 };
    states.push(st);

    for (const { i, j } of pairs) {
      if (st.joined === k) break;
      if (uf.find(i) === uf.find(j)) continue;
      let a = runs[rs[i]];
      let b = runs[rs[j]];
      if (a.y === b.y) continue; // only a bus can join these
      if (a.y > b.y) [a, b] = [b, a];
      const lo = Math.max(a.rangeLo, b.rangeLo);
      const hi = Math.min(a.rangeHi, b.rangeHi);
      if (lo > hi) continue;
      // Prefer columns inside both runs' pin spans (no pressure on cuts), then nearest to them.
      let bestX = -1;
      let bestScore = Infinity;
      for (let x = lo; x <= hi; x++) {
        const score = outside(a, x) + outside(b, x);
        if (score >= bestScore) continue;
        if (!endpointOk(a, x) || !endpointOk(b, x) || !pathClear(x, a.y, b.y)) continue;
        bestScore = score;
        bestX = x;
        if (score === 0) break;
      }
      if (bestX < 0) continue;
      claimEndpoint(a, bestX);
      claimEndpoint(b, bestX);
      addLink(net, bestX, a.y, b.y);
      uf.union(i, j);
      st.joined++;
    }
  }

  // --- 4. bus relays ----------------------------------------------------------
  /** Holes kept free between a bus and its neighbours on the strip, so each gap can be cut. */
  const margin = opts.cutMode === 'between' ? 1 : 2;

  /**
   * For each strip, the columns (in order) at which a straight link from run r can end there,
   * or undefined. Also notes whether any strip is reachable at all.
   */
  const reach = (r: Run): { any: boolean; xs: (number[] | undefined)[] } => {
    const xs: (number[] | undefined)[] = new Array(H);
    let any = false;
    for (let x = r.rangeLo; x <= r.rangeHi; x++) {
      if (!endpointOk(r, x)) continue;
      for (let dir = -1; dir <= 1; dir += 2) {
        for (let y = r.y + dir; y >= 0 && y < H; y += dir) {
          // A pin, body or link blocks both an endpoint here and the path beyond.
          if (flags[y * W + x] & (F_PIN | F_BODY | F_LINK)) break;
          (xs[y] ??= []).push(x);
          any = true;
        }
      }
    }
    return { any, xs };
  };

  interface Stretch {
    lo: number;
    hi: number;
    /** Position in `stripRuns[y]` where a bus here would go. */
    k: number;
  }

  /**
   * Stretches of strip y where a bus fits: between two neighbouring runs (k-1 and k in
   * `stripRuns[y]`) with room left for a cut on each side, or open towards a strip end.
   */
  const stretches = (y: number): Stretch[] => {
    const rs = stripRuns[y];
    const out: Stretch[] = [];
    for (let k = 0; k <= rs.length; k++) {
      const L = k > 0 ? runs[rs[k - 1]] : null;
      const R = k < rs.length ? runs[rs[k]] : null;
      if (L && R && gaps[L.gapR].shorted) continue;
      const lo = L ? L.claimHi + margin : 0;
      const hi = R ? R.claimLo - margin : W - 1;
      if (hi > lo) out.push({ lo, hi, k });
    }
    return out;
  };

  /** Insert a bus run [l, r] on strip y at position k of `stripRuns[y]`, splitting the gap there. */
  const addBus = (net: number, y: number, l: number, r: number, k: number) => {
    const rs = stripRuns[y];
    const L = k > 0 ? rs[k - 1] : -1;
    const R = k < rs.length ? rs[k] : -1;
    const bi = runs.length;
    const bus: Run = {
      net,
      y,
      pinMin: l,
      pinMax: r,
      claimLo: l,
      claimHi: r,
      rangeLo: L >= 0 ? runs[L].pinMax + 1 : 0,
      rangeHi: R >= 0 ? runs[R].pinMin - 1 : W - 1,
      gapL: -1,
      gapR: -1,
      bus: true,
    };
    runs.push(bus);
    if (L >= 0) {
      let gi = runs[L].gapR;
      if (gi >= 0) {
        // The gap that separated L and R now separates L and the bus.
        gaps[gi].right = bi;
        gaps[gi].rightMin = l;
      } else {
        gi = gaps.length;
        gaps.push({ y, left: L, right: bi, leftMax: runs[L].claimHi, rightMin: l, shorted: false });
        runs[L].gapR = gi;
      }
      bus.gapL = gi;
      runs[L].rangeHi = l - 1;
    }
    if (R >= 0) {
      const gi = gaps.length;
      gaps.push({ y, left: bi, right: R, leftMax: r, rightMin: runs[R].claimLo, shorted: false });
      runs[R].gapL = gi;
      runs[R].rangeLo = r + 1;
      bus.gapR = gi;
    }
    rs.splice(k, 0, bi);
    flags[y * W + l] |= F_LINK_END;
    flags[y * W + r] |= F_LINK_END;
  };

  // Reach per run and stretches per strip, valid until the next bus changes the board.
  const reachCache = new Map<Run, ReturnType<typeof reach>>();
  const reachOf = (r: Run) => {
    let m = reachCache.get(r);
    if (!m) reachCache.set(r, (m = reach(r)));
    return m;
  };
  const stretchCache: (Stretch[] | undefined)[] = new Array(H);
  const stretchesOf = (y: number) => (stretchCache[y] ??= stretches(y));

  /** First index in sorted xs with xs[i] >= v. */
  const lowerBound = (xs: number[], v: number) => {
    let lo = 0;
    let hi = xs.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (xs[mid] < v) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const area = (bx0: number, by0: number, bx1: number, by1: number) => (bx1 - bx0 + 1) * (by1 - by0 + 1);

  /**
   * Join runs a and b through a bus, if one fits. Options are priced like the layout's cost:
   * the area they add to the used box plus their total link length; a shorter bus (closer to
   * the runs' pins) breaks ties.
   */
  const relay = (net: number, a: Run, b: Run): boolean => {
    const ra = reachOf(a);
    if (!ra.any) return false;
    const rb = reachOf(b);
    if (!rb.any) return false;
    const used = area(box.x0, box.y0, box.x1, box.y1);
    const top = Math.min(a.y, b.y);
    const bottom = Math.max(a.y, b.y);
    // (Typed through `as`: TypeScript doesn't see tryStrip assign it.)
    let best = null as { y: number; x1: number; x2: number; k: number; cost: number; tie: number } | null;

    const tryStrip = (y: number, len: number) => {
      const xsA = ra.xs[y];
      const xsB = rb.xs[y];
      if (!xsA || !xsB || y === a.y || y === b.y) return;
      const by0 = Math.min(box.y0, y, top);
      const by1 = Math.max(box.y1, y, bottom);
      for (const s of stretchesOf(y)) {
        // Both lists are in column order. For a given x1 the score |x1 - x2| + outside(b, x2)
        // is smallest at the nearest x2 on either side (x2 = x1 is excluded: two link ends
        // can't share a hole), so only those two need checking.
        let p = lowerBound(xsB, s.lo);
        for (let i = lowerBound(xsA, s.lo); i < xsA.length && xsA[i] <= s.hi; i++) {
          const x1 = xsA[i];
          while (p < xsB.length && xsB[p] < x1) p++;
          const upper = p < xsB.length && xsB[p] === x1 ? p + 1 : p;
          for (const q of [p - 1, upper]) {
            if (q < 0 || q >= xsB.length) continue;
            const x2 = xsB[q];
            if (x2 < s.lo || x2 > s.hi) continue;
            const grow = area(Math.min(box.x0, x1, x2), by0, Math.max(box.x1, x1, x2), by1) - used;
            const cost = grow + len;
            const tie = Math.abs(x1 - x2) + outside(a, x1) + outside(b, x2);
            if (!best || cost < best.cost || (cost === best.cost && tie < best.tie)) best = { y, x1, x2, k: s.k, cost, tie };
          }
        }
      }
    };

    // Strips in order of total link length (then from the top): first those between the two
    // runs, then further out one strip at a time. Added area is never negative, so once the
    // links alone cost more than the best option no further strip can beat it.
    const span = bottom - top;
    for (let y = top; y <= bottom; y++) tryStrip(y, span);
    for (let d = 1; top - d >= 0 || bottom + d < H; d++) {
      const len = span + 2 * d;
      if (best && len > best.cost) break;
      if (top - d >= 0) tryStrip(top - d, len);
      if (bottom + d < H) tryStrip(bottom + d, len);
    }

    if (!best) return false;
    const { x1, x2, y, k } = best;
    claimEndpoint(a, x1);
    claimEndpoint(b, x2);
    addBus(net, y, Math.min(x1, x2), Math.max(x1, x2), k);
    addLink(net, x1, a.y, y);
    addLink(net, x2, b.y, y);
    reachCache.clear();
    stretchCache.fill(undefined);
    return true;
  };

  for (const st of states) {
    const { net, rs, uf, pairs } = st;
    for (const { i, j } of pairs) {
      if (st.joined === rs.length) break;
      if (uf.find(i) === uf.find(j)) continue;
      if (!relay(net, runs[rs[i]], runs[rs[j]])) continue;
      uf.union(i, j);
      st.joined++;
    }
  }

  // Ratsnest: chain any groups still apart with nearest-pin lines.
  for (const { net, rs, uf, joined } of states) {
    const k = rs.length;
    if (joined === k) continue;
    const groups = new Map<number, number[]>();
    for (let i = 0; i < k; i++) {
      const root = uf.find(i);
      if (!groups.has(root)) groups.set(root, []);
      groups.get(root)!.push(rs[i]);
    }
    const gl = [...groups.values()];
    const holesOf = (g: number[]): Hole[] =>
      g.flatMap((ri) => [
        { x: runs[ri].pinMin, y: runs[ri].y },
        { x: runs[ri].pinMax, y: runs[ri].y },
      ]);
    for (let gi = 1; gi < gl.length; gi++) {
      const prev = gl.slice(0, gi).flatMap(holesOf);
      const cur = holesOf(gl[gi]);
      let best: [Hole, Hole] = [prev[0], cur[0]];
      let bd = Infinity;
      for (const p of prev)
        for (const c of cur) {
          const d = Math.abs(p.x - c.x) + Math.abs(p.y - c.y);
          if (d < bd) {
            bd = d;
            best = [p, c];
          }
        }
      unrouted.push({ net: problem.nets[net], from: best[0], to: best[1] });
    }
  }

  // --- 5. cuts ----------------------------------------------------------------
  const cuts: Cut[] = [];
  const cutAt = new Map<number, Cut>(); // gap index -> cut
  gaps.forEach((g, gi) => {
    if (g.shorted) return;
    if (opts.cutMode === 'between') {
      const x = (g.leftMax + g.rightMin - 1) >> 1;
      const c: Cut = { x, y: g.y, kind: 'between' };
      cuts.push(c);
      cutAt.set(gi, c);
      return;
    }
    const row = g.y * W;
    const mid = (g.leftMax + g.rightMin) / 2;
    let best = -1;
    let bd = Infinity;
    for (let x = g.leftMax + 1; x < g.rightMin; x++) {
      if (flags[row + x] & (F_PIN | F_LINK_END)) continue;
      const d = Math.abs(x - mid);
      if (d < bd) {
        bd = d;
        best = x;
      }
    }
    if (best < 0) {
      // Links reserved holes so this cannot happen; treat defensively as a short.
      g.shorted = true;
      violations.push({ type: 'short', message: `no room to cut on strip ${stripName(g.y)}`, holes: [{ x: g.leftMax, y: g.y }] });
      return;
    }
    const c: Cut = { x: best, y: g.y, kind: 'hole' };
    cuts.push(c);
    cutAt.set(gi, c);
  });

  const segments: Segment[] = runs.map((r) => {
    let lo = 0;
    let hi = W - 1;
    if (r.gapL >= 0) {
      const c = cutAt.get(r.gapL);
      lo = c ? (c.kind === 'hole' ? c.x + 1 : c.x + 1) : r.rangeLo;
    }
    if (r.gapR >= 0) {
      const c = cutAt.get(r.gapR);
      hi = c ? (c.kind === 'hole' ? c.x - 1 : c.x) : r.rangeHi;
    }
    const seg: Segment = { net: problem.nets[r.net], y: r.y, pinMin: r.pinMin, pinMax: r.pinMax, lo, hi };
    if (r.bus) seg.bus = true;
    return seg;
  });

  return { cuts, links, segments, unrouted, violations };
}

/** Strip letters: A..Z, then AA, AB, ... */
export function stripName(y: number): string {
  let s = '';
  let n = y;
  do {
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return s;
}

/** Hole name as used on the build sheet, e.g. "C12" (strip C, hole 12; holes are 1-based). */
export function holeName(x: number, y: number): string {
  return `${stripName(y)}${x + 1}`;
}
