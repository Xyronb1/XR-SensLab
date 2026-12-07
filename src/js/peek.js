// Peek antrenmanı (arena): başlangıç plakasındasın, önünde uzun bir siper (duvar) var.
// Ok düşmanın yerini gösterir: sol, sağ, sol üst (platform), sağ üst (platform).
// A/D ile birkaç adım siperden çıkıp vurursun. Tur bitince başlangıç plakasına ışınlanırsın;
// plakada ~1 sn bekleyince yeni düşman gelir (plakadan çıkarsan bekler).
//
// - Hareket: kamerayı oynatmak yerine sahne ters yönde kaydırılır (scene.position), böylece
//   isabet testleri kamera merkezli kalır. Siper/platform testleri "yerel" koordinatta yapılır
//   (oyuncu = (px, 0, 0)).
// - CS2: Source tarzı hareket fiziği (sürtünme + ivme, 1 birim = 1 inç). Tuşu bırakınca yavaş
//   durursun; ters tuşa basınca (counter-strafe) çok daha hızlı durursun. Hız azami hızın %34'ünün
//   altına inince mermi isabetli gider. Diğer oyunlarda basit ivme modeli.
// - Düşman seni gördükten reaksiyon süresi sonra ateş eder: geç kalırsan "vuruldun".
// - Silah tam otomatik: basılı tutunca sprey atar (silahın tepme deseniyle).
import * as THREE from '../../node_modules/three/build/three.module.js';
import { BaseScenario } from './scenarios.js';
import { Recoil, GAME_WEAPONS } from './weapons.js';
import { mean, median } from './util.js';

const g4 = (game, t) => t[game] ?? t.default;
const fmtMs = (s) => (Number.isFinite(s) ? `${Math.round(s * 1000)} ms` : '—');
const pct = (a, b) => (b > 0 ? `${Math.round((a / b) * 100)}%` : '—');

/** Siper: oyuncunun önündeki duvar (yerel koordinat; göz yüksekliği y = 0). */
export const COVER = { halfW: 1.2, front: 2.6, depth: 0.6, top: 2.4 };
export const MAX_X = 3.6; // en fazla bu kadar yana çıkılabilir (m)
const PLATE_R = 0.4; // başlangıç plakası (yanal yarıçap, m)
const IDLE = '#33415a';
const INCH = 0.0254;

/** CS2 hareket sabitleri (Source birimleri → metre). sv_friction 5.2, sv_stopspeed 80, sv_accelerate 5.5. */
export const CS_MOVE = { maxSpeed: 215 * INCH, stopSpeed: 80 * INCH, friction: 5.2, accelerate: 5.5 };

export const PEEK_PARAMS = (g) => ({
  physics: g === 'cs2' ? 'source' : 'simple',
  speed: g4(g, { cs2: CS_MOVE.maxSpeed, valorant: 5.4, apex: 6.2, fortnite: 5.6 }), // m/s (tüfekle koşu)
  accelT: 0.07, // basit modelde tam hıza çıkma / durma süresi
  accurateFrac: g4(g, { cs2: 0.34, default: 0.3 }), // bu hız oranının altında mermi sapmaz
  enemyRT: g4(g, { cs2: 0.42, valorant: 0.42, apex: 0.5, fortnite: 0.5 }), // düşmanın seni görüp ateş etmesi
  moveSpread: g4(g, { cs2: 6.0, valorant: 4.0, apex: 0.6, fortnite: 1.5 }), // tam hızda atış sapması (°)
  headR: g4(g, { cs2: 0.15, valorant: 0.15, default: 0.18 }),
  dmin: g4(g, { cs2: 10, valorant: 10, apex: 9, fortnite: 8 }),
  dmax: g4(g, { cs2: 24, valorant: 22, apex: 20, fortnite: 18 }),
  timeout: 4.5, // ok yandıktan sonra bu sürede vurulmazsa tur kaçar
  armDelay: 1.0, // plakada bu kadar bekleyince geri sayım başlar
  cueDelay: [0.3, 1.0], // sonra rastgele bu kadar içinde düşman gelir
  resetDelay: 0.6, // tur sonucu görünür kalsın, sonra ışınlan
  bodyToKill: g4(g, { cs2: 3, valorant: 3, default: 4 }), // gövdeye kaç isabette ölür (kafa = tek)
  highChance: 0.4, // üst platformdan gelme olasılığı
});

