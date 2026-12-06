// Antrenman modları: her oyunda ve her silahla başsız oynatılır (otomatik nişancı).
// Hata fırlatmamalı, sonuç satırları üretmeli ve mükemmel nişanda mantıklı skor vermeli.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMode } from '../src/js/training.js';
import { anglesOf } from '../src/js/engine.js';
import { GAME_WEAPONS, GAME_PISTOLS, WEAPONS, Recoil } from '../src/js/weapons.js';
import { GAME_ORDER } from '../src/js/games.js';
import { makeHeadlessEngine } from './sim/headless.mjs';

const silent = new Proxy({}, { get: () => () => {} });
const DT = 1 / 240;

/** Hedef açısına nişan al; tepmeyi telafi et (mükemmel oyuncu). */
function aimAt(e, v, compensate = true) {
  const a = anglesOf(v);
  e.yaw = a.yaw - (compensate ? e.recoilYaw : 0);
  e.pitch = a.pitch - (compensate ? e.recoil : 0);
}

function play(id, game, { weapon, seconds = 20, clickGap = 0.12, compensate = true } = {}) {
  const e = makeHeadlessEngine();
  const flashes = [];
  e.onFlash = (t) => flashes.push(t);
  const sc = createMode(id, e, { game, duration: seconds, seed: 42, sfx: silent, weapon });
  e.setScenario(sc);
  sc.preview();
  sc.begin();
  let ended = false;
  sc.onEnd = () => {
    ended = true;
  };
  let nextClick = 0;
  let holding = false;
  let peekDir = 0;
  for (let k = 0; k < seconds * 240 + 10 && !ended; k++) {
    e.simT += DT;
    const t = e.simT;
    const rt = t - sc.t0;
    let target = null;
    let hold = false;
    if (id === 'spraytrain') {
      target = sc.chest;
      hold = true;
    } else if (id === 'spray') {
      const b = sc.bots.find((x) => x.alive);
      if (b) target = b.chest;
      hold = !!b;
    } else if (id === 'pistol') {
      if (sc.bot && rt - sc.spawnT > 0.18) target = sc.head;
    } else if (id === 'headshot') {
      if (sc.bot && rt - sc.spawnT > 0.18) target = sc.head;
    } else if (id === 'peek') {
      // Ok yönüne A/D ile çık; görününce bırak (dur), ~0.2 sn sonra vur; tur bitince siper al
      let want = 0;
      if (sc.state === 'cue' || sc.state === 'exposed') want = sc.visible ? 0 : sc.side;
      else if (Math.abs(sc.px) > 0.1) want = -Math.sign(sc.px);
      const key = (d) => (d < 0 ? 'KeyA' : 'KeyD');
      if (want !== peekDir) {
        if (peekDir) sc.keyUp(key(peekDir));
        if (want) sc.keyDown(key(want));
        peekDir = want;
      }
      if (sc.state === 'exposed' && sc.visible && Math.abs(sc.v) < 0.5 && rt - sc.visT > 0.2) target = sc.headW;
    } else if (id === 'reflex') {
      if (sc.tg && rt - sc.tg.t0 > 0.2) target = sc.tg.pos;
    }
    if (target) aimAt(e, target, compensate);
    if (hold && target && !holding) {
      holding = true;
      sc.mouseDown(0, t);
    } else if ((!hold || !target) && holding) {
      holding = false;
      sc.mouseUp?.(0, t);
    }
    if (!hold && target && t >= nextClick) {
      sc.mouseDown(0, t);
      sc.mouseUp?.(0, t);
      nextClick = t + clickGap;
    }
    e.step(t, DT);
  }
  assert.ok(ended, `${id}: süre dolunca bitmeli`);
  const data = sc.finish();
  e.setScenario(null);
  sc.dispose();
  return { sc, data, flashes };
}

const num = (rows, label) => {
  const r = rows.find((x) => x[0] === label);
  assert.ok(r, `satır yok: ${label}`);
  return parseFloat(String(r[1]).replace(/[^0-9.\-]/g, ''));
};

