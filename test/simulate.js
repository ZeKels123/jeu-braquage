// Partie entière à 5 joueurs contre le vrai serveur, par WebSocket.
// L'horloge du jeu est accélérée : environ 1 minute réelle au lieu de 8.
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { startServer } from '../server/index.js';
import { loadConfig } from '../server/config.js';
import { cursorPosition } from '../server/minigames.js';

const SCALE = Number(process.env.SIM_SCALE || 10);
const server = await startServer({ ...loadConfig(), port: 0, host: '127.0.0.1', timeScale: SCALE, durationSeconds: 600 });
const url = `ws://127.0.0.1:${server.port}/ws`;
const gameSleep = (ms) => new Promise((r) => setTimeout(r, ms / SCALE));
const bots = [];
const seen = { jobs: new Set(), dictations: 0, sabotage: 0, sabotaged: 0, meetings: 0, fails: 0, resumed: false, newHost: false };

class Bot {
  constructor(name) {
    this.name = name;
    this.state = null;
    this.handled = new Set();
    this.messages = [];
    this.waiters = [];
    this.memory = new Map(); // suites mémorisées, comme le ferait un joueur
  }

  async open() {
    this.ws = new WebSocket(url);
    this.ws.on('message', (data) => this.receive(JSON.parse(data)));
    await new Promise((resolve, reject) => this.ws.once('open', resolve).once('error', reject));
    return this;
  }

  send(message) {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message));
  }

  receive(msg) {
    this.messages.push(msg);
    if (msg.type === 'joined') { this.code = msg.code; this.token = msg.token; }
    if (msg.type === 'event' && msg.kind === 'fail') seen.fails += 1;
    if (msg.type === 'state') {
      if (msg.state.task?.sequence) this.memory.set(msg.state.task.id, msg.state.task.sequence);
      this.state = msg.state;
      this.at = Date.now();
      checkSecrets(msg.state);
    }
    this.waiters = this.waiters.filter((w) => !w(msg));
    if (msg.type === 'state' && msg.state.task && !this.handled.has(msg.state.task.id)) this.play(msg.state.task);
  }

  until(predicate, label) {
    if (this.state && predicate(this.state)) return Promise.resolve(this.state);
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(`${this.name} : attente dépassée (${label})`)), 30_000);
      this.waiters.push(() => {
        if (!this.state || !predicate(this.state)) return false;
        clearTimeout(timeout);
        resolve(this.state);
        return true;
      });
    });
  }

  // Temps écoulé sur la tâche en cours, en millisecondes de jeu.
  elapsed(task) {
    return task.elapsed + (Date.now() - this.at) * SCALE;
  }

  async play(task) {
    this.handled.add(task.id);
    seen.jobs.add(task.job);
    if (task.sabotage) seen.sabotaged += 1;
    const startState = { at: Date.now(), elapsed: task.elapsed };
    const elapsed = () => startState.elapsed + (Date.now() - startState.at) * SCALE;
    const current = () => this.state.task?.id === task.id;
    // Le traître rate une tâche sur deux ; un loyal une sur douze.
    this.count = (this.count || 0) + 1;
    const fail = this.state.game.role === 'traitre' ? this.count % 2 === 0 : this.count % 12 === 0;
    await gameSleep(3000 + Math.random() * 4000);
    if (!current() || this.offline) return this.handled.delete(task.id);
    const act = (data) => this.send({ type: 'task', taskId: task.id, ...data });

    if (task.job === 'guetteur') {
      const counts = new Map();
      task.cells.forEach((c) => counts.set(c, (counts.get(c) || 0) + 1));
      const odd = task.cells.findIndex((c) => counts.get(c) === 1);
      act({ cell: fail ? (odd + 1) % task.cells.length : odd });
    } else if (task.job === 'hacker') {
      // Interrompu par une réunion, le robot retape la suite vue auparavant.
      const sequence = this.memory.get(task.id);
      assert.ok(sequence, 'la suite doit avoir été montrée');
      const wrong = task.keys.find((k) => k !== sequence[0]);
      await gameSleep(Math.max(0, task.show - elapsed()));
      act({ sequence: fail ? [wrong, ...sequence.slice(1)] : sequence });
    } else if (task.job === 'electricien') {
      // L'ordre n'est visible que sur le téléphone d'un autre : il le « dicte ».
      let dictation;
      for (const other of bots) {
        dictation = other.state?.dictations?.find((d) => d.taskId === task.id);
        if (dictation) { assert.notEqual(other, this); seen.dictations += 1; break; }
      }
      if (!dictation) return this.handled.delete(task.id);
      const order = dictation.order.map((w) => task.wires.findIndex((x) => x.id === w.id));
      for (const wire of fail ? [order[1]] : order.slice(task.cut.length)) {
        act({ wire });
        await gameSleep(500);
      }
    } else {
      let step = task.step;
      let last = -1000;
      while (current() && step < task.zones.length) {
        const t = elapsed();
        const pos = cursorPosition(t, task.period, task.offset);
        const z = task.zones[step];
        const inside = pos >= z.start + 0.01 && pos <= z.end - 0.01;
        if (t - last > 200 && inside !== fail && t < task.limit) {
          act({ t: Math.round(t) });
          last = t;
          if (fail) break;
          step += 1;
        }
        await gameSleep(40);
      }
    }
  }
}

