import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps } from 'react';
import { BoardView, boardPixelSize, type Side } from './BoardView';
import { downloadBlob, downloadText, svgToPng, svgToString } from './download';

type ViewProps = Omit<ComponentProps<typeof BoardView>, 'side' | 'svgRef'>;

interface Props extends ViewProps {
  /** Start of exported file names, e.g. "stripboard" → stripboard-copper.svg. */
  filePrefix: string;
}

const SIDES: { side: Side; title: string }[] = [
  { side: 'component', title: 'Component side' },
  { side: 'copper', title: 'Copper side (mirrored)' },
];

const GAP = 12; // px between the two boards
const CAPTION = 30; // px for each board's title row
const MAX_SCALE = 2; // don't blow tiny boards up beyond this
const NARROW = '(max-width: 760px)';

/** Scale and direction that make both boards as large as possible inside a w × h box. */
function fit(w: number, h: number, bw: number, bh: number, narrow: boolean) {
  // On phones the page scrolls, so stack the boards and fit the width only.
  if (narrow) return { dir: 'column' as const, scale: Math.min(MAX_SCALE, w / bw) };
  const row = Math.min((w - GAP) / 2 / bw, (h - CAPTION) / bh);
  const col = Math.min(w / bw, ((h - GAP) / 2 - CAPTION) / bh);
  return row >= col ? { dir: 'row' as const, scale: Math.min(MAX_SCALE, row) } : { dir: 'column' as const, scale: Math.min(MAX_SCALE, col) };
}

function useMedia(query: string) {
  const [match, setMatch] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatch(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return match;
}

/** Component and copper side together, scaled to fill the available space. */
export function BoardPair({ filePrefix, ...view }: Props) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const svgRefs = useRef<Record<Side, SVGSVGElement | null>>({ component: null, copper: null });
  const [box, setBox] = useState<{ w: number; h: number } | null>(null);
  const narrow = useMedia(NARROW);

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => {
      const cs = getComputedStyle(el);
      const padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
      const padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
      setBox({ w: el.clientWidth - padX, h: el.clientHeight - padY });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const { w: bw, h: bh } = boardPixelSize(view.problem.board);
  const { dir, scale } = box ? fit(box.w, box.h, bw, bh, narrow) : { dir: 'row' as const, scale: 0 };
  const width = Math.max(0, Math.floor(bw * scale));

  const exportSvg = (side: Side) => {
    const svg = svgRefs.current[side];
    if (svg) downloadText(svgToString(svg), `${filePrefix}-${side}.svg`, 'image/svg+xml');
  };
  const exportPng = async (side: Side) => {
    const svg = svgRefs.current[side];
    if (svg) downloadBlob(await svgToPng(svg), `${filePrefix}-${side}.png`);
  };

  return (
    <div ref={wrapRef} className={`boards dir-${dir}`} style={{ visibility: box ? undefined : 'hidden' }}>
      {SIDES.map(({ side, title }) => (
        <figure key={side} className={`board-fig side-${side}`} style={{ width }}>
          <figcaption>
            <span>{title}</span>
            <span className="fig-actions">
              <button onClick={() => exportSvg(side)} title={`Download the ${side} side as SVG`}>
                SVG
              </button>
              <button onClick={() => exportPng(side)} title={`Download the ${side} side as PNG`}>
                PNG
              </button>
            </span>
          </figcaption>
          <BoardView {...view} side={side} svgRef={(el) => {
              svgRefs.current[side] = el;
            }} />
        </figure>
      ))}
    </div>
  );
}
