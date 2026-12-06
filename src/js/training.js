// Antrenman modları (sens bulma testine girmez): sprey atma, kafadan tek tık,
// peek tepkisi, refleks ve yakın takip. Her mod summary() ile kendi sonuç satırlarını üretir.
import * as THREE from '../../node_modules/three/build/three.module.js';
import { createScenario, BaseScenario, HeadTrackScenario, placeTarget } from './scenarios.js';
import { anglesOf, posFromAngles } from './engine.js';
import { Recoil, GAME_WEAPONS, GAME_PISTOLS } from './weapons.js';
import { analyzeTrack } from './analysis.js';
import { PeekScenario, PEEK_PARAMS } from './peek.js';
import { wrapDeg, clamp, mean, median } from './util.js';

const DEG = Math.PI / 180;
const g4 = (game, t) => t[game] ?? t.default;

export const TRAINING_PARAMS = {
  spraytrain: (g) => ({ dist: g4(g, { apex: 12, fortnite: 12, default: 10 }), pause: 0.45 }),
  headshot: (g) => ({
    dmin: g4(g, { cs2: 12, valorant: 10, apex: 8, fortnite: 6 }),
    dmax: g4(g, { cs2: 26, valorant: 22, apex: 18, fortnite: 15 }),
    headR: g4(g, { cs2: 0.15, valorant: 0.15, default: 0.2 }),
    strafe: g4(g, { apex: 4.2, fortnite: 4.5, default: 3.2 }),
    ttl: 3,
    yawSpan: 38,
  }),
  peek: PEEK_PARAMS,
  reflex: (g) => ({ r: g4(g, { cs2: 1.4, valorant: 1.4, default: 1.6 }), life: g4(g, { cs2: 0.85, valorant: 0.85, default: 1.0 }), yawSpan: 32, pmin: -4, pmax: 14 }),
  pistol: (g) => ({
    dmin: g4(g, { cs2: 10, valorant: 9, apex: 7, fortnite: 6 }),
    dmax: g4(g, { cs2: 22, valorant: 20, apex: 15, fortnite: 13 }),
    headR: g4(g, { cs2: 0.15, valorant: 0.15, default: 0.2 }),
    strafe: g4(g, { apex: 4.2, fortnite: 4.5, default: 3.0 }),
    ttl: g4(g, { apex: 5, fortnite: 5, default: 4 }),
    yawSpan: 34,
  }),
  closetrack: (g) => ({ dist: 5.5, headR: 0.14, vmax: g4(g, { apex: 7.0, fortnite: 7.5, default: 6.0 }), accelT: 0.09, chest: true, jump: 0.7 }),
};

// İnsanın görsel tepki süresi ~100 ms'nin altına inemez: daha hızlı vuruş tahmin/spam sayılır,
// isabet olarak sayılır ama tepki istatistiklerine girmez.
const MIN_HUMAN_RT = 0.1;
const fmtMs = (s) => (Number.isFinite(s) ? `${Math.round(s * 1000)} ms` : '—');
const pct = (a, b) => (b > 0 ? `${Math.round((a / b) * 100)}%` : '—');

/** Ateş eden modlar için ortak sabit malzeme ve küçük yardımcılar. */
function basicMat(color, opts = {}) {
  return new THREE.MeshBasicMaterial({ color, ...opts });
}

// ---------------------------------------------------------------------------
// Sprey atma: tek bot, seçilen silahın tepme deseni, arkada mermi izleri
// ---------------------------------------------------------------------------
class SprayControlScenario extends BaseScenario {
  constructor(engine, opts) {
    super(engine, opts);
    this.gun = new Recoil(engine, opts.weapon || GAME_WEAPONS[this.game][0]);
    this.firing = false;
    this.lastShot = -1;
    this.bullets = []; // { spray, idx, hit: 0/1/2, dev }
    this.sprays = []; // { n, hits }
    this.cur = null;
    this.decals = [];
    this.decalIdx = 0;
  }

