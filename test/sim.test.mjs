// Uçtan uca regresyon: gerçek senaryolar + gerçek oturum akışı, simüle oyuncu.
// Önerilen sens, kaba kuvvetle bulunan gerçek optimuma yakın ve performans kaybı küçük olmalı.
import test from 'node:test';
import assert from 'node:assert/strict';
import { groundTruth } from './sim/validate.mjs';
import { runSession } from './sim/headless.mjs';

for (const base of [2.6, 1.3]) {
  test(`simülasyon: CS2 ${base} için orta test gerçek optimumu bulur`, async () => {
    const gt = groundTruth(base, { reps: 4 });
    const errs = [];
    for (const seed of [11, 12]) {
      const { out } = await runSession({ game: 'cs2', lengthId: 'medium', baseSens: base, seed, yaw: 0.022 });
      assert.ok(out.res.ok, out.res.reason);
      errs.push(Math.log(out.res.multFinal / gt.mult));
      assert.ok(gt.loss(out.res.multFinal) < 0.03, `performans kaybı ${gt.loss(out.res.multFinal)}`);
    }
    const meanAbs = errs.reduce((s, v) => s + Math.abs(v), 0) / errs.length;
    assert.ok(meanAbs < 0.12, `ortalama sapma ${meanAbs}`);
  });
}
