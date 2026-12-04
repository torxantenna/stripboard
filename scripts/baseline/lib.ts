/**
 * Layout-quality baseline: run the annealer on every example with fixed seeds, record what it
 * produces, and compare a later run against the recorded one.
 *
 * This module is pure engine code (no Node APIs) so the CLI, its workers and the unit tests can
 * all share it.
 */
import { Annealer } from '../../src/core/anneal';
import { costOf, isClean } from '../../src/core/cost';
import { parseNetlist } from '../../src/core/netlist/parse';
import { makeProblem } from '../../src/core/problem';
import { DEFAULT_PERF, DEFAULT_WEIGHTS, type CostWeights, type RouteOptions } from '../../src/core/types';
import { verifyRoute } from '../../src/core/verify';
import { EXAMPLES, type Example } from '../../src/examples';

export interface SuiteConfig {
  iterations: number;
  restarts: number;
  seeds: number[];
  route: RouteOptions;
}

/**
 * What each suite runs. Changing a suite makes its recorded entries stale (they are reported,
 * not compared) until the baseline is updated.
 */
export const SUITES: Record<string, SuiteConfig> = {
  // The app's stripboard defaults.
  stripboard: { iterations: 60000, restarts: 3, seeds: [1, 2, 3, 4, 5], route: { cutMode: 'hole' } },
  // Stripboard with links that may cross parts and other links (straight, then any angle);
  // fewer seeds than the default.
  'stripboard-crossing': { iterations: 60000, restarts: 3, seeds: [1, 2, 3], route: { cutMode: 'hole', links: 'crossing' } },
  'stripboard-angled': { iterations: 60000, restarts: 3, seeds: [1, 2, 3], route: { cutMode: 'hole', links: 'angled' } },
  // The app's perfboard defaults (traces + straight jumpers); routing is slower, so fewer seeds.
  perfboard: {
    iterations: 20000,
    restarts: 3,
    seeds: [1, 2, 3],
    route: { cutMode: 'hole', board: 'perfboard', perf: DEFAULT_PERF },
  },
};

/**
 * Weights used to score results. They are a fixed copy of the defaults at the time the baseline
 * was introduced, so the yardstick doesn't move if the annealer's own weights are retuned (the
 * annealer always optimises with the app's current DEFAULT_WEIGHTS).
 */
export const SCORE_WEIGHTS: CostWeights = {
  unrouted: 1000,
  short: 1000,
  overlap: 500,
  bounds: 1000,
  area: 1,
  cut: 2,
  link: 5,
  linkLength: 1,
  trace: 0.5,
  paperTD: 0,
};

export interface Job {
  suite: string;
  example: string;
  seed: number;
}

export interface RunResult {
  seed: number;
  /** Cost under SCORE_WEIGHTS. */
  cost: number;
  area: number;
  width: number;
  height: number;
  cuts: number;
  links: number;
  linkLength: number;
  traceLength: number;
  unrouted: number;
  shorts: number;
  overlaps: number;
  outOfBounds: number;
  /** Router reports no problems and the independent verifier agrees. */
  clean: boolean;
  ms: number;
  usPerIter: number;
}

export interface Summary {
  n: number;
  clean: number;
  meanCost: number;
  sdCost: number;
  bestCost: number;
  worstCost: number;
  meanArea: number;
  meanCuts: number;
  meanLinks: number;
  meanLinkLength: number;
  meanTraceLength: number;
  usPerIter: number;
}

export interface Entry {
  suite: string;
  example: string;
  name: string;
  /** Hash of the example's netlist source; a changed circuit is not comparable. */
  sourceHash: string;
  parts: number;
  nets: number;
  config: SuiteConfig;
  scoreWeights: CostWeights;
  recorded: { commit: string; date: string; cpu: string; node: string };
  summary: Summary;
  runs: RunResult[];
}

export interface BaselineFile {
  version: 1;
  /** Keyed `suite/example`. */
  entries: Record<string, Entry>;
}

/**
 * JSON with flat objects (a run, a summary) and short values on one line each, so a diff of the
 * baseline file shows which results changed.
 */
export function stringifyBaseline(file: BaselineFile): string {
  const fmt = (v: unknown, indent: string): string => {
    const flat = JSON.stringify(v);
    if (v === null || typeof v !== 'object') return flat;
    const nested = Object.values(v).some((x) => x !== null && typeof x === 'object');
    if (!nested || flat.length <= 100) return flat;
    const inner = indent + ' ';
    if (Array.isArray(v)) return `[\n${v.map((x) => inner + fmt(x, inner)).join(',\n')}\n${indent}]`;
    const body = Object.entries(v).map(([k, x]) => `${inner}${JSON.stringify(k)}: ${fmt(x, inner)}`);
    return `{\n${body.join(',\n')}\n${indent}}`;
  };
  return fmt(file, '') + '\n';
}

export const entryKey = (suite: string, example: string) => `${suite}/${example}`;

/** FNV-1a, hex. Enough to notice that an example's netlist changed. */
export function hash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