  preview() {
    super.preview();
    const u = { bodyRadius: 0.3, headRadius: 0.15 };
    this.bot = this.track(this.e.makeBot({ ...u, bodyColor: '#2b3650' }));
    this.board = this.track(new THREE.Mesh(new THREE.PlaneGeometry(3.4, 3.2), basicMat('#0d1420', { transparent: true, opacity: 0.85 })));
    this.e.scene.add(this.board);
    const dm = basicMat('#ffcc33');
    for (let i = 0; i < 40; i++) {
      const m = this.track(new THREE.Mesh(this.e._sphereGeo, dm));
      m.scale.setScalar(0.03);
      m.visible = false;
      this.e.scene.add(m);
      this.decals.push(m);
    }
    this._placeBot(this.rng.range(-14, 14));
    const a = anglesOf(this.chest);
    this.e.yaw = a.yaw;
    this.e.pitch = a.pitch;
  }

  _placeBot(yaw) {
    const d = this.p.dist;
    const b = this.bot;
    b.position.set(Math.sin(yaw * DEG) * d, this.e.floorY, -Math.cos(yaw * DEG) * d);
    b.rotation.y = -yaw * DEG;
    const u = b.userData;
    this.a = new THREE.Vector3(0, u.bodyRadius, 0).add(b.position);
    this.b = new THREE.Vector3(0, u.bodyHeight - u.bodyRadius, 0).add(b.position);
    this.head = new THREE.Vector3(0, u.head.position.y, 0).add(b.position);
    this.chest = new THREE.Vector3(0, u.bodyHeight * 0.62, 0).add(b.position);
    // Arka pano botun 0.5 m arkasında, kameraya dönük
    const bd = d + 0.5;
    this.board.position.set(Math.sin(yaw * DEG) * bd, this.e.floorY + 1.4, -Math.cos(yaw * DEG) * bd);
    this.board.rotation.set(0, -yaw * DEG, 0);
    this.boardN = new THREE.Vector3(-Math.sin(yaw * DEG), 0, Math.cos(yaw * DEG));
    this.yawPos = yaw;
  }

  _clearDecals() {
    for (const m of this.decals) m.visible = false;
    this.decalIdx = 0;
  }

  _decal() {
    const dir = this.e.aimDir(this.e._v1);
    const den = dir.dot(this.boardN);
    if (Math.abs(den) < 1e-6) return;
    const t = this.board.position.dot(this.boardN) / den;
    if (t <= 0) return;
    const m = this.decals[this.decalIdx % this.decals.length];
    this.decalIdx++;
    m.position.copy(dir).multiplyScalar(t - 0.02);
    m.visible = true;
  }

  _shoot(t) {
    const rt = this.rel(t);
    if (!this.cur || rt - this.lastShotT > this.p.pause) {
      this.cur = { n: 0, hits: 0 };
      this.sprays.push(this.cur);
      this._clearDecals();
    }
    const u = this.bot.userData;
    let hit = 0;
    if (this.e.sphereHit(this.head, u.headRadius).hit) hit = 2;
    else if (this.e.capsuleHit(this.a, this.b, u.bodyRadius)) hit = 1;
    const dev = this.e.sphereHit(this.chest, 0.01).ang;
    this.bullets.push({ spray: this.sprays.length - 1, idx: this.cur.n, hit, dev });
    this.cur.n++;
    if (hit) this.cur.hits++;
    this._decal();
    if (hit) this.sfx.hit();
    else this.sfx.shot();
    this.lastShotT = rt;
    this.gun.shot(rt);
    if (this.gun.ammo <= 0) this.needMove = true;
  }

  update(t, dt) {
    if (!this.active) return;
    const rt = this.rel(t);
    if (this.firing) {
      while (rt - this.lastShot >= this.gun.interval && this.gun.canFire(rt)) {
        this.lastShot += this.gun.interval;
        if (rt - this.lastShot > this.gun.interval) this.lastShot = rt;
        this._shoot(t);
      }
    }
    this.gun.recover(rt, dt, this.firing);
    // Şarjör bitince bot yer değiştirir (yeni tur): yeniden nişan almak gerekir
    if (this.needMove && !this.gun.reloading(rt)) {
      this.needMove = false;
      let y = this.yawPos;
      while (Math.abs(y - this.yawPos) < 8) y = this.rng.range(-22, 22);
      this._placeBot(y);
    }
    this.checkEnd(t);
  }

  mouseDown(button, t) {
    if (!this.active || button !== 0) return;
    this.firing = true;
    const rt = this.rel(t);
    if (!this.gun.canFire(rt)) return;
    if (rt - this.lastShot >= this.gun.interval) {
      this.lastShot = rt;
      this._shoot(t);
    }
  }

