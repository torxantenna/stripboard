import type { ReactNode } from 'react';

/** Minimal, non-realistic drawings of each part type. All coordinates are SVG pixels. */

interface Pt {
  x: number;
  y: number;
}

export interface PartArtInput {
  /** Footprint name, e.g. "axial(4-8)", "radial(2)", "dip8", "to92". */
  fp: string;
  ref: string;
  value?: string;
  /** Pin centres, index 0 = pin 1. */
  pins: Pt[];
  /** Bounding box of pins + body holes, padded by half a hole. */
  box: { x0: number; y0: number; x1: number; y1: number };
  /** Lead span in holes (axial parts). */
  span: number;
  /** Radial can radius in px. */
  canR: number;
  /** Hole pitch in px. */
  S: number;
}

type Role = 'resistor' | 'diode' | 'led' | 'cap' | 'ecap' | 'transistor' | 'ic' | 'connector' | 'other';

function role(ref: string, value: string | undefined): Role {
  const pre = ref.replace(/\d.*$/, '').toUpperCase();
  const v = (value ?? '').toUpperCase();
  if (v.includes('LED') || pre === 'LED') return 'led';
  if (pre === 'R' || pre === 'RV' || pre === 'VR') return 'resistor';
  if (pre === 'D') return 'diode';
  if (pre === 'C') return /^\d*\.?\d*\s*(P|N)F?$/.test(v) ? 'cap' : 'ecap';
  if (pre === 'Q' || pre === 'T') return 'transistor';
  if (pre === 'U' || pre === 'IC') return 'ic';
  if (pre === 'J' || pre === 'P' || pre === 'CN' || pre === 'CON' || pre === 'X') return 'connector';
  return 'other';
}

const add = (a: Pt, b: Pt, k = 1): Pt => ({ x: a.x + b.x * k, y: a.y + b.y * k });
const fmt = (p: Pt) => `${p.x.toFixed(2)} ${p.y.toFixed(2)}`;

/** Unit vector from a to b, and its perpendicular. */
function axis(a: Pt, b: Pt) {
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const u = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
  return { u, v: { x: -u.y, y: u.x }, len };
}

/** A rectangle centred on the a→b axis, extending `ext` past each end and `t` thick. */
function axisRect(a: Pt, b: Pt, ext: number, t: number, cls: string, rx: number, key?: string) {
  const x0 = Math.min(a.x, b.x) - (a.y === b.y ? ext : t / 2);
  const x1 = Math.max(a.x, b.x) + (a.y === b.y ? ext : t / 2);
  const y0 = Math.min(a.y, b.y) - (a.y === b.y ? t / 2 : ext);
  const y1 = Math.max(a.y, b.y) + (a.y === b.y ? t / 2 : ext);
  return <rect key={key} className={cls} x={x0} y={y0} width={x1 - x0} height={y1 - y0} rx={rx} />;
}