const round = (x: number, d = 3) => Math.round(x * 10 ** d) / 10 ** d;

export function findExample(id: string): Example {
  const ex = EXAMPLES.find((e) => e.id === id);
  if (!ex) throw new Error(`unknown example "${id}" (known: ${EXAMPLES.map((e) => e.id).join(', ')})`);
  return ex;
}

export function problemFor(ex: Example) {
  const parsed = parseNetlist(ex.source);
  if (!parsed.netlist) throw new Error(`example "${ex.id}" does not parse: ${parsed.errors.map((e) => e.message).join('; ')}`);
  return makeProblem(parsed.netlist);
}

/** Anneal one example with one seed and measure the result. */
export function runJob(job: Job, config: SuiteConfig = SUITES[job.suite]): RunResult {
  const problem = problemFor(findExample(job.example));
  const t = performance.now();
  const best = new Annealer(problem, {
    iterations: config.iterations,
    restarts: config.restarts,
    seed: job.seed,
    weights: DEFAULT_WEIGHTS,
    route: config.route,
  }).run();
  const ms = performance.now() - t;
  const m = best.metrics;
  const verified = verifyRoute(problem, best.layout, best.route, config.route).ok;
  return {
    seed: job.seed,
    cost: round(costOf(m, SCORE_WEIGHTS)),
    area: m.area,
    width: m.width,
    height: m.height,
    cuts: m.cuts,
    links: m.links,
    linkLength: round(m.linkLength),
    traceLength: m.traceLength,
    unrouted: m.unrouted,
    shorts: m.shorts,
    overlaps: m.overlaps,
    outOfBounds: m.outOfBounds,
    clean: isClean(m) && verified,
    ms: Math.round(ms),
    usPerIter: round((ms * 1000) / (config.iterations * config.restarts), 1),
  };
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const sd = (xs: number[]) => {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1));
};

export function summarise(runs: RunResult[]): Summary {
  const costs = runs.map((r) => r.cost);
  return {
    n: runs.length,
    clean: runs.filter((r) => r.clean).length,
    meanCost: round(mean(costs), 2),
    sdCost: round(sd(costs), 2),
    bestCost: Math.min(...costs),
    worstCost: Math.max(...costs),
    meanArea: round(mean(runs.map((r) => r.area)), 1),
    meanCuts: round(mean(runs.map((r) => r.cuts)), 1),
    meanLinks: round(mean(runs.map((r) => r.links)), 1),
    meanLinkLength: round(mean(runs.map((r) => r.linkLength)), 1),
    meanTraceLength: round(mean(runs.map((r) => r.traceLength)), 1),
    usPerIter: round(mean(runs.map((r) => r.usPerIter)), 1),
  };
}

export function makeEntry(suite: string, exampleId: string, runs: RunResult[], recorded: Entry['recorded']): Entry {
  const ex = findExample(exampleId);
  const p = problemFor(ex);
  return {
    suite,
    example: ex.id,
    name: ex.name,
    sourceHash: hash(ex.source),
    parts: p.netlist.components.length,
    nets: p.nets.length,
    config: SUITES[suite],
    scoreWeights: SCORE_WEIGHTS,
    recorded,
    summary: summarise([...runs].sort((a, b) => a.seed - b.seed)),
    runs: [...runs].sort((a, b) => a.seed - b.seed),
  };
}

export type Status =
  /** Every seed produced exactly the same result: the change didn't alter the search. */
  | 'identical'
  | 'better'
  /** Different results, but the mean cost moved less than the noise threshold. */
  | 'same'
  | 'worse'
  /** Fewer seeds than before produced a buildable, verified layout. */
  | 'unclean'
  /** Not comparable: the circuit, the suite settings or the scoring changed. */
  | 'stale'
  | 'new';

export interface Comparison {
  key: string;
  status: Status;
  base?: Entry;
  cur: Entry;
  /** Relative change in mean cost (negative is better). */
  dCost?: number;
  /** Change in mean cost that counts as a real move rather than seed noise. */
  threshold?: number;
  /** Standard error of dCost (from the spread over seeds). */
  se?: number;
  /** Ratio of time per iteration (current / baseline). */
  speed?: number;
  reason?: string;
}

export const REGRESSIONS: Status[] = ['worse', 'unclean'];

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Compare one entry with its baseline. A difference in mean cost counts when it exceeds both
 * `tol` (relative) and twice the standard error of the difference between the two means, so a
 * change that merely reshuffles the random search isn't reported as a regression.
 */
