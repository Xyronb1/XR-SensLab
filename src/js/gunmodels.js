// Birinci şahıs silah modelleri: tamamen kodla (prosedürel) üretilen özgün 3D modeller.
// Oyun dosyası, dışarıdan model/doku ya da marka/logo kullanılmaz.
//
// - AK-47, M4A4, MP9, USP-S: gerçek silahların genel siluet ve oranlarına göre çizildi
//   (ölçüler yaklaşık, metre cinsinden).
// - Diğerleri (VALORANT / Apex / Fortnite rolleri): oyunlardaki çizimlerin kopyası DEĞİL;
//   role uygun (ağır tüfek, susturuculu tüfek, bilim-kurgu AR vb.) özgün tasarımlar.
//
// Parçalar 2B profillerden (ExtrudeGeometry + pah/bevel), Lathe ve silindirlerden kurulur,
// sonra malzeme başına tek mesh'e birleştirilir (az draw call). Dokular (ahşap damarı,
// metal pürüzü, kabza tırtığı, ortam yansıması) bir kez offscreen canvas'ta üretilip önbelleğe alınır.
//
// Eksen: namlu -z yönünde, y yukarı, x sağ. Profillerde f = ileri (= -z) kullanılır.
import * as THREE from '../../node_modules/three/build/three.module.js';

const PI = Math.PI;
const GLOVE = '#17191d';
const GLOVE_PAD = '#2c3038';
const SLEEVE = '#272c33';

// ---------------------------------------------------------------------------
// Prosedürel dokular (sadece tarayıcıda; Node testlerinde null döner)
// ---------------------------------------------------------------------------
function hash2(x, y, seed) {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

/** Döşenebilir (tileable) değer gürültüsü; px/py periyot (hücre sayısı). */
function vnoise(x, y, px, py, seed) {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const m = (v, p) => ((v % p) + p) % p;
  const a = hash2(m(x0, px), m(y0, py), seed);
  const b = hash2(m(x0 + 1, px), m(y0, py), seed);
  const c = hash2(m(x0, px), m(y0 + 1, py), seed);
  const d = hash2(m(x0 + 1, px), m(y0 + 1, py), seed);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

function fbm(u, v, px, py, oct, seed) {
  let s = 0;
  let amp = 0.5;
  let norm = 0;
  for (let o = 0; o < oct; o++) {
    s += amp * vnoise(u * px, v * py, px, py, seed + o * 17);
    norm += amp;
    amp *= 0.5;
    px *= 2;
    py *= 2;
  }
  return s / norm;
}

const texCache = new Map();
function canvasTex(key, w, h, paint, { srgb = false, repeat = [1, 1], rotation = 0, mapping = null } = {}) {
  if (texCache.has(key)) return texCache.get(key);
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(w, h);
  paint(img.data, w, h);
  ctx.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  if (mapping) {
    t.mapping = mapping;
  } else {
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(repeat[0], repeat[1]);
    t.rotation = rotation;
    t.anisotropy = 4;
  }
  texCache.set(key, t);
  return t;
}

/** Ahşap damarı: nötr açık tonlu; malzeme rengiyle çarpılır. UV = metre (profil koordinatı). */
function woodTex(rot = 0) {
  return canvasTex(`wood${rot}`, 512, 256, (d, w, h) => {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const u = x / w;
        const v = y / h;
        const warp = fbm(u, v, 2, 6, 3, 1);
        let ring = 0.5 + 0.5 * Math.sin((v * 46 + warp * 5) * 2 * PI);
        ring = Math.pow(ring, 4);
        const fiber = vnoise(u * 128, v * 256, 128, 256, 7);
        const blot = fbm(u, v, 3, 3, 2, 3);
        const b = 0.95 - ring * 0.2 - fiber * 0.09 - blot * 0.1;
        const i = (y * w + x) * 4;
        d[i] = 255 * Math.min(1, b * 1.04);
        d[i + 1] = 255 * b * 0.93;
        d[i + 2] = 255 * b * 0.82;
        d[i + 3] = 255;
      }
    }
  }, { srgb: true, repeat: [2, 4], rotation: rot });
}

/** Metal/kaplama için ince pürüz (roughnessMap). */
function grainTex() {
  return canvasTex('grain', 128, 128, (d, w, h) => {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const n = fbm(x / w, y / h, 8, 8, 3, 11) * 0.6 + hash2(x, y, 5) * 0.4;
        const g = 255 * (0.78 + 0.22 * n);
        const i = (y * w + x) * 4;
        d[i] = d[i + 1] = d[i + 2] = g;
        d[i + 3] = 255;
      }
    }
  }, { repeat: [14, 14] });
}

/** Kabza / eldiven tırtığı (bumpMap). */
function stippleTex() {
  return canvasTex('stipple', 128, 128, (d, w, h) => {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const n = vnoise(x / 3, y / 3, w / 3, h / 3, 21) * 0.7 + hash2(x, y, 9) * 0.3;
        const g = 255 * n;
        const i = (y * w + x) * 4;
        d[i] = d[i + 1] = d[i + 2] = g;
        d[i + 3] = 255;
      }
    }
  }, { repeat: [40, 40] });
}

/**
 * Stüdyo benzeri ortam yansıması (equirect). Metallerin "siyah plastik" görünmemesi için.
 * Tarayıcı dışında null döner.
 */
export function makeEnvTexture() {
  return canvasTex('env', 256, 128, (d, w, h) => {
    const boxes = [
      // [boylam (0..1), enlem (-0.5..0.5), genişlik, yükseklik, şiddet, r, g, b]
      [0.62, 0.3, 0.11, 0.09, 1.0, 1, 0.97, 0.92],
      [0.12, 0.22, 0.08, 0.12, 0.55, 0.75, 0.85, 1],
      [0.88, 0.12, 0.05, 0.18, 0.45, 1, 1, 1],
      [0.38, 0.05, 0.2, 0.04, 0.22, 1, 1, 1],
    ];
    for (let y = 0; y < h; y++) {
      const lat = 0.5 - (y + 0.5) / h; // +0.5 = tepe
      for (let x = 0; x < w; x++) {
        const lon = (x + 0.5) / w;
        let r;
        let g;
        let b;
        if (lat > 0) {
          const k = Math.pow(lat * 2, 0.6);
          r = 0.2 + 0.22 * k;
          g = 0.22 + 0.24 * k;
          b = 0.26 + 0.28 * k;
        } else {
          const k = Math.min(1, -lat * 4);
          r = 0.16 - 0.1 * k;
          g = 0.165 - 0.1 * k;
          b = 0.18 - 0.11 * k;
        }
        for (const [bx, by, bw, bh, s, cr, cg, cb] of boxes) {
          let dx = Math.abs(lon - bx);
          dx = Math.min(dx, 1 - dx);
          const q = Math.max(0, 1 - Math.pow(dx / bw, 4) - Math.pow(Math.abs(lat - by) / bh, 4));
          r += q * s * cr;
          g += q * s * cg;
          b += q * s * cb;
        }
        const i = (y * w + x) * 4;
        d[i] = 255 * Math.min(1, r);
        d[i + 1] = 255 * Math.min(1, g);
        d[i + 2] = 255 * Math.min(1, b);
        d[i + 3] = 255;
      }
    }
  }, { srgb: true, mapping: THREE.EquirectangularReflectionMapping });
}

// ---------------------------------------------------------------------------
// Malzemeler (önbellekli, silahlar arasında paylaşılır)
// ---------------------------------------------------------------------------
const matCache = new Map();
function cached(key, make) {
  let m = matCache.get(key);
  if (!m) {
    m = make();
    matCache.set(key, m);
  }
  return m;
}

const MAT = {
  /** Fosfatlı / anodize metal. */
  metal: (color, rough = 0.45, metal = 0.8) =>
    cached(`metal|${color}|${rough}|${metal}`, () => new THREE.MeshStandardMaterial({ color, metalness: metal, roughness: rough, roughnessMap: grainTex() })),
  /** Namlu: koyu, hafif parlak çelik. */
  blued: () => cached('blued', () => new THREE.MeshStandardMaterial({ color: '#17191d', metalness: 0.9, roughness: 0.32, roughnessMap: grainTex() })),
  /** Polimer / bakalit. bump: kabza tırtığı. */
  polymer: (color, rough = 0.6, bump = false) =>
    cached(`poly|${color}|${rough}|${bump}`, () => {
      const m = new THREE.MeshStandardMaterial({ color, metalness: 0.04, roughness: rough, envMapIntensity: 0.6 });
      if (bump) {
        m.bumpMap = stippleTex();
        m.bumpScale = 0.6;
      }
      return m;
    }),
  /** Boyalı yüzey (bilim-kurgu / çizgi film silahları). */
  paint: (color, rough = 0.42, metal = 0.25) =>
    cached(`paint|${color}|${rough}|${metal}`, () => new THREE.MeshStandardMaterial({ color, metalness: metal, roughness: rough, roughnessMap: grainTex() })),
  /** Cilalı ahşap. rot: damar yönü (alongF parçalarında PI/2). */
  wood: (color, rot = 0) =>
    cached(`wood|${color}|${rot}`, () => new THREE.MeshPhysicalMaterial({ color, map: woodTex(rot), roughness: 0.5, metalness: 0, clearcoat: 0.35, clearcoatRoughness: 0.4 })),
  fabric: (color, rough = 0.86) =>
    cached(`fab|${color}|${rough}`, () => {
      const m = new THREE.MeshStandardMaterial({ color, metalness: 0, roughness: rough, envMapIntensity: 0.35 });
      m.bumpMap = stippleTex();
      m.bumpScale = 0.35;
      return m;
    }),
  /** Delik / yarık içi (neredeyse siyah). */
  hole: () => cached('hole', () => new THREE.MeshStandardMaterial({ color: '#060708', metalness: 0.2, roughness: 0.9 })),
  /** Nişangah noktası, hafif parlak. */
  glow: (color) => cached(`glow|${color}`, () => new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.9, roughness: 0.4 })),
  /** Holografik nişangah camı. */
  glass: (color) =>
    cached(`glass|${color}`, () => new THREE.MeshStandardMaterial({ color, metalness: 0.1, roughness: 0.05, transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide })),
  brass: () => cached('brass', () => new THREE.MeshStandardMaterial({ color: '#c99a3c', metalness: 0.85, roughness: 0.3 })),
};

/** Rengi açar/doyurur (çizgi film tarzı için). */
function tint(hex, dl = 0, ds = 0) {
  const c = new THREE.Color(hex);
  c.offsetHSL(0, ds, dl);
  return `#${c.getHexString()}`;
}

// ---------------------------------------------------------------------------
// Geometri yardımcıları. f = ileri (namlu yönü), z = -f.
// ---------------------------------------------------------------------------
const _m4 = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _up = new THREE.Vector3(0, 1, 0);
const _one = new THREE.Vector3(1, 1, 1);

/** Malzeme başına geometri toplayıcı; sonunda tek mesh'e birleştirir. */
class Parts {
  constructor() {
    this.lists = new Map();
  }

  get empty() {
    return this.lists.size === 0;
  }

  add(geo, mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
    if (rx || ry || rz) geo.applyMatrix4(_m4.makeRotationFromEuler(_e.set(rx, ry, rz)));
    if (x || y || z) geo.translate(x, y, z);
    let l = this.lists.get(mat);
    if (!l) {
      l = [];
      this.lists.set(mat, l);
    }
    l.push(geo);
    return geo;
  }

  addM(geo, mat, m) {
    geo.applyMatrix4(m);
    return this.add(geo, mat);
  }

  into(group) {
    for (const [mat, geos] of this.lists) {
      const mesh = new THREE.Mesh(mergeGeos(geos), mat);
      group.add(mesh);
    }
    return group;
  }
}

function mergeGeos(list) {
  const flat = list.map((g) => (g.index ? g.toNonIndexed() : g));
  let n = 0;
  for (const g of flat) n += g.attributes.position.count;
  const pos = new Float32Array(n * 3);
  const nor = new Float32Array(n * 3);
  const uv = new Float32Array(n * 2);
  let o = 0;
  for (const g of flat) {
    const c = g.attributes.position.count;
    pos.set(g.attributes.position.array, o * 3);
    if (!g.attributes.normal) g.computeVertexNormals();
    nor.set(g.attributes.normal.array, o * 3);
    if (g.attributes.uv) uv.set(g.attributes.uv.array, o * 2);
    o += c;
  }
  for (const g of list) g.dispose();
  for (const g of flat) g.dispose();
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.computeBoundingSphere();
  return out;
}

function toShape(pts, holes) {
  const s = new THREE.Shape(pts.map(([a, b]) => new THREE.Vector2(a, b)));
  if (holes) for (const h of holes) s.holes.push(new THREE.Path(h.map(([a, b]) => new THREE.Vector2(a, b))));
  return s;
}

/**
 * Yan profilden (f, y) x yönünde `width` kalınlığında, kenarları pahlı katı.
 * x: merkez kaydırma.
 */
