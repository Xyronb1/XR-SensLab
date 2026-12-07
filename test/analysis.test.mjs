// Analiz motoru testleri: sentetik oyuncu verisiyle bilinen doğru sonucun
// geri bulunup bulunmadığı kontrol edilir.  Çalıştır: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeClickTrial, analyzeTrack, analyzeRun, analyzeSession, buildInsights } from '../src/js/analysis.js';
import { buildPlan, refineMults, validateMults, estimateDuration, countRuns, GAME_WEIGHTS, SCENARIO_META } from '../src/js/protocol.js';
import { convertSens, roundSens, formatSens, countsPer360 } from '../src/js/games.js';
import { makeRng } from '../src/js/util.js';

// Minimum-jerk profili (insan balistik hareketine yakın)
const mj = (s) => 10 * s ** 3 - 15 * s ** 4 + 6 * s ** 5;

/** Başlangıçtan hedefe: tepki -> ilk hamle (gain*D) -> düzeltme -> tık. */
function synthFlick({ D, r, gain, rt = 0.18, t1 = 0.2, t2 = 0.14, hz = 240, angle = 0 }) {
  const path = [];
  const ux = Math.cos(angle);
  const uy = Math.sin(angle);
  const total = rt + t1 + 0.06 + t2;
  for (let t = 0; t <= total + 1e-9; t += 1 / hz) {
    let a;
    if (t < rt) a = 0;
    else if (t < rt + t1) a = gain * D * mj((t - rt) / t1);
    else if (t < rt + t1 + 0.06) a = gain * D;
    else a = gain * D + (D - gain * D) * mj(Math.min(1, (t - rt - t1 - 0.06) / t2));
    path.push(t, a * ux, a * uy);
  }
  return { t0: 0, t1: total, timeout: false, misses: 0, r, start: [0, 0], target: [D * ux, D * uy], path };
}

test('flick: ilk hamle oranı ve overshoot/undershoot doğru ölçülür', () => {
  for (const g of [0.8, 0.95, 1.15]) {
    const a = analyzeClickTrial(synthFlick({ D: 30, r: 1, gain: g, angle: 0.4 }));
    assert.ok(a.valid, 'geçerli olmalı');
    assert.ok(Math.abs(a.ratio - g) < 0.04, `oran ${a.ratio} ~ ${g}`);
    assert.equal(a.overshoot, g * 30 > 31);
    assert.equal(a.undershoot, g * 30 < 29);
    assert.ok(Math.abs(a.rt - 0.18) < 0.04, `tepki ${a.rt}`);
  }
  const small = analyzeClickTrial(synthFlick({ D: 2, r: 1, gain: 1 }));
  assert.equal(small.valid, false, 'çok yakın hedef balistik analize girmez');
});

test('takip: gecikme (ms) ve hız kazancı doğru ölçülür', () => {
  const rng = makeRng(7);
  // ADAD benzeri: parça parça sabit hız, yumuşak geçişler
  const segs = [];
  let t = 0;
  while (t < 30) {
    const d = rng.range(0.4, 1.0);
    segs.push({ t0: t, t1: t + d, v: rng.sign() * rng.range(20, 40) });
    t += d;
  }
  const vel = (tt) => {
    const s = segs.find((x) => tt >= x.t0 && tt < x.t1) || segs[segs.length - 1];
    return s.v;
  };
  const dt = 1 / 500;
  const pos = [0];
  for (let i = 1; i < 30 / dt; i++) pos.push(pos[i - 1] + vel(i * dt) * dt);
  const at = (tt) => pos[Math.max(0, Math.min(pos.length - 1, Math.round(tt / dt)))];
  for (const delay of [0.06, 0.12]) {
    const tr = { t: [], cy: [], cp: [], ty: [], tp: [], r: [] };
    for (let tt = 0; tt < 29.9; tt += 1 / 144) {
      tr.t.push(tt);
      tr.ty.push(at(tt));
      tr.tp.push(5);
      tr.cy.push(at(tt - delay));
      tr.cp.push(5);
      tr.r.push(0.8);
    }
    const res = analyzeTrack(tr, 3);
    assert.ok(res.valid);
    assert.ok(Math.abs(res.leadMs + delay * 1000) < 15, `lead ${res.leadMs} ~ ${-delay * 1000}`);
    assert.ok(Math.abs(res.gain - 1) < 0.12, `gain ${res.gain}`);
  }
});