for (const game of GAME_ORDER) {
  test(`${game}: sprey atma her silahla çalışır, telafi edilince isabet yüksek`, () => {
    for (const w of GAME_WEAPONS[game]) {
      const { data } = play('spraytrain', game, { weapon: w, seconds: 25 });
      const rows = data.summary;
      assert.ok(num(rows, 'Toplam mermi') >= WEAPONS[w].mag, `${w}: en az bir şarjör`);
      assert.ok(num(rows, 'İsabet') >= 90, `${w}: mükemmel telafide isabet ${num(rows, 'İsabet')}`);
    }
  });

  test(`${game}: silahlı sprey transferi çalışır`, () => {
    for (const w of GAME_WEAPONS[game]) {
      const { sc } = play('spray', game, { weapon: w, seconds: 20 });
      assert.ok(sc.kills.length >= 5, `${w}: öldürme ${sc.kills.length}`);
      const hits = sc.shots.filter((s) => s[1]).length;
      assert.ok(hits / sc.shots.length > 0.85, `${w}: isabet ${hits}/${sc.shots.length}`);
    }
  });

  test(`${game}: kafadan tek tık, peek, refleks ve yakın takip`, () => {
    const hs = play('headshot', game);
    assert.ok(hs.sc.kills.length >= 8, `HS öldürme ${hs.sc.kills.length}`);
    assert.ok(hs.flashes.some((f) => f.endsWith('ms')), 'vuruşta ms yazısı çıkmalı');

    const pk = play('peek', game, { seconds: 30 });
    assert.ok(pk.sc.results.length >= 5, `peek öldürme ${pk.sc.results.length}`);
    assert.equal(pk.sc.deaths, 0, 'zamanında vuran oyuncu vurulmamalı');
    assert.equal(pk.sc.wrongPeeks, 0);
    assert.equal(pk.sc.movingShots, 0, 'durup ateş eden oyuncu koşarken atış yapmamalı');
    const avg = num(pk.data.summary, 'Düşmanı görünce vurma (ort.)');
    assert.ok(avg >= 200 && avg < 420, `görünce vurma ${avg} ms`);
    for (const r of pk.sc.results) assert.ok(r.fromCue >= r.fromVis, 'oktan ölçülen süre >= görünceden');

    const rf = play('reflex', game);
    assert.ok(rf.sc.reacts.length >= 8, `refleks vuruş ${rf.sc.reacts.length}`);

    const ct = play('closetrack', game);
    assert.ok(ct.data.summary.length >= 3);
  });
}

test('tabanca modu: her oyunun tabancası, hasar, atış hızı sınırı ve spam cezası', () => {
  for (const game of GAME_ORDER) {
    for (const w of GAME_PISTOLS[game]) {
      const W = WEAPONS[w];
      assert.equal(W.type, 'semi');
      const good = play('pistol', game, { weapon: w, seconds: 25, clickGap: W.interval + 0.08 });
      const rows = good.data.summary;
      assert.equal(rows[0][1], W.name);
      const kills = good.sc.kills.length;
      assert.ok(kills >= 6, `${w}: öldürme ${kills}`);
      // Kafaya mükemmel nişanda gereken mermi = ceil(100 / kafa hasarı)
      const need = Math.ceil(100 / W.dmg.head);
      assert.ok(Math.abs(num(rows, 'Öldürme başına mermi') - need) < 0.01, `${w}: öldürme başına mermi ${num(rows, 'Öldürme başına mermi')} != ${need}`);
      assert.ok(num(rows, 'İsabet (tüm mermiler)') >= 95, `${w}: isabet`);
      // Spam: atış hızı sınırını aşamaz; telafisiz spam nişanı kaçırır
      const spam = play('pistol', game, { weapon: w, seconds: 25, clickGap: 0.02, compensate: false });
      const rate = spam.sc.shots / 25;
      assert.ok(rate <= 1 / W.interval + 0.05, `${w}: saniyede ${rate.toFixed(2)} mermi > sınır`);
      const firstHead = num(spam.data.summary, 'İlk mermi kafaya');
      assert.ok(firstHead >= 95, `${w}: ilk mermi her zaman isabetli olmalı (${firstHead})`);
      // Fortnite'ta botlar yakın, kafa büyük: spam de kafada kalır (oyunda da yakında tabanca spamı işe yarar)
      if (need > 1 && game !== 'fortnite') {
        const hsSpam = spam.sc.headHits / Math.max(1, spam.sc.shots);
        const hsGood = good.sc.headHits / Math.max(1, good.sc.shots);
        assert.ok(hsSpam < hsGood - 0.1, `${w}: telafisiz spam kafa oranı ${hsSpam.toFixed(2)} düşmeli`);
      }
      // Tepme: en yüksek hızda spamda nişan kafadan (15 m'de ~0.57°) kaçar, tempolu atışta kafada kalır
      const e = makeHeadlessEngine();
      const g = new Recoil(e, w, () => 0.5);
      let t = 0;
      const residual = [];
      for (let i = 0; i < 4; i++) {
        residual.push(Math.hypot(e.recoil, e.recoilYaw));
        g.shot(t);
        const steps = Math.round(W.interval / 0.001);
        for (let k = 0; k < steps; k++) { t += 0.001; g.recover(t, 0.001, false); }
      }
      assert.ok(residual[3] > 0.57, `${w}: spamda 4. mermi kayması ${residual[3].toFixed(2)}° kafadan kaçmalı`);
      const e2 = makeHeadlessEngine();
      const g2 = new Recoil(e2, w, () => 0.5);
      g2.shot(0);
      for (let k = 0; k < Math.round((W.interval + 0.08) / 0.001); k++) g2.recover(k * 0.001, 0.001, false);
      assert.ok(Math.hypot(e2.recoil, e2.recoilYaw) < 0.45, `${w}: tempolu atışta kayma ${e2.recoil.toFixed(2)}° kafada kalmalı`);
    }
  }
});

