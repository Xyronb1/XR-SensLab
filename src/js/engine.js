// 3D motor: sahne, kamera, ham mouse girişi, çizim döngüsü ve isabet testleri.
//
// Performans notları
// - Çizim ekranın yenileme hızına senkron (rAF + vsync). FPS sınırını kaldırmak
//   Chromium'da binlerce boş kare üretip gerçek görüntüyü takılttığı için kullanılmaz.
// - Mouse hareketi ham olaylarla (pointerrawupdate) anında açıya işlenir; isabet
//   testi tıklama anındaki gerçek açıyla yapılır, kare beklenmez.
// - Kare başına bellek ayırma yok; nişangah sadece ayar değişince çizilir.
// - Menüdeyken döngü durur (motor.pause), GPU/CPU boşta kalır.
import * as THREE from '../../node_modules/three/build/three.module.js';
import { wrapDeg, clamp } from './util.js';
import { ViewModel } from './viewmodel.js';
import { WEAPONS } from './weapons.js';

const DEG = Math.PI / 180;

/** yaw/pitch (derece) -> birim yön vektörü. yaw sağa pozitif, pitch yukarı pozitif. */
export function dirFromAngles(yaw, pitch, out = new THREE.Vector3()) {
  const y = yaw * DEG;
  const p = pitch * DEG;
  return out.set(Math.sin(y) * Math.cos(p), Math.sin(p), -Math.cos(y) * Math.cos(p));
}

export function posFromAngles(yaw, pitch, dist, out = new THREE.Vector3()) {
  return dirFromAngles(yaw, pitch, out).multiplyScalar(dist);
}

/** Dünya noktasının kameradan (orijin) görünen açıları. */
export function anglesOf(v) {
  const d = v.length() || 1;
  return { yaw: Math.atan2(v.x, -v.z) / DEG, pitch: Math.asin(clamp(v.y / d, -1, 1)) / DEG, dist: d };
}

