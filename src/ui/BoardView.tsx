import { useMemo, useRef, useState, type PointerEvent as RPointerEvent, type Ref } from 'react';
import { geometry, placedGeometry, radialRadius } from '../core/footprints';
import type { Problem } from '../core/problem';
import { stripName } from '../core/route';
import { linkX2, type BoardType, type Hole, type Layout, type Link, type Placement, type RouteResult, type Wire } from '../core/types';
import { netColorMap } from './netColors';
import { partArt } from './partArt';

export type Side = 'component' | 'copper';

/** Which parts of the drawing are shown. */
export interface Layers {
  components: boolean;
  labels: boolean;
  /** Stripboard wire links, perfboard jumper wires. */
  links: boolean;
  /** Stripboard track cuts. */
  cuts: boolean;
  /** Perfboard solder-side traces. */
  traces: boolean;
  /** Colour copper by net (off: plain copper). */
  nets: boolean;
}

export const ALL_LAYERS: Layers = { components: true, labels: true, links: true, cuts: true, traces: true, nets: true };

interface Props {
  problem: Problem;
  layout: Layout;
  route: RouteResult;
  /** Stripboard draws copper strips, cuts and links; perfboard draws pads, traces and jumpers. */
  board?: BoardType;
  side: Side;
  selected: number | null;
  hoverNet: string | null;
  editable: boolean;
  onSelect: (i: number | null) => void;
  onHoverNet: (net: string | null) => void;
  onMove: (i: number, p: Placement) => void;
  svgRef?: Ref<SVGSVGElement>;
  /** Used area (inclusive hole bounds), outlined as the size to cut the board to. */
  used?: { x0: number; y0: number; x1: number; y1: number };
  layers?: Layers;
}

const S = 22; // px per hole
const M = 28; // margin for axis labels

/** Natural size of the SVG drawing (before scaling to fit the screen). */
export const boardPixelSize = (b: { holes: number; strips: number }) => ({ w: b.holes * S + 2 * M, h: b.strips * S + 2 * M });

