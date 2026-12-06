// Sentezlenmiş ses efektleri (harici dosya yok, gecikmesiz WebAudio).
export class Sfx {
  constructor() {
    this.ctx = null;
    this.volume = 0.5;
    this.enabled = true;
  }

  _ensure() {
    if (!this.ctx) {
      try {
        this.ctx = new AudioContext({ latencyHint: 'interactive' });
      } catch {
        this.enabled = false;
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  }

  _blip({ freq = 1000, freq2 = null, dur = 0.06, type = 'sine', gain = 0.3, noise = false }) {
    if (!this.enabled || this.volume <= 0) return;
    const ctx = this._ensure();
    if (!ctx) return;
    const t = ctx.currentTime;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain * this.volume), t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    g.connect(ctx.destination);
    if (noise) {
      const len = Math.floor(ctx.sampleRate * dur);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const f = ctx.createBiquadFilter();
      f.type = 'bandpass';
      f.frequency.value = freq;
      f.Q.value = 0.8;
      src.connect(f);
      f.connect(g);
      src.start(t);
      src.stop(t + dur);
      return;
    }
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (freq2) o.frequency.exponentialRampToValueAtTime(freq2, t + dur);
    o.connect(g);
    o.start(t);
    o.stop(t + dur + 0.01);
  }

  hit() {
    this._blip({ freq: 1500, freq2: 2300, dur: 0.07, type: 'triangle', gain: 0.35 });
  }
  miss() {
    this._blip({ freq: 220, freq2: 160, dur: 0.07, type: 'sine', gain: 0.18 });
  }
  kill() {
    this._blip({ freq: 900, freq2: 1800, dur: 0.12, type: 'square', gain: 0.16 });
  }
  shot() {
    this._blip({ freq: 1800, dur: 0.045, noise: true, gain: 0.22 });
  }
  tick() {
    this._blip({ freq: 700, dur: 0.05, type: 'sine', gain: 0.22 });
  }
  go() {
    this._blip({ freq: 1100, freq2: 1500, dur: 0.14, type: 'sine', gain: 0.28 });
  }
  done() {
    this._blip({ freq: 660, freq2: 990, dur: 0.22, type: 'triangle', gain: 0.25 });
  }
}

export const sfx = new Sfx();
