// XR SensLab analiz motoru.
//
// Yöntem özeti
// 1) Her koşu (run) kendi senaryosunun performans puanını üretir:
//    - Tıklama senaryoları: ISO 9241-9 / Fitts throughput (bit/s) x isabet^1.5
//    - Takip senaryoları: hedefte kalma oranı + yumuşak yakınlık puanı
//    - Spray transfer: saniye başına öldürme x isabet^1.5
// 2) Her koşu ayrıca bir "his sapması" (bias) üretir:
//    - Flick'lerde ilk balistik hamlenin hedefe oranı (primary submovement ratio)
//      ve overshoot / undershoot oranları
//    - Takipte hız kazancı (crosshair hızı / hedef hızı) ve önde/geride kalma (ms)
//    Pozitif bias = "sens hızlı geliyor" (hedefi geçiyor / önden gidiyor).
// 3) Oturum analizi: puanların logaritması, oyun ağırlıklarıyla ortak bir performans eğrisine
//    (Bayesçi Gauss süreci, bkz. estimator.js) oturtulur. Isınma/yorulma, blok etkisi ve
//    aykırı koşular aynı modelde ayıklanır. Öneri eğrinin tepesidir; güven aralığı, eğrinin
//    olası şekillerinden çekilen örneklerin tepe noktalarından gelir. Bias nötr noktası
//    sadece teşhis içindir.

import { wrapDeg, mean, median, clamp } from './util.js';
import { fitCurve, decide, gridIndex, nextSens, curvePeak } from './estimator.js';

export const IDEAL_PRIMARY_RATIO = 0.95;
const DEG = Math.PI / 180;

export const SCENARIO_KIND = {
  flick: 'click',
  micro: 'click',
  wide: 'click',
  switch: 'click',
  headtrack: 'track',
  smooth: 'track',
  spray: 'spray',
};

// ---------------------------------------------------------------------------
// Düşük seviye: yörünge yeniden örnekleme
// ---------------------------------------------------------------------------

/** Düz [t, yaw, pitch, ...] dizisini sabit adımlı (dt) diziye çevirir. */
export function resamplePath(flat, dt) {
  const n = Math.floor(flat.length / 3);
  if (n < 2) return null;
  const t0 = flat[0];
  const t1 = flat[(n - 1) * 3];
  if (!(t1 > t0)) return null;
  const m = Math.floor((t1 - t0) / dt) + 1;
  const ts = new Float64Array(m);
  const ys = new Float64Array(m);
  const ps = new Float64Array(m);
  let j = 0;
  for (let i = 0; i < m; i++) {
    const t = t0 + i * dt;
    while (j < n - 2 && flat[(j + 1) * 3] < t) j++;
    const ta = flat[j * 3];
    const tb = flat[(j + 1) * 3];
    const f = tb > ta ? clamp((t - ta) / (tb - ta), 0, 1) : 0;
    ts[i] = t;
    ys[i] = flat[j * 3 + 1] + (flat[(j + 1) * 3 + 1] - flat[j * 3 + 1]) * f;
    ps[i] = flat[j * 3 + 2] + (flat[(j + 1) * 3 + 2] - flat[j * 3 + 2]) * f;
  }
  return { ts, ys, ps, dt };
}

/** Merkezli hareketli ortalama. */
function smooth(arr, half) {
  const n = arr.length;
  const out = new Float64Array(n);
  let s = 0;
  let c = 0;
  let lo = 0;
  let hi = -1;
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - half);
    const b = Math.min(n - 1, i + half);
    while (hi < b) {
      hi++;
      s += arr[hi];
      c++;
    }
    while (lo < a) {
      s -= arr[lo];
      lo++;
      c--;
    }
    out[i] = s / c;
  }
  return out;
}

function derivative(arr, dt) {
  const n = arr.length;
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1);
    const b = Math.min(n - 1, i + 1);
    out[i] = b > a ? (arr[b] - arr[a]) / ((b - a) * dt) : 0;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Tek flick / transfer denemesi
// ---------------------------------------------------------------------------

/**
 * Bir tıklama denemesini çözümler.
 * trial: { t0, t1, timeout, misses, r, start:[yaw,pitch], target:[yaw,pitch], path:[t,y,p,...] }
 */
