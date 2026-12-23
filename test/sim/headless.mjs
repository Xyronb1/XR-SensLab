// Başsız (çizimsiz) simülasyon düzeneği: gerçek senaryo + analiz + oturum kodunu,
// gerçekçi bir insan motor modeliyle sahte saatte koşturur.
//
// İnsan modeli (el uzayında, mm):
//  - Tepki süresi ~N(200 ms, 25 ms)
//  - Her alt hareket minimum-jerk; süresi el mesafesine bağlı: T = 65 ms + 19.5*sqrt(h_mm)
//  - Mouse pad sınırı 280 mm: aşınca her kaldırma +280 ms (yavaş sensin bedeli)
//  - Uç nokta gürültüsü mesafeyle orantılı (%6 boyuna, %3 enine) + el titremesi tabanı
//    (0.15 mm -> açıya çevrilince hızlı sensde büyür: hızlı sensin bedeli)
//  - Tıklama anında el kayması ~N(0, 0.12 mm)
//  - Sens değişince alışma artığı: hareket = hedef * (sens/alışılmış)^0.15
//  - Takip: 110 ms algı gecikmesi, kısmi öngörü, hıza bağlı el gürültüsü (|v|^1.25)
//  - Isınma/yorulma: gürültü çarpanı oturum boyunca 1.10 -> 0.95 -> 1.01
import { Engine } from '../../src/js/engine.js';
import { createScenario } from '../../src/js/scenarios.js';
import { analyzeRun } from '../../src/js/analysis.js';
import { TestSession } from '../../src/js/session.js';
import { buildPlan } from '../../src/js/protocol.js';
import { makeRng, wrapDeg } from '../../src/js/util.js';
import { anglesOf } from '../../src/js/engine.js';

const DT = 1 / 240;
const DEG = Math.PI / 180;
const mj = (s) => (s <= 0 ? 0 : s >= 1 ? 1 : 10 * s ** 3 - 15 * s ** 4 + 6 * s ** 5);
export const silentSfx = new Proxy({}, { get: () => () => {} });

/** Sanal oyuncu tipleri: tek tip oyuncuya göre ayar yapıp kendimizi kandırmamak için. */
export const PROFILES = {
  orta: {},
  titrek: { tremor: 1.9 },
  bilek: { pad: 130, slow: 1.25 },
  daginik: { noise: 1.7, tremor: 1.2 },
};

export function makeHeadlessEngine() {
  const e = new Engine(null);
  e.simT = 1000;
  e._clock = () => e.simT;
  e.locked = true;
  return e;
}

export class SimPlayer {
  /**
   * @param {object} o { dpi, habitDeg, seed, adapt (0..1, 1 = tam alışmış), fatigue: () => çarpan }
   */
  constructor(o) {
    this.cpm = o.dpi / 25.4; // count / mm
    this.habitDeg = o.habitDeg;
    this.rng = makeRng(o.seed);
    this.residual = o.residual ?? 0.15;
    this.fatigue = o.fatigue || (() => 1);
    // Oyuncu tipi (varsayılanlar 1 = orta seviye oyuncu)
    this.tremor = o.tremor ?? 1; // el titremesi
    this.noise = o.noise ?? 1; // hareket gürültüsü
    this.slow = o.slow ?? 1; // el hızı (büyük = yavaş)
    this.pad = o.pad ?? 280; // tek hamlede kullanılan alan (mm)
    this.sc = null;
  }

  reset(sc) {
    this.sc = sc;
    this.state = 'react';
    this.until = 0;
    this.curTarget = null;
    this.move = null;
    this.firing = false;
    this.ou = [0, 0];
    this.trem = [0, 0];
  }

  gauss() {
    return this.rng.normal();
  }

  /** Senaryodaki aktif hedef: { key, yaw, pitch, r } */
  target(e) {
    const sc = this.sc;
    if (sc.target) return { key: sc.target.mesh.uuid, yaw: sc.target.yaw, pitch: sc.target.pitch, r: sc.p.r };
    if (sc.targets) {
      let best = null;
      let bd = Infinity;
      for (const t of sc.targets) {
        const d = Math.hypot(wrapDeg(t.yaw - e.yaw), t.pitch - e.aimPitch());
        if (d < bd) {
          bd = d;
          best = t;
        }
      }
      // Seçilen hedefi değiştirme (oyuncu bir hedefe kilitlenir)
      if (this.curTarget && sc.targets.some((t) => t.mesh.uuid === this.curTarget.key)) {
        const t = sc.targets.find((x) => x.mesh.uuid === this.curTarget.key);
        return { key: t.mesh.uuid, yaw: t.yaw, pitch: t.pitch, r: sc.p.r };
      }
      return best ? { key: best.mesh.uuid, yaw: best.yaw, pitch: best.pitch, r: sc.p.r } : null;
    }
    if (sc.bots) {
      if (this.curTarget) {
        const b = sc.bots.find((x) => x.obj.uuid === this.curTarget.key && x.alive);
        if (b) return { key: b.obj.uuid, yaw: b.chestAng[0], pitch: b.chestAng[1], r: b.angR };
      }
      let best = null;
      let bd = Infinity;
      for (const b of sc.bots) {
        if (!b.alive) continue;
        const d = Math.hypot(wrapDeg(b.chestAng[0] - e.yaw), b.chestAng[1] - e.aimPitch());
        if (d < bd) {
          bd = d;
          best = b;
        }
      }
      return best ? { key: best.obj.uuid, yaw: best.chestAng[0], pitch: best.chestAng[1], r: best.angR } : null;
    }
    return null;
  }

