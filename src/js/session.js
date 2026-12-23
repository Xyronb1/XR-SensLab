// Test oturumu yöneticisi: plan adımlarını sırayla oynatır, verileri toplar,
// her uyarlanır blokta denenecek sensi o ana kadarki sonuçlardan seçer.
import { createScenario } from './scenarios.js';
import { analyzeRun, analyzeSession, hasEnoughData, planNextBlock } from './analysis.js';
import { createMode } from './training.js';
import { LENGTHS, GAME_WEIGHTS, SCENARIO_META, ALL_MODES, countRuns, RUN_OVERHEAD_SEC, BREAK_SEC, BLOCK_INTRO_SEC } from './protocol.js';
import { degPerCount } from './games.js';

/** Bir koşuda bundan az nişan hareketi (derece) = mouse kıpırdamadı sayılır. */
export const MIN_TRAVEL_DEG = 3;
const LOW_FPS = 55;

export const ABORT = Symbol('abort');
export const FINISH_EARLY = Symbol('finish-early');
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

export class TestSession {
  /**
   * @param {object} o { engine, ui, settings, plan, sfx }
   */
  constructor(o) {
    this.engine = o.engine;
    this.ui = o.ui;
    this.settings = o.settings;
    this.plan = o.plan;
    this.sfx = o.sfx;
    this.game = this.settings.game;
    this.baseSens = Number(this.settings.sens[this.game]);
    this.baseSensY = this.game === 'fortnite' ? Number(this.settings.sensY.fortnite) || this.baseSens : this.baseSens;
    this.base = degPerCount(this.game, this.baseSens, this.baseSensY);
    this.weights = GAME_WEIGHTS[this.game];
    this.totalRuns = countRuns(this.plan);
    this.results = [];
    this.order = 0;
    this.labels = new Map();
    this.settled = false; // sonuç netleştiği için kalan bloklar atlandı mı
    this.lastMult = null;
    this.current = null; // { scenario, step, mult }
    this.phase = 'warmup';
    this._interrupt = null;
    this.startedAt = Date.now();
  }

  // -------------------------------------------------------------- yardımcılar
  label(mult) {
    const k = mult.toFixed(4);
    if (!this.labels.has(k)) this.labels.set(k, LETTERS[this.labels.size % LETTERS.length]);
    return this.labels.get(k);
  }

  resolveMult(st) {
    if (st.resolvedMult != null) return st.resolvedMult;
    if (st.mult != null) return st.mult;
    const block = { scenarios: st.scenarios, dur: st.runDur, t: this.order / this.totalRuns };
    const next = planNextBlock(this.results, this.weights, block, { seed: this.plan.seed + st.blockNo, lastMult: this.lastMult });
    st.regret = next.regret;
    return next.mult;
  }

  /** Öneri yeterince netleştiyse kalan uyarlanır bloklara gerek yok. */
  isSettled(st) {
    const limit = LENGTHS[this.plan.lengthId]?.settle;
    if (!limit || st.multRef?.kind !== 'adapt') return false;
    st.resolvedMult = this.resolveMult(st);
    return st.regret < limit;
  }

  remainingSec() {
    let s = 0;
    let started = false;
    for (let i = this.stepIndex ?? 0; i < this.plan.steps.length; i++) {
      const st = this.plan.steps[i];
      if (st.type === 'block') {
        let n = st.scenarios.length;
        if (!started && this.current && st === this.current.step) {
          n = st.scenarios.length - this.current.index - 1;
          s += this.current.sc ? this.current.sc.timeLeft() : st.runDur;
        } else s += BLOCK_INTRO_SEC;
        s += n * (st.runDur + RUN_OVERHEAD_SEC);
        started = true;
      } else if (st.type === 'break' && i > (this.stepIndex ?? 0)) s += BREAK_SEC * 0.75;
    }
    return s;
  }

  hudInfo() {
    const c = this.current;
    return {
      phase: this.phase,
      progress: this.order / this.totalRuns,
      runIndex: this.order,
      totalRuns: this.totalRuns,
      remaining: this.remainingSec(),
      scenario: c ? SCENARIO_META[c.id].name : '',
      timeLeft: c?.sc ? c.sc.timeLeft() : 0,
      stats: c?.sc?.active ? c.sc.liveStats() : [],
      label: c ? (this.phase === 'warmup' ? 'Isınma' : `Sens ${this.label(c.mult)}`) : '',
    };
  }

  /** Pointer lock kaybolunca (ESC) çağrılır. */
  onLockLost() {
    this._interrupt?.();
  }