  mouseUp(button) {
    if (button === 0) this.firing = false;
  }

  liveStats() {
    const n = this.bullets.length;
    const h = this.bullets.filter((b) => b.hit).length;
    const last = this.sprays[this.sprays.length - 1];
    return [
      { label: 'İsabet', value: pct(h, n) },
      { label: 'Son seri', value: last ? `${last.hits}/${last.n}` : '—' },
      { label: 'Mermi', value: this.gun.reloading(this.rel(this.e.now())) ? 'dolduruluyor' : `${this.gun.ammo}/${this.gun.w.mag}` },
    ];
  }

  summary() {
    const B = this.bullets;
    const hits = B.filter((b) => b.hit).length;
    const heads = B.filter((b) => b.hit === 2).length;
    const early = B.filter((b) => b.idx < 10);
    const late = B.filter((b) => b.idx >= 10);
    const full = this.sprays.filter((s) => s.n >= Math.min(20, this.gun.w.mag));
    const best = full.length ? Math.max(...full.map((s) => s.hits / s.n)) : NaN;
    return [
      ['Silah', this.gun.w.name],
      ['Toplam mermi', String(B.length)],
      ['İsabet', pct(hits, B.length)],
      ['Kafaya isabet', pct(heads, B.length)],
      ['İlk 10 mermi isabeti', pct(early.filter((b) => b.hit).length, early.length)],
      ['10. mermiden sonra isabet', pct(late.filter((b) => b.hit).length, late.length)],
      ['Geç mermilerde ort. sapma', late.length ? `${mean(late.map((b) => b.dev)).toFixed(2)}°` : '—'],
      ['En iyi uzun seri', Number.isFinite(best) ? `${Math.round(best * 100)}%` : '—'],
    ];
  }

  finish() {
    return { summary: this.summary() };
  }

  dispose() {
    this.firing = false;
    super.dispose();
  }
}

// ---------------------------------------------------------------------------
// Kafadan tek tık: duran veya strafe atıp duran botlar, sadece kafa öldürür
// ---------------------------------------------------------------------------
class HeadshotScenario extends BaseScenario {
  constructor(engine, opts) {
    super(engine, opts);
    this.kills = [];
    this.bodyHits = 0;
    this.headHits = 0;
    this.clicks = 0;
    this.escaped = 0;
    this.bot = null;
    this.spawnAt = null;
  }

  preview() {
    super.preview();
    this._spawn(null);
  }

  begin() {
    super.begin();
    this.spawnT = 0;
  }

  _spawn(rt) {
    if (this.bot) this.e.remove(this.bot);
    const p = this.p;
    const d = this.rng.range(p.dmin, p.dmax);
    let yaw = this.rng.range(-p.yawSpan, p.yawSpan);
    if (this.lastYaw != null && Math.abs(yaw - this.lastYaw) < 6) yaw += yaw > this.lastYaw ? 8 : -8;
    this.lastYaw = yaw;
    this.bot = this.e.makeBot({ headRadius: p.headR, bodyColor: '#2b3650' });
    this.d = d;
    this.yawB = yaw;
    this.strafe = this.rng() < 0.55 ? { v: this.rng.sign() * p.strafe, until: this.rng.range(0.25, 0.7) } : null;
    this._place();
    this.spawnT = rt;
  }

  _place() {
    const b = this.bot;
    b.position.set(Math.sin(this.yawB * DEG) * this.d, this.e.floorY, -Math.cos(this.yawB * DEG) * this.d);
    b.rotation.y = -this.yawB * DEG;
    const u = b.userData;
    this.head = (this.head || new THREE.Vector3()).set(0, u.head.position.y, 0).add(b.position);
    this.a = (this.a || new THREE.Vector3()).set(0, u.bodyRadius, 0).add(b.position);
    this.b = (this.b || new THREE.Vector3()).set(0, u.bodyHeight - u.bodyRadius, 0).add(b.position);
  }

