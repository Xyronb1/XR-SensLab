// Bayesçi eğri tahmini ve uyarlanır sens seçimi.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cholesky, fitCurve, decide, nextSens, curvePeak } from '../src/js/estimator.js';
import { makeRng } from '../src/js/util.js';

const W = { flick: 0.6, smooth: 0.4 };
const OPTS = { lo: -0.9, hi: 0.9 };

/** Tepesi opt'ta olan, bilinen eğriden koşular üretir. */
function makeRows(xs, { opt = 0.2, curv = 0.4, noise = 0.05, seed = 1 } = {}) {
  const rng = makeRng(seed);
  let t = 0;
  return xs.flatMap((x, block) => Object.keys(W).map((s) => ({
    x, s, block, t: t++ / (xs.length * 2), dur: 30,
    y: (s === 'flick' ? 1.5 : -0.7) - curv * (x - opt) ** 2 + noise * rng.normal(),
  })));
}
const SPREAD = [0, -0.45, 0.45, -0.22, 0.22, 0.6, -0.6, 0.1];

test('cholesky: L L\' = A, tekil matriste çökmez', () => {
  const A = [[4, 2, 0.6], [2, 5, 1], [0.6, 1, 3]];
  const L = cholesky(A);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    assert.ok(Math.abs(L[i].reduce((s, v, k) => s + v * L[j][k], 0) - A[i][j]) < 1e-9);
  }
  assert.ok(cholesky([[1, 1], [1, 1]]), 'tekil matris titremeyle çözülür');
});

test('eğri: bilinen tepe bulunur, %80 aralığı gerçeği çoğu zaman kapsar', () => {
  let inside = 0;
  for (let seed = 1; seed <= 20; seed++) {
    const d = decide(fitCurve(makeRows(SPREAD, { seed }), W, OPTS), { seed });
    assert.ok(Math.abs(d.x - 0.2) < 0.25, `seed ${seed}: ${d.x}`);
    if (d.lo <= 0.2 && d.hi >= 0.2) inside++;
  }
  assert.ok(inside >= 14, `kapsama ${inside}/20`);
});

test('daha çok veri: belirsizlik ve beklenen kayıp azalır', () => {
  const few = decide(fitCurve(makeRows(SPREAD.slice(0, 4)), W, OPTS));
  const many = decide(fitCurve(makeRows([...SPREAD, ...SPREAD, ...SPREAD]), W, OPTS));
  assert.ok(many.sd < few.sd, `${many.sd} < ${few.sd}`);
  assert.ok(many.regret < few.regret, `${many.regret} < ${few.regret}`);
});

test('oynanmayan senaryo güven aralığını genişletir', () => {
  const rows = makeRows(SPREAD);
  const all = decide(fitCurve(rows, W, OPTS));
  const missing = decide(fitCurve(rows, { ...W, spray: 0.8 }, OPTS));
  assert.ok(missing.sd > all.sd, `${missing.sd} > ${all.sd}`);
});

test('sıradaki sens: sınırlar içinde, son denenenden farklı, kötü bölgeden uzak', () => {
  const curve = fitCurve(makeRows(SPREAD.slice(0, 5), { opt: 0.3, curv: 1.2 }), W, OPTS);
  const x = nextSens(curve, { scenarios: ['flick', 'smooth'], dur: 30, t: 1 }, { avoid: [0.3], minGap: 0.06 });
  assert.ok(x >= -0.9 && x <= 0.9);
  assert.ok(Math.abs(x - 0.3) >= 0.06);
  const best = curvePeak(curve);
  assert.ok(1.2 * (x - best) ** 2 < 0.35, `çok kötü sens seçildi: ${x}`);
});

test('uç durum: tek senaryo, aynı puanlar, ağırlıksız senaryo', () => {
  const same = SPREAD.map((x, i) => ({ x, s: 'flick', y: 1, t: i / 8, block: i }));
  const d = decide(fitCurve(same, W, OPTS));
  assert.ok([d.x, d.lo, d.hi, d.gain, d.regret].every(Number.isFinite));
  assert.equal(fitCurve([{ ...same[0], s: 'yok' }, same[1], same[2]], W, OPTS), null);
  assert.equal(fitCurve(same.slice(0, 2), W, OPTS), null);
});

test('sonuç tamamen netse sıradaki sens aralığın ucuna kaçmaz', () => {
  const xs = Array.from({ length: 40 }, (_, i) => SPREAD[i % SPREAD.length]);
  const curve = fitCurve(makeRows(xs, { opt: 0.2, curv: 4, noise: 0.002 }), W, OPTS);
  const x = nextSens(curve, { scenarios: ['flick', 'smooth'], dur: 30, t: 1 });
  assert.ok(Math.abs(x - 0.2) < 0.4, `${x}`);
});