function sideX(pts, width, bevel = 0.0015, opts = {}) {
  const b = Math.min(bevel, width * 0.45);
  const depth = Math.max(0.0002, width - 2 * b);
  const g = new THREE.ExtrudeGeometry(toShape(pts, opts.holes), {
    depth,
    bevelEnabled: b > 0,
    bevelThickness: b,
    bevelSize: b,
    bevelOffset: -b,
    bevelSegments: opts.seg ?? 2,
    curveSegments: 4,
    steps: 1,
  });
  g.translate(0, 0, -depth / 2);
  g.rotateY(PI / 2); // şekil x'i -> dünya -z (yani f), ekstrüzyon -> x
  if (opts.x) g.translate(opts.x, 0, 0);
  return g;
}

/** Kesitten (x, y) f0..f1 boyunca uzanan katı. */
function alongF(pts, f0, f1, bevel = 0.001, opts = {}) {
  const b = Math.min(bevel, (f1 - f0) * 0.45);
  const depth = Math.max(0.0002, f1 - f0 - 2 * b);
  const g = new THREE.ExtrudeGeometry(toShape(pts, opts.holes), {
    depth,
    bevelEnabled: b > 0,
    bevelThickness: b,
    bevelSize: b,
    bevelOffset: -b,
    bevelSegments: opts.seg ?? 2,
    curveSegments: 4,
    steps: 1,
  });
  g.translate(0, 0, -f1 + b);
  return g;
}

/** Lathe: profil [[yarıçap, f], ...] artan f ile; eksen (x, y). */
function latheF(pts, seg = 24, y = 0, x = 0) {
  const g = new THREE.LatheGeometry(pts.map(([r, f]) => new THREE.Vector2(r, f)), seg);
  g.rotateX(-PI / 2);
  g.translate(x, y, 0);
  return g;
}

/** f ekseninde silindir: r0 arka (f0), r1 ön (f1). */
function cylF(r0, r1, f0, f1, y = 0, x = 0, seg = 16) {
  const g = new THREE.CylinderGeometry(r1, r0, f1 - f0, seg);
  g.rotateX(-PI / 2);
  g.translate(x, y, -(f0 + f1) / 2);
  return g;
}

/** x ekseninde kısa silindir (pim, perçin, düğme). */
function cylX(r, len, x, y, f, seg = 10) {
  const g = new THREE.CylinderGeometry(r, r, len, seg);
  g.rotateZ(PI / 2);
  g.translate(x, y, -f);
  return g;
}

/** Dik silindir (y ekseni). */
function cylY(r, y0, y1, x, f, seg = 8) {
  const g = new THREE.CylinderGeometry(r, r, y1 - y0, seg);
  g.translate(x, (y0 + y1) / 2, -f);
  return g;
}

/** Kutu: genişlik (x), yükseklik (y), uzunluk (f); merkez (x, y, f). */
function boxF(w, h, len, x, y, f) {
  const g = new THREE.BoxGeometry(w, h, len);
  g.translate(x, y, -f);
  return g;
}

/** Köşeleri yuvarlatılmış dikdörtgen profil noktaları. */
function rrect(a0, b0, a1, b1, r, n = 3) {
  const pts = [];
  const c = [
    [a1 - r, b0 + r, -PI / 2],
    [a1 - r, b1 - r, 0],
    [a0 + r, b1 - r, PI / 2],
    [a0 + r, b0 + r, PI],
  ];
  for (const [ca, cb, s] of c) {
    for (let i = 0; i <= n; i++) {
      const t = s + (i / n) * (PI / 2);
      pts.push([ca + Math.cos(t) * r, cb + Math.sin(t) * r]);
    }
  }
  return pts;
}

/** Yuvarlak köşeli kutu (yan profilden). */
function rbox(w, f0, f1, y0, y1, r, x = 0, bevel = null) {
  return sideX(rrect(f0, y0, f1, y1, r), w, bevel ?? Math.min(r, w * 0.3), { x });
}

/** Yay noktaları (a, b) merkez, yarıçap, açı aralığı. */
function arc(ca, cb, r, t0, t1, n = 8, rb = r) {
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = t0 + ((t1 - t0) * i) / n;
    out.push([ca + Math.cos(t) * r, cb + Math.sin(t) * rb]);
  }
  return out;
}

/** Kesit: x yarı genişlik, y alt/üst, üst köşeler yuvarlak kemer. */
function archSection(hw, y0, yTop, archH, n = 8) {
  const pts = [[-hw, y0], [hw, y0]];
  for (let i = 0; i <= n; i++) {
    const t = (i / n) * PI;
    pts.push([hw * Math.cos(t), yTop - archH + Math.sin(t) * archH]);
  }
  return pts;
}

/** Pahlı kare kesit (sekizgen), merkez (0, cy). */
function octSection(hw, hh, ch, cy = 0) {
  return [
    [-hw + ch, cy - hh], [hw - ch, cy - hh], [hw, cy - hh + ch], [hw, cy + hh - ch],
    [hw - ch, cy + hh], [-hw + ch, cy + hh], [-hw, cy + hh - ch], [-hw, cy - hh + ch],
  ];
}

/** Ön kısmı eğik kesilmiş namlu ağzı (AKM tipi eğik fren). */
function slantFront(geo, fCut, by, r, amount) {
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const z = p.getZ(i);
    if (-z > fCut) p.setZ(i, z + ((p.getY(i) - by) / r) * amount);
  }
  p.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

/** Picatinny ray: f0..f1, eksenden `radius` uzakta; açı 0 = üst, -PI/2 = sağ, PI/2 = sol. */
function rail(P, mat, f0, f1, radius, angle, cy, teeth = true) {
  const cs = [
    [-0.0105, 0], [0.0105, 0], [0.0105, 0.003], [0.0079, 0.0052], [0.0105, 0.0074], [0.0105, 0.0086],
    [-0.0105, 0.0086], [-0.0105, 0.0074], [-0.0079, 0.0052], [-0.0105, 0.003],
  ].map(([x, y]) => [x, y + radius]);
  const geos = [alongF(cs, f0, f1, 0.0004, { seg: 1 })];
  if (teeth) {
    for (let f = f0 + 0.0025; f + 0.0055 <= f1; f += 0.01) geos.push(boxF(0.021, 0.0024, 0.0052, 0, radius + 0.0098, f + 0.0026));
  }
  for (const g of geos) {
    g.rotateZ(angle);
    g.translate(0, cy, 0);
    P.add(g, mat);
  }
}

/**
 * Kabza profili: üst merkez (f, y), uzunluk, geriye eğim (rad), üst/alt derinlik.
 * swell: ön yüzde parmak çıkıntısı genliği. Eller için eksen bilgisini de döndürür.
 */
function gripShape(topF, topY, len, ang, d0, d1, opts = {}) {
  const dir = [-Math.sin(ang), -Math.cos(ang)];
  const fwd = [Math.cos(ang), -Math.sin(ang)];
  const n = 10;
  const front = [];
  const back = [];
  for (let i = 0; i <= n; i++) {
    const s = -0.06 + (i / n) * 0.98;
    const d = d0 + (d1 - d0) * Math.max(0, s);
    const sw = opts.swell ? opts.swell * Math.max(0, Math.sin(Math.max(0, s - 0.08) * PI * 3.2)) * (s < 0.72 ? 1 : 0) : 0;
    const palm = opts.palm ? opts.palm * Math.sin(Math.max(0, Math.min(1, s)) * PI) : 0;
    const cf = topF + dir[0] * len * s;
    const cy = topY + dir[1] * len * s;
    front.push([cf + fwd[0] * (d / 2 + sw), cy + fwd[1] * (d / 2 + sw)]);
    back.push([cf - fwd[0] * (d / 2 + palm), cy - fwd[1] * (d / 2 + palm)]);
  }
  // Yuvarlak alt uç
  const bf = topF + dir[0] * len;
  const byy = topY + dir[1] * len;
  const bottom = [];
  for (let i = 1; i < 6; i++) {
    const t = (i / 6) * PI;
    const r = d1 / 2;
    const c = Math.cos(t);
    const s = Math.sin(t) * 0.35;
    bottom.push([bf + fwd[0] * r * c + dir[0] * r * s, byy + fwd[1] * r * c + dir[1] * r * s]);
  }
  const pts = [...front, ...bottom, ...back.reverse()];
  return { pts, top: [topF, topY], bot: [bf, byy], len, hz: (d0 + d1) / 4 };
}

/** Kavisli şarjör profili: üst arka (f0, top), derinlik, uzunluk, eğrilik yarıçapı R (Infinity = düz). */
function magShape(f0, top, depth, len, R, tilt = 0, n = 10) {
  if (!Number.isFinite(R)) R = 50;
  const phiMax = len / R;
  const cf = f0 + R * Math.cos(tilt);
  const cy = top + R * Math.sin(tilt);
  const pt = (r, phi) => [cf - r * Math.cos(phi + tilt), cy - r * Math.sin(phi + tilt)];
  const rear = [];
  const front = [];
  for (let i = 0; i <= n; i++) {
    const phi = (phiMax * i) / n;
    rear.push(pt(R, phi));
    front.push(pt(R - depth, phi));
  }
  const band = (r0, r1, p0, p1, m = 6) => {
    const a = [];
    const b = [];
    for (let i = 0; i <= m; i++) {
      const phi = p0 + ((p1 - p0) * i) / m;
      a.push(pt(r0, phi));
      b.push(pt(r1, phi));
    }
    return [...a, ...b.reverse()];
  };
  const endDir = [Math.sin(phiMax + tilt), -Math.cos(phiMax + tilt)];
  return { pts: [...rear, ...front.reverse()], band, phiMax, R, pt, endDir };
}

// ---------------------------------------------------------------------------
// Eller: eldivenli parmaklar tutulan parçanın çevresine (elips) sarılır.
// ---------------------------------------------------------------------------
const P3 = ([x, y, f]) => new THREE.Vector3(x, y, -f);

function gripFrame(d) {
  const axis = P3(d.axis).normalize();
  const ref = P3(d.ref);
  ref.addScaledVector(axis, -ref.dot(axis)).normalize();
  const w = P3(d.curl);
  w.addScaledVector(axis, -w.dot(axis)).addScaledVector(ref, -w.dot(ref)).normalize();
  return { origin: P3(d.origin), axis, ref, w, ra: d.ra, rb: d.rb };
}

function ellPt(fr, t, a, lift) {
  return new THREE.Vector3()
    .copy(fr.origin)
    .addScaledVector(fr.axis, a)
    .addScaledVector(fr.ref, Math.cos(t) * (fr.ra + lift))
    .addScaledVector(fr.w, Math.sin(t) * (fr.rb + lift));
}

/** Elips boyunca yay uzunluğuyla yürüyüp eklem noktalarını verir. */
function wrapPath(fr, t0, a, lens, lift) {
  const pts = [ellPt(fr, t0, a, lift)];
  let t = t0;
  let prev = pts[0];
  for (const L of lens) {
    let acc = 0;
    while (acc < L && t < t0 + 7) {
      t += 0.015;
      const p = ellPt(fr, t, a, lift);
      acc += p.distanceTo(prev);
      prev = p;
    }
    pts.push(prev);
  }
  return pts;
}

function capsule(P, mat, a, b, r, seg = 10) {
  const dv = new THREE.Vector3().subVectors(b, a);
  const len = dv.length();
  if (len < 1e-5) return;
  const g = new THREE.CapsuleGeometry(r, len, 3, seg);
  _q.setFromUnitVectors(_up, dv.normalize());
  _m4.compose(new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5), _q, _one);
  P.addM(g, mat, _m4);
}

/** a'dan b'ye konik silindir (ra -> rb). */
function cone(P, mat, a, b, ra, rb, seg = 14) {
  const dv = new THREE.Vector3().subVectors(b, a);
  const len = dv.length();
  const g = new THREE.CylinderGeometry(rb, ra, len, seg, 1, false);
  _q.setFromUnitVectors(_up, dv.normalize());
  _m4.compose(new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5), _q, _one);
  P.addM(g, mat, _m4);
}

function chain(P, mat, pts, radii) {
  for (let i = 0; i < pts.length - 1; i++) capsule(P, mat, pts[i], pts[i + 1], radii[Math.min(i, radii.length - 1)]);
}

function ellipsoid(P, mat, center, ax, ny, tz, sx, sy, sz, ws = 14, hs = 10) {
  const g = new THREE.SphereGeometry(1, ws, hs);
  _m4.makeBasis(ax, ny, tz).scale(new THREE.Vector3(sx, sy, sz)).setPosition(center);
  P.addM(g, mat, _m4);
}

const FR = 0.0086; // eldivenli parmak yarıçapı
const FINGER = [0.043, 0.026, 0.021];

/**
 * Bir el + bilek + kol (kol yeni bir parça grubu; görüntü dışına uzanır).
 * d: { origin, axis, ref, curl, ra, rb, fingers: [[a, t0, ölçek]], index, thumb, palm, wrist, elbow }
 */