  update(t, dt) {
    if (!this.active) return;
    const rt = this.rel(t);
    if (this.spawnAt != null && rt >= this.spawnAt) {
      this.spawnAt = null;
      this._spawn(rt);
    }
    if (this.bot && this.spawnT != null) {
      const age = rt - this.spawnT;
      if (this.strafe && age < this.strafe.until) {
        this.yawB += ((this.strafe.v * dt) / this.d) / DEG;
        this._place();
      }
      if (age > this.p.ttl) {
        this.escaped++;
        this.sfx.miss();
        this.e.remove(this.bot);
        this.bot = null;
        this.spawnAt = rt + 0.25;
      }
    }
    this.checkEnd(t);
  }

  mouseDown(button, t) {
    if (!this.active || button !== 0 || !this.bot) return;
    const rt = this.rel(t);
    this.clicks++;
    const u = this.bot.userData;
    if (this.e.sphereHit(this.head, u.headRadius).hit) {
      this.headHits++;
      const ttk = rt - this.spawnT;
      this.kills.push(ttk);
      this.sfx.kill();
      this.e.popEffect(this.head, u.headRadius * 2);
      this.e.onFlash?.(fmtMs(ttk), true);
      this.e.remove(this.bot);
      this.bot = null;
      this.spawnAt = rt + 0.3;
    } else if (this.e.capsuleHit(this.a, this.b, u.bodyRadius)) {
      this.bodyHits++;
      this.sfx.hit();
      this.e.onFlash?.('gövde', false);
    } else {
      this.sfx.miss();
    }
  }

  liveStats() {
    return [
      { label: 'Kafadan', value: String(this.kills.length) },
      { label: 'HS oranı', value: pct(this.headHits, this.headHits + this.bodyHits) },
      { label: 'Ort. süre', value: this.kills.length ? fmtMs(mean(this.kills)) : '—' },
    ];
  }

  summary() {
    return [
      ['Kafadan öldürme', String(this.kills.length)],
      ['HS oranı (isabetler içinde)', pct(this.headHits, this.headHits + this.bodyHits)],
      ['İsabet (tüm tıklar)', pct(this.headHits + this.bodyHits, this.clicks)],
      ['Ortalama öldürme süresi', this.kills.length ? fmtMs(mean(this.kills)) : '—'],
      ['Medyan öldürme süresi', this.kills.length ? fmtMs(median(this.kills)) : '—'],
      ['En hızlı', this.kills.length ? fmtMs(Math.min(...this.kills)) : '—'],
      ['Kaçan bot', String(this.escaped)],
    ];
  }

  finish() {
    return { summary: this.summary() };
  }

  dispose() {
    if (this.bot) this.e.remove(this.bot);
    this.bot = null;
    super.dispose();
  }
}

// ---------------------------------------------------------------------------
// Tabanca: yarı otomatik silah, 100 HP bot, kafa/gövde hasarı silaha göre.
// Bot ADAD strafe atar; spam yapınca tepme nişanı yukarı kaçırır, tempolu tık ödüllenir.
// ---------------------------------------------------------------------------
class PistolScenario extends HeadshotScenario {
  constructor(engine, opts) {
    super(engine, opts);
    this.gun = new Recoil(engine, opts.weapon || GAME_PISTOLS[this.game][0], this.rng);
    this.shots = 0;
    this.firstShots = 0;
    this.firstHeads = 0;
    this.shotsPerKill = [];
    this.botShots = 0;
  }

  _spawn(rt) {
    super._spawn(rt);
    this.hp = 100;
    this.botShots = 0;
    // Sürekli ADAD: yön 0.3-0.8 sn'de bir değişir (yarısı duran bot)
    this.strafe = this.rng() < 0.6 ? { v: this.rng.sign() * this.p.strafe, flip: this.rng.range(0.3, 0.8) } : null;
  }

  update(t, dt) {
    if (!this.active) return;
    const rt = this.rel(t);
    this.gun.recover(rt, dt, false);
    this.gun.reloading(rt);
    if (this.spawnAt != null && rt >= this.spawnAt) {
      this.spawnAt = null;
      this._spawn(rt);
    }
    if (this.bot && this.spawnT != null) {
      const age = rt - this.spawnT;
      const s = this.strafe;
      if (s) {
        s.flip -= dt;
        const edge = Math.abs(this.yawB) > this.p.yawSpan;
        if (s.flip <= 0 || (edge && Math.sign(s.v) === Math.sign(this.yawB))) {
          s.v = -s.v;
          s.flip = this.rng.range(0.3, 0.8);
        }
        this.yawB += ((s.v * dt) / this.d) / DEG;
        this._place();
      }
      if (age > this.p.ttl) {
        this.escaped++;
        this.sfx.miss();
        this.e.remove(this.bot);
        this.bot = null;
        this.spawnAt = rt + 0.25;
      }
    }
    this.checkEnd(t);
  }

