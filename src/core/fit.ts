import { computeMetrics, costOf, evaluate, isClean } from './cost';
import { makeProblem } from './problem';
import { routeFromSolution } from './solution';
import { shiftLink, type BoardSize, type CostWeights, type Cut, type Layout, type Link, type Netlist, type RouteOptions } from './types';
import { verifyRoute } from './verify';

/** Cuts and links fixed by an exact solver, as opposed to ones the router derives. */
export interface FixedSolution {
  cuts: Cut[];
  links: Link[];
}

export interface FitResult {
  board: BoardSize;
  layout: Layout;
  solution?: FixedSolution;
}

function score(netlist: Netlist, board: BoardSize, layout: Layout, route: RouteOptions, weights: CostWeights, solution?: FixedSolution) {
  const problem = makeProblem(netlist, board);
  let ev;
  if (solution) {
    const r = routeFromSolution(problem, layout, solution.cuts, solution.links, route.links);
    const metrics = computeMetrics(problem, layout, r);
    ev = { route: r, metrics, cost: costOf(metrics, weights) };
  } else ev = evaluate(problem, layout, route, weights);
  const ok = isClean(ev.metrics) && verifyRoute(problem, layout, ev.route, solution ? { cutMode: route.cutMode, links: route.links } : route).ok;
  return { ...ev, ok };
}

/** Drop cuts that fall off a board of the given size (the board edge separates the copper anyway). */
const cutsOnBoard = (cuts: Cut[], b: BoardSize) =>
  cuts.filter((c) => c.x >= 0 && c.y >= 0 && c.y < b.strips && (c.kind === 'hole' ? c.x < b.holes : c.x < b.holes - 1));

/**
 * Move a finished layout to the board's top-left corner and shrink the board to the used
 * area, so the result shows no empty board around it. Margins of 0, 1 and 2 holes are tried
 * in turn; the first that still verifies and costs no more than the original wins.
 * Returns null when the layout is not buildable (keep the room to fix it) or nothing fits.
 */
export function fitToLayout(
  netlist: Netlist,
  board: BoardSize,
  layout: Layout,
  route: RouteOptions,
  weights: CostWeights,
  solution?: FixedSolution,
): FitResult | null {
  // Clingo's cuts and links are stripboard-only.
  if (route.board === 'perfboard') solution = undefined;
  const before = score(netlist, board, layout, route, weights, solution);
  if (!before.ok) return null;
  const { x0, y0, x1, y1 } = before.metrics.bbox;
  const shifted = layout.map((p) => ({ ...p, x: p.x - x0, y: p.y - y0 }));
  const moved = solution && {
    cuts: solution.cuts.map((c) => ({ ...c, x: c.x - x0, y: c.y - y0 })),
    links: solution.links.map((l) => shiftLink(l, -x0, -y0)),
  };
  for (const m of [0, 1, 2]) {
    const b = { holes: Math.min(board.holes, x1 - x0 + 1 + m), strips: Math.min(board.strips, y1 - y0 + 1 + m) };
    const sol = moved && { cuts: cutsOnBoard(moved.cuts, b), links: moved.links };
    const after = score(netlist, b, shifted, route, weights, sol);
    if (after.ok && after.cost <= before.cost + 1e-9) return { board: b, layout: shifted, solution: sol };
  }
  return null;
}
