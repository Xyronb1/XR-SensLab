// Birinci şahıs silah modeli (viewmodel): sahne, ışık ve tepme animasyonları.
// Silah modelleri gunmodels.js'te kodla üretilen özgün modellerdir; oyun dosyası kullanılmaz.
//
// Ana sahneden ayrı küçük bir sahne + sabit kamera; ana sahnenin üstüne derinlik
// temizlenerek çizilir, böylece silah duvarların içine girmez ve FOV'dan bağımsız kalır.
// Animasyonlar: yaylı geri tepme (geri + yukarı), tabanca slide'ı, namlu alevi ve ışığı,
// kovan fırlatma, şarjör değiştirme, mouse'a göre sallanma. Kare başına bellek ayırma yok.
import * as THREE from '../../node_modules/three/build/three.module.js';
import { buildGun, makeEnvTexture, makeCasingGeometry } from './gunmodels.js';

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
    // Metal yüzeyler için stüdyo benzeri ortam yansıması (bir kez üretilir)
    const env = makeEnvTexture();
    if (env) {
      this.scene.environment = env;
      this.scene.environmentIntensity = 0.85;
    }
    this.scene.add(new THREE.HemisphereLight('#c9d6ea', '#20242c', env ? 0.55 : 1.25));
    const key = new THREE.DirectionalLight('#fff6ea', 1.7);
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
    const cg = makeCasingGeometry();
    const cm = new THREE.MeshStandardMaterial({ color: '#c99a3c', metalness: 0.85, roughness: 0.3 });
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
      m = buildGun(w.model);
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

    // Şarjör kendi ekseni boyunca (kabza / yuva yönünde) iner
    const mag = m.userData.mag;
    if (mag) {
      const u = mag.userData;
      const d = magDrop * 0.16;
      if (u.dir) mag.position.set(u.x0 + u.dir.x * d, u.y0 + u.dir.y * d, u.z0 + u.dir.z * d);
      else mag.position.y = u.y0 - d;
    }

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