  mouseDown(button, t) {
    if (!this.active || button !== 0) return;
    const rt = this.rel(t);
    if (!this.gun.ready(rt)) return; // şarjör dolarken veya atış hızı sınırında tık boşa gider
    this.clicks++;
    this.shots++;
    let part = 0;
    if (this.bot) {
      const u = this.bot.userData;
      if (this.e.sphereHit(this.head, u.headRadius).hit) part = 2;
      else if (this.e.capsuleHit(this.a, this.b, u.bodyRadius)) part = 1;
      if (this.botShots === 0) {
        this.firstShots++;
        if (part === 2) this.firstHeads++;
      }
      this.botShots++;
    }
    this.gun.shot(rt); // mermi nişanın şu anki yerine gitti, sonra tepme
    if (!part) {
      this.sfx.shot();
      return;
    }
    const dmg = this.gun.w.dmg;
    if (part === 2) this.headHits++;
    else this.bodyHits++;
    this.hp -= part === 2 ? dmg.head : dmg.body;
    if (this.hp <= 0) {
      const ttk = rt - this.spawnT;
      this.kills.push(ttk);
      this.shotsPerKill.push(this.botShots);
      this.sfx.kill();
      const u = this.bot.userData;
      this.e.popEffect(part === 2 ? this.head : this.a, u.headRadius * 2);
      this.e.onFlash?.(`${fmtMs(ttk)} · ${this.botShots} mermi`, part === 2);
      this.e.remove(this.bot);
      this.bot = null;
      this.spawnAt = rt + 0.3;
    } else {
      this.sfx.hit();
      this.e.onFlash?.(part === 2 ? `kafa -${dmg.head}` : `gövde -${dmg.body}`, part === 2);
    }
  }

  liveStats() {
    const rt = this.rel(this.e.now());
    return [
      { label: 'Öldürme', value: String(this.kills.length) },
      { label: 'HS oranı', value: pct(this.headHits, this.headHits + this.bodyHits) },
      { label: 'Mermi', value: this.gun.reloading(rt) ? 'dolduruluyor' : `${this.gun.ammo}/${this.gun.w.mag}` },
    ];
  }

  summary() {
    const k = this.kills;
    return [
      ['Silah', this.gun.w.name],
      ['Öldürme', String(k.length)],
      ['Ortalama öldürme süresi', k.length ? fmtMs(mean(k)) : '—'],
      ['Medyan öldürme süresi', k.length ? fmtMs(median(k)) : '—'],
      ['İlk mermi kafaya', pct(this.firstHeads, this.firstShots)],
      ['HS oranı (isabetler içinde)', pct(this.headHits, this.headHits + this.bodyHits)],
      ['İsabet (tüm mermiler)', pct(this.headHits + this.bodyHits, this.shots)],
      ['Öldürme başına mermi', this.shotsPerKill.length ? mean(this.shotsPerKill).toFixed(1) : '—'],
      ['Kaçan bot', String(this.escaped)],
    ];
  }
}

// ---------------------------------------------------------------------------
// Refleks: kısa süre görünüp küçülerek kaybolan hedefler
// ---------------------------------------------------------------------------
class ReflexScenario extends BaseScenario {
  constructor(engine, opts) {
    super(engine, opts);
    this.reacts = [];
    this.guesses = 0;
    this.expired = 0;
    this.clicks = 0;
    this.tg = null;
    this.nextAt = 0.4;
  }

  preview() {
    super.preview();
    this.mesh = this.track(this.e.makeSphere(1));
    this.mesh.visible = false;
  }

  _spawn(rt) {
    const p = this.p;
    const [ay, ap] = this.aim();
    let yaw;
    let pitch;
    for (let k = 0; k < 30; k++) {
      yaw = this.rng.range(-p.yawSpan, p.yawSpan);
      pitch = this.rng.range(p.pmin, p.pmax);
      if (Math.hypot(wrapDeg(yaw - ay), pitch - ap) > 6) break;
    }
    const { pos, R } = placeTarget(this.e, yaw, pitch, p.r, this.mesh.position);
    this.tg = { t0: rt, pos, R0: R };
    this.mesh.scale.setScalar(R);
    this.mesh.visible = true;
  }