export function analyzeClickTrial(trial) {
  const r = Math.max(1e-3, Number(trial.r) || 0);
  const [sy, sp] = trial.start;
  const [ty, tp] = trial.target;
  const cosP = Math.cos(((sp + tp) / 2) * DEG);
  const dx = wrapDeg(ty - sy) * cosP;
  const dy = tp - sp;
  const D = Math.hypot(dx, dy);
  const hit = !trial.timeout && trial.t1 != null;
  const res = {
    D,
    r,
    hit,
    misses: trial.misses || 0,
    mt: hit ? trial.t1 - trial.t0 : null,
    id: Math.log2(D / (2 * r) + 1),
    valid: false,
    ratio: null,
    overshoot: false,
    undershoot: false,
    overshootDeg: 0,
    corrections: 0,
    rt: null,
    peakSpeed: 0,
  };
  // Hedef zaten nişangahın içindeyse ya da çok yakınsa balistik analiz anlamsız.
  if (!hit || D < 2.5 * r || !trial.path || trial.path.length < 18) return res;

  const rs = resamplePath(trial.path, 0.002);
  if (!rs || rs.ts.length < 12) return res;
  const ux = dx / D;
  const uy = dy / D;
  const n = rs.ts.length;
  const along = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const ex = (rs.ys[i] - sy) * cosP; // yaw sarılmaz: 180°'yi aşan flick katlanmasın
    const ey = rs.ps[i] - sp;
    along[i] = ex * ux + ey * uy;
  }
  const sm = smooth(along, 5); // ~22 ms pencere
  const v = smooth(derivative(sm, rs.dt), 3);

  let peak = 0;
  let peakI = 0;
  for (let i = 0; i < n; i++) {
    if (v[i] > peak) {
      peak = v[i];
      peakI = i;
    }
  }
  if (peak < 20) return res; // gerçek bir balistik hareket yok
  res.peakSpeed = peak;

  // Hareket başlangıcı (tepki süresi)
  const onsetThr = Math.max(12, 0.08 * peak);
  let onset = peakI;
  while (onset > 0 && v[onset - 1] > onsetThr) onset--;
  res.rt = rs.ts[onset] - trial.t0;

  // İlk balistik hamlenin bitişi: tepeden sonra hız %12'nin altına düştüğü
  // veya yön değiştirdiği ilk an.
  const endThr = 0.12 * peak;
  let end = peakI;
  while (end < n - 1 && v[end] > endThr) end++;
  res.ratio = sm[end] / D;

  let maxAlong = -Infinity;
  for (let i = 0; i < n; i++) if (sm[i] > maxAlong) maxAlong = sm[i];
  res.overshootDeg = Math.max(0, maxAlong - D);
  res.overshoot = maxAlong > D + r;
  res.undershoot = !res.overshoot && sm[end] < D - r;

  // Düzeltme hamleleri: ilk hamleden sonraki hız tepeleri (her iki yönde)
  const corrThr = Math.max(10, 0.15 * peak);
  let inPeak = false;
  for (let i = end + 1; i < n; i++) {
    const a = Math.abs(v[i]);
    if (!inPeak && a > corrThr) {
      res.corrections++;
      inPeak = true;
    } else if (inPeak && a < corrThr * 0.5) {
      inPeak = false;
    }
  }
  res.valid = true;
  return res;
}

// ---------------------------------------------------------------------------
// Takip analizi
// ---------------------------------------------------------------------------

/**
 * track: { t:[], cy:[], cp:[], ty:[], tp:[], r:[] }  (kare başı örnekler)
 * warmupSec: baştan atılacak adaptasyon süresi
 */
