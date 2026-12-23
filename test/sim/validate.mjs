// Doğrulama: her sanal oyuncu için gerçek en iyi sensi kaba kuvvetle bulur, ardından gerçek
// test oturumunun önerisini bununla karşılaştırır. "En iyi" = oyun ağırlıklı ortalama
// log-puanın en yüksek olduğu sens (0.01 ln ~ %1 performans).
//
// Çalıştırma: npm run validate [-- --quick]
// Ortam: SIM_GAME (cs2|valorant|apex|fortnite|all), SIM_BASES (0.8,0.4,...), SIM_LENGTHS, SIM_SEEDS
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import { pathToFileURL } from 'node:url';
import { makeHeadlessEngine, SimPlayer, PROFILES, playRun, runSession } from './headless.mjs';
import { GAME_WEIGHTS } from '../../src/js/protocol.js';
import { GAMES } from '../../src/js/games.js';
import { wls } from '../../src/js/analysis.js';

const DEFAULT_BASES = { cs2: [2.6, 1.3, 0.65], valorant: [0.8, 0.4, 0.2], apex: [3, 1.5, 0.75], fortnite: [15, 7.5, 3.8] };
const STEP = 0.1;
const GRID = Array.from({ length: 23 }, (_, i) => -1.1 + i * STEP); // ln(sens çarpanı)

/** Izgara üzerinde çok tekrar oynatıp ağırlıklı performans eğrisini ve tepesini çıkarır. */
export function groundTruth(baseSens, { game = 'cs2', profile = {}, reps = 6 } = {}) {
  const habit = GAMES[game].yaw * baseSens;
  const W = GAME_WEIGHTS[game];
  const raw = GRID.map((x, gi) => {
    const mult = Math.exp(x);
    let sum = 0;
    for (const id of Object.keys(W)) {
      for (let r = 0; r < reps; r++) {
        const e = makeHeadlessEngine();
        e.setSensitivity(habit * mult, habit * mult);
        const pl = new SimPlayer({ ...profile, dpi: 800, habitDeg: habit, seed: 1000 + gi * 97 + r * 7919 + id.length });
        const res = playRun(e, pl, id, { game, duration: 36, seed: 50000 + r * 131 + gi * 17, mult });
        sum += (W[id] * (res.valid && res.score > 0 ? Math.log(res.score) : -6)) / reps;
      }
    }
    return sum;
  });
  // Ölçüm gürültüsünü bastırmak için dar Gauss yumuşatması
  const smooth = raw.map((_, i) => {
    let s = 0;
    let w = 0;
    raw.forEach((v, k) => {
      const q = Math.exp(-0.5 * ((k - i) / 1.2) ** 2);
      s += q * v;
      w += q;
    });
    return s / w;
  });
  const top = smooth.indexOf(Math.max(...smooth));
  const rows = GRID.flatMap((x, k) => (Math.abs(x - GRID[top]) < 0.31 ? [{ f: [1, x, x * x], y: smooth[k], w: 1 }] : []));
  const { beta } = wls(rows);
  const x = beta[2] < 0 ? Math.max(GRID[0], Math.min(GRID.at(-1), -beta[1] / (2 * beta[2]))) : GRID[top];
  const at = (v) => {
    const t = Math.max(0, Math.min(GRID.length - 1.0001, (v - GRID[0]) / STEP));
    const i = Math.floor(t);
    return smooth[i] + (smooth[i + 1] - smooth[i]) * (t - i);
  };
  return { mult: Math.exp(x), loss: (m) => Math.max(0, 1 - Math.exp(at(Math.log(m)) - at(x))) };
}