  planMove(e, t, tg) {
    const deg = e.degX;
    const dy = wrapDeg(tg.yaw - e.yaw);
    const dp = tg.pitch - e.aimPitch();
    const cosP = Math.cos(e.aimPitch() * DEG);
    const D = Math.hypot(dy * cosP, dp);
    const h = D / (deg * this.cpm); // el mesafesi (mm)
    const fat = this.fatigue();
    const g = Math.pow(deg / this.habitDeg, this.residual) * (1 + 0.015 * this.gauss());
    const tremA = 0.15 * this.tremor * this.cpm * deg;
    const ux = D > 1e-6 ? (dy * cosP) / D : 1;
    const uy = D > 1e-6 ? dp / D : 0;
    const along = (0.06 * this.noise * D + tremA) * fat * this.gauss();
    const perp = (0.03 * this.noise * D + tremA) * fat * this.gauss();
    const ex = dy * cosP * g + along * ux - perp * uy;
    const ey = dp * g + along * uy + perp * ux;
    let T = 0.065 + 0.0195 * this.slow * Math.sqrt(Math.max(0, h));
    const lifts = Math.max(0, Math.ceil(h / this.pad) - 1);
    T += lifts * 0.28;
    this.move = { t0: t, T, fy: e.yaw, fp: e.pitch, dy: ex / cosP, dp: ey };
    this.state = 'moving';
  }

  clickJitter(e) {
    const a = 0.12 * this.tremor * this.cpm * e.degX * this.fatigue();
    e.yaw += a * this.gauss();
    e.pitch += a * this.gauss();
  }

  /** Bir zaman adımı (scenario.update'ten ÖNCE çağrılır). */
  step(e, t) {
    const sc = this.sc;
    if (!sc || !sc.active) return;
    if (sc.rec) return this.trackStep(e, t);
    const tg = this.target(e);
    if (!tg) {
      if (this.firing) {
        this.firing = false;
        sc.mouseUp?.(0, t);
      }
      return;
    }
    if (!this.curTarget || this.curTarget.key !== tg.key) {
      const fresh = !this.curTarget || !sc.bots;
      this.curTarget = tg;
      this.move = null;
      this.state = 'react';
      // Spray'de transfer sırasında tepki daha kısa (sıradaki hedef zaten görülüyor)
      this.until = t + (sc.bots && !fresh ? 0.12 : Math.max(0.13, 0.2 + 0.025 * this.gauss()));
    }
    this.curTarget = tg;
    if (this.state === 'react' || this.state === 'dwell') {
      if (sc.bots) this.sprayServo(e, t, tg);
      if (t < this.until) return;
      const err = Math.hypot(wrapDeg(tg.yaw - e.yaw) * Math.cos(tg.pitch * DEG), tg.pitch - e.aimPitch());
      if (this.state === 'dwell') {
        if (sc.bots) {
          if (err <= tg.r * 0.9) {
            if (!this.firing) {
              this.firing = true;
              sc.mouseDown(0, t);
            }
            return; // servo tepmeyi telafi ederek nişanı tutar
          }
          this.planMove(e, t, tg);
          return;
        }
        if (err <= tg.r * 0.85) {
          this.clickJitter(e);
          sc.mouseDown(0, t);
          sc.mouseUp?.(0, t);
          // isabet olduysa hedef değişir; olmadıysa kısa düzeltme
          this.state = 'react';
          this.until = t + 0.05;
          return;
        }
      }
      this.planMove(e, t, tg);
      return;
    }
    if (this.state === 'moving') {
      const m = this.move;
      const s = (t - m.t0) / m.T;
      const k = mj(s);
      e.yaw = m.fy + m.dy * k;
      e.pitch = m.fp + m.dp * k;
      if (s >= 1) {
        this.state = 'dwell';
        this.until = t + 0.07;
      }
    }
  }

  /** Spray sırasında tepme telafisi ve küçük düzeltmeler (servo). */
  sprayServo(e, t, tg) {
    if (!this.firing) return;
    const dy = wrapDeg(tg.yaw - e.yaw);
    const dp = tg.pitch - e.aimPitch();
    const k = 9 * DT;
    e.yaw += dy * k;
    e.pitch += dp * k;
    const err = Math.hypot(dy, dp);
    if (err > tg.r * 2.2) {
      this.firing = false;
      this.sc.mouseUp?.(0, t);
    }
  }

