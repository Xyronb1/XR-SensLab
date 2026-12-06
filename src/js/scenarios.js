// Benchmark senaryoları. Her senaryo ham yörünge verisi kaydeder; puanlama ve
// teşhis analysis.js'te yapılır (böylece aynı veri tekrar tekrar analiz edilebilir).
import * as THREE from '../../node_modules/three/build/three.module.js';
import { makeRng, wrapDeg, clamp } from './util.js';
import { posFromAngles, anglesOf } from './engine.js';
import { Recoil } from './weapons.js';

const DEG = Math.PI / 180;
const CLICK_DIST = 20;

const FLOOR_CLEAR = 0.12;

/**
 * Hedef zeminin içine girmesin: göz zeminden sadece 1.6 m yukarıda, hedefler 20 m
 * uzakta. Aşağı bakan açılarda mesafe kısaltılır; açısal konum ve boyut aynı kalır
 * (kamera sadece döndüğü için oyuncu için birebir aynı hedeftir).
 */
export function safeDist(floorY, pitch, angR, maxD = CLICK_DIST) {
  const low = Math.sin(pitch * DEG) - Math.tan(angR * DEG) * 1.02;
  if (low >= 0) return maxD;
  const d = (-floorY - FLOOR_CLEAR) / -low;
  return clamp(d, 2, maxD);
}

/** Açısal konum/yarıçaptan güvenli dünya konumu ve yarıçapı. */
export function placeTarget(e, yaw, pitch, angR, outPos) {
  const d = safeDist(e.floorY, pitch, angR);
  const pos = posFromAngles(yaw, pitch, d, outPos);
  return { pos, R: d * Math.tan(angR * DEG), d };
}

function byGame(game, table) {
  return table[game] ?? table.default;
}

export const SCENARIO_PARAMS = {
  flick: (g) => ({ dmin: 8, dmax: byGame(g, { cs2: 45, valorant: 45, default: 58 }), r: byGame(g, { cs2: 1.0, valorant: 1.0, apex: 1.35, fortnite: 1.25 }), pmin: -14, pmax: 24, timeout: 4 }),
  micro: (g) => ({ dmin: 2, dmax: 10, r: byGame(g, { cs2: 0.5, valorant: 0.5, default: 0.62 }), pmin: -14, pmax: 24, timeout: 4 }),
  wide: () => ({ dmin: 50, dmax: 170, r: 1.8, pmin: -8, pmax: 15, timeout: 6, horizontal: true }),
  switch: (g) => ({ r: byGame(g, { cs2: 1.05, valorant: 1.05, default: 1.3 }), yawSpan: 32, pmin: -8, pmax: 14, count: 3 }),
  headtrack: (g) => ({ dist: 10, headR: byGame(g, { cs2: 0.14, valorant: 0.14, default: 0.18 }), vmax: byGame(g, { cs2: 5.0, valorant: 5.4, apex: 6.5, fortnite: 6.0 }), accelT: 0.12 }),
  smooth: (g) => ({ r: byGame(g, { cs2: 1.35, valorant: 1.35, apex: 1.6, fortnite: 1.5 }), smin: byGame(g, { apex: 18, default: 14 }), smax: byGame(g, { apex: 60, default: 50 }), yawSpan: 40, pmin: -8, pmax: 18 }),
  spray: () => ({ dist: 11, hp: 4, interval: 0.1, recoilStep: 0.3, recoilMax: 2.8, recover: 9 }),
};

export class BaseScenario {
  constructor(engine, opts) {
    this.e = engine;
    this.id = opts.id;
    this.game = opts.game;
    this.duration = opts.duration;
    this.sfx = opts.sfx;
    this.rng = makeRng(opts.seed || 1);
    this.p = (opts.params || SCENARIO_PARAMS[this.id])(this.game);
    this.active = false;
    this.ended = false;
    this.onEnd = null;
    this.objects = [];
    this.travel = 0; // aktifken mouse ile yapılan nişan hareketi (motor sayar)
    this.inputClicks = 0;
    // Tüm senaryolarda tıklama sayısı (AFK / hiç ateş etmeme tespiti)
    const md = this.mouseDown;
    if (md) {
      this.mouseDown = (button, t) => {
        if (this.active && button === 0) this.inputClicks++;
        return md.call(this, button, t);
      };
    }
  }