  // -------------------------------------------------------------- akış
  async run() {
    try {
      for (let i = 0; i < this.plan.steps.length; i++) {
        this.stepIndex = i;
        const st = this.plan.steps[i];
        // Mola ve aşama kartından önce bak: netleştiyse oyuncu boşuna bekletilmesin
        const upcoming = st.phase === 'adapt' || st.type === 'break' ? this.plan.steps.slice(i).find((x) => x.type === 'block') : null;
        if (upcoming && this.isSettled(upcoming)) {
          this.settled = true;
          break;
        }
        if (st.type === 'phase') {
          this.phase = st.phase;
          await this.ui.phaseCard(st, this);
        } else if (st.type === 'break') {
          await this.ui.breakCard(st.seconds, this);
        } else if (st.type === 'block') {
          await this.runBlock(st);
        } else if (st.type === 'done') break;
      }
      return this.finish(false);
    } catch (e) {
      if (e === FINISH_EARLY) return this.finish(true);
      if (e === ABORT) return { aborted: true };
      throw e;
    } finally {
      this.engine.setScenario(null);
      this.current = null;
    }
  }

  async runBlock(st) {
    const mult = this.resolveMult(st);
    st.resolvedMult = mult;
    this.lastMult = mult;
    this.engine.setSensitivity(this.base.x * mult, this.base.y * mult);
    const blocks = this.plan.steps.filter((s) => s.type === 'block');
    await this.ui.blockCard({
      title: st.phase === 'warmup' ? 'Isınma' : `Sens ${this.label(mult)}`,
      blockNo: blocks.indexOf(st) + 1,
      blockTotal: blocks.length,
      scenarios: st.scenarios,
      runDur: st.runDur,
      phase: st.phase,
    }, this);
    for (let i = 0; i < st.scenarios.length; i++) {
      let done = false;
      for (let attempt = 0; !done; attempt++) done = await this.runScenario(st, i, mult, attempt);
    }
  }

  async runScenario(st, index, mult, attempt = 0) {
    const id = st.scenarios[index];
    const sc = createScenario(id, this.engine, {
      game: this.game,
      duration: st.runDur,
      seed: (this.plan.seed + this.order * 7919 + index * 104729 + attempt * 15485863) >>> 0,
      sfx: this.sfx,
    });
    this.current = { id, step: st, index, mult, sc };
    this.engine.setScenario(sc);
    sc.preview();
    const go = await this.ui.countdown(SCENARIO_META[id], this);
    if (!go) return this.handlePause(sc);
    sc.begin();
    this.sfx.go();
    const outcome = await new Promise((resolve) => {
      sc.onEnd = () => resolve('end');
      this._interrupt = () => resolve('pause');
      if (!this.engine.locked) resolve('pause');
    });
    this._interrupt = null;
    if (outcome === 'pause') return this.handlePause(sc);

    const data = sc.finish();
    this.engine.setScenario(null);

    // --- Geçerlilik kontrolleri: hareketsiz / hiç ateş etmeyen koşu sayılmaz ---
    const kind = SCENARIO_META[id].kind;
    const noMove = (sc.travel || 0) < MIN_TRAVEL_DEG;
    const noClick = kind !== 'track' && sc.inputClicks === 0;
    if (noMove || noClick) {
      this.inactive = (this.inactive || 0) + 1;
      const why = noMove ? 'Mouse hareketi algılanmadı' : 'Hiç ateş edilmedi';
      if (this.inactive >= 2) {
        this.inactive = 0;
        this.engine.unlock();
        const canFinish = hasEnoughData(this.results);
        const c = await this.ui.alertCard?.({
          title: noMove ? 'Mouse hareket etmiyor' : 'Ateş edilmiyor',
          text: noMove
            ? 'Son 2 koşuda mouse hareketi algılanmadı. Mouse bağlı ve pencere odakta mı? Bu koşular sonuca katılmadı; devam edince aynı koşu tekrar başlar.'
            : 'Son 2 koşuda hiç tıklamadın. Hedefleri sol tıkla vurman gerekiyor. Bu koşular sonuca katılmadı; devam edince aynı koşu tekrar başlar.',
          canFinish,
        }, this);
        if (c === 'quit') throw ABORT;
        if (c === 'finish') throw FINISH_EARLY;
      } else {
        this.ui.notice?.(`${why}: koşu sayılmadı, tekrar oynanacak.`);
      }
      return false; // aynı koşuyu tekrar oynat
    }
    this.inactive = 0;
    // Düşük FPS: sonuçların doğruluğunu bozar, bir kez uyar
    if (!this.fpsWarned && this.engine.fps > 0 && this.engine.fps < LOW_FPS) {
      this.fpsWarned = true;
      this.ui.notice?.(`FPS düşük (${Math.round(this.engine.fps)}). Arka plandaki ağır uygulamaları kapat; düşük FPS sonucu etkileyebilir.`);
    }
    const run = {
      id: `run${this.order}`,
      scenario: id,
      mult,
      phase: st.phase,
      block: st.blockNo,
      order: this.order,
      tNorm: this.order / this.totalRuns,
      duration: st.runDur,
      ...data,
    };
    const res = analyzeRun(run);
    this.results.push(res);
    // Tıklanıyor ama hiç isabet yok (2 koşu üst üste): sens çok farklı veya mouse/oyun ayarı sorunu
    if (kind === 'click' && sc.inputClicks >= 3 && res.metrics && res.metrics.acc === 0) {
      this.zeroHits = (this.zeroHits || 0) + 1;
      if (this.zeroHits >= 2) {
        this.zeroHits = 0;
        this.engine.unlock();
        const c = await this.ui.alertCard?.({
          title: 'Hiç isabet yok',
          text: "Son 2 tıklama koşusunda hedefleri hiç vuramadın. Ayarlar'daki oyun ve sens doğru mu? Mouse DPI'ını testten önce değiştirdiysen eski haline al. Koşular sayıldı; devam edebilirsin.",
          canFinish: hasEnoughData(this.results),
        }, this);
        if (c === 'quit') throw ABORT;
        if (c === 'finish') throw FINISH_EARLY;
      }
    } else if (kind === 'click') this.zeroHits = 0;
    this.order++;
    this.sfx.done();
    await this.ui.runFlash(res, this);
    return true;
  }

