import { makeHeadlessEngine, SimPlayer, playRun } from './headless.mjs';
import { GAME_WEIGHTS } from '../../src/js/protocol.js';
import { analyzeSession } from '../../src/js/analysis.js';
const W = GAME_WEIGHTS.cs2, IDS = Object.keys(W);
const base = +(process.argv[2] || 1.3), habit = 0.022 * base;
const designs = { short: [0.7,0.84,1,1.19,1.42], wide: [0.5,0.6,0.7,0.84,1,1.19,1.42,1.7,2.0], dense: [0.8,0.9,1,1.1,1.2,1.3] };
for (const [name, mults] of Object.entries(designs)) {
  const runs = []; let o = 0;
  for (let rep = 0; rep < 6; rep++) for (const m of mults) for (const id of IDS) {
    const e = makeHeadlessEngine(); e.setSensitivity(habit*m, habit*m);
    const pl = new SimPlayer({ dpi: 800, habitDeg: habit, seed: 77 + o*13 });
    const r = playRun(e, pl, id, { game: 'cs2', duration: 38, seed: 9000 + o, mult: m });
    r.tNorm = 0.5; r.id = 'r'+o; o++; runs.push(r);
  }
  const res = analyzeSession(runs, W, { bootstrap: 100, priorSigma: 100 });
  const per = Object.entries(res.byScenario).map(([s,v]) => `${s}:${v.best?v.best.mult.toFixed(2):'-'}`).join(' ');
  console.log(name.padEnd(6), 'perf', res.perf.mult.toFixed(3), 'raw', res.perf.rawVertex.toFixed(3), 'final', res.multFinal.toFixed(3), '|', per);
}
