// Une salle : joueurs, partie, réunions. Fait autorité sur tout l'état.
// Aucune dépendance au réseau : l'horloge et l'envoi des messages sont injectés.
import * as R from './rules.js';
import { createTask, applyAction, publicTask } from './minigames.js';
import { pick, shuffle, token } from './random.js';

export class GameError extends Error {}

export function cleanName(raw) {
  if (typeof raw !== 'string') return '';
  const name = raw.normalize('NFC').replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '').replace(/\s+/g, ' ').trim();
  return [...name].slice(0, R.NAME_MAX).join('').trim();
}

export class Room {
  constructor(code, { clock, send, durationSeconds, tolerance = 1500 }) {
    this.code = code;
    this.clock = clock;
    this.send = send; // (playerId, message) => void
    this.durationMs = durationSeconds * 1000;
    this.tolerance = tolerance;
    this.players = [];
    this.hostId = null;
    this.phase = 'lobby'; // lobby | briefing | playing | ended
    this.game = null;
    this.nextId = 1;
    this.emptySince = null;
    this.dirty = false;
  }

  // ---------- Joueurs ----------

  player(id) {
    return this.players.find((p) => p.id === id);
  }

  connectedPlayers() {
    return this.players.filter((p) => p.connected);
  }

  addPlayer(rawName) {
    const name = cleanName(rawName);
    if (!name) throw new GameError('Choisis un pseudo.');
    if (this.phase !== 'lobby') throw new GameError('La partie a déjà commencé.');
    if (this.players.length >= R.MAX_PLAYERS) throw new GameError('La salle est pleine (8 joueurs).');
    const key = name.toLocaleLowerCase('fr');
    if (this.players.some((p) => p.name.toLocaleLowerCase('fr') === key)) {
      throw new GameError('Ce pseudo est déjà pris.');
    }
    const player = {
      id: this.nextId++,
      token: token(),
      name,
      connected: true,
      lostAt: null,
      job: null,
    };
    this.players.push(player);
    if (!this.hostId) this.hostId = player.id;
    this.emptySince = null;
    this.dirty = true;
    return player;
  }

  removePlayer(id) {
    this.players = this.players.filter((p) => p.id !== id);
    if (this.hostId === id) this.passHost();
    if (!this.players.length) this.emptySince = this.clock();
    this.dirty = true;
  }

  passHost() {
    const next = this.players.find((p) => p.connected && p.id !== this.hostId)
      || this.players.find((p) => p.id !== this.hostId);
    this.hostId = next ? next.id : null;
    this.dirty = true;
  }

  // Départ volontaire : définitif au salon ou après la partie.
  leave(id) {
    if (this.phase === 'lobby' || this.phase === 'ended') this.removePlayer(id);
    else this.disconnect(id);
  }

  disconnect(id) {
    const p = this.player(id);
    if (!p || !p.connected) return;
    p.connected = false;
    p.lostAt = this.clock();
    if (this.game) {
      const s = this.game.seats.get(id);
      if (s) s.frozenAt = this.gameTime();
      this.reassignDictators(id);
    }
    if (!this.connectedPlayers().length) this.emptySince = this.clock();
    this.dirty = true;
  }

  reconnect(id) {
    const p = this.player(id);
    if (!p) return;
    if (!p.connected) {
      p.connected = true;
      p.lostAt = null;
      const s = this.game?.seats.get(id);
      if (s && s.frozenAt !== null) {
        // Le temps d'absence n'est pas décompté.
        const away = this.gameTime() - s.frozenAt;
        if (s.task) s.task.start += away;
        else s.nextAt += away;
        s.frozenAt = null;
      }
    }
    this.emptySince = null;
    if (!this.player(this.hostId)?.connected) this.hostId = id;
    this.dirty = true;
  }

  // ---------- Déroulement ----------

  start(id) {
    if (id !== this.hostId) throw new GameError("Seul l'hôte peut lancer la partie.");
    if (this.phase !== 'lobby') throw new GameError('La partie est déjà lancée.');
    if (this.connectedPlayers().length < R.MIN_PLAYERS) throw new GameError('Il faut au moins 4 joueurs.');
    this.startBriefing();
  }

  startBriefing() {
    this.phase = 'briefing';
    this.game = null;
    this.briefing = { until: this.clock() + R.BRIEFING_MS, ready: new Set() };
    this.dirty = true;
  }

  ready(id) {
    if (this.phase !== 'briefing') return;
    this.briefing.ready.add(id);
    this.dirty = true;
    if (this.connectedPlayers().every((p) => this.briefing.ready.has(p.id))) this.startGame();
  }