function hand(P, d) {
  const glove = MAT.fabric(GLOVE);
  const pad = MAT.fabric(GLOVE_PAD, 0.8);
  const sleeve = MAT.fabric(SLEEVE, 0.92);
  const fr = gripFrame(d);
  const lift = FR + 0.0008;
  for (const [a, t0, s] of d.fingers) {
    const pts = wrapPath(fr, t0, a, FINGER.map((l) => l * s), lift);
    chain(P, glove, pts, [FR, FR * 0.96, FR * 0.9]);
  }
  if (d.index) {
    const k = ellPt(fr, d.index.t0, d.index.a, lift);
    chain(P, glove, [k, ...d.index.pts.map(P3)], [FR, FR * 0.95, FR * 0.9]);
  }
  if (d.thumb) chain(P, pad, d.thumb.map(P3), [0.0098, 0.0094, 0.009]);
  // Avuç: tutulan yüzeye yaslı basık elipsoit
  const pm = d.palm;
  const pc = ellPt(fr, pm.t, pm.a, pm.lift ?? 0.013);
  const n = new THREE.Vector3().copy(fr.ref).multiplyScalar(Math.cos(pm.t)).addScaledVector(fr.w, Math.sin(pm.t)).normalize();
  const tg = new THREE.Vector3().crossVectors(fr.axis, n).normalize();
  const ax = new THREE.Vector3().crossVectors(n, tg).normalize();
  ellipsoid(P, glove, pc, ax, n, tg, pm.size[0], pm.size[1], pm.size[2]);
  // Bilek, eldiven ağzı, kol
  const wrist = P3(d.wrist);
  const elbow = P3(d.elbow);
  capsule(P, glove, pc, wrist, 0.022);
  const dir = new THREE.Vector3().subVectors(elbow, wrist).normalize();
  const cuffA = new THREE.Vector3().copy(wrist).addScaledVector(dir, -0.012);
  const cuffB = new THREE.Vector3().copy(wrist).addScaledVector(dir, 0.04);
  cone(P, pad, cuffA, cuffB, 0.0245, 0.029);
  const sl0 = new THREE.Vector3().copy(wrist).addScaledVector(dir, 0.035);
  cone(P, sleeve, sl0, elbow, 0.036, 0.05, 16);
  capsule(P, sleeve, sl0, new THREE.Vector3().copy(sl0).addScaledVector(dir, 0.012), 0.037, 16);
}

/** Sağ el tabanca kabzasında (tüfek/tabanca ortak). g = gripShape sonucu, trig = [f, y] tetik. */
function rightGripHand(P, g, hx, trig, elbow = [0.2, -0.42, -0.3]) {
  const [tf, ty] = g.top;
  const [bf, byy] = g.bot;
  const ax = [0, byy - ty, bf - tf];
  const hz = g.hz;
  const L = Math.hypot(ax[1], ax[2]);
  const u = [0, ax[1] / L, ax[2] / L];
  const at = (a, x, back) => [x, ty + u[1] * a + back * 0, tf + u[2] * a - back];
  hand(P, {
    origin: [0, ty, tf],
    axis: ax,
    ref: [1, 0, 0],
    curl: [0, 0, 1],
    ra: hx,
    rb: hz,
    fingers: [
      [0.026, 0.3, 1.0],
      [0.045, 0.3, 0.96],
      [0.063, 0.32, 0.8],
    ],
    index: {
      a: 0.008,
      t0: 0.3,
      pts: [
        [0.012, trig[1] - 0.004, trig[0] - 0.02],
        [0.003, trig[1] - 0.009, trig[0] + 0.002],
      ],
    },
    thumb: [
      at(0.004, 0.017, hz + 0.004),
      at(-0.002, 0.0, hz + 0.014),
      at(0.002, -hx - 0.008, hz * 0.2),
      at(0.008, -hx - 0.009, -0.016),
    ],
    palm: { t: -0.95, a: 0.036, size: [0.046, 0.016, 0.04] },
    wrist: [0.04, ty + u[1] * 0.07 - 0.03, tf + u[2] * 0.07 - 0.055],
    elbow,
  });
}

/** Sol el, yatay el kundağının altında; parmaklar sağ yüzden yukarı sarılır, başparmak sol yanda. */
function leftForeHand(P, cf, cy, rx, ry, elbow) {
  hand(P, {
    origin: [0, cy, cf + 0.03],
    axis: [0, 0, -1],
    ref: [-0.35, -1, 0],
    curl: [1, 0, 0],
    ra: ry,
    rb: rx,
    fingers: [
      [0.0, 0.45, 1.0],
      [0.0195, 0.45, 1.06],
      [0.039, 0.45, 1.0],
      [0.057, 0.47, 0.84],
    ],
    thumb: [
      [-rx - 0.004, cy - ry * 0.75, cf - 0.002],
      [-rx - 0.009, cy - ry * 0.25, cf + 0.026],
      [-rx - 0.007, cy + ry * 0.05, cf + 0.054],
    ],
    palm: { t: -0.45, a: 0.03, size: [0.045, 0.016, 0.04] },
    wrist: [-rx - 0.03, cy - ry - 0.04, cf - 0.04],
    elbow,
  });
}

/** Sol el dikey ön kabzada (MP9 vb.): sağ elin aynası. */
function leftVerticalHand(P, g, hx, elbow) {
  const [tf, ty] = g.top;
  const [bf, byy] = g.bot;
  const ax = [0, byy - ty, bf - tf];
  hand(P, {
    origin: [0, ty, tf],
    axis: ax,
    ref: [-1, 0, 0],
    curl: [0, 0, 1],
    ra: hx,
    rb: g.hz,
    fingers: [
      [0.012, 0.32, 1.0],
      [0.031, 0.32, 1.04],
      [0.05, 0.32, 0.98],
      [0.067, 0.34, 0.8],
    ],
    thumb: [
      [-hx - 0.012, ty - 0.01, tf - g.hz - 0.004],
      [-hx - 0.008, ty + 0.004, tf - g.hz * 0.2],
      [-hx - 0.008, ty + 0.008, tf + 0.024],
    ],
    palm: { t: -0.95, a: 0.036, size: [0.046, 0.016, 0.04] },
    wrist: [-0.045, ty - 0.06, tf - 0.06],
    elbow,
  });
}

/** Tabancada destek eli: sağ elin parmaklarını sarar, başparmak çerçevenin sol yanında ileri bakar. */
function supportHand(P, g, hx, thumbY, elbow) {
  const [tf, ty] = g.top;
  const [bf, byy] = g.bot;
  const ax = [0, byy - ty, bf - tf];
  hand(P, {
    origin: [0, ty, tf],
    axis: ax,
    ref: [-1, 0, 0],
    curl: [0, 0, 1],
    ra: hx + 0.004,
    rb: g.hz + 0.017,
    fingers: [
      [0.03, 0.75, 0.95],
      [0.049, 0.75, 1.0],
      [0.067, 0.75, 0.95],
      [0.084, 0.8, 0.78],
    ],
    thumb: [
      [-hx - 0.02, ty - 0.03, tf - 0.012],
      [-hx - 0.014, thumbY - 0.006, tf + 0.012],
      [-hx - 0.01, thumbY, tf + 0.04],
    ],
    palm: { t: -0.15, a: 0.05, size: [0.046, 0.017, 0.042], lift: 0.016 },
    wrist: [-hx - 0.05, ty - 0.085, tf - 0.045],
    elbow,
  });
}

// ---------------------------------------------------------------------------
// Ortak küçük parçalar
// ---------------------------------------------------------------------------
function trigger(P, mat, f, y) {
  P.add(sideX([[f + 0.003, y + 0.002], [f - 0.003, y + 0.002], [f - 0.003, y - 0.006], [f + 0.001, y - 0.015], [f + 0.006, y - 0.019], [f + 0.007, y - 0.016], [f + 0.003, y - 0.01]], 0.005, 0.001), mat);
}

/** Tetik korkuluğu: dış ve iç sınırdan şerit. */
function guardBand(outer, inner, w, mat, P, bevel = 0.0012) {
  P.add(sideX([...outer, ...inner.slice().reverse()], w, bevel), mat);
}

function rivets(P, mat, list, halfW, r = 0.0021) {
  for (const [f, y] of list) {
    P.add(cylX(r, 0.0016, -halfW - 0.0004, y, f, 8), mat);
    P.add(cylX(r, 0.0016, halfW + 0.0004, y, f, 8), mat);
  }
}

/** Ön nişangah direği + koruma kulakları. */
function postSight(P, mat, f, y0, h, ear = 0.011) {
  P.add(cylY(0.0015, y0, y0 + h, 0, f, 6), mat);
  const t = new THREE.TorusGeometry(ear, 0.0018, 5, 14, PI * 2 - 1.3);
  t.rotateZ(PI / 2 + 0.65);
  t.scale(1, 1, 2.4);
  P.add(t, mat, 0, y0 + h - ear * 0.55, -f);
}

/** Kepçe (A2 tipi) yarık namlu ağzı. */
function birdcage(P, metal, f0, f1, r, by) {
  P.add(latheF([[r * 0.8, f0], [r, f0 + 0.003], [r, f1 - 0.002], [r * 0.9, f1], [r * 0.5, f1], [r * 0.5, f1 - 0.01]], 18, by), metal);
  for (const a of [-1.1, -0.4, 0.4, 1.1]) {
    const g = boxF(0.0024, 0.006, (f1 - f0) * 0.62, 0, r - 0.0018, (f0 + f1) / 2 + 0.002);
    g.rotateZ(a);
    g.translate(0, by, 0);
    P.add(g, MAT.hole());
  }
}

