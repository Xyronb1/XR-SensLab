// Doğrulama: her sanal oyuncu için "gerçek en iyi sens"i kaba kuvvetle bulur,
// ardından gerçek test oturumunun (kısa/orta/uzun) önerisini bununla karşılaştırır.
// Çalıştırma: node test/sim/validate.mjs [--quick]
import { makeHeadlessEngine, SimPlayer, playRun, runSession } from './headless.mjs';
import { GAME_WEIGHTS } from '../../src/js/protocol.js';
import { GAMES } from '../../src/js/games.js';
import { wls } from '../../src/js/analysis.js';
import { pathToFileURL } from 'node:url';

const QUICK = process.argv.includes('--quick');
const GAME = process.env.SIM_GAME || 'cs2';
const YAW = GAMES[GAME].yaw;
const W = GAME_WEIGHTS[GAME];
const IDS = Object.keys(W);
const BASES = (process.env.SIM_BASES || (GAME === 'cs2' ? '2.6,1.3,0.65' : '')).split(',').map(Number).filter(Boolean);

/** Kaba kuvvet: sabit yorgunluk, çok tekrar, ızgara üzerinde ağırlıklı standart log-skor. */
export function groundTruth(baseSens, reps = QUICK ? 4 : 10) {
  const habit = YAW * baseSens;
  const grid = [];
  for (let x = Math.log(0.35); x <= Math.log(2.9) + 1e-9; x += 0.1) grid.push(Math.exp(x));
  const ys = {}; // ys[id][gi] = log skorlar
  for (const id of IDS) {
    ys[id] = grid.map((m, gi) => {
      const out = [];
      for (let r = 0; r < reps; r++) {
        const e = makeHeadlessEngine();
        e.setSensitivity(habit * m, habit * m);
        const pl = new SimPlayer({ dpi: 800, habitDeg: habit, seed: 1000 + gi * 97 + r * 7919 + id.length });
        const res = playRun(e, pl, id, { game: GAME, duration: 38, seed: 50000 + r * 131 + gi * 17, mult: m });
        out.push(res.valid && res.score > 0 ? Math.log(res.score) : Math.log(1e-3));
      }
      return out;
    });
  }
  // Senaryo başına gürültü SD (aynı çarpan içi) ile standartlaştır, ağırlıklı topla
  const U = grid.map(() => 0);
  const Lw = grid.map(() => 0); // ağırlıklı ortalama log-skor (ham, yüzde kayıp için)
  const wSum = IDS.reduce((s, id) => s + W[id], 0);
  for (const id of IDS) {
    let ss = 0;
    let n = 0;
    const means = ys[id].map((a) => a.reduce((s, v) => s + v, 0) / a.length);
    ys[id].forEach((a, gi) => a.forEach((v) => { ss += (v - means[gi]) ** 2; n++; }));
    const sd = Math.sqrt(ss / Math.max(1, n - grid.length)) || 1;
    means.forEach((mu, gi) => {
      U[gi] += (W[id] * mu) / sd;
      Lw[gi] += (W[id] * mu) / wSum;
    });
  }
  // Tepe çevresinde (±0.35 ln) kuadratik oturt
  let gi = U.indexOf(Math.max(...U));
  const rows = [];
  grid.forEach((m, k) => {
    const x = Math.log(m);
    if (Math.abs(x - Math.log(grid[gi])) <= 0.36) rows.push({ f: [1, x, x * x], y: U[k], w: 1 });
  });
  const f = wls(rows);
  let xOpt = Math.log(grid[gi]);
  if (f && f.beta[2] < 0) xOpt = -f.beta[1] / (2 * f.beta[2]);
  // Rahat bölge: tepe değerinin 0.1 standart birimi içinde kalan çarpanlar (genişliği bilgi için)
  // 3 noktalı yumuşatma + log-uzayda doğrusal ara değer
  const Ls = Lw.map((v, k) => (Lw[Math.max(0, k - 1)] + v + Lw[Math.min(Lw.length - 1, k + 1)]) / 3);
  const at = (m) => {
    const x = Math.log(m);
    const xs = grid.map(Math.log);
    if (x <= xs[0]) return Ls[0];
    for (let k = 1; k < xs.length; k++) if (x <= xs[k]) return Ls[k - 1] + ((Ls[k] - Ls[k - 1]) * (x - xs[k - 1])) / (xs[k] - xs[k - 1]);
    return Ls[Ls.length - 1];
  };
  const loss = (m) => 1 - Math.exp(at(m) - at(Math.exp(xOpt)));
  return { mult: Math.exp(xOpt), grid, U, loss };
}

