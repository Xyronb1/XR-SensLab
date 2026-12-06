import { makeHeadlessEngine, SimPlayer, playRun } from './headless.mjs';
const habit = 0.022 * 1.2;
for (const id of ['headtrack','smooth']) for (const fat of [0, 1]) {
  const e = makeHeadlessEngine(); e.setSensitivity(habit, habit);
  const pl = new SimPlayer({ dpi: 800, habitDeg: habit, seed: 11, fatigue: () => fat });
  const r = playRun(e, pl, id, { game: 'cs2', duration: 35, seed: 5 });
  const m = r.metrics;
  console.log(id, 'noise', fat, 'on', m.onFrac.toFixed(2), 'soft', m.soft.toFixed(2), 'lead', m.leadMs?.toFixed?.(0), 'gain', m.gain?.toFixed?.(2), 'jit', m.jitter?.toFixed?.(3), Object.keys(m).join(','));
}
