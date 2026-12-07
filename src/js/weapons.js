// Antrenman silahları: atış hızı, şarjör, tepme ve 3D model tipi.
//
// Doğruluk notu: atış hızı / şarjör / doldurma süreleri oyunlardaki değerlere
// yakın seçildi (yaklaşık; oyun güncellemeleriyle değişebilir). Otomatik silahların
// sprey desenleri oyundaki desenlerin BİREBİR kopyası değildir; yön ve şiddet
// olarak benzer (ör. AK: önce yukarı, sonra sola, sonra sağa). 3D modeller
// oyun dosyası değildir; bu uygulama için basit şekillerden çizilmiş özgün modellerdir.
//
// keys: [mermi no, yatay°, dikey°] kümülatif nişan kayması; aralar doğrusal doldurulur.
// Pozitif yatay = sağa, pozitif dikey = yukarı.

function expand(n, keys) {
  const out = [];
  for (let i = 0; i < n; i++) {
    let k = 0;
    while (k < keys.length - 2 && keys[k + 1][0] <= i) k++;
    const [i0, y0, p0] = keys[k];
    const [i1, y1, p1] = keys[Math.min(k + 1, keys.length - 1)];
    const f = i1 > i0 ? Math.min(1, Math.max(0, (i - i0) / (i1 - i0))) : 0;
    out.push([y0 + (y1 - y0) * f, p0 + (p1 - p0) * f]);
  }
  return out;
}

/**
 * Otomatik silah. k: desen ölçeği (telafi etmeden gövdede kalmayacak kadar sert).
 * model: viewmodel tipi ve renkleri.
 */
function auto(id, name, desc, rpm, mag, reload, keys, k, model) {
  const scaled = keys.map(([i, y, p]) => [i, y * k, p * k]);
  return { id, name, desc, type: 'auto', interval: 60 / rpm, mag, reload, offsets: expand(mag, scaled), resetT: 0.35, recover: 9, model };
}

/**
 * Yarı otomatik tabanca: her tık bir mermi. Her atış nişanı kick kadar yukarı
 * (ve biraz yana) iter, nişan hızla geri döner. Hızlı spam = mermiler yukarı kaçar.
 */
/**
 * Mermi mermi kümülatif desen (birimsiz [x, y] listesi, x sağa +, y yukarı +), toplam dikey
 * tırmanış "climbDeg" derece olacak şekilde ölçeklenir.
 */
function autoRaw(id, name, desc, rpm, mag, reload, pts, climbDeg, model) {
  const maxY = Math.max(...pts.map((q) => q[1]));
  const k = climbDeg / maxY;
  const offsets = [];
  for (let i = 0; i < mag; i++) {
    const q = pts[Math.min(i, pts.length - 1)];
    offsets.push([q[0] * k, q[1] * k]);
  }
  return { id, name, desc, type: 'auto', interval: 60 / rpm, mag, reload, offsets, resetT: 0.4, recover: 9, model };
}

// CS2 AK-47 mermi deseni (kümülatif). Şekil: topluluk sprey eğitmenlerinde kullanılan 30 mermilik
// listeden (github.com/captainzero93/cs2-ak-aim-train); ölçek: ölçülen toplam dikey tırmanış
// ~11.06°, yatay yayılma ~7.1° (turbosmurfs.gg, 2023). Oyun dosyasından birebir alınmış değildir.
const AK_PTS = [
  [0, 0], [-4, 7], [0, 26], [-3, 55], [-4, 86], [9, 117], [17, 145], [30, 166], [13, 178], [-29, 175],
  [-50, 177], [-38, 188], [-53, 195], [-79, 187], [-82, 191], [-42, 192], [-23, 199], [-9, 209], [18, 209], [51, 199],
  [30, 197], [37, 200], [30, 209], [22, 213], [41, 210], [46, 216], [26, 215], [-7, 211], [-52, 190], [-66, 191],
];

function pistol(id, name, desc, rpm, mag, reload, kick, kickYaw, recover, dmg, model) {
  return { id, name, desc, type: 'semi', interval: 60 / rpm, mag, reload, kick, kickYaw, maxKick: kick * 5, recover, resetT: 0.3, dmg, model };
}