  /** Geri sayım sırasında sahneyi hazırlar (zaman işlemez). */
  preview() {
    this.e.resetView();
    this.e.setWeaponModel?.(this.gun ? this.gun.w.id : null);
  }

  begin() {
    this.t0 = this.e.now();
    this.active = true;
  }

  rel(t) {
    return t - this.t0;
  }

  timeLeft() {
    if (!this.active) return this.duration;
    return Math.max(0, this.duration - this.rel(this.e.now()));
  }

  checkEnd(t) {
    if (this.active && !this.ended && this.rel(t) >= this.duration) {
      this.ended = true;
      this.active = false;
      this.onEnd?.();
      return true;
    }
    return false;
  }

  aim() {
    return [this.e.aimYaw(), this.e.aimPitch()];
  }

  track(obj) {
    this.objects.push(obj);
    return obj;
  }

  dispose() {
    for (const o of this.objects) this.e.remove(o);
    this.objects = [];
    this.e.indicator = null;
    this.e.recoil = 0;
    this.e.recoilYaw = 0;
    this.e.setWeaponModel?.(null);
  }
}

// ---------------------------------------------------------------------------
// Tek hedefli tıklama: flick, mikro, geniş dönüş
// ---------------------------------------------------------------------------
class SingleClickScenario extends BaseScenario {
  constructor(engine, opts) {
    super(engine, opts);
    this.trials = [];
    this.trial = null;
    this.target = null;
    this.hits = 0;
    this.shots = 0;
  }

  preview() {
    super.preview();
    this._spawn(null);
  }

  begin() {
    super.begin();
    // Zaman başladığında ilk denemeyi şimdiden başlat
    this._startTrial(this.t0);
  }

  _pickAngles() {
    const p = this.p;
    const [ay, ap] = this.aim();
    const rng = this.rng;
    for (let k = 0; k < 30; k++) {
      const d = rng.range(p.dmin, p.dmax);
      let th = p.horizontal ? (rng.range(-25, 25) + (rng() < 0.5 ? 0 : 180)) * DEG : rng.range(0, Math.PI * 2);
      // Dünyada merkezden çok uzaklaşma: merkeze doğru yönlendir
      const wy = wrapDeg(ay);
      if (!p.horizontal && Math.abs(wy) > 45 && Math.sign(Math.cos(th)) === Math.sign(wy)) th = Math.PI - th;
      const pitch = ap + d * Math.sin(th);
      if (pitch < p.pmin || pitch > p.pmax) continue;
      const cosP = Math.cos(((ap + pitch) / 2) * DEG);
      const yaw = ay + clamp((d * Math.cos(th)) / Math.max(0.3, cosP), -175, 175);
      return { yaw, pitch };
    }
    return { yaw: ay + (this.rng() < 0.5 ? -1 : 1) * p.dmin, pitch: clamp(ap, p.pmin, p.pmax) };
  }

  _spawn(t) {
    if (this.target) this.e.remove(this.target.mesh);
    const a = this._pickAngles();
    const { pos, R } = placeTarget(this.e, a.yaw, a.pitch, this.p.r);
    const mesh = this.e.makeSphere(R);
    mesh.position.copy(pos);
    this.target = { mesh, pos, R, yaw: a.yaw, pitch: a.pitch };
    this.e.indicator = this.p.horizontal ? pos : null;
    if (t != null) this._startTrial(t);
  }

  _startTrial(t) {
    const [y, p] = this.aim();
    this.trial = { t0: this.rel(t), t1: null, timeout: false, misses: 0, r: this.p.r, start: [y, p], target: [this.target.yaw, this.target.pitch], path: [this.rel(t), y, p] };
  }

  _sample(t) {
    if (!this.trial) return;
    const [y, p] = this.aim();
    this.trial.path.push(this.rel(t), y, p);
  }

  update(t) {
    if (!this.active) return;
    this._sample(t);
    if (this.checkEnd(t)) return;
    if (this.rel(t) - this.trial.t0 > this.p.timeout) {
      this.trial.timeout = true;
      this.trial.tEnd = this.rel(t);
      this.trials.push(this.trial);
      this.sfx.miss();
      this._spawn(t);
    }
  }