async function main() {
  const lengths = QUICK ? ['quick', 'short'] : (process.env.SIM_LENGTHS || 'quick,short,medium,long').split(',');
  const seeds = QUICK ? [1, 2] : [1, 2, 3, 4, 5, 6];
  const summary = [];
  for (const base of BASES) {
    const t0 = Date.now();
    const gt = groundTruth(base);
    console.log(`\n=== ${GAME} sens ${base}  gerçek en iyi çarpan = ${gt.mult.toFixed(3)} (sens ${(base * gt.mult).toFixed(3)})  [${((Date.now() - t0) / 1000).toFixed(1)} s]`);
    const curve = gt.grid.map((m, k) => `${m.toFixed(2)}:${gt.U[k].toFixed(2)}`).join(' ');
    console.log('   eğri', curve);
    for (const L of lengths) {
      const errs = [];
      const losses = [];
      const lines = [];
      for (const seed of seeds) {
        const { out } = await runSession({ game: GAME, lengthId: L, baseSens: base, seed: seed * 1009 + Math.round(base * 100), yaw: YAW });
        const r = out.res;
        if (!r.ok) {
          lines.push(`seed ${seed}: SONUÇ YOK (${r.reason})`);
          continue;
        }
        const err = Math.log(r.multFinal / gt.mult);
        errs.push(err);
        losses.push(gt.loss(r.multFinal));
        const inCi = gt.mult >= r.ci80[0] && gt.mult <= r.ci80[1];
        lines.push(`seed ${seed}: öneri ${r.multFinal.toFixed(3)} hata ${(err * 100).toFixed(1).padStart(6)}%  kayıp ${(gt.loss(r.multFinal) * 100).toFixed(1)}%  perf ${r.perf.mult.toFixed(3)}  bias ${r.bias?.mult ? r.bias.mult.toFixed(3) : '—'}  ci80 [${r.ci80[0].toFixed(2)}, ${r.ci80[1].toFixed(2)}] ${inCi ? 'içinde' : 'DIŞINDA'}  güven ${r.confidence}`);
      }
      const mean = errs.reduce((s, v) => s + v, 0) / (errs.length || 1);
      const rmse = Math.sqrt(errs.reduce((s, v) => s + v * v, 0) / (errs.length || 1));
      console.log(`  -- ${L}: ortalama sapma ${(mean * 100).toFixed(1)}%  RMSE ${(rmse * 100).toFixed(1)}%`);
      for (const l of lines) console.log('     ' + l);
      const lossMean = losses.reduce((s, v) => s + v, 0) / (losses.length || 1);
      const lossMax = Math.max(...losses);
      summary.push({ base, L, mean, rmse, truth: gt.mult, lossMean, lossMax, curLoss: gt.loss(1) });
    }
  }
  console.log('\nÖZET');
  for (const s of summary) console.log(`  sens ${s.base} ${s.L.padEnd(6)} gerçek ${s.truth.toFixed(3)}  sapma ${(s.mean * 100).toFixed(1)}%  RMSE ${(s.rmse * 100).toFixed(1)}%  perf kaybı ort ${(s.lossMean * 100).toFixed(1)}% en kötü ${(s.lossMax * 100).toFixed(1)}%  (mevcut sensle kayıp ${(s.curLoss * 100).toFixed(1)}%)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