export const WEAPONS = {
  // ---------------------------------------------------------------- CS2
  cs_ak: autoRaw('cs_ak', 'AK-47', '600 atış/dk, 30 mermi. İlk ~9 mermi dik yukarı (~11°), sonra sola, sonra sağa, sonda tekrar sola kayar. Telafi: önce aşağı, sonra sağa, sonra sola çek.', 600, 30, 2.4,
    AK_PTS, 11.06,
    { variant: 'ak47', kind: 'ak', body: '#2b2e33', accent: '#8a4b22', mag: '#b0561e' }),
  cs_m4: auto('cs_m4', 'M4A4', '666 atış/dk, 30 mermi. AK-47 deseninden yumuşak: ~9° dikey tırmanış, sonra sağ-sol salınım (şekil yaklaşık).', 666, 30, 3.1,
    [[0, 0, 0], [1, 0, 0.4], [5, 0, 3.2], [10, 0.5, 6.9], [15, 2.6, 8.1], [20, -1.3, 8.6], [25, -3.6, 8.9], [29, 0.4, 9.06]], 1,
    { variant: 'm4a4', kind: 'rifle', body: '#1f2226', accent: '#3a3f46', mag: '#2a2d31' }),
  cs_smg: auto('cs_smg', 'MP9', '857 atış/dk, 30 mermi. Hızlı atış, düşük ama titrek tepme.', 857, 30, 2.1,
    [[0, 0, 0], [3, 0.1, 1.0], [10, 0.4, 2.8], [20, -0.8, 3.3], [29, 0.6, 3.5]], 1.35,
    { variant: 'mp9', kind: 'smg', body: '#24272b', accent: '#3d434a', mag: '#1b1d20' }),
  cs_usp: pistol('cs_usp', 'USP-S', 'Susturuculu, yarı otomatik, 12 mermi. İlk mermi çok isabetli; spam yaparsan nişan yukarı kaçar.', 352, 12, 2.2, 1.1, 0.25, 5.5, { head: 140, body: 35 },
    { variant: 'usps', kind: 'pistol', body: '#2a2d31', accent: '#1a1c1f', suppressor: true }),
  // ---------------------------------------------------------------- Valorant
  val_heavy: auto('val_heavy', 'Vandal', '9.75 atış/sn, 25 mermi. İlk 2-3 mermi neredeyse düz, sonra yukarı ve yanlara.', 585, 25, 2.5,
    [[0, 0, 0], [2, 0, 0.15], [5, 0, 1.6], [10, -0.3, 3.8], [15, 0.9, 4.4], [20, -0.9, 4.7], [24, 0.5, 4.9]], 1.2,
    { variant: 'val_rifle_heavy', kind: 'rifle', body: '#262321', accent: '#6b5a44', mag: '#2e2a26' }),
  val_fast: auto('val_fast', 'Phantom', '11 atış/sn, 30 mermi. Daha hızlı atış, daha yumuşak tırmanış.', 660, 30, 2.5,
    [[0, 0, 0], [3, 0, 0.2], [8, 0, 2.4], [14, -0.8, 3.4], [20, 0.8, 3.8], [29, -0.5, 4.1]], 1.35,
    { variant: 'val_rifle_fast', kind: 'rifle', body: '#1e2023', accent: '#454b53', mag: '#26292d', suppressor: true }),
  val_ghost: pistol('val_ghost', 'Ghost', 'Susturuculu, yarı otomatik, 6.75 atış/sn, 15 mermi. Hafif tepme, hızlı toparlanma.', 405, 15, 1.5, 0.95, 0.2, 5.5, { head: 105, body: 30 },
    { variant: 'val_pistol', kind: 'pistol', body: '#30343a', accent: '#1d2024', suppressor: true }),
  // ---------------------------------------------------------------- Apex
  apex_ar: auto('apex_ar', 'R-301', '~13.5 atış/sn, 18 mermi (temel şarjör). Yukarı ve hafif sağa sabit tırmanış.', 810, 18, 2.4,
    [[0, 0, 0], [6, 0.2, 1.4], [12, 0.7, 2.3], [17, 0.2, 2.7]], 1.4,
    { variant: 'apex_ar', kind: 'rifle', body: '#2c2f33', accent: '#c46a1c', mag: '#2a2c30' }),
  apex_smg: auto('apex_smg', 'R-99', '~18 atış/sn, 20 mermi. Çok hızlı, sola-sağa titreyen kısa desen.', 1080, 20, 1.8,
    [[0, 0, 0], [5, 0.4, 1.6], [10, -0.3, 2.6], [19, 0.6, 3.4]], 1.35,
    { variant: 'apex_smg', kind: 'smg', body: '#2a2d31', accent: '#5d6670', mag: '#1e2023' }),
  apex_p2020: pistol('apex_p2020', 'P2020', 'Yarı otomatik, 14 mermi (yaklaşık). Hızlı tık, orta tepme.', 420, 14, 1.25, 1.0, 0.3, 5, { head: 27, body: 18 },
    { variant: 'apex_pistol', kind: 'pistol', body: '#3a3d42', accent: '#22252a', suppressor: false }),
  // ---------------------------------------------------------------- Fortnite
  fn_ar: auto('fn_ar', 'Saldırı Tüfeği', '~5.5 atış/sn, 30 mermi. Yavaş atış, hafif tırmanış; kısa seri atışlara uygun.', 330, 30, 2.2,
    [[0, 0, 0], [10, 0.2, 1.0], [29, 0.5, 1.6]], 1,
    { variant: 'fn_ar', kind: 'rifle', body: '#3b3f46', accent: '#5a8fd6', mag: '#2f3338' }),
  fn_pistol: pistol('fn_pistol', 'Tabanca', 'Yarı otomatik, ~6.75 atış/sn, 16 mermi (yaklaşık). Hafif tepme.', 405, 16, 1.5, 0.8, 0.25, 5.5, { head: 38, body: 25 },
    { variant: 'fn_pistol', kind: 'pistol', body: '#454a52', accent: '#2a2e33', suppressor: false }),
};

