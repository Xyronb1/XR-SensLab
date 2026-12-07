// Test protokolü: senaryo bilgileri, oyun ağırlıkları ve süre planları.
import { makeRng, shuffle, clamp } from './util.js';

export const SCENARIO_META = {
  flick: {
    name: 'Statik Flick',
    tag: 'FLICK',
    kind: 'click',
    desc: 'Tek hedef rastgele açıda belirir; tek hamlede vurmaya çalış. İlk hamlenin hedefi geçip geçmediği ölçülür.',
    howto: 'Hedefe flick at ve tıkla',
  },
  micro: {
    name: 'Mikro Düzeltme',
    tag: 'MİKRO',
    kind: 'click',
    desc: 'Küçük hedefler yakın mesafede. İnce kontrolü ve nişangah sabitliğini ölçer; hızlı sens burada zorlanır.',
    howto: 'Küçük hedeflere hassas tıkla',
  },
  wide: {
    name: 'Geniş Dönüş',
    tag: 'GENİŞ',
    kind: 'click',
    desc: 'Hedefler 50°-170° uzağında, çoğu zaman arkanda. Kenardaki ok yönü gösterir. Yavaş sensin bedelini ölçer.',
    howto: 'Oku takip et, dön ve vur',
  },
  switch: {
    name: 'Hedef Geçişi',
    tag: 'GEÇİŞ',
    kind: 'click',
    desc: 'Aynı anda üç hedef. Hedefler arası hızlı geçiş ve durma kontrolü ölçülür.',
    howto: 'Hedefleri sırayla temizle',
  },
  headtrack: {
    name: 'Kafa Takibi',
    tag: 'KAFA',
    kind: 'track',
    desc: 'ADAD yapan, ara sıra çömelen bot. Nişangahı kafada tut; önde mi geride mi kaldığın ölçülür.',
    howto: 'Nişangahı kafada tut (tıklamak gerekmez)',
  },
  smooth: {
    name: 'Akıcı Takip',
    tag: 'TAKİP',
    kind: 'track',
    desc: 'Hızı ve yönü değişen hedef. Takip kazancın (hız oranı), gecikmen ve titremen ölçülür.',
    howto: 'Hedefin üzerinde kal (tıklamak gerekmez)',
  },
  spray: {
    name: 'Spray Transfer',
    tag: 'SPRAY',
    kind: 'spray',
    desc: 'Üç hedef yan yana. Sol tık basılı tarayarak birini indir, bırakmadan diğerine geç. Hafif dikey tepme var.',
    howto: 'Basılı tut, tepmeyi aşağı çek, hedefler arası geç',
  },
};

export const SCENARIO_IDS = Object.keys(SCENARIO_META);