export function analyzeTrack(track, warmupSec = 3) {
  const out = {
    onFrac: 0,
    soft: 0,
    rmsErr: NaN,
    leadMs: NaN,
    gain: NaN,
    jitter: NaN,
    meanSpeed: NaN,
    seconds: 0,
    valid: false,
  };
  const N = track.t.length;
  if (N < 20) return out;
  const tStart = track.t[0] + warmupSec;
  const tEnd = track.t[N - 1];
  if (tEnd - tStart < 2) return out;

  const dt = 1 / 240;
  const m = Math.floor((tEnd - tStart) / dt);
  const ex = new Float64Array(m);
  const ey = new Float64Array(m);
  const cx = new Float64Array(m);
  const cyv = new Float64Array(m);
  const tx = new Float64Array(m);
  const tyv = new Float64Array(m);
  const rr = new Float64Array(m);
  let j = 0;
  // İlk örneğin yaw'ını referans alıp sarılmış (unwrapped) koordinatlarda çalış.
  const y0 = track.cy[0];
  for (let i = 0; i < m; i++) {
    const t = tStart + i * dt;
    while (j < N - 2 && track.t[j + 1] < t) j++;
    const ta = track.t[j];
    const tb = track.t[j + 1];
    const f = tb > ta ? clamp((t - ta) / (tb - ta), 0, 1) : 0;
    const lerp = (arr) => arr[j] + (arr[j + 1] - arr[j]) * f;
    const cP = lerp(track.cp);
    const tP = lerp(track.tp);
    const cosP = Math.cos(tP * DEG);
    const cY = lerp(track.cy) - y0;
    const tYraw = track.ty[j] + wrapDeg(track.ty[j + 1] - track.ty[j]) * f;
    const tY = cY + wrapDeg(tYraw - y0 - cY);
    cx[i] = cY * cosP;
    cyv[i] = cP;
    tx[i] = tY * cosP;
    tyv[i] = tP;
    ex[i] = cx[i] - tx[i];
    ey[i] = cP - tP;
    rr[i] = lerp(track.r);
  }

  let on = 0;
  let soft = 0;
  let se = 0;
  for (let i = 0; i < m; i++) {
    const e = Math.hypot(ex[i], ey[i]);
    if (e <= rr[i]) on++;
    const q = e / (1.5 * rr[i]);
    soft += Math.exp(-0.5 * q * q);
    se += e * e;
  }
  out.onFrac = on / m;
  out.soft = soft / m;
  out.rmsErr = Math.sqrt(se / m);
  out.seconds = m * dt;

  // Hızlar (~50 ms yumuşatma)
  const H = 6;
  // Yatay hız: önce ham yaw türevi, sonra cos(pitch) ile ölçekle (çarpım kuralı
  // kaynaklı yapay hız oluşmasın).
  const rawTY = new Float64Array(m);
  const rawCY = new Float64Array(m);
  for (let i = 0; i < m; i++) {
    const c = Math.cos(tyv[i] * DEG);
    rawTY[i] = tx[i] / c;
    rawCY[i] = cx[i] / c;
  }
  const vtx = smooth(derivative(smooth(rawTY, H), dt), H);
  const vty = smooth(derivative(smooth(tyv, H), dt), H);
  const vcx = smooth(derivative(smooth(rawCY, H), dt), H);
  const vcy = smooth(derivative(smooth(cyv, H), dt), H);
  for (let i = 0; i < m; i++) {
    const c = Math.cos(tyv[i] * DEG);
    vtx[i] *= c;
    vcx[i] *= c;
  }

  // Kararlı bölgeler: hedef yeterince hızlı ve son yön dönüşünden >= 250 ms geçmiş
  const lag = Math.round(0.03 / dt);
  let lastRev = -Infinity;
  const leads = [];
  let sxy = 0;
  let sxx = 0;
  let speedSum = 0;
  let speedN = 0;
  for (let i = 0; i < m; i++) {
    const sp = Math.hypot(vtx[i], vty[i]);
    if (i >= lag) {
      const dot = vtx[i] * vtx[i - lag] + vty[i] * vty[i - lag];
      if (dot < 0 || sp < 4) lastRev = i;
    }
    if (sp < 6 || (i - lastRev) * dt < 0.25) continue;
    const ux = vtx[i] / sp;
    const uy = vty[i] / sp;
    const a = ex[i] * ux + ey[i] * uy; // + önde, - geride (derece)
    leads.push((a / sp) * 1000);
    const vAlong = vcx[i] * ux + vcy[i] * uy;
    sxy += vAlong * sp;
    sxx += sp * sp;
    speedSum += sp;
    speedN++;
  }
  if (leads.length > 60) {
    out.leadMs = median(leads);
    out.gain = sxy / sxx;
    out.meanSpeed = speedSum / speedN;
  }

  // Titreme: göreli hızın yüksek frekans bileşeni (150 ms üstü süzülür)
  const rx = new Float64Array(m);
  const ry = new Float64Array(m);
  for (let i = 0; i < m; i++) {
    rx[i] = vcx[i] - vtx[i];
    ry[i] = vcy[i] - vty[i];
  }
  const lx = smooth(rx, 18);
  const ly = smooth(ry, 18);
  let js = 0;
  for (let i = 0; i < m; i++) js += (rx[i] - lx[i]) ** 2 + (ry[i] - ly[i]) ** 2;
  out.jitter = Math.sqrt(js / m);
  out.valid = true;
  return out;
}

// ---------------------------------------------------------------------------
// Koşu (run) özeti
// ---------------------------------------------------------------------------