  mouseDown(button, t) {
    if (!this.active || button !== 0) return;
    this._sample(t);
    this.shots++;
    const h = this.e.sphereHit(this.target.pos, this.target.R);
    if (h.hit) {
      this.hits++;
      this.trial.t1 = this.rel(t);
      this.trials.push(this.trial);
      this.sfx.hit();
      this.e.popEffect(this.target.pos, this.target.R);
      this._spawn(t);
    } else {
      this.trial.misses++;
      this.sfx.miss();
    }
  }

  liveStats() {
    return [
      { label: 'Vuruş', value: String(this.hits) },
      { label: 'İsabet', value: this.shots ? `${Math.round((this.hits / this.shots) * 100)}%` : '—' },
    ];
  }

  finish() {
    return { trials: this.trials, warmupTrials: 3 };
  }

  dispose() {
    if (this.target) this.e.remove(this.target.mesh);
    this.target = null;
    super.dispose();
  }
}

// ---------------------------------------------------------------------------
// Hedef geçişi: aynı anda 3 hedef
// ---------------------------------------------------------------------------
class SwitchScenario extends BaseScenario {
  constructor(engine, opts) {
    super(engine, opts);
    this.targets = [];
    this.trials = [];
    this.hits = 0;
    this.shots = 0;
    this.seg = null;
  }

  preview() {
    super.preview();
    for (let i = 0; i < this.p.count; i++) this._add();
  }

  begin() {
    super.begin();
    this._newSeg(this.t0);
  }

  _add() {
    const p = this.p;
    const [ay, ap] = this.aim();
    let yaw = 0;
    let pitch = 0;
    for (let k = 0; k < 60; k++) {
      yaw = this.rng.range(-p.yawSpan, p.yawSpan);
      pitch = this.rng.range(p.pmin, p.pmax);
      const farFromOthers = this.targets.every((o) => Math.hypot(wrapDeg(o.yaw - yaw), o.pitch - pitch) > 8);
      const farFromAim = Math.hypot(wrapDeg(ay - yaw), ap - pitch) > 6;
      if (farFromOthers && farFromAim) break;
    }
    const { pos, R } = placeTarget(this.e, yaw, pitch, p.r);
    const mesh = this.e.makeSphere(R);
    mesh.position.copy(pos);
    this.targets.push({ mesh, pos, R, yaw, pitch });
  }

  _newSeg(t) {
    const [y, p] = this.aim();
    this.seg = { t0: this.rel(t), start: [y, p], path: [this.rel(t), y, p], misses: 0 };
  }

  update(t) {
    if (!this.active) return;
    const [y, p] = this.aim();
    this.seg.path.push(this.rel(t), y, p);
    this.checkEnd(t);
  }

  mouseDown(button, t) {
    if (!this.active || button !== 0) return;
    const [y, p] = this.aim();
    this.seg.path.push(this.rel(t), y, p);
    this.shots++;
    let hitIdx = -1;
    let bestAng = Infinity;
    this.targets.forEach((tg, i) => {
      const h = this.e.sphereHit(tg.pos, tg.R);
      if (h.hit && h.ang < bestAng) {
        bestAng = h.ang;
        hitIdx = i;
      }
    });
    if (hitIdx < 0) {
      this.seg.misses++;
      this.sfx.miss();
      return;
    }
    const tg = this.targets[hitIdx];
    this.hits++;
    this.trials.push({ t0: this.seg.t0, t1: this.rel(t), timeout: false, misses: this.seg.misses, r: this.p.r, start: this.seg.start, target: [tg.yaw, tg.pitch], path: this.seg.path });
    this.sfx.hit();
    this.e.popEffect(tg.pos, tg.R);
    this.e.remove(tg.mesh);
    this.targets.splice(hitIdx, 1);
    this._add();
    this._newSeg(t);
  }

  liveStats() {
    return [
      { label: 'Vuruş', value: String(this.hits) },
      { label: 'İsabet', value: this.shots ? `${Math.round((this.hits / this.shots) * 100)}%` : '—' },
    ];
  }

  finish() {
    return { trials: this.trials, warmupTrials: 3 };
  }

  dispose() {
    for (const tg of this.targets) this.e.remove(tg.mesh);
    this.targets = [];
    super.dispose();
  }
}

