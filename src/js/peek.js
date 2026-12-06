// Peek antrenmanı: siperin (sütun) arkasındasın. Soldaki veya sağdaki ok yanar, o tarafta
// bir düşman açı tutuyor. A/D ile birkaç adım siperden çıkıp vurursun, sonra siper alırsın.
//
// - Hareket: kamerayı oynatmak yerine sahne ters yönde kaydırılır (scene.position), böylece
//   isabet testleri kamera merkezli kalır. Konumlar her zaman "dünya" (sahne + kayma) olarak hesaplanır.
// - Düşman seni gördükten reaksiyon süresi sonra ateş eder: geç kalırsan "vuruldun".
// - CS2/Valorant'ta koşarken atış sapar (counter-strafe öğretir); Apex/Fortnite'ta az sapar.
import * as THREE from '../../node_modules/three/build/three.module.js';
import { BaseScenario } from './scenarios.js';
import { Recoil, GAME_WEAPONS } from './weapons.js';
import { mean, median } from './util.js';

const g4 = (game, t) => t[game] ?? t.default;
const fmtMs = (s) => (Number.isFinite(s) ? `${Math.round(s * 1000)} ms` : '—');
const pct = (a, b) => (b > 0 ? `${Math.round((a / b) * 100)}%` : '—');

/** Siper: önündeki sütun (kamera merkezli, sahne kaymadan önceki yerel koordinatlar). */
export const COVER = { halfW: 1.0, front: 1.0, depth: 0.5, top: 1.15 };
const MAX_X = 3.2; // en fazla bu kadar yana çıkılabilir (m)

export const PEEK_PARAMS = (g) => ({
  speed: g4(g, { cs2: 5.4, valorant: 5.4, apex: 6.2, fortnite: 5.6 }), // m/s (tüfekle koşu)
  accelT: 0.07, // tam hıza çıkma / durma süresi
  enemyRT: g4(g, { cs2: 0.42, valorant: 0.42, apex: 0.5, fortnite: 0.5 }), // düşmanın seni görüp ateş etmesi
  moveSpread: g4(g, { cs2: 4.0, valorant: 4.0, apex: 0.6, fortnite: 1.5 }), // tam hızda atış sapması (°)
  headR: g4(g, { cs2: 0.15, valorant: 0.15, default: 0.18 }),
  dmin: g4(g, { cs2: 10, valorant: 10, apex: 9, fortnite: 8 }),
  dmax: g4(g, { cs2: 24, valorant: 22, apex: 20, fortnite: 18 }),
  timeout: 4.0, // ok yandıktan sonra bu sürede vurulmazsa tur kaçar
});

export class PeekScenario extends BaseScenario {
  constructor(engine, opts) {
    super(engine, opts);
    this.gun = new Recoil(engine, opts.weapon || GAME_WEAPONS[this.game][0], this.rng);
    this.state = 'hide';
    this.px = 0; // oyuncunun yanal konumu (m, sağ +)
    this.v = 0;
    this.keys = { left: false, right: false };
    this.side = 0;
    this.visible = false;
    this.results = []; // { side, fromCue, fromVis, shots, moving }
    this.deaths = 0;
    this.timeouts = 0;
    this.wrongPeeks = 0;
    this.shots = 0;
    this.hitsN = 0;
    this.movingShots = 0;
    this.guesses = 0;
    this.last = null;
    this.headW = new THREE.Vector3();
    this.aW = new THREE.Vector3();
    this.bW = new THREE.Vector3();
    this._ray = new THREE.Ray();
    this._box = new THREE.Box3();
    this._hit = new THREE.Vector3();
    this.boxL = new THREE.Box3(
      new THREE.Vector3(-COVER.halfW, engine.floorY, -(COVER.front + COVER.depth)),
      new THREE.Vector3(COVER.halfW, COVER.top, -COVER.front),
    );
  }