/** Platformlar: siperin iki yanında, uzaklaştıkça yükselen 3'er platform (önü açık, ayaklı). */
function platformLayout(p) {
  const zs = [p.dmin + 1.5, (p.dmin + p.dmax) / 2 + 0.5, p.dmax - 1.5];
  const rs = [0.5, 0.8, 1.05]; // o platformu görmek için gereken yan çıkış (m)
  const hs = [2.2, 3.0, 3.8]; // platform üstünün zeminden yüksekliği (m): arkadakiler daha yüksek
  const out = [];
  for (const side of [-1, 1]) {
    for (let i = 0; i < 3; i++) {
      const z = zs[i];
      const r = rs[i];
      // Bot platformun ön kenarına yakın durur: hizayı ön kenara göre kur
      const zBot = z - 0.6;
      const x = side * (r + ((COVER.halfW - r) * zBot) / COVER.front);
      out.push({ side, x, z, h: hs[i], w: 2.0, d: 2.0 });
    }
  }
  return out;
}

export class PeekScenario extends BaseScenario {
  constructor(engine, opts) {
    super(engine, opts);
    this.gun = new Recoil(engine, opts.weapon || GAME_WEAPONS[this.game][0], this.rng);
    this.state = 'arm';
    this.px = 0; // oyuncunun yanal konumu (m, sağ +)
    this.v = 0;
    this.keys = { left: false, right: false };
    this.side = 0;
    this.high = false;
    this.visible = false;
    this.firing = false;
    this.lastShot = -Infinity;
    this.results = []; // { side, high, fromCue, fromVis, shots, moving, stop }
    this.deaths = 0;
    this.timeouts = 0;
    this.wrongPeeks = 0;
    this.shots = 0;
    this.hitsN = 0;
    this.movingShots = 0;
    this.guesses = 0;
    this.stops = []; // { dur, counter } hızlıdan isabetli hıza iniş
    this.stopStart = null;
    this.stopCounter = false;
    this.lastStop = null;
    this.speedFrac = 0;
    this.last = null;
    this.headW = new THREE.Vector3();
    this.aW = new THREE.Vector3();
    this.bW = new THREE.Vector3();
    this._ray = new THREE.Ray();
    this._hit = new THREE.Vector3();
    this._o = new THREE.Vector3();
    this._t = new THREE.Vector3();
    this._d = new THREE.Vector3();
    this._mid = new THREE.Vector3();
    const f = engine.floorY;
    this.coverBox = new THREE.Box3(
      new THREE.Vector3(-COVER.halfW, f, -(COVER.front + COVER.depth)),
      new THREE.Vector3(COVER.halfW, COVER.top, -COVER.front),
    );
    this.platforms = platformLayout(this.p);
    this.occluders = [this.coverBox];
    for (const pl of this.platforms) {
      const top = f + pl.h;
      pl.top = top;
      pl.box = new THREE.Box3(new THREE.Vector3(pl.x - pl.w / 2, top - 0.3, -pl.z - pl.d / 2), new THREE.Vector3(pl.x + pl.w / 2, top, -pl.z + pl.d / 2));
      this.occluders.push(pl.box);
    }
  }