function summarizeClickTrials(trials, warmupTrials) {
  const used = trials.slice(warmupTrials);
  const analyzed = used.map(analyzeClickTrial);
  const hits = analyzed.filter((a) => a.hit);
  const misses = analyzed.reduce((s, a) => s + a.misses, 0);
  const timeouts = analyzed.filter((a) => !a.hit).length;
  const shots = hits.length + misses;
  const acc = shots + timeouts > 0 ? hits.length / (shots + timeouts) : 0;
  const idSum = hits.reduce((s, a) => s + a.id, 0);
  const mtSum = hits.reduce((s, a) => s + a.mt, 0);
  // Zaman aşımına uğrayan hedeflerde harcanan süre de toplam süreye eklenir.
  const timeoutTime = used.filter((t) => t.timeout).reduce((s, t) => s + Math.max(0, (t.tEnd ?? t.t0) - t.t0), 0);
  const tp = mtSum + timeoutTime > 0 ? idSum / (mtSum + timeoutTime) : 0;
  const valid = analyzed.filter((a) => a.valid);
  const ratios = valid.map((a) => a.ratio);
  return {
    analyzed,
    n: used.length,
    hits: hits.length,
    acc,
    tp,
    mtMs: hits.length ? median(hits.map((a) => a.mt)) * 1000 : NaN,
    rtMs: valid.length ? median(valid.map((a) => a.rt)) * 1000 : NaN,
    ratio: ratios.length ? median(ratios) : NaN,
    ratioTrim: ratios.length ? trimmedMean(ratios, 0.1) : NaN,
    overRate: valid.length ? valid.filter((a) => a.overshoot).length / valid.length : NaN,
    underRate: valid.length ? valid.filter((a) => a.undershoot).length / valid.length : NaN,
    corrections: valid.length ? mean(valid.map((a) => a.corrections)) : NaN,
    nValid: valid.length,
  };
}

/**
 * Tıklama/transfer metriklerinden bias (pozitif = sens hızlı hissi).
 * İlk hamle oranının medyanı ve kırpılmış ortalaması birlikte kullanılır;
 * ortalama, ara sıra olan büyük overshoot'ları da yakalar.
 */
function clickBias(m) {
  if (!(m.nValid >= 4)) return NaN;
  const a = (m.ratio - IDEAL_PRIMARY_RATIO) / 0.1;
  const b = (m.ratioTrim - IDEAL_PRIMARY_RATIO) / 0.1;
  return (a + b) / 2;
}

function trimmedMean(arr, frac) {
  if (!arr.length) return NaN;
  const s = arr.slice().sort((x, y) => x - y);
  const k = Math.floor(s.length * frac);
  const part = s.slice(k, s.length - k);
  return mean(part.length ? part : s);
}

/** Tek bir koşuyu puanlar ve teşhis metriklerini çıkarır. */
export function analyzeRun(run) {
  const kind = SCENARIO_KIND[run.scenario];
  const base = { id: run.id, scenario: run.scenario, kind, mult: run.mult, phase: run.phase, order: run.order, tNorm: run.tNorm, block: run.block, dur: run.duration };
  if (kind === 'click') {
    const m = summarizeClickTrials(run.trials || [], run.warmupTrials ?? 3);
    const score = m.tp * Math.pow(m.acc, 1.5);
    return { ...base, score, valid: m.hits >= 5 && score > 0, bias: clickBias(m), metrics: stripAnalyzed(m) };
  }
  if (kind === 'track') {
    const tr = analyzeTrack(run.track, run.warmupSec ?? 3);
    const score = 0.5 * tr.onFrac + 0.5 * tr.soft;
    const bias = Number.isFinite(tr.gain) ? (tr.gain - 1) / 0.12 : NaN;
    return { ...base, score, valid: tr.valid && score > 0.005, bias, metrics: tr };
  }
  if (kind === 'spray') {
    const sp = run.spray || { shots: [], kills: [], transfers: [] };
    const tw = sp.warmupUntil ?? 0;
    const shots = sp.shots.filter((s) => s[0] >= tw);
    const hits = shots.filter((s) => s[1]).length;
    const acc = shots.length ? hits / shots.length : 0;
    const kills = sp.kills.filter((k) => k >= tw).length;
    const span = Math.max(1, (sp.tEnd ?? run.duration) - tw);
    const kps = kills / span;
    const tm = summarizeClickTrials(sp.transfers.filter((t) => t.t0 >= tw), 0);
    const score = kps * Math.pow(acc, 1.5);
    return {
      ...base,
      score,
      valid: kills >= 3 && score > 0,
      bias: clickBias(tm),
      metrics: { kps, acc, kills, shots: shots.length, ...pick(tm, ['ratio', 'overRate', 'underRate', 'corrections', 'mtMs', 'nValid']) },
    };
  }
  return { ...base, score: 0, valid: false, bias: NaN, metrics: {} };
}

function stripAnalyzed(m) {
  const { analyzed, ...rest } = m;
  return rest;
}

function pick(o, keys) {
  const r = {};
  for (const k of keys) r[k] = o[k];
  return r;
}

// ---------------------------------------------------------------------------
// Küçük lineer cebir: ağırlıklı en küçük kareler
// ---------------------------------------------------------------------------

