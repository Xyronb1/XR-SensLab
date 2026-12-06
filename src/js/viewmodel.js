// Birinci şahıs silah modeli (viewmodel): basit şekillerden çizilmiş özgün modeller
// ve tepme animasyonları. Oyun dosyası kullanılmaz.
//
// Ana sahneden ayrı küçük bir sahne + sabit kamera; ana sahnenin üstüne derinlik
// temizlenerek çizilir, böylece silah duvarların içine girmez ve FOV'dan bağımsız kalır.
// Animasyonlar: yaylı geri tepme (geri + yukarı), tabanca slide'ı, namlu alevi ve ışığı,
// kovan fırlatma, şarjör değiştirme, mouse'a göre sallanma. Kare başına bellek ayırma yok.
import * as THREE from '../../node_modules/three/build/three.module.js';

const GLOVE = '#1d2026';
const SLEEVE = '#272c33';
const BARREL = '#15171a';

/** Kritik sönümlüye yakın yay: x'' = -k x - c x' */
class Spring {
  constructor(k, c) {
    this.k = k;
    this.c = c;
    this.x = 0;
    this.v = 0;
  }

  kick(v) {
    this.v += v;
  }

  step(dt) {
    // Kararlılık için küçük alt adımlar (dt en fazla 50 ms)
    const n = Math.max(1, Math.ceil(dt / 0.004));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      this.v += (-this.k * this.x - this.c * this.v) * h;
      this.x += this.v * h;
    }
    return this.x;
  }

  reset() {
    this.x = 0;
    this.v = 0;
  }
}