// ---------------------------------------------------------------------------
// AK-47 (damga gövde, ahşap kundak/dipçik, muz şarjör)
// ---------------------------------------------------------------------------
function buildAK(spec, { main: P, mag: M }) {
  const by = 0.012;
  const steel = MAT.metal(spec.body, 0.55, 0.75);
  const steelDk = MAT.metal('#1e2024', 0.5, 0.8);
  const barrel = MAT.blued();
  const wood = MAT.wood(spec.accent);
  const woodF = MAT.wood(spec.accent, PI / 2);
  const hole = MAT.hole();
  const W = 0.034;

  // Gövde (damga sac) + üst kapak
  P.add(sideX([[-0.13, -0.025], [0.116, -0.025], [0.12, -0.02], [0.12, 0.024], [-0.13, 0.024]], W, 0.0015), steel);
  P.add(alongF(archSection(0.0168, 0.021, 0.041, 0.011), -0.131, 0.112, 0.0012), steel);
  for (let i = 0; i < 5; i++) P.add(alongF(archSection(0.0172, 0.03, 0.0418, 0.0105, 6), -0.06 + i * 0.022, -0.054 + i * 0.022, 0.001), steel); // kapak nervürleri
  P.add(cylF(0.0042, 0.0042, -0.142, -0.128, 0.031), steelDk); // yay kılavuzu düğmesi
  rivets(P, steelDk, [[0.1, 0.011], [0.1, -0.013], [0.085, -0.013], [-0.115, 0.009], [-0.115, -0.013], [-0.046, -0.013], [-0.024, -0.013], [-0.07, -0.013]], W / 2);
  P.add(sideX([[-0.078, -0.007], [0.0, -0.007], [0.004, -0.002], [0.004, 0.008], [-0.082, 0.008], [-0.082, -0.002]], 0.004, 0.0008, { x: -W / 2 - 0.0014 }), steelDk); // sol yan dürbün rayı
  // Sağ: atım penceresi, kurma kolu, emniyet mandalı
  P.add(boxF(0.001, 0.016, 0.06, W / 2 + 0.0002, 0.012, 0.045), hole);
  P.add(boxF(0.016, 0.006, 0.007, W / 2 + 0.007, 0.016, 0.074), steel);
  P.add(cylX(0.0058, 0.016, W / 2 + 0.019, 0.016, 0.074, 12), steel);
  P.add(sideX([[-0.118, 0.012], [0.0, 0.016], [0.024, 0.016], [0.032, 0.012], [0.032, -0.006], [0.024, -0.009], [0.02, 0.009], [-0.118, 0.006]], 0.0025, 0.0008, { x: W / 2 + 0.0013 }), steel);

  // Gez bloğu ve gez yaprağı
  P.add(sideX([[0.118, -0.006], [0.168, -0.006], [0.168, 0.033], [0.158, 0.038], [0.124, 0.04], [0.118, 0.035]], 0.026, 0.0015), steel);
  P.add(sideX([[0.112, 0.039], [0.166, 0.039], [0.166, 0.043], [0.112, 0.0485]], 0.012, 0.0008), steel);
  P.add(rbox(0.018, 0.132, 0.143, 0.038, 0.049, 0.0015), steel);
  P.add(boxF(0.003, 0.006, 0.004, -0.0042, 0.051, 0.114), steel);
  P.add(boxF(0.003, 0.006, 0.004, 0.0042, 0.051, 0.114), steel);

  // Namlu, gaz tüpü, gaz bloğu
  P.add(cylF(0.0098, 0.0092, 0.118, 0.51, by, 0, 18), barrel);
  P.add(cylF(0.0092, 0.0092, 0.17, 0.405, by + 0.0235, 0, 16), steel);
  P.add(cylF(0.0118, 0.0118, 0.166, 0.18, by + 0.0235, 0, 16), steel);
  P.add(boxF(0.006, 0.007, 0.01, 0.013, by + 0.026, 0.172), steel);
  P.add(cylF(0.0136, 0.0136, 0.39, 0.426, by, 0, 18), steel);
  P.add(sideX([[0.39, by + 0.004], [0.426, by + 0.004], [0.426, by + 0.03], [0.414, by + 0.036], [0.39, by + 0.035]], 0.022, 0.0025), steel);
  for (let i = 0; i < 3; i++) P.add(cylX(0.0022, 0.02, 0, by + 0.0235, 0.372 + i * 0.008, 8), hole); // gaz tüpü delikleri

  // Ahşap el kundağı (üst + alt) ve tutucular
  P.add(alongF(archSection(0.0148, by + 0.013, by + 0.0385, 0.0135, 10), 0.18, 0.358, 0.004), woodF);
  P.add(sideX([[0.136, 0.019], [0.36, 0.019], [0.366, 0.012], [0.366, -0.013], [0.358, -0.023], [0.33, -0.027], [0.296, -0.031], [0.24, -0.032], [0.19, -0.03], [0.156, -0.027], [0.136, -0.021]], 0.046, 0.0075, { seg: 3 }), wood);
  P.add(rbox(0.049, 0.117, 0.139, -0.027, 0.021, 0.003), steel);
  P.add(rbox(0.04, 0.362, 0.374, -0.017, 0.022, 0.0025), steel);

  // Arpacık bloğu, kulaklar, süngü takozu, temizleme çubuğu
  P.add(cylF(0.0134, 0.0134, 0.47, 0.505, by, 0, 18), steel);
  P.add(sideX([[0.471, by + 0.004], [0.504, by + 0.004], [0.504, by + 0.019], [0.496, by + 0.025], [0.479, by + 0.025], [0.471, by + 0.019]], 0.016, 0.002), steel);
  postSight(P, steel, 0.488, by + 0.022, 0.02, 0.0105);
  P.add(boxF(0.01, 0.007, 0.03, 0, by - 0.017, 0.486), steel);
  P.add(cylF(0.0028, 0.0028, 0.3, 0.503, by - 0.0185, 0, 8), steel);
  P.add(cylF(0.0046, 0.0046, 0.498, 0.506, by - 0.0185, 0, 10), steel);

  // Eğik namlu ağzı freni
  const brake = latheF([[0.0112, 0.505], [0.0116, 0.508], [0.0116, 0.548], [0.0052, 0.548], [0.0052, 0.53]], 20, by);
  P.add(slantFront(brake, 0.54, by, 0.0116, 0.0065), steel);

  // Ahşap dipçik + çelik dipçik plakası + askı halkası
  P.add(sideX([[-0.124, 0.02], [-0.15, 0.016], [-0.358, -0.022], [-0.368, -0.026], [-0.368, -0.135], [-0.352, -0.138], [-0.26, -0.104], [-0.18, -0.068], [-0.15, -0.048], [-0.124, -0.026]], 0.038, 0.0075, { seg: 3 }), wood);
  P.add(sideX([[-0.368, -0.024], [-0.376, -0.023], [-0.378, -0.03], [-0.378, -0.136], [-0.368, -0.14]], 0.04, 0.002), steelDk);
  const ring = new THREE.TorusGeometry(0.0085, 0.0016, 6, 14);
  P.add(ring, steelDk, -0.021, -0.072, 0.31, 0, PI / 2, 0);

  // Kabza, tetik korkuluğu, tetik, şarjör mandalı
  const grip = gripShape(-0.084, -0.022, 0.097, 0.36, 0.04, 0.034, { palm: 0.003 });
  P.add(sideX(grip.pts, 0.03, 0.006, { seg: 3 }), wood);
  guardBand(
    [[-0.064, -0.024], [-0.062, -0.047], [-0.052, -0.053], [0.004, -0.053], [0.012, -0.046], [0.014, -0.024]],
    [[-0.059, -0.024], [-0.058, -0.044], [-0.05, -0.0485], [0.002, -0.0485], [0.009, -0.044], [0.009, -0.024]],
    0.011, steel, P);
  trigger(P, steelDk, -0.026, -0.024);
  P.add(rbox(0.012, 0.004, 0.012, -0.044, -0.026, 0.002), steelDk);

  // Muz şarjör (30'luk, nervürlü)
  const mg = magShape(-0.0, -0.004, 0.058, 0.2, 0.3, 0.02);
  const magM = MAT.polymer(spec.mag, 0.42);
  M.add(sideX(mg.pts, 0.028, 0.003), magM);
  M.add(sideX(mg.band(0.3 - 0.015, 0.3 - 0.04, 0.1, mg.phiMax - 0.07), 0.0315, 0.001), magM);
  for (let i = 0; i < 3; i++) M.add(sideX(mg.band(0.3 - 0.003, 0.3 - 0.055, 0.0, 0.0001 + 0.012, 1).map(([a, b]) => [a, b - 0.03 - i * 0.012]), 0.0302, 0.0008), magM);
  M.add(sideX(mg.band(0.3 + 0.002, 0.3 - 0.06, mg.phiMax - 0.03, mg.phiMax + 0.006, 2), 0.031, 0.0015), MAT.polymer(tint(spec.mag, -0.06), 0.5));

  rightGripHand(P, grip, 0.015, [-0.024, -0.03], [0.22, -0.42, -0.3]);
  leftForeHand(P, 0.275, by - 0.006, 0.023, 0.026, [-0.26, -0.38, 0.03]);
  return { muzzle: [0, by, 0.552], port: [0.02, 0.014, 0.045], magDir: [0, -1, 0.3] };
}

// ---------------------------------------------------------------------------
// M4A4 (düz üst gövde + ray, dörtlü ray el kundağı, A2 arpacık, teleskopik dipçik)
// ---------------------------------------------------------------------------
function buildM4(spec, { main: P, mag: M }) {
  const by = 0.012;
  const alu = MAT.metal(spec.body, 0.5, 0.6);
  const alu2 = MAT.metal(spec.accent, 0.5, 0.6);
  const dk = MAT.metal('#18191c', 0.45, 0.7);
  const barrel = MAT.blued();
  const poly = MAT.polymer(tint(spec.body, -0.02), 0.62);
  const gripM = MAT.polymer(tint(spec.body, -0.02), 0.7, true);
  const hole = MAT.hole();

  // Üst gövde + ray
  P.add(sideX([[-0.118, -0.004], [0.108, -0.004], [0.112, 0.0], [0.112, 0.029], [-0.118, 0.029]], 0.03, 0.0018), alu);
  P.add(sideX([[0.02, 0.0], [0.09, 0.0], [0.09, 0.011], [0.02, 0.011]], 0.033, 0.001), alu); // yan çıkıntı
  rail(P, alu, -0.114, 0.108, 0.029, 0, 0);
  // Kurma kolu, ileri itme düğmesi, kovan saptırıcı, atım penceresi
  P.add(sideX([[-0.132, 0.019], [-0.116, 0.019], [-0.116, 0.027], [-0.132, 0.027]], 0.034, 0.0015), dk);
  P.add(rbox(0.008, -0.132, -0.122, 0.017, 0.026, 0.002, -0.02), dk);
  P.add(cylF(0.0065, 0.0065, -0.1, -0.072, 0.017, 0.019, 12), alu);
  P.add(cylF(0.0055, 0.0055, -0.114, -0.098, 0.017, 0.019, 12), dk);
  P.add(rbox(0.006, -0.06, -0.035, 0.008, 0.026, 0.004, 0.017), alu);
  P.add(boxF(0.001, 0.014, 0.052, 0.0152, 0.012, 0.0), dk);

  // Arka kalkık nişangah
  P.add(rbox(0.022, -0.098, -0.07, 0.0405, 0.047, 0.002), dk);
  P.add(sideX([[-0.088, 0.046], [-0.078, 0.046], [-0.08, 0.062], [-0.086, 0.062]], 0.018, 0.0015), dk);
  const ap = new THREE.TorusGeometry(0.0038, 0.0016, 6, 12);
  P.add(ap, dk, 0, 0.058, 0.083);

  // Alt gövde: şarjör yuvası, korkuluk, pimler, emniyet
  P.add(sideX([[-0.118, -0.004], [0.106, -0.004], [0.108, -0.01], [0.102, -0.062], [0.096, -0.066], [0.03, -0.066], [0.026, -0.06], [0.02, -0.026], [-0.058, -0.026], [-0.104, -0.026], [-0.118, -0.016]], 0.028, 0.0016), alu);
  P.add(sideX([[0.03, -0.054], [0.102, -0.054], [0.102, -0.066], [0.03, -0.066]], 0.031, 0.002), alu); // yuva ağzı kalınlaşması
  rivets(P, dk, [[0.098, -0.009], [-0.108, -0.009], [-0.036, -0.016], [-0.015, -0.016]], 0.014, 0.0025);
  P.add(cylX(0.0055, 0.003, -0.0155, -0.014, -0.07, 14), dk); // emniyet göbeği
  P.add(sideX([[-0.072, -0.011], [-0.05, -0.012], [-0.05, -0.017], [-0.072, -0.017]], 0.002, 0.0006, { x: -0.0175 }), dk);
  P.add(sideX([[0.008, -0.01], [0.022, -0.01], [0.022, -0.03], [0.012, -0.032], [0.008, -0.022]], 0.003, 0.0008, { x: -0.0155 }), dk); // sürgü tutucu
  P.add(cylX(0.0045, 0.004, 0.016, -0.02, 0.028, 12), dk); // şarjör düğmesi (sağ)
  guardBand(
    [[-0.06, -0.026], [-0.06, -0.046], [-0.052, -0.05], [0.022, -0.05], [0.026, -0.044], [0.026, -0.04]],
    [[-0.056, -0.026], [-0.056, -0.043], [-0.05, -0.046], [0.02, -0.046], [0.022, -0.042], [0.022, -0.04]],
    0.012, alu, P);
  trigger(P, dk, -0.024, -0.026);

  // Kabza (A2 tipi, tırtıklı)
  const grip = gripShape(-0.08, -0.02, 0.098, 0.38, 0.034, 0.032, { swell: 0.004 });
  P.add(sideX(grip.pts, 0.029, 0.005, { seg: 3 }), gripM);

  // Tampon borusu + teleskopik dipçik
  P.add(cylF(0.017, 0.017, -0.128, -0.118, by - 0.002, 0, 16), dk);
  P.add(cylF(0.0145, 0.0145, -0.33, -0.128, by - 0.002, 0, 18), alu);
  P.add(sideX([[-0.242, 0.028], [-0.346, 0.03], [-0.352, 0.025], [-0.352, -0.084], [-0.342, -0.09], [-0.322, -0.09], [-0.272, -0.02], [-0.252, -0.013], [-0.242, -0.004]], 0.036, 0.004, { holes: [[[-0.29, -0.012], [-0.33, -0.012], [-0.333, -0.07], [-0.322, -0.07]]] }), poly);
  P.add(rbox(0.038, -0.362, -0.35, -0.092, 0.031, 0.004), MAT.polymer('#141517', 0.85));
  P.add(rbox(0.012, -0.28, -0.25, -0.022, -0.012, 0.002), dk);

  // Dörtlü ray el kundağı + namlu somunu
  P.add(cylF(0.0185, 0.0185, 0.108, 0.118, by, 0, 18), dk);
  P.add(alongF(octSection(0.0215, 0.0215, 0.008, by), 0.118, 0.29, 0.002), alu2);
  for (const a of [0, -PI / 2, PI / 2, PI]) rail(P, alu2, 0.122, 0.288, 0.019, a, by);
  for (let i = 0; i < 6; i++) {
    for (const s of [-1, 1]) {
      const g = boxF(0.004, 0.0035, 0.012, 0, 0, 0.135 + i * 0.026);
      g.rotateZ(s * PI / 4);
      g.translate(s * 0.0158, by + 0.0158, 0);
      P.add(g, hole);
    }
  }

  // A2 arpacık, namlu, kepçe
  P.add(cylF(0.012, 0.012, 0.3, 0.326, by, 0, 16), dk);
  P.add(sideX([[0.299, by], [0.327, by], [0.322, by + 0.03], [0.318, by + 0.052], [0.307, by + 0.052], [0.303, by + 0.03]], 0.013, 0.0015), dk);
  P.add(sideX([[0.304, by + 0.035], [0.322, by + 0.035], [0.32, by + 0.058], [0.306, by + 0.058]], 0.002, 0.0006, { x: -0.0068 }), dk);
  P.add(sideX([[0.304, by + 0.035], [0.322, by + 0.035], [0.32, by + 0.058], [0.306, by + 0.058]], 0.002, 0.0006, { x: 0.0068 }), dk);
  P.add(cylY(0.0015, by + 0.03, by + 0.055, 0, 0.313, 6), dk);
  P.add(boxF(0.008, 0.012, 0.018, 0, by - 0.017, 0.31), dk);
  P.add(cylF(0.0088, 0.0082, 0.29, 0.455, by, 0, 16), barrel);
  birdcage(P, dk, 0.455, 0.5, 0.0105, by);

  // STANAG şarjör (hafif kavisli, alüminyum)
  const mg = magShape(0.034, -0.02, 0.06, 0.19, 0.9, 0.03);
  const magM = MAT.metal(spec.mag, 0.55, 0.55);
  M.add(sideX(mg.pts, 0.022, 0.0022), magM);
  M.add(sideX(mg.band(0.9 - 0.012, 0.9 - 0.026, 0.06, mg.phiMax - 0.02), 0.0246, 0.0008), magM);
  M.add(sideX(mg.band(0.9 - 0.036, 0.9 - 0.05, 0.06, mg.phiMax - 0.02), 0.0246, 0.0008), magM);
  M.add(sideX(mg.band(0.9 + 0.003, 0.9 - 0.063, mg.phiMax - 0.012, mg.phiMax + 0.006, 1), 0.025, 0.0015), MAT.polymer('#141517', 0.7));

  rightGripHand(P, grip, 0.0145, [-0.022, -0.032], [0.22, -0.42, -0.3]);
  leftForeHand(P, 0.215, by, 0.031, 0.031, [-0.26, -0.38, -0.02]);
  return { muzzle: [0, by, 0.506], port: [0.018, 0.012, 0.0], magDir: [0, -1, 0.15] };
}