  async handlePause(sc) {
    this._interrupt = null;
    sc.dispose();
    this.engine.setScenario(null);
    const canFinish = hasEnoughData(this.results);
    const choice = await this.ui.pauseCard({ canFinish }, this);
    if (choice === 'finish') throw FINISH_EARLY;
    if (choice === 'quit') throw ABORT;
    return false; // koşuyu baştan tekrar et
  }

  finish(early) {
    this.engine.unlock();
    const res = analyzeSession(this.results, this.weights, { seed: this.plan.seed });
    return {
      aborted: false,
      early,
      settled: this.settled,
      res,
      results: this.results,
      game: this.game,
      baseSens: this.baseSens,
      baseSensY: this.baseSensY,
      lengthId: this.plan.lengthId,
      startedAt: this.startedAt,
      endedAt: Date.now(),
    };
  }
}

/** Serbest antrenman: tek senaryo, tek koşu. */
export class TrainingSession {
  constructor(o) {
    this.engine = o.engine;
    this.ui = o.ui;
    this.sfx = o.sfx;
    this.game = o.game;
    this.id = o.scenario;
    this.duration = o.duration;
    this.degX = o.degX;
    this.degY = o.degY;
    this.weapon = o.weapon || null;
    this.current = null;
    this._interrupt = null;
  }

  hudInfo() {
    const sc = this.current?.sc;
    return {
      phase: 'training',
      progress: sc ? 1 - sc.timeLeft() / this.duration : 0,
      remaining: sc ? sc.timeLeft() : this.duration,
      scenario: ALL_MODES[this.id].name,
      timeLeft: sc ? sc.timeLeft() : this.duration,
      stats: sc?.active ? sc.liveStats() : [],
      label: 'Antrenman',
    };
  }

  onLockLost() {
    this._interrupt?.();
  }

  async run() {
    this.engine.setSensitivity(this.degX, this.degY);
    try {
      for (;;) {
        const sc = createMode(this.id, this.engine, { game: this.game, duration: this.duration, seed: (Date.now() & 0x7fffffff) >>> 0, sfx: this.sfx, weapon: this.weapon || undefined });
        this.current = { id: this.id, sc };
        this.engine.setScenario(sc);
        sc.preview();
        const go = await this.ui.countdown(ALL_MODES[this.id], this);
        let outcome = 'pause';
        if (go) {
          sc.begin();
          this.sfx.go();
          outcome = await new Promise((resolve) => {
            sc.onEnd = () => resolve('end');
            this._interrupt = () => resolve('pause');
            if (!this.engine.locked) resolve('pause');
          });
        }
        this._interrupt = null;
        if (outcome === 'pause') {
          sc.dispose();
          this.engine.setScenario(null);
          const c = await this.ui.pauseCard({ canFinish: false, training: true }, this);
          if (c === 'quit') return { aborted: true };
          continue;
        }
        const data = sc.finish();
        this.engine.setScenario(null);
        const idle = (sc.travel || 0) < MIN_TRAVEL_DEG;
        const res = data.summary
          ? { scenario: this.id, kind: 'training', rows: data.summary }
          : analyzeRun({ id: 'train', scenario: this.id, mult: 1, phase: 'training', duration: this.duration, ...data });
        if (sc.gun) res.weaponName = sc.gun.w.name;
        if (idle) res.warning = 'Mouse hareketi algılanmadı: bu sonuç geçersiz. Mouse bağlı ve pencere odakta mı?';
        this.sfx.done();
        this.engine.unlock();
        const again = await this.ui.trainingResult(res, this);
        if (!again) return { aborted: false };
      }
    } finally {
      this.engine.setScenario(null);
      this.current = null;
    }
  }
}