test('peek: siperin arkasındaki düşman vurulamaz, çıkınca vurulur; geç kalan vurulur', () => {
  const e = makeHeadlessEngine();
  const sc = createMode('peek', e, { game: 'cs2', duration: 60, seed: 1, sfx: silent });
  e.setScenario(sc);
  sc.preview();
  sc.begin();
  const run = (sec, fn) => { for (let k = 0; k < sec * 240; k++) { e.simT += DT; fn?.(); e.step(e.simT, DT); } };
  run(3, () => {});
  assert.equal(sc.state, 'cue', 'siperde bekleyince ok yanmalı');
  // Siperdeyken düşman görünmez; tam kafasına nişan alınsa bile mermi sipere gelir
  sc._updateWorld();
  assert.equal(sc._occluded(sc.headW), true);
  aimAt(e, sc.headW);
  e.simT += 0.3;
  sc.mouseDown(0, e.simT);
  assert.equal(sc.results.length, 0, 'siper arkası vuruş sayılmamalı');
  // Doğru tarafa çık: görünür olur
  sc.keyDown(sc.side < 0 ? 'KeyA' : 'KeyD');
  for (let k = 0; k < 480 && !sc.visible; k++) { e.simT += DT; e.step(e.simT, DT); }
  assert.ok(sc.visible, 'çıkınca düşman görünmeli');
  assert.ok(Math.abs(sc.px) < 2.2, `birkaç adımda görünmeli (px ${sc.px.toFixed(2)})`);
  // Düşmana bakıp beklersen düşman ateş eder
  run(sc.p.enemyRT + 0.1);
  assert.equal(sc.deaths, 1, 'geç kalan oyuncu vurulmalı');
});

test('refleks: 100 ms altı vuruş tahmin sayılır, tepki ortalamasına girmez', () => {
  const e = makeHeadlessEngine();
  const sc = createMode('reflex', e, { game: 'cs2', duration: 30, seed: 3, sfx: silent });
  e.setScenario(sc);
  sc.preview();
  sc.begin();
  for (let k = 0; k < 2400 && !sc.tg; k++) {
    e.simT += DT;
    e.step(e.simT, DT);
  }
  assert.ok(sc.tg, 'hedef çıkmalı');
  aimAt(e, sc.tg.pos);
  sc.mouseDown(0, sc.t0 + sc.tg.t0 + 0.05);
  assert.equal(sc.guesses, 1);
  assert.equal(sc.reacts.length, 0);
  const rows = sc.summary();
  assert.equal(rows.find((r) => r[0] === 'Vurulan')[1], '1 / 1');
});