// ---------------------------------------------------------------------------
// Takip senaryoları için ortak kayıt
// ---------------------------------------------------------------------------
class TrackBase extends BaseScenario {
  constructor(engine, opts) {
    super(engine, opts);
    this.rec = { t: [], cy: [], cp: [], ty: [], tp: [], r: [] };
    this.onCount = 0;
    this.sampleCount = 0;
    this.isOn = false;
  }

  record(t, ty, tp, angR) {
    const [y, p] = this.aim();
    const R = this.rec;
    R.t.push(this.rel(t));
    R.cy.push(y);
    R.cp.push(p);
    R.ty.push(ty);
    R.tp.push(tp);
    R.r.push(angR);
    const err = Math.hypot(wrapDeg(y - ty) * Math.cos(tp * DEG), p - tp);
    this.isOn = err <= angR;
    if (this.rel(t) > 3) {
      this.sampleCount++;
      if (this.isOn) this.onCount++;
    }
  }

  liveStats() {
    return [{ label: 'Hedefte', value: this.sampleCount ? `${Math.round((this.onCount / this.sampleCount) * 100)}%` : '—' }];
  }

  finish() {
    return { track: this.rec, warmupSec: 3 };
  }
}

// ---------------------------------------------------------------------------
// Kafa takibi: ADAD yapan ve çömelen bot
// ---------------------------------------------------------------------------
export class HeadTrackScenario extends TrackBase {
  preview() {
    super.preview();
    this.bot = this.track(this.e.makeBot({ headRadius: this.p.headR, bodyColor: '#263046' }));
    this.phi = this.rng.range(-8, 8); // açısal konum (derece)
    this.v = 0;
    this.vt = 0;
    this.nextChange = 0;
    this.crouch = 0;
    this.crouchT = 0;
    this.crouchUntil = 0;
    this.nextCrouch = this.rng.range(2, 4);
    this.headMat = this.bot.userData.head.material;
    this.baseColor = this.headMat.color.clone();
    this.onColor = new THREE.Color('#3dff8b');
    this._place();
    // Kamerayı kafaya hizala
    const a = anglesOf(this._headPos());
    this.e.yaw = a.yaw;
    this.e.pitch = a.pitch;
  }

  _headPos() {
    const head = this.bot.userData.head;
    this._hp ||= new THREE.Vector3();
    return this._hp.set(0, head.position.y, 0).add(this.bot.position);
  }

  _place() {
    const d = this.p.dist;
    const ph = this.phi * DEG;
    this.bot.position.set(Math.sin(ph) * d, this.e.floorY + (this.jumpY || 0), -Math.cos(ph) * d);
    this.bot.rotation.y = -ph;
    const u = this.bot.userData;
    const k = 1 - 0.3 * this.crouch;
    u.body.scale.y = k;
    u.body.position.y = (u.bodyHeight * k) / 2;
    u.head.position.y = u.bodyHeight * k + u.headRadius * 1.15;
  }

