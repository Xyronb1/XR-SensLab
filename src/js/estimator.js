// XR SensLab tahmin motoru: Bayesçi performans eğrisi + uyarlanır sens seçimi.
//
// Model (y = ln(koşu puanı), x = ln(sens / mevcut sens)):
//   y = seviye_s + f(x) + g_s(x) + zaman(t) + blok + gürültü_s
//   f   : bütün senaryoların ortak eğrisi       (içbükey parabol önseli + kübik + serbest sapma)
//   g_s : senaryonun ortak eğriden farkı        (aynı yapıda, daha dar)
//   zaman: ısınma / yorulma, blok: "o sensi oynarken iyi günündeydi" etkisi
// Hepsi Gauss süreci olduğundan sonuç kapalı formda çıkar. Aykırı koşular (dalgınlık)
// Student-t ağırlığıyla, senaryo gürültüleri veriden tahmin edilir.
//
// Aranan eğri F(x) = Σ w_s (f + g_s)(x): oyunun ağırlıklarıyla ortalama performans. y logaritmik
// olduğu için F'deki 0.01 fark ~%1 performans demektir; sonuç doğrudan yüzde olarak okunur.

import { clamp, makeRng, quantile } from './util.js';

/** Önsel ölçekler (ln puan biriminde). Tipik eğri: ±%35 sens değişimi ~%2-4 performans. */
export const PRIOR = {
  curv: -0.3, // ortak x² katsayısının ortalaması (negatif = tepe var)
  curvSd: 0.25,
  slopeSd: 0.35,
  cubicSd: 0.15,
  freeSd: 0.03, // parabole uymayan serbest sapma
  ownCurvSd: 0.3,
  ownSlopeSd: 0.4,
  ownCubicSd: 0.2,
  ownFreeSd: 0.05,
  len: 0.4, // serbest sapmanın yatay ölçeği (ln sens)
  timeSd: 0.12,
  time2Sd: 0.12,
  blockSd: 0.025,
  noise: 0.1, // koşu gürültüsü başlangıcı
  noiseNu: 4, // bu tahmine verilen sözde gözlem sayısı
  tNu: 5, // Student-t serbestlik derecesi
};

const GRID_STEP = 0.025;

// ---------------------------------------------------------------------------
// Doğrusal cebir (küçük, simetrik pozitif matrisler)
// ---------------------------------------------------------------------------

/** Alt üçgen Cholesky; matris pozitif değilse köşegene artan titreme ekler. */
export function cholesky(A) {
  const n = A.length;
  let scale = 0;
  for (let i = 0; i < n; i++) scale = Math.max(scale, A[i][i]);
  for (let jitter = 0; jitter < 1; jitter = jitter ? jitter * 10 : 1e-12) {
    const L = Array.from({ length: n }, () => new Float64Array(n));
    let ok = true;
    for (let i = 0; i < n && ok; i++) {
      const Li = L[i];
      for (let j = 0; j <= i; j++) {
        const Lj = L[j];
        let s = A[i][j];
        for (let k = 0; k < j; k++) s -= Li[k] * Lj[k];
        if (i === j) {
          s += jitter * scale;
          if (!(s > 0)) {
            ok = false;
            break;
          }
          Li[i] = Math.sqrt(s);
        } else Li[j] = s / Lj[j];
      }
    }
    if (ok) return L;
  }
  return null;
}

/** L v = b */
function forward(L, b) {
  const n = b.length;
  const v = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = b[i];
    const Li = L[i];
    for (let k = 0; k < i; k++) s -= Li[k] * v[k];
    v[i] = s / Li[i];
  }
  return v;
}

/** L' v = b */
function backward(L, b) {
  const n = b.length;
  const v = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let s = b[i];
    for (let k = i + 1; k < n; k++) s -= L[k][i] * v[k];
    v[i] = s / L[i][i];
  }
  return v;
}

