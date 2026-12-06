// Oyun tanımları: yaw (derece/count), sens formatı, görsel FOV.
// Hesap DPI'dan bağımsız: uygulama ham mouse count'larını okur ve oyunun
// derece/count değerini birebir uygular. Bu yüzden DPI sorulmaz.

const DEG = Math.PI / 180;

/** Yatay FOV'u (verilen en-boy oranında) dikey FOV'a çevirir. */
export function hfovToVfov(hfovDeg, aspect) {
  return (2 * Math.atan(Math.tan((hfovDeg * DEG) / 2) / aspect)) / DEG;
}

/** Dikey FOV'u yatay FOV'a çevirir. */
export function vfovToHfov(vfovDeg, aspect) {
  return (2 * Math.atan(Math.tan((vfovDeg * DEG) / 2) * aspect)) / DEG;
}

export const GAMES = {
  cs2: {
    id: 'cs2',
    name: 'Counter-Strike 2',
    short: 'CS2',
    // Source/CS yaw: m_yaw 0.022 derece/count
    yaw: 0.022,
    sensLabel: 'Sensitivity',
    decimals: 2,
    min: 0.05,
    max: 10,
    defaultSens: 1.25,
    accent: '#f5a623',
    note: 'CS2 ham giriş (raw input) kullanır; Windows imleç hızı etkilemez.',
    // 4:3 tabanlı 90 yatay -> dikey ~73.74
    vfov(settings) {
      return hfovToVfov(90, 4 / 3);
    },
    supportsStretch: true,
  },
  valorant: {
    id: 'valorant',
    name: 'VALORANT',
    short: 'VAL',
    yaw: 0.07,
    sensLabel: 'Sensitivity',
    decimals: 3,
    min: 0.01,
    max: 10,
    defaultSens: 0.4,
    accent: '#ff4655',
    note: 'VALORANT hassasiyeti CS2 sensinin 3.1818\'e bölümüdür (0.07 / 0.022).',
    // 16:9'da sabit 103 yatay
    vfov() {
      return hfovToVfov(103, 16 / 9);
    },
  },
  apex: {
    id: 'apex',
    name: 'Apex Legends',
    short: 'APEX',
    // Source motoru: 0.022 derece/count (CS ile aynı ölçek)
    yaw: 0.022,
    sensLabel: 'Mouse Sensitivity',
    decimals: 2,
    min: 0.1,
    max: 20,
    defaultSens: 1.6,
    accent: '#da292a',
    note: 'Apex sensi CS2 sensiyle aynı ölçektedir. FOV sadece görüntüyü değiştirir, hipfire cm/360\'ı değiştirmez.',
    hasFov: true,
    fovMin: 70,
    fovMax: 110,
    defaultFov: 104,
    // Apex FOV kaydırıcısı 4:3 yatay derece cinsindendir
    vfov(settings) {
      const f = clamp(Number(settings.apexFov) || 104, 70, 110);
      return hfovToVfov(f, 4 / 3);
    },
  },
  fortnite: {
    id: 'fortnite',
    name: 'Fortnite',
    short: 'FN',
    // %1 başına 0.005555 derece/count (Valorant x 12.6 = Fortnite %)
    yaw: 0.005555,
    sensLabel: 'X / Y Hassasiyet (%)',
    decimals: 1,
    min: 0.1,
    max: 100,
    defaultSens: 6.5,
    accent: '#9d4dff',
    percent: true,
    hasY: true,
    note: 'Fortnite X ve Y hassasiyetini ayrı tutar; öneri ikisine de aynı oranda uygulanır. ADS/dürbün çarpanları (%) aynı kalabilir.',
    // Fortnite'ta FOV sabittir (80). Sadece görüntüyü etkiler.
    vfov() {
      return 80;
    },
  },
};

export const GAME_ORDER = ['cs2', 'valorant', 'apex', 'fortnite'];

export function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

/** Oyunun mevcut sensine göre derece/count (yatay ve dikey). */
export function degPerCount(gameId, sensX, sensY) {
  const g = GAMES[gameId];
  const sx = Number(sensX);
  const sy = g.hasY && Number(sensY) > 0 ? Number(sensY) : sx;
  return { x: g.yaw * sx, y: g.yaw * sy };
}

/** Bir oyundaki sensi diğer oyuna çevirir (aynı DPI, birebir cm/360). */
export function convertSens(fromGame, sens, toGame) {
  return (GAMES[fromGame].yaw * sens) / GAMES[toGame].yaw;
}

/** Bir tam tur (360 derece) için gereken count sayısı. DPI'ya bölünce inç/360 olur. */
export function countsPer360(gameId, sens) {
  return 360 / (GAMES[gameId].yaw * sens);
}

/** Oyunun ayar menüsünde girilebilecek biçimde yuvarlar. */
export function roundSens(gameId, value) {
  const d = GAMES[gameId].decimals;
  const f = Math.pow(10, d);
  return Math.round(value * f) / f;
}

export function formatSens(gameId, value) {
  const g = GAMES[gameId];
  const s = roundSens(gameId, value).toFixed(g.decimals);
  return g.percent ? s + '%' : s;
}

/** Ayarlardan görsel dikey FOV (derece). Kullanıcı elle girdiyse o geçerli. */
export function visualVfov(settings) {
  const g = GAMES[settings.game] || GAMES.cs2;
  if (settings.fovOverride && Number(settings.fovOverrideValue) > 0) {
    // Kullanıcı yatay FOV'u 16:9'a göre girer
    return hfovToVfov(clamp(Number(settings.fovOverrideValue), 50, 150), 16 / 9);
  }
  return g.vfov(settings);
}

export function validateSens(gameId, value) {
  const g = GAMES[gameId];
  const v = Number(value);
  if (!Number.isFinite(v)) return 'Geçerli bir sayı gir.';
  if (v < g.min || v > g.max) return `${g.short} için ${g.min} ile ${g.max} arasında bir değer gir.`;
  return null;
}