  update(t, dt) {
    if (!this.active) return;
    const rt = this.rel(t);
    const p = this.p;
    if (rt >= this.nextChange) {
      const r = this.rng();
      if (r < 0.15) {
        this.vt = 0;
        this.nextChange = rt + this.rng.range(0.15, 0.4);
      } else {
        let dir = this.vt === 0 ? this.rng.sign() : -Math.sign(this.vt);
        if (r > 0.85) dir = -dir; // ara sıra aynı yöne devam (tahmin edilemezlik)
        if (this.phi > 25) dir = -1;
        if (this.phi < -25) dir = 1;
        this.vt = dir * p.vmax;
        this.nextChange = rt + this.rng.range(0.22, 0.95);
      }
    }
    // Sınırda sek
    if ((this.phi > 35 && this.vt > 0) || (this.phi < -35 && this.vt < 0)) this.vt = -this.vt;
    const a = p.vmax / p.accelT;
    const dv = clamp(this.vt - this.v, -a * dt, a * dt);
    this.v += dv;
    this.phi += ((this.v * dt) / p.dist) / DEG;
    // Çömelme
    if (rt >= this.nextCrouch && this.crouchUntil <= rt) {
      this.crouchUntil = rt + this.rng.range(0.3, 0.8);
      this.nextCrouch = this.crouchUntil + this.rng.range(1.5, 4);
    }
    const target = rt < this.crouchUntil && !this.jumpT ? 1 : 0;
    this.crouch += clamp(target - this.crouch, -dt / 0.08, dt / 0.08);
    // Zıplama (yakın takip antrenmanı): balistik, ~0.55 sn
    if (p.jump) {
      this.nextJump ??= rt + this.rng.range(1.2, 2.5);
      if (!this.jumpT && rt >= this.nextJump) this.jumpT = rt;
      if (this.jumpT) {
        const u = (rt - this.jumpT) / 0.55;
        if (u >= 1) {
          this.jumpT = 0;
          this.jumpY = 0;
          this.nextJump = rt + this.rng.range(1.2, 3.2);
        } else this.jumpY = 4 * p.jump * u * (1 - u);
      }
    }
    this._place();
    let hp;
    let angR;
    if (p.chest) {
      const u = this.bot.userData;
      hp = this._hp.set(0, u.bodyHeight * 0.62 * (1 - 0.3 * this.crouch), 0).add(this.bot.position);
      angR = Math.asin(u.bodyRadius / hp.length()) / DEG;
    } else {
      hp = this._headPos();
      angR = Math.asin(p.headR / hp.length()) / DEG;
    }
    const an = anglesOf(hp);
    this.record(t, an.yaw, an.pitch, angR);
    const mat = p.chest ? this.bot.userData.body.material : this.headMat;
    if (p.chest && !this._bodyBase) this._bodyBase = mat.color.clone();
    mat.color.copy(this.isOn ? this.onColor : p.chest ? this._bodyBase : this.baseColor);
    mat.emissive.copy(mat.color);
    this.checkEnd(t);
  }
}

// ---------------------------------------------------------------------------
// Akıcı takip: hızı ve yönü değişen küre
// ---------------------------------------------------------------------------
class SmoothTrackScenario extends TrackBase {
  preview() {
    super.preview();
    this.mesh = this.track(this.e.makeSphere(1));
    this.ay = 0;
    this.ap = 4;
    this.vy = 0;
    this.vp = 0;
    this.tvy = 0;
    this.tvp = 0;
    this.nextChange = 0;
    this.mat = this.mesh.material;
    this.baseColor = this.mat.color.clone();
    this.onColor = new THREE.Color('#3dff8b');
    this._placeMesh();
    this.e.yaw = this.ay;
    this.e.pitch = this.ap;
  }

  _placeMesh() {
    const { R } = placeTarget(this.e, this.ay, this.ap, this.p.r, this.mesh.position);
    this.mesh.scale.setScalar(R);
    this.angR = Math.asin(Math.tan(this.p.r * DEG)) / DEG; // eski kayıtla birebir
  }

  _newVelocity() {
    const p = this.p;
    const s = this.rng.range(p.smin, p.smax);
    let psi = this.rng.range(0, Math.PI * 2);
    let cx = Math.cos(psi);
    let cy = Math.sin(psi) * 0.55; // yatay hareket ağırlıklı
    if (this.ay > p.yawSpan * 0.6 && cx > 0) cx = -cx;
    if (this.ay < -p.yawSpan * 0.6 && cx < 0) cx = -cx;
    const midP = (p.pmin + p.pmax) / 2;
    if (this.ap > midP + 5 && cy > 0) cy = -cy;
    if (this.ap < midP - 5 && cy < 0) cy = -cy;
    const n = Math.hypot(cx, cy) || 1;
    this.tvy = (cx / n) * s;
    this.tvp = (cy / n) * s;
  }

  update(t, dt) {
    if (!this.active) return;
    const rt = this.rel(t);
    const p = this.p;
    if (rt >= this.nextChange) {
      this._newVelocity();
      this.nextChange = rt + this.rng.range(0.35, 1.1);
    }
    // Sınırlarda yumuşak geri dönüş
    if (this.ay > p.yawSpan && this.tvy > 0) this.tvy = -this.tvy;
    if (this.ay < -p.yawSpan && this.tvy < 0) this.tvy = -this.tvy;
    if (this.ap > p.pmax && this.tvp > 0) this.tvp = -this.tvp;
    if (this.ap < p.pmin && this.tvp < 0) this.tvp = -this.tvp;
    const k = 1 - Math.exp(-dt / 0.16);
    this.vy += (this.tvy - this.vy) * k;
    this.vp += (this.tvp - this.vp) * k;
    this.ay += this.vy * dt;
    this.ap += this.vp * dt;
    this._placeMesh();
    this.record(t, this.ay, this.ap, this.angR);
    this.mat.color.copy(this.isOn ? this.onColor : this.baseColor);
    this.mat.emissive.copy(this.mat.color);
    this.checkEnd(t);
  }
}

