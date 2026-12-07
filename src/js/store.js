// Ayarlar ve geçmiş (localStorage; Electron'da kalıcı userData klasöründe tutulur).
import { GAMES } from './games.js';

const SETTINGS_KEY = 'xr.settings.v1';
const HISTORY_KEY = 'xr.history.v1';
const MAX_HISTORY = 60;

export const DEFAULT_SETTINGS = {
  game: 'valorant',
  sens: { cs2: GAMES.cs2.defaultSens, valorant: GAMES.valorant.defaultSens, apex: GAMES.apex.defaultSens, fortnite: GAMES.fortnite.defaultSens },
  sensY: { fortnite: GAMES.fortnite.defaultSens },
  apexFov: GAMES.apex.defaultFov,
  cs2Stretch: false,
  fovOverride: false,
  fovOverrideValue: 103,
  crosshair: { color: '#00ffd0', length: 6, thickness: 2, gap: 4, dot: false, outline: true, outlineColor: '#000000' },
  targetColor: '#16e0ff',
  volume: 0.5,
  showFps: true,
  showWeapon: true,
  lastLength: 'medium',
  configured: false,
};

function deepMerge(base, over) {
  if (!over || typeof over !== 'object') return structuredClone(base);
  const out = Array.isArray(base) ? [] : {};
  for (const k of Object.keys(base)) {
    const b = base[k];
    const o = over[k];
    if (b && typeof b === 'object' && !Array.isArray(b)) out[k] = deepMerge(b, o);
    else out[k] = o === undefined ? b : o;
  }
  return out;
}

export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    return sanitize(deepMerge(DEFAULT_SETTINGS, raw ? JSON.parse(raw) : null));
  } catch {
    return structuredClone(DEFAULT_SETTINGS);
  }
}

/** Bozuk / eski ayar değerlerini varsayılana çeker (bilinmeyen oyun, sayı olmayan sens, ses vb.). */
function sanitize(s) {
  const d = DEFAULT_SETTINGS;
  if (!GAMES[s.game]) s.game = d.game;
  for (const id of Object.keys(GAMES)) {
    const v = Number(s.sens[id]);
    s.sens[id] = Number.isFinite(v) && v >= GAMES[id].min && v <= GAMES[id].max ? v : d.sens[id];
  }
  const fy = Number(s.sensY.fortnite);
  s.sensY.fortnite = Number.isFinite(fy) && fy >= GAMES.fortnite.min && fy <= GAMES.fortnite.max ? fy : d.sensY.fortnite;
  const vol = Number(s.volume);
  s.volume = Number.isFinite(vol) ? Math.min(1, Math.max(0, vol)) : d.volume;
  return s;
}

export function saveSettings(s) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
    return true;
  } catch {
    return false;
  }
}

export function loadHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    // Bilinmeyen oyunlu / bozuk kayıtlar geçmiş sayfasını çökertmesin
    return Array.isArray(arr) ? arr.filter((e) => e && typeof e === 'object' && GAMES[e.game]) : [];
  } catch {
    return [];
  }
}

export function addHistory(entry) {
  const h = loadHistory();
  h.unshift(entry);
  while (h.length > MAX_HISTORY) h.pop();
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(h));
    return true;
  } catch {
    // Yer kalmadıysa en eski kayıtları atıp tekrar dene
    while (h.length > 5) {
      h.pop();
      try {
        localStorage.setItem(HISTORY_KEY, JSON.stringify(h));
        return true;
      } catch {
        /* devam */
      }
    }
    return false;
  }
}

export function deleteHistory(id) {
  const h = loadHistory().filter((e) => e.id !== id);
  localStorage.setItem(HISTORY_KEY, JSON.stringify(h));
}