function dot(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

// ---------------------------------------------------------------------------
// Çekirdekler
// ---------------------------------------------------------------------------

function curveKernel(x, y, slopeSd, curvSd, cubicSd, freeSd, len) {
  const p = x * y;
  const d = (x - y) / len;
  return slopeSd * slopeSd * p + curvSd * curvSd * p * p + cubicSd * cubicSd * p * p * p + freeSd * freeSd * Math.exp(-0.5 * d * d);
}
const kShared = (x, y, P) => curveKernel(x, y, P.slopeSd, P.curvSd, P.cubicSd, P.freeSd, P.len);
const kOwn = (x, y, P) => curveKernel(x, y, P.ownSlopeSd, P.ownCurvSd, P.ownCubicSd, P.ownFreeSd, P.len);

/** İki koşu arasındaki önsel kovaryans (gürültü hariç). */
function runCov(a, b, P) {
  let k = kShared(a.x, b.x, P);
  if (a.s === b.s) k += 4 + kOwn(a.x, b.x, P); // 4: senaryo seviyesi serbest (sd 2)
  const ta = a.t - 0.5;
  const tb = b.t - 0.5;
  k += P.timeSd * P.timeSd * ta * tb + P.time2Sd * P.time2Sd * ta * ta * tb * tb;
  if (a.block === b.block) k += P.blockSd * P.blockSd;
  return k;
}

/** F(xg) ile bir koşunun önsel kovaryansı. */
const gridCov = (xg, r, W, P) => kShared(xg, r.x, P) + (W[r.s] || 0) * kOwn(xg, r.x, P);

/**
 * Oyunun bütün senaryoları ağırlığa girer. Hiç oynanmayan senaryo ortak eğriye uyar kabul
 * edilir ama kendi belirsizliğini ekler: kısa testin güven aralığı dürüstçe geniş kalır.
 */
function normalizedWeights(rows, weights) {
  const W = {};
  let sum = 0;
  for (const s of Object.keys(weights)) if (weights[s] > 0) sum += W[s] = weights[s];
  if (!(sum > 0) || !rows.every((r) => r.s in W)) return null;
  for (const s of Object.keys(W)) W[s] /= sum;
  return W;
}

// ---------------------------------------------------------------------------
// Eğri tahmini
// ---------------------------------------------------------------------------

/**
 * rows: [{ x, s (senaryo), y (ln puan), t (0..1), block, dur? }]
 * Dönen eğri nesnesi: { xs, mean, cov, W, sigma, ... }
 */
export function fitCurve(rows, weights, opts = {}) {
  const P = { ...PRIOR, ...opts.prior };
  const n = rows.length;
  const W = normalizedWeights(rows, weights);
  if (n < 3 || !W) return null;

  const lo = opts.lo ?? Math.min(...rows.map((r) => r.x));
  const hi = opts.hi ?? Math.max(...rows.map((r) => r.x));
  if (!(hi > lo)) return null;
  const m = Math.max(2, Math.round((hi - lo) / GRID_STEP)) + 1;
  const xs = Array.from({ length: m }, (_, i) => lo + ((hi - lo) * i) / (m - 1));

  const K = rows.map((a) => Float64Array.from(rows, (b) => runCov(a, b, P)));
  // Seviye önselinin merkezi: senaryonun ortancası (4'lük varyansla zaten serbest)
  const level = {};
  for (const s of new Set(rows.map((r) => r.s))) level[s] = quantile(rows.filter((r) => r.s === s).map((r) => r.y), 0.5);
  const resid0 = Float64Array.from(rows, (r) => r.y - level[r.s] - P.curv * r.x * r.x);

  // Kısa koşu daha gürültülüdür: varyans süreyle ters orantılı
  const refDur = quantile(rows.map((r) => r.dur || 1), 0.5);
  const durF = rows.map((r) => refDur / (r.dur || refDur));

  const sigma = {};
  for (const s of Object.keys(W)) sigma[s] = P.noise;
  let robust = new Float64Array(n).fill(1);
  let L = null;
  let alpha = null;
  for (let it = 0; it < 6; it++) {
    const A = K.map((row, i) => {
      const c = Float64Array.from(row);
      c[i] += (sigma[rows[i].s] ** 2 * durF[i]) / robust[i];
      return c;
    });
    L = cholesky(A);
    if (!L) return null;
    alpha = backward(L, forward(L, resid0));
    if (it === 5) break;
    // Gürültü ve aykırı-değer ağırlıkları (EM adımı): artık² + artığın sonsal varyansı
    const ss = {};
    const cnt = {};
    const next = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const s = rows[i].s;
      const nv = A[i][i] - K[i][i];
      const e = nv * alpha[i];
      const unit = new Float64Array(n);
      unit[i] = 1;
      const inv = forward(L, unit);
      const postVar = Math.max(0, nv - nv * nv * dot(inv, inv));
      const e2 = (e * e + postVar) / durF[i];
      next[i] = (P.tNu + 1) / (P.tNu + e2 / sigma[s] ** 2);
      ss[s] = (ss[s] || 0) + next[i] * e2;
      cnt[s] = (cnt[s] || 0) + 1;
    }
    robust = next;
    for (const s of Object.keys(W)) {
      sigma[s] = Math.max(0.01, Math.sqrt((P.noiseNu * P.noise ** 2 + (ss[s] || 0)) / (P.noiseNu + (cnt[s] || 0))));
    }
  }

  let wOwn = 0;
  for (const s of Object.keys(W)) wOwn += W[s] * W[s];
  const mean = new Float64Array(m);
  const V = [];
  for (let g = 0; g < m; g++) {
    const k = Float64Array.from(rows, (r) => gridCov(xs[g], r, W, P));
    mean[g] = P.curv * xs[g] * xs[g] + dot(k, alpha);
    V.push(forward(L, k));
  }
  const cov = xs.map((a, i) => Float64Array.from(xs, (b, j) => kShared(a, b, P) + wOwn * kOwn(a, b, P) - dot(V[i], V[j])));
  // Zaman etkisi (doğrusal ve karesel katsayının sonsal ortalaması)
  let t1 = 0;
  let t2 = 0;
  rows.forEach((r, i) => {
    t1 += P.timeSd ** 2 * alpha[i] * (r.t - 0.5);
    t2 += P.time2Sd ** 2 * alpha[i] * (r.t - 0.5) ** 2;
  });
  const byScenario = {};
  const own = (s, x) => rows.reduce((v, r, i) => v + (r.s === s ? alpha[i] * kOwn(x, r.x, P) : 0), 0);
  const shared = xs.map((x) => P.curv * x * x + rows.reduce((v, r, i) => v + alpha[i] * kShared(x, r.x, P), 0));
  for (const s of Object.keys(level)) byScenario[s] = xs.map((x, g) => shared[g] + own(s, x));
  // Koşu puanı - seviye - zaman - senaryonun ortak eğriden farkı: ağırlıklı eğriyle aynı ölçekte
  const levelPost = {};
  for (const s of Object.keys(level)) levelPost[s] = level[s] + 4 * rows.reduce((v, r, i) => v + (r.s === s ? alpha[i] : 0), 0);
  const adjusted = rows.map((r) => {
    const mix = Object.keys(level).reduce((v, s) => v + W[s] * own(s, r.x), 0);
    return r.y - levelPost[r.s] - t1 * (r.t - 0.5) - t2 * (r.t - 0.5) ** 2 - own(r.s, r.x) + mix;
  });
  return { xs, mean, cov, V, L, W, sigma, robust, rows, P, refDur, time: [t1, t2], byScenario, adjusted };
}

