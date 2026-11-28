/**
 * Net colours. Deterministic: nets are coloured by their position in the (sorted) net list, so a
 * netlist always draws the same way. Ground is black and the positive rail red; every other net
 * takes the next colour from a hand-picked palette of strong, mutually distinct hues that avoids
 * red, black and grey (so signal nets never look like a rail) and white (used for track cuts).
 */

export const GND_COLOR = '#141414';
export const VCC_COLOR = '#e0201b';

/** Ordered so that the first few colours are as far apart as possible. */
const PALETTE = [
  '#1f6fe0', // blue
  '#22a33a', // green
  '#ff8c00', // orange
  '#8a3ffc', // violet
  '#00b8d4', // cyan
  '#f0c419', // yellow
  '#e8389b', // magenta
  '#14306e', // navy
  '#8fd14f', // lime
  '#0f7a6b', // teal
  '#b58cff', // lavender
];

const GND_RE = /^(GND|AGND|DGND|PGND|0V|VSS|COM)$/;
const VCC_RE = /^(VCC|VDD|VIN|VBAT|VBATT|V\+|\+?\d+(\.\d+)?V\d*|\+?\dV\d+)$/;

export function isGround(net: string): boolean {
  return GND_RE.test(net.toUpperCase());
}

export function isSupply(net: string): boolean {
  return VCC_RE.test(net.toUpperCase());
}

/** Past the palette: golden-angle hues that skip the red band, alternating lightness. */
function extraColor(k: number): string {
  let hue = (k * 137.508 + 200) % 360;
  if (hue < 20 || hue > 340) hue = (hue + 40) % 360;
  const light = k % 2 === 0 ? 42 : 60;
  return `hsl(${hue.toFixed(0)} 85% ${light}%)`;
}

export function netColorMap(nets: string[]): Map<string, string> {
  const out = new Map<string, string>();
  let k = 0;
  for (const n of nets) {
    if (isGround(n)) out.set(n, GND_COLOR);
    else if (isSupply(n)) out.set(n, VCC_COLOR);
    else {
      out.set(n, k < PALETTE.length ? PALETTE[k] : extraColor(k - PALETTE.length));
      k++;
    }
  }
  return out;
}
