import { makeHeadlessEngine, SimPlayer, playRun } from './headless.mjs';
const ids = ['flick','micro','wide','switch','headtrack','smooth','spray'];
const habit = 0.022 * 1.2; // CS2 1.2
for (const id of ids) {
  const row = [];
  for (const m of [0.4, 0.6, 0.85, 1.2, 1.7, 2.4]) {
    const e = makeHeadlessEngine();
    e.setSensitivity(habit * m, habit * m);
    const pl = new SimPlayer({ dpi: 800, habitDeg: habit, seed: 11 });
    const t0 = Date.now();
    const r = playRun(e, pl, id, { game: 'cs2', duration: 35, seed: 5, mult: m });
    const mt = r.metrics;
    row.push(`${m}: s=${r.score.toFixed(3)} v=${r.valid?1:0} b=${Number(r.bias).toFixed(2)} ${mt.acc!=null?'acc='+(+mt.acc).toFixed(2):''}${mt.hits!=null?' h='+mt.hits:''}${mt.kills!=null?' k='+mt.kills:''}${mt.onFrac!=null?' on='+mt.onFrac.toFixed(2):''} ${Date.now()-t0}ms`);
  }
  console.log(id.padEnd(10), row.join(' | '));
}
