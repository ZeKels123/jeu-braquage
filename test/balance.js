// Équilibrage : joue des centaines de parties avec une horloge simulée.
import assert from 'node:assert/strict';
import { Room } from '../server/room.js';
import { cursorPosition } from '../server/minigames.js';

// Durées humaines typiques (ms) pour finir chaque mini-jeu.
const THINK = { crocheteur: [5000, 11000], hacker: [7000, 13000], electricien: [8000, 18000], guetteur: [3000, 9000] };
const between = ([a, b]) => a + Math.random() * (b - a);

// Rejoue la bonne (ou une mauvaise) action à partir de la solution gardée par le serveur.
function answer(room, id, ok) {
  const s = room.game.seats.get(id);
  const task = s.task;
  const d = task.data;
  const act = (data) => room.taskAction(id, { taskId: task.id, ...data });
  if (task.job === 'hacker') {
    const wrong = d.keys.find((k) => k !== d.sequence[0]);
    act({ sequence: ok ? d.sequence : [wrong, ...d.sequence.slice(1)] });
  } else if (task.job === 'guetteur') {
    act({ cell: ok ? d.answer : (d.answer + 1) % d.cells.length });
  } else if (task.job === 'electricien') {
    for (const w of ok ? d.order : [d.order[1]]) if (s.task === task) act({ wire: w });
  } else {
    const elapsed = room.gameTime() - task.start;
    for (let t = elapsed - 1400; t <= elapsed && s.task === task; t += 10) {
      const z = d.zones[d.step];
      const pos = cursorPosition(t, d.period, d.offset);
      if (t >= d.lastTap + 150 && (pos >= z.start && pos <= z.end) === ok) act({ t });
    }
  }
}

export function playOne(players, { loyalRate, traitorRate }) {
  let now = 0;
  const room = new Room('TEST', { clock: () => now, send: () => {}, durationSeconds: 600 });
  for (let i = 0; i < players; i++) room.addPlayer(`J${i}`);
  room.start(room.hostId);
  for (const p of room.players) room.ready(p.id);
  const due = new Map();
  while (room.phase === 'playing') {
    now += 250;
    room.tick();
    for (const p of room.players) {
      const task = room.game.seats.get(p.id).task;
      if (!task) continue;
      if (!due.has(task.id)) {
        // Le résultat est tiré une seule fois par tâche.
        const rate = p.id === room.game.traitorId ? traitorRate : loyalRate;
        due.set(task.id, { at: now + between(THINK[task.job]), ok: Math.random() < rate });
      } else if (now >= due.get(task.id).at) answer(room, p.id, due.get(task.id).ok);
    }
  }
  return { ...room.game.result, minutes: room.game.result.at / 60000 };
}

const runs = 200;
const scenarios = [
  ['bonne équipe (85 %), traître discret', { loyalRate: 0.85, traitorRate: 0.5 }],
  ['équipe moyenne (75 %), traître discret', { loyalRate: 0.75, traitorRate: 0.5 }],
  ['excellente équipe (95 %), traître discret', { loyalRate: 0.95, traitorRate: 0.6 }],
  ['équipe faible (55 %)', { loyalRate: 0.55, traitorRate: 0.3 }],
  ['bonne équipe, traître flagrant jamais arrêté', { loyalRate: 0.85, traitorRate: 0 }],
];
const summary = [];
for (const [label, rates] of scenarios) {
  console.log(`\n${label}`);
  for (let n = 4; n <= 8; n++) {
    const games = Array.from({ length: runs }, () => playOne(n, rates));
    const wins = games.filter((g) => g.winner === 'team');
    const times = wins.map((g) => g.minutes).sort((a, b) => a - b);
    const median = times[Math.floor(times.length / 2)];
    summary.push({ label, n, rate: wins.length / runs, median });
    console.log(`  ${n} joueurs : équipe ${Math.round((wins.length / runs) * 100)} %`
      + (median ? `, coffre ouvert en ${median.toFixed(1)} min (médiane)` : ''));
  }
}
for (const s of summary.filter((x) => x.label.startsWith('bonne équipe (85'))) {
  assert.ok(s.rate >= 0.85, `${s.n} joueurs : une bonne équipe doit gagner (${s.rate})`);
  assert.ok(s.median >= 7 && s.median <= 9, `${s.n} joueurs : ${s.median} min hors de 7 à 9`);
}
console.log('\nÉquilibrage OK.');