// ---------------------------------------------------------------------------
// Spray transfer: üç bot, basılı tutarak tarama ve hedefler arası geçiş
// ---------------------------------------------------------------------------
class SprayScenario extends BaseScenario {
  constructor(engine, opts) {
    super(engine, opts);
    this.bots = [];
    this.shots = [];
    this.kills = [];
    this.transfers = [];
    this.pending = null;
    this.firing = false;
    this.lastShot = -1;
    this.shotIndex = 0;
    this.lastFireEnd = 0;
    this.warmupUntil = null;
    this.waves = 0;
    this.respawnAt = null;
    // Antrenmanda seçilen silahın tepme deseni; benchmark testinde silah yok (sabit tepme)
    this.gun = opts.weapon ? new Recoil(engine, opts.weapon) : null;
    this.interval = this.gun ? this.gun.interval : this.p.interval;
  }

  preview() {
    super.preview();
    this._wave(null);
  }

  begin() {
    super.begin();
    this._startPending(this.t0);
  }

  _wave(t) {
    for (const b of this.bots) this.e.remove(b.obj);
    this.bots = [];
    const base = this.rng.range(-26, 26);
    const yaws = [base];
    while (yaws.length < 3) {
      const cand = yaws[yaws.length - 1] + this.rng.sign() * this.rng.range(8, 24);
      if (Math.abs(cand) < 42 && yaws.every((y) => Math.abs(y - cand) > 7)) yaws.push(cand);
      else if (this.rng() < 0.1) yaws.push(clamp(cand, -42, 42));
    }
    const bodyColor = new THREE.Color(this.e.targetColor).multiplyScalar(0.55).getStyle();
    for (const y of yaws) {
      const dist = this.p.dist + this.rng.range(-2, 2);
      const obj = this.e.makeBot({ bodyColor, bodyRadius: 0.3, headRadius: 0.15 });
      obj.position.set(Math.sin(y * DEG) * dist, this.e.floorY, -Math.cos(y * DEG) * dist);
      obj.rotation.y = -y * DEG;
      const u = obj.userData;
      const a = new THREE.Vector3(0, u.bodyRadius, 0).add(obj.position);
      const b = new THREE.Vector3(0, u.bodyHeight - u.bodyRadius, 0).add(obj.position);
      const headPos = new THREE.Vector3(0, u.head.position.y, 0).add(obj.position);
      const chest = new THREE.Vector3(0, u.bodyHeight * 0.62, 0).add(obj.position);
      const ca = anglesOf(chest);
      this.bots.push({ obj, a, b, headPos, chest, chestAng: [ca.yaw, ca.pitch], angR: Math.asin(u.bodyRadius / ca.dist) / DEG, hp: this.p.hp, alive: true });
    }
    this.waves++;
    if (t != null) this._startPending(t);
  }

  _startPending(t) {
    const [y, p] = this.aim();
    this.pending = { t0: this.rel(t), start: [y, p], path: [this.rel(t), y, p], misses: 0 };
  }

  _hitTest() {
    for (const b of this.bots) {
      if (!b.alive) continue;
      const hh = this.e.sphereHit(b.headPos, b.obj.userData.headRadius);
      if (hh.hit) return { bot: b, dmg: 2 };
      if (this.e.capsuleHit(b.a, b.b, b.obj.userData.bodyRadius)) return { bot: b, dmg: 1 };
    }
    return null;
  }