test('takip: pitch değişirken yapay yatay hız oluşmaz (gain ~1)', () => {
  const tr = { t: [], cy: [], cp: [], ty: [], tp: [], r: [] };
  for (let t = 0; t < 20; t += 1 / 200) {
    const yaw = 30 + 15 * Math.sin(2 * Math.PI * 0.35 * t);
    const pitch = 10 + 8 * Math.sin(2 * Math.PI * 0.5 * t);
    tr.t.push(t);
    tr.ty.push(yaw);
    tr.tp.push(pitch);
    tr.cy.push(yaw);
    tr.cp.push(pitch);
    tr.r.push(1);
  }
  const res = analyzeTrack(tr, 2);
  assert.ok(Math.abs(res.gain - 1) < 0.03, `gain ${res.gain}`);
  assert.ok(Math.abs(res.leadMs) < 5, `lead ${res.leadMs}`);
  assert.equal(res.onFrac, 1);
});

/**
 * Sentetik oyuncu: her senaryonun log-puanı sens çarpanına göre parabol,
 * zamanla ısınma ve gürültü. Gerçek optimum biliniyor -> geri bulunmalı.
 */
function simulateSession({ gameId, lengthId, optMult, seed, noise = 0.08, curv = 0.9, learn = 0.15, scenarioOpt = {} }) {
  const plan = buildPlan(gameId, lengthId, seed);
  const rng = makeRng(seed * 7 + 1);
  const results = [];
  let order = 0;
  const totalRuns = countRuns(plan);
  let refine = null;
  let valid = null;
  const biasNeutral = optMult * 0.97;
  const runBlock = (st, mult) => {
    for (const s of st.scenarios) {
      const tNorm = order / totalRuns;
      const opt = scenarioOpt[s] ?? optMult;
      const x = Math.log(mult);
      const base = Math.log(10);
      const logScore = base - curv * (x - Math.log(opt)) ** 2 + learn * tNorm + noise * rng.normal();
      const bias = (x - Math.log(biasNeutral)) * 4 + 0.6 * rng.normal();
      results.push({
        id: `r${order}`,
        scenario: s,
        kind: SCENARIO_META[s].kind,
        mult,
        phase: st.phase,
        order,
        tNorm,
        score: Math.exp(logScore),
        valid: true,
        bias,
        metrics: { overRate: 0.2, underRate: 0.2, ratio: 0.95, leadMs: -60, gain: 0.95 },
      });
      order++;
    }
  };
  for (const st of plan.steps) {
    if (st.type !== 'block') continue;
    let mult = st.mult;
    if (st.multRef?.kind === 'refine') {
      if (!refine) {
        const interim = analyzeSession(results, GAME_WEIGHTS[gameId], { bootstrap: 150, seed });
        refine = refineMults(lengthId, interim.ok ? interim.multFinal : 1);
      }
      mult = refine[st.multRef.i];
    } else if (st.multRef?.kind === 'validate') {
      if (!valid) {
        const interim = analyzeSession(results, GAME_WEIGHTS[gameId], { bootstrap: 150, seed });
        valid = validateMults(interim.ok ? interim.multFinal : 1);
      }
      mult = valid[st.multRef.i];
    }
    runBlock(st, mult);
  }
  return { results, plan };
}

test('oturum: bilinen optimum geri bulunur (orta test, farklı optimumlar)', () => {
  for (const opt of [0.78, 1.0, 1.3]) {
    const errs = [];
    for (let seed = 1; seed <= 12; seed++) {
      const { results } = simulateSession({ gameId: 'valorant', lengthId: 'medium', optMult: opt, seed });
      const res = analyzeSession(results, GAME_WEIGHTS.valorant, { bootstrap: 200, seed });
      assert.ok(res.ok, res.reason);
      errs.push(Math.log(res.multFinal / opt));
    }
    const meanErr = errs.reduce((a, b) => a + b, 0) / errs.length;
    const maxErr = Math.max(...errs.map(Math.abs));
    assert.ok(Math.abs(meanErr) < 0.05, `opt ${opt}: ortalama hata ${(meanErr * 100).toFixed(1)}%`);
    assert.ok(maxErr < 0.14, `opt ${opt}: en kötü hata ${(maxErr * 100).toFixed(1)}%`);
  }
});

test('oturum: kısa ve uzun testler de doğru bölgeyi bulur, uzun daha dar aralık verir', () => {
  const widths = {};
  for (const len of ['short', 'long']) {
    const ws = [];
    for (let seed = 21; seed <= 28; seed++) {
      const { results } = simulateSession({ gameId: 'cs2', lengthId: len, optMult: 1.15, seed });
      const res = analyzeSession(results, GAME_WEIGHTS.cs2, { bootstrap: 200, seed });
      assert.ok(res.ok);
      assert.ok(Math.abs(Math.log(res.multFinal / 1.15)) < 0.16, `${len}: ${res.multFinal}`);
      ws.push(Math.log(res.ci80[1] / res.ci80[0]));
    }
    widths[len] = ws.reduce((a, b) => a + b) / ws.length;
  }
  assert.ok(widths.long < widths.short, `uzun ${widths.long} < kısa ${widths.short}`);
});