export function BoardView(props: Props) {
  const { problem, layout, route, side, selected, hoverNet, editable } = props;
  const { holes: W, strips: H } = problem.board;
  const layers = props.layers ?? ALL_LAYERS;
  const colors = useMemo(() => netColorMap(problem.nets), [problem.nets]);
  const localRef = useRef<SVGSVGElement | null>(null);
  const [drag, setDrag] = useState<{ i: number; dx: number; dy: number; moved: boolean } | null>(null);

  const copper = side === 'copper';
  const perf = props.board === 'perfboard';
  const cx = (x: number) => M + (copper ? W - 1 - x : x) * S + S / 2;
  const cy = (y: number) => M + y * S + S / 2;
  const width = W * S + 2 * M;
  const height = H * S + 2 * M;

  const toHole = (e: RPointerEvent): Hole | null => {
    const svg = localRef.current;
    const ctm = svg?.getScreenCTM();
    if (!svg || !ctm) return null;
    const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
    let x = Math.round((pt.x - M - S / 2) / S);
    if (copper) x = W - 1 - x;
    return { x, y: Math.round((pt.y - M - S / 2) / S) };
  };

  const onPointerDownPart = (e: RPointerEvent, i: number) => {
    e.stopPropagation();
    props.onSelect(i);
    if (!editable) return;
    const h = toHole(e);
    if (!h) return;
    (e.target as Element).setPointerCapture?.(e.pointerId);
    setDrag({ i, dx: h.x - layout[i].x, dy: h.y - layout[i].y, moved: false });
  };

  const onPointerMove = (e: RPointerEvent) => {
    if (!drag) return;
    const h = toHole(e);
    if (!h) return;
    const p = layout[drag.i];
    const g = geometry(problem.fps[drag.i], p.rot, p.span);
    const x = Math.max(0, Math.min(W - g.w, h.x - drag.dx));
    const y = Math.max(0, Math.min(H - g.h, h.y - drag.dy));
    if (x !== p.x || y !== p.y) {
      props.onMove(drag.i, { ...p, x, y });
      if (!drag.moved) setDrag({ ...drag, moved: true });
    }
  };

  const netOpacity = (net: string | null) => (hoverNet === null || net === hoverNet ? 1 : 0.45);
  /** While a net is highlighted every other net loses its colour, so the highlighted one stands out on both sides. */
  const lit = (net: string | null) => hoverNet === null || net === hoverNet;
  const netCol = (net: string | null, off = 'var(--muted)') => (net && layers.nets && lit(net) ? colors.get(net) : off);

  // Unused copper per strip = everything not covered by a segment.
  const segByStrip = useMemo(() => {
    const m = new Map<number, typeof route.segments>();
    for (const s of route.segments) {
      if (!m.has(s.y)) m.set(s.y, []);
      m.get(s.y)!.push(s);
    }
    return m;
  }, [route.segments]);

  const segX = (lo: number, hi: number) => {
    const a = cx(lo);
    const b = cx(hi);
    return { x: Math.min(a, b) - S / 2, w: Math.abs(b - a) + S };
  };

  const strips = [];
  for (let y = 0; y < H && !perf; y++) {
    const yy = cy(y) - S * 0.38;
    strips.push(
      <rect key={`s${y}`} className="copper" x={M} y={yy} width={W * S} height={S * 0.76} rx={2} opacity={copper ? 1 : 0.55} />,
    );
    for (const seg of layers.nets ? segByStrip.get(y) ?? [] : []) {
      const { x, w } = segX(seg.lo, seg.hi);
      strips.push(
        <rect
          key={`g${y}-${seg.lo}`}
          x={x}
          y={yy}
          width={w}
          height={S * 0.76}
          rx={2}
          className="net-seg"
          fill={netCol(seg.net, 'var(--copper)')}
          opacity={lit(seg.net) ? 0.9 : 1}
          onPointerEnter={() => props.onHoverNet(seg.net)}
          onPointerLeave={() => props.onHoverNet(null)}
        >
          <title>{`Net ${seg.net} — strip ${stripName(y)}`}</title>
        </rect>,
      );
    }
  }

  const holes = [];
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) holes.push(<circle key={`h${x},${y}`} className="hole" cx={cx(x)} cy={cy(y)} r={S * 0.13} />);

  // Perfboard: one copper pad per hole, solder-side traces, and jumper wires.
  const pads = [];
  if (perf)
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++)
        pads.push(<circle key={`p${x},${y}`} className="pad" cx={cx(x)} cy={cy(y)} r={S * 0.34} opacity={copper ? 1 : 0.55} />);

  const wireName = (w: Wire) => `${stripName(w.y1)}${w.x1 + 1}–${stripName(w.y2)}${w.x2 + 1}`;
  const traces = (route.traces ?? []).map((t, i) => (
    <line
      key={`t${i}`}
      className="trace"
      x1={cx(t.x1)}
      y1={cy(t.y1)}
      x2={cx(t.x2)}
      y2={cy(t.y2)}
      stroke={netCol(t.net, 'var(--copper-trace)')}
      opacity={0.95}
      onPointerEnter={() => props.onHoverNet(t.net)}
      onPointerLeave={() => props.onHoverNet(null)}
    >
      <title>{`Trace ${wireName(t)} (net ${t.net})`}</title>
    </line>
  ));

  /**
   * A wire on the component side. Bare wire is drawn as a plain line; insulated wire with a
   * sheath and a slight bow (more for angled wires), so crossings and overlaps read clearly.
   */
  const drawWire = (key: string, w: Wire, insulated: boolean, title: string) => {
    const x1 = cx(w.x1);
    const y1 = cy(w.y1);
    const x2 = cx(w.x2);
    const y2 = cy(w.y2);
    const straight = w.x1 === w.x2 || w.y1 === w.y2;
    const len = Math.hypot(x2 - x1, y2 - y1) || 1;
    const bow = !insulated ? 0 : straight ? Math.min(S * 0.35, len * 0.06) : Math.min(S * 0.8, len * 0.12);
    const qx = (x1 + x2) / 2 + ((y2 - y1) / len) * bow;
    const qy = (y1 + y2) / 2 - ((x2 - x1) / len) * bow;
    const d = `M${x1} ${y1}Q${qx} ${qy} ${x2} ${y2}`;
    return (
      <g
        key={key}
        className={`${insulated ? 'wire' : 'link'}${copper ? ' link-under' : ''}`}
        opacity={netOpacity(w.net)}
        onPointerEnter={() => props.onHoverNet(w.net)}
        onPointerLeave={() => props.onHoverNet(null)}
      >
        {insulated ? (
          <>
            <path className="insulation" d={d} />
            <path className="core" d={d} stroke={netCol(w.net)} />
          </>
        ) : (
          <>
            {!copper && <line className="halo" x1={x1} y1={y1} x2={x2} y2={y2} />}
            <line className="core" x1={x1} y1={y1} x2={x2} y2={y2} stroke={netCol(w.net)} />
          </>
        )}
        <circle cx={x1} cy={y1} r={S * 0.2} fill={insulated ? undefined : netCol(w.net)} />
        <circle cx={x2} cy={y2} r={S * 0.2} fill={insulated ? undefined : netCol(w.net)} />
        <title>{title}</title>
      </g>
    );
  };

  // Perfboard jumpers: straight ones are bare wire, angled ones insulated.
  const jumpers = (route.jumpers ?? []).map((j, i) => {
    const straight = j.x1 === j.x2 || j.y1 === j.y2;
    return drawWire(`j${i}`, j, !straight, `Jumper ${wireName(j)} (${straight ? 'straight' : 'insulated'}, net ${j.net})`);
  });

  const cuts = route.cuts.map((c, i) => {
    if (c.kind === 'hole') {
      const x = cx(c.x);
      const y = cy(c.y);
      // Component side: smaller, so a cut under a part stays hidden by its body.
      const r = S * (copper ? 0.3 : 0.2);
      return (
        <g key={`c${i}`} className="cut">
          {copper && <rect className="cut-gap" x={x - S * 0.32} y={y - S * 0.42} width={S * 0.64} height={S * 0.84} />}
          <path className="cut-outline" d={`M${x - r} ${y - r}L${x + r} ${y + r}M${x - r} ${y + r}L${x + r} ${y - r}`} />
          <path className="cut-mark" d={`M${x - r} ${y - r}L${x + r} ${y + r}M${x - r} ${y + r}L${x + r} ${y - r}`} />
          <title>{`Cut ${stripName(c.y)}${c.x + 1}`}</title>
        </g>
      );
    }
    const x = (cx(c.x) + cx(c.x + 1)) / 2;
    const y = cy(c.y);
    return (
      <g key={`c${i}`} className="cut">
        {copper && <rect className="cut-gap" x={x - 2} y={y - S * 0.42} width={4} height={S * 0.84} />}
        <path className="cut-outline" d={`M${x} ${y - S * (copper ? 0.42 : 0.24)}L${x} ${y + S * (copper ? 0.42 : 0.24)}`} />
        <path className="cut-mark" d={`M${x} ${y - S * (copper ? 0.42 : 0.24)}L${x} ${y + S * (copper ? 0.42 : 0.24)}`} />
        <title>{`Cut between ${stripName(c.y)}${c.x + 1} and ${stripName(c.y)}${c.x + 2}`}</title>
      </g>
    );
  });

  // Stripboard links. Bare ones never pass over parts; insulated ones may, so they are drawn on top.
  const linkWire = (l: Link): Wire => ({ net: l.net, x1: l.x, y1: l.y1, x2: linkX2(l), y2: l.y2 });
  const linkTitle = (l: Link) => `Link ${wireName(linkWire(l))} (${l.insulated ? 'insulated, ' : ''}net ${l.net})`;
  const links = route.links.flatMap((l, i) => (l.insulated ? [] : [drawWire(`l${i}`, linkWire(l), false, linkTitle(l))]));
  const insulatedLinks = route.links.flatMap((l, i) => (l.insulated ? [drawWire(`l${i}`, linkWire(l), true, linkTitle(l))] : []));

  const parts = problem.netlist.components.map((c, i) => {
    const fp = problem.fps[i];
    const pl = layout[i];
    const g = placedGeometry(fp, pl);
    const pins = g.pins;
    const all = [...g.pins, ...g.body];
    const xs = all.map((h) => cx(h.x));
    const ys = all.map((h) => cy(h.y));
    const bx0 = Math.min(...xs) - S / 2;
    const bx1 = Math.max(...xs) + S / 2;
    const by0 = Math.min(...ys) - S / 2;
    const by1 = Math.max(...ys) + S / 2;
    const mx = (bx0 + bx1) / 2;
    const my = (by0 + by1) / 2;
    const kind = fp.name.replace(/[\d(].*$/, '');
    const isSel = selected === i;
    let body;
    if (kind === 'dip') {
      // Pin rows run along pin1 -> pin2; the notch sits at the pin-1 end of that axis.
      const vertical = pins[1].x === pins[0].x;
      const p1 = { x: cx(pins[0].x), y: cy(pins[0].y) };
      const nx = vertical ? mx : p1.x < mx ? bx0 + S * 0.1 : bx1 - S * 0.1;
      const ny = vertical ? (p1.y < my ? by0 + S * 0.1 : by1 - S * 0.1) : my;
      body = (
        <>
          <rect className="body ic" x={bx0 + S * 0.1} y={by0 + S * 0.1} width={bx1 - bx0 - S * 0.2} height={by1 - by0 - S * 0.2} rx={3} />
          <circle className="notch" cx={nx} cy={ny} r={S * 0.25} />
        </>
      );
    } else {
      body = partArt({
        fp: fp.name,
        ref: c.ref,
        value: c.value,
        pins: pins.map((p) => ({ x: cx(p.x), y: cy(p.y) })),
        box: { x0: bx0, y0: by0, x1: bx1, y1: by1 },
        span: pl.span,
        canR: radialRadius(pl.span) * S,
        S,
      });
    }
    return (
      <g
        key={c.ref}
        className={`part kind-${kind}${isSel ? ' selected' : ''}${copper ? ' ghost' : ''}`}
        onPointerDown={copper ? undefined : (e) => onPointerDownPart(e, i)}
        style={{ cursor: editable && !copper ? 'grab' : 'default' }}
      >
        <title>{`${c.ref} ${c.value ?? ''} (${fp.name})`}</title>
        {body}
        {pins.map((p, pi) => {
          const net = c.pins[pi];
          const col = netCol(net ?? null);
          const x = cx(p.x);
          const y = cy(p.y);
          const r = S * 0.24;
          const common = {
            className: 'pin',
            stroke: col ?? 'var(--muted)',
            opacity: netOpacity(net),
            onPointerEnter: () => props.onHoverNet(net),
            onPointerLeave: () => props.onHoverNet(null),
          };
          return pi === 0 && pins.length > 1 ? (
            <rect key={pi} {...common} x={x - r} y={y - r} width={2 * r} height={2 * r}>
              <title>{`${c.ref} pin ${pi + 1}${net ? ` — ${net}` : ' (n/c)'}`}</title>
            </rect>
          ) : (
            <circle key={pi} {...common} cx={x} cy={y} r={r}>
              <title>{`${c.ref} pin ${pi + 1}${net ? ` — ${net}` : ' (n/c)'}`}</title>
            </circle>
          );
        })}
        {!copper && layers.labels && (
          <text className="label" x={mx} y={my} textAnchor="middle" dominantBaseline="central">
            <tspan className="ref">{c.ref}</tspan>
            {c.value && pins.length > 1 && (bx1 - bx0 >= S * 3 || by1 - by0 >= S * 3) && (
              <tspan className="val" x={mx} dy="1.1em">
                {c.value}
              </tspan>
            )}
          </text>
        )}
      </g>
    );
  });

  const ratsnest = route.unrouted.map((u, i) => (
    <line key={`u${i}`} className="ratsnest" x1={cx(u.from.x)} y1={cy(u.from.y)} x2={cx(u.to.x)} y2={cy(u.to.y)}>
      <title>{`Unrouted: ${u.net}`}</title>
    </line>
  ));

  const problems = route.violations.flatMap((v, i) =>
    v.holes.map((h, j) => (
      <circle key={`v${i}-${j}`} className="violation" cx={cx(h.x)} cy={cy(h.y)} r={S * 0.45}>
        <title>{v.message}</title>
      </circle>
    )),
  );

  const axes = [];
  for (let y = 0; y < H; y++) {
    axes.push(
      <text key={`ay${y}`} className="axis" x={M / 2} y={cy(y)} textAnchor="middle" dominantBaseline="central">
        {stripName(y)}
      </text>,
      <text key={`ay2${y}`} className="axis" x={width - M / 2} y={cy(y)} textAnchor="middle" dominantBaseline="central">
        {stripName(y)}
      </text>,
    );
  }
  for (let x = 0; x < W; x++) {
    if (W > 30 && (x + 1) % 2 === 0 && x !== 0) continue;
    axes.push(
      <text key={`ax${x}`} className="axis" x={cx(x)} y={M / 2} textAnchor="middle" dominantBaseline="central">
        {x + 1}
      </text>,
    );
  }

  return (
    <svg
      ref={(el) => {
        localRef.current = el;
        const r = props.svgRef;
        if (typeof r === 'function') r(el);
        else if (r) (r as { current: SVGSVGElement | null }).current = el;
      }}
      className={`board side-${side}`}
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      xmlns="http://www.w3.org/2000/svg"
      onPointerMove={onPointerMove}
      onPointerUp={() => setDrag(null)}
      onPointerCancel={() => setDrag(null)}
      onPointerDown={() => props.onSelect(null)}
      role="img"
      aria-label={`${perf ? 'Perfboard' : 'Stripboard'} layout, ${side} side`}
    >
      <rect className="pcb" x={M - 6} y={M - 6} width={W * S + 12} height={H * S + 12} rx={6} />
      {strips}
      {pads}
      {layers.traces && traces}
      {holes}
      {props.used && (() => {
        const u = props.used;
        const xa = Math.min(cx(u.x0), cx(u.x1)) - S / 2 - 2;
        const xb = Math.max(cx(u.x0), cx(u.x1)) + S / 2 + 2;
        return (
          <rect className="used" x={xa} y={cy(u.y0) - S / 2 - 2} width={xb - xa} height={(u.y1 - u.y0 + 1) * S + 4} rx={4}>
            <title>Used area — cut the board to this size</title>
          </rect>
        );
      })()}
      {copper ? (
        <>
          {layers.components && parts}
          {layers.links && links}
          {layers.links && insulatedLinks}
          {layers.links && jumpers}
          {layers.cuts && cuts}
        </>
      ) : (
        <>
          {/* Cuts are in the copper, under everything mounted on top. */}
          {layers.cuts && cuts}
          {layers.links && links}
          {layers.components && parts}
          {layers.links && insulatedLinks}
          {layers.links && jumpers}
        </>
      )}
      {ratsnest}
      {problems}
      {axes}
      <text className="axis side-label" x={width - M} y={height - 8} textAnchor="end">
        {copper ? 'Copper side (mirrored)' : 'Component side'}
      </text>
    </svg>
  );
}