  _shoot(t) {
    this.shotIndex++;
    const res = this._hitTest();
    const rt = this.rel(t);
    this.shots.push([rt, res ? 1 : 0]);
    this.sfx.shot();
    if (res) {
      const b = res.bot;
      if (this.pending) {
        const tr = this.pending;
        this.transfers.push({ t0: tr.t0, t1: rt, timeout: false, misses: tr.misses, r: b.angR, start: tr.start, target: b.chestAng, path: tr.path });
        this.pending = null;
      }
      b.hp -= res.dmg;
      if (b.hp <= 0) {
        b.alive = false;
        this.kills.push(rt);
        this.sfx.kill();
        this.e.popEffect(b.chest, 0.5);
        this.e.remove(b.obj);
        if (this.bots.some((x) => x.alive)) this._startPending(t);
        else {
          if (this.warmupUntil == null) this.warmupUntil = rt;
          this.respawnAt = rt + 0.5;
        }
      } else {
        this.sfx.hit();
      }
    } else if (this.pending) {
      this.pending.misses++;
    }
    if (this.gun) {
      this.gun.shot(rt);
      return;
    }
    // Tepme: ilk mermilerde yukarı tırmanır, sonra yavaşlar
    this.e.recoil = Math.min(this.p.recoilMax, this.e.recoil + (this.shotIndex <= 8 ? this.p.recoilStep : this.p.recoilStep * 0.2));
  }

  update(t, dt) {
    if (!this.active) return;
    const rt = this.rel(t);
    if (this.pending) {
      const [y, p] = this.aim();
      this.pending.path.push(rt, y, p);
    }
    if (this.respawnAt != null && rt >= this.respawnAt) {
      this.respawnAt = null;
      this._wave(t);
    }
    if (this.gun) {
      if (this.firing) {
        while (rt - this.lastShot >= this.interval && this.gun.canFire(rt)) {
          this.lastShot += this.interval;
          if (rt - this.lastShot > this.interval) this.lastShot = rt;
          this._shoot(t);
        }
      }
      this.gun.recover(rt, dt, this.firing);
    } else if (this.firing) {
      while (rt - this.lastShot >= this.p.interval) {
        this.lastShot += this.p.interval;
        if (rt - this.lastShot > this.p.interval) this.lastShot = rt; // kare düşmesinde birikme olmasın
        this._shoot(t);
      }
    } else {
      this.e.recoil = Math.max(0, this.e.recoil - this.p.recover * dt);
      if (rt - this.lastFireEnd > 0.25) this.shotIndex = 0;
    }
    this.checkEnd(t);
  }

  mouseDown(button, t) {
    if (!this.active || button !== 0) return;
    this.firing = true;
    const rt = this.rel(t);
    if (this.gun && !this.gun.canFire(rt)) return;
    if (rt - this.lastShot >= this.interval) {
      this.lastShot = rt;
      this._shoot(t);
    }
  }

  mouseUp(button, t) {
    if (button !== 0) return;
    this.firing = false;
    this.lastFireEnd = this.rel(t);
  }

  liveStats() {
    const hits = this.shots.filter((s) => s[1]).length;
    const out = [
      { label: 'Öldürme', value: String(this.kills.length) },
      { label: 'İsabet', value: this.shots.length ? `${Math.round((hits / this.shots.length) * 100)}%` : '—' },
    ];
    if (this.gun) out.push({ label: 'Mermi', value: this.gun.reloading(this.rel(this.e.now())) ? 'dolduruluyor' : `${this.gun.ammo}/${this.gun.w.mag}` });
    return out;
  }

  finish() {
    return {
      spray: {
        shots: this.shots,
        kills: this.kills,
        transfers: this.transfers,
        warmupUntil: this.warmupUntil ?? Math.min(6, this.duration * 0.15),
        tEnd: this.duration,
      },
    };
  }

  dispose() {
    for (const b of this.bots) this.e.remove(b.obj);
    this.bots = [];
    this.firing = false;
    super.dispose();
  }
}

const CLASSES = {
  flick: SingleClickScenario,
  micro: SingleClickScenario,
  wide: SingleClickScenario,
  switch: SwitchScenario,
  headtrack: HeadTrackScenario,
  smooth: SmoothTrackScenario,
  spray: SprayScenario,
};

export function createScenario(id, engine, opts) {
  const C = CLASSES[id];
  if (!C) throw new Error(`Bilinmeyen senaryo: ${id}`);
  return new C(engine, { ...opts, id });
}