// ---------------------------------------------------------------------------
// MP9 (kompakt polimer SMG, katlanır dipçik, dikey ön kabza, kabzadan şarjör)
// ---------------------------------------------------------------------------
function buildMP9(spec, { main: P, mag: M }) {
  const by = 0.012;
  const steel = MAT.metal(spec.body, 0.5, 0.7);
  const poly = MAT.polymer(tint(spec.accent, -0.08), 0.62);
  const polyG = MAT.polymer(tint(spec.accent, -0.08), 0.7, true);
  const dk = MAT.metal('#17181b', 0.45, 0.7);
  const hole = MAT.hole();

  // Üst çelik gövde + tam boy ray
  P.add(sideX([[-0.098, -0.004], [0.13, -0.004], [0.134, 0.002], [0.134, 0.026], [0.126, 0.031], [-0.098, 0.031]], 0.032, 0.003), steel);
  rail(P, steel, -0.094, 0.128, 0.031, 0, 0);
  P.add(boxF(0.001, 0.013, 0.045, 0.0162, 0.016, 0.04), hole);
  P.add(sideX([[-0.11, 0.014], [-0.097, 0.014], [-0.097, 0.026], [-0.11, 0.026]], 0.036, 0.002), dk); // kurma kolu
  P.add(rbox(0.012, -0.078, -0.064, 0.041, 0.052, 0.002), dk); // gez
  P.add(rbox(0.01, 0.108, 0.12, 0.041, 0.053, 0.002), dk); // arpacık

  // Polimer alt gövde: kabza + büyük tetik korkuluğu (tek parça, delikli)
  const grip = gripShape(-0.05, -0.02, 0.095, 0.17, 0.044, 0.041, { swell: 0.0025 });
  P.add(sideX([[-0.1, -0.004], [0.165, -0.004], [0.17, -0.012], [0.166, -0.03], [0.05, -0.03], [0.046, -0.036], [0.04, -0.066], [0.03, -0.072], [-0.02, -0.072], [-0.03, -0.06], [-0.085, -0.03], [-0.1, -0.02]], 0.036, 0.003, {
    holes: [[[0.034, -0.034], [0.031, -0.058], [0.024, -0.064], [-0.016, -0.064], [-0.022, -0.054], [-0.016, -0.034]]],
  }), poly);
  P.add(sideX(grip.pts, 0.034, 0.005, { seg: 3 }), polyG);
  trigger(P, dk, 0.006, -0.031);
  P.add(cylX(0.004, 0.04, 0, -0.014, -0.04, 12), dk); // emniyet düğmesi
  // Ön kısım: namlu, dişli uç
  P.add(cylF(0.0085, 0.0085, 0.13, 0.19, by, 0, 16), MAT.blued());
  P.add(cylF(0.0098, 0.0098, 0.172, 0.186, by, 0, 16), dk);
  P.add(latheF([[0.0035, 0.186], [0.0072, 0.186], [0.0072, 0.196], [0.0035, 0.196]], 14, by), dk);
  // Dikey ön kabza (katlanır)
  P.add(rbox(0.024, 0.1, 0.15, -0.036, -0.026, 0.003), dk);
  const fg = gripShape(0.128, -0.03, 0.085, -0.08, 0.03, 0.028);
  P.add(sideX(fg.pts, 0.026, 0.005, { seg: 3 }), polyG);
  P.add(cylX(0.004, 0.03, 0, -0.033, 0.128, 10), dk);

  // Katlanır dipçik (açık), menteşe, dipçik yastığı
  P.add(sideX([[-0.095, 0.022], [-0.33, 0.024], [-0.34, 0.016], [-0.34, -0.072], [-0.33, -0.078], [-0.3, -0.072], [-0.11, -0.012], [-0.095, -0.012]], 0.02, 0.003, {
    holes: [[[-0.125, 0.01], [-0.31, 0.012], [-0.318, -0.045], [-0.296, -0.054]]],
  }), poly);
  P.add(cylY(0.006, -0.012, 0.022, 0.012, -0.097, 12), dk);
  P.add(rbox(0.034, -0.352, -0.338, -0.08, 0.026, 0.005), MAT.polymer('#141517', 0.85));

  // Uzun düz şarjör (kabzadan girer)
  const ang = 0.17;
  const sx = Math.sin(ang);
  const cx = Math.cos(ang);
  const mtop = [-0.05 - sx * 0.02, -0.04];
  const mPts = [
    [mtop[0] + cx * 0.016, mtop[1] - sx * 0.016],
    [mtop[0] - cx * 0.016, mtop[1] + sx * 0.016],
    [mtop[0] - cx * 0.016 - sx * 0.215, mtop[1] + sx * 0.016 - cx * 0.215],
    [mtop[0] + cx * 0.016 - sx * 0.215, mtop[1] - sx * 0.016 - cx * 0.215],
  ];
  M.add(sideX(mPts, 0.024, 0.002), MAT.polymer(spec.mag, 0.55));
  const bp = [mtop[0] - sx * 0.215, mtop[1] - cx * 0.215];
  M.add(sideX([
    [bp[0] + cx * 0.02 + sx * 0.002, bp[1] - sx * 0.02 + cx * 0.002],
    [bp[0] - cx * 0.019 + sx * 0.002, bp[1] + sx * 0.019 + cx * 0.002],
    [bp[0] - cx * 0.019 - sx * 0.01, bp[1] + sx * 0.019 - cx * 0.01],
    [bp[0] + cx * 0.02 - sx * 0.01, bp[1] - sx * 0.02 - cx * 0.01],
  ], 0.028, 0.003), MAT.polymer('#141517', 0.7));

  rightGripHand(P, grip, 0.017, [0.008, -0.036], [0.22, -0.42, -0.26]);
  leftVerticalHand(P, fg, 0.013, [-0.2, -0.42, 0.0]);
  return { muzzle: [0, by, 0.2], port: [0.018, 0.016, 0.04], magDir: [0, -cx, -sx] };
}

// ---------------------------------------------------------------------------
// Tabancalar: kayar slide ayrı grup (geri tepme animasyonu).
// ---------------------------------------------------------------------------

/** Ortak tabanca gövdesi; S stil parametreleri. */
function buildPistolBase(spec, { main: P, mag: M, slide: SL }, S) {
  const by = 0.012;
  const slideM = S.slideMat;
  const frameM = S.frameMat;
  const gripM = S.gripMat;
  const dk = S.dark;
  const hole = MAT.hole();
  const sw = S.slideW;

  // Slide
  SL.add(sideX(S.slidePts, sw, S.slideBevel, { holes: S.slideHoles }), slideM);
  if (S.slideHoles) for (const h of S.slideHoles) SL.add(sideX(h, sw - 0.006, 0.0005), MAT.blued());
  const [s0, s1, cnt] = S.serr;
  for (let i = 0; i < cnt; i++) {
    const f = s0 + ((s1 - s0) * i) / Math.max(1, cnt - 1);
    for (const s of [-1, 1]) SL.add(boxF(0.0008, S.serrH, 0.0016, s * (sw / 2 + 0.0001), S.serrY, f), dk);
  }
  if (S.frontSerr) {
    const [a0, a1, n] = S.frontSerr;
    for (let i = 0; i < n; i++) for (const s of [-1, 1]) SL.add(boxF(0.0008, S.serrH * 0.8, 0.0016, s * (sw / 2 + 0.0001), S.serrY, a0 + ((a1 - a0) * i) / (n - 1)), dk);
  }
  SL.add(boxF(0.001, 0.009, 0.034, sw / 2 + 0.0002, S.slideTop - 0.008, 0.005), hole); // atım penceresi (sağ)
  // Nişangahlar (beyaz noktalı)
  const st = S.slideTop;
  SL.add(rbox(0.0045, S.front - 0.006, S.front + 0.002, st - 0.001, st + S.sightH, 0.0012), dk);
  SL.add(cylX(0.0012, 0.001, 0, st + S.sightH - 0.003, S.front - 0.0065, 8), MAT.glow('#e8f0ff'));
  SL.add(rbox(0.007, S.rear - 0.002, S.rear + 0.009, st - 0.001, st + S.sightH, 0.0012, -0.0055), dk);
  SL.add(rbox(0.007, S.rear - 0.002, S.rear + 0.009, st - 0.001, st + S.sightH, 0.0012, 0.0055), dk);
  for (const s of [-1, 1]) SL.add(cylX(0.001, 0.001, s * 0.0055, st + S.sightH - 0.003, S.rear - 0.0025, 8), MAT.glow('#e8f0ff'));

  // Çerçeve + kabza
  P.add(sideX(S.framePts, S.frameW, S.frameBevel, { holes: [S.guardHole] }), frameM);
  const grip = S.grip;
  P.add(sideX(grip.pts, S.gripW, S.gripBevel, { seg: 3 }), gripM);
  if (S.rail) for (const s of [-1, 1]) P.add(boxF(0.001, 0.0022, S.rail[1] - S.rail[0], s * (S.frameW / 2 + 0.0001), S.rail[2], (S.rail[0] + S.rail[1]) / 2), hole);
  trigger(P, dk, S.trig[0], S.trig[1]);
  // Sol yan: sürgü kilidi + emniyet/kurma düşürücü
  P.add(sideX(S.slideStop, 0.0022, 0.0006, { x: -S.frameW / 2 - 0.0011 }), dk);
  P.add(cylX(0.0028, 0.003, -S.frameW / 2 - 0.0012, S.slideStop[0][1] - 0.001, S.slideStop[0][0], 10), dk);
  if (S.lever) P.add(sideX(S.lever, 0.0025, 0.0007, { x: -S.frameW / 2 - 0.0012 }), dk);
  if (S.hammer) P.add(sideX(S.hammer, 0.008, 0.0012), dk);

  // Namlu ucu / susturucu / kompansatör
  P.add(cylF(0.0062, 0.0062, S.barrel[0], S.barrel[1], by, 0, 14), MAT.blued());
  if (S.muzzleParts) S.muzzleParts(P, by);

  // Şarjör: kabza içinde gövde + taban plakası
  const g = grip;
  const ax = [g.bot[0] - g.top[0], g.bot[1] - g.top[1]];
  const L = Math.hypot(ax[0], ax[1]);
  const u = [ax[0] / L, ax[1] / L];
  const n = [-u[1], u[0]]; // ileri
  const hz = g.hz * 0.78;
  const p = (s, o) => [g.top[0] + u[0] * s + n[0] * o, g.top[1] + u[1] * s + n[1] * o];
  M.add(sideX([p(0.0, hz), p(0.0, -hz), p(L + 0.003, -hz), p(L + 0.003, hz)], S.gripW - 0.008, 0.001), MAT.metal('#1b1c1f', 0.5, 0.7));
  M.add(sideX([p(L - 0.002, hz + 0.005), p(L - 0.002, -hz - 0.006), p(L + 0.009, -hz - 0.006), p(L + 0.009, hz + 0.004)], S.gripW + 0.002, 0.003), S.baseMat || frameM);

  rightGripHand(P, grip, S.gripW / 2, [S.trig[0] + 0.002, S.trig[1] - 0.008], [0.16, -0.42, -0.32]);
  supportHand(P, grip, S.gripW / 2, S.thumbY, [-0.19, -0.42, -0.26]);
  return { muzzle: [0, by, S.muzzleF], port: [0.012, S.slideTop - 0.004, 0.005], magDir: [0, u[1], u[0]] };
}

