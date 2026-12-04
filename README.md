# Stripboard Optimiser

A browser app that turns a netlist into a buildable **stripboard (Veroboard) layout**. It chooses component positions and orientations, then works out the **track cuts** and **wire links**, so you get a layout you can solder from a printed build sheet.

It also lays out **perfboard** (an isolated pad per hole), wiring it with solder-side traces, jumper wires, or point-to-point insulated wire. See [Perfboard](#perfboard).

It runs entirely client-side (Vite + React + TypeScript). The optimiser runs in Web Workers, so a static host such as GitHub Pages is enough.

## Background

[arXiv:2512.04910](https://arxiv.org/html/2512.04910v1) treats stripboard layout as an Answer Set Programming problem. Its model:
- gives each pin one hole, with no part footprints
- forces every net onto a single strip
- minimises total strip distance (TD), then area, then width

It leaves track cuts, wire links and rotation as future work. Under its single-strip rule, common circuits are infeasible: the 555's VCC pins 4 and 8 can never share a strip.

This app adds what that model is missing:

- **Real footprints with rotation.** Supported: axial parts with a variable lead span, radial cans, DIP, SIP/headers, TO-92/TO-220, pots and wire pads.
- **Cut derivation.** On each strip, every change of net between neighbouring pins needs one cut in a hole that is free (or between two holes if you choose that cut mode).
- **Link routing.** If a net ends up on several strips, its pieces are joined with wire links. The router uses Kruskal over strip pairs and leaves a cuttable hole in each gap. By default links are bare vertical wires kept clear of pins, bodies and other links; insulated links may pass over anything and may also run along a strip or at any angle (see [Wire links](#wire-links-bare-or-insulated)).
- **An independent verifier.** It simulates the copper as union-find over holes, splitting strips at cuts and joining them through links. It then checks connectivity against the netlist: no open nets, no shorts, no overlaps, and nothing off the board.
- **Simulated annealing.** The search moves, rotates, re-spans and swaps parts, and also snaps a pin onto a strip its net already uses. The cost is a weighted sum of penalties (unrouted connections, shorts, overlaps) plus board area, cuts, links and link length. The paper's TD metric is reported alongside the other results, and you can weight it if you want.

## Exact solver (clingo, as in the paper)

The **Exact solver** panel runs [clingo](https://potassco.org/) in the browser via
[clingo-wasm](https://www.npmjs.com/package/clingo-wasm). The encoding is in `src/asp/encode.ts`. For each footprint variant (a rotation plus a lead span), the encoding emits the shape once. Clingo then generates the candidate positions itself, which keeps the program small.

**Paper model.** This follows the paper's rules, applied to real footprints:
- each net sits on one strip
- pins 1 and 2 of a part are on different strips
- the objective is TD@3, then area@2, then width@1

Some circuits break these rules no matter where parts go: for example, two same-net pins of a DIP that can never share a strip. The app reports those immediately, without running the solver.

**Relaxed model.** Nets may span several strips. The objective is (link weight × strips used per net) + area. After solving, the router adds the cuts and links.

Findings on the built-in examples:
- **With real footprints, the paper's model is almost never satisfiable.**
  - The 555, TL072 and LM386 circuits are inexpressible because of their IC pinouts.
  - Clingo proves even the LED + resistor circuit and the transistor astable unsatisfiable. A resistor lying flat must span 4 or more strips, which conflicts with the strips its neighbouring parts force.
  - The LED circuit becomes feasible with a standing resistor (`axial(1-6)`).
- **Relaxed ASP packs parts much tighter than annealing** (555: 9×11 vs 9×14). But it cannot see link routing, so the router usually cannot finish its layouts.
- **Annealing produced the buildable layouts.** Its cost function runs the full router on every move.
- **"Refine current" can start from an ASP placement.** Starting the annealer from it sometimes beats annealing from scratch: on the astable, the cost went from 146 to 120.
- **clingo-wasm ignores `--time-limit`.** The app enforces the limit itself in JavaScript and keeps the best model streamed so far.
- **The `.lp` button** downloads the exact program, so you can run it with native clingo.

### Full model: placement, cuts and links in ASP (beyond the paper)

The **Full** model (the panel's default) treats the whole layout as one ASP problem. Clingo chooses where every part goes, every track cut and every wire link together.

- **Copper and cuts:** neighbouring holes on a strip are connected unless clingo places a cut there.
- **Links:** they are vertical and at most `maxlink` strips long. Bare links never pass over pins, bodies or other links. Insulated links may, so only their end holes must be free.
  - Clingo never adds links along a strip or at an angle. Those already on the layout are carried into each window: fixed outside it, and optional inside it, so clingo can drop one that is no longer needed (`wire/4`).
- **Correctness by construction.** Each net has a root pin, and connectivity spreads from it through copper and links (`reach/3`). Two rules then hold:
  - every pin of a net must be reached
  - no hole may be reached by two nets

  So any answer clingo returns is a complete, buildable layout. Answers are still passed through `verify()`.
- **Bus strips come free.** Nets can route through otherwise empty strips; the annealer's router can't do this.
- **The objective is the annealer's weighted cost**, scaled to integers.
- **Symmetry breaking:**
  - Each cut must sit directly right of a used hole. Every layout has one equivalent in this form.
  - The layout is anchored at the corner of the board.

  For display and the build sheet, cuts are moved back to the middle of their gap (`centreCuts`).

Solving a whole board from scratch is too hard for clingo beyond tiny circuits; it found no model for the 555 in 30 s. So **Improve with clingo** does large-neighbourhood search starting from the layout on screen:
- It frees 2–8 nearby parts, plus all cuts and links within 2 holes of them. Everything else stays fixed.
- The annealer's solution is supplied as a warm start through `#heuristic`.
- Clingo solves each window exactly, within 3 s, and an improvement is kept only if it passes `verify()`.
- The window size adapts: it grows when windows are solved to optimality quickly and shrinks when they time out.
- If one window covers every part and the whole board and is solved to optimality, the layout is **proven optimal**.

Results after annealing (60k iterations × 3 restarts), then 30 s of clingo windows (`BENCH=1 FULL=1 npm run bench`):

| Circuit | Annealing | + clingo windows | Change |
|---|---|---|---|
| LED + resistor | 16 | 16 | **proven optimal** in 0.2 s |
| 555 flasher | 178 | 167 | −1 cut, −1 link, shorter links |
| Transistor astable | 146 | 144 | shorter links |
| TL072 filter | 264 | 255 | −1 cut, −1 link |
| LM386 amplifier | 219 | 204 | −2 cuts, −2 links |

## Wire links: bare or insulated

Settings → **Wire links** (stripboard) chooses what a link may be:

- **Bare, vertical** (default): tinned wire across the strips. It can't pass over pins, bodies or other links, so the parts have to leave a clear column for every link.
- **Insulated, straight:** vertical, or along a strip. An insulated wire may pass over anything, so only its two end holes must be free.
  - A link along a strip joins two pieces of one net that another net separates on the same strip. A bare link can never do that, because the other net's pins are in the way.
- **Insulated, any angle:** between any free hole of one piece of copper and any free hole of another.

The router picks each insulated link's ends to keep it short and close to its net's pins, so the cuts next to it keep their room. Bare links are still allowed, and checked as bare, when insulated ones are. The verifier enforces the chosen option: no insulated links in bare mode, no angled ones in straight mode. Insulated links cost an extra **Insulated link** weight (default 2) for stripping and fitting them, so the optimiser uses them only when they save more than that.

On the board, insulated links are drawn with a sheath and a slight bow, so overlapping and crossing wires stay readable. The build sheet marks them *insulated*.

Results from the baseline: mean cost over seeds 1–3, 60k iterations × 3 restarts. The insulated columns show the change from bare links, then the mean area in holes.

| Circuit | Bare: cost · area | Insulated, straight | Insulated, any angle |
|---|---|---|---|
| LED + resistor | 16 · 14 | 0% · 14 | 0% · 14 |
| 555 flasher | 178 · 109 | −15% · 80 | −16% · 84 |
| Transistor astable | 151 · 106 | −8% · 88 | −14% · 87 |
| TL072 filter | 273 · 173 | −1% · 163 | −6% · 151 |
| LM386 amplifier | 209 · 131 | +6% · 138 | +2% · 119 |
| Guitar pedal | 293 · 209 | −4% · 190 | −7% · 185 |
| 555 + 4017 chaser | 611 · 383 | −14% · 298 | **−27% · 232** |
| Discrete headphone amp | 621 · 442 | −8% · 398 | −16% · 373 |
| 8-LED VU meter | 1947 · 1409 | −10% · 1169 | **−22% · 938** |
| **Mean change** | | **−6%** | **−12%** |

Findings:
- **The gain is board area, not fewer links.** A net spread over k strips still needs k − 1 links. What changes is that parts no longer have to leave a clear column for each link, so they pack tighter.
- **Any-angle links help most on large, crowded boards:** about −25% on the chaser and the VU meter, which also answers some of the poor packing of large circuits noted under [Baseline](#baseline-catching-regressions-in-layout-quality).
- **The LM386 does not improve.** Its seeds vary by about ±15%, so neither change is significant.
- **Any-angle routing costs time.** An iteration takes about 2–4× as long as with straight links, because the router tries every pair of free end holes. Straight insulated links cost no extra time.
- **The scores leave out the insulated-link weight.** They use the baseline's fixed score weights, which predate it, so they don't charge for the extra work of insulated wire. The annealer itself does pay it.

## Perfboard

Choose **Perfboard** under Settings. Every hole is then an isolated pad: nothing is connected until you wire it, and there are no track cuts. You choose which kinds of wiring the optimiser may use:

- **Solder-side traces** (on by default): runs of solder bridges or bare tinned wire along the hole grid.
  - Traces only go horizontally or vertically from hole to hole, and every hole they pass is soldered.
  - So traces of different nets can never cross or share a hole.
  - They may pass under a part's body, but not through another net's pin.
- **Jumper wires**, one of:
  - **None.**
  - **Straight** (default): bare wire on the component side, horizontal or vertical, ending in free holes next to the traces. Like stripboard links, they can't pass over pins, bodies or other jumpers.
  - **Any angle**: insulated wire between any two holes, ending on a pad or trace of its net. These may cross anything. With traces switched off, this is classic **point-to-point** wiring, pad to pad.
- **Longest jumper** caps jumper length (in holes, straight-line for angled wires).

On perfboard, DIPs may also turn 90°, because there are no strips to short their pin rows.

**Router** (`src/core/perfroute.ts`). Nets are routed shortest first. Each net grows a tree from one pin and joins its nearest unconnected pin with the cheapest of:
- an A* trace path. Bends and holes outside the parts' bounding box cost a little extra, so traces stay tidy and the board stays small.
- if the pin can't be reached by traces, or only by a long detour, a route that also uses straight jumpers.
- an angled jumper straight to the pin.

Pins that can't be reached are reported as unrouted, so the annealer's penalty steers placement away from them. Costs come from the same weights as the annealer's: **Trace (per hole step)**, **Jumper wire** and **Jumper length**.

**Verifier.** `verifyPerfboard` checks the result independently:
- It treats holes as union-find nodes. Each trace joins every hole along it, and each jumper joins its two ends.
- It compares the connectivity with the netlist: no shorts, no opens.
- It also checks the physical rules of the chosen options.

The clingo panel applies to stripboard only and is hidden on perfboard.

Annealing defaults to 20k iterations on perfboard, because routing is a maze search. Results with 20k iterations × 3 restarts (`BENCH=1 PERF=1 ITERS=20000 npm run bench`). Each cell is board area · trace steps · jumpers, then cost. Every layout passes `verifyPerfboard`.

| Circuit | Traces only | Traces + straight | Traces + angled | Point-to-point |
|---|---|---|---|---|
| LED + resistor | 10 · 4 · 0 (12) | 10 · 4 · 0 (12) | 10 · 4 · 0 (12) | 10 · 0 · 3 (28) |
| 555 flasher | 72 · 52 · 0 (98) | 80 · 42 · 2 (116) | **54 · 34 · 2 (87)** | 49 · 0 · 15 (157) |
| Transistor astable | 84 · 47 · 0 (108) | **80 · 32 · 0 (96)** | 64 · 30 · 2 (98) | 63 · 0 · 16 (170) |
| TL072 filter | 143 · 80 · 0 (183) | 144 · 86 · 1 (194) | **100 · 61 · 2 (150)** | 104 · 0 · 25 (279) |
| LM386 amplifier | 90 · 53 · 0 (117) | 98 · 49 · 1 (130) | **72 · 43 · 2 (115)** | 78 · 0 · 21 (229) |

Findings:
- Angled jumpers give the cheapest layouts. One or two insulated wires let the traces pack much tighter.
- Straight jumpers often don't beat traces alone on these circuits. A trace route nearly always exists, and the extra moves make annealing noisier.
- Point-to-point gives the smallest boards but needs 15–25 wires.
- Per iteration, perfboard routing costs about 7–25× stripboard: 45–550 µs against about 20 µs.
  - Point-to-point is the cheapest perfboard option and straight jumpers the most expensive.
  - The app spreads restarts over Web Workers, so a default run takes a few seconds to about 10 s.

## Using it

```bash
npm install
```

```bash
npm run dev
```

Pick an example or type a netlist, choose **Stripboard** or **Perfboard** under Settings, then press **Optimise**. Drag parts to adjust the layout by hand: <kbd>R</kbd> rotates, <kbd>[</kbd>/<kbd>]</kbd> changes the lead span, and the arrow keys nudge. **Refine current** anneals gently, starting from your edits. The component side and the mirrored copper side (the one you cut from) are shown side by side, scaled to fit the window. When a run finishes, the layout is moved to the top-left corner and the board is trimmed to it (Settings → *Trim the board to the finished layout*; untick it for room to rearrange parts by hand). The optimiser always searches on the full board size. Export as SVG/PNG, a text build sheet, or a JSON project.

### Netlist format

```
# comment
board 20x30                          # optional: strips x holes
U1 dip8 NE555 1=GND 2=THR 3=OUT 4=VCC 5=CV 6=THR 7=DIS 8=VCC
R1 axial(4-8) 1k 1=VCC 2=DIS         # REF FOOTPRINT [VALUE] pin=NET ...
C1 radial(2) 10u 1=THR 2=GND
J1 header2 PWR 1=VCC 2=GND
```

Pins you don't list are left unconnected. JSON works too:
`{"board":{"strips":20,"holes":30},"components":[{"ref":"R1","footprint":"axial(4-8)","value":"1k","pins":{"1":"VCC","2":"DIS"}}]}`

## Development

```bash
npm test
```

```bash
npm run build
```

```bash
npm run bench
```

```bash
npx vite preview --port 4173 &
npm run e2e
```

- `npm test` runs the unit tests: parser, footprints, router, verifier, a router-vs-verifier property test, and annealing on every example, for stripboard and for perfboard (each wiring option; the examples marked `large` are left to the baseline on perfboard). Stripboard's insulated link modes get their own router, verifier, property, annealing and clingo window-search tests.
- `npm run build` typechecks and builds into `dist/`.
- `npm run bench` reports layout quality and speed for each example.
- `npm run e2e` drives the built app with Playwright (including the clingo solver and perfboard mode) and saves screenshots to `screenshots/`.
- `BENCH=1 ASP=1 npm run bench` adds the comparison of ASP (relaxed) + router vs annealing.
- `BENCH=1 FULL=1 npm run bench` runs annealing followed by clingo window search (full model).
- `BENCH=1 PERF=1 npm run bench` anneals every example on perfboard under each wiring option (`ITERS`, `RESTARTS`, `EX`, `VAR` narrow it).

### Baseline: catching regressions in layout quality

```bash
npm run baseline
```

This anneals every example with fixed seeds and compares the results with the recorded baseline in `bench/baseline.json`. It runs the app's default settings in two suites, plus stripboard's insulated link options in two more:
- **stripboard:** 60k iterations × 3 restarts, seeds 1–5
- **perfboard:** 20k iterations × 3 restarts, seeds 1–3, traces + straight jumpers
- **stripboard-insulated** and **stripboard-angled:** as stripboard, with insulated straight or any-angle links, seeds 1–3

Runs are spread over worker threads, one per CPU core; it needs Node 22.18 or later, which runs the TypeScript directly. For each case it reports:
- how many seeds gave a clean layout that passes the verifier
- the mean and best cost, area, cuts and links
- time per iteration

Costs are scored with a fixed copy of the weights (`SCORE_WEIGHTS` in `scripts/baseline/lib.ts`), so retuning the annealer's own weights doesn't move the yardstick.

How to read the status column:
- **identical:** every seed gave exactly the same layout metrics. The annealer is deterministic, so a pure refactor or speed-up should show this.
- **same / better / worse:** the mean cost moved by less than / more than the noise threshold. The threshold is the larger of `--tol` (default 3%) and twice the standard error estimated from the spread over seeds. Single circuits vary by 5–12% between seeds, so a circuit has to move by roughly 7–15% to count.
- **suite overall:** the average change over all circuits of a suite, with its own pooled threshold. This catches small regressions shared by many circuits.
- **unclean:** fewer seeds produced a buildable, verified layout than before. This is always a regression.
- **stale / new:** the circuit, the suite settings or the scoring changed, or there is no recorded entry yet. These are listed but not compared.

Recorded baseline (means over seeds; area is in holes; a full run takes about 12 minutes on 4 cores, `--suite stripboard` about 2):

| Circuit | Parts | Stripboard: clean · area · cuts · links | Perfboard: clean · area · jumpers |
|---|---|---|---|
| LED + resistor | 3 | 5/5 · 14 · 1 · 0 | 3/3 · 10 · 0 |
| 555 flasher | 8 | 5/5 · 111 · 5.2 · 7.2 | 3/3 · 76 · 1.3 |
| Transistor astable | 11 | 5/5 · 103 · 4.2 · 4.6 | 3/3 · 66 · 0.3 |
| LM386 amplifier | 12 | 5/5 · 140 · 8.8 · 9.0 | 3/3 · 93 · 0.3 |
| TL072 filter | 14 | 5/5 · 190 · 7.8 · 10.4 | 3/3 · 135 · 0.7 |
| Guitar pedal (arXiv:2512.04910) | 18 | 5/5 · 213 · 8.2 · 8.8 | 3/3 · 173 · 0 |
| 555 + 4017 chaser | 19 | 5/5 · 377 · 21 · 22 | 3/3 · 240 · 4.3 |
| Discrete headphone amp | 30 | 5/5 · 454 · 11.4 · 15.8 | 3/3 · 407 · 3.3 |
| 8-LED VU meter | 44 | 5/5 · 1406 · 43 · 42.8 | **1/3** · 1618 · 18.3 |

What the larger circuits show:
- **Board use per part grows with circuit size.** On stripboard it is about 12–15 holes per part up to 30 parts (pedal, amplifier), 20 for the chaser, and 32 for the VU meter. The VU meter's layouts span 32–37 of the board's 37 strips, so the search is not compacting large circuits.
- **Perfboard does not scale to the VU meter at the default budget.** Only one seed in three is buildable, and a seed takes about 5 minutes (5.5 ms per iteration against 0.14 ms on stripboard).
- **The guitar pedal is about the paper's size.** Li reports 12×18 = 216 holes, without cuts or links; the annealer's layouts are about 213 holes including them. The paper's grid has no part footprints, though, so the two figures are not strictly comparable.

The command exits with status 1 on any regression (`worse`, `unclean`, or a suite overall `worse`). Timing is reported but never fails the check, because it depends on the machine.

```bash
npm run baseline:update
```

After an intended change, this records the new results; commit `bench/baseline.json` along with it. Options, passed after `--`:
- `--only 555,lm386` and `--suite stripboard` narrow the run. With `--update`, only those entries are replaced.
- `--jobs N` sets the number of worker threads.
- `--tol 0.05` changes the threshold.
- `--save run.json` keeps this run's results, to compare two branches with `--file run.json`.

Code layout:
- `src/core`: the engine, pure TypeScript with no DOM. `route.ts` is the stripboard router and `perfroute.ts` the perfboard router; `verify.ts` has a verifier for each.
- `src/asp`: the ASP encoding and the clingo-wasm wrapper.
- `src/worker`: the Web Worker wrapper.
- `src/ui`: the React app.
- `src/examples`: the built-in circuits.
- `scripts/baseline.ts` and `scripts/baseline/`: the baseline runner (`npm run baseline`); results are in `bench/baseline.json`.