function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

function invert(A) {
  const n = A.length;
  const cols = [];
  for (let i = 0; i < n; i++) {
    const e = new Array(n).fill(0);
    e[i] = 1;
    const c = solve(A, e);
    if (!c) return null;
    cols.push(c);
  }
  return A.map((_, i) => cols.map((c) => c[i]));
}

/** rows: [{f:[...özellikler], y, w}] -> { beta, cov, resVar } */
export function wls(rows, ridge = 1e-6) {
  const p = rows[0].f.length;
  const A = Array.from({ length: p }, () => new Array(p).fill(0));
  const b = new Array(p).fill(0);
  let wsum = 0;
  for (const r of rows) {
    wsum += r.w;
    for (let i = 0; i < p; i++) {
      b[i] += r.w * r.f[i] * r.y;
      for (let k = 0; k < p; k++) A[i][k] += r.w * r.f[i] * r.f[k];
    }
  }
  for (let i = 1; i < p; i++) A[i][i] += ridge * wsum;
  const beta = solve(A, b);
  if (!beta) return null;
  let ss = 0;
  for (const r of rows) {
    let pred = 0;
    for (let i = 0; i < p; i++) pred += beta[i] * r.f[i];
    ss += r.w * (r.y - pred) ** 2;
  }
  // Ağırlıklar ~N'e normalize kabul edilir: cov(beta) = s^2 (X'WX)^-1
  const dof = Math.max(1, rows.length - p);
  const resVar = ss / dof;
  const inv = invert(A);
  const cov = inv ? inv.map((row) => row.map((v) => v * resVar)) : null;
  return { beta, cov, resVar };
}

// ---------------------------------------------------------------------------
// Oturum analizi
// ---------------------------------------------------------------------------

function biasFit(items, weights) {
  const ok = items.filter((i) => Number.isFinite(i.bias));
  if (ok.length < 5) return null;
  const xs = new Set(ok.map((i) => i.x.toFixed(3)));
  if (xs.size < 3) return null;
  const tMean = mean(ok.map((i) => i.t));
  const counts = {};
  for (const i of ok) counts[i.scenario] = (counts[i.scenario] || 0) + 1;
  const rows = ok
    .map((i) => ({ f: [1, i.x, i.t - tMean], y: clamp(i.bias, -4, 4), w: ((weights[i.scenario] ?? 0) / counts[i.scenario]) * ok.length }))
    .filter((r) => r.w > 0);
  if (rows.length < 5) return null;
  const fit = wls(rows);
  if (!fit || !fit.cov) return null;
  const [c0, c1] = fit.beta;
  const se1 = Math.sqrt(Math.max(0, fit.cov[1][1]));
  return { c0, c1, se1, tStat: se1 > 0 ? c1 / se1 : 0 };
}

/** Test edilen aralığın bu kadar dışına (ln sens) öneri taşabilir. */
const EXTRAPOLATE = 0.15;
/** Aday senslerin sınırı: mevcut sensin ~0.4-2.5 katı. */
const SEARCH = Math.log(2.5);

function toItems(runResults) {
  return runResults
    .filter((r) => r.valid && r.phase !== 'warmup' && r.score > 0 && r.mult > 0)
    .map((r) => ({ ...r, x: Math.log(r.mult), t: r.tNorm ?? 0 }));
}

const toRows = (items) => items.map((i) => ({ x: i.x, s: i.scenario, y: Math.log(i.score), t: i.t, block: i.block ?? `${i.phase}:${i.mult}`, dur: i.dur }));

/** Analiz için yeterli veri var mı? (en az 3 farklı sens ve 8 geçerli koşu) */
export function hasEnoughData(runResults) {
  const items = toItems(runResults);
  return items.length >= 8 && new Set(items.map((i) => i.x.toFixed(4))).size >= 3;
}

/**
 * Test sürerken: sıradaki blokta denenecek sens ve sonucun netleşip netleşmediği.
 * block: { scenarios, dur, t }, dönen: { mult, regret } (regret: öneride kalan beklenen kayıp, ln)
 */
export function planNextBlock(runResults, weights, block, { seed = 1, lastMult = null } = {}) {
  const items = toItems(runResults);
  const curve = hasEnoughData(runResults) ? fitCurve(toRows(items), weights, { lo: -SEARCH, hi: SEARCH }) : null;
  if (!curve) return { mult: 1, regret: Infinity };
  const x = nextSens(curve, block, { avoid: lastMult ? [Math.log(lastMult)] : [], minGap: 0.06, seed });
  const d = decide(curve, { samples: 300, seed });
  return { mult: Math.exp(x ?? curvePeak(curve)), regret: d ? d.regret : Infinity };
}