function makeGridTexture(bg, line, major, cells = 8) {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d');
  g.fillStyle = bg;
  g.fillRect(0, 0, 512, 512);
  const step = 512 / cells;
  for (let i = 0; i <= cells; i++) {
    const isMajor = i % 4 === 0;
    g.strokeStyle = isMajor ? major : line;
    g.lineWidth = isMajor ? 3 : 1.5;
    g.beginPath();
    g.moveTo(i * step, 0);
    g.lineTo(i * step, 512);
    g.moveTo(0, i * step);
    g.lineTo(512, i * step);
    g.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = true;
  return tex;
}

export class Engine {
  /**
   * @param {HTMLCanvasElement|null} canvas  WebGL canvas (null = başsız/test modu)
   * @param {HTMLCanvasElement|null} xhCanvas küçük nişangah canvas'ı
   * @param {HTMLElement|null} indicatorEl ekran dışı hedef oku
   */
  constructor(canvas, xhCanvas = null, indicatorEl = null) {
    this.canvas = canvas;
    this.xhCanvas = xhCanvas;
    this.indicatorEl = indicatorEl;
    this.headless = !canvas;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(73.74, 16 / 9, 0.05, 400);
    this.camera.rotation.order = 'YXZ';

    this.yaw = 0;
    this.pitch = 0;
    this.recoil = 0; // derece, nişangaha eklenen dikey tepme
    this.recoilYaw = 0; // derece, yatay tepme (silah desenleri)
    this.degX = 0.022;
    this.degY = 0.022;
    this.locked = false;
    this.rawInput = null; // true: ham giriş, false: işletim sistemi girişi
    this.stretch = false;
    this.vfov = 73.74;
    this.scenario = null;
    this.effects = [];
    this.indicator = null; // ekran dışı hedef için Vector3
    this.crosshair = { color: '#00ffd0', length: 6, thickness: 2, gap: 4, dot: false, outline: true, outlineColor: '#000000' };
    this.targetColor = '#16e0ff';
    this.fps = 0;
    this.floorY = -1.6;
    this.onLockChange = null;
    this.onHudTick = null;
    this.running = false;
    this.paused = true;
    this._frames = 0;
    this._fpsT = 0;
    this._hudT = 0;
    this._lastT = 0;
    this._useRaw = false;
    this._clock = null; // test modunda dışarıdan verilen saat
    this._v1 = new THREE.Vector3();
    this._v2 = new THREE.Vector3();
    this._v3 = new THREE.Vector3();
    this._v4 = new THREE.Vector3();
    this._v5 = new THREE.Vector3();
    this._sphereGeo = new THREE.SphereGeometry(1, 40, 20);

    if (this.headless) return;

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', stencil: false });
    this.renderer.setPixelRatio(1);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.scene.background = new THREE.Color('#07090d');
    this.vm = new ViewModel();
    this._prevAimYaw = 0;
    this._actYaw = 0;
    this._actPitch = 0;
    this._prevAimPitch = 0;
    this._buildRoom();
    this._bindInput();
    this.resize();
    window.addEventListener('resize', () => {
      this.resize();
      if (this.paused) this.renderOnce();
    });
    this._loop = this._loop.bind(this);
  }

  // ------------------------------------------------------------------ sahne
  _buildRoom() {
    const S = 36;
    const H = 14;
    const wallTex = makeGridTexture('#0b0f16', '#151d2a', '#1f2b3d');
    wallTex.repeat.set(9, 3.5);
    const floorTex = makeGridTexture('#090c12', '#131a26', '#1c2738');
    floorTex.repeat.set(9, 9);
    const ceilTex = wallTex.clone();
    ceilTex.repeat.set(9, 9);
    ceilTex.needsUpdate = true;
    // Hafif kendinden ışıma: ızgara her açıdan seçilsin (yön duygusu için)
    const mk = (map, ei) => new THREE.MeshStandardMaterial({ map, emissiveMap: map, emissive: new THREE.Color('#ffffff'), emissiveIntensity: ei, roughness: 1, metalness: 0 });
    const wallMat = mk(wallTex, 0.55);
    const floorMat = mk(floorTex, 0.35);
    const ceilMat = mk(ceilTex, 0.4);
    const room = new THREE.Group();
    const floorY = this.floorY;
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(S * 2, S * 2), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = floorY;
    room.add(floor);
    const ceil = new THREE.Mesh(new THREE.PlaneGeometry(S * 2, S * 2), ceilMat);
    ceil.rotation.x = Math.PI / 2;
    ceil.position.y = floorY + H;
    room.add(ceil);
    const wallGeo = new THREE.PlaneGeometry(S * 2, H);
    for (let i = 0; i < 4; i++) {
      const w = new THREE.Mesh(wallGeo, wallMat);
      const a = (i * Math.PI) / 2;
      w.position.set(Math.sin(a) * S, floorY + H / 2, -Math.cos(a) * S);
      w.rotation.y = -a;
      room.add(w);
    }
    const stripe = new THREE.Mesh(new THREE.PlaneGeometry(S * 2, 0.06), new THREE.MeshBasicMaterial({ color: '#00b3a4' }));
    stripe.position.set(0, floorY + 0.02, -S + 0.02);
    room.add(stripe);
    room.matrixAutoUpdate = false;
    room.traverse((o) => {
      o.updateMatrix();
      o.matrixAutoUpdate = false;
    });
    room.updateMatrixWorld(true);
    this.scene.add(room);

    this.scene.add(new THREE.HemisphereLight('#c8d6ff', '#202530', 1.1));
    const key = new THREE.DirectionalLight('#ffffff', 1.6);
    key.position.set(4, 10, 6);
    this.scene.add(key);
    this.scene.add(new THREE.AmbientLight('#ffffff', 0.25));
  }

  makeTargetMaterial(color) {
    const c = new THREE.Color(color || this.targetColor);
    return new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: 0.45, roughness: 0.35, metalness: 0.05 });
  }

  /** Dünya yarıçapı radius olan küre hedef. */
  makeSphere(radius, color) {
    const m = new THREE.Mesh(this._sphereGeo, this.makeTargetMaterial(color));
    m.scale.setScalar(radius);
    this.scene.add(m);
    return m;
  }

  /** İnsan benzeri bot: gövde kapsülü + kafa küresi. */
  makeBot({ bodyRadius = 0.28, bodyHeight = 1.25, headRadius = 0.14, bodyColor = '#2a3448', headColor } = {}) {
    const g = new THREE.Group();
    const bodyMat = new THREE.MeshStandardMaterial({ color: bodyColor, roughness: 0.7, emissive: new THREE.Color(bodyColor), emissiveIntensity: 0.15 });
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(bodyRadius, bodyHeight - 2 * bodyRadius, 8, 16), bodyMat);
    body.position.y = bodyHeight / 2;
    g.add(body);
    const head = new THREE.Mesh(new THREE.SphereGeometry(headRadius, 32, 16), this.makeTargetMaterial(headColor));
    head.position.y = bodyHeight + headRadius * 1.15;
    g.add(head);
    g.userData = { body, head, bodyRadius, bodyHeight, headRadius };
    this.scene.add(g);
    return g;
  }

  remove(obj) {
    if (!obj) return;
    this.scene.remove(obj);
    obj.traverse?.((o) => {
      if (o.material && o.material.dispose) o.material.dispose();
      if (o.geometry && o.geometry !== this._sphereGeo && o.geometry.dispose) o.geometry.dispose();
    });
  }

  /** Vuruş efekti: hedef konumunda genişleyip kaybolan küre. */
  popEffect(pos, radius, color = '#ffffff') {
    if (this.headless) return;
    let e = this.effects.find((x) => !x.alive);
    if (!e) {
      const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.8, depthWrite: false });
      e = { mesh: new THREE.Mesh(this._sphereGeo, mat), t: 0, life: 0.16, r0: 1, alive: false };
      this.effects.push(e);
    }
    e.mesh.material.color.set(color);
    e.mesh.position.copy(pos);
    e.r0 = radius;
    e.t = 0;
    e.alive = true;
    e.mesh.scale.setScalar(radius);
    e.mesh.material.opacity = 0.8;
    this.scene.add(e.mesh);
  }

  _updateEffects(dt) {
    for (const e of this.effects) {
      if (!e.alive) continue;
      e.t += dt;
      const f = e.t / e.life;
      if (f >= 1) {
        e.alive = false;
        this.scene.remove(e.mesh);
      } else {
        e.mesh.scale.setScalar(e.r0 * (1 + f * 0.9));
        e.mesh.material.opacity = 0.8 * (1 - f);
      }
    }
  }

  // ------------------------------------------------------------------ ayarlar
  setView({ vfov, stretch }) {
    this.vfov = vfov;
    this.stretch = !!stretch;
    if (!this.headless) this.resize();
  }

  setSensitivity(degX, degY) {
    this.degX = degX;
    this.degY = degY;
  }

  setCrosshair(xh) {
    this.crosshair = { ...xh };
    this.drawCrosshair();
  }

  resetView() {
    this.yaw = 0;
    this.pitch = 0;
    this.scene.position.set(0, 0, 0);
    this.recoil = 0;
    this.recoilYaw = 0;
  }

  resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.canvas.style.width = w + 'px';
    this.canvas.style.height = h + 'px';
    this.camera.aspect = this.stretch ? 4 / 3 : w / h;
    this.camera.fov = this.vfov;
    this.camera.updateProjectionMatrix();
    this.vm?.setAspect(this.camera.aspect);
    this._w = w;
    this._h = h;
    if (this.xhCanvas) {
      // Tam piksel ortalama (yarım piksel bulanıklığı olmasın)
      this.xhCanvas.style.left = Math.floor(w / 2) - this.xhCanvas.width / 2 + 'px';
      this.xhCanvas.style.top = Math.floor(h / 2) - this.xhCanvas.height / 2 + 'px';
    }
  }

  // ------------------------------------------------------------------ giriş
  _bindInput() {
    const onMove = (e) => {
      if (!this.locked) return;
      if (e.type === 'pointerrawupdate') this._useRaw = true;
      else if (this._useRaw) return;
      const mx = e.movementX;
      const my = e.movementY;
      if (!mx && !my) return;
      this.yaw += mx * this.degX;
      const p = this.pitch - my * this.degY;
      this.pitch = p > 89 ? 89 : p < -89 ? -89 : p;
    };
    if ('onpointerrawupdate' in window) document.addEventListener('pointerrawupdate', onMove, { passive: true });
    document.addEventListener('mousemove', onMove, { passive: true });
    document.addEventListener('mousedown', (e) => {
      if (!this.locked || !this.scenario) return;
      this.scenario.mouseDown?.(e.button, this.now());
    });
    document.addEventListener('mouseup', (e) => {
      if (!this.locked || !this.scenario) return;
      this.scenario.mouseUp?.(e.button, this.now());
    });
    // Klavye (peek modunda A/D ile hareket). Tuş tekrarları yok sayılır.
    document.addEventListener('keydown', (e) => {
      if (!this.locked || !this.scenario || e.repeat) return;
      this.scenario.keyDown?.(e.code, this.now());
    });
    document.addEventListener('keyup', (e) => {
      if (!this.scenario) return;
      this.scenario.keyUp?.(e.code, this.now());
    });
    window.addEventListener('blur', () => this.scenario?.keyUp && ['KeyA', 'KeyD', 'ArrowLeft', 'ArrowRight'].forEach((c) => this.scenario.keyUp(c)));
    document.addEventListener('contextmenu', (e) => e.preventDefault());
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.canvas;
      this.onLockChange?.(this.locked);
    });
    document.addEventListener('pointerlockerror', () => {
      this.locked = document.pointerLockElement === this.canvas;
      this.onLockChange?.(this.locked);
    });
  }

  /**
   * İmleci kilitler; mümkünse ivmesiz ham girişi (unadjustedMovement) ister.
   * Not: Promise, 'pointerlockchange' olayından ÖNCE çözülebilir; bu yüzden
   * kilit durumu burada doğrudan okunur (eski sürümdeki "kilitlenemedi" hatası).
   */
  async lock() {
    if (document.pointerLockElement === this.canvas) {
      this.locked = true;
      return { ok: true };
    }
    try {
      await this.canvas.requestPointerLock({ unadjustedMovement: true });
      this.rawInput = true;
    } catch (err) {
      if (err && err.name === 'NotSupportedError') {
        try {
          await this.canvas.requestPointerLock();
          this.rawInput = false;
        } catch (err2) {
          return { ok: document.pointerLockElement === this.canvas, error: err2 };
        }
      } else {
        // ESC'den hemen sonra Chromium ~1 sn yeniden kilidi reddeder
        this.locked = document.pointerLockElement === this.canvas;
        return { ok: this.locked, error: err };
      }
    }
    this.locked = document.pointerLockElement === this.canvas;
    return { ok: this.locked };
  }

  unlock() {
    if (!this.headless && document.pointerLockElement) document.exitPointerLock();
  }

  // ------------------------------------------------------------------ nişan
  now() {
    return this._clock ? this._clock() : performance.now() / 1000;
  }

  aimYaw() {
    return this.yaw + this.recoilYaw;
  }

  aimPitch() {
    const p = this.pitch + this.recoil;
    return p > 89 ? 89 : p < -89 ? -89 : p;
  }

  aimDir(out = new THREE.Vector3()) {
    return dirFromAngles(this.aimYaw(), this.aimPitch(), out);
  }

  /** Nişangah ile küre (merkez, yarıçap) arasındaki açı ve isabet. */
  sphereHit(center, radius) {
    const d = center.length();
    const dir = this.aimDir(this._v1);
    const cos = clamp(dir.dot(center) / d, -1, 1);
    const ang = Math.acos(cos) / DEG;
    const angR = Math.asin(clamp(radius / d, 0, 1)) / DEG;
    return { hit: ang <= angR, ang, angR };
  }

  /** Nişan ışını ile dikey kapsül (a-b segmenti, yarıçap) isabeti. */
  capsuleHit(a, b, radius) {
    const u = this.aimDir(this._v2);
    const v = this._v3.subVectors(b, a);
    const w0 = this._v4.copy(a).negate();
    const A = u.dot(u);
    const B = u.dot(v);
    const C = v.dot(v);
    const D = u.dot(w0);
    const E = v.dot(w0);
    const den = A * C - B * B;
    let sc;
    let tc;
    if (den < 1e-9) {
      sc = 0;
      tc = clamp(E / C, 0, 1);
    } else {
      tc = clamp((A * E - B * D) / den, 0, 1);
      sc = (B * tc - D) / A;
    }
    if (sc < 0) return false;
    // en yakın noktalar arası vektör: a + v*tc - u*sc
    const diff = this._v5.copy(v).multiplyScalar(tc).add(a).addScaledVector(u, -sc);
    return diff.length() <= radius;
  }

  // ------------------------------------------------------------------ döngü
  start() {
    this.resume();
  }

  /** Çizim döngüsünü durdurur (menülerde GPU/CPU boşta kalsın). */
  pause() {
    this.paused = true;
    this.renderOnce();
  }

  resume() {
    if (this.headless) return;
    if (!this.paused && this.running) return;
    this.paused = false;
    this._lastT = performance.now();
    this._fpsT = this._lastT;
    this._frames = 0;
    if (!this.running) {
      this.running = true;
      requestAnimationFrame(this._loop);
    }
  }

  _loop() {
    if (this.paused) {
      this.running = false;
      return;
    }
    requestAnimationFrame(this._loop);
    this._frame();
  }

  renderOnce() {
    if (this.headless) return;
    this.camera.rotation.y = -this.aimYaw() * DEG;
    this.camera.rotation.x = this.aimPitch() * DEG;
    this._render();
  }

  /** Ana sahne + üstüne silah modeli (derinlik temizlenir, silah duvara girmez). */
  _render() {
    const r = this.renderer;
    r.render(this.scene, this.camera);
    if (this.vm.visible) {
      r.autoClear = false;
      try {
        r.clearDepth();
        r.render(this.vm.scene, this.vm.camera);
      } finally {
        r.autoClear = true;
      }
    }
  }

  /** Silah modelini ayarlar (id veya null). Başsız modda bir şey yapmaz. */
  setWeaponModel(id) {
    if (!this.vm) return;
    const w = id ? WEAPONS[id] : null;
    if ((w || null) === this.vm.weapon) return;
    this.vm.setWeapon(w);
  }

  setWeaponVisible(on) {
    if (this.vm) this.vm.enabled = !!on;
  }

  /** Test modunda tek adım (çizimsiz). */
  step(t, dt) {
    this._trackActivity();
    if (this.scenario) this.scenario.update(t, dt);
  }

  /** Senaryo aktifken mouse ile yapılan toplam nişan hareketi (derece; tepme hariç). AFK tespiti için. */
  _trackActivity() {
    const s = this.scenario;
    if (s && s.active) s.travel = (s.travel || 0) + Math.abs(wrapDeg(this.yaw - (this._actYaw ?? this.yaw))) + Math.abs(this.pitch - (this._actPitch ?? this.pitch));
    this._actYaw = this.yaw;
    this._actPitch = this.pitch;
  }

  _frame() {
    const nowMs = performance.now();
    const dt = Math.min(0.05, (nowMs - this._lastT) / 1000);
    this._lastT = nowMs;
    const t = nowMs / 1000;
    this._trackActivity();
    if (this.scenario && this.locked) this.scenario.update(t, dt);
    this._updateEffects(dt);
    const ay = this.aimYaw();
    const ap = this.aimPitch();
    if (this.vm.cur) {
      // Tepmeden gelen nişan kayması silahı sallamasın: sadece mouse hareketi
      this.vm.update(dt, wrapDeg(this.yaw - this._prevAimYaw), this.pitch - this._prevAimPitch);
    }
    this._prevAimYaw = this.yaw;
    this._prevAimPitch = this.pitch;
    this.camera.rotation.y = -ay * DEG;
    this.camera.rotation.x = ap * DEG;
    this._render();
    if (this.indicatorEl) this._updateIndicator();
    this._frames++;
    if (nowMs - this._fpsT >= 500) {
      this.fps = (this._frames * 1000) / (nowMs - this._fpsT);
      this._frames = 0;
      this._fpsT = nowMs;
    }
    if (nowMs - this._hudT > 100) {
      this._hudT = nowMs;
      this.onHudTick?.();
    }
  }

  /** Ekran dışı hedef oku (sadece geniş dönüş senaryosunda). */
  _updateIndicator() {
    const el = this.indicatorEl;
    if (!this.indicator) {
      if (this._indVisible) {
        el.style.display = 'none';
        this._indVisible = false;
      }
      return;
    }
    this.camera.updateMatrixWorld();
    const local = this._v1.copy(this.indicator).applyMatrix4(this.camera.matrixWorldInverse);
    const ndc = this._v2.copy(this.indicator).project(this.camera);
    const onScreen = local.z < 0 && Math.abs(ndc.x) <= 1 && Math.abs(ndc.y) <= 1;
    if (onScreen) {
      if (this._indVisible) {
        el.style.display = 'none';
        this._indVisible = false;
      }
      return;
    }
    const ang = Math.atan2(-local.y, local.x);
    const R = Math.min(this._w, this._h) * 0.32;
    const x = Math.cos(ang) * R;
    const y = Math.sin(ang) * R;
    el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${ang.toFixed(3)}rad)`;
    if (!this._indVisible) {
      el.style.display = 'block';
      el.style.color = this.targetColor;
      this._indVisible = true;
    }
  }

  /** Nişangahı küçük canvas'a bir kez çizer. */
  drawCrosshair() {
    const cv = this.xhCanvas;
    if (!cv) return;
    const g = cv.getContext('2d');
    const c = this.crosshair;
    g.clearRect(0, 0, cv.width, cv.height);
    const cx = cv.width / 2;
    const cy = cv.height / 2;
    const L = c.length;
    const T = c.thickness;
    const G = c.gap;
    const rects = [];
    if (L > 0) {
      rects.push([cx - T / 2, cy - G - L, T, L]);
      rects.push([cx - T / 2, cy + G, T, L]);
      rects.push([cx - G - L, cy - T / 2, L, T]);
      rects.push([cx + G, cy - T / 2, L, T]);
    }
    if (c.dot) rects.push([cx - T / 2, cy - T / 2, T, T]);
    if (c.outline) {
      g.fillStyle = c.outlineColor || '#000';
      for (const [x, y, rw, rh] of rects) g.fillRect(Math.round(x) - 1, Math.round(y) - 1, rw + 2, rh + 2);
    }
    g.fillStyle = c.color;
    for (const [x, y, rw, rh] of rects) g.fillRect(Math.round(x), Math.round(y), rw, rh);
  }

  /** Sahnedeki senaryoyu değiştirir. */
  setScenario(s) {
    if (this.scenario && this.scenario !== s) this.scenario.dispose?.();
    this.scenario = s;
    this.indicator = null;
  }

  wrap(d) {
    return wrapDeg(d);
  }
}