/** USP-S: polimer çerçeve, tırtıklı slide, dış horoz, uzun silindirik susturucu. */
function buildUSPS(spec, parts) {
  const sup0 = 0.104;
  return buildPistolBase(spec, parts, {
    slideMat: MAT.metal(spec.body, 0.42, 0.65),
    frameMat: MAT.polymer(spec.accent, 0.6),
    gripMat: MAT.polymer(spec.accent, 0.72, true),
    dark: MAT.metal('#131416', 0.5, 0.6),
    slideW: 0.0275,
    slideBevel: 0.003,
    slideTop: 0.031,
    slidePts: [[-0.094, 0.0], [0.08, 0.0], [0.094, 0.011], [0.094, 0.025], [0.089, 0.031], [-0.09, 0.031], [-0.094, 0.027]],
    serr: [-0.088, -0.064, 9],
    serrH: 0.019,
    serrY: 0.014,
    sightH: 0.007,
    front: 0.088,
    rear: -0.085,
    frameW: 0.026,
    frameBevel: 0.003,
    framePts: [[0.088, 0.001], [0.092, -0.004], [0.09, -0.017], [0.032, -0.019], [0.029, -0.025], [0.027, -0.044], [0.021, -0.051], [-0.022, -0.051], [-0.032, -0.042], [-0.078, -0.02], [-0.094, -0.008], [-0.096, 0.0], [-0.09, 0.001]],
    guardHole: [[0.022, -0.02], [0.021, -0.042], [0.016, -0.046], [-0.018, -0.046], [-0.022, -0.038], [-0.022, -0.02]],
    grip: gripShape(-0.052, -0.014, 0.106, 0.31, 0.046, 0.04, { swell: 0.0025 }),
    gripW: 0.029,
    gripBevel: 0.006,
    rail: [0.045, 0.085, -0.011],
    trig: [-0.004, -0.019],
    slideStop: [[0.008, -0.001], [0.03, -0.001], [0.03, -0.006], [0.012, -0.008], [-0.004, -0.006], [-0.004, -0.002]],
    lever: [[-0.082, 0.0], [-0.066, -0.002], [-0.064, -0.008], [-0.076, -0.01], [-0.084, -0.006]],
    hammer: [[-0.094, 0.004], [-0.103, 0.01], [-0.108, 0.02], [-0.104, 0.023], [-0.098, 0.017], [-0.092, 0.012]],
    barrel: [0.09, 0.11],
    thumbY: -0.013,
    muzzleF: sup0 + 0.168,
    muzzleParts(P, by) {
      const m = MAT.metal('#1c1e21', 0.62, 0.55);
      const L = 0.165;
      P.add(latheF([[0.0068, sup0], [0.012, sup0 + 0.002], [0.0148, sup0 + 0.008], [0.0153, sup0 + 0.016], [0.0153, sup0 + L - 0.008], [0.0146, sup0 + L - 0.002], [0.0105, sup0 + L], [0.0042, sup0 + L], [0.0042, sup0 + L - 0.012]], 28, by), m);
      for (const f of [sup0 + 0.022, sup0 + 0.028, sup0 + L - 0.018]) P.add(cylF(0.0157, 0.0157, f, f + 0.0025, by, 0, 28), MAT.metal('#0f1012', 0.5, 0.6));
    },
  });
}

/** VALORANT rolü: köşeli, susturuculu kompakt tabanca (özgün tasarım). */
function buildValPistol(spec, parts) {
  const sup0 = 0.094;
  const accent = MAT.paint(tint(spec.body, 0.12), 0.4, 0.4);
  return buildPistolBase(spec, parts, {
    slideMat: MAT.paint(spec.body, 0.38, 0.45),
    frameMat: MAT.polymer(spec.accent, 0.55),
    gripMat: MAT.polymer(spec.accent, 0.7, true),
    dark: MAT.metal('#141518', 0.5, 0.6),
    slideW: 0.026,
    slideBevel: 0.0022,
    slideTop: 0.03,
    slidePts: [[-0.09, 0.0], [0.08, 0.0], [0.088, 0.008], [0.088, 0.022], [0.078, 0.03], [-0.07, 0.03], [-0.09, 0.024]],
    serr: [-0.082, -0.064, 6],
    serrH: 0.016,
    serrY: 0.015,
    frontSerr: [0.046, 0.06, 4],
    sightH: 0.006,
    front: 0.074,
    rear: -0.08,
    frameW: 0.025,
    frameBevel: 0.0025,
    framePts: [[0.082, 0.001], [0.088, -0.006], [0.084, -0.018], [0.03, -0.02], [0.028, -0.028], [0.03, -0.048], [0.022, -0.052], [-0.02, -0.052], [-0.03, -0.042], [-0.076, -0.018], [-0.09, -0.006], [-0.09, 0.001]],
    guardHole: [[0.022, -0.022], [0.023, -0.044], [0.017, -0.047], [-0.016, -0.047], [-0.021, -0.04], [-0.02, -0.022]],
    grip: gripShape(-0.05, -0.014, 0.1, 0.3, 0.044, 0.04),
    gripW: 0.028,
    gripBevel: 0.004,
    rail: [0.04, 0.08, -0.012],
    trig: [-0.003, -0.02],
    slideStop: [[0.006, -0.001], [0.026, -0.001], [0.026, -0.006], [0.0, -0.006]],
    hammer: null,
    barrel: [0.085, 0.098],
    thumbY: -0.013,
    muzzleF: sup0 + 0.14,
    muzzleParts(P, by) {
      const m = MAT.paint('#202327', 0.5, 0.5);
      const L = 0.136;
      P.add(alongF(octSection(0.0145, 0.0145, 0.0055, by), sup0, sup0 + L, 0.003), m);
      P.add(alongF(octSection(0.0151, 0.0151, 0.0058, by), sup0 + 0.012, sup0 + 0.03, 0.0015), accent);
      P.add(alongF(octSection(0.0151, 0.0151, 0.0058, by), sup0 + L - 0.022, sup0 + L - 0.012, 0.0015), accent);
      P.add(cylF(0.0045, 0.0045, sup0 + L - 0.001, sup0 + L + 0.0005, by, 0, 12), MAT.hole());
    },
  });
}

/** Apex rolü: pencereli slide, ön kompansatör (özgün tasarım). */
function buildApexPistol(spec, parts) {
  const comp0 = 0.082;
  return buildPistolBase(spec, parts, {
    slideMat: MAT.paint(spec.body, 0.36, 0.55),
    frameMat: MAT.polymer(spec.accent, 0.55),
    gripMat: MAT.polymer(spec.accent, 0.7, true),
    baseMat: MAT.paint('#c46a1c', 0.45, 0.3),
    dark: MAT.metal('#141518', 0.5, 0.6),
    slideW: 0.027,
    slideBevel: 0.0022,
    slideTop: 0.032,
    slidePts: [[-0.088, 0.0], [0.08, 0.0], [0.082, 0.006], [0.082, 0.026], [0.074, 0.032], [-0.084, 0.032], [-0.088, 0.028]],
    slideHoles: [[[0.02, 0.016], [0.062, 0.016], [0.058, 0.026], [0.024, 0.026]]],
    serr: [-0.082, -0.06, 7],
    serrH: 0.02,
    serrY: 0.015,
    sightH: 0.007,
    front: 0.076,
    rear: -0.08,
    frameW: 0.026,
    frameBevel: 0.0025,
    framePts: [[0.082, 0.001], [0.086, -0.006], [0.084, -0.019], [0.032, -0.02], [0.028, -0.03], [0.024, -0.05], [0.016, -0.054], [-0.022, -0.054], [-0.032, -0.044], [-0.076, -0.02], [-0.09, -0.006], [-0.09, 0.001]],
    guardHole: [[0.02, -0.022], [0.018, -0.046], [0.012, -0.049], [-0.018, -0.049], [-0.023, -0.04], [-0.021, -0.022]],
    grip: gripShape(-0.052, -0.015, 0.1, 0.3, 0.045, 0.041, { swell: 0.003 }),
    gripW: 0.029,
    gripBevel: 0.005,
    rail: [0.042, 0.08, -0.012],
    trig: [-0.004, -0.02],
    slideStop: [[0.006, -0.001], [0.028, -0.001], [0.028, -0.006], [0.0, -0.006]],
    lever: [[-0.08, 0.0], [-0.066, 0.0], [-0.066, -0.006], [-0.08, -0.006]],
    hammer: null,
    barrel: [0.078, 0.084],
    thumbY: -0.013,
    muzzleF: comp0 + 0.04,
    muzzleParts(P, by) {
      const m = MAT.paint(spec.body, 0.4, 0.5);
      P.add(sideX([[comp0, -0.018], [comp0 + 0.036, -0.018], [comp0 + 0.038, -0.01], [comp0 + 0.038, 0.026], [comp0 + 0.03, 0.03], [comp0, 0.03]], 0.026, 0.0025), m);
      for (let i = 0; i < 3; i++) P.add(boxF(0.012, 0.002, 0.005, 0, 0.0305, comp0 + 0.008 + i * 0.009), MAT.hole());
      P.add(cylF(0.0042, 0.0042, comp0 + 0.037, comp0 + 0.0385, by, 0, 12), MAT.hole());
      P.add(boxF(0.0275, 0.004, 0.03, 0, -0.012, comp0 + 0.018), MAT.paint('#c46a1c', 0.45, 0.3));
    },
  });
}

/** Fortnite rolü: tombul, yuvarlak hatlı çizgi film tabancası (özgün tasarım). */
function buildFnPistol(spec, parts) {
  const blue = MAT.paint('#5a8fd6', 0.45, 0.1);
  return buildPistolBase(spec, parts, {
    slideMat: MAT.paint(tint(spec.body, 0.08), 0.45, 0.25),
    frameMat: MAT.paint(tint(spec.accent, 0.04), 0.55, 0.1),
    gripMat: blue,
    baseMat: MAT.paint(tint(spec.accent, 0.04), 0.55, 0.1),
    dark: MAT.paint('#1c1e22', 0.5, 0.2),
    slideW: 0.031,
    slideBevel: 0.006,
    slideTop: 0.034,
    slidePts: [[-0.092, 0.0], [0.086, 0.0], [0.094, 0.008], [0.094, 0.026], [0.086, 0.034], [-0.086, 0.034], [-0.092, 0.028]],
    serr: [-0.084, -0.066, 5],
    serrH: 0.02,
    serrY: 0.016,
    sightH: 0.009,
    front: 0.084,
    rear: -0.082,
    frameW: 0.029,
    frameBevel: 0.005,
    framePts: [[0.09, 0.001], [0.096, -0.008], [0.092, -0.02], [0.036, -0.022], [0.032, -0.03], [0.03, -0.05], [0.02, -0.058], [-0.022, -0.058], [-0.034, -0.046], [-0.08, -0.02], [-0.096, -0.008], [-0.096, 0.001]],
    guardHole: [[0.023, -0.024], [0.022, -0.046], [0.015, -0.051], [-0.018, -0.051], [-0.024, -0.042], [-0.022, -0.024]],
    grip: gripShape(-0.054, -0.016, 0.1, 0.27, 0.05, 0.048),
    gripW: 0.032,
    gripBevel: 0.008,
    rail: null,
    trig: [-0.004, -0.022],
    slideStop: [[0.006, -0.001], [0.026, -0.001], [0.026, -0.007], [0.0, -0.007]],
    hammer: [[-0.092, 0.004], [-0.102, 0.012], [-0.106, 0.022], [-0.1, 0.024], [-0.094, 0.016]],
    barrel: [0.09, 0.1],
    thumbY: -0.015,
    muzzleF: 0.102,
    muzzleParts(P, by) {
      P.add(latheF([[0.0045, 0.094], [0.0085, 0.095], [0.0085, 0.1], [0.0045, 0.1]], 16, by), MAT.paint('#1c1e22', 0.5, 0.2));
      P.add(sideX([[0.03, -0.006], [0.08, -0.006], [0.082, -0.002], [0.032, -0.002]], 0.0302, 0.001), blue);
    },
  });
}

// ---------------------------------------------------------------------------
// Özgün tüfek tasarımları (VALORANT / Apex / Fortnite rolleri)
// ---------------------------------------------------------------------------