export function compareEntry(base: Entry | undefined, cur: Entry, tol: number): Comparison {
  const key = entryKey(cur.suite, cur.example);
  if (!base) return { key, status: 'new', cur };
  const speed = base.summary.usPerIter > 0 ? cur.summary.usPerIter / base.summary.usPerIter : undefined;
  if (base.sourceHash !== cur.sourceHash) return { key, status: 'stale', base, cur, speed, reason: 'circuit changed' };
  if (!sameJson(base.config, cur.config)) return { key, status: 'stale', base, cur, speed, reason: 'suite settings changed' };
  if (!sameJson(base.scoreWeights, cur.scoreWeights)) return { key, status: 'stale', base, cur, speed, reason: 'score weights changed' };

  const b = base.summary;
  const c = cur.summary;
  const dCost = b.meanCost !== 0 ? (c.meanCost - b.meanCost) / Math.abs(b.meanCost) : c.meanCost - b.meanCost;
  const se = Math.sqrt((b.sdCost ** 2) / Math.max(1, b.n) + (c.sdCost ** 2) / Math.max(1, c.n));
  const relSe = b.meanCost !== 0 ? se / Math.abs(b.meanCost) : 0;
  const threshold = Math.max(tol, 2 * relSe);
  const out = { key, base, cur, dCost, threshold, se: relSe, speed };

  const quality = (r: RunResult) => {
    const { ms: _ms, usPerIter: _us, ...rest } = r;
    return rest;
  };
  if (base.runs.length === cur.runs.length && base.runs.every((r, i) => sameJson(quality(r), quality(cur.runs[i])))) {
    return { ...out, status: 'identical' };
  }
  if (c.clean < b.clean) return { ...out, status: 'unclean', reason: `${c.clean}/${c.n} clean, was ${b.clean}/${b.n}` };
  if (dCost > threshold) return { ...out, status: 'worse' };
  if (dCost < -threshold) return { ...out, status: 'better' };
  return { ...out, status: 'same' };
}

export interface SuiteComparison {
  suite: string;
  /** Entries compared (not new or stale). */
  n: number;
  /** Mean relative change in mean cost over those entries. */
  dCost: number;
  threshold: number;
  status: 'identical' | 'better' | 'same' | 'worse';
}

/**
 * Pool a suite's comparable entries: the average relative change in cost. Small changes that
 * stay inside each circuit's own noise can still add up to a real move across the suite.
 */
export function compareSuites(cs: Comparison[], tol: number): SuiteComparison[] {
  const out: SuiteComparison[] = [];
  for (const suite of [...new Set(cs.map((c) => c.cur.suite))]) {
    const xs = cs.filter((c) => c.cur.suite === suite && c.dCost !== undefined);
    if (!xs.length) continue;
    const dCost = xs.reduce((a, c) => a + c.dCost!, 0) / xs.length;
    const se = Math.sqrt(xs.reduce((a, c) => a + (c.se ?? 0) ** 2, 0)) / xs.length;
    const threshold = Math.max(tol / 2, 2 * se);
    const status = xs.every((c) => c.status === 'identical') ? 'identical' : dCost > threshold ? 'worse' : dCost < -threshold ? 'better' : 'same';
    out.push({ suite, n: xs.length, dCost, threshold, status });
  }
  return out;
}

export function formatSuites(ss: SuiteComparison[]): string {
  return ss
    .map((s) => `${s.suite.padEnd(12)} ${s.n} circuits, mean cost ${pct(s.dCost)} (noise ±${(s.threshold * 100).toFixed(1)}%): ${s.status}`)
    .join('\n');
}

const pct = (x: number | undefined) => (x === undefined ? '' : `${x > 0 ? '+' : ''}${(x * 100).toFixed(1)}%`);
const pad = (s: string, n: number, right = false) => (right ? s.padStart(n) : s.padEnd(n));

/** Plain-text table of comparisons (or of fresh results, when nothing is recorded). */
export function formatComparisons(cs: Comparison[]): string {
  const head = ['case', 'parts', 'clean', 'mean cost', 'base', 'Δ', 'noise', 'best', 'area', 'cuts', 'links', 'µs/it', 'speed', 'status'];
  const rows = cs.map((c) => {
    const s = c.cur.summary;
    const b = c.base?.summary;
    const both = (now: number, was?: number) => (was === undefined || was === now ? `${now}` : `${now} (${was})`);
    return [
      c.key,
      `${c.cur.parts}`,
      `${s.clean}/${s.n}`,
      s.meanCost.toFixed(1),
      b ? b.meanCost.toFixed(1) : '',
      pct(c.dCost),
      c.threshold === undefined ? '' : `±${(c.threshold * 100).toFixed(1)}%`,
      both(s.bestCost, b?.bestCost),
      both(s.meanArea, b?.meanArea),
      both(s.meanCuts, b?.meanCuts),
      both(s.meanLinks, b?.meanLinks),
      `${s.usPerIter}`,
      c.speed === undefined ? '' : `${c.speed.toFixed(2)}×`,
      c.status + (c.reason ? ` (${c.reason})` : ''),
    ];
  });
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const numeric = new Set([1, 2, 3, 4, 5, 6, 11, 12]);
  const line = (r: string[]) => r.map((x, i) => pad(x, widths[i], numeric.has(i))).join('  ');
  return [line(head), line(widths.map((w) => '-'.repeat(w))), ...rows.map(line)].join('\n');
}
