// Test protokolü: senaryo bilgileri, oyun ağırlıkları ve süre planları.
import { makeRng, shuffle } from './util.js';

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

// Kör başlangıç sensleri: ln ölçeğinde eşit aralıklı, mevcut sensin ~%64-%157'si.
const START_MULTS = [0.64, 0.8, 1.0, 1.25, 1.57];

// Süre planları. sweep: herkes için aynı başlangıç; adapt: her blokta o ana kadarki sonuçlara
// göre en çok bilgi verecek sens seçilir. settle: önerideki beklenen kayıp (ln) bunun altına
// inince kalan bloklar atlanır.
export const LENGTHS = {
  quick: {
    id: 'quick',
    name: 'Hızlı',
    desc: 'Oyunun en önemli 4 senaryosu, kısa koşular. İyi bir ilk tahmin; hata payı en büyük olan test.',
    warmup: { n: 1, dur: 20 },
    sweep: { mults: START_MULTS, k: 4, dur: 14 },
    adapt: { n: 3, k: 4, dur: 14 },
    breakEveryBlocks: 99,
    quick: true,
  },
  short: {
    id: 'short',
    name: 'Kısa',
    desc: '4 senaryo, uzun koşular. Hızlı testten belirgin daha güvenilir.',
    warmup: { n: 2, dur: 45 },
    sweep: { mults: START_MULTS, k: 4, dur: 35 },
    adapt: { n: 5, k: 4, dur: 35 },
    settle: 0.008,
    breakEveryBlocks: 4,
  },
  medium: {
    id: 'medium',
    name: 'Orta',
    desc: '5 senaryo. Süre ve güven arasında önerilen denge.',
    warmup: { n: 3, dur: 45 },
    sweep: { mults: START_MULTS, k: 5, dur: 37 },
    adapt: { n: 6, k: 5, dur: 37 },
    settle: 0.008,
    breakEveryBlocks: 4,
  },
  long: {
    id: 'long',
    name: 'Uzun',
    desc: 'Oyunun 7 senaryosunun hepsi. En dar hata payı, dinlenmiş kafayla yapılmalı.',
    warmup: { n: 4, dur: 45 },
    sweep: { mults: START_MULTS, k: 7, dur: 38 },
    adapt: { n: 8, k: 7, dur: 38 },
    settle: 0.004,
    breakEveryBlocks: 3,
  },
};

export const RUN_OVERHEAD_SEC = 5; // geri sayım + koşu arası geçiş
export const BLOCK_INTRO_SEC = 5;
export const BREAK_SEC = 60;

function rotate(arr, k) {
  const n = arr.length;
  const s = ((k % n) + n) % n;
  return arr.slice(s).concat(arr.slice(0, s));
}

/**
 * Testin adım listesini oluşturur. Uyarlanır blokların çarpanı test sırasında,
 * o ana kadarki sonuçlara göre belirlenir (multRef).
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
    const scen = rotate(sweepScen, i);
    steps.push({ type: 'block', phase: 'sweep', mult: m, scenarios: scen, runDur: L.sweep.dur, blockNo: blockNo++ });
    sinceBreak++;
  });

  steps.push({ type: 'phase', phase: 'adapt', title: 'Uyarlanır Tarama', text: 'Sıradaki sensi artık senin sonuçların seçiyor: her blokta en çok bilgi verecek değer denenir. Yine kör.' });
  const adaptScen = order.slice(0, L.adapt.k);
  for (let i = 0; i < L.adapt.n; i++) {
    if (sinceBreak >= L.breakEveryBlocks) {
      steps.push({ type: 'break', seconds: BREAK_SEC });
      sinceBreak = 0;
    }
    steps.push({ type: 'block', phase: 'adapt', multRef: { kind: 'adapt', i }, scenarios: rotate(adaptScen, i + 1), runDur: L.adapt.dur, blockNo: blockNo++ });
    sinceBreak++;
  }
  steps.push({ type: 'done' });
  return { gameId, lengthId, seed, steps };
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