/** Sonsal eğri örnekleri çeker; her örneğin tepe noktasını ve değerlerini döndürür. */
export function sampleCurves(curve, count, seed = 1) {
  const rng = makeRng(seed);
  const m = curve.xs.length;
  const C = cholesky(curve.cov);
  const peaks = [];
  const samples = [];
  if (!C) return { peaks, samples };
  for (let b = 0; b < count; b++) {
    const z = Float64Array.from({ length: m }, () => rng.normal());
    const f = new Float64Array(m);
    let bi = 0;
    for (let i = 0; i < m; i++) {
      let s = curve.mean[i];
      const Ci = C[i];
      for (let k = 0; k <= i; k++) s += Ci[k] * z[k];
      f[i] = s;
      if (s > f[bi]) bi = i;
    }
    samples.push(f);
    peaks.push(curve.xs[bi]);
  }
  return { peaks, samples };
}

export function gridIndex(curve, x) {
  const { xs } = curve;
  return Math.round(clamp((x - xs[0]) / (xs[1] - xs[0]), 0, xs.length - 1));
}

/** Ortalama eğrinin tepesi (üç nokta parabolüyle ızgara arası). */
export function curvePeak(curve) {
  const { xs, mean } = curve;
  let i = 0;
  for (let k = 1; k < xs.length; k++) if (mean[k] > mean[i]) i = k;
  if (i === 0 || i === xs.length - 1) return xs[i];
  const a = mean[i - 1] - 2 * mean[i] + mean[i + 1];
  return a < 0 ? xs[i] + (0.5 * (mean[i - 1] - mean[i + 1]) * (xs[1] - xs[0])) / a : xs[i];
}