export class ViewModel {
  constructor() {
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(54, 16 / 9, 0.01, 10);
    this.scene.add(new THREE.HemisphereLight('#c9d6ea', '#20242c', 1.25));
    const key = new THREE.DirectionalLight('#ffffff', 1.6);
    key.position.set(-0.6, 1, 0.4);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight('#6fb7ff', 0.6);
    rim.position.set(1, 0.2, -1);
    this.scene.add(rim);
    // Namlu ışığı: her zaman sahnede, sadece şiddeti değişir (shader yeniden derlenmesin)
    this.flashLight = new THREE.PointLight('#ffb35c', 0, 1.2, 2);
    this.scene.add(this.flashLight);

    this.root = new THREE.Group(); // sallanma + tepme uygulanan kök
    this.scene.add(this.root);
    this.models = new Map();
    this.cur = null;
    this.weapon = null;

    this.kickZ = new Spring(520, 34); // geri tepme (m)
    this.kickRot = new Spring(420, 30); // namlu kalkması (rad)
    this.kickSide = new Spring(300, 26);
    this.swayX = 0;
    this.swayY = 0;
    this.slide = 0; // 0..1 tabanca slide geri
    this.flashT = 0;
    this.reloadT = -1;
    this.reloadDur = 1;
    this.t = 0;
    this.enabled = true;

    this._flashMat = new THREE.MeshBasicMaterial({
      color: '#ffcf7a',
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.flash = this._makeFlash();
    this._casings = [];
    this._casingIdx = 0;
    const cg = new THREE.CylinderGeometry(0.0045, 0.0045, 0.022, 6);
    cg.rotateZ(Math.PI / 2);
    const cm = new THREE.MeshStandardMaterial({ color: '#c99a3c', metalness: 0.8, roughness: 0.35 });
    for (let i = 0; i < 10; i++) {
      const m = new THREE.Mesh(cg, cm);
      m.visible = false;
      m.userData = { v: new THREE.Vector3(), w: new THREE.Vector3(), life: 0 };
      this.scene.add(m);
      this._casings.push(m);
    }
    this._tmp = new THREE.Vector3();
  }

  _makeFlash() {
    const g = new THREE.Group();
    const geo = new THREE.PlaneGeometry(1, 1);
    for (let i = 0; i < 3; i++) {
      const m = new THREE.Mesh(geo, this._flashMat);
      m.rotation.z = (i * Math.PI) / 3;
      m.scale.set(0.11, 0.035, 1);
      g.add(m);
    }
    const side = new THREE.Mesh(geo, this._flashMat);
    side.rotation.y = Math.PI / 2;
    side.scale.set(0.16, 0.05, 1);
    side.position.z = -0.05;
    g.add(side);
    g.visible = false;
    return g;
  }

  setAspect(a) {
    this.camera.aspect = a;
    this.camera.updateProjectionMatrix();
  }

  /** Silahı değiştirir (null = model yok). */
  setWeapon(w) {
    if (this.cur) {
      this.root.remove(this.cur);
      this.cur.remove(this.flash);
    }
    this.cur = null;
    this.weapon = w || null;
    this.reloadT = -1;
    this.kickZ.reset();
    this.kickRot.reset();
    this.kickSide.reset();
    this.slide = 0;
    this.flashT = 0;
    this.flashLight.intensity = 0;
    this.flash.visible = false;
    this._flashMat.opacity = 0;
    for (const c of this._casings) c.visible = false;
    if (!w || !w.model) return;
    let m = this.models.get(w.id);
    if (!m) {
      m = buildModel(w.model);
      this.models.set(w.id, m);
    }
    this.cur = m;
    this.root.add(m);
    m.userData.muzzle.add(this.flash);
    this.flash.scale.setScalar((w.model.suppressor ? 0.45 : 1) * (w.model.kind === 'pistol' ? 0.6 : 1));
    this._resetPose();
  }

  get visible() {
    return this.enabled && !!this.cur;
  }

  _resetPose() {
    const m = this.cur;
    m.position.copy(m.userData.rest);
    m.rotation.set(0, 0, 0);
  }

  /** Bir mermi atıldı. */
  shot() {
    if (!this.cur) return;
    const pistol = this.weapon.model.kind === 'pistol';
    const sup = !!this.weapon.model.suppressor;
    this.kickZ.kick(pistol ? 0.75 : 0.55);
    this.kickRot.kick(pistol ? 3.4 : 1.6);
    this.kickSide.kick((Math.random() * 2 - 1) * 0.5);
    this.slide = 1;
    this.flashT = sup ? 0.03 : 0.045;
    this.flash.rotation.z = Math.random() * Math.PI;
    this._ejectCasing();
  }

  reload(dur) {
    if (!this.cur) return;
    this.reloadT = 0;
    this.reloadDur = Math.max(0.3, dur);
  }

  _ejectCasing() {
    const port = this.cur.userData.port;
    if (!port) return;
    const c = this._casings[this._casingIdx++ % this._casings.length];
    port.getWorldPosition(c.position);
    const u = c.userData;
    u.v.set(1.1 + Math.random() * 0.5, 0.9 + Math.random() * 0.4, 0.15 + Math.random() * 0.2);
    u.w.set(Math.random() * 20, Math.random() * 20, Math.random() * 20);
    u.life = 0.6;
    c.visible = true;
  }

  /**
   * @param dt saniye
   * @param dyaw bu karedeki nişan değişimi (derece, sağa +)
   * @param dpitch (derece, yukarı +)
   */
  update(dt, dyaw, dpitch) {
    if (!this.cur) return;
    this.t += dt;
    const m = this.cur;
    const rest = m.userData.rest;

    // Mouse sallanması: silah nişanın biraz gerisinde kalır, yumuşakça yetişir
    const k = 1 - Math.exp(-dt * 14);
    const tx = Math.max(-0.05, Math.min(0.05, -dyaw * 0.012));
    const ty = Math.max(-0.04, Math.min(0.04, -dpitch * 0.012));
    this.swayX += (tx - this.swayX) * k;
    this.swayY += (ty - this.swayY) * k;

    const z = this.kickZ.step(dt);
    const r = this.kickRot.step(dt);
    const s = this.kickSide.step(dt);
    const breathe = Math.sin(this.t * 1.6) * 0.0018;

    // Şarjör değiştirme: aşağı dalıp yana yatar, şarjör iner-çıkar
    let dip = 0;
    let magDrop = 0;
    if (this.reloadT >= 0) {
      this.reloadT += dt;
      const f = Math.min(1, this.reloadT / this.reloadDur);
      dip = Math.sin(Math.PI * f);
      dip = dip * dip * (3 - 2 * dip);
      if (f > 0.15 && f < 0.75) magDrop = Math.sin((Math.PI * (f - 0.15)) / 0.6);
      if (f >= 1) this.reloadT = -1;
    }

    m.position.set(
      rest.x + this.swayX + s * 0.004,
      rest.y + this.swayY + breathe - dip * 0.09 + r * 0.004,
      rest.z + z * 0.06,
    );
    m.rotation.set(r * 0.035 - dip * 0.35 + this.swayY * 1.2, m.userData.restRy + this.swayX * 1.5 + s * 0.01, dip * 0.55 - this.swayX * 0.8);

    const mag = m.userData.mag;
    if (mag) mag.position.y = mag.userData.y0 - magDrop * 0.16;

    const sl = m.userData.slide;
    this.slide = Math.max(0, this.slide - dt / 0.07);
    if (sl) sl.position.z = sl.userData.z0 + this.slide * this.slide * 0.045;

    // Namlu alevi
    if (this.flashT > 0) {
      this.flashT -= dt;
      const on = this.flashT > 0;
      this.flash.visible = on;
      this._flashMat.opacity = on ? 0.95 : 0;
      m.userData.muzzle.getWorldPosition(this._tmp);
      this.flashLight.position.copy(this._tmp);
      this.flashLight.intensity = on ? (this.weapon.model.suppressor ? 1.2 : 3.2) : 0;
    }

    // Kovanlar
    for (const c of this._casings) {
      if (!c.visible) continue;
      const u = c.userData;
      u.life -= dt;
      if (u.life <= 0) {
        c.visible = false;
        continue;
      }
      u.v.y -= 9.8 * dt;
      c.position.addScaledVector(u.v, dt);
      c.rotation.x += u.w.x * dt;
      c.rotation.y += u.w.y * dt;
      c.rotation.z += u.w.z * dt;
    }
  }
}

// ---------------------------------------------------------------------------
// Model üretimi. Birimler metre; namlu -z yönünde, kamera orijinde.
// ---------------------------------------------------------------------------
const matCache = new Map();
function mat(color, metal = 0.35, rough = 0.55) {
  const key = `${color}|${metal}|${rough}`;
  let m = matCache.get(key);
  if (!m) {
    m = new THREE.MeshStandardMaterial({ color, metalness: metal, roughness: rough });
    matCache.set(key, m);
  }
  return m;
}

function box(parent, w, h, d, color, x, y, z, opts = {}) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat(color, opts.metal, opts.rough));
  m.position.set(x, y, z);
  if (opts.rx) m.rotation.x = opts.rx;
  if (opts.ry) m.rotation.y = opts.ry;
  if (opts.rz) m.rotation.z = opts.rz;
  parent.add(m);
  return m;
}