  startGame() {
    const connected = this.connectedPlayers();
    const traitor = pick(connected.length ? connected : this.players);
    const jobs = shuffle(R.JOBS);
    shuffle(this.players).forEach((p, i) => { p.job = jobs[i % jobs.length]; });
    const now = this.clock();
    this.phase = 'playing';
    this.briefing = null;
    this.game = {
      traitorId: traitor.id,
      startedAt: now,
      pausedTotal: 0,
      vault: 0,
      alarm: 0,
      successes: 0,
      balance: R.balanceFor(this.players.length, this.durationMs / 1000),
      meeting: null,
      meetingReadyAt: R.MEETING_GAP_MS / 2, // en temps de jeu
      sabotageReadyAt: R.SABOTAGE_COOLDOWN_MS / 3,
      traitorArrested: false,
      result: null,
      seats: new Map(),
    };
    const g = this.game;
    for (const p of this.players) {
      g.seats.set(p.id, {
        task: null,
        nextAt: this.gameTime() + R.FIRST_TASK_DELAY_MS,
        frozenAt: p.connected ? null : this.gameTime(),
        pendingSabotage: null,
        dictatorId: null,
        meetingUsed: false,
        arrested: false,
        last: null,
      });
    }
    this.dirty = true;
  }

  // Temps de jeu écoulé : figé pendant les réunions et après la fin.
  gameTime() {
    const g = this.game;
    if (g.meeting) return g.meeting.frozenAt;
    if (g.result) return g.result.at;
    return this.clock() - g.startedAt - g.pausedTotal;
  }

  tick() {
    const now = this.clock();
    this.housekeeping(now);
    if (this.phase === 'briefing' && now >= this.briefing.until) this.startGame();
    if (this.phase === 'playing') {
      if (this.game.meeting) this.tickMeeting(now);
      else this.tickPlay();
    }
    this.flush();
  }

  housekeeping(now) {
    for (const p of [...this.players]) {
      if (p.connected) continue;
      const away = now - p.lostAt;
      if (this.phase === 'lobby' && away > R.LOBBY_GHOST_MS) this.removePlayer(p.id);
      else if (p.id === this.hostId && away > R.HOST_GRACE_MS && this.connectedPlayers().length) this.passHost();
    }
  }

  tickPlay() {
    const g = this.game;
    const t = this.gameTime();
    if (t >= this.durationMs) return this.end('traitor', 'Le temps est écoulé.');
    for (const p of this.players) {
      const s = g.seats.get(p.id);
      if (!p.connected || (s.arrested && p.id === g.traitorId)) continue;
      if (s.task) {
        if (t - s.task.start >= s.task.limit) this.finishTask(p, false, true);
        // La suite du hacker disparaît : renvoyer l'état.
        else if (s.task.job === 'hacker' && !s.task.hidden && t - s.task.start >= s.task.data.show) {
          s.task.hidden = true;
          this.dirty = true;
        }
      } else if (t >= s.nextAt) {
        this.giveTask(p);
      }
      if (g.result) return;
    }
  }

  giveTask(player) {
    const g = this.game;
    const s = g.seats.get(player.id);
    let dictator = null;
    if (player.job === 'electricien') {
      dictator = this.chooseDictator(player.id);
      if (!dictator) return; // personne pour dicter : on attend
    }
    s.task = createTask(player.job, R.phaseFor(g.vault), this.gameTime());
    s.task.sabotage = s.pendingSabotage;
    s.pendingSabotage = null;
    s.dictatorId = dictator?.id ?? null;
    this.dirty = true;
  }

  chooseDictator(forId) {
    const g = this.game;
    const candidates = this.players.filter((p) => p.id !== forId && p.connected
      && !(g.traitorArrested && p.id === g.traitorId));
    if (!candidates.length) return null;
    const load = (p) => [...g.seats.values()].filter((s) => s.task && s.dictatorId === p.id).length;
    const min = Math.min(...candidates.map(load));
    return pick(candidates.filter((p) => load(p) === min));
  }

  reassignDictators(goneId) {
    for (const [id, s] of this.game.seats) {
      if (!s.task || s.dictatorId !== goneId) continue;
      const next = this.chooseDictator(id);
      if (next) s.dictatorId = next.id;
      else {
        s.task = null;
        s.dictatorId = null;
        s.nextAt = this.gameTime() + R.PAUSE_MIN_MS;
      }
    }
  }

  finishTask(player, success, timeout = false) {
    const g = this.game;
    const s = g.seats.get(player.id);
    const spent = this.gameTime() - s.task.start;
    const pause = Math.min(R.PAUSE_MAX_MS, Math.max(R.PAUSE_MIN_MS, R.CYCLE_MS - spent));
    s.task = null;
    s.dictatorId = null;
    s.nextAt = this.gameTime() + pause;
    s.last = success ? 'ok' : timeout ? 'timeout' : 'ko';
    this.dirty = true;
    if (success) {
      g.successes += 1;
      g.vault = g.successes >= g.balance.successesToOpen ? 100 : g.successes * g.balance.vaultPerSuccess;
      this.broadcast({ type: 'event', kind: 'success', who: player.id });
      if (g.vault >= 100) this.end('team', 'Le coffre est ouvert !');
    } else {
      this.broadcast({ type: 'event', kind: 'fail', who: player.id, name: player.name, timeout });
      this.addAlarm(g.balance.alarmPerFailure);
    }
  }