  /** Takip kontrolcüsü: gecikmeli algı + öngörü + hıza bağlı el gürültüsü. */
  trackStep(e, t) {
    const sc = this.sc;
    const R = sc.rec;
    const n = R.t.length;
    if (n < 3) return;
    const rt = t - sc.t0;
    const tau = 0.11;
    // gecikmeli örnek indeksi
    let i = n - 1;
    while (i > 0 && R.t[i] > rt - tau) i--;
    const j = Math.max(0, i - 6); // ~25 ms önce
    const dtv = R.t[i] - R.t[j] || DT;
    const vy = wrapDeg(R.ty[i] - R.ty[j]) / dtv;
    const vp = (R.tp[i] - R.tp[j]) / dtv;
    const ey = wrapDeg(R.ty[i] + vy * (tau + 0.0125) * 0.95 - e.yaw);
    const ep = R.tp[i] + vp * (tau + 0.0125) * 0.95 - e.aimPitch();
    const Kp = 7;
    const g = Math.pow(e.degX / this.habitDeg, this.residual);
    let cy = (vy + Kp * ey) * g;
    let cp = (vp + Kp * ep) * g;
    // el hızı (mm/s) ve sınırı
    const k = e.degX * this.cpm;
    let hy = cy / k;
    let hp = cp / k;
    const hs = Math.hypot(hy, hp);
    const hmax = 1200 / this.slow;
    if (hs > hmax) {
      hy *= hmax / hs;
      hp *= hmax / hs;
    }
    // hıza bağlı gürültü (OU, 60 ms)
    const fat = this.fatigue();
    const sd = (0.6 + 0.12 * Math.hypot(hy, hp)) * this.noise * fat;
    const a = Math.exp(-DT / 0.06);
    const b = Math.sqrt(1 - a * a) * sd;
    this.ou[0] = a * this.ou[0] + b * this.gauss();
    this.ou[1] = a * this.ou[1] + b * this.gauss();
    // titreme (pozisyon, 30 ms)
    const tremSd = 0.22 * this.tremor * k * fat;
    const a2 = Math.exp(-DT / 0.03);
    const b2 = Math.sqrt(1 - a2 * a2) * tremSd;
    const oy = this.trem[0];
    const op = this.trem[1];
    this.trem[0] = a2 * oy + b2 * this.gauss();
    this.trem[1] = a2 * op + b2 * this.gauss();
    e.yaw += (hy + this.ou[0]) * k * DT + (this.trem[0] - oy);
    e.pitch += (hp + this.ou[1]) * k * DT + (this.trem[1] - op);
  }
}

/** Tek koşuyu sonuna kadar oynatır ve analyzeRun sonucunu döndürür. */
export function playRun(e, player, id, { game, duration, seed, mult = 1, phase = 'sweep' }) {
  const sc = createScenario(id, e, { game, duration, seed, sfx: silentSfx });
  e.setScenario(sc);
  sc.preview();
  sc.begin();
  player.reset(sc);
  let ended = false;
  sc.onEnd = () => {
    ended = true;
  };
  let guard = 0;
  while (!ended && guard++ < duration * 300) {
    e.simT += DT;
    player.step(e, e.simT);
    e.step(e.simT, DT);
  }
  const data = sc.finish();
  e.setScenario(null);
  return analyzeRun({ id: `${id}-${seed}`, scenario: id, mult, phase, duration, ...data });
}

/**
 * Tam test oturumunu gerçek TestSession ile koşturur.
 * player.habitDeg = oyuncunun mevcut sensi (derece/count)
 */
export async function runSession({ game, lengthId, baseSens, dpi = 800, seed, yaw, profile = {} }) {
  const e = makeHeadlessEngine();
  const plan = buildPlan(game, lengthId, seed);
  const settings = { game, sens: { [game]: baseSens }, sensY: { fortnite: baseSens } };
  let sess = null;
  const player = new SimPlayer({
    ...profile,
    dpi,
    habitDeg: yaw * baseSens,
    seed: seed * 31 + 7,
    fatigue: () => {
      const tn = sess ? sess.order / sess.totalRuns : 0;
      return 1.1 - 0.15 * Math.min(1, tn / 0.4) + 0.06 * Math.max(0, tn - 0.7) / 0.3;
    },
  });
  const ui = {
    phaseCard: async () => {},
    blockCard: async () => {},
    breakCard: async () => {},
    runFlash: async () => {},
    pauseCard: async () => 'quit',
    countdown: async () => true,
  };
  sess = new TestSession({ engine: e, ui, settings, plan, sfx: silentSfx });
  // Saat pompası: aktif senaryo varken zamanı ilerlet
  let stop = false;
  let lastSc = null;
  const pump = () =>
    new Promise((resolve) => {
      const tick = () => {
        if (stop) return resolve();
        const sc = e.scenario;
        if (sc && sc.active) {
          if (sc !== lastSc) {
            lastSc = sc;
            player.reset(sc);
          }
          for (let k = 0; k < 2400 && sc.active; k++) {
            e.simT += DT;
            player.step(e, e.simT);
            e.step(e.simT, DT);
          }
        }
        setImmediate(tick);
      };
      tick();
    });
  const pumping = pump();
  const out = await sess.run();
  stop = true;
  await pumping;
  return { out, sess };
}