/**
 * Tüm oturumu çözümler.
 * runs: analyzeRun çıktıları (score, bias, mult, scenario, tNorm, block, phase)
 * weights: { scenario: ağırlık }
 */
export function analyzeSession(runResults, weights, opts = {}) {
  const items = toItems(runResults);
  const result = {
    ok: false,
    reason: '',
    nRuns: items.length,
    multsTested: [...new Set(items.map((i) => +i.mult.toFixed(4)))].sort((a, b) => a - b),
  };
  if (!hasEnoughData(runResults)) {
    result.reason = 'Yeterli veri yok (en az 3 farklı sens ve 8 geçerli koşu gerekir).';
    return result;
  }
  const xs = items.map((i) => i.x);
  const xmin = Math.min(...xs);
  const xmax = Math.max(...xs);
  const lo = Math.min(xmin - EXTRAPOLATE, 0);
  const hi = Math.max(xmax + EXTRAPOLATE, 0);
  const curve = fitCurve(toRows(items), weights, { lo, hi });
  const d = curve && decide(curve, { samples: opts.samples ?? 1500, seed: opts.seed ?? 12345 });
  if (!d) {
    result.reason = 'Performans eğrisi oturtulamadı.';
    return result;
  }
  const bias = biasFit(items, weights);
  const xBias = bias && bias.c1 > 0 && bias.tStat > 2 ? clamp(-bias.c0 / bias.c1, lo, hi) : null;

  // Rahat bölge: ortalama eğrinin tepeye %1'den yakın olduğu kesintisiz aralık
  const top = gridIndex(curve, d.x);
  let a = top;
  let b = top;
  while (a > 0 && curve.mean[top] - curve.mean[a - 1] <= COMFORT_LOSS) a--;
  while (b < curve.xs.length - 1 && curve.mean[top] - curve.mean[b + 1] <= COMFORT_LOSS) b++;

  Object.assign(result, {
    ok: true,
    // Fark önemsizse ya da işareti belirsizse sens değiştirmeye değmez
    keep: d.gain < KEEP_GAIN || d.pBetter < 0.75,
    gain: d.gain,
    gainRange: [d.gainLo, d.gainHi],
    pBetter: d.pBetter,
    regret: d.regret,
    multFinal: Math.exp(d.x),
    xFinal: d.x,
    sigmaFinal: d.sd,
    ci80: [Math.exp(d.lo), Math.exp(d.hi)],
    confidence: d.regret < 0.006 ? 'high' : d.regret < 0.018 ? 'medium' : 'low',
    perf: { mult: Math.exp(d.x), sigma: d.sd, concave: top > 0 && top < curve.xs.length - 1 },
    bias: bias ? { mult: xBias !== null ? Math.exp(xBias) : null, c0: bias.c0, c1: bias.c1, tStat: bias.tStat } : null,
    timeEffect: curve.time[0], // baştan sona net değişim (ln puan)
    comfort: [Math.exp(curve.xs[a]), Math.exp(curve.xs[b])],
    range: [Math.exp(xmin), Math.exp(xmax)],
    curve: thinCurve(curve, top),
  });
  result.byMult = aggregateByMult(items, curve, top);
  result.byScenario = perScenario(curve);
  return result;
}

const COMFORT_LOSS = 0.01;
const KEEP_GAIN = 0.01;

/** Grafik için eğri: tepeye göre performans farkı (ln) ve ±1 standart sapma. */
function thinCurve(curve, top) {
  const out = [];
  const step = Math.max(1, Math.round(curve.xs.length / 60));
  for (let i = 0; i < curve.xs.length; i += step) {
    const v = curve.cov[i][i] + curve.cov[top][top] - 2 * curve.cov[i][top];
    out.push([+curve.xs[i].toFixed(4), +(curve.mean[i] - curve.mean[top]).toFixed(5), +Math.sqrt(Math.max(0, v)).toFixed(5)]);
  }
  return out;
}

function multKey(m) {
  return +m.toFixed(3);
}

