// Interfaces des quatre mini-jeux. Le serveur décide ; ici on affiche et on envoie les gestes.
import { fx } from './fx.js';

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    // setProperty : nécessaire pour les variables CSS (--cols, --wire).
    else if (key === 'style') for (const [k, v] of Object.entries(value)) el.style.setProperty(k, v);
    else el.setAttribute(key, value === true ? '' : value);
  }
  // Toujours du texte, jamais de HTML : les pseudos sont inoffensifs.
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : String(child));
  }
  return el;
}

export const TITLES = {
  crocheteur: 'Crochète la serrure',
  hacker: 'Pirate le terminal',
  electricien: 'Coupe les fils',
  guetteur: "Repère l'intrus",
};

// « pointerdown » : réaction immédiate, sans le délai du clic.
const press = (fn) => ({
  onpointerdown: (e) => { e.preventDefault(); fn(); },
  onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(); } },
});

function cursorPosition(t, period, offset) {
  const x = ((t + offset) % period) / period;
  return x < 0.5 ? x * 2 : 2 - x * 2;
}

const builders = {
  crocheteur(task, send, startedAt) {
    let step = task.step;
    let lastTap = -1000;
    let over = false;
    const zone = h('div', { class: 'zone' });
    const cursor = h('div', { class: 'cursor' });
    const dots = task.zones.map(() => h('span', { class: 'dot' }));
    const paint = () => {
      dots.forEach((d, i) => d.classList.toggle('on', i < step));
      const z = task.zones[Math.min(step, task.zones.length - 1)];
      zone.style.left = `${z.start * 100}%`;
      zone.style.width = `${(z.end - z.start) * 100}%`;
    };
    const frame = () => {
      if (!cursor.isConnected && over) return;
      cursor.style.left = `${cursorPosition(performance.now() - startedAt, task.period, task.offset) * 100}%`;
      if (!over) requestAnimationFrame(frame);
    };
    const tap = () => {
      const t = performance.now() - startedAt;
      if (over || t - lastTap < 200) return;
      lastTap = t;
      send({ t: Math.round(t) });
      const pos = cursorPosition(t, task.period, task.offset);
      const z = task.zones[step];
      if (pos >= z.start && pos <= z.end) { step += 1; fx('tap'); paint(); }
      if (step >= task.zones.length || pos < z.start || pos > z.end) over = true;
    };
    paint();
    requestAnimationFrame(frame);
    return {
      node: h('div', { class: 'pick' },
        h('div', { class: 'dots' }, dots),
        h('div', { class: 'track' }, zone, cursor),
        h('button', { class: 'big primary', ...press(tap) }, 'STOP')),
      stop: () => { over = true; },
    };
  },

  hacker(task, send, startedAt) {
    const typed = [];
    let sent = false;
    const screen = h('div', { class: 'code' });
    const hint = h('p', { class: 'hint' });
    const keys = h('div', { class: 'keys' });
    const erase = h('button', { class: 'ghost', ...press(() => { if (!sent) { typed.pop(); paint(); } }) }, '⌫ Effacer');
    let memorizing = !!task.sequence && performance.now() - startedAt < task.show;
    const paint = () => {
      hint.textContent = memorizing ? 'Mémorise la suite' : 'Retape la suite';
      const cells = memorizing
        ? task.sequence
        : Array.from({ length: task.length }, (_, i) => typed[i] ?? '·');
      screen.replaceChildren(...cells.map((s) => h('span', {}, s)));
      keys.classList.toggle('off', memorizing);
      erase.hidden = memorizing;
    };
    keys.append(...task.keys.map((symbol) => h('button', {
      class: 'key',
      ...press(() => {
        if (memorizing || sent) return;
        typed.push(symbol);
        fx('tap');
        paint();
        if (typed.length === task.length) { sent = true; send({ sequence: typed }); }
      }),
    }, symbol)));
    paint();
    let timer = null;
    if (memorizing) {
      timer = setTimeout(() => { memorizing = false; paint(); }, task.show - (performance.now() - startedAt));
    }
    return { node: h('div', {}, hint, screen, keys, erase), stop: () => clearTimeout(timer) };
  },

  electricien(task, send) {
    const cut = new Set(task.cut);
    const who = h('b', {}, task.dictatorName ?? '…');
    const wires = task.wires.map((w, i) => {
      const button = h('button', {
        class: `wire${cut.has(i) ? ' cut' : ''}`,
        'data-color': w.id,
        style: { '--wire': w.hex },
        ...press(() => {
          if (cut.has(i)) return;
          cut.add(i);
          button.classList.add('cut');
          fx('tap');
          send({ wire: i });
        }),
      }, h('span', { class: 'line' }), h('span', { class: 'label' }, w.label));
      return button;
    });
    return {
      node: h('div', {},
        h('p', { class: 'hint' }, 'Demande l’ordre à ', who, ' et coupe.'),
        h('div', { class: 'wires' }, wires)),
      update: (next) => { who.textContent = next.dictatorName ?? '…'; },
    };
  },

  guetteur(task, send) {
    let sent = false;
    return {
      node: h('div', {},
        h('p', { class: 'hint' }, 'Touche l’icône différente.'),
        h('div', { class: 'grid', style: { '--cols': task.cols } }, task.cells.map((icon, i) => h('button', {
          class: 'cell',
          ...press(() => { if (!sent) { sent = true; send({ cell: i }); } }),
        }, icon)))),
    };
  },
};

// Construit la tâche une seule fois ; les états suivants ne la reconstruisent pas.
export function buildTask(task, sendAction) {
  const startedAt = performance.now() - task.elapsed;
  const send = (data) => sendAction({ type: 'task', taskId: task.id, ...data });
  const game = builders[task.job](task, send, startedAt);
  const bar = h('i');
  const remaining = Math.max(0, task.limit - task.elapsed);
  bar.style.animation = `drain ${task.limit}ms linear ${-task.elapsed}ms forwards`;
  bar.dataset.remaining = String(remaining);
  const sabotage = task.sabotage
    ? h('p', { class: 'sabotaged' }, task.sabotage === 'brouiller' ? '📡 Écran brouillé !' : '🙃 Écran retourné !')
    : null;
  const node = h('section', { class: 'task' },
    h('h2', {}, TITLES[task.job]),
    h('div', { class: 'timer' }, bar),
    sabotage,
    h('div', { class: `play ${task.sabotage ?? ''}` }, game.node));
  return { id: task.id, node, update: game.update ?? (() => {}), stop: game.stop ?? (() => {}) };
}