// Sadece antrenmanda olan modlar (sens bulma testine girmez).
export const TRAINING_META = {
  spraytrain: {
    name: 'Tüfek: Sprey Atma',
    tag: 'TÜFEK',
    kind: 'training',
    weapon: true,
    desc: 'Seçtiğin silahın tepme deseniyle tek bota tam şarjör sık. Arkadaki panoda mermi izlerini görürsün; şarjör bitince bot yer değiştirir.',
    howto: 'Basılı tut, tepmeyi aşağı ve yana çekerek gövdede tut',
  },
  pistol: {
    name: 'Tabanca',
    tag: 'TABANCA',
    kind: 'training',
    weapon: true,
    desc: 'Oyununun tabancasıyla (CS2 USP-S, Valorant Ghost, Apex P2020, Fortnite Tabanca) strafe atan botları indir. Hasar kafa/gövdeye göre; spam yaparsan tepme nişanı yukarı kaçırır.',
    howto: 'Tempolu tıkla, kafayı hedefle; seri spam isabeti düşürür',
  },
  headshot: {
    name: 'Kafadan Tek Tık',
    tag: 'HS',
    kind: 'training',
    desc: 'Botlar farklı mesafelerde belirir; bazıları strafe atıp durur. Sadece kafa öldürür. Nişangah yerleşimi ve tek tık refleksi.',
    howto: 'Kafaya tek tık; gövde sayılmaz',
  },
  peek: {
    name: 'Peek Atma',
    tag: 'PEEK',
    kind: 'training',
    weapon: true,
    desc: "Arenada bir duvarın arkasındasın. Ok düşmanın yerini gösterir: sol, sağ ya da sol üst / sağ üst platform. A/D ile birkaç adım çık ve vur; düşman seni görünce kısa sürede ateş eder. Tur bitince başlangıç plakasına ışınlanırsın, plakada 1 sn bekleyince yeni düşman gelir. CS2: gerçekçi hareket fiziği, ters tuşla counter-strafe yapıp dur, sonra ateş et (basılı tutunca silahın sprey deseni).",
    howto: 'A / D ile peek at, ters tuşla dur (counter-strafe), vur; basılı tut = sprey',
  },
  reflex: {
    name: 'Refleks',
    tag: 'REFLEKS',
    kind: 'training',
    desc: 'Hedefler kısa süre görünüp küçülerek kaybolur. Görür görmez vurma refleksi ve tepki süresi.',
    howto: 'Kaybolmadan vur',
  },
  closetrack: {
    name: 'Yakın Takip',
    tag: 'YAKIN',
    kind: 'training',
    desc: 'Yakın mesafede hızlı strafe atan ve zıplayan bot. Nişangahı gövdede tut (Apex/Fortnite tarzı yakın dövüş).',
    howto: 'Nişangahı gövdede tut (tıklamak gerekmez)',
  },
};

/** Test senaryoları + antrenman modları (isim/açıklama araması için). */
export const ALL_MODES = { ...SCENARIO_META, ...TRAINING_META };
/** Antrenmanda silah seçilebilen modlar. */
export const WEAPON_MODES = new Set(['spray', 'spraytrain', 'pistol', 'peek']);
/** Tabanca kullanan modlar (diğer silahlı modlar tüfek/SMG kullanır). */
export const PISTOL_MODES = new Set(['pistol']);

/** Oyuna göre önerilen antrenman modları (önem sırasıyla). */
export const GAME_TRAINING = {
  cs2: ['spraytrain', 'pistol', 'spray', 'headshot', 'peek', 'micro'],
  valorant: ['headshot', 'pistol', 'peek', 'spraytrain', 'micro', 'flick'],
  apex: ['closetrack', 'smooth', 'headtrack', 'spraytrain', 'pistol', 'reflex'],
  fortnite: ['closetrack', 'wide', 'reflex', 'pistol', 'flick', 'switch'],
};

// Oyunlara göre senaryo ağırlıkları (toplam 1). Oyunun gerçek çatışma yapısını yansıtır.
export const GAME_WEIGHTS = {
  cs2: { flick: 0.22, micro: 0.18, spray: 0.2, headtrack: 0.16, switch: 0.12, wide: 0.06, smooth: 0.06 },
  valorant: { flick: 0.24, micro: 0.22, headtrack: 0.2, switch: 0.16, spray: 0.06, wide: 0.06, smooth: 0.06 },
  apex: { smooth: 0.28, headtrack: 0.18, switch: 0.14, flick: 0.12, spray: 0.12, wide: 0.1, micro: 0.06 },
  fortnite: { flick: 0.2, smooth: 0.2, wide: 0.18, switch: 0.16, headtrack: 0.1, micro: 0.1, spray: 0.06 },
};

export function scenariosByWeight(gameId) {
  const w = GAME_WEIGHTS[gameId];
  return Object.keys(w).sort((a, b) => w[b] - w[a]);
}