test('oturum: aralık dışı optimumda sonuç doğru yöne gider', () => {
  const { results } = simulateSession({ gameId: 'apex', lengthId: 'medium', optMult: 1.9, seed: 5 });
  const res = analyzeSession(results, GAME_WEIGHTS.apex, { bootstrap: 200, seed: 5 });
  assert.ok(res.ok);
  assert.ok(res.multFinal > 1.45, `yüksek optimuma yönelmeli: ${res.multFinal}`);
});

test('oturum: veri yetersizse açık hata mesajı verir', () => {
  const res = analyzeSession([], GAME_WEIGHTS.cs2);
  assert.equal(res.ok, false);
  assert.ok(res.reason.length > 0);
});

test('yorumlar üretilir', () => {
  const { results } = simulateSession({ gameId: 'fortnite', lengthId: 'short', optMult: 1.2, seed: 3 });
  const res = analyzeSession(results, GAME_WEIGHTS.fortnite, { bootstrap: 100 });
  const ins = buildInsights(res);
  assert.ok(ins.length >= 2);
});

test('plan süreleri hedeflenen aralıklarda', () => {
  const durs = {};
  for (const len of ['short', 'medium', 'long']) {
    durs[len] = estimateDuration(buildPlan('cs2', len, 1)) / 60;
  }
  assert.ok(durs.short >= 26 && durs.short <= 34, `kısa ${durs.short}`);
  assert.ok(durs.medium >= 43 && durs.medium <= 52, `orta ${durs.medium}`);
  assert.ok(durs.long >= 60 && durs.long <= 90, `uzun ${durs.long}`);
});

test('oyun dönüşümleri (aynı DPI, birebir cm/360)', () => {
  assert.ok(Math.abs(convertSens('cs2', 1.0, 'valorant') - 0.3143) < 0.001);
  assert.ok(Math.abs(convertSens('valorant', 0.4, 'fortnite') - 5.04) < 0.01);
  assert.ok(Math.abs(convertSens('apex', 2.0, 'cs2') - 2.0) < 1e-9);
  assert.equal(roundSens('valorant', 0.35249), 0.352);
  assert.equal(formatSens('fortnite', 6.44), '6.4%');
  // CS2 1.0 @ 800 DPI = 20454.5 count/360 = 25.57 inç = 64.9 cm
  assert.ok(Math.abs((countsPer360('cs2', 1) / 800) * 2.54 - 51.95) < 0.05);
});

test('analyzeRun: tıklama koşusu puan ve metrik üretir', () => {
  const trials = [];
  let t = 0;
  for (let i = 0; i < 20; i++) {
    const tr = synthFlick({ D: 20 + (i % 5) * 5, r: 1.2, gain: 0.95, angle: i });
    const off = t;
    tr.t0 += off;
    tr.t1 += off;
    for (let k = 0; k < tr.path.length; k += 3) tr.path[k] += off;
    t = tr.t1 + 0.05;
    trials.push(tr);
  }
  const r = analyzeRun({ id: 'x', scenario: 'flick', mult: 1, phase: 'sweep', trials, warmupTrials: 3 });
  assert.ok(r.valid);
  assert.ok(r.score > 0);
  assert.ok(Math.abs(r.metrics.ratio - 0.95) < 0.04);
  assert.ok(Math.abs(r.bias) < 0.6, `bias ${r.bias}`);
});

test('oturum: eğri düzse "net fark yok" denir, belirgin optimumda denmez', () => {
  let flatKeep = 0;
  let peakKeep = 0;
  for (let seed = 1; seed <= 10; seed++) {
    const flat = simulateSession({ gameId: 'cs2', lengthId: 'quick', optMult: 1.0, seed, curv: 0.02 });
    const rf = analyzeSession(flat.results, GAME_WEIGHTS.cs2, { bootstrap: 150, seed });
    if (rf.keep) flatKeep++;
    const peak = simulateSession({ gameId: 'cs2', lengthId: 'quick', optMult: 1.5, seed });
    const rp = analyzeSession(peak.results, GAME_WEIGHTS.cs2, { bootstrap: 150, seed });
    if (rp.keep) peakKeep++;
    assert.ok(Number.isFinite(rp.gainZ));
  }
  assert.ok(flatKeep >= 7, `düz eğride net fark yok: ${flatKeep}/10`);
  assert.equal(peakKeep, 0, 'mevcut sensten belirgin farklı optimumda "kal" denmemeli');
});