/** Bir sanal oyuncu: gerçek optimum + istenen uzunluklarda test oturumları. */
async function evaluatePlayer({ game, base, profile, lengths, seeds }) {
  const gt = groundTruth(base, { game, profile: PROFILES[profile] });
  const rows = [];
  for (const lengthId of lengths) {
    for (let seed = 1; seed <= seeds; seed++) {
      const { out } = await runSession({ game, lengthId, baseSens: base, seed: seed * 1009 + Math.round(base * 100), yaw: GAMES[game].yaw, profile: PROFILES[profile] });
      const r = out.res;
      rows.push(r.ok ? {
        lengthId,
        ok: true,
        err: Math.log(r.multFinal / gt.mult),
        loss: gt.loss(r.multFinal),
        inCi: gt.mult >= r.ci80[0] && gt.mult <= r.ci80[1],
        runs: r.nRuns,
      } : { lengthId, ok: false });
    }
  }
  return { game, base, profile, truth: gt.mult, curLoss: gt.loss(1), rows };
}

const pct = (v, d = 1) => `${(v * 100).toFixed(d)}%`;

function summarize(name, rows) {
  const ok = rows.filter((r) => r.ok);
  if (!ok.length) return `${name}: sonuç yok`;
  const avg = (f) => ok.reduce((s, r) => s + f(r), 0) / ok.length;
  return `${name.padEnd(18)} RMSE ${pct(Math.sqrt(avg((r) => r.err ** 2)))}  sapma ${pct(avg((r) => r.err))}  kayıp ort ${pct(avg((r) => r.loss), 2)} en kötü ${pct(Math.max(...ok.map((r) => r.loss)))}  CI80 ${ok.filter((r) => r.inCi).length}/${ok.length}  koşu ${avg((r) => r.runs).toFixed(0)}${ok.length < rows.length ? `  SONUÇSUZ ${rows.length - ok.length}` : ''}`;
}

async function main() {
  const quick = process.argv.includes('--quick');
  const games = !process.env.SIM_GAME || process.env.SIM_GAME === 'all' ? Object.keys(DEFAULT_BASES) : [process.env.SIM_GAME];
  const lengths = (process.env.SIM_LENGTHS || (quick ? 'quick,medium' : 'quick,short,medium,long')).split(',');
  const seeds = Number(process.env.SIM_SEEDS) || (quick ? 1 : 3);
  const jobs = games.flatMap((game) => {
    const bases = process.env.SIM_BASES ? process.env.SIM_BASES.split(',').map(Number) : DEFAULT_BASES[game];
    return bases.flatMap((base) => Object.keys(PROFILES).map((profile) => ({ game, base, profile, lengths, seeds })));
  });
  const results = [];
  let next = 0;
  const workers = Math.min(jobs.length, Math.max(1, Math.floor(availableParallelism() / 2)));
  await Promise.all(Array.from({ length: workers }, () => new Promise((resolve, reject) => {
    const w = new Worker(new URL(import.meta.url));
    w.on('error', reject);
    const feed = () => {
      if (next < jobs.length) return w.postMessage(jobs[next++]);
      w.terminate();
      return resolve();
    };
    w.on('message', (m) => {
      results.push(m);
      feed();
    });
    feed();
  })));

  for (const game of games) {
    console.log(`\n=== ${game}`);
    const mine = results.filter((r) => r.game === game).sort((a, b) => b.base - a.base || a.profile.localeCompare(b.profile));
    for (const p of mine) console.log(`  sens ${String(p.base).padEnd(5)} ${p.profile.padEnd(8)} gerçek en iyi ${p.truth.toFixed(2)}x  (mevcut sensle kayıp ${pct(p.curLoss)})`);
    for (const l of lengths) console.log(`  ${summarize(l, mine.flatMap((p) => p.rows.filter((r) => r.lengthId === l)))}`);
  }
  console.log('\nTOPLAM');
  for (const l of lengths) console.log(`  ${summarize(l, results.flatMap((p) => p.rows.filter((r) => r.lengthId === l)))}`);
}

if (!isMainThread) {
  parentPort.on('message', async (job) => parentPort.postMessage(await evaluatePlayer(job)));
} else if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
