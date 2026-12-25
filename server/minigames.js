// Génération et validation des mini-jeux. Le serveur garde la solution.
import { DIFFICULTY } from './rules.js';
import { rand, pick, shuffle, token } from './random.js';

const SYMBOLS = ['▲', '●', '■', '★', '♦', '✚', '☾', '⚡'];
export const WIRE_COLORS = [
  { id: 'rouge', label: 'Rouge', hex: '#ff4d5e' },
  { id: 'bleu', label: 'Bleu', hex: '#3d8bff' },
  { id: 'vert', label: 'Vert', hex: '#2fd27a' },
  { id: 'jaune', label: 'Jaune', hex: '#ffd23f' },
  { id: 'blanc', label: 'Blanc', hex: '#f4f4f4' },
  { id: 'violet', label: 'Violet', hex: '#b06cff' },
];
const ICON_PAIRS = [
  ['👮', '💂'], ['🐶', '🐺'], ['🔒', '🔓'], ['🕐', '🕑'], ['💰', '👜'],
  ['🌕', '🌖'], ['🚓', '🚕'], ['🔦', '🔧'], ['😐', '😑'], ['📹', '📷'],
];

// Position du curseur (0 à 1), aller-retour linéaire.
export function cursorPosition(t, period, offset) {
  const x = (((t + offset) % period) + period) % period / period;
  return x < 0.5 ? x * 2 : 2 - x * 2;
}

const generators = {
  crocheteur(d) {
    const zones = Array.from({ length: 3 }, () => {
      const start = 0.05 + (rand(1000) / 1000) * (0.9 - d.zone);
      return { start, end: start + d.zone };
    });
    return { period: d.period, offset: rand(d.period), zones, step: 0, lastTap: -Infinity };
  },
  hacker(d) {
    const keys = SYMBOLS.slice(0, d.symbols);
    return { keys, sequence: Array.from({ length: d.length }, () => pick(keys)), show: d.show };
  },
  electricien(d) {
    const wires = shuffle(WIRE_COLORS).slice(0, d.wires);
    return { wires, order: shuffle(wires.map((_, i) => i)), cut: [] };
  },
  guetteur(d) {
    const [a, b] = shuffle(pick(ICON_PAIRS));
    const answer = rand(d.cells);
    return {
      cols: d.cols,
      cells: Array.from({ length: d.cells }, (_, i) => (i === answer ? b : a)),
      answer,
    };
  },
};

export function createTask(job, phase, now) {
  const d = DIFFICULTY[job][phase];
  return { id: token(), job, start: now, limit: d.limit, sabotage: null, data: generators[job](d) };
}

// Retourne 'ok' (tâche réussie), 'ko' (ratée), 'progress' ou null (action refusée).
export function applyAction(task, action, now, tolerance) {
  const d = task.data;
  const elapsed = now - task.start;
  switch (task.job) {
    case 'crocheteur': {
      // Le téléphone indique l'instant de l'appui, pour compenser le réseau.
      // Le serveur n'accepte qu'un instant proche de sa propre horloge et
      // recalcule lui-même la position du curseur.
      const t = action.t;
      if (!Number.isFinite(t) || t < 0 || t > elapsed + tolerance / 4 || elapsed - t > tolerance) return null;
      if (t < d.lastTap + 150) return null;
      d.lastTap = t;
      const pos = cursorPosition(t, d.period, d.offset);
      const zone = d.zones[d.step];
      if (pos < zone.start || pos > zone.end) return 'ko';
      d.step += 1;
      return d.step >= d.zones.length ? 'ok' : 'progress';
    }
    case 'hacker': {
      const seq = action.sequence;
      if (!Array.isArray(seq) || seq.length !== d.sequence.length) return null;
      if (elapsed < d.show - tolerance) return null;
      return seq.every((s, i) => s === d.sequence[i]) ? 'ok' : 'ko';
    }
    case 'electricien': {
      const w = action.wire;
      if (!Number.isInteger(w) || w < 0 || w >= d.wires.length || d.cut.includes(w)) return null;
      if (d.order[d.cut.length] !== w) return 'ko';
      d.cut.push(w);
      return d.cut.length >= d.wires.length ? 'ok' : 'progress';
    }
    case 'guetteur': {
      const c = action.cell;
      if (!Number.isInteger(c) || c < 0 || c >= d.cells.length) return null;
      return c === d.answer ? 'ok' : 'ko';
    }
    default:
      return null;
  }
}

// Ce que le téléphone du joueur a le droit de voir. Jamais la solution :
// ni l'ordre des fils, ni la position de l'intrus.
export function publicTask(task, now) {
  const d = task.data;
  const base = {
    id: task.id,
    job: task.job,
    elapsed: now - task.start,
    limit: task.limit,
    sabotage: task.sabotage,
  };
  switch (task.job) {
    case 'crocheteur':
      return { ...base, period: d.period, offset: d.offset, zones: d.zones, step: d.step };
    case 'hacker':
      // La suite n'est envoyée que pendant la mémorisation.
      return {
        ...base,
        keys: d.keys,
        length: d.sequence.length,
        show: d.show,
        sequence: now - task.start < d.show ? d.sequence : null,
      };
    case 'electricien':
      return { ...base, wires: d.wires, cut: d.cut };
    case 'guetteur':
      return { ...base, cols: d.cols, cells: d.cells };
    default:
      return base;
  }
}