// Süre planları. Toplam süreler ~30 dk, ~47 dk, ~77 dk olacak şekilde ayarlandı.
export const LENGTHS = {
  quick: {
    id: 'quick',
    name: 'Hızlı',
    label: '~12 dk',
    desc: 'Oyunun en önemli 4 senaryosu: 5 sensle geniş tarama, sonra bulunan bölgede 3 sensle hassas tarama. Hızlı ama hata payı orta testten büyüktür.',
    warmup: { n: 1, dur: 20 },
    // Simülasyonla seçildi: eski tasarıma (7 senaryo, dar aralık, hassas tarama yok) göre
    // ortalama hata ~%21 -> ~%13, uç oyuncularda en kötü kayıp ~%36 -> ~%15.
    sweep: { mults: [0.6, 0.78, 1.0, 1.28, 1.65], k: 4, dur: 14 },
    refine: { offsets: [0.9, 1.0, 1.11], k: 4, dur: 14 },
    validate: null,
    breakEveryBlocks: 99,
    quick: true,
  },
  short: {
    id: 'short',
    name: 'Kısa',
    label: '~30 dk',
    desc: '5 sens, 4 senaryo. Hızlı ama güvenilir bir sonuç.',
    warmup: { n: 2, dur: 45 },
    sweep: { mults: [0.7, 0.84, 1.0, 1.19, 1.42], k: 4, dur: 35 },
    refine: { offsets: [0.92, 1.0, 1.087], k: 4, dur: 35 },
    validate: { k: 3, dur: 35, abba: false },
    breakEveryBlocks: 6,
  },
  medium: {
    id: 'medium',
    name: 'Orta',
    label: '~47 dk',
    desc: '7 sens, 5 senaryo. Önerilen denge.',
    warmup: { n: 3, dur: 45 },
    sweep: { mults: [0.62, 0.72, 0.85, 1.0, 1.18, 1.38, 1.62], k: 5, dur: 38 },
    refine: { offsets: [0.92, 1.0, 1.087], k: 5, dur: 35 },
    validate: { k: 4, dur: 35, abba: false },
    breakEveryBlocks: 5,
  },
  long: {
    id: 'long',
    name: 'Uzun',
    label: '~77 dk',
    desc: '7 sens, 7 senaryo + 5 noktalı hassas tarama + ABBA doğrulama. En yüksek güven.',
    warmup: { n: 4, dur: 45 },
    sweep: { mults: [0.62, 0.72, 0.85, 1.0, 1.18, 1.38, 1.62], k: 7, dur: 40 },
    refine: { offsets: [0.88, 0.94, 1.0, 1.064, 1.136], k: 6, dur: 36 },
    validate: { k: 4, dur: 36, abba: true },
    breakEveryBlocks: 4,
  },
};

export const RUN_OVERHEAD_SEC = 5; // geri sayım + koşu arası geçiş
export const BLOCK_INTRO_SEC = 5;
export const BREAK_SEC = 60;

export const MULT_MIN = 0.4;
export const MULT_MAX = 2.5;

function rotate(arr, k) {
  const n = arr.length;
  const s = ((k % n) + n) % n;
  return arr.slice(s).concat(arr.slice(0, s));
}

/**
 * Testin adım listesini oluşturur. Hassas tarama ve doğrulama çarpanları,
 * önceki aşamanın analizine göre test sırasında belirlenir (multRef).
 */