/** Ağır tüfek: yüksek köşeli gövde, altıgen el kundağı, kutu fren, iskelet dipçik. */
function buildHeavyRifle(spec, { main: P, mag: M }) {
  const by = 0.012;
  const body = MAT.metal(spec.body, 0.5, 0.6);
  const acc = MAT.paint(spec.accent, 0.55, 0.15);
  const accG = MAT.polymer(spec.accent, 0.72, true);
  const dk = MAT.metal('#151618', 0.45, 0.7);
  const hole = MAT.hole();

  P.add(sideX([[-0.14, -0.026], [0.12, -0.026], [0.132, -0.016], [0.132, 0.022], [0.12, 0.032], [-0.12, 0.032], [-0.14, 0.024]], 0.038, 0.0025), body);
  P.add(sideX([[-0.1, -0.014], [0.08, -0.014], [0.09, -0.004], [0.09, 0.012], [-0.09, 0.012], [-0.1, 0.004]], 0.0404, 0.001), acc); // yan panel
  rail(P, body, -0.11, 0.12, 0.032, 0, 0);
  P.add(boxF(0.001, 0.014, 0.05, 0.0192, 0.016, 0.045), hole);
  // Sol yanda kurma kolu kanalı + topuzu
  P.add(boxF(0.001, 0.005, 0.08, -0.0193, 0.021, 0.04), hole);
  P.add(boxF(0.012, 0.006, 0.008, -0.025, 0.021, 0.075), dk);
  P.add(cylX(0.0055, 0.012, -0.034, 0.021, 0.075, 12), dk);
  // Altıgen el kundağı (yarıklı)
  P.add(alongF(octSection(0.025, 0.029, 0.011, by), 0.132, 0.34, 0.003), acc);
  for (let i = 0; i < 4; i++) for (const s of [-1, 1]) P.add(rbox(0.001, 0.16 + i * 0.042, 0.19 + i * 0.042, by - 0.006, by + 0.006, 0.0025, s * 0.0252, 0.0004), hole);
  rail(P, body, 0.14, 0.33, by + 0.019 - by + 0.01, 0, by - 0.0, false);
  P.add(cylF(0.0105, 0.0105, 0.34, 0.44, by, 0, 18), MAT.blued());
  P.add(cylF(0.013, 0.013, 0.34, 0.356, by, 0, 18), dk);
  // Kutu namlu freni
  P.add(sideX([[0.44, by - 0.014], [0.5, by - 0.014], [0.504, by - 0.008], [0.504, by + 0.012], [0.5, by + 0.016], [0.44, by + 0.016]], 0.03, 0.0025), dk);
  for (let i = 0; i < 3; i++) for (const s of [-1, 1]) P.add(boxF(0.001, 0.016, 0.009, s * 0.0151, by + 0.001, 0.452 + i * 0.016), hole);
  P.add(cylF(0.0048, 0.0048, 0.503, 0.505, by, 0, 12), hole);
  // Nişangahlar
  P.add(sideX([[-0.095, 0.041], [-0.07, 0.041], [-0.075, 0.056], [-0.092, 0.056]], 0.018, 0.002), dk);
  P.add(sideX([[0.3, by + 0.03], [0.326, by + 0.03], [0.322, by + 0.05], [0.306, by + 0.05]], 0.012, 0.0015), dk);
  // Kabza, korkuluk, tetik
  const grip = gripShape(-0.082, -0.022, 0.1, 0.33, 0.038, 0.035, { swell: 0.003 });
  P.add(sideX(grip.pts, 0.03, 0.005, { seg: 3 }), accG);
  guardBand([[-0.062, -0.026], [-0.062, -0.05], [-0.054, -0.054], [0.012, -0.054], [0.016, -0.048], [0.016, -0.026]],
    [[-0.058, -0.026], [-0.058, -0.047], [-0.052, -0.05], [0.01, -0.05], [0.012, -0.046], [0.012, -0.026]], 0.012, body, P);
  trigger(P, dk, -0.024, -0.026);
  // İskelet dipçik
  P.add(sideX([[-0.138, 0.024], [-0.36, 0.024], [-0.372, 0.016], [-0.372, -0.09], [-0.36, -0.1], [-0.33, -0.1], [-0.2, -0.05], [-0.138, -0.024]], 0.032, 0.004, {
    holes: [[[-0.17, 0.008], [-0.335, 0.008], [-0.34, -0.06], [-0.32, -0.074], [-0.2, -0.032]]],
  }), acc);
  P.add(rbox(0.036, -0.384, -0.37, -0.102, 0.026, 0.004), MAT.polymer('#141517', 0.85));
  P.add(rbox(0.034, -0.31, -0.2, 0.024, 0.034, 0.004), body); // yanak desteği
  // Ağır düz şarjör
  const mg = magShape(0.024, -0.016, 0.062, 0.175, 0.7, 0.05);
  M.add(sideX(mg.pts, 0.027, 0.003), MAT.polymer(spec.mag, 0.55));
  M.add(sideX(mg.band(0.7 - 0.012, 0.7 - 0.05, 0.05, mg.phiMax - 0.04), 0.0295, 0.001), MAT.polymer(tint(spec.mag, 0.05), 0.5));
  M.add(sideX(mg.band(0.7 + 0.003, 0.7 - 0.065, mg.phiMax - 0.012, mg.phiMax + 0.006, 1), 0.03, 0.002), acc);

  rightGripHand(P, grip, 0.015, [-0.022, -0.032], [0.22, -0.42, -0.3]);
  leftForeHand(P, 0.25, by, 0.026, 0.03, [-0.26, -0.38, 0.0]);
  return { muzzle: [0, by, 0.51], port: [0.02, 0.016, 0.045], magDir: [0, -1, 0.2] };
}

/** Hızlı, entegre susturuculu tüfek: yuvarlak hatlı gövde, uzun susturucu kılıfı. */
function buildFastRifle(spec, { main: P, mag: M }) {
  const by = 0.012;
  const body = MAT.paint(spec.body, 0.42, 0.45);
  const acc = MAT.paint(spec.accent, 0.4, 0.5);
  const accG = MAT.polymer(tint(spec.accent, -0.08), 0.72, true);
  const dk = MAT.metal('#141518', 0.45, 0.7);
  const hole = MAT.hole();

  P.add(sideX([[-0.13, -0.026], [0.11, -0.026], [0.13, -0.012], [0.13, 0.02], [0.116, 0.03], [-0.11, 0.03], [-0.13, 0.02]], 0.036, 0.006, { seg: 3 }), body);
  P.add(sideX([[-0.11, -0.022], [0.1, -0.022], [0.11, -0.014], [-0.1, -0.012]], 0.0375, 0.001), acc); // alt şerit
  rail(P, dk, -0.1, 0.1, 0.03, 0, 0);
  P.add(boxF(0.001, 0.012, 0.045, 0.0181, 0.014, 0.04), hole);
  P.add(cylX(0.0045, 0.012, 0.024, 0.016, 0.075, 12), dk);
  // Uzun susturucu kılıfı (halkalı)
  const s0 = 0.128;
  const s1 = 0.49;
  P.add(latheF([[0.016, s0], [0.022, s0 + 0.008], [0.023, s0 + 0.02], [0.023, s1 - 0.012], [0.021, s1 - 0.003], [0.014, s1], [0.0045, s1], [0.0045, s1 - 0.01]], 28, by), acc);
  for (let i = 0; i < 9; i++) P.add(cylF(0.0236, 0.0236, s0 + 0.04 + i * 0.026, s0 + 0.046 + i * 0.026, by, 0, 28), dk);
  P.add(cylF(0.0238, 0.0238, s0 + 0.02, s0 + 0.03, by, 0, 28), body);
  // Nişangahlar
  P.add(sideX([[-0.09, 0.039], [-0.066, 0.039], [-0.07, 0.053], [-0.086, 0.053]], 0.016, 0.002), dk);
  P.add(sideX([[0.07, 0.039], [0.096, 0.039], [0.092, 0.054], [0.078, 0.054]], 0.01, 0.0015), dk);
  // Kabza, korkuluk, tetik
  const grip = gripShape(-0.08, -0.022, 0.097, 0.34, 0.036, 0.033, { swell: 0.0025 });
  P.add(sideX(grip.pts, 0.029, 0.005, { seg: 3 }), accG);
  guardBand([[-0.06, -0.026], [-0.06, -0.048], [-0.05, -0.053], [0.012, -0.053], [0.018, -0.046], [0.018, -0.026]],
    [[-0.056, -0.026], [-0.056, -0.046], [-0.049, -0.049], [0.01, -0.049], [0.014, -0.044], [0.014, -0.026]], 0.011, body, P);
  trigger(P, dk, -0.022, -0.026);
  // İskelet dipçik (iki kol)
  P.add(cylF(0.012, 0.012, -0.24, -0.128, by - 0.004, 0, 16), dk);
  P.add(sideX([[-0.2, 0.024], [-0.355, 0.026], [-0.362, 0.018], [-0.362, -0.088], [-0.352, -0.094], [-0.33, -0.09], [-0.22, -0.02], [-0.2, -0.016]], 0.03, 0.004, {
    holes: [[[-0.24, 0.012], [-0.335, 0.012], [-0.34, -0.064], [-0.3, -0.056]]],
  }), body);
  P.add(rbox(0.034, -0.372, -0.36, -0.096, 0.028, 0.004), MAT.polymer('#141517', 0.85));
  // Kavisli şarjör
  const mg = magShape(0.03, -0.016, 0.056, 0.18, 0.42, 0.02);
  M.add(sideX(mg.pts, 0.025, 0.003), MAT.polymer(spec.mag, 0.5));
  M.add(sideX(mg.band(0.42 - 0.02, 0.42 - 0.036, 0.06, mg.phiMax - 0.05), 0.0272, 0.0008), acc);
  M.add(sideX(mg.band(0.42 + 0.003, 0.42 - 0.059, mg.phiMax - 0.02, mg.phiMax + 0.006, 1), 0.028, 0.002), MAT.polymer('#141517', 0.7));

  rightGripHand(P, grip, 0.0145, [-0.02, -0.032], [0.22, -0.42, -0.3]);
  leftForeHand(P, 0.215, by, 0.024, 0.024, [-0.26, -0.38, -0.03]);
  return { muzzle: [0, by, s1 + 0.004], port: [0.019, 0.014, 0.04], magDir: [0, -1, 0.22] };
}

/** Bilim-kurgu AR (turuncu vurgulu, holografik nişangahlı). */
function buildSciFiAR(spec, { main: P, mag: M }) {
  const by = 0.012;
  const body = MAT.paint(spec.body, 0.42, 0.5);
  const acc = MAT.paint(spec.accent, 0.45, 0.3);
  const gripM = MAT.polymer(tint(spec.body, -0.04), 0.72, true);
  const dk = MAT.metal('#141518', 0.45, 0.7);
  const hole = MAT.hole();

  P.add(sideX([[-0.132, -0.028], [0.1, -0.028], [0.12, -0.014], [0.12, 0.02], [0.104, 0.03], [-0.04, 0.03], [-0.06, 0.036], [-0.132, 0.036]], 0.036, 0.003), body);
  P.add(sideX([[-0.12, -0.02], [-0.03, -0.02], [-0.016, -0.006], [-0.016, 0.022], [-0.12, 0.022]], 0.0384, 0.0012), acc); // turuncu yan panel
  P.add(sideX([[0.03, -0.022], [0.09, -0.022], [0.104, -0.01], [0.104, 0.004], [0.03, 0.004]], 0.0384, 0.0012), acc);
  rail(P, dk, -0.03, 0.1, 0.03, 0, 0);
  P.add(boxF(0.001, 0.014, 0.04, 0.0182, 0.012, -0.0), hole);
  P.add(sideX([[-0.124, 0.03], [-0.108, 0.03], [-0.108, 0.04], [-0.124, 0.04]], 0.042, 0.002), dk);
  // Holografik nişangah
  const hs = 0.0;
  P.add(sideX([[hs - 0.03, 0.041], [hs + 0.03, 0.041], [hs + 0.03, 0.047], [hs - 0.03, 0.047]], 0.028, 0.002), dk);
  const frame = [[-0.026, 0.045], [0.026, 0.045], [0.03, 0.05], [0.03, 0.078], [0.022, 0.084], [-0.022, 0.084], [-0.03, 0.078], [-0.03, 0.05]];
  P.add(alongF(frame.map(([x, y]) => [x * 0.55, y]), hs + 0.018, hs + 0.026, 0.0015, { holes: [[[-0.0125, 0.05], [0.0125, 0.05], [0.0125, 0.077], [-0.0125, 0.077]]] }), dk);
  P.add(alongF(frame.map(([x, y]) => [x * 0.55, y]), hs - 0.026, hs - 0.016, 0.0015, { holes: [[[-0.0125, 0.05], [0.0125, 0.05], [0.0125, 0.077], [-0.0125, 0.077]]] }), dk);
  P.add(boxF(0.0016, 0.03, 0.04, -0.0153, 0.064, hs), dk);
  P.add(boxF(0.0016, 0.03, 0.04, 0.0153, 0.064, hs), dk);
  P.add(boxF(0.026, 0.026, 0.0006, 0, 0.0635, hs + 0.021), MAT.glass('#7fd9ff'));
  P.add(boxF(0.0015, 0.0015, 0.0006, 0, 0.0635, hs + 0.0205), MAT.glow('#ff5a3c'));
  // Köşeli el kundağı + havalandırma
  P.add(alongF(octSection(0.023, 0.026, 0.01, by - 0.002), 0.12, 0.3, 0.003), body);
  P.add(alongF([[-0.006, by + 0.022], [0.006, by + 0.022], [0.006, by + 0.0262], [-0.006, by + 0.0262]], 0.13, 0.29, 0.001), acc);
  for (let i = 0; i < 5; i++) for (const s of [-1, 1]) P.add(rbox(0.001, 0.14 + i * 0.03, 0.158 + i * 0.03, by - 0.01, by + 0.008, 0.003, s * 0.0232, 0.0004), hole);
  P.add(cylF(0.0095, 0.0095, 0.3, 0.38, by, 0, 18), MAT.blued());
  // Kompansatör
  P.add(sideX([[0.38, by - 0.012], [0.418, by - 0.012], [0.422, by - 0.006], [0.422, by + 0.01], [0.414, by + 0.014], [0.38, by + 0.014]], 0.024, 0.0025), dk);
  for (let i = 0; i < 3; i++) P.add(boxF(0.012, 0.002, 0.006, 0, by + 0.0145, 0.388 + i * 0.01), hole);
  P.add(cylF(0.0045, 0.0045, 0.421, 0.423, by, 0, 12), hole);
  // Kabza, korkuluk, tetik
  const grip = gripShape(-0.08, -0.024, 0.098, 0.36, 0.036, 0.034, { swell: 0.003 });
  P.add(sideX(grip.pts, 0.029, 0.005, { seg: 3 }), gripM);
  guardBand([[-0.06, -0.028], [-0.058, -0.05], [-0.05, -0.054], [0.016, -0.054], [0.02, -0.046], [0.02, -0.028]],
    [[-0.056, -0.028], [-0.054, -0.047], [-0.048, -0.05], [0.014, -0.05], [0.016, -0.044], [0.016, -0.028]], 0.012, body, P);
  trigger(P, dk, -0.022, -0.028);
  // Sabit köşeli dipçik
  P.add(sideX([[-0.13, 0.03], [-0.35, 0.03], [-0.362, 0.02], [-0.362, -0.09], [-0.35, -0.098], [-0.3, -0.098], [-0.24, -0.05], [-0.16, -0.03], [-0.13, -0.028]], 0.032, 0.004, {
    holes: [[[-0.18, 0.016], [-0.32, 0.016], [-0.33, -0.05], [-0.25, -0.036], [-0.18, -0.014]]],
  }), body);
  P.add(rbox(0.036, -0.374, -0.36, -0.1, 0.032, 0.004), acc);
  // Düz şarjör (turuncu taban)
  const mg = magShape(0.032, -0.018, 0.052, 0.14, Infinity, 0.12);
  M.add(sideX(mg.pts, 0.024, 0.003), MAT.paint(spec.mag, 0.5, 0.3));
  M.add(sideX(mg.band(50 + 0.003, 50 - 0.055, mg.phiMax - 0.0003, mg.phiMax + 0.0002, 1), 0.027, 0.002), acc);
  M.add(sideX(mg.band(50 - 0.014, 50 - 0.024, 0.0006, mg.phiMax - 0.0006, 1), 0.026, 0.0008), dk);

  rightGripHand(P, grip, 0.0145, [-0.02, -0.034], [0.22, -0.42, -0.3]);
  leftForeHand(P, 0.215, by - 0.002, 0.024, 0.027, [-0.26, -0.38, -0.03]);
  return { muzzle: [0, by, 0.428], port: [0.019, 0.012, 0.0], magDir: [0, -0.99, 0.12] };
}