  addAlarm(amount) {
    const g = this.game;
    g.alarm = Math.max(0, Math.min(100, g.alarm + amount));
    if (g.alarm > 99.999) {
      g.alarm = 100;
      this.end('traitor', "L'alarme s'est déclenchée.");
    }
    this.dirty = true;
  }

  taskAction(id, msg) {
    if (this.phase !== 'playing' || this.game.meeting) return;
    const g = this.game;
    const player = this.player(id);
    const s = g.seats.get(id);
    if (!player || !s?.task || msg.taskId !== s.task.id) return;
    const t = this.gameTime();
    if (t - s.task.start >= s.task.limit) return this.finishTask(player, false, true);
    const outcome = applyAction(s.task, msg, t, this.tolerance);
    if (outcome === 'ok') this.finishTask(player, true);
    else if (outcome === 'ko') this.finishTask(player, false);
    else if (outcome === 'progress') this.dirty = true;
    else {
      // Action refusée (réseau trop lent…) : un nouvel identifiant oblige le
      // téléphone à reconstruire la tâche depuis l'état du serveur.
      s.task.id = token();
      this.dirty = true;
    }
  }

  sabotage(id, targetId, kind) {
    const g = this.game;
    if (this.phase !== 'playing' || g.meeting) throw new GameError('Impossible pour le moment.');
    if (id !== g.traitorId || g.traitorArrested) throw new GameError('Action interdite.');
    if (!R.SABOTAGE_KINDS.includes(kind)) throw new GameError('Sabotage inconnu.');
    const target = this.player(targetId);
    if (!target || targetId === id) throw new GameError('Cible invalide.');
    if (this.gameTime() < g.sabotageReadyAt) throw new GameError('Sabotage en recharge.');
    g.seats.get(targetId).pendingSabotage = kind;
    g.sabotageReadyAt = this.gameTime() + R.SABOTAGE_COOLDOWN_MS;
    this.dirty = true;
  }

  // ---------- Réunions ----------

  canCallMeeting(id) {
    const g = this.game;
    const s = g.seats.get(id);
    return !!s && !g.meeting && !g.traitorArrested && !s.meetingUsed && this.gameTime() >= g.meetingReadyAt;
  }

  callMeeting(id) {
    if (this.phase !== 'playing' || !this.canCallMeeting(id)) {
      throw new GameError('Réunion impossible pour le moment.');
    }
    const g = this.game;
    g.seats.get(id).meetingUsed = true;
    g.meeting = {
      callerId: id,
      frozenAt: this.gameTime(),
      startedAt: this.clock(),
      until: this.clock() + R.MEETING_MS,
      votes: new Map(), // votant -> cible (ou null pour passer)
      result: null,
    };
    this.broadcast({ type: 'event', kind: 'meeting', name: this.player(id).name });
    this.dirty = true;
  }

  vote(id, targetId) {
    const m = this.game?.meeting;
    if (this.phase !== 'playing' || !m || m.result) return;
    if (!this.game.seats.has(id) || m.votes.has(id)) return;
    if (targetId !== null && !this.game.seats.has(targetId)) return;
    m.votes.set(id, targetId);
    this.dirty = true;
    if (this.connectedPlayers().every((p) => m.votes.has(p.id))) this.closeVote();
  }

  tickMeeting(now) {
    const g = this.game;
    const m = g.meeting;
    if (!m.result) {
      if (now >= m.until) this.closeVote();
    } else if (now >= m.result.until) {
      g.pausedTotal += now - m.startedAt;
      g.meeting = null;
      g.meetingReadyAt = this.gameTime() + R.MEETING_GAP_MS;
      this.dirty = true;
    }
  }

  closeVote() {
    const g = this.game;
    const m = g.meeting;
    const tally = new Map();
    for (const target of m.votes.values()) tally.set(target, (tally.get(target) || 0) + 1);
    const max = Math.max(0, ...tally.values());
    const top = [...tally.keys()].filter((k) => tally.get(k) === max);
    const arrestedId = top.length === 1 ? top[0] : null;
    m.result = { until: this.clock() + R.MEETING_RESULT_MS, arrestedId, traitor: false };
    this.dirty = true;
    if (arrestedId === null) return;
    if (arrestedId === g.traitorId) {
      m.result.traitor = true;
      g.traitorArrested = true;
      const s = g.seats.get(arrestedId);
      s.arrested = true;
      s.task = null;
      s.pendingSabotage = null;
      this.reassignDictators(arrestedId);
      this.addAlarm(R.ARREST_TRAITOR_ALARM);
    } else {
      this.addAlarm(R.ARREST_INNOCENT_ALARM);
    }
  }