/** Her çarpan için ölçülen performans (tepeye göre) ve teşhis metrikleri. */
function aggregateByMult(items, curve, top) {
  const groups = new Map();
  items.forEach((it, i) => {
    const k = multKey(it.mult);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push({ ...it, rel: curve.adjusted[i] - curve.mean[top], w: curve.W[it.scenario] * curve.robust[i] });
  });
  const out = [];
  for (const [k, arr] of [...groups.entries()].sort((a, b) => a[0] - b[0])) {
    const clicks = arr.filter((a) => a.kind === 'click' || a.kind === 'spray');
    const tracks = arr.filter((a) => a.kind === 'track');
    const fin = (vals) => vals.filter((v) => Number.isFinite(v));
    const wSum = arr.reduce((s, a) => s + a.w, 0);
    const rel = arr.reduce((s, a) => s + a.w * a.rel, 0) / wSum;
    const varSum = arr.reduce((s, a) => s + (a.w / wSum) ** 2 * (a.rel - rel) ** 2, 0);
    out.push({
      mult: k,
      n: arr.length,
      rel,
      relSe: arr.length > 1 ? Math.sqrt((varSum * arr.length) / (arr.length - 1)) : NaN,
      overRate: mean(fin(clicks.map((a) => a.metrics.overRate))),
      underRate: mean(fin(clicks.map((a) => a.metrics.underRate))),
      ratio: mean(fin(clicks.map((a) => a.metrics.ratio))),
      corrections: mean(fin(clicks.map((a) => a.metrics.corrections))),
      acc: mean(fin(clicks.map((a) => a.metrics.acc))),
      tp: mean(fin(arr.filter((a) => a.kind === 'click').map((a) => a.metrics.tp))),
      leadMs: mean(fin(tracks.map((a) => a.metrics.leadMs))),
      gain: mean(fin(tracks.map((a) => a.metrics.gain))),
      onFrac: mean(fin(tracks.map((a) => a.metrics.onFrac))),
      jitter: mean(fin(tracks.map((a) => a.metrics.jitter))),
      bias: mean(fin(arr.map((a) => a.bias))),
    });
  }
  return out;
}

/** Senaryo bazında en iyi çarpan (o senaryonun kendi eğrisinin tepesi). */
function perScenario(curve) {
  const out = {};
  for (const [s, f] of Object.entries(curve.byScenario)) {
    let i = 0;
    for (let k = 1; k < f.length; k++) if (f[k] > f[i]) i = k;
    out[s] = { best: { mult: Math.exp(curve.xs[i]), concave: i > 0 && i < f.length - 1 }, n: curve.rows.filter((r) => r.s === s).length };
  }
  return out;
}

// ---------------------------------------------------------------------------
// İnsan diline çeviri
// ---------------------------------------------------------------------------

function nearestRow(byMult, m) {
  let best = null;
  let d = Infinity;
  for (const r of byMult) {
    const dd = Math.abs(Math.log(r.mult / m));
    if (dd < d) {
      d = dd;
      best = r;
    }
  }
  return best;
}

const pct = (v) => `%${Math.round(v * 100)}`;
const pct1 = (v) => `%${(v * 100).toFixed(1).replace('.', ',')}`;