  update(t) {
    if (!this.active) return;
    const rt = this.rel(t);
    if (!this.tg && rt >= this.nextAt) this._spawn(rt);
    if (this.tg) {
      const f = (rt - this.tg.t0) / this.p.life;
      if (f >= 1) {
        this.expired++;
        this.sfx.miss();
        this._clear(rt);
      } else this.mesh.scale.setScalar(this.tg.R0 * (1 - 0.65 * f));
    }
    this.checkEnd(t);
  }

  _clear(rt) {
    this.tg = null;
    this.mesh.visible = false;
    this.nextAt = rt + this.rng.range(0.2, 0.55);
  }

  mouseDown(button, t) {
    if (!this.active || button !== 0) return;
    this.clicks++;
    if (!this.tg) return;
    const rt = this.rel(t);
    if (this.e.sphereHit(this.tg.pos, this.mesh.scale.x).hit) {
      const r = rt - this.tg.t0;
      if (r < MIN_HUMAN_RT) this.guesses++;
      else this.reacts.push(r);
      this.sfx.hit();
      this.e.popEffect(this.tg.pos, this.mesh.scale.x);
      this.e.onFlash?.(r < MIN_HUMAN_RT ? 'tahmin' : fmtMs(r), r >= MIN_HUMAN_RT);
      this._clear(rt);
    } else this.sfx.miss();
  }

  liveStats() {
    return [
      { label: 'Vuruş', value: `${this.reacts.length + this.guesses}/${this.reacts.length + this.guesses + this.expired}` },
      { label: 'Ort. tepki', value: this.reacts.length ? fmtMs(mean(this.reacts)) : '—' },
    ];
  }

  summary() {
    const r = this.reacts;
    const hits = r.length + this.guesses;
    return [
      ['Vurulan', `${hits} / ${hits + this.expired}`],
      ['İsabet (tüm tıklar)', pct(hits, this.clicks)],
      ['Ortalama tepki', r.length ? fmtMs(mean(r)) : '—'],
      ['Medyan tepki', r.length ? fmtMs(median(r)) : '—'],
      ['En hızlı', r.length ? fmtMs(Math.min(...r)) : '—'],
      ['Tahmin (100 ms altı, ortalamaya girmez)', String(this.guesses)],
    ];
  }

  finish() {
    return { summary: this.summary() };
  }
}

// ---------------------------------------------------------------------------
// Yakın takip: 5.5 m'de hızlı strafe + zıplayan bot, gövde takibi
// ---------------------------------------------------------------------------
class CloseTrackScenario extends HeadTrackScenario {
  preview() {
    super.preview();
    const u = this.bot.userData;
    const a = anglesOf(new THREE.Vector3(0, u.bodyHeight * 0.62, 0).add(this.bot.position));
    this.e.yaw = a.yaw;
    this.e.pitch = a.pitch;
  }

  summary() {
    const tr = analyzeTrack(this.rec, 3);
    return [
      ['Hedefte kalma', Number.isFinite(tr.onFrac) ? `${Math.round(tr.onFrac * 100)}%` : '—'],
      ['Gecikme (− geride, + önde)', Number.isFinite(tr.leadMs) ? `${Math.round(tr.leadMs)} ms` : '—'],
      ['Hız kazancı', Number.isFinite(tr.gain) ? `${tr.gain.toFixed(2)}x` : '—'],
      ['Ortalama hata', Number.isFinite(tr.rmsErr) ? `${tr.rmsErr.toFixed(2)}°` : '—'],
    ];
  }

  finish() {
    return { summary: this.summary(), track: this.rec };
  }
}

const TRAINING_CLASSES = {
  spraytrain: SprayControlScenario,
  headshot: HeadshotScenario,
  pistol: PistolScenario,
  peek: PeekScenario,
  reflex: ReflexScenario,
  closetrack: CloseTrackScenario,
};

/** Antrenman modu veya benchmark senaryosu oluşturur. */
export function createMode(id, engine, opts) {
  const C = TRAINING_CLASSES[id];
  if (C) return new C(engine, { ...opts, id, params: TRAINING_PARAMS[id] });
  return createScenario(id, engine, opts);
}

export { posFromAngles };
