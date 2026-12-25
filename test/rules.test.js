import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Room, cleanName } from '../server/room.js';
import { createTask, applyAction, publicTask } from '../server/minigames.js';

function setup(n = 5) {
  const clock = { now: 0 };
  const sent = [];
  const room = new Room('TEST', { clock: () => clock.now, send: (id, m) => sent.push([id, m]), durationSeconds: 600 });
  for (let i = 0; i < n; i++) room.addPlayer(`J${i}`);
  const advance = (ms) => { for (let t = 0; t < ms; t += 250) { clock.now += 250; room.tick(); } };
  const play = () => { room.start(room.hostId); room.players.forEach((p) => room.ready(p.id)); };
  return { room, clock, advance, play, sent };
}
const loyalId = (room) => room.players.find((p) => p.id !== room.game.traitorId).id;

test('pseudos : nettoyés, 14 caractères, uniques sans tenir compte de la casse', () => {
  assert.equal(cleanName('  Jean\u0000\n  Michel  '), 'Jean Michel');
  assert.equal([...cleanName('x'.repeat(40))].length, 14);
  assert.equal(cleanName(null), '');
  const { room } = setup(1);
  assert.throws(() => room.addPlayer('j0'), /pris/);
});

test('il faut 4 joueurs, et seul l’hôte lance', () => {
  const { room } = setup(3);
  assert.throws(() => room.start(room.hostId), /4 joueurs/);
  room.addPlayer('quatre');
  assert.throws(() => room.start(2), /hôte/);
});

test('les métiers se répètent au-delà de 4 joueurs', () => {
  const { room, play } = setup(8);
  play();
  const count = {};
  room.players.forEach((p) => { count[p.job] = (count[p.job] || 0) + 1; });
  assert.deepEqual(Object.values(count), [2, 2, 2, 2]);
});

test('aucune solution dans la vue publique des tâches', () => {
  const elec = publicTask(createTask('electricien', 0, 0), 0);
  assert.equal(elec.order, undefined);
  assert.equal(publicTask(createTask('guetteur', 0, 0), 0).answer, undefined);
  const hack = createTask('hacker', 0, 0);
  assert.equal(publicTask(hack, hack.data.show + 1).sequence, null);
});

test('le serveur refuse les actions invalides ou hors délai', () => {
  const pickTask = createTask('crocheteur', 0, 0);
  assert.equal(applyAction(pickTask, { t: 9000 }, 1000, 1500), null); // futur
  assert.equal(applyAction(pickTask, { t: 100 }, 5000, 1500), null); // trop vieux
  assert.equal(applyAction(pickTask, { t: 'x' }, 1000, 1500), null);
  const hack = createTask('hacker', 0, 0);
  assert.equal(applyAction(hack, { sequence: hack.data.sequence }, 100, 1500), null); // trop tôt
  const elec = createTask('electricien', 0, 0);
  assert.equal(applyAction(elec, { wire: 99 }, 0, 1500), null);
});

test('une tâche expirée fait monter l’alarme et nomme le fautif', () => {
  const { room, advance, play, sent } = setup();
  play();
  advance(40_000);
  assert.ok(room.game.alarm > 0);
  assert.ok(sent.some(([, m]) => m.kind === 'fail' && m.timeout && m.name));
});

test('la réunion met le chrono en pause, une seule par joueur', () => {
  const { room, advance, play } = setup();
  play();
  advance(31_000);
  const id = loyalId(room);
  const before = room.gameTime();
  room.callMeeting(id);
  advance(30_000);
  assert.equal(room.gameTime(), before);
  advance(36_000);
  assert.equal(room.game.meeting, null);
  advance(61_000);
  assert.throws(() => room.callMeeting(id), /impossible/);
});

test('traître arrêté : plus de tâche ni de sabotage, l’alarme baisse', () => {
  const { room, advance, play } = setup();
  play();
  advance(31_000);
  room.game.alarm = 50;
  const traitor = room.game.traitorId;
  room.callMeeting(loyalId(room));
  room.players.forEach((p) => room.vote(p.id, traitor));
  assert.equal(room.game.alarm, 25);
  advance(30_000);
  assert.equal(room.game.seats.get(traitor).task, null);
  assert.throws(() => room.sabotage(traitor, loyalId(room), 'brouiller'), /interdite/);
  assert.equal(room.phase, 'playing');
});

test('temps écoulé : victoire du traître', () => {
  const { room, advance, play } = setup();
  play();
  room.game.balance = { ...room.game.balance, alarmPerFailure: 0 };
  advance(601_000);
  assert.equal(room.game.result.winner, 'traitor');
  assert.match(room.game.result.reason, /temps/);
});

test('au salon, un départ de l’hôte en désigne un autre', () => {
  const { room, advance } = setup();
  room.disconnect(1);
  advance(11_000);
  assert.equal(room.hostId, 2);
  room.leave(2);
  assert.equal(room.hostId, 3);
});