/** Thin band across the a→b axis at fraction f along it. */
function band(a: Pt, b: Pt, f: number, w: number, t: number, cls: string, key: string) {
  const c = { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
  const horiz = a.y === b.y;
  return (
    <rect
      key={key}
      className={cls}
      x={horiz ? c.x - w / 2 : c.x - t / 2}
      y={horiz ? c.y - t / 2 : c.y - w / 2}
      width={horiz ? w : t}
      height={horiz ? t : w}
    />
  );
}

export function partArt(p: PartArtInput): ReactNode {
  const { S, pins, box } = p;
  const kind = p.fp.replace(/[\d(].*$/, '');
  const r = role(p.ref, p.value);

  if (kind === 'axial' && pins.length === 2) {
    const [a, b] = pins;
    const lead = <line key="lead" className="lead" x1={a.x} y1={a.y} x2={b.x} y2={b.y} />;
    if (p.span <= 2) {
      // Standing up: the body sits over pin 1, the other lead bends over to pin 2.
      return (
        <>
          {lead}
          <circle className="body" cx={a.x} cy={a.y} r={S * 0.42} />
          {r === 'diode' ? (
            <circle className="deco-line" cx={a.x} cy={a.y} r={S * 0.3} />
          ) : (
            <circle className="deco" cx={a.x - S * 0.13} cy={a.y - S * 0.13} r={S * 0.08} />
          )}
        </>
      );
    }
    const { len } = axis(a, b);
    const bodyLen = Math.max(S * 0.7, len - S * 1.1);
    const f0 = (len - bodyLen) / 2 / len; // fraction where the body starts
    const at = (f: number) => f0 + (1 - 2 * f0) * f;
    const t = S * 0.6;
    const bodyA = { x: a.x + (b.x - a.x) * f0, y: a.y + (b.y - a.y) * f0 };
    const bodyB = { x: a.x + (b.x - a.x) * (1 - f0), y: a.y + (b.y - a.y) * (1 - f0) };
    const deco =
      r === 'diode' || r === 'led'
        ? [band(a, b, at(0.85), S * 0.16, t, 'deco', 'k')] // cathode band at pin 2
        : [
            band(a, b, at(0.18), S * 0.12, t, 'deco', 'b1'),
            band(a, b, at(0.34), S * 0.12, t, 'deco', 'b2'),
            band(a, b, at(0.5), S * 0.12, t, 'deco', 'b3'),
            band(a, b, at(0.82), S * 0.12, t, 'deco faint', 'b4'),
          ];
    return (
      <>
        {lead}
        {axisRect(bodyA, bodyB, 0, t, 'body', S * 0.25)}
        {deco}
      </>
    );
  }

  if (kind === 'radial' && pins.length === 2) {
    const [a, b] = pins;
    const c = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const R = p.canR;
    const { u, v } = axis(a, b);
    if (r === 'led' || r === 'diode') {
      // Lens ring with the flat (cathode) edge on the pin-2 side.
      const d = R * 0.78;
      const h = Math.sqrt(R * R - d * d);
      const flatA = add(add(c, u, d), v, h);
      const flatB = add(add(c, u, d), v, -h);
      return (
        <>
          <path className="body" d={`M${fmt(flatA)}A${R} ${R} 0 1 1 ${fmt(flatB)}Z`} />
          <circle className="deco-line" cx={c.x} cy={c.y} r={R * 0.62} />
          <path className="deco-line" d={`M${fmt(add(c, { x: -u.x - v.x, y: -u.y - v.y }, R * 0.3))}A${R * 0.42} ${R * 0.42} 0 0 1 ${fmt(add(c, { x: -u.x + v.x, y: -u.y + v.y }, R * 0.3))}`} />
        </>
      );
    }
    if (r === 'ecap' || r === 'other') {
      // Electrolytic can with the negative stripe on the pin-2 side.
      const d = R * 0.45;
      const h = Math.sqrt(R * R - d * d);
      const sA = add(add(c, u, d), v, h);
      const sB = add(add(c, u, d), v, -h);
      const m = add(c, u, (R + d) / 2);
      const k = S * 0.13;
      return (
        <>
          <circle className="body" cx={c.x} cy={c.y} r={R} />
          <path className="deco faint" d={`M${fmt(sA)}A${R} ${R} 0 0 0 ${fmt(sB)}Z`} />
          <path className="deco-line dark" d={`M${fmt(add(m, v, -k))}L${fmt(add(m, v, k))}`} />
        </>
      );
    }
    // Ceramic disc: plain body with a small dimple.
    return (
      <>
        <circle className="body" cx={c.x} cy={c.y} r={R} />
        <circle className="deco" cx={c.x - R * 0.35} cy={c.y - R * 0.35} r={Math.max(1.5, R * 0.14)} />
      </>
    );
  }

  if (kind === 'dip') return null; // drawn by BoardView (needs the notch position)

  if (kind === 'to' && pins.length === 3) {
    const a = pins[0];
    const b = pins[pins.length - 1];
    const { u, v } = axis(a, b);
    if (p.fp === 'to220') {
      // Plastic body with the metal tab along one side.
      return (
        <>
          {axisRect(a, b, S * 0.48, S * 0.62, 'body', S * 0.08)}
          {(() => {
            const ta = add(add(a, u, -S * 0.48), v, -S * 0.31);
            const tb = add(add(b, u, S * 0.48), v, -S * 0.31 - S * 0.26);
            return <rect className="deco metal" x={Math.min(ta.x, tb.x)} y={Math.min(ta.y, tb.y)} width={Math.abs(tb.x - ta.x)} height={Math.abs(tb.y - ta.y)} rx={1.5} />;
          })()}
        </>
      );
    }
    // TO-92: a "D" — flat face on one side, rounded back on the other.
    const half = S * 0.45;
    const flat = S * 0.34;
    const bulge = S * 0.5;
    const p0 = add(add(a, u, -half), v, -flat);
    const p1 = add(add(b, u, half), v, -flat);
    const k = (bulge + flat) / 0.75;
    const c1 = add(p1, v, k);
    const c0 = add(p0, v, k);
    return <path className="body" d={`M${fmt(p0)}L${fmt(p1)}C${fmt(c1)} ${fmt(c0)} ${fmt(p0)}Z`} />;
  }

  if (kind === 'pot' && pins.length === 3) {
    const a = pins[0];
    const b = pins[2];
    const knob = { x: (a.x + pins[1].x) / 2, y: (a.y + pins[1].y) / 2 };
    const kr = S * 0.42;
    return (
      <>
        {axisRect(a, b, S * 0.45, S * 0.9, 'body', S * 0.15)}
        <circle className="deco-line" cx={knob.x} cy={knob.y} r={kr} />
        <path className="deco-line" d={`M${knob.x - kr * 0.6} ${knob.y + kr * 0.6}L${knob.x + kr * 0.6} ${knob.y - kr * 0.6}`} />
      </>
    );
  }

  if (kind === 'pad' || pins.length === 1) {
    return <circle className="body" cx={pins[0].x} cy={pins[0].y} r={S * 0.42} />;
  }

  if (pins.length >= 2) {
    // Header / SIP / generic in-line part: a plastic strip under the pins.
    const a = pins[0];
    const b = pins[pins.length - 1];
    const t = r === 'connector' || kind === 'header' ? S * 0.86 : S * 0.7;
    return axisRect(a, b, S * 0.45, t, 'body', r === 'connector' || kind === 'header' ? 2 : S * 0.2);
  }

  return <rect className="body" x={box.x0 + S * 0.08} y={box.y0 + S * 0.08} width={box.x1 - box.x0 - S * 0.16} height={box.y1 - box.y0 - S * 0.16} rx={S * 0.3} />;
}