export function buildPlan(gameId, lengthId, seed = Date.now()) {
  const L = LENGTHS[lengthId];
  const rng = makeRng(seed);
  const order = scenariosByWeight(gameId);
  const steps = [];
  let blockNo = 0;

  steps.push({ type: 'phase', phase: 'warmup', title: 'Isınma', text: 'Mevcut sensinle birkaç senaryo. Bu koşular puana katılmaz; elin ve gözün ısınsın.' });
  steps.push({ type: 'block', phase: 'warmup', mult: 1, scenarios: order.slice(0, L.warmup.n), runDur: L.warmup.dur, blockNo: blockNo++ });

  steps.push({ type: 'phase', phase: 'sweep', title: 'Geniş Tarama', text: `${L.sweep.mults.length} farklı sens, karışık sırayla. Hangi sensin hangisi olduğu gösterilmez (kör test) ki önyargı olmasın.` });
  // Kör tarama sırası: mevcut sens ilk blok olmasın.
  let mults = shuffle(L.sweep.mults, rng);
  if (Math.abs(mults[0] - 1) < 1e-9) mults = rotate(mults, 1);
  const sweepScen = order.slice(0, L.sweep.k);
  let sinceBreak = 0;
  mults.forEach((m, i) => {
    if (sinceBreak >= L.breakEveryBlocks) {
      steps.push({ type: 'break', seconds: BREAK_SEC });
      sinceBreak = 0;
    }
    // perBlock: her blokta senaryoların bir kısmı, kayan pencereyle (hepsi eşit sayıda oynanır)
    const scen = L.sweep.perBlock ? rotate(sweepScen, i * L.sweep.perBlock).slice(0, L.sweep.perBlock) : rotate(sweepScen, i);
    steps.push({ type: 'block', phase: 'sweep', mult: m, scenarios: scen, runDur: L.sweep.dur, blockNo: blockNo++ });
    sinceBreak++;
  });

  if (!L.refine) {
    steps.push({ type: 'done' });
    return { gameId, lengthId, seed, steps };
  }
  if (!L.quick) steps.push({ type: 'break', seconds: BREAK_SEC }); // hızlı testte mola yok
  steps.push({ type: 'phase', phase: 'refine', title: 'Hassas Tarama', text: 'İlk taramada öne çıkan bölgenin etrafında daha yakın aralıklı sensler. Yine kör.' });
  const refScen = order.slice(0, L.refine.k);
  const refOrder = shuffle(L.refine.offsets.map((_, i) => i), rng);
  sinceBreak = 0;
  refOrder.forEach((idx, i) => {
    if (sinceBreak >= L.breakEveryBlocks) {
      steps.push({ type: 'break', seconds: BREAK_SEC });
      sinceBreak = 0;
    }
    steps.push({ type: 'block', phase: 'refine', multRef: { kind: 'refine', i: idx }, scenarios: rotate(refScen, i + 1), runDur: L.refine.dur, blockNo: blockNo++ });
    sinceBreak++;
  });

  if (!L.validate) {
    steps.push({ type: 'done' });
    return { gameId, lengthId, seed, steps };
  }
  steps.push({ type: 'break', seconds: BREAK_SEC });
  steps.push({ type: 'phase', phase: 'validate', title: 'Doğrulama', text: 'Aday sens ile karşılaştırma sensi arasında son kontrol. Sonucun tesadüf olmadığını doğrular.' });
  const valScen = order.slice(0, L.validate.k);
  const valSeq = L.validate.abba ? [0, 1, 1, 0] : rng() < 0.5 ? [0, 1] : [1, 0];
  valSeq.forEach((idx, i) => {
    steps.push({ type: 'block', phase: 'validate', multRef: { kind: 'validate', i: idx }, scenarios: rotate(valScen, i), runDur: L.validate.dur, blockNo: blockNo++ });
  });
  steps.push({ type: 'done' });
  return { gameId, lengthId, seed, steps };
}

/** Hassas tarama çarpanları (merkez = ilk taramanın önerisi). */
export function refineMults(lengthId, center) {
  const L = LENGTHS[lengthId];
  let c = clamp(center, MULT_MIN, MULT_MAX);
  return L.refine.offsets.map((o) => clamp(c * o, MULT_MIN, MULT_MAX));
}

/** Doğrulama çiftleri: [aday, karşılaştırma]. Aday ~mevcut sens ise ±%7 karşılaştırılır. */
export function validateMults(best) {
  const b = clamp(best, MULT_MIN, MULT_MAX);
  if (Math.abs(Math.log(b)) > 0.04) return [b, 1];
  return [b * 0.93, b * 1.075];
}

/** Planın yaklaşık süresi (saniye). */
export function estimateDuration(plan) {
  let s = 0;
  for (const st of plan.steps) {
    if (st.type === 'block') s += BLOCK_INTRO_SEC + st.scenarios.length * (st.runDur + RUN_OVERHEAD_SEC);
    else if (st.type === 'break') s += BREAK_SEC * 0.75;
    else if (st.type === 'phase') s += 6;
  }
  return s;
}

export function countRuns(plan) {
  return plan.steps.filter((s) => s.type === 'block').reduce((n, b) => n + b.scenarios.length, 0);
}
