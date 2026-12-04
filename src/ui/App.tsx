import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { randomLayout, type AnnealStatus } from '../core/anneal';
import { computeMetrics, costOf, evaluate, isClean } from '../core/cost';
import { routeFromSolution } from '../core/solution';
import { clampToBoard, FOOTPRINT_HELP, geometry, rotationsFor } from '../core/footprints';
import { fitToLayout, type FixedSolution } from '../core/fit';
import { parseNetlist } from '../core/netlist/parse';
import { autoBoardSize, makeProblem } from '../core/problem';
import { Rng } from '../core/rng';
import {
  DEFAULT_PERF,
  DEFAULT_WEIGHTS,
  type BoardSize,
  type BoardType,
  type JumperMode,
  type PerfOptions,
  type CostWeights,
  type Cut,
  type CutMode,
  type LinkMode,
  type RouteOptions,
  type Layout,
  type Link,
  type Netlist,
  type Placement,
} from '../core/types';
import { verifyRoute } from '../core/verify';
import { EXAMPLES } from '../examples';
import type { StartMessage, WorkerMessage } from '../worker/protocol';
import { AspPanel, type Snapshot } from './AspPanel';
import { BoardPair } from './BoardPair';
import { ALL_LAYERS, type Layers } from './BoardView';
import { buildSheet, buildSheetText } from './buildSheet';
import { downloadText } from './download';
import { Sparkline } from './Sparkline';

const STORAGE_KEY = 'stripboard-optimiser-v1';
/** Per-browser view preferences, kept apart from the project data. */
const UI_KEY = 'stripboard-optimiser-ui-v1';

interface UiPrefs {
  netlistOpen?: boolean;
  layers?: Partial<Layers>;
  /** Unset: follow the system setting. */
  theme?: 'light' | 'dark';
}

function loadUi(): UiPrefs {
  try {
    return JSON.parse(localStorage.getItem(UI_KEY) ?? '{}') as UiPrefs;
  } catch {
    return {};
  }
}

interface Settings {
  iterations: number;
  restarts: number;
  seed: number;
  cutMode: CutMode;
  /** Stripboard wire links. */
  links: LinkMode;
  boardType: BoardType;
  perf: PerfOptions;
  boardMode: 'auto' | 'custom';
  customBoard: BoardSize;
  /** Move a finished layout to the corner and shrink the board to it. */
  trimBoard: boolean;
  weights: CostWeights;
}

/** Default annealing iterations per board type (perfboard routing is a maze search, so slower). */
const DEFAULT_ITERATIONS: Record<BoardType, number> = { stripboard: 60000, perfboard: 20000 };

const DEFAULT_SETTINGS: Settings = {
  iterations: DEFAULT_ITERATIONS.stripboard,
  restarts: 3,
  seed: 1,
  cutMode: 'hole',
  links: 'bare',
  boardType: 'stripboard',
  perf: DEFAULT_PERF,
  boardMode: 'auto',
  customBoard: { strips: 20, holes: 30 },
  trimBoard: true,
  weights: DEFAULT_WEIGHTS,
};

/** Cuts and links chosen by clingo for one exact layout; used until the layout changes. */
interface FixedRoute {
  key: string;
  cuts: Cut[];
  links: Link[];
}

const layoutKey = (l: Layout) => JSON.stringify(l.map((p) => [p.x, p.y, p.rot, p.span]));

/**
 * Board trimmed to a finished layout. It applies only while the optimiser's own board
 * (`key`: netlist, board type and search size) is unchanged.
 */
interface Trim {
  key: string;
  board: BoardSize;
}

interface Saved {
  source: string;
  placements: Record<string, Placement>;
  settings: Settings;
  fixedRoute?: FixedRoute | null;
  trim?: Trim | null;
}

function loadSaved(): Saved | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as Saved;
    if (typeof s.source !== 'string') return null;
    return { ...s, settings: mergeSettings(s.settings) };
  } catch {
    return null;
  }
}

/** Fill in settings saved by older versions (or partial project files) with defaults. */
function mergeSettings(saved: Partial<Settings> | undefined): Settings {
  return {
    ...DEFAULT_SETTINGS,
    ...saved,
    perf: { ...DEFAULT_PERF, ...saved?.perf },
    weights: { ...DEFAULT_WEIGHTS, ...saved?.weights },
  };
}

const WEIGHT_LABELS: Record<BoardType, [keyof CostWeights, string][]> = {
  stripboard: [
    ['area', 'Board area (per hole)'],
    ['cut', 'Track cut'],
    ['link', 'Wire link'],
    ['linkLength', 'Link length (per hole)'],
    ['insulated', 'Insulated link (extra)'],
    ['paperTD', 'Paper TD (per strip)'],
    ['unrouted', 'Unrouted connection'],
    ['short', 'Short'],
    ['overlap', 'Overlap'],
  ],
  perfboard: [
    ['area', 'Board area (per hole)'],
    ['trace', 'Trace (per hole step)'],
    ['link', 'Jumper wire'],
    ['linkLength', 'Jumper length (per hole)'],
    ['unrouted', 'Unrouted connection'],
    ['short', 'Short'],
    ['overlap', 'Overlap'],
  ],
};

