// Test oturumu geçerlilik kontrolleri: hareketsiz (AFK) oyuncu ve hiç ateş etmeyen oyuncu.
import test from 'node:test';
import assert from 'node:assert/strict';
import { TestSession } from '../src/js/session.js';
import { buildPlan } from '../src/js/protocol.js';
import { makeHeadlessEngine, silentSfx } from './sim/headless.mjs';

const DT = 1 / 120;

/** Planı başsız oynatır; act(e, sc) her adımda oyuncu davranışını uygular. */
async function playSession(act, alertAnswer = 'quit', onAlert = null) {
  const e = makeHeadlessEngine();
  const plan = buildPlan('cs2', 'quick', 7);
  const settings = { game: 'cs2', sens: { cs2: 1.3 }, sensY: {} };
  const log = { alerts: [], notices: [] };
  const ui = {
    phaseCard: async () => {},
    blockCard: async () => {},
    breakCard: async () => {},
    runFlash: async () => {},
    pauseCard: async () => 'quit',
    countdown: async () => true,
    alertCard: async (o) => {
      log.alerts.push(o);
      onAlert?.(o);
      return alertAnswer;
    },
    notice: (m) => log.notices.push(m),
  };
  const sess = new TestSession({ engine: e, ui, settings, plan, sfx: silentSfx });
  let stop = false;
  const pump = new Promise((resolve) => {
    const tick = () => {
      if (stop) return resolve();
      const sc = e.scenario;
      if (sc && sc.active) {
        for (let k = 0; k < 1200 && sc.active; k++) {
          e.simT += DT;
          act(e, sc, e.simT);
          e.step(e.simT, DT);
        }
      }
      setImmediate(tick);
    };
    tick();
  });
  const out = await sess.run();
  stop = true;
  await pump;
  return { out, sess, log };
}

test('AFK: mouse hiç kıpırdamazsa 1. koşuda uyarı yazısı, 2. koşuda uyarı kartı; koşular sayılmaz', async () => {
  const { out, sess, log } = await playSession(() => {});
  assert.equal(out.aborted, true, 'uyarı kartında "çık" seçilince test biter');
  assert.equal(log.alerts.length, 1);
  assert.match(log.alerts[0].title, /hareket etmiyor/);
  assert.equal(log.notices.length, 1, '1. hareketsiz koşuda sadece uyarı yazısı');
  assert.equal(sess.results.length, 0, 'hareketsiz koşular sonuca katılmaz');
});

test('mouse oynatıp hiç tıklamayan oyuncu "ateş edilmiyor" uyarısı alır', async () => {
  // Isınma ilk senaryosu tıklama senaryosu (CS2: flick); yavaşça sağa sola bak
  const { log, sess } = await playSession((e, sc, t) => {
    e.yaw = Math.sin(t * 2) * 20;
  });
  assert.equal(log.alerts.length, 1);
  assert.match(log.alerts[0].title, /Ateş edilmiyor/);
  assert.equal(sess.results.length, 0);
});

test('uyarıdan sonra "devam" seçilir ve oyuncu oynamaya başlarsa koşular sayılır, test biter', async () => {
  let woke = false;
  let n = 0;
  const { out, log } = await playSession((e, sc, t) => {
    if (!woke) return;
    e.yaw = Math.sin(t * 3) * 15;
    if (++n % 40 === 0) {
      sc.mouseDown?.(0, t);
      sc.mouseUp?.(0, t);
    }
  }, 'resume', () => {
    woke = true;
  });
  assert.equal(out.aborted, false);
  assert.ok(log.alerts.length >= 1);
  assert.ok(out.results.length >= 20, `sayılan koşu ${out.results.length}`);
});

test('uyarlanır test: sensler sonuca göre seçilir, netleşince kalan bloklar atlanır', async () => {
  const { runSession } = await import('./sim/headless.mjs');
  let settled = 0;
  for (const seed of [1, 2, 3]) {
    const { out, sess } = await runSession({ game: 'cs2', lengthId: 'long', baseSens: 1.3, seed, yaw: 0.022 });
    const adapt = out.results.filter((r) => r.phase === 'adapt');
    assert.ok(adapt.every((r) => r.mult >= 0.39 && r.mult <= 2.51), 'aday sens sınırlar içinde');
    if (out.settled) {
      settled++;
      assert.ok(out.results.length < sess.totalRuns, 'netleşen test daha kısa sürer');
    } else assert.equal(out.results.length, sess.totalRuns);
  }
  assert.ok(settled >= 1, 'tutarlı oyuncuda uzun test erken netleşmeli');
});
