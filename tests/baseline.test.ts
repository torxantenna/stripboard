import { describe, expect, it } from 'vitest';
import { compareEntry, compareSuites, makeEntry, runJob, type Entry, type RunResult } from '../scripts/baseline/lib';

const REC = { commit: 'test', date: '2026-01-01', cpu: 'test', node: 'test' };

const run = (seed: number, cost: number, clean = true): RunResult => ({
  seed,
  cost,
  area: cost,
  width: 1,
  height: 1,
  cuts: 0,
  links: 0,
  linkLength: 0,
  traceLength: 0,
  unrouted: 0,
  shorts: 0,
  overlaps: 0,
  outOfBounds: 0,
  clean,
  ms: 1,
  usPerIter: 1,
});

const entry = (costs: number[], opts: { clean?: boolean[]; example?: string } = {}): Entry =>
  makeEntry(
    'stripboard',
    opts.example ?? '555',
    costs.map((c, i) => run(i + 1, c, opts.clean?.[i] ?? true)),
    REC,
  );

describe('baseline comparison', () => {
  it('reports identical results as identical, even if timing differs', () => {
    const a = entry([100, 110, 120]);
    const b = entry([100, 110, 120]);
    b.runs = b.runs.map((r) => ({ ...r, ms: 999, usPerIter: 50 }));
    expect(compareEntry(a, b, 0.03).status).toBe('identical');
  });

  it('treats a change inside the seed noise as the same', () => {
    expect(compareEntry(entry([100, 120, 140]), entry([105, 125, 140]), 0.03).status).toBe('same');
  });

  it('flags a change beyond the noise as worse or better', () => {
    const base = entry([100, 101, 102]);
    expect(compareEntry(base, entry([120, 121, 122]), 0.03).status).toBe('worse');
    expect(compareEntry(base, entry([80, 81, 82]), 0.03).status).toBe('better');
  });

  it('never lets fewer clean layouts pass, even when the cost improves', () => {
    const c = compareEntry(entry([100, 100, 100]), entry([90, 90, 90], { clean: [true, false, true] }), 0.03);
    expect(c.status).toBe('unclean');
  });

  it('does not compare across a changed circuit, suite settings or scoring', () => {
    const base = entry([100]);
    expect(compareEntry(undefined, entry([100]), 0.03).status).toBe('new');
    expect(compareEntry({ ...base, sourceHash: 'x' }, entry([100]), 0.03).status).toBe('stale');
    expect(compareEntry({ ...base, config: { ...base.config, iterations: 1 } }, entry([100]), 0.03).status).toBe('stale');
    expect(compareEntry({ ...base, scoreWeights: { ...base.scoreWeights, area: 2 } }, entry([100]), 0.03).status).toBe('stale');
  });

  it('pools a suite, catching a small regression shared by every circuit', () => {
    // Each circuit moves +4%, inside its own noise; together they are clearly worse.
    const ids = ['led', '555', 'astable', 'sallen-key', 'lm386'];
    const cs = ids.map((example) =>
      compareEntry(entry([96, 100, 104], { example }), entry([99.84, 104, 108.16], { example }), 0.03),
    );
    expect(cs.every((c) => c.status === 'same')).toBe(true);
    const [suite] = compareSuites(cs, 0.03);
    expect(suite.n).toBe(5);
    expect(suite.dCost).toBeCloseTo(0.04);
    expect(suite.status).toBe('worse');
  });
});

describe('baseline runs', () => {
  it('runs a job reproducibly and verifies the layout', () => {
    const config = { iterations: 3000, restarts: 1, seeds: [1], route: { cutMode: 'hole' as const } };
    const a = runJob({ suite: 'stripboard', example: 'led', seed: 1 }, config);
    const b = runJob({ suite: 'stripboard', example: 'led', seed: 1 }, config);
    expect(a.clean).toBe(true);
    expect({ ...a, ms: 0, usPerIter: 0 }).toEqual({ ...b, ms: 0, usPerIter: 0 });
  });
});