/** Sonuç ekranındaki açıklamaları üretir. */
export function buildInsights(res, scenarioNames) {
  if (!res.ok) return [];
  const list = [];
  const cur = nearestRow(res.byMult, 1);
  const rec = nearestRow(res.byMult, res.multFinal);
  const change = res.multFinal - 1;

  const measured = Number.isFinite(res.gain); // 1.3 öncesi kayıtlarda yüzde kazanç yok
  if (res.keep) {
    list.push({ tone: 'good', title: 'Mevcut sensin zaten yerinde', text: `Eğrinin tepesiyle şu anki sensin arasındaki ölçülen fark ${measured ? pct1(res.gain) : 'çok küçük'}. Bu kadar küçük bir fark için alışkanlığını bozmana değmez.` });
  } else {
    list.push({
      tone: 'info',
      title: change > 0 ? 'Biraz daha hızlı sens sana daha iyi oturuyor' : 'Biraz daha yavaş sens sana daha iyi oturuyor',
      text: `Performans eğrin ${change > 0 ? 'yukarı' : 'aşağı'} yönde zirve yapıyor: önerilen değer mevcut sensinin ${pct(Math.abs(change))} ${change > 0 ? 'üstünde' : 'altında'}.${measured ? ` Beklenen kazanç ${pct1(res.gain)}, daha iyi olma ihtimali ${pct(res.pBetter)}.` : ''}`,
    });
  }

  if (cur && Number.isFinite(cur.ratio)) {
    if (cur.ratio > 1.0 || cur.overRate > 0.35) {
      list.push({ tone: 'warn', title: 'Flick\'lerde hedefi geçiyorsun (overshoot)', text: `Mevcut sensinde ilk hamlen hedef mesafesinin ortalama ${pct(cur.ratio)}'ü kadar gidiyor; flick'lerin ${pct(cur.overRate || 0)}'ünde hedefi aşıp geri dönüyorsun. Bu, sensin bir tık hızlı olduğunun klasik işareti.` });
    } else if (cur.ratio < 0.86) {
      const corr = cur.corrections >= 0.3 ? `, ardından ortalama ${cur.corrections.toFixed(1)} düzeltme hamlesi yapıyorsun` : '';
      list.push({ tone: 'warn', title: 'Flick\'lerde hedefe varamıyorsun (undershoot)', text: `İlk hamlen hedefin ancak ${pct(cur.ratio)}'üne ulaşıyor${corr}. Sens yavaş kaldığında kol mesafeyi tek hamlede kapatamaz.` });
    } else {
      list.push({ tone: 'good', title: 'Flick kalibrasyonun dengeli', text: `İlk hamlen hedefin ${pct(cur.ratio)}'üne ulaşıyor (ideal bölge %90-100). Overshoot ${pct(cur.overRate || 0)}, undershoot ${pct(cur.underRate || 0)}.` });
    }
  }
  if (rec && cur && rec !== cur && Number.isFinite(rec.overRate) && Number.isFinite(cur.overRate)) {
    list.push({ tone: 'info', title: 'Önerilen sens civarında flick davranışın', text: `Overshoot ${pct(cur.overRate)} → ${pct(rec.overRate)}, undershoot ${pct(cur.underRate || 0)} → ${pct(rec.underRate || 0)}, ilk hamle oranı ${pct(cur.ratio)} → ${pct(rec.ratio)}.` });
  }

  if (cur && Number.isFinite(cur.leadMs)) {
    const l = cur.leadMs;
    if (l < -45) {
      list.push({ tone: 'warn', title: `Takipte ~${Math.round(-l)} ms geride kalıyorsun`, text: `Hedef sabit hızla giderken nişangahın arkadan geliyor${Number.isFinite(cur.gain) ? ` (hız kazancın ${cur.gain.toFixed(2)}x)` : ''}. Yavaş sens bu farkı büyütür; daha yüksek sensde bu değer ${rec && Number.isFinite(rec.leadMs) ? Math.round(rec.leadMs) + ' ms' : 'ölçülemedi'}.` });
    } else if (l > 20) {
      list.push({ tone: 'warn', title: `Takipte hedefin ~${Math.round(l)} ms önüne geçiyorsun`, text: `Nişangah hedefi geçip geri geliyor; bu genelde sensin takip için hızlı olduğunu gösterir${Number.isFinite(cur.jitter) ? ` (titreme: ${cur.jitter.toFixed(0)}°/s)` : ''}.` });
    } else {
      list.push({ tone: 'good', title: 'Takip zamanlaman iyi', text: `Hedefe göre ortalama ${Math.round(Math.abs(l))} ms ${l < 0 ? 'geride' : 'önde'}sin; insan tepki gecikmesi düşünülünce bu iyi bir değer.` });
    }
  }

  // Tıklama vs takip senaryolarının tercih ettiği yön
  const bs = res.byScenario || {};
  const group = (kinds) => Object.entries(bs).filter(([s, v]) => v.best && kinds.includes(SCENARIO_KIND[s]));
  const clickG = group(['click', 'spray']);
  const trackG = group(['track']);
  if (clickG.length && trackG.length) {
    const cm = Math.exp(mean(clickG.map(([, v]) => Math.log(v.best.mult))));
    const tm = Math.exp(mean(trackG.map(([, v]) => Math.log(v.best.mult))));
    if (Math.abs(Math.log(cm / tm)) > 0.08) {
      list.push({ tone: 'info', title: cm > tm ? 'Flick\'ler hızlı, takip yavaş sens istiyor' : 'Takip hızlı, flick\'ler yavaş sens istiyor', text: `Tıklama senaryolarında en iyi çarpan ~${cm.toFixed(2)}x, takipte ~${tm.toFixed(2)}x. Öneri, oyununun ağırlıklarına göre ikisinin dengesidir.` });
    }
  }

  if (res.timeEffect > 0.04) {
    list.push({ tone: 'info', title: 'Test boyunca ısındın', text: 'Puanların zamanla belirgin arttı. Bu ısınma etkisi hesaptan ayıklandı, yani sonuç sıradaki sensin "şanslı" olmasına bağlı değil.' });
  } else if (res.timeEffect < -0.04) {
    list.push({ tone: 'info', title: 'Sona doğru yorulma görüldü', text: 'Puanların zamanla düştü. Yorulma etkisi hesaptan ayıklandı; yine de bir dahaki testte molaları uzun tutabilirsin.' });
  }

  if (res.confidence === 'low') {
    list.push({ tone: 'warn', title: 'Güven düşük', text: 'Sonuçların arasında fark az ya da dağınık. Daha net bir sonuç için Orta veya Uzun testi dinlenmiş şekilde yap.' });
  }
  return list;
}