// ---------------------------------------------------------------------------
// Uyarlanır tasarım: sıradaki blokta hangi sens en çok bilgi verir?
// ---------------------------------------------------------------------------

/**
 * Aday her sens için "bu blok oynanırsa, öneriyle olası en iyi senslerin farkındaki
 * belirsizlik ne kadar kalır" hesaplanır (Gauss sürecinde bu, sonucu bilmeden bulunur).
 * Eğrinin düz tepesini tekrar tekrar ölçmek yerine en ayırt edici noktayı seçer.
 */
export function nextSens(curve, block, opts = {}) {
  const { xs, mean, cov, rows, L, W, sigma, P, refDur } = curve;
  const maxLoss = opts.maxLoss ?? 0.2; // aşırı kötü sensle oynatıp zaman harcama
  const { peaks } = sampleCurves(curve, opts.samples ?? 200, opts.seed ?? 1);
  if (!peaks.length) return null;
  const best = gridIndex(curve, curvePeak(curve));
  const rivals = new Map();
  for (const p of peaks) {
    const i = gridIndex(curve, p);
    if (i !== best) rivals.set(i, (rivals.get(i) || 0) + 1);
  }
  // Bütün örnekler aynı tepede birleştiyse yakın komşularla ayrımı ölç
  if (!rivals.size) {
    const near = Math.max(1, Math.round(0.1 / (xs[1] - xs[0])));
    for (const i of [best - near, best + near]) if (i >= 0 && i < xs.length) rivals.set(i, 1);
  }
  const step = Math.max(1, Math.round((opts.step ?? 0.05) / (xs[1] - xs[0])));
  let pick = null;
  for (let c = 0; c < xs.length; c += step) {
    const x = xs[c];
    if (mean[best] - mean[c] > maxLoss) continue;
    if ((opts.avoid || []).some((a) => Math.abs(a - x) < (opts.minGap ?? 0.04))) continue;
    const add = block.scenarios.filter((s) => s in W).map((s) => ({ x, s, t: block.t ?? 1, block: '__next' }));
    if (!add.length) return null;
    // Yeni koşuların mevcut veriye göre koşullu kovaryansı
    const U = add.map((r) => forward(L, Float64Array.from(rows, (q) => runCov(r, q, P))));
    const S = add.map((a, i) => Float64Array.from(add, (b, j) => runCov(a, b, P) - dot(U[i], U[j]) + (i === j ? (sigma[a.s] ** 2 * refDur) / (block.dur || refDur) : 0)));
    const LS = cholesky(S);
    if (!LS) continue;
    const gain = (g) => Float64Array.from(add, (r, i) => gridCov(xs[g], r, W, P) - dot(curve.V[g], U[i]));
    const cb = gain(best);
    let score = 0;
    for (const [g, w] of rivals) {
      const cg = gain(g);
      const d = forward(LS, cg.map((v, i) => v - cb[i]));
      score += w * (cov[g][g] + cov[best][best] - 2 * cov[g][best] - dot(d, d));
    }
    if (!pick || score < pick.score) pick = { x, score };
  }
  return pick ? pick.x : null;
}

// ---------------------------------------------------------------------------
// Karar
// ---------------------------------------------------------------------------

/** Eğriden öneri, güven aralığı, beklenen kazanç ve kalan risk. */
export function decide(curve, opts = {}) {
  const { peaks, samples } = sampleCurves(curve, opts.samples ?? 1000, opts.seed ?? 1);
  if (!peaks.length) return null;
  const x = curvePeak(curve);
  const ix = gridIndex(curve, x);
  const i0 = gridIndex(curve, 0);
  const gains = samples.map((f) => f[ix] - f[i0]);
  const regrets = samples.map((f) => {
    let top = -Infinity;
    for (const v of f) if (v > top) top = v;
    return top - f[ix];
  });
  return {
    x,
    lo: Math.min(x, quantile(peaks, 0.1)),
    hi: Math.max(x, quantile(peaks, 0.9)),
    sd: (quantile(peaks, 0.84) - quantile(peaks, 0.16)) / 2,
    gain: curve.mean[ix] - curve.mean[i0],
    gainLo: quantile(gains, 0.1),
    gainHi: quantile(gains, 0.9),
    pBetter: gains.filter((g) => g > 0).length / gains.length,
    regret: regrets.reduce((s, v) => s + v, 0) / regrets.length,
    regret90: quantile(regrets, 0.9),
  };
}