  preview() {
    super.preview();
    const e = this.e;
    const h = COVER.top - e.floorY;
    const mat = new THREE.MeshStandardMaterial({ color: '#1d2738', roughness: 0.9, emissive: new THREE.Color('#0b111b'), emissiveIntensity: 1 });
    this.cover = this.track(new THREE.Mesh(new THREE.BoxGeometry(COVER.halfW * 2, h, COVER.depth), mat));
    this.cover.position.set(0, e.floorY + h / 2, -(COVER.front + COVER.depth / 2));
    e.scene.add(this.cover);
    // Sütunun üstünde ve yanlarında ince kenar çizgisi (köşe nerede belli olsun)
    const edgeMat = new THREE.MeshBasicMaterial({ color: '#2f4766' });
    for (const sx of [-1, 1]) {
      const edge = this.track(new THREE.Mesh(new THREE.BoxGeometry(0.03, h, 0.03), edgeMat));
      edge.position.set(sx * (COVER.halfW - 0.015), e.floorY + h / 2, -COVER.front + 0.016);
      e.scene.add(edge);
    }
    // Oklar: sütunun ön yüzünde, sol ve sağ
    const shape = new THREE.Shape();
    shape.moveTo(0, 0.13);
    shape.lineTo(-0.16, 0);
    shape.lineTo(0, -0.13);
    shape.lineTo(0, -0.05);
    shape.lineTo(0.14, -0.05);
    shape.lineTo(0.14, 0.05);
    shape.lineTo(0, 0.05);
    shape.closePath();
    const geo = new THREE.ShapeGeometry(shape);
    this.arrows = [-1, 1].map((sx) => {
      const m = this.track(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: '#33415a' })));
      m.position.set(sx * 0.55, -0.05, -COVER.front + 0.012);
      if (sx > 0) m.rotation.z = Math.PI;
      e.scene.add(m);
      return m;
    });
    // Zemin çizgisi: siperin gerisi (buraya dönünce tur başlar)
    const line = this.track(new THREE.Mesh(new THREE.PlaneGeometry(0.6, 0.02), new THREE.MeshBasicMaterial({ color: '#2f4766' })));
    line.rotation.x = -Math.PI / 2;
    line.position.set(0, e.floorY + 0.002, -0.4);
    e.scene.add(line);
    this._newBot();
    this.bot.visible = false;
  }

  begin() {
    super.begin();
    this.state = 'hide';
    this.coverT = 0;
    this.cueAt = null;
  }

  _newBot() {
    if (this.bot) this.e.remove(this.bot);
    this.bot = this.e.makeBot({ headRadius: this.p.headR, bodyColor: '#3a2630' });
  }

  _setArrow(side, color) {
    for (const [i, sx] of [-1, 1].entries()) this.arrows[i].material.color.set(sx === side ? color : '#33415a');
  }

  /** Düşmanı seçilen tarafta, siperin arkasında kalacak ama birkaç adımda görünecek yere koyar. */
  _placeEnemy(side) {
    const p = this.p;
    const zT = this.rng.range(p.dmin, p.dmax);
    // Görmek için gereken çıkış mesafesi r: siper kenarı ile hedefin hizası
    const r = this.rng.range(0.45, 1.05) * COVER.halfW;
    const x = side * (r + ((COVER.halfW - r) * zT) / COVER.front);
    this.bot.position.set(x, this.e.floorY, -zT);
    this.bot.rotation.y = Math.atan2(x, zT); // oyuncuya dönük
    this.bot.visible = true;
    this.needX = side * r;
  }

  _updateWorld() {
    const off = this.e.scene.position;
    const u = this.bot.userData;
    const b = this.bot.position;
    this.headW.set(b.x, b.y + u.head.position.y, b.z).add(off);
    this.aW.set(b.x, b.y + u.bodyRadius, b.z).add(off);
    this.bW.set(b.x, b.y + u.bodyHeight - u.bodyRadius, b.z).add(off);
  }

  /** Kameradan (orijin) p noktasına giden çizgi siperden geçiyor mu? */
  _occluded(p, dir = null) {
    const d = p.length();
    this._ray.origin.set(0, 0, 0);
    this._ray.direction.copy(dir || p).normalize();
    this._box.copy(this.boxL).translate(this.e.scene.position);
    const hit = this._ray.intersectBox(this._box, this._hit);
    return !!hit && this._hit.length() < d;
  }

  _endRound(color) {
    this._setArrow(this.side, color);
    this.bot.visible = false;
    this.state = 'reset';
    this.side = 0;
    this.visible = false;
    this.flashUntil = this.nowRt + 0.35;
  }

  keyDown(code) {
    if (code === 'KeyA' || code === 'ArrowLeft') this.keys.left = true;
    else if (code === 'KeyD' || code === 'ArrowRight') this.keys.right = true;
  }

  keyUp(code) {
    if (code === 'KeyA' || code === 'ArrowLeft') this.keys.left = false;
    else if (code === 'KeyD' || code === 'ArrowRight') this.keys.right = false;
  }

  _move(dt) {
    const p = this.p;
    const dir = (this.keys.right ? 1 : 0) - (this.keys.left ? 1 : 0);
    const target = dir * p.speed;
    const acc = (p.speed / p.accelT) * dt;
    this.v += Math.max(-acc, Math.min(acc, target - this.v));
    this.px += this.v * dt;
    if (this.px > MAX_X || this.px < -MAX_X) {
      this.px = Math.max(-MAX_X, Math.min(MAX_X, this.px));
      this.v = 0;
    }
    this.e.scene.position.x = -this.px;
  }

  update(t, dt) {
    if (!this.active) return;
    const rt = this.rel(t);
    this.nowRt = rt;
    this._move(dt);
    this.gun.recover(rt, dt, false);
    this.gun.reloading(rt);
    const inCover = Math.abs(this.px) < 0.3;

    if (this.state === 'reset') {
      if (rt > (this.flashUntil ?? 0)) this._setArrow(0, '#33415a');
      if (inCover) {
        this.state = 'hide';
        this.coverT = rt;
        this.cueAt = null;
      }
    } else if (this.state === 'hide') {
      if (!inCover) this.coverT = rt;
      else if (this.cueAt == null && rt - this.coverT > 0.25) this.cueAt = rt + this.rng.range(0.5, 1.4);
      if (this.cueAt != null && rt >= this.cueAt) {
        this.side = this.rng.sign();
        this._placeEnemy(this.side);
        this._setArrow(this.side, '#16e0ff');
        this.state = 'cue';
        this.cueT = rt;
        this.visT = null;
        this.roundShots = 0;
        this.bodyHit = false;
        this.wrongMarked = false;
        this.sfx.tick?.();
      }
    }

    if (this.state === 'cue' || this.state === 'exposed') {
      this._updateWorld();
      const vis = !this._occluded(this.headW);
      if (vis && !this.visible) {
        this.visT = this.visT ?? rt; // ilk görünme anı (ölçüm)
        this.enemyFireAt = rt + this.p.enemyRT; // düşman her görüşte yeniden tepki verir
        this.state = 'exposed';
      } else if (!vis && this.visible) this.state = 'cue';
      this.visible = vis;
      if (!this.wrongMarked && this.px * this.side < -0.5) {
        this.wrongMarked = true;
        this.wrongPeeks++;
      }
      if (this.state === 'exposed' && rt >= this.enemyFireAt) {
        this.deaths++;
        this.sfx.miss();
        this.e.onFlash?.('VURULDUN', false);
        this._endRound('#ff4b5c');
      } else if (rt - this.cueT > this.p.timeout) {
        this.timeouts++;
        this.sfx.miss();
        this.e.onFlash?.('süre doldu', false);
        this._endRound('#ff9a1f');
      }
    }
    this.checkEnd(t);
  }

  /** Hareket halindeyken atış sapması (°). */
  _spread() {
    const f = Math.min(1, Math.abs(this.v) / this.p.speed);
    return f < 0.3 ? 0 : this.p.moveSpread * ((f - 0.3) / 0.7);
  }

  mouseDown(button, t) {
    if (!this.active || button !== 0) return;
    const rt = this.rel(t);
    if (!this.gun.ready(rt)) return;
    this.shots++;
    const spread = this._spread();
    const moving = spread > 0;
    if (moving) this.movingShots++;
    const e = this.e;
    const dy = (this.rng() * 2 - 1) * spread;
    const dp = (this.rng() * 2 - 1) * spread;
    e.recoilYaw += dy;
    e.recoil += dp;
    let part = 0;
    if (this.state === 'cue' || this.state === 'exposed') {
      this._updateWorld();
      const dir = e.aimDir(e._v5);
      const u = this.bot.userData;
      if (e.sphereHit(this.headW, u.headRadius).hit && !this._occluded(this.headW, dir)) part = 2;
      else if (e.capsuleHit(this.aW, this.bW, u.bodyRadius) && !this._occluded(this.aW.clone().lerp(this.bW, 0.5), dir)) part = 1;
    }
    e.recoilYaw -= dy;
    e.recoil -= dp;
    this.gun.shot(rt);
    if (!part) {
      this.sfx.shot();
      return;
    }
    this.hitsN++;
    this.roundShots++;
    if (part === 1 && !this.bodyHit) {
      // Gövde: ilk isabet yaralar, ikinci isabet öldürür
      this.bodyHit = true;
      this.sfx.hit();
      this.e.onFlash?.('gövde', false);
      return;
    }
    this.bodyHit = false;
    const fromVis = this.visT != null ? rt - this.visT : NaN;
    const fromCue = rt - this.cueT;
    if (fromVis < 0.1) this.guesses++;
    else this.results.push({ side: this.side, fromCue, fromVis, shots: this.roundShots, moving });
    this.last = fromCue;
    this.sfx.kill();
    const off = this.e.scene.position;
    this.e.popEffect(this.headW.clone().sub(off), this.p.headR * 2);
    this.e.onFlash?.(fmtMs(fromCue), true);
    this._endRound('#3dff8b');
  }

  liveStats() {
    const r = this.results;
    return [
      { label: 'Öldürme', value: String(r.length + this.guesses) },
      { label: 'Ort. süre', value: r.length ? fmtMs(mean(r.map((x) => x.fromCue))) : '—' },
      { label: 'Vuruldun', value: String(this.deaths) },
    ];
  }

  summary() {
    const r = this.results;
    const kills = r.length + this.guesses;
    const rounds = kills + this.deaths + this.timeouts;
    const side = (s) => r.filter((x) => x.side === s).map((x) => x.fromCue);
    const L = side(-1);
    const R = side(1);
    return [
      ['Kazanılan tur', `${kills} / ${rounds}`],
      ['Ok yandıktan sonra vurma (ort.)', r.length ? fmtMs(mean(r.map((x) => x.fromCue))) : '—'],
      ['Düşmanı görünce vurma (ort.)', r.length ? fmtMs(mean(r.map((x) => x.fromVis))) : '—'],
      ['Görünce vurma (medyan)', r.length ? fmtMs(median(r.map((x) => x.fromVis))) : '—'],
      ['En hızlı tur', r.length ? fmtMs(Math.min(...r.map((x) => x.fromCue))) : '—'],
      ['Vuruldun (düşman önce ateş etti)', String(this.deaths)],
      ['Süre doldu', String(this.timeouts)],
      ['Yanlış tarafa peek', String(this.wrongPeeks)],
      ['İsabet (tüm mermiler)', pct(this.hitsN, this.shots)],
      ['Koşarken atış', `${pct(this.movingShots, this.shots)}${this.movingShots && (this.game === 'cs2' || this.game === 'valorant') ? ' (dur, sonra ateş et)' : ''}`],
      ['Sol peek ort.', L.length ? fmtMs(mean(L)) : '—'],
      ['Sağ peek ort.', R.length ? fmtMs(mean(R)) : '—'],
      ['Tahmin (100 ms altı, ortalamaya girmez)', String(this.guesses)],
    ];
  }

  finish() {
    return { summary: this.summary() };
  }

  dispose() {
    this.keys.left = this.keys.right = false;
    this.e.scene.position.set(0, 0, 0);
    if (this.bot) this.e.remove(this.bot);
    this.bot = null;
    super.dispose();
  }
}