  // ---------- Fin ----------

  end(winner, reason) {
    const g = this.game;
    const traitorName = this.player(g.traitorId)?.name ?? '?';
    g.result = { winner, reason, at: this.gameTime(), traitorName };
    g.meeting = null;
    for (const s of g.seats.values()) s.task = null;
    this.phase = 'ended';
    this.dirty = true;
  }

  replay(id) {
    if (this.phase !== 'ended') return;
    if (id !== this.hostId) throw new GameError("Seul l'hôte peut relancer.");
    this.players = this.players.filter((p) => p.connected);
    if (this.players.length >= R.MIN_PLAYERS) this.startBriefing();
    else {
      this.phase = 'lobby';
      this.game = null;
      this.dirty = true;
    }
  }

  // ---------- Vue envoyée à chaque téléphone ----------

  // Construit la vue d'UN joueur : aucune information secrète des autres.
  viewFor(id) {
    const me = this.player(id);
    const view = {
      code: this.code,
      phase: this.phase,
      you: { id: me.id, name: me.name, job: me.job, host: me.id === this.hostId },
      hostId: this.hostId,
      players: this.players.map((p) => ({
        id: p.id,
        name: p.name,
        connected: p.connected,
        job: this.game ? p.job : null,
        arrested: !!this.game?.seats.get(p.id)?.arrested,
      })),
      minPlayers: R.MIN_PLAYERS,
    };
    if (this.phase === 'briefing') {
      view.briefing = {
        left: this.briefing.until - this.clock(),
        ready: this.briefing.ready.has(id),
        count: this.briefing.ready.size,
        duration: this.durationMs,
      };
    }
    const g = this.game;
    if (!g) return view;
    const t = this.gameTime();
    const s = g.seats.get(id);
    const phase = R.phaseFor(g.vault);
    view.game = {
      vault: g.vault,
      alarm: g.alarm,
      phase,
      phaseName: R.PHASES[phase],
      timeLeft: Math.max(0, this.durationMs - t),
      paused: !!g.meeting,
      role: id === g.traitorId ? 'traitre' : 'loyal',
      arrested: s.arrested,
      last: s.last,
    };
    if (g.result) {
      view.result = {
        winner: g.result.winner,
        reason: g.result.reason,
        traitorId: g.traitorId,
        traitorName: g.result.traitorName,
      };
      return view;
    }
    view.meetingButton = {
      can: this.canCallMeeting(id),
      used: s.meetingUsed,
      wait: Math.max(0, g.meetingReadyAt - t),
      closed: g.traitorArrested,
    };
    if (g.meeting) {
      const m = g.meeting;
      view.meeting = {
        callerName: this.player(m.callerId)?.name,
        left: Math.max(0, m.until - this.clock()),
        voted: [...m.votes.keys()],
        yourVote: m.votes.has(id) ? m.votes.get(id) : undefined,
        hasVoted: m.votes.has(id),
        canVote: !s.arrested || id !== g.traitorId,
        result: m.result && {
          arrestedId: m.result.arrestedId,
          arrestedName: this.player(m.result.arrestedId)?.name ?? null,
          traitor: m.result.traitor,
        },
      };
      return view; // tâches masquées pendant la réunion
    }
    if (s.task) view.task = publicTask(s.task, t);
    else view.nextIn = Math.max(0, s.nextAt - t);
    // Ordres de fils que CE joueur doit dicter aux autres.
    view.dictations = [];
    for (const [otherId, o] of g.seats) {
      if (o.task && o.dictatorId === id) {
        const d = o.task.data;
        view.dictations.push({
          taskId: o.task.id,
          name: this.player(otherId).name,
          order: d.order.map((i) => d.wires[i]),
          done: d.cut.length,
        });
      }
    }
    if (s.task?.job === 'electricien') view.task.dictatorName = this.player(s.dictatorId)?.name;
    if (id === g.traitorId && !g.traitorArrested) {
      view.sabotage = { wait: Math.max(0, g.sabotageReadyAt - t) };
    }
    return view;
  }

  broadcast(message) {
    for (const p of this.players) if (p.connected) this.send(p.id, message);
  }

  flush() {
    // Un état régulier resynchronise les chronos même sans changement.
    const now = this.clock();
    if (!this.dirty && now - (this.lastFlush ?? 0) < 5000) return;
    this.dirty = false;
    this.lastFlush = now;
    for (const p of this.players) {
      if (p.connected) this.send(p.id, { type: 'state', state: this.viewFor(p.id) });
    }
  }
}
