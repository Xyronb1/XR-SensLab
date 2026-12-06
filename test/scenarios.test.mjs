// Senaryo geometrisi: hiçbir hedef zeminin/tavanın içinde veya odanın dışında doğmamalı.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createScenario } from '../src/js/scenarios.js';
import { makeHeadlessEngine } from './sim/headless.mjs';
import { GAME_ORDER } from '../src/js/games.js';

const silent = new Proxy({}, { get: () => () => {} });
const ROOM_HALF = 36;
const CEIL_Y = -1.6 + 14;

function assertInside(e, pos, R, label) {
  assert.ok(pos.y - R > e.floorY, `${label}: zeminin içinde (y=${pos.y.toFixed(2)}, R=${R.toFixed(2)})`);
  assert.ok(pos.y + R < CEIL_Y, `${label}: tavanın içinde`);
  assert.ok(Math.abs(pos.x) + R < ROOM_HALF && Math.abs(pos.z) + R < ROOM_HALF, `${label}: odanın dışında`);
}

for (const game of GAME_ORDER) {
  test(`${game}: tıklama hedefleri her zaman görünür alanda doğar`, () => {
    for (const id of ['flick', 'micro', 'wide']) {
      const e = makeHeadlessEngine();
      const sc = createScenario(id, e, { game, duration: 30, seed: 7, sfx: silent });
      sc.preview();
      sc.begin();
      for (let i = 0; i < 3000; i++) {
        // nişanı rastgele yerlere taşı ki spawn farklı başlangıçlardan denensin
        e.yaw = (i * 37) % 360 - 180;
        e.pitch = ((i * 13) % 40) - 15;
        sc._spawn(e.now());
        assertInside(e, sc.target.pos, sc.target.R, `${id} #${i}`);
        // açısal boyut korunmalı
        const ang = Math.asin(sc.target.R / sc.target.pos.length()) * 180 / Math.PI;
        assert.ok(Math.abs(ang - sc.p.r) < 0.01, `${id}: açısal yarıçap ${ang} != ${sc.p.r}`);
      }
      sc.dispose();
    }
  });

  test(`${game}: geçiş ve takip hedefleri görünür alanda kalır`, () => {
    const e = makeHeadlessEngine();
    const sw = createScenario('switch', e, { game, duration: 30, seed: 3, sfx: silent });
    sw.preview();
    for (let i = 0; i < 2000; i++) {
      sw._add();
      const t = sw.targets[sw.targets.length - 1];
      assertInside(e, t.pos, t.R, `switch #${i}`);
    }
    const sm = createScenario('smooth', e, { game, duration: 120, seed: 9, sfx: silent });
    sm.preview();
    sm.begin();
    for (let k = 0; k < 120 * 240; k++) {
      e.simT += 1 / 240;
      sm.update(e.simT, 1 / 240);
      if (!sm.active) break;
      assertInside(e, sm.mesh.position, sm.mesh.scale.x, `smooth t=${(k / 240).toFixed(2)}`);
    }
  });
}

test('hızlı plan: süre 10-13 dk, en önemli 4 senaryo her sensle, molasız hassas tarama', async () => {
  const { buildPlan, estimateDuration, scenariosByWeight } = await import('../src/js/protocol.js');
  for (const game of GAME_ORDER) {
    const plan = buildPlan(game, 'quick', 5);
    const min = estimateDuration(plan) / 60;
    assert.ok(min >= 10 && min <= 13, `${game}: ${min} dk`);
    const top4 = scenariosByWeight(game).slice(0, 4);
    const sweep = plan.steps.filter((st) => st.type === 'block' && st.phase === 'sweep');
    assert.equal(sweep.length, 5);
    for (const st of sweep) assert.deepEqual([...st.scenarios].sort(), [...top4].sort(), 'her sens bloğunda 4 senaryonun hepsi');
    assert.equal(plan.steps.filter((s) => s.multRef?.kind === 'refine').length, 3);
    assert.ok(!plan.steps.some((s) => s.type === 'break'), 'hızlı testte mola yok');
  }
});
