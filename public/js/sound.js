/* 轻量界面音效：WebAudio 合成，不依赖素材文件 */
let ctx = null;
let enabled = true;

try {
  enabled = localStorage.getItem('karuta.sound') !== 'off';
} catch { /* ignore */ }

function ensureContext() {
  if (!enabled) return null;
  try {
    if (!ctx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      ctx = new Ctx();
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  } catch {
    return null;
  }
}

function tone({ freq = 440, dur = 0.08, type = 'square', gain = 0.025, delay = 0, slide = 0 }) {
  const ac = ensureContext();
  if (!ac) return;
  const t0 = ac.currentTime + delay;
  const osc = ac.createOscillator();
  const amp = ac.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (slide) osc.frequency.exponentialRampToValueAtTime(Math.max(40, freq + slide), t0 + dur);
  amp.gain.setValueAtTime(0.0001, t0);
  amp.gain.exponentialRampToValueAtTime(gain, t0 + 0.008);
  amp.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(amp).connect(ac.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.02);
}

export const sfx = {
  click() {
    tone({ freq: 520, dur: 0.05, type: 'square', gain: 0.014 });
  },
  deal() {
    tone({ freq: 180, dur: 0.09, type: 'triangle', gain: 0.02 });
  },
  correct() {
    tone({ freq: 660, dur: 0.1, type: 'triangle', gain: 0.03 });
    tone({ freq: 880, dur: 0.16, type: 'triangle', gain: 0.028, delay: 0.09 });
    tone({ freq: 1320, dur: 0.22, type: 'sine', gain: 0.022, delay: 0.18 });
  },
  wrong() {
    tone({ freq: 220, dur: 0.16, type: 'sawtooth', gain: 0.018, slide: -70 });
    tone({ freq: 140, dur: 0.22, type: 'triangle', gain: 0.02, delay: 0.05 });
  },
  scan() {
    tone({ freq: 740, dur: 0.07, type: 'sine', gain: 0.018 });
    tone({ freq: 980, dur: 0.09, type: 'sine', gain: 0.018, delay: 0.12 });
  },
  finish() {
    [523, 659, 784, 1047].forEach((freq, i) => {
      tone({ freq, dur: 0.22, type: 'triangle', gain: 0.026, delay: i * 0.11 });
    });
  },
  back() {
    tone({ freq: 340, dur: 0.06, type: 'triangle', gain: 0.014, slide: -60 });
  },
};

export function isSoundEnabled() {
  return enabled;
}

export function setSoundEnabled(value) {
  enabled = Boolean(value);
  try {
    localStorage.setItem('karuta.sound', enabled ? 'on' : 'off');
  } catch { /* ignore */ }
  if (enabled) ensureContext();
}
