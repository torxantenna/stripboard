/// <reference types="node" />
/**
 * Layout-quality baseline for the optimiser.
 *
 *   npm run baseline                  run every suite and compare with bench/baseline.json
 *   npm run baseline:update           run and record the results as the new baseline
 *
 * Options (after `--`):
 *   --only 555,lm386    only these examples        --suite stripboard,perfboard,stripboard-insulated,…
 *   --jobs N            parallel workers (default: CPU count)
 *   --tol 0.03          smallest relative change in mean cost that counts (default 3%)
 *   --file PATH         baseline file (default bench/baseline.json)
 *   --save PATH         also write this run's results to PATH (same format as the baseline)
 *
 * With --update and a filter, only the selected entries are replaced. Exits with status 1 when
 * any compared case got worse or produced fewer clean layouts.
 */
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Worker } from 'node:worker_threads';
import { EXAMPLES } from '../src/examples';
import {
  compareEntry,
  compareSuites,
  entryKey,
  formatComparisons,
  formatSuites,
  makeEntry,
  problemFor,
  REGRESSIONS,
  stringifyBaseline,
  SUITES,
  type BaselineFile,
  type Entry,
  type Job,
  type RunResult,
} from './baseline/lib';

const { values: args } = parseArgs({
  options: {
    update: { type: 'boolean', default: false },
    only: { type: 'string' },
    suite: { type: 'string' },
    jobs: { type: 'string' },
    tol: { type: 'string', default: '0.03' },
    file: { type: 'string', default: 'bench/baseline.json' },
    save: { type: 'string' },
  },
});

const root = resolve(import.meta.dirname, '..');
const file = resolve(root, args.file!);
const tol = Number(args.tol);
const suites = args.suite ? args.suite.split(',') : Object.keys(SUITES);
for (const s of suites) if (!SUITES[s]) throw new Error(`unknown suite "${s}" (known: ${Object.keys(SUITES).join(', ')})`);
const examples = args.only ? args.only.split(',') : EXAMPLES.map((e) => e.id);
for (const id of examples) if (!EXAMPLES.some((e) => e.id === id)) throw new Error(`unknown example "${id}"`);

const git = (cmd: string) => {
  try {
    return execSync(`git ${cmd}`, { cwd: root, encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
};
const commit = (git('rev-parse --short HEAD') || 'unknown') + (git('status --porcelain -- src') ? '+dirty' : '');
const recorded = { commit, date: new Date().toISOString().slice(0, 10), cpu: cpus()[0]?.model ?? 'unknown', node: process.version };

// Biggest jobs first so the workers finish together.
const size = (id: string) => problemFor(EXAMPLES.find((e) => e.id === id)!).netlist.components.length;
const weight = (j: Job) => size(j.example) * SUITES[j.suite].iterations * (SUITES[j.suite].route.board === 'perfboard' ? 10 : 1);
const jobs: Job[] = suites
  .flatMap((suite) => examples.flatMap((example) => SUITES[suite].seeds.map((seed) => ({ suite, example, seed }))))
  .sort((a, b) => weight(b) - weight(a));

const nWorkers = Math.max(1, Math.min(jobs.length, Number(args.jobs ?? cpus().length)));
console.error(`baseline: ${jobs.length} runs (${suites.join(', ')} × ${examples.length} examples) on ${nWorkers} workers…`);

const results = new Map<string, RunResult[]>();
const t0 = performance.now();
let done = 0;
let failed = false;

await new Promise<void>((resolveAll) => {
  const queue = [...jobs];
  let live = nWorkers;
  for (let i = 0; i < nWorkers; i++) {
    const w = new Worker(new URL('./baseline/worker.ts', import.meta.url));
    const next = () => {
      const job = queue.shift();
      if (job) w.postMessage(job);
      else {
        void w.terminate();
        if (--live === 0) resolveAll();
      }
    };
    w.on('message', (msg: { job: Job; result?: RunResult; error?: string }) => {
      done++;
      const tag = `${entryKey(msg.job.suite, msg.job.example)} seed ${msg.job.seed}`;
      if (msg.error) {
        failed = true;
        console.error(`  ✗ ${tag}: ${msg.error}`);
      } else {
        const r = msg.result!;
        const k = entryKey(msg.job.suite, msg.job.example);
        if (!results.has(k)) results.set(k, []);
        results.get(k)!.push(r);
        const secs = ((performance.now() - t0) / 1000).toFixed(0);
        console.error(`  [${done}/${jobs.length} ${secs}s] ${tag}: cost ${r.cost} ${r.height}x${r.width} cuts ${r.cuts} links ${r.links}${r.clean ? '' : ' NOT CLEAN'} (${(r.ms / 1000).toFixed(1)}s)`);
      }
      next();
    });
    w.on('error', (e) => {
      failed = true;
      console.error(`worker error: ${e.stack ?? e}`);
      next();
    });
    next();
  }
});

if (failed) {
  console.error('baseline: some runs failed; nothing compared or written.');
  process.exit(2);
}

const current: Entry[] = [];
for (const suite of suites) for (const ex of examples) current.push(makeEntry(suite, ex, results.get(entryKey(suite, ex))!, recorded));

const baseline: BaselineFile = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { version: 1, entries: {} };
const comparisons = current.map((c) => compareEntry(baseline.entries[entryKey(c.suite, c.example)], c, tol));
console.log(formatComparisons(comparisons));
const secs = ((performance.now() - t0) / 1000).toFixed(0);

const write = (path: string, entries: Record<string, Entry>) => {
  mkdirSync(dirname(path), { recursive: true });
  const sorted = Object.fromEntries(Object.entries(entries).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(path, stringifyBaseline({ version: 1, entries: sorted }));
};
if (args.save) write(resolve(root, args.save), Object.fromEntries(current.map((c) => [entryKey(c.suite, c.example), c])));

if (args.update) {
  for (const c of current) baseline.entries[entryKey(c.suite, c.example)] = c;
  write(file, baseline.entries);
  console.log(`\nRecorded ${current.length} entries in ${args.file} (${secs}s).`);
  process.exit(0);
}

const suiteResults = compareSuites(comparisons, tol);
if (suiteResults.length) console.log(`\n${formatSuites(suiteResults)}`);
const bad = [
  ...comparisons.filter((c) => REGRESSIONS.includes(c.status)).map((c) => c.key),
  ...suiteResults.filter((s) => s.status === 'worse').map((s) => `${s.suite} overall`),
];
const counts = new Map<string, number>();
for (const c of comparisons) counts.set(c.status, (counts.get(c.status) ?? 0) + 1);
console.log(`\n${[...counts].map(([s, n]) => `${n} ${s}`).join(', ')} (${secs}s).`);
const slow = comparisons.filter((c) => c.speed !== undefined && c.speed > 1.5);
if (slow.length) console.log(`Slower per iteration (>1.5×, may just be a different machine): ${slow.map((c) => c.key).join(', ')}`);
if (comparisons.some((c) => c.status === 'stale' || c.status === 'new')) console.log('Stale or new entries are not compared; record them with `npm run baseline:update`.');
if (bad.length) {
  console.log(`REGRESSION: ${bad.join(', ')}`);
  process.exit(1);
}
