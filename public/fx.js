// Sons courts (WebAudio) et vibrations, avec option pour couper le son.
let ctx = null;
let muted = localStorage.getItem('braquage.muet') === '1';

export const isMuted = () => muted;

export function toggleMute() {
  muted = !muted;
  localStorage.setItem('braquage.muet', muted ? '1' : '0');
  return muted;
}

// Les navigateurs n'autorisent l'audio qu'après un geste de l'utilisateur.
export function unlockAudio() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!ctx && Ctx) ctx = new Ctx();
  if (ctx?.state === 'suspended') ctx.resume();
}

const SOUNDS = {
  tap: [[520, 0.04]],
  ok: [[660, 0.08], [990, 0.12]],
  ko: [[220, 0.15], [140, 0.22]],
  task: [[440, 0.07]],
  alarm: [[880, 0.12], [620, 0.12], [880, 0.12]],
  meeting: [[500, 0.2], [500, 0.2], [750, 0.3]],
  win: [[523, 0.12], [659, 0.12], [784, 0.12], [1046, 0.3]],
  lose: [[392, 0.18], [311, 0.18], [233, 0.4]],
};
const BUZZ = {
  tap: 10, ok: 40, ko: [80, 50, 80], task: 30, alarm: [60, 40, 60], meeting: [200, 80, 200], win: [100, 50, 200], lose: 400,
};

export function fx(name) {
  if (navigator.vibrate && navigator.userActivation?.hasBeenActive !== false) navigator.vibrate(BUZZ[name]);
  if (muted || !ctx) return;
  let at = ctx.currentTime;
  for (const [freq, length] of SOUNDS[name]) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = name === 'ko' || name === 'lose' ? 'sawtooth' : 'triangle';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.14, at);
    gain.gain.exponentialRampToValueAtTime(0.001, at + length);
    osc.connect(gain).connect(ctx.destination);
    osc.start(at);
    osc.stop(at + length);
    at += length;
  }
}