/** Sprey modlarında seçilebilen otomatik silahlar (ilk = varsayılan tüfek). */
export const GAME_WEAPONS = {
  cs2: ['cs_ak', 'cs_m4', 'cs_smg'],
  valorant: ['val_heavy', 'val_fast'],
  apex: ['apex_ar', 'apex_smg'],
  fortnite: ['fn_ar'],
};

/**
 * Tabanca modunda kullanılan tabancalar. dmg: 100 HP'lik zırhsız/kalkansız bota
 * kafa ve gövde hasarı (yakın-orta mesafe, yaklaşık; oyun yamalarıyla değişebilir).
 */
export const GAME_PISTOLS = {
  cs2: ['cs_usp'],
  valorant: ['val_ghost'],
  apex: ['apex_p2020'],
  fortnite: ['fn_pistol'],
};

/**
 * Tepme durumu: atış sırası, şarjör ve geri toparlanma.
 * Nişan kayması engine.recoil / engine.recoilYaw ile uygulanır (mermi nişangahın gittiği yere gider).
 * Silah modeli varsa (engine.vm) atış ve doldurma animasyonlarını da tetikler.
 */
export class Recoil {
  constructor(engine, weaponId, rng = Math.random) {
    this.e = engine;
    this.w = WEAPONS[weaponId];
    if (!this.w) throw new Error(`Bilinmeyen silah: ${weaponId}`);
    this.rng = rng;
    this.idx = 0;
    this.ammo = this.w.mag;
    this.reloadUntil = -1;
    this.lastShot = -Infinity;
  }

  get interval() {
    return this.w.interval;
  }

  get semi() {
    return this.w.type === 'semi';
  }

  reloading(rt) {
    if (this.reloadUntil > 0 && rt >= this.reloadUntil) {
      this.reloadUntil = -1;
      this.ammo = this.w.mag;
    }
    return this.reloadUntil > 0;
  }

  canFire(rt) {
    return !this.reloading(rt) && this.ammo > 0;
  }

  /** Yarı otomatik için: şarjör + atış hızı sınırı (tık spamı en fazla bu hızda atar). */
  ready(rt) {
    return this.canFire(rt) && rt - this.lastShot >= this.w.interval - 1e-9;
  }

  _startReload(rt) {
    this.reloadUntil = rt + this.w.reload;
    this.e.vm?.reload(this.w.reload);
  }

  /**
   * Bir mermi atıldı (mermi bu çağrıdan ÖNCE mevcut nişan yönünde atılmış sayılır):
   * bir sonraki merminin gideceği kaymayı uygula. İlk mermi tam nişangaha gider.
   */
  shot(rt) {
    if (this.semi) {
      const w = this.w;
      this.e.recoil = Math.min(w.maxKick, this.e.recoil + w.kick);
      const lim = w.kickYaw * 3;
      this.e.recoilYaw = Math.max(-lim, Math.min(lim, this.e.recoilYaw + (this.rng() * 2 - 1) * w.kickYaw));
    } else {
      const o = this.w.offsets[Math.min(this.idx + 1, this.w.offsets.length - 1)];
      this.e.recoilYaw = o[0];
      this.e.recoil = o[1];
    }
    this.idx++;
    this.ammo--;
    this.lastShot = rt;
    this.e.vm?.shot();
    if (this.ammo <= 0) this._startReload(rt);
  }

  /** Otomatikte ateş kesilince, tabancada her zaman nişan başa döner. */
  recover(rt, dt, firing) {
    if (!this.semi && firing && !this.reloading(rt)) return;
    const k = Math.exp(-this.w.recover * dt);
    this.e.recoil *= k;
    this.e.recoilYaw *= k;
    if (rt - this.lastShot > this.w.resetT) this.idx = 0;
  }

  reload(rt) {
    this.reloading(rt);
    if (this.ammo < this.w.mag && this.reloadUntil < 0) this._startReload(rt);
  }
}