/** Bilim-kurgu SMG: kompakt kutu gövde, kalın ön kılıf, tel dipçik. */
function buildSciFiSMG(spec, { main: P, mag: M }) {
  const by = 0.012;
  const body = MAT.paint(spec.body, 0.42, 0.5);
  const acc = MAT.paint(spec.accent, 0.38, 0.6);
  const gripM = MAT.polymer(tint(spec.body, -0.04), 0.72, true);
  const dk = MAT.metal('#141518', 0.45, 0.7);
  const hole = MAT.hole();

  P.add(sideX([[-0.11, -0.03], [0.1, -0.03], [0.1, 0.03], [0.09, 0.036], [-0.1, 0.036], [-0.11, 0.028]], 0.036, 0.003), body);
  P.add(sideX([[-0.1, -0.024], [0.0, -0.024], [0.008, -0.016], [0.008, 0.004], [-0.1, 0.004]], 0.0384, 0.0012), acc);
  rail(P, dk, -0.09, 0.09, 0.036, 0, 0);
  P.add(boxF(0.001, 0.013, 0.04, 0.0182, 0.016, 0.03), hole);
  P.add(sideX([[-0.124, 0.012], [-0.108, 0.012], [-0.108, 0.026], [-0.124, 0.026]], 0.03, 0.002), dk);
  P.add(cylX(0.005, 0.012, -0.024, 0.024, -0.05, 12), dk);
  // Ön kılıf (havalandırmalı), namlu
  P.add(alongF(octSection(0.022, 0.027, 0.009, by - 0.003), 0.1, 0.2, 0.004), acc);
  for (let i = 0; i < 4; i++) for (const s of [-1, 1]) P.add(rbox(0.001, 0.112 + i * 0.02, 0.124 + i * 0.02, by - 0.008, by + 0.012, 0.003, s * 0.0222, 0.0004), hole);
  P.add(cylF(0.009, 0.009, 0.2, 0.232, by, 0, 16), MAT.blued());
  P.add(latheF([[0.0045, 0.218], [0.0115, 0.219], [0.0115, 0.232], [0.0045, 0.232]], 16, by), dk);
  // Nişangahlar
  P.add(sideX([[-0.084, 0.045], [-0.066, 0.045], [-0.07, 0.058], [-0.08, 0.058]], 0.016, 0.0015), dk);
  P.add(sideX([[0.07, 0.045], [0.088, 0.045], [0.085, 0.058], [0.074, 0.058]], 0.01, 0.0015), dk);
  // Kabza, korkuluk, tetik
  const grip = gripShape(-0.072, -0.026, 0.095, 0.3, 0.036, 0.034, { swell: 0.003 });
  P.add(sideX(grip.pts, 0.029, 0.005, { seg: 3 }), gripM);
  guardBand([[-0.052, -0.03], [-0.052, -0.052], [-0.044, -0.056], [0.004, -0.056], [0.008, -0.05], [0.008, -0.03]],
    [[-0.048, -0.03], [-0.048, -0.049], [-0.042, -0.052], [0.002, -0.052], [0.004, -0.048], [0.004, -0.03]], 0.012, body, P);
  trigger(P, dk, -0.016, -0.03);
  // Tel dipçik
  for (const s of [-1, 1]) P.add(cylF(0.0042, 0.0042, -0.31, -0.105, 0.0, s * 0.014, 10), dk);
  for (const s of [-1, 1]) P.add(cylF(0.0042, 0.0042, -0.3, -0.105, -0.03, s * 0.014, 10), dk);
  P.add(rbox(0.04, -0.322, -0.306, -0.07, 0.016, 0.005), MAT.polymer('#141517', 0.85));
  // Düz, öne eğik şarjör (kabzanın önünde)
  const mg = magShape(0.016, -0.022, 0.034, 0.16, Infinity, 0.18);
  M.add(sideX(mg.pts, 0.022, 0.0025), MAT.paint(spec.mag, 0.5, 0.3));
  M.add(sideX(mg.band(50 + 0.003, 50 - 0.037, mg.phiMax - 0.0003, mg.phiMax + 0.0002, 1), 0.025, 0.002), acc);

  rightGripHand(P, grip, 0.0145, [-0.014, -0.036], [0.22, -0.42, -0.28]);
  leftForeHand(P, 0.16, by - 0.003, 0.023, 0.028, [-0.26, -0.38, -0.08]);
  return { muzzle: [0, by, 0.236], port: [0.019, 0.016, 0.03], magDir: [0, -0.985, 0.18] };
}

/** Çizgi film AR: tombul, büyük pahlı, parlak mavi vurgulu (taşıma kulplu). */
function buildToyAR(spec, { main: P, mag: M }) {
  const by = 0.012;
  const body = MAT.paint(tint(spec.body, 0.06), 0.5, 0.2);
  const blue = MAT.paint(tint(spec.accent, 0.02, 0.05), 0.45, 0.1);
  const dk = MAT.paint('#1d2024', 0.5, 0.2);
  const hole = MAT.hole();

  P.add(sideX([[-0.13, -0.03], [0.11, -0.03], [0.118, -0.022], [0.118, 0.026], [0.11, 0.034], [-0.122, 0.034], [-0.13, 0.026]], 0.04, 0.008, { seg: 3 }), body);
  // Taşıma kulpu
  P.add(sideX([[-0.1, 0.03], [0.06, 0.03], [0.06, 0.042], [0.04, 0.066], [-0.084, 0.066], [-0.1, 0.05]], 0.022, 0.006, { seg: 3, holes: [[[-0.07, 0.04], [0.03, 0.04], [0.022, 0.054], [-0.062, 0.054]]] }), body);
  P.add(sideX([[-0.1, 0.064], [-0.08, 0.064], [-0.082, 0.072], [-0.098, 0.072]], 0.012, 0.002), dk);
  P.add(boxF(0.001, 0.016, 0.05, 0.0202, 0.012, 0.02), hole);
  P.add(cylX(0.007, 0.012, 0.026, 0.02, 0.07, 14), dk);
  // Yuvarlak mavi el kundağı
  P.add(alongF(rrect(-0.028, by - 0.03, 0.028, by + 0.028, 0.016, 4), 0.118, 0.31, 0.007, { seg: 3 }), blue);
  for (let i = 0; i < 4; i++) P.add(alongF(rrect(-0.0292, by - 0.012, 0.0292, by + 0.012, 0.006, 2), 0.148 + i * 0.038, 0.158 + i * 0.038, 0.002), dk);
  P.add(cylF(0.011, 0.011, 0.31, 0.4, by, 0, 18), dk);
  P.add(latheF([[0.006, 0.4], [0.016, 0.402], [0.017, 0.41], [0.017, 0.438], [0.014, 0.442], [0.007, 0.442], [0.007, 0.436]], 20, by), dk);
  // Arpacık
  P.add(sideX([[0.36, by + 0.008], [0.385, by + 0.008], [0.38, by + 0.044], [0.366, by + 0.044]], 0.012, 0.003), dk);
  // Kabza, korkuluk, tetik
  const grip = gripShape(-0.082, -0.026, 0.096, 0.3, 0.042, 0.04);
  P.add(sideX(grip.pts, 0.032, 0.008, { seg: 3 }), dk);
  guardBand([[-0.062, -0.03], [-0.062, -0.054], [-0.052, -0.06], [0.014, -0.06], [0.02, -0.052], [0.02, -0.03]],
    [[-0.056, -0.03], [-0.056, -0.05], [-0.05, -0.054], [0.012, -0.054], [0.014, -0.048], [0.014, -0.03]], 0.014, body, P, 0.0025);
  trigger(P, dk, -0.024, -0.03);
  // Tombul mavi dipçik
  P.add(sideX([[-0.128, 0.026], [-0.35, 0.03], [-0.362, 0.018], [-0.362, -0.096], [-0.348, -0.106], [-0.31, -0.104], [-0.2, -0.05], [-0.128, -0.03]], 0.04, 0.01, { seg: 3 }), blue);
  P.add(rbox(0.042, -0.374, -0.36, -0.106, 0.03, 0.006), dk);
  // Büyük şarjör
  const mg = magShape(0.03, -0.02, 0.06, 0.17, 0.55, 0.04);
  M.add(sideX(mg.pts, 0.03, 0.006, { seg: 3 }), MAT.paint(tint(spec.mag, 0.04), 0.5, 0.2));
  M.add(sideX(mg.band(0.55 + 0.004, 0.55 - 0.064, mg.phiMax - 0.018, mg.phiMax + 0.008, 1), 0.034, 0.004), blue);

  rightGripHand(P, grip, 0.016, [-0.022, -0.036], [0.22, -0.42, -0.3]);
  leftForeHand(P, 0.225, by, 0.028, 0.03, [-0.26, -0.38, -0.02]);
  return { muzzle: [0, by, 0.446], port: [0.021, 0.014, 0.02], magDir: [0, -1, 0.2] };
}

const BUILDERS = {
  ak47: buildAK,
  m4a4: buildM4,
  mp9: buildMP9,
  usps: buildUSPS,
  val_rifle_heavy: buildHeavyRifle,
  val_rifle_fast: buildFastRifle,
  val_pistol: buildValPistol,
  apex_ar: buildSciFiAR,
  apex_smg: buildSciFiSMG,
  apex_pistol: buildApexPistol,
  fn_ar: buildToyAR,
  fn_pistol: buildFnPistol,
};
const BY_KIND = { ak: buildAK, rifle: buildM4, smg: buildMP9, pistol: buildUSPS };

function countTris(obj) {
  let t = 0;
  obj.traverse((o) => {
    if (o.isMesh) t += o.geometry.index ? o.geometry.index.count / 3 : o.geometry.attributes.position.count / 3;
  });
  return Math.round(t);
}

/**
 * Silah modelini üretir. Dönen grubun userData sözleşmesi (viewmodel.js kullanır):
 * { muzzle, port, mag, slide, rest, restRy, tris }
 */
export function buildGun(spec) {
  const build = BUILDERS[spec.variant] || BY_KIND[spec.kind] || buildM4;
  const parts = { main: new Parts(), mag: new Parts(), slide: new Parts() };
  const info = build(spec, parts);
  const g = new THREE.Group();
  parts.main.into(g);
  let mag = null;
  let slide = null;
  if (!parts.mag.empty) {
    mag = parts.mag.into(new THREE.Group());
    g.add(mag);
    const d = info.magDir || [0, -1, 0];
    mag.userData = { x0: 0, y0: 0, z0: 0, dir: P3(d).normalize() };
  }
  if (!parts.slide.empty) {
    slide = parts.slide.into(new THREE.Group());
    g.add(slide);
    slide.userData.z0 = 0;
  }
  const muzzle = new THREE.Object3D();
  muzzle.position.copy(P3(info.muzzle));
  g.add(muzzle);
  const port = new THREE.Object3D();
  port.position.copy(P3(info.port));
  g.add(port);
  const pistol = spec.kind === 'pistol';
  g.userData = {
    muzzle,
    port,
    mag,
    slide,
    // Silah sağ altta; namlu hafif içe dönük, böylece sol yüzü görünür
    rest: pistol ? new THREE.Vector3(0.095, -0.104, -0.37) : new THREE.Vector3(0.17, -0.175, -0.4),
    restRy: pistol ? 0.15 : 0.14,
    tris: 0,
  };
  g.userData.tris = countTris(g);
  return g;
}

/** Kovan geometrisi (pirinç, boyunlu). */
export function makeCasingGeometry() {
  const g = new THREE.LatheGeometry(
    [[0.0, -0.011], [0.0047, -0.011], [0.0047, -0.0095], [0.0042, -0.009], [0.0046, -0.0085], [0.0046, 0.006], [0.0033, 0.0085], [0.0032, 0.011], [0.0, 0.011]].map(([r, y]) => new THREE.Vector2(r, y)),
    8,
  );
  g.rotateZ(PI / 2);
  return g;
}

export { MAT as GUN_MATERIALS };