// Vérifie à chaque état reçu qu'aucun secret n'a fui.
function checkSecrets(state) {
  const text = JSON.stringify(state);
  assert.ok(!/"(token|answer|traitorId)"/.test(text) || state.phase === 'ended', `secret envoyé : ${text}`);
  for (const p of state.players) assert.deepEqual(Object.keys(p).sort(), ['arrested', 'connected', 'id', 'job', 'name']);
  if (state.task?.job === 'electricien') {
    assert.equal(state.task.order, undefined, "l'ordre de ses propres fils a été envoyé");
    assert.ok(!state.dictations.some((d) => d.taskId === state.task.id), 'un joueur se dicte à lui-même');
  }
  if (state.game && state.phase === 'playing' && !state.meeting) {
    assert.equal(Boolean(state.sabotage), state.game.role === 'traitre' && !state.game.arrested);
  }
}

async function main() {
  const names = ['Alice', 'Bruno', 'Chloé', 'David', '<b>Emma</b>'];
  const host = await new Bot(names[0]).open();
  bots.push(host);
  host.send({ type: 'create', name: names[0] });
  await host.until((s) => s.phase === 'lobby', 'création');
  assert.match(host.code, /^[A-Z]{4}$/);
  const qr = await fetch(`http://127.0.0.1:${server.port}/qr/${host.code}.svg`);
  assert.equal(qr.status, 200);
  assert.match(await qr.text(), /<svg/);

  for (const name of names.slice(1)) {
    const bot = await new Bot(name).open();
    bots.push(bot);
    bot.send({ type: 'join', code: host.code, name });
    await bot.until((s) => s.players.some((p) => p.id === s.you.id), 'arrivée');
  }
  // Pseudo déjà pris.
  const double = await new Bot('double').open();
  double.send({ type: 'join', code: host.code, name: 'alice' });
  await new Promise((resolve) => double.waiters.push((m) => m.type === 'error' && (resolve(), true)));
  double.ws.close();
  console.log(`✓ salle ${host.code} : 5 joueurs, pseudo en double refusé, QR code servi`);

  host.send({ type: 'start' });
  await Promise.all(bots.map((b) => b.until((s) => s.phase === 'briefing', 'règles')));
  bots.forEach((b) => b.send({ type: 'ready' }));
  await Promise.all(bots.map((b) => b.until((s) => s.phase === 'playing', 'partie')));
  const traitors = bots.filter((b) => b.state.game.role === 'traitre');
  assert.equal(traitors.length, 1);
  const traitor = traitors[0];
  console.log('✓ un seul traître, rôles secrets');

  // Sabotage d'un autre joueur, puis refus d'un sabotage par un loyal.
  const victim = bots.find((b) => b !== traitor);
  await traitor.until((s) => s.sabotage && s.sabotage.wait === 0, 'sabotage prêt');
  traitor.send({ type: 'sabotage', target: victim.state.you.id, kind: 'retourner' });
  seen.sabotage += 1;
  const loyal = bots.filter((b) => b !== traitor)[1];
  const before = loyal.messages.length;
  loyal.send({ type: 'sabotage', target: traitor.state.you.id, kind: 'brouiller' });
  await new Promise((resolve) => loyal.waiters.push((m) => m.type === 'error' && (resolve(), true)));
  assert.ok(loyal.messages.length > before);
  console.log('✓ sabotage réservé au traître');

  // Écran verrouillé : reconnexion avec le même rôle et le même état.
  const sleeper = bots.filter((b) => b !== traitor && b !== host)[0];
  const identity = { id: sleeper.state.you.id, job: sleeper.state.you.job, role: sleeper.state.game.role };
  sleeper.offline = true;
  sleeper.ws.terminate();
  await host.until((s) => s.players.some((p) => !p.connected), 'déconnexion');
  await gameSleep(2000);
  sleeper.state = null;
  sleeper.handled.clear();
  await sleeper.open();
  sleeper.offline = false;
  sleeper.send({ type: 'resume', code: sleeper.code, token: sleeper.token });
  const back = await sleeper.until((s) => s.phase === 'playing', 'retour');
  assert.deepEqual({ id: back.you.id, job: back.you.job, role: back.game.role }, identity);
  seen.resumed = true;
  console.log('✓ reconnexion : même place, même métier, même rôle');

  // L'hôte disparaît : un autre prend le relais.
  host.offline = true;
  host.ws.terminate();
  const other = bots[1];
  await other.until((s) => s.hostId !== back.players[0].id, 'nouvel hôte');
  seen.newHost = true;
  host.state = null;
  host.handled.clear();
  await host.open();
  host.offline = false;
  host.send({ type: 'resume', code: host.code, token: host.token });
  await host.until((s) => s.phase === 'playing', 'retour hôte');
  console.log('✓ hôte remplacé puis ancien hôte revenu en joueur');

  // Réunion : un innocent est arrêté, puis une égalité.
  const meeting = async (caller, voteFor) => {
    await caller.until((s) => s.meetingButton?.can, 'réunion possible');
    caller.send({ type: 'meeting' });
    await Promise.all(bots.map((b) => b.until((s) => s.meeting && !s.task, 'réunion')));
    const chrono = caller.state.game.timeLeft;
    bots.forEach((b, i) => b.send({ type: 'vote', target: voteFor(b, i) }));
    const result = (await caller.until((s) => s.meeting?.result, 'résultat')).meeting.result;
    assert.equal(caller.state.game.timeLeft, chrono, 'le chrono doit être en pause');
    await Promise.all(bots.map((b) => b.until((s) => !s.meeting, 'reprise')));
    seen.meetings += 1;
    return result;
  };
  const scapegoat = bots.find((b) => b !== traitor);
  const alarm = scapegoat.state.game.alarm;
  const first = await meeting(traitor, () => scapegoat.state.you.id);
  assert.equal(first.traitor, false);
  assert.equal(first.arrestedName, scapegoat.name);
  assert.ok(scapegoat.state.game.alarm > alarm);
  assert.equal(scapegoat.state.game.arrested, false);
  console.log("✓ innocent arrêté : l'alarme monte, il continue");

  const caller = bots.find((b) => b !== traitor);
  const tie = await meeting(caller, (b, i) => (i === 0 ? traitor.state.you.id : i === 1 ? caller.state.you.id : null));
  assert.equal(tie.arrestedId, null);
  console.log('✓ pas de majorité : personne n’est arrêté');

  const end = await host.until((s) => s.phase === 'ended' || s.game.vault >= 40, 'progression');
  if (end.phase !== 'ended') {
    const second = bots.find((b) => b !== traitor && b !== caller);
    const arrest = await meeting(second, () => traitor.state.you.id);
    assert.equal(arrest.traitor, true);
    await traitor.until((s) => s.game.arrested, 'traître arrêté');
    console.log("✓ traître arrêté : l'équipe doit encore ouvrir le coffre");
  }

  // Suite de la partie jusqu'à l'écran final.
  await new Promise((resolve, reject) => {
    const started = Date.now();
    const poll = setInterval(() => {
      const s = host.state;
      if (s.phase === 'ended') { clearInterval(poll); resolve(); }
      if (Date.now() - started > (700_000 / SCALE)) { clearInterval(poll); reject(new Error('partie sans fin')); }
    }, 50);
  });
  const { result, game } = host.state;
  assert.equal(result.traitorName, traitor.name);
  const minutes = (600_000 - game.timeLeft) / 60_000;
  console.log(`✓ fin : ${result.winner === 'team' ? 'équipe' : 'traître'} (${result.reason}) après ${minutes.toFixed(1)} min de jeu, coffre ${Math.round(game.vault)} %, alarme ${Math.round(game.alarm)} %`);
  assert.equal(result.winner, 'team');
  assert.equal(seen.jobs.size, 4);
  assert.ok(seen.dictations > 0 && seen.sabotaged > 0 && seen.fails > 0);

  await other.until((s) => s.phase === 'ended', 'fin partagée');
  const newHost = bots.find((b) => b.state.you.host);
  newHost.send({ type: 'replay' });
  await Promise.all(bots.map((b) => b.until((s) => s.phase === 'briefing', 'rejouer')));
  assert.equal(newHost.state.players.length, 5);
  console.log('✓ « Rejouer » relance le même groupe');
}

try {
  await main();
  console.log('\nPartie complète simulée avec succès.');
} finally {
  await server.close();
}