export function App() {
  const saved = useMemo(loadSaved, []);
  const [source, setSource] = useState(saved?.source ?? EXAMPLES[1].source);
  const [settings, setSettings] = useState<Settings>(saved?.settings ?? DEFAULT_SETTINGS);
  const [placements, setPlacements] = useState<Record<string, Placement>>(saved?.placements ?? {});
  const [fixedRoute, setFixedRoute] = useState<FixedRoute | null>(saved?.fixedRoute ?? null);
  const [trim, setTrim] = useState<Trim | null>(saved?.trim ?? null);
  const [netlistOpen, setNetlistOpen] = useState(() => loadUi().netlistOpen ?? true);
  const [layers, setLayers] = useState<Layers>(() => ({ ...ALL_LAYERS, ...loadUi().layers }));
  const [themePref, setThemePref] = useState<'light' | 'dark' | undefined>(() => loadUi().theme);
  useLayoutEffect(() => {
    if (themePref) document.documentElement.dataset.theme = themePref;
    else delete document.documentElement.dataset.theme;
  }, [themePref]);
  const [selected, setSelected] = useState<number | null>(null);
  const [hoverNet, setHoverNet] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState<AnnealStatus | null>(null);
  const [history, setHistory] = useState<{ p: number; best: number; current: number }[]>([]);
  const [runError, setRunError] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState<number | null>(null);
  const [runId, setRunId] = useState(0);
  const [saSnap, setSaSnap] = useState<Snapshot | null>(null);
  const autoRun = useRef(!saved);
  const workersRef = useRef<Worker[]>([]);
  const [workerCount, setWorkerCount] = useState(1);
  const fileRef = useRef<HTMLInputElement | null>(null);

  // --- netlist ---------------------------------------------------------------
  const parsed = useMemo(() => parseNetlist(source), [source]);
  const [netlist, setNetlist] = useState<Netlist | null>(parsed.netlist);
  useEffect(() => {
    if (parsed.netlist) setNetlist(parsed.netlist);
  }, [parsed]);

  // The optimiser searches on this board; a finished layout is shown on a board trimmed to it.
  const searchBoard: BoardSize | null = useMemo(() => {
    if (!netlist) return null;
    if (settings.boardMode === 'custom') return settings.customBoard;
    return netlist.board ?? autoBoardSize(netlist);
  }, [netlist, settings.boardMode, settings.customBoard]);
  const searchProblem = useMemo(() => (netlist && searchBoard ? makeProblem(netlist, searchBoard) : null), [netlist, searchBoard]);
  const trimKey = useMemo(() => JSON.stringify([netlist, searchBoard, settings.boardType]), [netlist, searchBoard, settings.boardType]);
  const trimmed = !!(settings.trimBoard && !running && trim && trim.key === trimKey);
  const trimBoard = trimmed ? trim!.board : null;
  const problem = useMemo(
    () => (netlist && trimBoard ? makeProblem(netlist, trimBoard) : searchProblem),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [netlist, searchProblem, trimBoard?.holes, trimBoard?.strips],
  );

  // Layout = saved placement per ref when still valid, else a deterministic random spot.
  const layout: Layout | null = useMemo(() => {
    if (!problem) return null;
    const fallback = randomLayout(problem, new Rng(settings.seed), settings.boardType);
    return problem.netlist.components.map((c, i) => {
      const fp = problem.fps[i];
      const p = placements[c.ref];
      if (p && rotationsFor(fp, settings.boardType).includes(p.rot) && fp.spans.includes(p.span)) {
        return clampToBoard(fp, p, problem.board.holes, problem.board.strips);
      }
      return fallback[i];
    });
  }, [problem, placements, settings.seed, settings.boardType]);

  const perfboard = settings.boardType === 'perfboard';
  const routeOpts = useMemo(
    (): RouteOptions => ({ cutMode: settings.cutMode, links: settings.links, board: settings.boardType, perf: settings.perf }),
    [settings.cutMode, settings.links, settings.boardType, settings.perf],
  );
  // Cuts and links chosen by clingo apply to stripboard only.
  const usingFixedRoute = !!(!perfboard && layout && fixedRoute && fixedRoute.key === layoutKey(layout));
  const evaluation = useMemo(() => {
    if (!problem || !layout) return null;
    if (usingFixedRoute && fixedRoute) {
      const route = routeFromSolution(problem, layout, fixedRoute.cuts, fixedRoute.links, settings.links);
      const metrics = computeMetrics(problem, layout, route);
      return { route, metrics, cost: costOf(metrics, settings.weights) };
    }
    return evaluate(problem, layout, routeOpts, settings.weights);
  }, [problem, layout, routeOpts, settings.weights, settings.links, fixedRoute, usingFixedRoute]);
  const verification = useMemo(
    () => (problem && layout && evaluation ? verifyRoute(problem, layout, evaluation.route, usingFixedRoute ? { cutMode: settings.cutMode, links: settings.links } : routeOpts) : null),
    [problem, layout, evaluation, routeOpts, usingFixedRoute, settings.cutMode, settings.links],
  );

  // --- persistence -------------------------------------------------------------
  useEffect(() => {
    const t = setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ source, placements, settings, fixedRoute, trim } satisfies Saved));
      } catch {
        /* storage unavailable: fine */
      }
    }, 300);
    return () => clearTimeout(t);
  }, [source, placements, settings, fixedRoute, trim]);

  useEffect(() => {
    try {
      localStorage.setItem(UI_KEY, JSON.stringify({ netlistOpen, layers, theme: themePref } satisfies UiPrefs));
    } catch {
      /* storage unavailable: fine */
    }
  }, [netlistOpen, layers, themePref]);

  // --- optimiser ---------------------------------------------------------------
  const stop = useCallback(() => {
    workersRef.current.forEach((w) => w.terminate());
    workersRef.current = [];
    setRunning(false);
  }, []);

  const applyLayout = useCallback((refs: string[], l: Layout) => {
    setPlacements((prev) => {
      const next = { ...prev };
      refs.forEach((r, i) => (next[r] = l[i]));
      return next;
    });
  }, []);

  /**
   * Show a finished layout (from the annealer or clingo): moved to the board's corner, and
   * on a board trimmed to it when that setting is on. Returns what is now shown.
   */
  const finish = useCallback(
    (l: Layout, sol?: FixedSolution, trimOn = settings.trimBoard) => {
      if (!netlist || !searchBoard || !searchProblem) return null;
      const refs = netlist.components.map((c) => c.ref);
      const f = trimOn ? fitToLayout(netlist, searchBoard, l, routeOpts, settings.weights, sol) : null;
      const shown = f?.layout ?? l;
      const solution = f ? f.solution : sol;
      applyLayout(refs, shown);
      setFixedRoute(solution ? { key: layoutKey(shown), cuts: solution.cuts, links: solution.links } : null);
      setTrim(f ? { key: trimKey, board: f.board } : null);
      return { layout: shown, problem: f ? makeProblem(netlist, f.board) : searchProblem };
    },
    [netlist, searchBoard, searchProblem, settings.trimBoard, settings.weights, routeOpts, trimKey, applyLayout],
  );

  /**
   * Run the annealer. Restarts are spread over several Web Workers (one per spare CPU core)
   * with different seeds; the best layout found by any of them is shown live.
   */
  const run = useCallback(
    (fromCurrent: boolean) => {
      // Always search on the full board; the result is trimmed again when the run ends.
      const problem = searchProblem;
      if (!problem || !layout) return;
      stop();
      const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 2 : 2;
      const n = fromCurrent ? 1 : Math.max(1, Math.min(settings.restarts, 8, cores - 1));
      const per = Math.ceil((fromCurrent ? 1 : settings.restarts) / n);
      const refs = problem.netlist.components.map((c) => c.ref);
      const t0 = performance.now();
      const st = Array.from({ length: n }, () => ({ progress: 0, best: Infinity, current: Infinity, done: false, restart: 0 }));
      let globalBest = Infinity;
      let bestLayout: Layout | null = null;
      setRunning(true);
      setRunId((k) => k + 1);
      setStatus(null);
      setRunError(null);
      setHistory([]);
      setElapsed(null);
      setSelected(null);

      const workers: Worker[] = [];
      for (let k = 0; k < n; k++) {
        const worker = new Worker(new URL('../worker/optimizer.worker.ts', import.meta.url), { type: 'module' });
        workers.push(worker);
        worker.onmessage = (e: MessageEvent<WorkerMessage>) => {
          if (!workersRef.current.includes(worker)) return;
          const m = e.data;
          if (m.type === 'error') {
            setRunError(m.message);
            stop();
            return;
          }
          st[k] = { progress: m.status.progress, best: m.status.bestCost, current: m.status.currentCost, done: m.type === 'done', restart: m.status.restart };
          // A worker's final layout is moved to the corner at equal cost, so take ties then.
          if (m.best && (m.best.cost < globalBest || (m.type === 'done' && m.best.cost <= globalBest))) {
            globalBest = m.best.cost;
            bestLayout = m.best.layout;
            applyLayout(refs, m.best.layout);
          }
          const progress = st.reduce((a, s) => a + s.progress, 0) / n;
          const best = Math.min(...st.map((s) => s.best));
          const current = Math.min(...st.map((s) => s.current));
          const allDone = st.every((s) => s.done);
          setStatus({ ...m.status, progress: allDone ? 1 : progress, bestCost: best, currentCost: current, done: allDone, restart: Math.max(...st.map((s) => s.restart)) });
          setHistory((h) => [...h, { p: progress, best, current }]);
          if (m.type === 'done') worker.terminate();
          if (allDone) {
            const secs = (performance.now() - t0) / 1000;
            setElapsed(secs);
            const shown = bestLayout && finish(bestLayout);
            if (shown) {
              const ev = evaluate(shown.problem, shown.layout, routeOpts, settings.weights);
              const ok = verifyRoute(shown.problem, shown.layout, ev.route, routeOpts).ok;
              setSaSnap({ layout: shown.layout, metrics: ev.metrics, clean: isClean(ev.metrics) && ok, seconds: secs });
            }
            workersRef.current = [];
            setRunning(false);
          }
        };
        worker.onerror = (e) => {
          setRunError(e.message || 'optimiser crashed');
          stop();
        };
        const msg: StartMessage = {
          type: 'start',
          netlist: problem.netlist,
          board: problem.board,
          iterations: settings.iterations,
          restarts: per,
          seed: settings.seed * 7919 + k,
          weights: settings.weights,
          route: routeOpts,
          initial: fromCurrent ? layout : undefined,
        };
        worker.postMessage(msg);
      }
      workersRef.current = workers;
      setWorkerCount(n);
    },
    [searchProblem, layout, settings, routeOpts, stop, applyLayout, finish],
  );

  // Stop when the problem changes under a running optimiser; auto-run after loading an example.
  // (Trimming the board after a run changes only the board shown, not the search problem.)
  useEffect(() => {
    setSaSnap(null);
    if (workersRef.current.length) stop();
    if (autoRun.current && searchProblem) {
      autoRun.current = false;
      run(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchProblem]);

  useEffect(() => () => workersRef.current.forEach((w) => w.terminate()), []);

  // --- manual editing ------------------------------------------------------------
  const movePart = useCallback(
    (i: number, p: Placement) => {
      if (!problem) return;
      const fp = problem.fps[i];
      const clamped = clampToBoard(fp, p, problem.board.holes, problem.board.strips);
      setPlacements((prev) => ({ ...prev, [problem.netlist.components[i].ref]: clamped }));
    },
    [problem],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (selected === null || !problem || !layout || running) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SELECT') return;
      const fp = problem.fps[selected];
      const p = layout[selected];
      let next: Placement | null = null;
      switch (e.key) {
        case 'r':
        case 'R': {
          const rots = rotationsFor(fp, settings.boardType);
          const rot = rots[(rots.indexOf(p.rot) + (e.shiftKey ? rots.length - 1 : 1)) % rots.length];
          const g0 = geometry(fp, p.rot, p.span);
          const g1 = geometry(fp, rot, p.span);
          next = { ...p, rot, x: p.x + Math.round((g0.w - g1.w) / 2), y: p.y + Math.round((g0.h - g1.h) / 2) };
          break;
        }
        case '[':
        case ']': {
          const idx = fp.spans.indexOf(p.span) + (e.key === ']' ? 1 : -1);
          if (idx >= 0 && idx < fp.spans.length) next = { ...p, span: fp.spans[idx] };
          break;
        }
        case 'ArrowLeft':
          next = { ...p, x: p.x - 1 };
          break;
        case 'ArrowRight':
          next = { ...p, x: p.x + 1 };
          break;
        case 'ArrowUp':
          next = { ...p, y: p.y - 1 };
          break;
        case 'ArrowDown':
          next = { ...p, y: p.y + 1 };
          break;
        case 'Escape':
          setSelected(null);
          return;
        default:
          return;
      }
      e.preventDefault();
      if (next) movePart(selected, next);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected, problem, layout, running, movePart, settings.boardType]);

  // --- examples, import / export ---------------------------------------------------
  const loadExample = (id: string) => {
    const ex = EXAMPLES.find((e) => e.id === id);
    if (!ex) return;
    stop();
    setPlacements({});
    setFixedRoute(null);
    setSelected(null);
    setSettings((s) => ({ ...s, boardMode: 'auto' }));
    autoRun.current = true;
    setSource(ex.source);
  };

  const sheet = useMemo(
    () => (problem && layout && evaluation ? buildSheet(problem, layout, evaluation.route, evaluation.metrics, settings.boardType) : null),
    [problem, layout, evaluation, settings.boardType],
  );

  const exportSheet = () => sheet && downloadText(buildSheetText(sheet), `${settings.boardType}-build-sheet.txt`);
  const saveProject = () =>
    downloadText(JSON.stringify({ format: 'stripboard-project', version: 1, source, placements, settings, fixedRoute, trim }, null, 2), 'stripboard-project.json', 'application/json');
  const loadProject = async (file: File) => {
    try {
      const data = JSON.parse(await file.text());
      if (data?.format !== 'stripboard-project' || typeof data.source !== 'string') throw new Error('not a stripboard project file');
      stop();
      setSource(data.source);
      setPlacements(data.placements ?? {});
      setFixedRoute(data.fixedRoute ?? null);
      setTrim(data.trim ?? null);
      setSettings(mergeSettings(data.settings));
    } catch (e) {
      alert(`Could not load project: ${(e as Error).message}`);
    }
  };

  const setWeight = (k: keyof CostWeights, v: number) => setSettings((s) => ({ ...s, weights: { ...s.weights, [k]: v } }));

  const setBoardType = (boardType: BoardType) => {
    if (boardType === settings.boardType) return;
    stop();
    setFixedRoute(null);
    setSettings((s) => ({
      ...s,
      boardType,
      // Keep a custom iteration count; swap the default for this board type's.
      iterations: s.iterations === DEFAULT_ITERATIONS[s.boardType] ? DEFAULT_ITERATIONS[boardType] : s.iterations,
    }));
  };

  /** Change perfboard wiring options, keeping them consistent: straight jumpers need traces. */
  const setPerf = (patch: Partial<PerfOptions>) =>
    setSettings((s) => {
      const perf = { ...s.perf, ...patch };
      if (!perf.traces && perf.jumpers !== 'angled') perf.jumpers = 'angled';
      return { ...s, perf };
    });

  const m = evaluation?.metrics;
  const clean = m ? isClean(m) && verification?.ok : false;
  const sel = selected !== null && problem && layout ? { c: problem.netlist.components[selected], fp: problem.fps[selected], p: layout[selected] } : null;
  const staleNetlist = parsed.netlist === null;

  return (
    <div className="app">
      <header className="topbar">
        <h1>
          <span className="logo" aria-hidden="true">▤</span> Stripboard Optimiser
        </h1>
        <p className="tagline">Automatic component placement and wiring for stripboard (Veroboard) and perfboard</p>
        <div className="spacer" />
        <div className="row">
          <div className="seg theme-toggle" role="group" aria-label="Colour theme">
            {(
              [
                ['system', 'System', 'Follow the system light/dark setting'],
                ['light', '☀ Light', 'Light mode'],
                ['dark', '☾ Dark', 'Dark mode'],
              ] as const
            ).map(([t, label, title]) => {
              const on = (themePref ?? 'system') === t;
              return (
                <button key={t} className={on ? 'on' : ''} aria-pressed={on} title={title} onClick={() => setThemePref(t === 'system' ? undefined : t)}>
                  {label}
                </button>
              );
            })}
          </div>
          <button onClick={exportSheet} disabled={!sheet}>
            Build sheet
          </button>
          <button onClick={saveProject}>Save</button>
          <button onClick={() => fileRef.current?.click()}>Open…</button>
          <input
            ref={fileRef}
            type="file"
            accept=".json,application/json"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) loadProject(f);
              e.target.value = '';
            }}
          />
        </div>
      </header>

      <aside className="panel side">
        <section className="circuit">
          <div className="row between">
            <h2>
              <button
                className="disclosure"
                aria-expanded={netlistOpen}
                aria-controls="netlist-body"
                onClick={() => setNetlistOpen((o) => !o)}
                title={netlistOpen ? 'Collapse the netlist' : 'Expand the netlist'}
              >
                <span className="chev" aria-hidden="true">
                  ▸
                </span>
                Circuit
              </button>
            </h2>
            <select aria-label="Load example" value="" onChange={(e) => loadExample(e.target.value)}>
              <option value="" disabled>
                Load example…
              </option>
              {EXAMPLES.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))}
            </select>
          </div>
          {netlistOpen ? (
            <div id="netlist-body" className="stack">
              <textarea
                className="netlist"
                spellCheck={false}
                value={source}
                onChange={(e) => setSource(e.target.value)}
                aria-label="Netlist"
              />
              {parsed.errors.length > 0 && (
                <ul className="messages errors">
                  {parsed.errors.map((e, i) => (
                    <li key={i}>
                      Line {e.line}: {e.message}
                    </li>
                  ))}
                </ul>
              )}
              {parsed.warnings.length > 0 && (
                <ul className="messages warnings">
                  {parsed.warnings.map((e, i) => (
                    <li key={i}>
                      Line {e.line}: {e.message}
                    </li>
                  ))}
                </ul>
              )}
              {staleNetlist && netlist && <p className="hint">Showing the last valid netlist until the errors are fixed.</p>}
              <details className="help">
                <summary>Netlist format & footprints</summary>
                <p>
                  One part per line: <code>REF FOOTPRINT [VALUE] pin=NET …</code>. Unlisted pins are unconnected. Optional{' '}
                  <code>board 20x30</code> (strips × holes). <code>#</code> starts a comment. JSON is accepted too.
                </p>
                <table>
                  <tbody>
                    {FOOTPRINT_HELP.map((f) => (
                      <tr key={f.spec}>
                        <td>
                          <code>{f.spec}</code>
                        </td>
                        <td>{f.text}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>
            </div>
          ) : (
            <p className="small netlist-summary">
              {netlist ? `${netlist.components.length} parts, ${netlist.nets.length} nets` : 'No valid netlist yet'}
              {parsed.errors.length > 0 && (
                <span className="bad-text">
                  {' '}· {parsed.errors.length} error{parsed.errors.length > 1 ? 's' : ''}
                </span>
              )}
            </p>
          )}
        </section>

        <section>
          <h2>Settings</h2>
          <div className="seg wide" role="group" aria-label="Board type">
            <button className={!perfboard ? 'on' : ''} onClick={() => setBoardType('stripboard')}>
              Stripboard
            </button>
            <button className={perfboard ? 'on' : ''} onClick={() => setBoardType('perfboard')}>
              Perfboard
            </button>
          </div>
          <label className="field">
            <span>Board size</span>
            <select
              value={settings.boardMode}
              onChange={(e) => setSettings((s) => ({ ...s, boardMode: e.target.value as Settings['boardMode'], customBoard: searchBoard ?? s.customBoard }))}
            >
              <option value="auto">Auto{searchBoard && settings.boardMode === 'auto' ? ` (${searchBoard.strips}×${searchBoard.holes})` : ''}</option>
              <option value="custom">Custom</option>
            </select>
          </label>
          {settings.boardMode === 'custom' && (
            <div className="row">
              <label className="field">
                <span>Strips</span>
                <input
                  type="number"
                  min={3}
                  max={100}
                  value={settings.customBoard.strips}
                  onChange={(e) => setSettings((s) => ({ ...s, customBoard: { ...s.customBoard, strips: Math.max(3, Math.min(100, +e.target.value || 3)) } }))}
                />
              </label>
              <label className="field">
                <span>Holes</span>
                <input
                  type="number"
                  min={3}
                  max={100}
                  value={settings.customBoard.holes}
                  onChange={(e) => setSettings((s) => ({ ...s, customBoard: { ...s.customBoard, holes: Math.max(3, Math.min(100, +e.target.value || 3)) } }))}
                />
              </label>
            </div>
          )}
          <label className="field inline check">
            <input
              type="checkbox"
              checked={settings.trimBoard}
              disabled={running}
              onChange={(e) => {
                const on = e.target.checked;
                setSettings((s) => ({ ...s, trimBoard: on }));
                if (!on) setTrim(null);
                else if (layout) finish(layout, usingFixedRoute && fixedRoute ? fixedRoute : undefined, true);
              }}
            />
            <span>Trim the board to the finished layout</span>
          </label>
          {trimmed && trimBoard && (
            <p className="hint small">
              Showing a {trimBoard.strips}×{trimBoard.holes} board cut to the layout. Untick to get room to rearrange parts by hand.
            </p>
          )}
          {perfboard ? (
            <>
              <label className="field inline check">
                <input type="checkbox" checked={settings.perf.traces} onChange={(e) => setPerf({ traces: e.target.checked })} />
                <span>Solder-side traces (solder bridges / bare wire along the holes)</span>
              </label>
              <label className="field">
                <span>Jumper wires</span>
                <select value={settings.perf.jumpers} onChange={(e) => setPerf({ jumpers: e.target.value as JumperMode })}>
                  <option value="none" disabled={!settings.perf.traces}>
                    None
                  </option>
                  <option value="straight" disabled={!settings.perf.traces}>
                    Straight (bare wire, horizontal or vertical)
                  </option>
                  <option value="angled">Any angle (insulated, point to point)</option>
                </select>
              </label>
              {settings.perf.jumpers !== 'none' && (
                <label className="field">
                  <span>Longest jumper (holes)</span>
                  <input
                    type="number"
                    min={2}
                    max={60}
                    value={settings.perf.maxJumper}
                    onChange={(e) => setPerf({ maxJumper: Math.max(2, Math.min(60, Math.trunc(+e.target.value) || 2)) })}
                  />
                </label>
              )}
              {!settings.perf.traces && <p className="hint small">Without traces, every connection is an insulated wire soldered pad to pad.</p>}
            </>
          ) : (
            <>
              <label className="field">
                <span>Track cuts</span>
                <select value={settings.cutMode} onChange={(e) => setSettings((s) => ({ ...s, cutMode: e.target.value as CutMode }))}>
                  <option value="hole">At a hole (spot-face cutter)</option>
                  <option value="between">Between holes (knife)</option>
                </select>
              </label>
              <label className="field">
                <span>Wire links</span>
                <select data-testid="link-mode" value={settings.links} onChange={(e) => {
                    setSettings((s) => ({ ...s, links: e.target.value as LinkMode }));
                    // Clingo's links were chosen for the old mode: let the router redo them.
                    setFixedRoute(null);
                  }}
                >
                  <option value="bare">Bare, vertical (clear of parts and other links)</option>
                  <option value="insulated">Insulated, straight (may pass over anything)</option>
                  <option value="angled">Insulated, any angle</option>
                </select>
              </label>
              {settings.links !== 'bare' && (
                <p className="hint small">
                  Insulated links only need their two end holes free, so parts pack tighter. Each one costs the <em>Insulated link</em> weight on
                  top of a bare link.
                </p>
              )}
            </>
          )}
          <div className="row">
            <label className="field">
              <span>Iterations</span>
              <input
                type="number"
                min={1000}
                step={10000}
                value={settings.iterations}
                onChange={(e) => setSettings((s) => ({ ...s, iterations: Math.max(1000, +e.target.value || 1000) }))}
              />
            </label>
            <label className="field">
              <span>Restarts</span>
              <input
                type="number"
                min={1}
                max={20}
                value={settings.restarts}
                onChange={(e) => setSettings((s) => ({ ...s, restarts: Math.max(1, Math.min(20, +e.target.value || 1)) }))}
              />
            </label>
            <label className="field">
              <span>Seed</span>
              <input type="number" value={settings.seed} onChange={(e) => setSettings((s) => ({ ...s, seed: Math.trunc(+e.target.value) || 1 }))} />
            </label>
          </div>
          <details>
            <summary>Cost weights</summary>
            {WEIGHT_LABELS[settings.boardType].map(([k, label]) => (
              <label className="field inline" key={k}>
                <span>{label}</span>
                <input type="number" min={0} step="any" value={settings.weights[k] ?? 0} onChange={(e) => setWeight(k, Math.max(0, +e.target.value || 0))} />
              </label>
            ))}
            <button onClick={() => setSettings((s) => ({ ...s, weights: DEFAULT_WEIGHTS }))}>Reset weights</button>
          </details>
        </section>

        <section>
          <h2>Optimiser</h2>
          <div className="row">
            {running ? (
              <button className="primary" onClick={stop}>
                Stop
              </button>
            ) : (
              <>
                <button className="primary" onClick={() => run(false)} disabled={!problem}>
                  Optimise
                </button>
                <button onClick={() => run(true)} disabled={!problem} title="Anneal gently starting from the current layout">
                  Refine current
                </button>
              </>
            )}
          </div>
          {(running || status) && (
            <div className="progress" data-run={runId} data-done={!running && elapsed !== null ? 'yes' : 'no'}>
              <div className="bar">
                <div style={{ width: `${((status?.progress ?? 0) * 100).toFixed(1)}%` }} />
              </div>
              <div className="row between small">
                <span>
                  {running
                    ? `Annealing on ${workerCount} thread${workerCount > 1 ? 's' : ''}…`
                    : elapsed !== null
                      ? `Done in ${elapsed.toFixed(1)} s`
                      : 'Stopped'}
                </span>
                <span>best {Number.isFinite(status?.bestCost) ? status!.bestCost.toFixed(1) : '–'}</span>
              </div>
              <Sparkline points={history} />
            </div>
          )}
          {runError && <p className="messages errors">{runError}</p>}
        </section>

        {searchProblem && !perfboard && (
          <AspPanel
            problem={searchProblem}
            currentMetrics={m ?? null}
            cutMode={settings.cutMode}
            linkMode={settings.links}
            weights={settings.weights}
            sa={saSnap}
            disabled={running}
            current={
              layout && evaluation && verification
                ? { layout, cuts: evaluation.route.cuts, links: evaluation.route.links, ok: isClean(evaluation.metrics) && verification.ok }
                : null
            }
            onShow={(l, sol, final) => {
              if (final) {
                finish(l, sol);
                return;
              }
              // Live progress: clingo works on the search board, so show that until it finishes.
              setTrim(null);
              applyLayout(searchProblem.netlist.components.map((c) => c.ref), l);
              setFixedRoute(sol ? { key: layoutKey(l), cuts: sol.cuts, links: sol.links } : null);
            }}
          />
        )}

        <section>
          <h2>Result</h2>
          {m && verification ? (
            <>
              <div className={`badge ${clean ? 'ok' : 'bad'}`} data-testid="verify-status">
                {clean ? 'Verified ✓' : 'Not buildable yet ✗'}
              </div>
              {usingFixedRoute && <p className="small">Cuts and links chosen by clingo.</p>}
              {!clean && (
                <ul className="messages errors">
                  {evaluation!.route.violations.slice(0, 6).map((v, i) => (
                    <li key={`v${i}`}>{v.message}</li>
                  ))}
                  {m.unrouted > 0 && <li>{m.unrouted} unrouted connection(s) (dashed red lines)</li>}
                  {verification.errors.slice(0, 4).map((e, i) => (
                    <li key={`e${i}`}>{e}</li>
                  ))}
                </ul>
              )}
              <table className="metrics">
                <tbody>
                  <tr>
                    <td>Board used</td>
                    <td>
                      {m.height} {perfboard ? 'rows' : 'strips'} × {m.width} holes ({m.area})
                    </td>
                  </tr>
                  {perfboard ? (
                    <>
                      <tr>
                        <td>Traces</td>
                        <td>
                          {evaluation!.route.traces?.length ?? 0} runs (total {m.traceLength} steps)
                        </td>
                      </tr>
                      <tr>
                        <td>Jumpers</td>
                        <td>
                          {m.links} (total {Number.isInteger(m.linkLength) ? m.linkLength : m.linkLength.toFixed(1)} holes)
                        </td>
                      </tr>
                    </>
                  ) : (
                    <>
                      <tr>
                        <td>Track cuts</td>
                        <td>{m.cuts}</td>
                      </tr>
                      <tr>
                        <td>Wire links</td>
                        <td>
                          {m.links}
                          {m.insulated > 0 && m.insulated < m.links ? `, ${m.insulated} insulated` : m.insulated > 0 ? ' insulated' : ''} (total{' '}
                          {Number.isInteger(m.linkLength) ? m.linkLength : m.linkLength.toFixed(1)} holes)
                        </td>
                      </tr>
                    </>
                  )}
                  <tr>
                    <td>Unrouted</td>
                    <td>{m.unrouted}</td>
                  </tr>
                  {!perfboard && (
                    <tr>
                      <td title="Paper metric (arXiv:2512.04910): Σ |strip(pin 1) − strip(pin 2)| per part">Paper TD</td>
                      <td>{m.paperTD}</td>
                    </tr>
                  )}
                  <tr>
                    <td>Cost</td>
                    <td>{evaluation!.cost.toFixed(1)}</td>
                  </tr>
                </tbody>
              </table>
            </>
          ) : (
            <p className="hint">No layout yet.</p>
          )}
        </section>

        {sheet && (
          <section className="sheet-section">
          <details className="sheet">
            <summary>
              Build sheet —{' '}
              {sheet.kind === 'perfboard'
                ? `${sheet.traces.length} traces, ${sheet.links.length} jumpers`
                : `${sheet.cuts.length} cuts, ${sheet.links.length} links`}
              , {sheet.parts.length} parts
            </summary>
            <p>
              <b>Board:</b> {sheet.board}
            </p>
            <div className="sheet-cols">
              <div>
                <h3>{sheet.kind === 'perfboard' ? 'Solder-side traces' : 'Track cuts (copper side)'}</h3>
                <ol>
                  {(sheet.kind === 'perfboard' ? sheet.traces : sheet.cuts).map((c, i) => (
                    <li key={i}>{c}</li>
                  ))}
                </ol>
              </div>
              <div>
                <h3>{sheet.kind === 'perfboard' ? 'Jumper wires' : 'Wire links'}</h3>
                <ol>
                  {sheet.links.map((c, i) => (
                    <li key={i}>{c}</li>
                  ))}
                </ol>
              </div>
            </div>
            <h3>Components</h3>
            <table className="parts">
              <thead>
                <tr>
                  <th>Ref</th>
                  <th>Value</th>
                  <th>Footprint</th>
                  <th>Pins</th>
                </tr>
              </thead>
              <tbody>
                {sheet.parts.map((p) => (
                  <tr key={p.ref}>
                    <td>{p.ref}</td>
                    <td>{p.value}</td>
                    <td>
                      <code>{p.footprint}</code>
                    </td>
                    <td className="mono">{p.pins}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
          </section>
        )}
      </aside>

      <main className="main">
        {problem && layout && evaluation && (
          <div className="layers" role="group" aria-label="Show on board">
            <span className="layers-title">Show</span>
            {(
              [
                ['components', 'Components'],
                ['labels', 'Labels'],
                ['links', perfboard ? 'Jumpers' : 'Wire links'],
                perfboard ? ['traces', 'Traces'] : ['cuts', 'Cuts'],
                ['nets', 'Net colours'],
              ] as [keyof Layers, string][]
            ).map(([k, label]) => (
              <label key={k}>
                <input type="checkbox" checked={layers[k]} disabled={k === 'labels' && !layers.components} onChange={(e) => setLayers((l) => ({ ...l, [k]: e.target.checked }))} />
                {label}
              </label>
            ))}
          </div>
        )}
        {problem && layout && evaluation ? (
          <BoardPair
            layers={layers}
            problem={problem}
            layout={layout}
            route={evaluation.route}
            board={settings.boardType}
            selected={selected}
            hoverNet={hoverNet}
            editable={!running}
            onSelect={setSelected}
            onHoverNet={setHoverNet}
            onMove={movePart}
            used={evaluation.metrics.bbox}
            filePrefix={settings.boardType}
          />
        ) : (
          <div className="boards empty">
            <p className="hint">Enter a netlist to begin.</p>
          </div>
        )}

        <div className="statusbar">
          {sel ? (
            <span>
              <b>{sel.c.ref}</b> {sel.c.value} <code>{sel.fp.name}</code> · {sel.p.rot}° · span {sel.p.span} — drag to move, <kbd>R</kbd> rotate
              {sel.fp.spans.length > 1 && (
                <>
                  , <kbd>[</kbd>/<kbd>]</kbd> span
                </>
              )}
              , arrows nudge
            </span>
          ) : hoverNet ? (
            <span>
              Net <b>{hoverNet}</b>
            </span>
          ) : (
            <span className="hint">Click a part to select it; drag to move. Hover {perfboard ? 'a trace' : 'copper'} to highlight a net.</span>
          )}
        </div>
      </main>
    </div>
  );
}