/** -z yönünde uzanan silindir; (x,y,z) merkez. */
function tube(parent, r, len, color, x, y, z, seg = 12, opts = {}) {
  const g = new THREE.CylinderGeometry(opts.r2 ?? r, r, len, seg);
  g.rotateX(Math.PI / 2);
  const m = new THREE.Mesh(g, mat(color, opts.metal ?? 0.6, opts.rough ?? 0.4));
  m.position.set(x, y, z);
  parent.add(m);
  return m;
}

/** İki nokta arasında kol (önkol + eldiven). */
function arm(parent, from, to, r = 0.032) {
  const a = new THREE.Vector3(...from);
  const b = new THREE.Vector3(...to);
  const len = a.distanceTo(b);
  const g = new THREE.CylinderGeometry(r, r * 1.25, len, 10);
  const m = new THREE.Mesh(g, mat(SLEEVE, 0.05, 0.9));
  m.position.copy(a).add(b).multiplyScalar(0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
  parent.add(m);
  const hand = new THREE.Mesh(new THREE.SphereGeometry(r * 1.05, 12, 8), mat(GLOVE, 0.05, 0.85));
  hand.scale.set(1, 0.9, 1.35);
  hand.position.copy(a);
  parent.add(hand);
  return m;
}

function buildModel(spec) {
  const g = new THREE.Group();
  const muzzle = new THREE.Object3D();
  const port = new THREE.Object3D();
  g.add(muzzle);
  g.add(port);
  const body = spec.body;
  const acc = spec.accent;
  let mag = null;
  let slide = null;

  if (spec.kind === 'ak') {
    box(g, 0.05, 0.065, 0.3, body, 0, 0, 0, { metal: 0.5, rough: 0.5 }); // gövde
    box(g, 0.046, 0.012, 0.26, body, 0, 0.038, 0.01, { metal: 0.5 }); // üst kapak
    box(g, 0.056, 0.05, 0.16, acc, 0, -0.005, -0.23, { metal: 0.05, rough: 0.75 }); // ahşap el kundağı
    tube(g, 0.012, 0.15, acc, 0, 0.036, -0.22, 10, { metal: 0.05, rough: 0.75 }); // gaz tüpü (ahşap)
    tube(g, 0.0095, 0.26, BARREL, 0, 0.008, -0.39); // namlu
    tube(g, 0.016, 0.05, BARREL, 0, 0.008, -0.53, 10); // namlu ağzı freni
    box(g, 0.006, 0.03, 0.01, BARREL, 0, 0.032, -0.48); // arpacık
    box(g, 0.02, 0.014, 0.03, body, 0, 0.048, -0.08); // gez
    box(g, 0.032, 0.085, 0.045, acc, 0, -0.07, 0.07, { rx: -0.32, metal: 0.05, rough: 0.7 }); // kabza
    box(g, 0.006, 0.03, 0.05, body, 0, -0.045, 0.01, { metal: 0.6 }); // tetik korkuluğu
    // Dipçik
    box(g, 0.042, 0.06, 0.24, acc, 0, -0.03, 0.27, { rx: 0.18, metal: 0.05, rough: 0.7 });
    // Muz şarjör: parçalar giderek öne kıvrılır
    mag = new THREE.Group();
    for (let i = 0; i < 5; i++) {
      box(mag, 0.034, 0.04, 0.06, spec.mag, 0, -i * 0.034, -i * i * 0.0055 - i * 0.006, { rx: -i * 0.12, metal: 0.25, rough: 0.6 });
    }
    mag.position.set(0, -0.065, -0.07);
    g.add(mag);
    muzzle.position.set(0, 0.008, -0.56);
    port.position.set(0.026, 0.02, -0.02);
    arm(g, [0, -0.04, -0.24], [-0.25, -0.35, -0.02], 0.03); // sol el kundakta
    arm(g, [0.012, -0.085, 0.06], [0.2, -0.4, 0.28], 0.033); // sağ el kabzada
  } else if (spec.kind === 'rifle' || spec.kind === 'smg') {
    const smg = spec.kind === 'smg';
    const L = smg ? 0.22 : 0.3;
    box(g, 0.05, 0.06, L, body, 0, 0, 0, { metal: 0.5, rough: 0.45 }); // gövde
    box(g, 0.022, 0.012, L * 0.9, body, 0, 0.036, 0, { metal: 0.5 }); // üst ray
    for (let i = 0; i < 6; i++) box(g, 0.026, 0.006, 0.01, body, 0, 0.044, -L * 0.4 + i * (L * 0.16), { metal: 0.5 }); // ray dişleri
    const hg = new THREE.CylinderGeometry(0.03, 0.03, smg ? 0.1 : 0.18, 8);
    hg.rotateX(Math.PI / 2);
    const handguard = new THREE.Mesh(hg, mat(acc, 0.3, 0.6));
    handguard.position.set(0, 0.002, -(L / 2) - (smg ? 0.05 : 0.09));
    g.add(handguard);
    const bl = smg ? 0.1 : 0.2;
    const bz = -(L / 2) - (smg ? 0.1 : 0.18) - bl / 2 + 0.02;
    tube(g, 0.009, bl, BARREL, 0, 0.004, bz);
    let tipZ = bz - bl / 2;
    if (spec.suppressor) {
      tube(g, 0.02, 0.17, BARREL, 0, 0.004, tipZ - 0.085, 14, { metal: 0.4, rough: 0.6 });
      tipZ -= 0.17;
    } else {
      tube(g, 0.014, 0.035, BARREL, 0, 0.004, tipZ - 0.017, 10);
      tipZ -= 0.035;
    }
    box(g, 0.012, 0.04, 0.012, body, 0, 0.04, -(L / 2) - (smg ? 0.08 : 0.15), { metal: 0.5 }); // ön nişangah
    box(g, 0.026, 0.02, 0.03, body, 0, 0.052, L * 0.35, { metal: 0.5 }); // arka nişangah
    box(g, 0.032, 0.085, 0.042, body, 0, -0.07, L * 0.3, { rx: -0.3, metal: 0.2, rough: 0.7 }); // kabza
    box(g, 0.006, 0.03, 0.05, body, 0, -0.045, L * 0.17, { metal: 0.5 });
    if (smg) {
      tube(g, 0.008, 0.18, BARREL, 0.018, -0.01, L / 2 + 0.09, 8); // tel dipçik
      tube(g, 0.008, 0.18, BARREL, -0.018, -0.01, L / 2 + 0.09, 8);
      box(g, 0.05, 0.05, 0.012, BARREL, 0, -0.02, L / 2 + 0.18);
    } else {
      tube(g, 0.016, 0.12, body, 0, 0.0, L / 2 + 0.06, 12, { metal: 0.4 }); // tampon borusu
      box(g, 0.042, 0.075, 0.13, body, 0, -0.022, L / 2 + 0.13, { metal: 0.2, rough: 0.7 }); // dipçik
    }
    mag = new THREE.Group();
    box(mag, 0.03, smg ? 0.16 : 0.14, 0.055, spec.mag, 0, -(smg ? 0.08 : 0.07), 0, { rx: smg ? 0 : -0.15, metal: 0.3, rough: 0.6 });
    mag.position.set(0, -0.03, smg ? -0.02 : -0.06);
    g.add(mag);
    muzzle.position.set(0, 0.004, tipZ - 0.01);
    port.position.set(0.026, 0.015, -0.02);
    arm(g, [0, -0.036, handguard.position.z], [-0.25, -0.35, 0], 0.03);
    arm(g, [0.012, -0.085, L * 0.3 - 0.01], [0.2, -0.4, 0.28], 0.033);
  } else {
    // Tabanca: slide ayrı parça (geri tepme animasyonu için)
    slide = new THREE.Group();
    box(slide, 0.03, 0.032, 0.19, body, 0, 0, 0, { metal: 0.55, rough: 0.4 });
    for (let i = 0; i < 6; i++) box(slide, 0.032, 0.024, 0.004, BARREL, 0, 0.001, 0.07 + i * 0.008, { metal: 0.5 }); // tırtıklar
    box(slide, 0.006, 0.008, 0.008, BARREL, 0, 0.02, -0.085); // arpacık
    box(slide, 0.022, 0.009, 0.01, BARREL, 0, 0.02, 0.085); // gez
    slide.position.set(0, 0.016, 0);
    slide.userData.z0 = 0;
    g.add(slide);
    box(g, 0.026, 0.022, 0.17, acc, 0, -0.011, 0.005, { metal: 0.25, rough: 0.7 }); // gövde (frame)
    box(g, 0.03, 0.11, 0.045, acc, 0, -0.07, 0.07, { rx: -0.28, metal: 0.1, rough: 0.85 }); // kabza
    const tg = new THREE.TorusGeometry(0.02, 0.0035, 6, 12, Math.PI);
    const guard = new THREE.Mesh(tg, mat(acc, 0.3, 0.6));
    guard.rotation.set(Math.PI, Math.PI / 2, 0);
    guard.position.set(0, -0.022, 0.01);
    g.add(guard);
    let tipZ = -0.095;
    if (spec.suppressor) {
      tube(g, 0.016, 0.15, BARREL, 0, 0.01, tipZ - 0.075, 14, { metal: 0.45, rough: 0.55 });
      tipZ -= 0.15;
    } else {
      tube(g, 0.0065, 0.012, BARREL, 0, 0.01, tipZ - 0.006, 8);
      tipZ -= 0.012;
    }
    mag = new THREE.Group();
    box(mag, 0.024, 0.02, 0.036, BARREL, 0, -0.12, 0.095, { rx: -0.28 });
    g.add(mag);
    muzzle.position.set(0, 0.01, tipZ - 0.005);
    port.position.set(0.018, 0.028, 0.0);
    // İki el kabzada
    arm(g, [0.008, -0.08, 0.075], [0.15, -0.38, 0.34], 0.032);
    arm(g, [-0.022, -0.085, 0.06], [-0.18, -0.4, 0.3], 0.03);
  }

  if (mag) mag.userData.y0 = mag.position.y;
  g.userData = {
    muzzle,
    port,
    mag,
    slide,
    // Silah sağ altta; namlu hafif içe dönük, böylece sol yüzü görünür
    rest: spec.kind === 'pistol' ? new THREE.Vector3(0.1, -0.115, -0.3) : new THREE.Vector3(0.17, -0.175, -0.4),
    restRy: spec.kind === 'pistol' ? 0.1 : 0.14,
  };
  g.rotation.set(0, 0, 0);
  return g;
}
