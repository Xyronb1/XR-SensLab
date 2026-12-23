// XR SensLab arayüzü: menüler, test akışı kartları, sonuç ve geçmiş ekranları.
import { sfx } from './audio.js';
import { GAMES, GAME_ORDER, convertSens, formatSens, roundSens, validateSens, visualVfov, countsPer360, degPerCount } from './games.js';
import { LENGTHS, SCENARIO_META, ALL_MODES, GAME_TRAINING, WEAPON_MODES, PISTOL_MODES, GAME_WEIGHTS, scenariosByWeight, buildPlan, estimateDuration, countRuns } from './protocol.js';
import { WEAPONS, GAME_WEAPONS, GAME_PISTOLS } from './weapons.js';
import { buildInsights } from './analysis.js';
import { loadSettings, saveSettings, loadHistory, addHistory, deleteHistory } from './store.js';
import { drawChart } from './charts.js';
import { fmtTime, mean } from './util.js';

// ---------------------------------------------------------------- durum
// Nişangah için hazır renkler (oyunlarda en çok kullanılan, her zeminde seçilen tonlar)
const XH_COLORS = [
  ['Yeşil', '#00ff00'], ['Turkuaz', '#00ffd0'], ['Camgöbeği', '#00e5ff'], ['Sarı', '#ffff00'],
  ['Pembe', '#ff4fd8'], ['Kırmızı', '#ff2b2b'], ['Turuncu', '#ff9a1f'], ['Mor', '#a66bff'],
  ['Beyaz', '#ffffff'], ['Açık mavi', '#7fb8ff'],
];
// Hızlı testin hata payı: değerler simülasyon doğrulamasından (npm run validate).
const QUICK_NOTE = 'Koşular kısa olduğu için sonuç bir ilk tahmindir. Simülasyonda önerilen sens gerçek en iyiden tipik olarak ~%14 saptı (Uzun testte ~%6). Aralık genişse ya da öneri mevcut sensinden çok uzaksa kararını Orta testle ver.';
let settings = loadSettings();
// 3D motor menüde gerekmez: menü çizildikten sonra arka planda yüklenir (bkz. loadPlay).
let engine = null;
let play = null;
let session = null;
let currentView = 'home';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const view = $('#view');
const app = $('#app');
const hud = $('#hud');
const stage = $('#stage');
const stageCard = $('#stageCard');

// ---------------------------------------------------------------- ayarları motora uygula
function applySettings() {
  const g = GAMES[settings.game];
  document.documentElement.style.setProperty('--game', g.accent);
  renderProfileChip();
  sfx.volume = Number(settings.volume);
  if (!engine) return;
  engine.setView({ vfov: visualVfov(settings), stretch: settings.game === 'cs2' && settings.cs2Stretch });
  engine.setCrosshair(settings.crosshair);
  engine.targetColor = settings.targetColor;
  engine.showFps = settings.showFps;
  engine.setWeaponVisible(settings.showWeapon !== false);
}

let saveTimer = null;
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveSettings(settings);
    applySettings();
  }, 150);
  renderProfileChip();
}

function currentSens() {
  return Number(settings.sens[settings.game]);
}
function currentSensY() {
  return settings.game === 'fortnite' ? Number(settings.sensY.fortnite) || currentSens() : currentSens();
}

function toast(msg, bad = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = bad ? 'bad' : '';
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add('hidden'), 3200);
}

function renderProfileChip() {
  const g = GAMES[settings.game];
  const s = formatSens(settings.game, currentSens());
  $('#profileChip').innerHTML = `<span class="g">${esc(g.name.toUpperCase())}</span><b>${esc(s)}${settings.game === 'fortnite' ? ` <span style="color:var(--muted);font-size:12px">Y ${esc(formatSens('fortnite', currentSensY()))}</span>` : ''}</b>`;
  const rs = $('#rawStatus');
  if (engine?.rawInput === true) {
    rs.className = 'raw-status ok';
    rs.innerHTML = '<span class="dot"></span>Ham giriş aktif: Windows ivmesi ve imleç hızı devre dışı.';
  } else if (engine?.rawInput === false) {
    rs.className = 'raw-status bad';
    rs.innerHTML = '<span class="dot"></span>Ham giriş desteklenmedi. Windows "İşaretçi hassasiyetini artır" kapalı ve imleç hızı 6/11 olmalı.';
  } else {
    rs.className = 'raw-status';
    rs.innerHTML = '<span class="dot"></span>Ham giriş ilk testte kontrol edilecek.';
  }
}

// ---------------------------------------------------------------- oyun motoru
/** Motoru ve test kodunu (three.js dahil) bir kez yükler. */
function loadPlay() {
  play ??= Promise.all([import('./engine.js'), import('./session.js')]).then(([e, s]) => {
    engine = new e.Engine($('#gl'), $('#xh'), $('#indicator'));
    engine.onHudTick = onHudTick;
    engine.onFlash = onFlash;
    engine.onLockChange = (locked) => {
      if (!locked && session) session.onLockLost();
    };
    applySettings();
    return s;
  }).catch((err) => {
    play = null; // bir sonraki denemede yeniden yüklensin
    throw err;
  });
  return play;
}