  preview() {
    super.preview();
    const e = this.e;
    const f = e.floorY;
    const h = COVER.top - f;
    const wallMat = new THREE.MeshStandardMaterial({ color: '#1d2738', roughness: 0.9, emissive: new THREE.Color('#0b111b'), emissiveIntensity: 1 });
    const edgeMat = new THREE.MeshBasicMaterial({ color: '#2f4766' });
    const add = (m) => {
      this.track(m);
      e.scene.add(m);
      return m;
    };
    // Siper (duvar) ve köşe çizgileri
    const cover = add(new THREE.Mesh(new THREE.BoxGeometry(COVER.halfW * 2, h, COVER.depth), wallMat));
    cover.position.set(0, f + h / 2, -(COVER.front + COVER.depth / 2));
    for (const sx of [-1, 1]) {
      const edge = add(new THREE.Mesh(new THREE.BoxGeometry(0.035, h, 0.035), edgeMat));
      edge.position.set(sx * (COVER.halfW - 0.017), f + h / 2, -COVER.front + 0.018);
    }
    // Platformlar: kalın tabla + 4 ayak + ön kenarda ışık şeridi
    const slabMat = new THREE.MeshStandardMaterial({ color: '#202b3d', roughness: 0.85, emissive: new THREE.Color('#0d1522'), emissiveIntensity: 1 });
    const legMat = new THREE.MeshStandardMaterial({ color: '#161d29', roughness: 0.9 });
    const stripMat = new THREE.MeshBasicMaterial({ color: '#2a6a8a' });
    for (const pl of this.platforms) {
      const slab = add(new THREE.Mesh(new THREE.BoxGeometry(pl.w, 0.3, pl.d), slabMat));
      slab.position.set(pl.x, pl.top - 0.15, -pl.z);
      for (const lx of [-1, 1]) {
        for (const lz of [-1, 1]) {
          const legH = pl.h - 0.3;
          const leg = add(new THREE.Mesh(new THREE.BoxGeometry(0.12, legH, 0.12), legMat));
          leg.position.set(pl.x + lx * (pl.w / 2 - 0.12), f + legH / 2, -pl.z + lz * (pl.d / 2 - 0.12));
        }
      }
      const strip = add(new THREE.Mesh(new THREE.BoxGeometry(pl.w, 0.04, 0.04), stripMat));
      strip.position.set(pl.x, pl.top - 0.02, -pl.z + pl.d / 2 + 0.01);
    }
    this._dressArena(add, slabMat, legMat, stripMat);
    // Oklar (siperin ön yüzünde): sol, sağ, sol üst, sağ üst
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
    const defs = [
      { key: '-1:0', x: -0.65, y: -0.1, rz: 0 },
      { key: '1:0', x: 0.65, y: -0.1, rz: Math.PI },
      { key: '-1:1', x: -0.65, y: 0.55, rz: -Math.PI / 4 },
      { key: '1:1', x: 0.65, y: 0.55, rz: (5 * Math.PI) / 4 },
    ];
    this.arrows = {};
    for (const d of defs) {
      const m = add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: IDLE })));
      m.position.set(d.x, d.y, -COVER.front + 0.012);
      m.rotation.z = d.rz;
      m.scale.setScalar(1.5);
      this.arrows[d.key] = m;
    }
    // Hazır lambası (siperin ortasında) ve başlangıç plakası (zeminde)
    this.lamp = add(new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.07), new THREE.MeshBasicMaterial({ color: IDLE })));
    this.lamp.position.set(0, 0.22, -COVER.front + 0.012);
    this.plate = add(new THREE.Mesh(new THREE.RingGeometry(PLATE_R - 0.08, PLATE_R, 40), new THREE.MeshBasicMaterial({ color: IDLE, side: THREE.DoubleSide })));
    this.plate.rotation.x = -Math.PI / 2;
    this.plate.position.set(0, f + 0.004, -0.35);
    this.plateFill = add(new THREE.Mesh(new THREE.CircleGeometry(PLATE_R - 0.08, 40), new THREE.MeshBasicMaterial({ color: '#0f1724', transparent: true, opacity: 0.7, side: THREE.DoubleSide })));
    this.plateFill.rotation.x = -Math.PI / 2;
    this.plateFill.position.set(0, f + 0.003, -0.35);
    this._newBot();
    this.bot.visible = false;
  }

  /**
   * Arena süsü (sadece görsel, isabet/görüş testine girmez): yan duvarlar, kasalar, arka sütunlar.
   * Hepsi düşmanların çıkabileceği bölgenin dışında (|x| > 8.5 veya z > dmax + 3).
   */
  _dressArena(add, wallMat, darkMat, stripMat) {
    const f = this.e.floorY;
    const zFar = this.p.dmax + 4;
    const box = (w, h, d, x, z, mat = wallMat, y = f + h / 2) => {
      const m = add(new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat));
      m.position.set(x, y, -z);
      return m;
    };
    const crateMat = new THREE.MeshStandardMaterial({ color: '#2b2a26', roughness: 0.85, emissive: new THREE.Color('#12110d'), emissiveIntensity: 1 });
    const crateEdge = new THREE.MeshBasicMaterial({ color: '#5a4a2a' });
    const crate = (s, x, z, y = f + s / 2) => {
      box(s, s, s, x, z, crateMat, y);
      box(s + 0.02, 0.05, s + 0.02, x, z, crateEdge, y + s / 2 - 0.025);
      box(s + 0.02, 0.05, s + 0.02, x, z, crateEdge, y - s / 2 + 0.025);
    };
    for (const sx of [-1, 1]) {
      // Uzun yan duvar (iki parça, arası kapı boşluğu) + üst şerit
      box(0.5, 3.2, 9, sx * 10.5, 9);
      box(0.5, 3.2, 9, sx * 10.5, 21);
      box(0.52, 0.06, 9, sx * 10.5, 9, stripMat, f + 3.2);
      box(0.52, 0.06, 9, sx * 10.5, 21, stripMat, f + 3.2);
      // Kasalar yan duvar dibinde ve arkada
      crate(1.2, sx * 9.4, 6.5);
      crate(1.0, sx * 9.5, 15.2);
      crate(0.9, sx * 9.5, 15.2, f + 1.0 + 0.45);
      crate(1.2, sx * 4.5, zFar + 1.5);
      crate(1.0, sx * 6.0, zFar + 0.8);
      // Arka sütunlar
      box(0.9, 6, 0.9, sx * 2.5, zFar + 3, darkMat);
      box(0.92, 0.06, 0.92, sx * 2.5, zFar + 3, stripMat, f + 6);
    }
    // Arka duvar parçası (oyun alanını kapatır)
    box(12, 2.4, 0.5, 0, zFar + 6);
    box(12, 0.06, 0.52, 0, zFar + 6, stripMat, f + 2.4);
  }

  begin() {
    super.begin();
    this._toStart();
  }

  _newBot() {
    if (this.bot) this.e.remove(this.bot);
    this.bot = this.e.makeBot({ headRadius: this.p.headR, bodyColor: '#3a2630' });
  }

  _setArrow(key, color) {
    if (!this.arrows) return;
    for (const k of Object.keys(this.arrows)) this.arrows[k].material.color.set(k === key ? color : IDLE);
  }

  _setPlate(color) {
    this.plate?.material.color.set(color);
    this.lamp?.material.color.set(color);
  }

  /** Başlangıca ışınla: konum ve hız sıfır, şarjör dolu, ateş bırakılmış sayılır. */
  _toStart() {
    this.px = 0;
    this.v = 0;
    this.e.scene.position.x = 0;
    this.firing = false;
    this.stopStart = null;
    this.gun.ammo = this.gun.w.mag;
    this.gun.reloadUntil = -1;
    this.gun.idx = 0;
    this.e.recoil = 0;
    this.e.recoilYaw = 0;
    this.state = 'arm';
    this.onPlateT = null;
    this.cueAt = null;
    this._setPlate('#ffb020');
  }

  /** Yerel koordinatta: oyuncu (px, 0, 0) noktasından hedefe giden çizgi bir engelden geçiyor mu? */
  _blockedLocal(px, target, dir = null) {
    const o = this._o.set(px, 0, 0);
    const dist = this._d.copy(target).sub(o).length();
    this._ray.origin.copy(o);
    if (dir) this._ray.direction.copy(dir).normalize();
    else this._ray.direction.copy(target).sub(o).normalize();
    for (const b of this.occluders) {
      if (this._ray.intersectBox(b, this._hit) && this._hit.distanceTo(o) < dist - 0.02) return true;
    }
    return false;
  }

  /** Kameradan (orijin) dünya noktası p'ye giden çizgi siper/platformdan geçiyor mu? */
  _occluded(p, dir = null) {
    const local = this._t.copy(p).sub(this.e.scene.position);
    return this._blockedLocal(this.px, local, dir);
  }

  /** Aday konum: başlangıçtan görünmüyor, birkaç adım çıkınca görünüyor mu? */
  _spawnOk(pos, side) {
    const u = this.bot.userData;
    const head = new THREE.Vector3(pos.x, pos.y + u.head.position.y, pos.z);
    const chest = new THREE.Vector3(pos.x, pos.y + u.bodyHeight * 0.6, pos.z);
    if (!this._blockedLocal(0, head) || !this._blockedLocal(0, chest)) return false;
    for (const px of [1.9, 2.8]) {
      if (this._blockedLocal(side * px, head) || this._blockedLocal(side * px, chest)) return false;
    }
    return true;
  }

  /** Düşmanı seçilen tarafta (yerde veya platformda) siperin arkasına koyar. */
  _placeEnemy(side, high) {
    const p = this.p;
    const f = this.e.floorY;
    const pos = new THREE.Vector3();
    const plats = this.platforms.filter((q) => q.side === side);
    let ok = false;
    for (let tries = 0; tries < 40 && !ok; tries++) {
      if (high) {
        const pl = plats[Math.floor(this.rng() * plats.length)];
        pos.set(pl.x + this.rng.range(-0.3, 0.3), pl.top, -(pl.z - pl.d / 2 + 0.45));
      } else {
        const zT = this.rng.range(p.dmin, p.dmax);
        const r = this.rng.range(0.4, 1.0) * COVER.halfW;
        pos.set(side * (r + ((COVER.halfW - r) * zT) / COVER.front), f, -zT);
      }
      ok = this._spawnOk(pos, side);
    }
    if (!ok) {
      // Güvenli yedek: yerde, orta mesafe, ~0.7 m çıkışla görünen konum
      const zT = (p.dmin + p.dmax) / 2;
      const r = 0.7;
      pos.set(side * (r + ((COVER.halfW - r) * zT) / COVER.front), f, -zT);
    }
    this.bot.position.copy(pos);
    this.bot.rotation.y = Math.atan2(pos.x, -pos.z); // oyuncuya dönük
    this.bot.visible = true;
  }

  _updateWorld() {
    const off = this.e.scene.position;
    const u = this.bot.userData;
    const b = this.bot.position;
    this.headW.set(b.x, b.y + u.head.position.y, b.z).add(off);
    this.aW.set(b.x, b.y + u.bodyRadius, b.z).add(off);
    this.bW.set(b.x, b.y + u.bodyHeight - u.bodyRadius, b.z).add(off);
  }

  _endRound(color) {
    this._setArrow(`${this.side}:${this.high ? 1 : 0}`, color);
    this.bot.visible = false;
    this.firing = false;
    this.state = 'reset';
    this.side = 0;
    this.visible = false;
    this.resetAt = this.nowRt + this.p.resetDelay;
  }

  keyDown(code) {
    if (code === 'KeyA' || code === 'ArrowLeft') this.keys.left = true;
    else if (code === 'KeyD' || code === 'ArrowRight') this.keys.right = true;
    else if (code === 'KeyR' && this.nowRt != null) this.gun.reload(this.nowRt);
  }

  keyUp(code) {
    if (code === 'KeyA' || code === 'ArrowLeft') this.keys.left = false;
    else if (code === 'KeyD' || code === 'ArrowRight') this.keys.right = false;
  }

  get wishDir() {
    return (this.keys.right ? 1 : 0) - (this.keys.left ? 1 : 0);
  }

  /** Mermi şu an isabetli mi (hız eşiğin altında)? */
  get accurate() {
    return this.speedFrac <= this.p.accurateFrac;
  }

  _move(dt) {
    const p = this.p;
    const dir = this.wishDir;
    if (p.physics === 'source') {
      // Source zemin hareketi: önce sürtünme, sonra istenen yönde ivme (hız sınırına kadar)
      const n = Math.max(1, Math.ceil(dt / 0.004));
      const h = dt / n;
      for (let i = 0; i < n; i++) {
        const sp = Math.abs(this.v);
        if (sp > 0) {
          const control = Math.max(sp, CS_MOVE.stopSpeed);
          const ns = Math.max(0, sp - control * CS_MOVE.friction * h);
          this.v *= ns / sp;
        }
        if (dir) {
          const add = p.speed - this.v * dir;
          if (add > 0) this.v += Math.min(CS_MOVE.accelerate * p.speed * h, add) * dir;
        }
      }
    } else {
      const acc = (p.speed / p.accelT) * dt;
      this.v += Math.max(-acc, Math.min(acc, dir * p.speed - this.v));
    }
    this.px += this.v * dt;
    if (this.px > MAX_X || this.px < -MAX_X) {
      this.px = Math.max(-MAX_X, Math.min(MAX_X, this.px));
      this.v = 0;
      this.stopStart = null; // duvara çarpmak durma becerisi sayılmaz
    }
    this.e.scene.position.x = -this.px;
  }

  /** Durma ölçümü: hızlıyken hareket tuşu bırakılınca/ters tuşa basılınca başlar, isabetli hıza inince biter. */
  _trackStop(rt) {
    const p = this.p;
    const frac = Math.abs(this.v) / p.speed;
    this.speedFrac = frac;
    const mv = Math.sign(this.v);
    const dir = this.wishDir;
    if (frac > p.accurateFrac) {
      if (dir === mv) this.stopStart = null; // hâlâ aynı yöne koşuyor
      else {
        if (this.stopStart == null) {
          this.stopStart = rt;
          this.stopCounter = false;
        }
        if (dir === -mv) this.stopCounter = true;
      }
    } else if (this.stopStart != null) {
      this.lastStop = { dur: rt - this.stopStart, counter: this.stopCounter, t: rt };
      this.stops.push(this.lastStop);
      this.stopStart = null;
    }
  }

  update(t, dt) {
    if (!this.active) return;
    const rt = this.rel(t);
    this.nowRt = rt;
    this._move(dt);
    this._trackStop(rt);
    // Tam otomatik: basılı tutunca atış hızında sprey
    if (this.firing && !this.gun.semi) {
      while (rt - this.lastShot >= this.gun.interval && this.gun.canFire(rt)) {
        this.lastShot += this.gun.interval;
        if (rt - this.lastShot > this.gun.interval) this.lastShot = rt;
        this._fire(rt);
      }
    }
    this.gun.recover(rt, dt, this.firing);
    this.gun.reloading(rt);

    if (this.state === 'reset') {
      if (rt >= this.resetAt) {
        this._setArrow(null, IDLE);
        this._toStart();
      }
    } else if (this.state === 'arm') {
      const onPlate = Math.abs(this.px) < PLATE_R;
      if (!onPlate) {
        if (this.onPlateT != null || this.cueAt != null) this._setPlate('#ffb020');
        this.onPlateT = null;
        this.cueAt = null;
      } else {
        if (this.onPlateT == null) this.onPlateT = rt;
        if (this.cueAt == null && rt - this.onPlateT >= this.p.armDelay) {
          this.cueAt = rt + this.rng.range(this.p.cueDelay[0], this.p.cueDelay[1]);
          this._setPlate('#16e0ff');
        }
      }
      if (this.cueAt != null && rt >= this.cueAt) {
        this.side = this.rng.sign();
        this.high = this.rng() < this.p.highChance;
        this._placeEnemy(this.side, this.high);
        this._setArrow(`${this.side}:${this.high ? 1 : 0}`, '#16e0ff');
        this._setPlate(IDLE);
        this.state = 'cue';
        this.cueT = rt;
        this.visT = null;
        this.roundBullets = 0;
        this.bodyHits = 0;
        this.firstMoving = null;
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
    const f = this.speedFrac;
    const a = this.p.accurateFrac;
    return f <= a ? 0 : this.p.moveSpread * Math.min(1, (f - a) / (1 - a));
  }

  /** Bir mermi: hareket sapması + tepme deseni (gun.shot) ile. */
  _fire(rt) {
    const spread = this._spread();
    const moving = spread > 0;
    const e = this.e;
    const inRound = this.state === 'cue' || this.state === 'exposed';
    if (inRound) {
      this.shots++;
      if (moving) this.movingShots++;
      this.roundBullets++;
      if (this.firstMoving == null) this.firstMoving = moving;
    }
    const dy = (this.rng() * 2 - 1) * spread;
    const dp = (this.rng() * 2 - 1) * spread;
    e.recoilYaw += dy;
    e.recoil += dp;
    let part = 0;
    if (inRound) {
      this._updateWorld();
      const dir = e.aimDir(e._v5);
      const u = this.bot.userData;
      if (e.sphereHit(this.headW, u.headRadius).hit && !this._occluded(this.headW, dir)) part = 2;
      else if (e.capsuleHit(this.aW, this.bW, u.bodyRadius) && !this._occluded(this._mid.copy(this.aW).lerp(this.bW, 0.5), dir)) part = 1;
    }
    e.recoilYaw -= dy;
    e.recoil -= dp;
    this.gun.shot(rt);
    if (!part) {
      this.sfx.shot();
      return;
    }
    this.hitsN++;
    if (part === 1) {
      this.bodyHits++;
      if (this.bodyHits < this.p.bodyToKill) {
        this.sfx.hit();
        if (this.bodyHits === 1) this.e.onFlash?.('gövde', false);
        return;
      }
    }
    const fromVis = rt - (this.visT ?? rt);
    const fromCue = rt - this.cueT;
    const stop = this.lastStop && this.lastStop.t >= this.cueT ? this.lastStop : null;
    if (fromVis < 0.1) this.guesses++;
    else this.results.push({ side: this.side, high: this.high, fromCue, fromVis, shots: this.roundBullets, moving: !!this.firstMoving, stop });
    this.last = fromCue;
    this.sfx.kill();
    const off = this.e.scene.position;
    this.e.popEffect(this.headW.clone().sub(off), this.p.headR * 2);
    const cs = this.p.physics === 'source' && this.firstMoving ? ' · koşarken!' : '';
    this.e.onFlash?.(fmtMs(fromCue) + cs, true);
    this._endRound('#3dff8b');
  }

  mouseDown(button, t) {
    if (!this.active || button !== 0) return;
    const rt = this.rel(t);
    this.firing = true;
    if (rt - this.lastShot >= this.gun.interval - 1e-9 && this.gun.canFire(rt)) {
      this.lastShot = rt;
      this._fire(rt);
    }
  }

  mouseUp(button) {
    if (button === 0) this.firing = false;
  }

  liveStats() {
    const r = this.results;
    const out = [
      { label: 'Öldürme', value: String(r.length + this.guesses) },
      { label: 'Ort. süre', value: r.length ? fmtMs(mean(r.map((x) => x.fromCue))) : '—' },
      { label: 'Vuruldun', value: String(this.deaths) },
    ];
    if (this.p.physics === 'source') out.push({ label: 'Hız', value: this.accurate ? 'İSABETLİ' : `%${Math.round(this.speedFrac * 100)}` });
    return out;
  }

  summary() {
    const r = this.results;
    const kills = r.length + this.guesses;
    const rounds = kills + this.deaths + this.timeouts;
    const avg = (arr) => (arr.length ? fmtMs(mean(arr)) : '—');
    const side = (s) => r.filter((x) => x.side === s).map((x) => x.fromCue);
    const rows = [
      ['Kazanılan tur', `${kills} / ${rounds}`],
      ['Ok yandıktan sonra vurma (ort.)', avg(r.map((x) => x.fromCue))],
      ['Düşmanı görünce vurma (ort.)', avg(r.map((x) => x.fromVis))],
      ['Görünce vurma (medyan)', r.length ? fmtMs(median(r.map((x) => x.fromVis))) : '—'],
      ['En hızlı tur', r.length ? fmtMs(Math.min(...r.map((x) => x.fromCue))) : '—'],
      ['Vuruldun (düşman önce ateş etti)', String(this.deaths)],
      ['Süre doldu', String(this.timeouts)],
      ['Yanlış tarafa peek', String(this.wrongPeeks)],
      ['İsabet (tüm mermiler)', pct(this.hitsN, this.shots)],
      ['Koşarken atış', `${pct(this.movingShots, this.shots)}${this.movingShots && (this.game === 'cs2' || this.game === 'valorant') ? ' (dur, sonra ateş et)' : ''}`],
    ];
    if (this.p.physics === 'source') {
      const cs = this.stops.filter((s) => s.counter);
      const rel = this.stops.filter((s) => !s.counter);
      rows.push(
        ['Counter-strafe ile durma', `${cs.length} / ${this.stops.length}`],
        ['Durma süresi (counter-strafe)', avg(cs.map((s) => s.dur))],
        ['Durma süresi (sadece bırakınca)', avg(rel.map((s) => s.dur))],
        ['İlk mermiyi durarak atma', pct(r.filter((x) => !x.moving).length, r.length)],
      );
    }
    rows.push(
      ['Yer / üst platform ort.', `${avg(r.filter((x) => !x.high).map((x) => x.fromCue))} / ${avg(r.filter((x) => x.high).map((x) => x.fromCue))}`],
      ['Sol / sağ peek ort.', `${avg(side(-1))} / ${avg(side(1))}`],
      ['Tahmin (100 ms altı, ortalamaya girmez)', String(this.guesses)],
    );
    return rows;
  }

  finish() {
    return { summary: this.summary() };
  }

  dispose() {
    this.keys.left = this.keys.right = false;
    this.firing = false;
    this.e.scene.position.set(0, 0, 0);
    this.e.recoil = 0;
    this.e.recoilYaw = 0;
    if (this.bot) this.e.remove(this.bot);
    this.bot = null;
    super.dispose();
  }
}
