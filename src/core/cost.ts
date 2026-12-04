import { geometry } from './footprints';
import type { Problem } from './problem';
import { route } from './route';
import { linkX2, type CostWeights, type Layout, type Metrics, type RouteOptions, type RouteResult } from './types';

export function computeMetrics(problem: Problem, layout: Layout, r: RouteResult): Metrics {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  let paperTD = 0;
  layout.forEach((pl, ci) => {
    const g = geometry(problem.fps[ci], pl.rot, pl.span);
    x0 = Math.min(x0, pl.x);
    y0 = Math.min(y0, pl.y);
    x1 = Math.max(x1, pl.x + g.w - 1);
    y1 = Math.max(y1, pl.y + g.h - 1);
    if (g.pins.length >= 2) paperTD += Math.abs(g.pins[0].y - g.pins[1].y);
  });
  let linkLength = 0;
  let insulated = 0;
  for (const l of r.links) {
    const lx2 = linkX2(l);
    linkLength += Math.hypot(lx2 - l.x, l.y2 - l.y1);
    if (l.insulated) insulated++;
    x0 = Math.min(x0, l.x, lx2);
    x1 = Math.max(x1, l.x, lx2);
    y0 = Math.min(y0, l.y1, l.y2);
    y1 = Math.max(y1, l.y1, l.y2);
  }
  const jumpers = r.jumpers ?? [];
  const traces = r.traces ?? [];
  let traceLength = 0;
  for (const w of jumpers) linkLength += Math.hypot(w.x2 - w.x1, w.y2 - w.y1);
  for (const w of traces) traceLength += Math.abs(w.x2 - w.x1) + Math.abs(w.y2 - w.y1);
  for (const w of [...jumpers, ...traces]) {
    x0 = Math.min(x0, w.x1, w.x2);
    x1 = Math.max(x1, w.x1, w.x2);
    y0 = Math.min(y0, w.y1, w.y2);
    y1 = Math.max(y1, w.y1, w.y2);
  }
  if (!Number.isFinite(x0)) x0 = y0 = x1 = y1 = 0;
  const width = x1 - x0 + 1;
  const height = y1 - y0 + 1;
  let shorts = 0;
  let overlaps = 0;
  let outOfBounds = 0;
  for (const v of r.violations) {
    if (v.type === 'short') shorts++;
    else if (v.type === 'overlap') overlaps++;
    else outOfBounds++;
  }
  return {
    cuts: r.cuts.length,
    links: r.links.length + jumpers.length,
    insulated,
    linkLength,
    traceLength,
    unrouted: r.unrouted.length,
    shorts,
    overlaps,
    outOfBounds,
    bbox: { x0, y0, x1, y1 },
    width,
    height,
    area: width * height,
    paperTD,
  };
}

export function costOf(m: Metrics, w: CostWeights): number {
  return (
    w.unrouted * m.unrouted +
    w.short * m.shorts +
    w.overlap * m.overlaps +
    w.bounds * m.outOfBounds +
    w.area * m.area +
    w.cut * m.cuts +
    w.link * m.links +
    w.linkLength * m.linkLength +
    (w.insulated ?? 0) * m.insulated +
    w.trace * m.traceLength +
    w.paperTD * m.paperTD
  );
}

export interface Evaluation {
  route: RouteResult;
  metrics: Metrics;
  cost: number;
}

export function evaluate(problem: Problem, layout: Layout, opts: RouteOptions, weights: CostWeights): Evaluation {
  const r = route(problem, layout, opts, weights);
  const metrics = computeMetrics(problem, layout, r);
  return { route: r, metrics, cost: costOf(metrics, weights) };
}

/** True when the layout is electrically complete and physically valid. */
export function isClean(m: Metrics): boolean {
  return m.unrouted === 0 && m.shorts === 0 && m.overlaps === 0 && m.outOfBounds === 0;
}