// ---------------------------------------------------------------- navigasyon
function go(name, arg) {
  currentView = name;
  $$('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === name || (name === 'results' && b.dataset.view === 'history')));
  view.scrollTop = 0;
  const fn = VIEWS[name];
  view.innerHTML = '';
  const wrap = document.createElement('div');
  wrap.className = 'view-enter';
  // Animasyon bitince sınıf kalkar: aynı ekran içi güncellemeler tekrar oynatmaz
  setTimeout(() => wrap.classList.remove('view-enter'), 700);
  fn(wrap, arg);
  view.appendChild(wrap);
}

$$('.nav-btn').forEach((b) => b.addEventListener('click', () => go(b.dataset.view)));
$('#btnFullscreen').addEventListener('click', () => window.xr?.toggleFullscreen());
$('#btnQuit').addEventListener('click', () => window.xr?.quit());

// ---------------------------------------------------------------- ANA SAYFA
function viewHome(root) {
  const g = GAMES[settings.game];
  const hist = loadHistory();
  const last = hist.find((h) => h.game === settings.game && h.res?.ok);
  const d = degPerCount(settings.game, currentSens(), currentSensY());
  const others = GAME_ORDER.filter((x) => x !== settings.game);
  root.innerHTML = `
    <h1 class="title">Ana Sayfa</h1>
    <p class="subtitle">Tahmin yok: XR SensLab seni farklı senslerde kör olarak test eder, flick'lerdeki overshoot/undershoot'u, takipteki gecikmeni ve performans eğrini ölçer, oyununun hassasiyet formülüyle sana en iyi oturan değeri hesaplar.</p>
    <div class="hero">
      <div class="card hero-main hl">
        <div class="kicker">${esc(g.name)}</div>
        <h2>Sana en iyi oturan <span>sensi</span> bul.</h2>
        <p>${esc(durationText())} Her sens kör denenir; ısınma ve yorulma hesaptan ayıklanır, sonuç belirsizliğiyle birlikte verilir.</p>
        <div class="row">
          <button class="btn btn-primary btn-lg" id="hStart">Sens Bulmaya Başla</button>
          <button class="btn btn-secondary" id="hSettings">Oyun / Sens Ayarla</button>
        </div>
      </div>
      <div class="card">
        <div class="stat-label">Mevcut sensin</div>
        <div class="stat-big" style="margin:10px 0 14px">${esc(formatSens(settings.game, currentSens()))}</div>
        <div class="kv"><span>Oyun</span><b>${esc(g.name)}</b></div>
        <div class="kv"><span>Derece / count</span><b>${d.x.toFixed(5)}°</b></div>
        <div class="kv"><span>360° için gereken count</span><b>${Math.round(countsPer360(settings.game, currentSens())).toLocaleString('tr-TR')}</b></div>
        ${others.map((o) => `<div class="kv"><span>${esc(GAMES[o].name)} karşılığı</span><b>${esc(formatSens(o, convertSens(settings.game, currentSens(), o)))}</b></div>`).join('')}
      </div>
    </div>
    ${last ? `
      <h2 class="sec">Son sonucun</h2>
      <div class="card choice" id="hLast" style="display:flex;align-items:center;justify-content:space-between;gap:20px">
        <div><div class="stat-label">${new Date(last.date).toLocaleString('tr-TR')} · ${esc(LENGTHS[last.lengthId]?.name || '')} test</div>
        <div style="font-size:22px;font-weight:800;margin-top:6px">${esc(formatSens(last.game, last.baseSens))} → <span style="color:var(--accent)">${esc(formatSens(last.game, last.rec))}</span></div></div>
        <span class="badge ${last.res.confidence}">${confLabel(last.res.confidence)}</span>
      </div>` : ''}
    <h2 class="sec">Nasıl çalışır?</h2>
    <div class="grid g3">
      <div class="card"><div class="step-num">1</div><h3>Kör tarama</h3><p>Mevcut sensinin %64'ü ile %157'si arasında 5 sens karışık sırayla denenir. Hangisinin hangisi olduğunu bilmezsin, önyargı karışmaz.</p></div>
      <div class="card"><div class="step-num">2</div><h3>Uyarlanır tarama</h3><p>Her bloktan sonra eğrin yeniden hesaplanır ve sıradaki sens, sonucu en çok netleştirecek yerden seçilir.</p></div>
      <div class="card"><div class="step-num">3</div><h3>Karar</h3><p>Sonuç yeterince netleşince Kısa, Orta ve Uzun test erken biter. Beklenen kazancı yüzde olarak görürsün; fark önemsizse sensini değiştirme der.</p></div>
    </div>
    <h2 class="sec">Ölçülen şeyler</h2>
    <div class="grid g4">
      <div class="card"><h3>İlk hamle oranı</h3><p>Flick'in ilk balistik hareketi hedefin yüzde kaçına gidiyor? %100 üstü = overshoot, altı = undershoot.</p></div>
      <div class="card"><h3>Takip gecikmesi</h3><p>Hareketli hedefin kaç ms önünde/gerisinde kalıyorsun ve hızına ne kadar yetişiyorsun.</p></div>
      <div class="card"><h3>Fitts throughput</h3><p>Mesafe ve hedef boyutuna göre normalize edilmiş, ISO 9241-9 standardındaki hız-isabet ölçüsü.</p></div>
      <div class="card"><h3>Spray transfer</h3><p>Basılı tarama sırasında hedefler arası geçiş süresi ve geçişlerdeki taşma.</p></div>
    </div>`;
  $('#hStart', root).addEventListener('click', () => go('find'));
  $('#hSettings', root).addEventListener('click', () => go('settings'));
  $('#hLast', root)?.addEventListener('click', () => go('results', last));
}

function durationText() {
  const mins = Object.values(LENGTHS).map((L) => `${L.name} ~${Math.round(estimateDuration(buildPlan(settings.game, L.id, 1)) / 60)} dk`);
  return `${mins.join(', ')}.`;
}

function confLabel(c) {
  return c === 'high' ? 'Yüksek güven' : c === 'medium' ? 'Orta güven' : 'Düşük güven';
}

// ---------------------------------------------------------------- SENS BUL (kurulum)
function viewFind(root) {
  const g = GAMES[settings.game];
  const w = GAME_WEIGHTS[settings.game];
  const order = scenariosByWeight(settings.game);
  let sel = settings.lastLength in LENGTHS ? settings.lastLength : 'medium';

  const render = () => {
    const L = LENGTHS[sel];
    const plans = Object.fromEntries(Object.keys(LENGTHS).map((k) => [k, buildPlan(settings.game, k, 1)]));
    const used = new Set(order.slice(0, Math.max(L.sweep.k, L.adapt.k)));
    root.innerHTML = `
      <h1 class="title">Sens Bul</h1>
      <p class="subtitle">Test süresini seç. Testin tamamı <b>${esc(g.name)}</b> hassasiyet formülüyle (${g.yaw}°/count × sens) birebir yapılır; bulunan sens oyunda aynı hissi verir. DPI sorulmaz çünkü uygulama ham mouse hareketini doğrudan okur: sadece testi oyunda kullandığın DPI ile yap.</p>
      <div class="grid g4">
        ${Object.values(LENGTHS).map((len) => `
          <div class="card choice ${len.id === sel ? 'selected' : ''}" data-len="${len.id}">
            <div class="kicker">${esc(len.name)}</div>
            <div class="big">${Math.round(estimateDuration(plans[len.id]) / 60)} dk</div>
            <p>${esc(len.desc)}</p>
            <div class="chips">
              <span class="chip">${len.settle ? 'en fazla ' : ''}${countRuns(plans[len.id])} koşu</span>
              <span class="chip">${len.sweep.mults.length} + ${len.adapt.n} sens bloğu</span>
              <span class="chip">${len.sweep.k} senaryo</span>
            </div>
          </div>`).join('')}
      </div>
      <div class="grid g2" style="margin-top:16px">
        <div class="card">
          <div class="kicker">${esc(g.name)} senaryo ağırlıkları</div>
          ${order.map((s) => `<div class="wbar ${used.has(s) ? '' : 'off'}"><span>${esc(SCENARIO_META[s].name)}</span><div class="bar"><i style="width:${(w[s] / w[order[0]]) * 100}%"></i></div><span class="pct">${Math.round(w[s] * 100)}%</span></div>`).join('')}
          <p class="note" style="margin-top:10px">Soluk olanlar bu sürede teste girmez. Ağırlıklar ${esc(g.short)}'nin çatışma yapısını yansıtır.</p>
        </div>
        <div class="card">
          <div class="kicker">Başlamadan önce</div>
          <div class="kv"><span>Test edilecek sens</span><b>${esc(formatSens(settings.game, currentSens()))}${settings.game === 'fortnite' ? ' / Y ' + esc(formatSens('fortnite', currentSensY())) : ''}</b></div>
          <div class="kv"><span>Görüş alanı (FOV)</span><b>${settings.fovOverride ? settings.fovOverrideValue + '° (özel)' : esc(g.short) + ' ile aynı'}</b></div>
          <div class="kv"><span>Ham giriş (raw input)</span><b>${engine?.rawInput === false ? 'Desteklenmedi' : 'Kullanılacak'}</b></div>
          <ul class="note" style="padding-left:18px;margin:12px 0 0">
            <li>Oyunda kullandığın DPI ve mouse pad ile, oyundaki oturuşunla test et.</li>
            <li>Ekran ölçeklendirmesi sonucu etkilemez; uygulama her zaman fiziksel pikselle çalışır.</li>
            <li>ESC ile istediğin an duraklatabilirsin; yarım kalan koşu baştan tekrarlanır.</li>
            <li>Molaları atlama: yorgunluk sonucu bozar (hesaptan ayıklansa da).</li>
          </ul>
        </div>
      </div>
      <div class="row" style="margin-top:22px">
        <button class="btn btn-primary btn-lg" id="fStart">${esc(LENGTHS[sel].name)} testi başlat</button>
        <button class="btn btn-secondary" id="fSettings">Sensi değiştir</button>
      </div>
      ${L.quick ? `<div class="card warn-card" style="margin-top:16px"><b>Hızlı test hakkında:</b> ${esc(QUICK_NOTE)}</div>` : ''}`;
    $$('[data-len]', root).forEach((c) => c.addEventListener('click', () => {
      sel = c.dataset.len;
      settings.lastLength = sel;
      persist();
      render();
    }));
    $('#fStart', root).addEventListener('click', () => startTest(sel));
    $('#fSettings', root).addEventListener('click', () => go('settings'));
  };
  render();
}

// ---------------------------------------------------------------- ANTRENMAN
const trainState = { sel: null, dur: 60, weapon: {} };

function viewTrain(root) {
  const game = settings.game;
  const recs = GAME_TRAINING[game];
  const others = Object.keys(ALL_MODES).filter((id) => !recs.includes(id));
  if (!trainState.sel || !ALL_MODES[trainState.sel]) trainState.sel = recs[0];
  let useCustom = false;
  let custom = currentSens();
  const card = (id, rec) => {
    const m = ALL_MODES[id];
    return `
      <div class="card choice ${id === trainState.sel ? 'selected' : ''}" data-scn="${id}">
        <div class="kicker">${esc(m.tag)}${rec ? ' · <span class="rec-tag">ÖNERİLEN</span>' : ''}${SCENARIO_META[id] ? ' · test senaryosu' : ''}</div>
        <h3>${esc(m.name)}</h3>
        <p>${esc(m.desc)}</p>
      </div>`;
  };
  const render = () => {
    const sel = trainState.sel;
    const isPistol = PISTOL_MODES.has(sel);
    const weapons = (isPistol ? GAME_PISTOLS : GAME_WEAPONS)[game];
    const wKey = `${game}:${isPistol ? 'pistol' : 'rifle'}`;
    const wsel = weapons.includes(trainState.weapon[wKey]) ? trainState.weapon[wKey] : weapons[0];
    trainState.weapon[wKey] = wsel;
    const showW = WEAPON_MODES.has(sel);
    root.innerHTML = `
      <h1 class="title">Antrenman</h1>
      <p class="subtitle">Sens bulma testine dahil edilmez; yeni sensine alışmak ve zayıf yanını çalışmak için. Önerilenler <b>${esc(GAMES[game].name)}</b> için seçildi (oyunu Ayarlar'dan değiştirebilirsin).</p>
      <div class="kicker" style="margin:4px 0 10px">Oyununa önerilen</div>
      <div class="grid g3">${recs.map((id) => card(id, true)).join('')}</div>
      <div class="kicker" style="margin:22px 0 10px">Diğer modlar</div>
      <div class="grid g3">${others.map((id) => card(id, false)).join('')}</div>
      <div class="grid g2" style="margin-top:18px">
        <div class="card">
          <div class="field"><label>Süre</label>
            <div class="row">${[30, 60, 90, 120].map((d) => `<button class="btn btn-sm ${d === trainState.dur ? 'btn-primary' : 'btn-secondary'}" data-dur="${d}">${d} sn</button>`).join('')}</div>
          </div>
          ${showW ? `<div class="field"><label>${isPistol ? 'Tabanca' : 'Silah (tepme deseni)'}</label>
            <div class="row">${weapons.map((w) => `<button class="btn btn-sm ${w === wsel ? 'btn-primary' : 'btn-secondary'}" data-wpn="${w}">${esc(WEAPONS[w].name)}</button>`).join('')}</div>
            <p class="note" style="margin-top:6px">${esc(WEAPONS[wsel].desc)} ${isPistol ? `Hasar: kafa ${WEAPONS[wsel].dmg.head}, gövde ${WEAPONS[wsel].dmg.body} (100 HP, zırhsız). ` : 'Desenler oyundakinin birebir kopyası değil; yön ve şiddet olarak benzer. '}Değerler yaklaşık; 3D modeller uygulamaya özel çizildi, oyun dosyası değil.</p></div>` : ''}
          <label class="toggle"><div class="t-text"><b>Farklı bir sensle oyna</b><span>Kapalıyken ayarlardaki mevcut sensin kullanılır.</span></div><span class="switch"><input type="checkbox" id="tCustom" ${useCustom ? 'checked' : ''}><i></i></span></label>
          <div class="field ${useCustom ? '' : 'hidden'}" style="margin-top:12px"><label>${esc(GAMES[game].short)} sens</label><input class="input" id="tSens" value="${esc(custom)}" inputmode="decimal"><div class="err-text" id="tErr"></div></div>
        </div>
        <div class="card" style="display:flex;flex-direction:column;justify-content:center;gap:14px">
          <div class="stat-label">Seçili</div>
          <div style="font-size:24px;font-weight:800">${esc(ALL_MODES[sel].name)}${showW ? ` <span class="note">· ${esc(WEAPONS[wsel].name)}</span>` : ''}</div>
          <p class="note">${esc(ALL_MODES[sel].howto)}</p>
          <button class="btn btn-primary btn-lg" id="tStart">Oyna</button>
        </div>
      </div>`;
    $$('[data-scn]', root).forEach((c) => c.addEventListener('click', () => {
      trainState.sel = c.dataset.scn;
      render();
    }));
    $$('[data-dur]', root).forEach((b) => b.addEventListener('click', () => {
      trainState.dur = Number(b.dataset.dur);
      render();
    }));
    $$('[data-wpn]', root).forEach((b) => b.addEventListener('click', () => {
      trainState.weapon[wKey] = b.dataset.wpn;
      render();
    }));
    $('#tCustom', root).addEventListener('change', (e) => {
      useCustom = e.target.checked;
      render();
    });
    $('#tSens', root)?.addEventListener('input', (e) => {
      custom = e.target.value.replace(',', '.');
    });
    $('#tStart', root).addEventListener('click', () => {
      let sx = currentSens();
      let sy = currentSensY();
      if (useCustom) {
        const err = validateSens(game, custom);
        if (err) {
          $('#tErr', root).textContent = err;
          return;
        }
        sy = (Number(custom) / sx) * sy;
        sx = Number(custom);
      }
      const d = degPerCount(game, sx, sy);
      startTraining(sel, trainState.dur, d.x, d.y, showW ? wsel : null);
    });
  };
  render();
}

// ---------------------------------------------------------------- GEÇMİŞ
function viewHistory(root) {
  const hist = loadHistory();
  if (!hist.length) {
    root.innerHTML = `<h1 class="title">Geçmiş</h1><div class="card empty"><h3>Henüz test yok</h3><p>İlk testini tamamladığında sonuçların burada listelenir.</p><div style="margin-top:18px"><button class="btn btn-primary" id="hgo">Sens Bul</button></div></div>`;
    $('#hgo', root).addEventListener('click', () => go('find'));
    return;
  }
  root.innerHTML = `
    <h1 class="title">Geçmiş</h1>
    <p class="subtitle">Tüm test sonuçların. Ayrıntı için satıra tıkla.</p>
    <div class="card" style="padding:8px 8px">
      <table class="tbl">
        <thead><tr><th>Tarih</th><th>Oyun</th><th>Test</th><th>Mevcut</th><th>Önerilen</th><th>Değişim</th><th>Güven</th><th></th></tr></thead>
        <tbody>
          ${hist.map((h) => `
            <tr class="clickable" data-id="${esc(h.id)}">
              <td>${new Date(h.date).toLocaleString('tr-TR')}</td>
              <td>${esc(GAMES[h.game]?.name || h.game)}</td>
              <td>${esc(LENGTHS[h.lengthId]?.name || '')}${h.early ? ' (erken bitti)' : ''}</td>
              <td>${esc(formatSens(h.game, h.baseSens))}</td>
              <td style="color:var(--accent);font-weight:700">${h.res?.ok ? esc(formatSens(h.game, h.rec)) : '—'}</td>
              <td>${!h.res?.ok ? '—' : h.res.keep && h.res.curve ? 'gerek yok' : pctChange(h.rec / h.baseSens)}</td>
              <td>${h.res?.ok ? `<span class="badge ${h.res.confidence}">${confLabel(h.res.confidence)}</span>` : '<span class="badge low">Analiz yok</span>'}</td>
              <td style="text-align:right"><button class="btn btn-sm btn-danger" data-del="${esc(h.id)}">Sil</button></td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>`;
  $$('tr[data-id]', root).forEach((tr) => tr.addEventListener('click', (e) => {
    if (e.target.closest('[data-del]')) return;
    const h = hist.find((x) => x.id === tr.dataset.id);
    if (h) go('results', h);
  }));
  $$('[data-del]', root).forEach((b) => b.addEventListener('click', (e) => {
    e.stopPropagation();
    if (b.dataset.armed) {
      deleteHistory(b.dataset.del);
      go('history');
    } else {
      b.dataset.armed = '1';
      b.textContent = 'Emin misin?';
      setTimeout(() => {
        if (b.isConnected) {
          delete b.dataset.armed;
          b.textContent = 'Sil';
        }
      }, 2500);
    }
  }));
}

function pctChange(ratio) {
  const p = (ratio - 1) * 100;
  if (Math.abs(p) < 0.5) return '±0%';
  return `<span style="color:${p > 0 ? 'var(--accent-2)' : 'var(--warn)'}">${p > 0 ? '+' : ''}${p.toFixed(0)}%</span>`;
}

// ---------------------------------------------------------------- AYARLAR
function viewSettings(root) {
  const render = () => {
    const g = GAMES[settings.game];
    const xh = settings.crosshair;
    root.innerHTML = `
      <h1 class="title">Ayarlar</h1>
      <p class="subtitle">${settings.configured ? 'Değişiklikler otomatik kaydedilir.' : '<b style="color:var(--accent)">Hoş geldin!</b> Önce hangi oyunu oynadığını ve oyundaki sensini gir. Değişiklikler otomatik kaydedilir.'}</p>
      <h2 class="sec" style="margin-top:0">Hangi oyunu oynuyorsun?</h2>
      <div class="grid g4">
        ${GAME_ORDER.map((id) => `
          <div class="card choice game-card ${id === settings.game ? 'selected' : ''}" data-game="${id}" style="--gc:${GAMES[id].accent}">
            <div class="gshort" style="color:${GAMES[id].accent}">${esc(GAMES[id].short)}</div>
            <div class="gname">${esc(GAMES[id].name)}</div>
            <p class="note" style="margin-top:6px">${GAMES[id].yaw}°/count${GAMES[id].percent ? ' / %1' : ''}</p>
          </div>`).join('')}
      </div>
      <div class="grid g2" style="margin-top:16px">
        <div class="card">
          <div class="kicker">${esc(g.name)} · Aktif sens</div>
          <div class="field">
            <label ${g.hasY ? '' : 'lang="en"'}>${g.hasY ? 'X ekseni hassasiyeti (%)' : esc(g.sensLabel)}</label>
            <input class="input" id="sSens" value="${esc(settings.sens[settings.game])}" inputmode="decimal">
            <div class="err-text" id="sErr"></div>
          </div>
          ${g.hasY ? `
          <div class="field">
            <label>Y ekseni hassasiyeti (%)</label>
            <input class="input" id="sSensY" value="${esc(settings.sensY.fortnite)}" inputmode="decimal">
            <div class="err-text" id="sErrY"></div>
          </div>` : ''}
          ${g.hasFov ? `
          <div class="field"><label>Oyundaki FOV</label>
            <div class="slider-row"><input type="range" id="sApexFov" min="${g.fovMin}" max="${g.fovMax}" step="1" value="${settings.apexFov}"><output id="oApexFov">${settings.apexFov}</output></div>
            <div class="hint">Sadece görüntüyü oyundaki gibi yapar; hipfire hassasiyetini değiştirmez.</div>
          </div>` : ''}
          ${g.supportsStretch ? `
          <label class="toggle"><div class="t-text"><b>4:3 stretched oynuyorum</b><span>Görüntü 4:3 çözünürlükte tam ekrana gerilmiş gibi çizilir. Hassasiyet etkilenmez.</span></div><span class="switch"><input type="checkbox" id="sStretch" ${settings.cs2Stretch ? 'checked' : ''}><i></i></span></label>` : ''}
          <p class="note" style="margin-top:12px">${esc(g.note)}</p>
          <div class="kv" style="margin-top:8px"><span>360° için gereken count</span><b id="sCounts">${Math.round(countsPer360(settings.game, currentSens())).toLocaleString('tr-TR')}</b></div>
          <p class="note">Bu sayıyı DPI'na bölersen inç/360, 2.54 ile çarparsan cm/360 bulursun. Test için DPI girmen gerekmez.</p>
        </div>
        <div class="card">
          <div class="kicker">Görüntü ve performans</div>
          <p class="note" style="margin:0 0 6px">Görüntü monitörünün yenileme hızına (Hz) senkron çizilir. Mouse hareketi kareyi beklemeden, geldiği anda işlenir; isabet de tıklama anındaki gerçek açıyla hesaplanır.</p>
          <label class="toggle"><div class="t-text"><b>FPS sayacını göster</b><span>Test sırasında sağ altta.</span></div><span class="switch"><input type="checkbox" id="sShowFps" ${settings.showFps ? 'checked' : ''}><i></i></span></label>
          <label class="toggle"><div class="t-text"><b>Silah modelini göster</b><span>Silahlı modlarda (tüfek, tabanca, sprey) elde silah ve tepme animasyonu. Kapatınca sadece nişangah.</span></div><span class="switch"><input type="checkbox" id="sShowWpn" ${settings.showWeapon !== false ? 'checked' : ''}><i></i></span></label>
          <label class="toggle"><div class="t-text"><b>Özel FOV kullan</b><span>Kapalıyken seçili oyunun FOV'u birebir kullanılır.</span></div><span class="switch"><input type="checkbox" id="sFovOv" ${settings.fovOverride ? 'checked' : ''}><i></i></span></label>
          <div class="field ${settings.fovOverride ? '' : 'hidden'}" style="margin-top:12px"><label>Yatay FOV (16:9)</label>
            <div class="slider-row"><input type="range" id="sFovVal" min="60" max="130" step="1" value="${settings.fovOverrideValue}"><output id="oFovVal">${settings.fovOverrideValue}°</output></div>
          </div>
          <div class="row" style="margin-top:12px"><button class="btn btn-sm btn-secondary" id="sFull">Tam ekran (F11)</button></div>
          <div class="kicker" style="margin-top:22px">Ses</div>
          <div class="field"><label>Efekt sesi</label>
            <div class="slider-row"><input type="range" id="sVol" min="0" max="1" step="0.05" value="${settings.volume}"><output id="oVol">${Math.round(settings.volume * 100)}%</output></div>
          </div>
        </div>
      </div>
      <div class="grid g2" style="margin-top:16px">
        <div class="card">
          <div class="kicker">Nişangah</div>
          <div class="grid g2">
            <div>
              <div class="field"><label>Uzunluk</label><div class="slider-row"><input type="range" data-xh="length" min="0" max="20" step="1" value="${xh.length}"><output>${xh.length}</output></div></div>
              <div class="field"><label>Kalınlık</label><div class="slider-row"><input type="range" data-xh="thickness" min="1" max="6" step="1" value="${xh.thickness}"><output>${xh.thickness}</output></div></div>
              <div class="field"><label>Boşluk</label><div class="slider-row"><input type="range" data-xh="gap" min="0" max="16" step="1" value="${xh.gap}"><output>${xh.gap}</output></div></div>
              <div class="field"><label>Hazır renkler</label><div class="swatches">${XH_COLORS.map(([n, c]) => `<button class="swatch ${c.toLowerCase() === String(xh.color).toLowerCase() ? 'on' : ''}" data-xhc="${c}" title="${esc(n)}" style="--c:${c}"></button>`).join('')}</div></div>
              <div class="row"><input type="color" id="xhColor" value="${xh.color}"><span class="note">Özel renk</span><input type="color" id="tgColor" value="${settings.targetColor}" style="margin-left:14px"><span class="note">Hedef rengi</span></div>
              <label class="toggle" style="margin-top:8px"><div class="t-text"><b>Merkez nokta</b></div><span class="switch"><input type="checkbox" id="xhDot" ${xh.dot ? 'checked' : ''}><i></i></span></label>
              <label class="toggle"><div class="t-text"><b>Dış çizgi</b></div><span class="switch"><input type="checkbox" id="xhOut" ${xh.outline ? 'checked' : ''}><i></i></span></label>
            </div>
            <div class="xh-preview"><canvas id="xhCanvas" width="200" height="140"></canvas></div>
          </div>
        </div>
        <div class="card">
          <div class="kicker">Sens dönüşümleri (aynı DPI)</div>
          ${GAME_ORDER.filter((x) => x !== settings.game).map((o) => `<div class="kv"><span>${esc(GAMES[o].name)}</span><b>${esc(formatSens(o, convertSens(settings.game, currentSens(), o)))}</b></div>`).join('')}
          <p class="note" style="margin-top:10px">Birebir 360° mesafe eşlemesi. Dönüşümler hipfire içindir.</p>
        </div>
      </div>`;
    bind();
    drawXhPreview();
  };

  const bind = () => {
    $$('[data-game]', root).forEach((c) => c.addEventListener('click', () => {
      settings.game = c.dataset.game;
      settings.configured = true;
      persist();
      render();
    }));
    const sensInput = (id, errId, setter) => {
      const el = $(id, root);
      if (!el) return;
      el.addEventListener('input', () => {
        const v = el.value.replace(',', '.').trim();
        const err = validateSens(settings.game, v);
        $(errId, root).textContent = err || '';
        el.classList.toggle('err', !!err);
        if (!err) {
          setter(Number(v));
          settings.configured = true;
          persist();
          const c = $('#sCounts', root);
          if (c) c.textContent = Math.round(countsPer360(settings.game, currentSens())).toLocaleString('tr-TR');
        }
      });
      el.addEventListener('change', () => render());
    };
    sensInput('#sSens', '#sErr', (v) => {
      // Fortnite'ta X değişince Y aynı oranda kalsın istenirse kullanıcı ayrıca düzenler
      settings.sens[settings.game] = v;
    });
    sensInput('#sSensY', '#sErrY', (v) => {
      settings.sensY.fortnite = v;
    });
    $('#sApexFov', root)?.addEventListener('input', (e) => {
      settings.apexFov = Number(e.target.value);
      $('#oApexFov', root).textContent = e.target.value;
      persist();
    });
    $('#sStretch', root)?.addEventListener('change', (e) => {
      settings.cs2Stretch = e.target.checked;
      persist();
    });
    $('#sShowFps', root).addEventListener('change', (e) => {
      settings.showFps = e.target.checked;
      persist();
    });
    $('#sShowWpn', root).addEventListener('change', (e) => {
      settings.showWeapon = e.target.checked;
      persist();
    });
    $('#sFovOv', root).addEventListener('change', (e) => {
      settings.fovOverride = e.target.checked;
      persist();
      render();
    });
    $('#sFovVal', root)?.addEventListener('input', (e) => {
      settings.fovOverrideValue = Number(e.target.value);
      $('#oFovVal', root).textContent = e.target.value + '°';
      persist();
    });
    $('#sFull', root).addEventListener('click', () => window.xr?.toggleFullscreen());
    $('#sVol', root).addEventListener('input', (e) => {
      settings.volume = Number(e.target.value);
      $('#oVol', root).textContent = Math.round(settings.volume * 100) + '%';
      persist();
    });
    $('#sVol', root).addEventListener('change', () => sfx.hit());
    $$('[data-xh]', root).forEach((r) => r.addEventListener('input', () => {
      settings.crosshair[r.dataset.xh] = Number(r.value);
      r.nextElementSibling.textContent = r.value;
      persist();
      drawXhPreview();
    }));
    const markSwatch = () => $$('[data-xhc]', root).forEach((b) => b.classList.toggle('on', b.dataset.xhc.toLowerCase() === settings.crosshair.color.toLowerCase()));
    $$('[data-xhc]', root).forEach((b) => b.addEventListener('click', () => {
      settings.crosshair.color = b.dataset.xhc;
      $('#xhColor', root).value = b.dataset.xhc;
      markSwatch();
      persist();
      drawXhPreview();
    }));
    $('#xhColor', root).addEventListener('input', (e) => {
      settings.crosshair.color = e.target.value;
      markSwatch();
      persist();
      drawXhPreview();
    });
    $('#tgColor', root).addEventListener('input', (e) => {
      settings.targetColor = e.target.value;
      persist();
    });
    $('#xhDot', root).addEventListener('change', (e) => {
      settings.crosshair.dot = e.target.checked;
      persist();
      drawXhPreview();
    });
    $('#xhOut', root).addEventListener('change', (e) => {
      settings.crosshair.outline = e.target.checked;
      persist();
      drawXhPreview();
    });
  };

  const drawXhPreview = () => {
    const c = $('#xhCanvas', root);
    if (!c) return;
    const g = c.getContext('2d');
    g.clearRect(0, 0, c.width, c.height);
    const x = settings.crosshair;
    const cx = c.width / 2;
    const cy = c.height / 2;
    const rects = [];
    if (x.length > 0) {
      rects.push([cx - x.thickness / 2, cy - x.gap - x.length, x.thickness, x.length]);
      rects.push([cx - x.thickness / 2, cy + x.gap, x.thickness, x.length]);
      rects.push([cx - x.gap - x.length, cy - x.thickness / 2, x.length, x.thickness]);
      rects.push([cx + x.gap, cy - x.thickness / 2, x.length, x.thickness]);
    }
    if (x.dot) rects.push([cx - x.thickness / 2, cy - x.thickness / 2, x.thickness, x.thickness]);
    if (x.outline) {
      g.fillStyle = '#000';
      for (const [a, b, w, h] of rects) g.fillRect(Math.round(a) - 1, Math.round(b) - 1, w + 2, h + 2);
    }
    g.fillStyle = x.color;
    for (const [a, b, w, h] of rects) g.fillRect(Math.round(a), Math.round(b), w, h);
  };
  render();
}

// ---------------------------------------------------------------- SONUÇ
function viewResults(root, entry) {
  const res = entry.res;
  const g = GAMES[entry.game];
  if (!res || !res.ok) {
    root.innerHTML = `
      <h1 class="title">Sonuç</h1>
      <div class="card"><h3>Analiz yapılamadı</h3><p>${esc(res?.reason || 'Yeterli veri toplanamadı.')}</p>
      <p class="note" style="margin-top:10px">Test erken bittiyse en az geniş taramanın tamamlanması gerekir. Tekrar denemek için Sens Bul'a git.</p>
      <div class="row" style="margin-top:16px"><button class="btn btn-primary" id="rFind">Sens Bul</button></div></div>`;
    $('#rFind', root).addEventListener('click', () => go('find'));
    return;
  }
  const base = entry.baseSens;
  const rec = entry.rec;
  const recMult = rec / base;
  const toSens = (m) => base * m;
  const fmt = (v) => formatSens(entry.game, v);
  const others = GAME_ORDER.filter((x) => x !== entry.game);
  const insights = buildInsights(res);
  const changePct = (recMult - 1) * 100;
  const L = LENGTHS[entry.lengthId];
  const W = GAME_WEIGHTS[entry.game];
  const isNew = Array.isArray(res.curve); // 1.3 öncesi kayıtlarda eğri z-puanla tutuluyordu

  root.innerHTML = `
    <div class="row" style="justify-content:space-between;margin-bottom:6px">
      <h1 class="title">Sonuç</h1>
      <div class="note">${new Date(entry.date).toLocaleString('tr-TR')} · ${esc(L?.name || '')} test${entry.early ? ' (erken bitirildi)' : entry.settled ? ' (netleşti, erken bitti)' : ''} · ${esc(g.name)}</div>
    </div>
    ${L?.quick ? `<div class="card warn-card" style="margin-bottom:14px"><b>Hızlı test sonucu:</b> ${esc(QUICK_NOTE)}</div>` : ''}
    ${res.keep ? `<div class="card ${isNew ? '' : 'warn-card'}" style="margin-bottom:14px"><b>${isNew ? `Sensini değiştirmene gerek yok: ${esc(fmt(base))} kalabilir.` : 'Net bir fark yok:'}</b> <span class="note">${isNew ? `Ölçülen tepe ${esc(fmt(rec))}, ama beklenen kazanç ${pct1(res.gain)} ve daha iyi olma ihtimali ${pct0(res.pBetter)}. Bu fark alışkanlığını bozmaya değmez.` : `ölçülen performansın mevcut sensinle (${esc(fmt(base))}) önerilen değer arasında belirgin şekilde ayrılmıyor. Mevcut sensinde kalabilirsin.`}</span></div>` : ''}
    <div class="res-hero">
      <div class="card res-main hl">
        <div class="kicker">${res.keep && isNew ? 'Ölçülen tepe' : 'Önerilen'} · ${esc(g.short)} sens</div>
        <div class="res-value">${esc(fmt(rec))}${entry.game === 'fortnite' ? `<small>Y ${esc(fmt(entry.recY))}</small>` : ''}</div>
        <div class="res-change">Mevcut <b style="color:var(--text)">${esc(fmt(base))}</b> → ${pctChange(recMult)} <span class="badge ${res.confidence}" style="margin-left:6px">${confLabel(res.confidence)}</span></div>
        <div class="grid g2" style="margin-top:22px">
          <div><div class="stat-label">%80 güven aralığı</div><div style="font-size:18px;font-weight:700;margin-top:4px">${esc(fmt(toSens(res.ci80[0])))} – ${esc(fmt(toSens(res.ci80[1])))}</div></div>
          <div><div class="stat-label">Rahat bölge</div><div style="font-size:18px;font-weight:700;margin-top:4px">${res.comfort ? `${esc(fmt(toSens(res.comfort[0])))} – ${esc(fmt(toSens(res.comfort[1])))}` : '—'}</div></div>
        </div>
        <div class="row" style="margin-top:24px">
          <button class="btn ${res.keep && isNew ? 'btn-secondary' : 'btn-primary'}" id="rApply">Bu sensi ayarlara kaydet</button>
          <button class="btn btn-secondary" id="rTrain">Bu sensle antrenman</button>
          <button class="btn btn-secondary" id="rCopy" title="Tüm koşu verisi JSON olarak panoya kopyalanır (incelemek veya paylaşmak için)">Sonucu kopyala</button>
        </div>
      </div>
      <div class="card">
        <div class="kicker">Hesap ayrıntıları</div>
        <div class="kv"><span>Performans eğrisi tepe noktası</span><b>${esc(fmt(toSens(res.perf.mult)))}${res.perf.concave ? '' : ' (sınırda)'}</b></div>
        <div class="kv"><span>Kas hafızası noktası (overshoot = undershoot, sadece bilgi)</span><b>${res.bias?.mult ? esc(fmt(toSens(res.bias.mult))) : 'belirsiz'}</b></div>
        <div class="kv"><span>Test edilen aralık</span><b>${esc(fmt(toSens(res.range[0])))} – ${esc(fmt(toSens(res.range[1])))}</b></div>
        <div class="kv"><span>Geçerli koşu</span><b>${res.nRuns}${entry.runs ? ` / ${entry.runs.filter((r) => r.phase !== 'warmup').length}` : ''}</b></div>
        ${isNew ? `<div class="kv"><span>Beklenen kazanç (%80 aralık)</span><b>${pct1(res.gain)} (${pct1(res.gainRange[0])} – ${pct1(res.gainRange[1])})</b></div>
        <div class="kv"><span>Mevcut sensinden iyi olma ihtimali</span><b>${pct0(res.pBetter)}</b></div>` : ''}
        <div class="kv"><span>Isınma / yorulma etkisi</span><b>${res.timeEffect > (isNew ? 0.04 : 0.15) ? 'ısınma ayıklandı' : res.timeEffect < (isNew ? -0.04 : -0.15) ? 'yorulma ayıklandı' : 'önemsiz'}</b></div>
        <div class="kv"><span>Süre</span><b>${fmtTime((entry.endedAt - entry.startedAt) / 1000)}</b></div>
        <p class="note" style="margin-top:10px">Öneri, oyun ağırlıklı performans eğrisinin tepesidir. ${isNew ? 'Rahat bölge, tepeye %1\'den yakın kalan aralıktır; oradaki her sens pratikte aynıdır.' : 'Bu kayıt eski hesap yöntemiyle (1.3 öncesi) üretildi.'} Overshoot/undershoot dengesi alışkanlığı ölçtüğü için öneriye katılmaz, sadece yorum için gösterilir. Değer ${esc(g.short)} menüsüne yazılabilecek hassasiyete yuvarlandı.</p>
      </div>
    </div>

    <h2 class="sec">Diğer oyunlardaki karşılığı (aynı DPI)</h2>
    <div class="grid g3">
      ${others.map((o) => `<div class="card conv"><div class="cg">${esc(GAMES[o].name.toUpperCase())}</div><div class="cv" style="color:${GAMES[o].accent}">${esc(formatSens(o, convertSens(entry.game, rec, o)))}</div></div>`).join('')}
    </div>

    <h2 class="sec">Ne gördük?</h2>
    <div>${insights.map((i) => `<div class="insight ${i.tone}"><div class="ib"></div><div><b>${esc(i.title)}</b><p>${esc(i.text)}</p></div></div>`).join('')}</div>

    <h2 class="sec">Performans eğrisi</h2>
    <div class="card chart-card"><canvas id="cPerf"></canvas>
      <div class="legend"><span><i style="background:var(--accent)"></i>${res.keep && isNew ? 'Ölçülen tepe' : 'Önerilen'}</span><span><i style="background:#8b97ab"></i>Mevcut</span><span><i style="background:#16b8ff"></i>Ölçülen ortalama (±1 SE)</span><span><i style="background:rgba(0,229,199,.25)"></i>${isNew ? 'Dikey: %80 aralık, eğri çevresi: belirsizlik' : '%80 güven aralığı'}</span></div>
    </div>
    <div class="grid g2" style="margin-top:16px">
      <div class="card chart-card"><div class="kicker">Flick: overshoot / undershoot</div><canvas id="cFlick"></canvas>
        <div class="legend"><span><i style="background:#ff4d6d"></i>Overshoot %</span><span><i style="background:#ffb547"></i>Undershoot %</span></div></div>
      <div class="card chart-card"><div class="kicker">Takip: önde (+) / geride (−) kalma</div><canvas id="cTrack"></canvas>
        <div class="legend"><span><i style="background:#16b8ff"></i>Gecikme (ms)</span></div></div>
    </div>

    <h2 class="sec">Senaryo bazında</h2>
    <div class="card" style="padding:8px">
      <table class="tbl"><thead><tr><th>Senaryo</th><th>Ağırlık</th><th>Koşu</th><th>Bu senaryonun en iyisi</th></tr></thead>
      <tbody>${Object.entries(res.byScenario).sort((a, b) => (W[b[0]] || 0) - (W[a[0]] || 0)).map(([s, v]) => `
        <tr><td>${esc(SCENARIO_META[s]?.name || s)}</td><td>${Math.round((W[s] || 0) * 100)}%</td><td>${v.n}</td>
        <td>${v.best ? esc(fmt(toSens(v.best.mult))) + (v.best.concave ? '' : ' (sınırda)') : '—'}</td></tr>`).join('')}
      </tbody></table>
    </div>

    <h2 class="sec">Sens bazında ölçümler</h2>
    <div class="card" style="padding:8px">
      <table class="tbl"><thead><tr><th>Sens</th><th>Koşu</th><th>Performans${isNew ? '' : ' (z)'}</th><th>İlk hamle</th><th>Overshoot</th><th>Undershoot</th><th>Düzeltme</th><th>Takip gecikmesi</th><th>Hedefte</th></tr></thead>
      <tbody>${res.byMult.map((r) => `
        <tr style="${Math.abs(Math.log(r.mult / recMult)) < 0.03 ? 'color:var(--accent);font-weight:700' : ''}"><td>${esc(fmt(toSens(r.mult)))}${Math.abs(r.mult - 1) < 1e-6 ? ' (mevcut)' : ''}</td><td>${r.n}</td>
        <td>${isNew ? pct1(Math.expm1(r.rel)) : num(r.z, 2)}</td><td>${pctOr(r.ratio)}</td><td>${pctOr(r.overRate)}</td><td>${pctOr(r.underRate)}</td><td>${num(r.corrections, 1)}</td>
        <td>${Number.isFinite(r.leadMs) ? Math.round(r.leadMs) + ' ms' : '—'}</td><td>${pctOr(r.onFrac)}</td></tr>`).join('')}
      </tbody></table>
    </div>`;

  $('#rApply', root).addEventListener('click', () => {
    settings.game = entry.game;
    settings.sens[entry.game] = rec;
    if (entry.game === 'fortnite' && entry.recY) settings.sensY.fortnite = entry.recY;
    persist();
    toast(`${g.short} sensin ${fmt(rec)} olarak kaydedildi. Oyunda da aynı değeri gir.`);
  });
  $('#rCopy', root).addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify({ app: 'XR SensLab', ...entry }));
      toast('Sonuç verisi panoya kopyalandı.');
    } catch {
      toast('Panoya kopyalanamadı.', true);
    }
  });
  $('#rTrain', root).addEventListener('click', () => {
    const d = degPerCount(entry.game, rec, entry.game === 'fortnite' ? entry.recY : rec);
    startTraining(scenariosByWeight(entry.game)[0], 60, d.x, d.y);
  });

  requestAnimationFrame(() => drawResultCharts(root, entry, toSens, fmt, recMult));
}

/** Oranı işaretli olmayan yüzde metnine çevirir: 0.0123 → %1,2 */
function pct1(v) {
  if (!Number.isFinite(v)) return '—';
  const t = Math.abs(v * 100).toFixed(1).replace('.', ',');
  return `${v < 0 && t !== '0,0' ? '−' : ''}%${t}`;
}
function pct0(v) {
  return Number.isFinite(v) ? `%${Math.round(v * 100)}` : '—';
}
function num(v, d) {
  return Number.isFinite(v) ? v.toFixed(d) : '—';
}
function pctOr(v) {
  return Number.isFinite(v) ? Math.round(v * 100) + '%' : '—';
}

function drawResultCharts(root, entry, toSens, fmt, recMult) {
  const res = entry.res;
  const isNew = Array.isArray(res.curve);
  const bm = res.byMult.filter((r) => Number.isFinite(isNew ? r.rel : r.z));
  const pc = (ln) => Math.expm1(ln) * 100; // ln farkı → tepeye göre %
  const lo = Math.log(res.range[0]) - 0.05;
  const hi = Math.log(res.range[1]) + 0.05;
  let curve;
  let points;
  let ribbon = null;
  if (isNew) {
    const inside = res.curve.filter(([x]) => x >= lo && x <= hi);
    curve = inside.map(([x, y]) => ({ x: toSens(Math.exp(x)), y: pc(y) }));
    ribbon = inside.map(([x, y, sd]) => ({ x: toSens(Math.exp(x)), y0: pc(y - 1.28 * sd), y1: pc(y + 1.28 * sd) }));
    points = bm.map((r) => ({ x: toSens(r.mult), y: pc(r.rel), err: Number.isFinite(r.relSe) ? r.relSe * 100 : 0 }));
  } else {
    const b = res.perf.beta;
    const offset = mean(bm.map((r) => r.z - (b[1] * Math.log(r.mult) + b[2] * Math.log(r.mult) ** 2)));
    curve = Array.from({ length: 81 }, (_, i) => {
      const x = lo + ((hi - lo) * i) / 80;
      return { x: toSens(Math.exp(x)), y: offset + b[1] * x + b[2] * x * x };
    });
    points = bm.map((r) => ({ x: toSens(r.mult), y: r.z, err: Number.isFinite(r.zSe) ? r.zSe : 0 }));
  }
  const sensFmt = (v) => formatSens(entry.game, v).replace('%', '');
  // Çizgiler çok yakınsa etiketler üst üste binmesin
  const near = Math.abs(Math.log(recMult)) < 0.12;
  const recLabel = res.keep && isNew ? 'Tepe' : 'Önerilen';
  const vlines = [
    { x: toSens(1), color: '#8b97ab', label: near ? '' : 'Mevcut', dash: [4, 4] },
    { x: toSens(recMult), color: '#00e5c7', label: near ? `Mevcut ≈ ${recLabel}` : recLabel },
  ];
  const perfCanvas = $('#cPerf', root);
  if (perfCanvas && bm.length) {
    drawChart(perfCanvas, {
      series: [
        { points: curve, color: 'rgba(0,229,199,0.9)', type: 'line', width: 2.5 },
        { points, color: '#16b8ff', type: 'points' },
      ],
      ribbon,
      xMin: toSens(Math.exp(lo)),
      xMax: toSens(Math.exp(hi)),
      xFormat: sensFmt,
      yFormat: isNew ? (v) => `${v > 0 ? '+' : ''}${+v.toFixed(1)}%` : (v) => v.toFixed(1),
      xLabel: `${GAMES[entry.game].short} sens · dikey: ${isNew ? 'tepeye göre performans farkı' : 'performans (z-puan, yüksek = iyi)'}`,
      vlines,
      band: { x0: toSens(res.ci80[0]), x1: toSens(res.ci80[1]), color: 'rgba(0,229,199,0.08)' },
    });
  }
  const fl = bm.filter((r) => Number.isFinite(r.overRate));
  const flickCanvas = $('#cFlick', root);
  if (flickCanvas && fl.length >= 2) {
    drawChart(flickCanvas, {
      series: [
        { points: fl.map((r) => ({ x: toSens(r.mult), y: r.overRate * 100 })), color: '#ff4d6d', type: 'line', markers: true },
        { points: fl.map((r) => ({ x: toSens(r.mult), y: r.underRate * 100 })), color: '#ffb547', type: 'line', markers: true },
      ],
      xFormat: sensFmt,
      yFormat: (v) => v.toFixed(0) + '%',
      xLabel: 'sens',
      vlines,
    });
  } else if (flickCanvas) flickCanvas.parentElement.insertAdjacentHTML('beforeend', '<p class="note">Bu testte flick verisi yok.</p>');
  const tr = bm.filter((r) => Number.isFinite(r.leadMs));
  const trackCanvas = $('#cTrack', root);
  if (trackCanvas && tr.length >= 2) {
    drawChart(trackCanvas, {
      series: [
        { points: tr.map((r) => ({ x: toSens(r.mult), y: 0 })), color: 'rgba(255,255,255,0.25)', type: 'line', width: 1, dash: [3, 3] },
        { points: tr.map((r) => ({ x: toSens(r.mult), y: r.leadMs })), color: '#16b8ff', type: 'line', markers: true },
      ],
      xFormat: sensFmt,
      yFormat: (v) => v.toFixed(0),
      xLabel: 'sens · ms',
      vlines,
    });
  } else if (trackCanvas) trackCanvas.parentElement.insertAdjacentHTML('beforeend', '<p class="note">Bu testte takip verisi yok.</p>');
}

const VIEWS = { home: viewHome, find: viewFind, train: viewTrain, history: viewHistory, settings: viewSettings, results: viewResults };

// ---------------------------------------------------------------- test sahnesi arayüzü
function showStage(html, { clear = false, cls = '' } = {}) {
  stage.classList.remove('hidden');
  stage.classList.toggle('clear', clear);
  stageCard.className = 'stage-card ' + cls;
  stageCard.innerHTML = html;
}
function hideStage() {
  stage.classList.add('hidden');
  stageCard.innerHTML = '';
}

/**
 * İmleç zaten kilitliyken sol tık bekler. Kilitliyken olaylar kilit hedefine
 * (canvas) gittiği için document seviyesinde yakalanır. Kilit düşerse
 * (ESC) normal tıkla-kilitle akışına geçer.
 */
function waitLockedClick() {
  return new Promise((resolve) => {
    const h = (e) => {
      if (e.button !== 0) return;
      done();
      resolve();
    };
    const onLock = () => {
      if (!engine.locked) {
        done();
        waitClickLock().then(resolve);
      }
    };
    const done = () => {
      document.removeEventListener('mousedown', h, true);
      document.removeEventListener('pointerlockchange', onLock);
    };
    document.addEventListener('mousedown', h, true);
    document.addEventListener('pointerlockchange', onLock);
  });
}

/** Kartta tıklanınca imleci kilitler; başarılıysa resolve eder. */
function waitClickLock(extraButtons = {}, requireButton = false) {
  return new Promise((resolve) => {
    let busy = false;
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      cleanup();
      renderProfileChip();
      resolve(v);
    };
    // Kilit hangi yoldan gelirse gelsin (promise ya da olay) devam et.
    const onLock = () => {
      if (engine.locked && wantLock) finish('go');
    };
    let wantLock = false;
    const handler = async (e) => {
      const btn = e.target.closest('[data-act]');
      if (btn && extraButtons[btn.dataset.act]) {
        finish(btn.dataset.act);
        return;
      }
      if (btn && btn.dataset.act !== 'go') return;
      if (!btn && requireButton) return;
      if (busy) return;
      busy = true;
      wantLock = true;
      sfx._ensure();
      const res = await engine.lock();
      busy = false;
      if (res.ok || engine.locked) {
        finish('go');
      } else {
        const hint = $('.click-hint', stageCard) || $('[data-act="go"]', stageCard);
        const msg = res.error?.name === 'SecurityError' ? 'Bir saniye bekleyip tekrar tıkla' : 'Tekrar tıkla';
        if (hint) hint.textContent = msg;
      }
    };
    const cleanup = () => {
      stage.removeEventListener('click', handler);
      document.removeEventListener('pointerlockchange', onLock);
    };
    stage.addEventListener('click', handler);
    document.addEventListener('pointerlockchange', onLock);
  });
}

const PHASE_NAMES = { warmup: 'Isınma', sweep: 'Geniş Tarama', adapt: 'Uyarlanır Tarama', refine: 'Hassas Tarama', validate: 'Doğrulama', training: 'Antrenman' };

const ui = {
  async phaseCard(st) {
    hud.classList.add('hidden');
    showStage(`<div class="kicker">Aşama</div><h2>${esc(st.title)}</h2><p>${esc(st.text)}</p><div class="click-hint">Devam etmek için tıkla</div>`);
    if (engine.locked) await waitLockedClick();
    else await waitClickLock();
  },

  async blockCard(info) {
    hud.classList.add('hidden');
    const total = info.scenarios.length * (info.runDur + 5);
    showStage(`
      <div class="kicker">${esc(PHASE_NAMES[info.phase])} · Blok ${info.blockNo} / ${info.blockTotal}</div>
      <h2>${esc(info.title)}</h2>
      <p>${info.phase === 'warmup' ? 'Mevcut sensin. Puana katılmaz.' : 'Bu sensin değeri gizli. Doğal oyna, sensi "hissetmeye" çalışma; sadece en iyi skoru yapmaya odaklan.'}</p>
      <div class="scn-list">${info.scenarios.map((s, i) => `<div class="scn-item"><span><b>${i + 1}.</b> ${esc(SCENARIO_META[s].name)}</span><em>${esc(SCENARIO_META[s].howto)} · ${info.runDur} sn</em></div>`).join('')}</div>
      <p class="note">Bu blok ~${fmtTime(total)} sürer. ESC ile duraklat.</p>
      <div class="click-hint">Başlamak için tıkla</div>`);
    if (engine.locked) await waitLockedClick();
    else await waitClickLock();
  },

  countdown(meta, sess) {
    return new Promise((resolve) => {
      hud.classList.remove('hidden');
      let n = 3;
      const draw = () => showStage(`<div class="cd-num">${n}</div><div class="cd-name">${esc(meta.name)}</div><div class="cd-how">${esc(meta.howto)}</div>`, { clear: true, cls: 'countdown' });
      draw();
      sfx.tick();
      const iv = setInterval(() => {
        if (!engine.locked) {
          clearInterval(iv);
          hideStage();
          resolve(false);
          return;
        }
        n--;
        if (n <= 0) {
          clearInterval(iv);
          hideStage();
          resolve(true);
          return;
        }
        draw();
        sfx.tick();
      }, 1000);
      if (!engine.locked) {
        clearInterval(iv);
        resolve(false);
      }
    });
  },

  runFlash(res) {
    const m = res.metrics || {};
    let items = [];
    if (res.kind === 'click') items = [['Throughput', Number.isFinite(m.tp) ? m.tp.toFixed(2) + ' bit/s' : '—'], ['İsabet', pctOr(m.acc)], ['İlk hamle', pctOr(m.ratio)]];
    else if (res.kind === 'track') items = [['Hedefte', pctOr(m.onFrac)], ['Gecikme', Number.isFinite(m.leadMs) ? Math.round(m.leadMs) + ' ms' : '—']];
    else items = [['Öldürme/sn', Number.isFinite(m.kps) ? m.kps.toFixed(2) : '—'], ['İsabet', pctOr(m.acc)]];
    showStage(`<div class="kicker">Koşu tamam</div><div class="f-row">${items.map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}</div>`, { clear: true, cls: 'flash' });
    return new Promise((r) => setTimeout(() => {
      hideStage();
      r();
    }, 1300));
  },

  async breakCard(seconds) {
    hud.classList.add('hidden');
    engine.unlock();
    let left = seconds;
    showStage(`<div class="kicker">Mola</div><h2>Elini dinlendir</h2><div class="break-timer" id="brT">${fmtTime(left)}</div><p>Bileğini esnet, gözlerini dinlendir. Önerilen mola süresi dolunca devam et; istersen daha erken de geçebilirsin.</p><div class="click-hint">Hazır olunca tıkla</div>`);
    const iv = setInterval(() => {
      left = Math.max(0, left - 1);
      const el = $('#brT');
      if (el) el.textContent = left > 0 ? fmtTime(left) : 'Hazır';
    }, 1000);
    await waitClickLock();
    clearInterval(iv);
  },

  /** Uyarı kartı (hareketsizlik, isabet yok vb.): devam / bitir / çık. */
  async alertCard({ title, text, canFinish }) {
    hud.classList.add('hidden');
    sfx.miss?.();
    showStage(`
      <div class="kicker" style="color:#ff6b6b">Uyarı</div><h2>${esc(title)}</h2>
      <p>${esc(text)}</p>
      <div class="stage-actions">
        <button class="btn btn-primary" data-act="go">Devam et</button>
        ${canFinish ? '<button class="btn btn-secondary" data-act="finish">Testi şimdi bitir ve analiz et</button>' : ''}
        <button class="btn btn-danger" data-act="quit">Testten çık (sonuç kaydedilmez)</button>
      </div>`);
    const choice = await waitClickLock({ finish: true, quit: true }, true);
    return choice === 'go' ? 'resume' : choice;
  },

  notice(msg) {
    toast(msg, true);
  },

  async pauseCard({ canFinish, training }) {
    hud.classList.add('hidden');
    showStage(`
      <div class="kicker">Duraklatıldı</div><h2>Mola verdin</h2>
      <p>${training ? 'Koşu baştan başlayacak.' : 'Yarım kalan koşu sayılmadı; devam ettiğinde aynı senaryo baştan başlar.'}</p>
      <div class="stage-actions">
        <button class="btn btn-primary" data-act="go">Devam et</button>
        ${canFinish ? '<button class="btn btn-secondary" data-act="finish">Testi şimdi bitir ve analiz et</button>' : ''}
        <button class="btn btn-danger" data-act="quit">${training ? 'Antrenmandan çık' : 'Testten çık (sonuç kaydedilmez)'}</button>
      </div>`);
    const choice = await waitClickLock({ finish: true, quit: true }, true);
    return choice === 'go' ? 'resume' : choice;
  },

  async trainingResult(res) {
    hud.classList.add('hidden');
    const m = res.metrics || {};
    let rows = [];
    if (res.rows) {
      rows = res.rows;
    } else if (res.kind === 'click') {
      rows = [['Throughput', Number.isFinite(m.tp) ? m.tp.toFixed(2) + ' bit/s' : '—'], ['İsabet', pctOr(m.acc)], ['Ortalama süre', Number.isFinite(m.mtMs) ? Math.round(m.mtMs) + ' ms' : '—'], ['Tepki', Number.isFinite(m.rtMs) ? Math.round(m.rtMs) + ' ms' : '—'], ['İlk hamle oranı', pctOr(m.ratio)], ['Overshoot', pctOr(m.overRate)], ['Undershoot', pctOr(m.underRate)], ['Düzeltme/hedef', num(m.corrections, 1)]];
    } else if (res.kind === 'track') {
      rows = [['Hedefte', pctOr(m.onFrac)], ['Gecikme', Number.isFinite(m.leadMs) ? Math.round(m.leadMs) + ' ms' : '—'], ['Hız kazancı', num(m.gain, 2) + 'x'], ['Ortalama hata', num(m.rmsErr, 2) + '°'], ['Titreme', num(m.jitter, 0) + '°/s']];
    } else {
      rows = [['Öldürme', String(m.kills ?? '—')], ['Öldürme/sn', num(m.kps, 2)], ['İsabet', pctOr(m.acc)], ['Transfer süresi', Number.isFinite(m.mtMs) ? Math.round(m.mtMs) + ' ms' : '—'], ['Transfer overshoot', pctOr(m.overRate)]];
    }
    showStage(`
      <div class="kicker">Antrenman sonucu${res.weaponName && !res.rows ? ' · ' + esc(res.weaponName) : ''}</div><h2>${esc(ALL_MODES[res.scenario].name)}</h2>
      ${res.warning ? `<p class="err-text" style="color:#ff6b6b;margin:6px 0 0">${esc(res.warning)}</p>` : ''}
      <div style="text-align:left;margin:10px 0 18px">${rows.map(([k, v]) => `<div class="kv"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}</div>
      <div class="stage-actions"><button class="btn btn-primary" data-act="go">Tekrar oyna</button><button class="btn btn-secondary" data-act="menu">Menüye dön</button></div>`);
    const c = await waitClickLock({ menu: true }, true);
    return c === 'go';
  },
};

// ---------------------------------------------------------------- HUD
// HUD sadece değişen değerleri günceller (gereksiz yerleşim/çizim olmasın).
const hudEls = {
  phase: $('#hudPhase'),
  progress: $('#hudProgress'),
  sub: $('#hudSub'),
  scenario: $('#hudScenario'),
  timer: $('#hudTimer'),
  label: $('#hudLabel'),
  stats: $('#hudStats'),
  fps: $('#hudFps'),
};
const hudCache = {};
function setHud(key, value, prop = 'textContent') {
  if (hudCache[key] === value) return;
  hudCache[key] = value;
  if (prop === 'transform') hudEls[key].style.transform = value;
  else hudEls[key][prop] = value;
}
function onHudTick() {
  if (!session) return;
  const info = session.hudInfo();
  setHud('phase', PHASE_NAMES[info.phase] || '');
  setHud('progress', `scaleX(${info.progress.toFixed(3)})`, 'transform');
  setHud('sub', info.totalRuns ? `Koşu ${Math.min(info.runIndex + 1, info.totalRuns)} / ${info.totalRuns} · kalan ~${fmtTime(info.remaining)}` : `kalan ${fmtTime(info.remaining)}`);
  setHud('scenario', info.scenario);
  setHud('timer', fmtTime(Math.ceil(info.timeLeft)));
  setHud('label', info.label);
  setHud('stats', info.stats.map((s) => `<div class="hud-stat"><span>${esc(s.label)}</span><b>${esc(s.value)}</b></div>`).join(''), 'innerHTML');
  setHud('fps', settings.showFps ? `${Math.round(engine.fps)} FPS` : '');
}

// Antrenmanda vuruş süresi gibi kısa yazılar (nişangahın altında)
const hitFlash = $('#hitFlash');
function onFlash(text, good) {
  if (!hitFlash) return;
  hitFlash.textContent = text;
  hitFlash.className = 'hit-flash ' + (good ? 'good' : 'bad');
  void hitFlash.offsetWidth; // animasyonu baştan başlat
  hitFlash.classList.add('show');
}

// ---------------------------------------------------------------- başlat
function enterPlay() {
  document.body.classList.add('playing');
  app.classList.add('hidden');
  $('#xh').classList.remove('hidden');
  applySettings();
  engine.resume();
}
function exitPlay() {
  engine.unlock();
  hud.classList.add('hidden');
  $('#xh').classList.add('hidden');
  hideStage();
  app.classList.remove('hidden');
  engine.resetView();
  engine.pause();
  document.body.classList.remove('playing');
  session = null;
}

/** Test kodu hazır olana kadar bekler; olmazsa null döner. Çift tıkta ikinci çağrı da null alır. */
let starting = false;
async function preparePlay() {
  if (session || starting) return null; // aynı anda tek oturum
  starting = true;
  try {
    return await loadPlay();
  } catch (e) {
    console.error(e);
    toast('3D sahne açılamadı: ' + (e?.message || e), true);
    return null;
  } finally {
    starting = false;
  }
}

async function startTest(lengthId) {
  const err = validateSens(settings.game, currentSens());
  if (err) {
    toast('Önce Ayarlar\'dan geçerli bir sens gir.', true);
    go('settings');
    return;
  }
  const mod = await preparePlay();
  if (!mod) return;
  const plan = buildPlan(settings.game, lengthId, (Date.now() & 0x7fffffff) >>> 0);
  enterPlay();
  session = new mod.TestSession({ engine, ui, settings: structuredClone(settings), plan, sfx });
  let out;
  try {
    out = await session.run();
  } catch (e) {
    console.error(e);
    exitPlay();
    toast('Beklenmeyen bir hata oluştu: ' + (e?.message || e), true);
    go('home');
    return;
  }
  exitPlay();
  if (out.aborted) {
    toast('Test iptal edildi. Sonuç kaydedilmedi.');
    go('home');
    return;
  }
  const entry = buildEntry(out);
  if (!addHistory(entry)) toast('Sonuç geçmişe kaydedilemedi (depolama dolu).', true);
  go('results', entry);
}

function buildEntry(out) {
  const res = out.res;
  const g = out.game;
  // Oyunun kabul ettiği aralığa sıkıştır (aksi halde kaydedilen değerle yeni test başlamaz)
  const fit = (v) => roundSens(g, Math.min(GAMES[g].max, Math.max(GAMES[g].min, v)));
  const rec = res.ok ? fit(out.baseSens * res.multFinal) : null;
  const recY = res.ok && g === 'fortnite' ? fit(out.baseSensY * res.multFinal) : null;
  return {
    id: 'r' + out.endedAt,
    date: out.endedAt,
    startedAt: out.startedAt,
    endedAt: out.endedAt,
    game: g,
    lengthId: out.lengthId,
    early: out.early,
    settled: !!out.settled,
    baseSens: out.baseSens,
    baseSensY: out.baseSensY,
    rec,
    recY,
    res,
    runs: out.results.map((r) => ({ scenario: r.scenario, kind: r.kind, mult: r.mult, phase: r.phase, block: r.block, dur: r.dur, score: r.score, bias: r.bias, valid: r.valid, metrics: r.metrics })),
  };
}

async function startTraining(scenario, duration, degX, degY, weapon = null) {
  const mod = await preparePlay();
  if (!mod) return;
  enterPlay();
  session = new mod.TrainingSession({ engine, ui, sfx, game: settings.game, scenario, duration, degX, degY, weapon });
  try {
    await session.run();
  } catch (e) {
    console.error(e);
    toast('Beklenmeyen bir hata oluştu: ' + (e?.message || e), true);
  }
  exitPlay();
  go(currentView === 'results' ? 'history' : 'train');
}

// İlk açılış
applySettings();
go(settings.configured ? 'home' : 'settings');
// Menü ekrana geldikten sonra motoru arka planda hazırla: test başlatınca bekleme olmasın
requestAnimationFrame(() => requestIdleCallback(() => loadPlay().catch((e) => console.error('Motor yüklenemedi:', e?.message || e)), { timeout: 1500 }));
window.addEventListener('error', (e) => console.error('Hata:', e.message));
window.addEventListener('unhandledrejection', (e) => console.error('Promise hatası:', e.reason?.message || e.reason));
// Otomatik arayüz doğrulaması için (yalnızca okuma/gezinme)
window.__xrDebug = { go, settings: () => settings, get engine() { return engine; }, loadPlay, buildEntry, startTraining, ui };
