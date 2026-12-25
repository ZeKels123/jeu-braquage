import { h, buildTask } from './tasks.js';
import { fx, unlockAudio, toggleMute, isMuted } from './fx.js';

const app = document.getElementById('app');
const overlay = document.getElementById('overlay');
const toasts = document.getElementById('toasts');
const netBanner = document.getElementById('net');

const JOBS = {
  crocheteur: ['🗝️', 'Crocheteur'],
  hacker: ['💻', 'Hacker'],
  electricien: ['⚡', 'Électricien'],
  guetteur: ['🔭', 'Guetteur'],
};
const KEY = 'braquage.place';

let ws = null;
let state = null;
let receivedAt = 0;
let screen = null; // écran courant : { name, update() }
let roleOpen = false;
let lastPong = 0;
let pending = null; // message à envoyer dès l'ouverture
let homeError = '';

// ---------- Réseau ----------

// La place est mémorisée pour l'onglet, et pour le navigateur (onglet fermé).
function savedSeat() {
  const tab = sessionStorage.getItem(KEY);
  const raw = tab || localStorage.getItem(KEY);
  if (!raw) return null;
  try {
    const seat = JSON.parse(raw);
    const wanted = urlCode();
    if (wanted && seat.code !== wanted) return null;
    return { ...seat, passive: !tab };
  } catch {
    return null;
  }
}

function saveSeat(seat) {
  if (seat) {
    sessionStorage.setItem(KEY, JSON.stringify(seat));
    localStorage.setItem(KEY, JSON.stringify(seat));
  } else {
    sessionStorage.removeItem(KEY);
    localStorage.removeItem(KEY);
  }
}

const urlCode = () => (new URLSearchParams(location.search).get('c') || '').toUpperCase().slice(0, 4);

function connect() {
  if (ws && ws.readyState <= WebSocket.OPEN) return;
  const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws = socket;
  socket.onopen = () => {
    netBanner.hidden = true;
    lastPong = Date.now();
    const seat = savedSeat();
    if (seat) socket.send(JSON.stringify({ type: 'resume', ...seat }));
    else if (pending) socket.send(JSON.stringify(pending));
    else if (!screen) showHome();
    pending = null;
  };
  socket.onmessage = (e) => { if (ws === socket) receive(JSON.parse(e.data)); };
  socket.onclose = (e) => {
    if (ws !== socket) return;
    ws = null;
    if (e.code === 4000) return; // remplacé par un autre onglet
    netBanner.hidden = false;
    // Masquer la tâche : elle sera renvoyée à la reconnexion.
    screen?.dropTask?.();
    setTimeout(connect, 1000);
  };
}

function send(message) {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
  else {
    if (message.type === 'create' || message.type === 'join') pending = message;
    connect();
  }
}

function reconnectNow() {
  const old = ws;
  ws = null;
  if (old) old.close();
  netBanner.hidden = false;
  screen?.dropTask?.();
  connect();
}

setInterval(() => {
  if (ws?.readyState !== WebSocket.OPEN) return;
  if (Date.now() - lastPong > 12_000) return reconnectNow();
  send({ type: 'ping' });
}, 4000);

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  lastPong = Date.now() - 9000; // vérifier vite que la connexion vit encore
  if (ws?.readyState === WebSocket.OPEN) send({ type: 'ping' });
  else connect();
});

function receive(msg) {
  lastPong = Date.now();
  switch (msg.type) {
    case 'joined':
      saveSeat({ code: msg.code, token: msg.token });
      history.replaceState(null, '', `/?c=${msg.code}`);
      break;
    case 'state':
      state = msg.state;
      receivedAt = performance.now();
      render();
      break;
    case 'event':
      onEvent(msg);
      break;
    case 'resume_failed':
      sessionStorage.removeItem(KEY);
      state = null;
      if (msg.busy) showTakeBack();
      else showHome();
      break;
    case 'replaced':
      state = null;
      setScreen({ name: 'replaced', update() {} }, h('section', { class: 'card' },
        h('h2', {}, 'Partie ouverte ailleurs'),
        h('button', { class: 'big', onclick: () => location.reload() }, 'Reprendre ici')));
      break;
    case 'left':
      saveSeat(null);
      state = null;
      history.replaceState(null, '', '/');
      showHome();
      break;
    case 'error':
      if (screen?.name === 'home') {
        homeError = msg.message;
        document.getElementById('home-error').textContent = homeError;
      } else toast(msg.message, 'bad');
      fx('ko');
      break;
  }
}

function onEvent(msg) {
  const mine = msg.who === state?.you.id;
  if (msg.kind === 'fail') {
    toast(`🚨 ${msg.name} a ${msg.timeout ? 'trop tardé' : 'raté'} !`, 'bad');
    fx(mine ? 'ko' : 'alarm');
  } else if (msg.kind === 'success' && mine) {
    toast('✅ Réussi !', 'good');
    fx('ok');
  } else if (msg.kind === 'meeting') {
    toast(`📣 ${msg.name} convoque une réunion`, 'warn');
    fx('meeting');
  }
}

function toast(text, kind) {
  const node = h('div', { class: `toast ${kind}` }, text);
  toasts.append(node);
  while (toasts.children.length > 3) toasts.firstChild.remove();
  setTimeout(() => node.remove(), 2800);
}

// ---------- Outils d'affichage ----------

// Temps restant (ms) à partir d'une valeur reçue du serveur.
const left = (ms) => Math.max(0, ms - (performance.now() - receivedAt));
const seconds = (ms) => Math.ceil(ms / 1000);
const clockText = (ms) => `${Math.floor(seconds(ms) / 60)}:${String(seconds(ms) % 60).padStart(2, '0')}`;

function setScreen(next, ...nodes) {
  screen?.dropTask?.();
  screen = next;
  app.replaceChildren(...nodes);
  window.scrollTo(0, 0);
}

function closeOverlay() {
  overlay.hidden = true;
  overlay.replaceChildren();
  overlay.dataset.key = '';
}

// Reconstruit la superposition seulement si son contenu change.
function openOverlay(key, build) {
  if (overlay.dataset.key === key) return;
  overlay.dataset.key = key;
  overlay.hidden = false;
  overlay.replaceChildren(build());
}

const muteButton = () => {
  const button = h('button', {
    class: 'ghost mute',
    'aria-label': 'Couper ou activer le son',
    onclick: () => { toggleMute(); button.textContent = isMuted() ? '🔇' : '🔊'; },
  }, isMuted() ? '🔇' : '🔊');
  return button;
};

const rules = () => h('div', { class: 'rules' },
  h('h3', {}, 'Le but'),
  h('p', {}, 'Remplissez la jauge Coffre avant que l’Alarme soit pleine ou que le temps soit écoulé.'),
  h('h3', {}, 'Le traître'),
  h('p', {}, 'Un joueur sabote en secret : il peut rater exprès, mentir en dictant les fils, brouiller ou retourner un écran.'),
  h('h3', {}, 'Les métiers'),
  h('ul', {},
    h('li', {}, '🗝️ Crocheteur : arrête le curseur dans la zone, 3 fois.'),
    h('li', {}, '💻 Hacker : mémorise puis retape les symboles.'),
    h('li', {}, '⚡ Électricien : coupe les fils dans l’ordre que te dicte un autre joueur.'),
    h('li', {}, '🔭 Guetteur : trouve l’icône intruse.')),
  h('h3', {}, 'Les réunions'),
  h('p', {}, 'Une par joueur. 60 s pour débattre et voter. Arrêter le traître fait baisser l’alarme ; arrêter un innocent la fait monter. Égalité : personne.'));

// ---------- Écrans ----------

function showHome() {
  closeOverlay();
  if (screen?.name === 'home') return;
  const code = urlCode();
  const name = h('input', {
    id: 'name', maxlength: 14, placeholder: 'Ton pseudo', autocomplete: 'off', autocapitalize: 'words',
  });
  name.value = localStorage.getItem('braquage.pseudo') || '';
  const codeInput = h('input', {
    id: 'code', maxlength: 4, placeholder: 'CODE', autocomplete: 'off', autocapitalize: 'characters', class: 'code-input',
  });
  codeInput.value = code;
  const go = (type) => {
    unlockAudio();
    if (!name.value.trim()) { name.focus(); return; }
    if (type === 'join' && codeInput.value.trim().length !== 4) { codeInput.focus(); return; }
    localStorage.setItem('braquage.pseudo', name.value.trim());
    saveSeat(null);
    send({ type, name: name.value, code: codeInput.value.trim().toUpperCase() });
  };
  setScreen({ name: 'home', update() {} },
    h('header', { class: 'hero' }, h('img', { src: '/icon.svg', alt: '' }), h('h1', {}, 'LE BRAQUAGE')),
    h('form', {
      class: 'card',
      onsubmit: (e) => { e.preventDefault(); go(codeInput.value.trim() ? 'join' : 'create'); },
    },
    name,
    h('p', { id: 'home-error', class: 'error', role: 'alert' }, homeError),
    code
      ? [codeInput, h('button', { class: 'big primary', type: 'submit' }, 'Rejoindre')]
      : [
        h('button', { class: 'big primary', type: 'button', onclick: () => go('create') }, 'Créer la partie'),
        h('p', { class: 'or' }, 'ou rejoins avec un code'),
        codeInput,
        h('button', { class: 'big', type: 'button', onclick: () => go('join') }, 'Rejoindre'),
      ]),
    muteButton());
  homeError = '';
}

// La place enregistrée semble encore occupée (onglet fermé à l'instant, ou autre onglet).
function showTakeBack() {
  setScreen({ name: 'takeback', update() {} }, h('section', { class: 'card' },
    h('h2', {}, 'Partie en cours'),
    h('button', {
      class: 'big primary',
      onclick: () => send({ type: 'resume', ...savedSeat(), passive: false }),
    }, 'Reprendre ma place'),
    h('button', { class: 'big', onclick: showHome }, 'Entrer comme nouveau joueur')));
}

function lobbyScreen() {
  const list = h('ul', { class: 'players' });
  const action = h('div', { class: 'actions' });
  setScreen({
    name: 'lobby',
    update() {
      list.replaceChildren(...state.players.map((p) => h('li', { class: p.connected ? '' : 'away' },
        h('span', {}, p.name),
        h('small', {}, [p.id === state.hostId ? '👑 hôte' : '', p.id === state.you.id ? 'toi' : '', p.connected ? '' : 'déconnecté']
          .filter(Boolean).join(' · ')))));
      const online = state.players.filter((p) => p.connected).length;
      const missing = state.minPlayers - online;
      action.replaceChildren(
        state.you.host
          ? h('button', { class: 'big primary', disabled: missing > 0, onclick: () => send({ type: 'start' }) },
            missing > 0 ? `Encore ${missing} joueur${missing > 1 ? 's' : ''}` : 'Lancer le casse')
          : h('p', { class: 'hint' }, 'En attente de l’hôte…'),
        h('button', { class: 'ghost', onclick: () => send({ type: 'leave' }) }, 'Quitter'));
    },
  },
  h('div', { class: 'card center' },
    h('img', { class: 'qr', src: `/qr/${state.code}.svg`, alt: `QR code de la partie ${state.code}` }),
    h('div', { class: 'room-code' }, state.code),
    h('p', { class: 'hint' }, 'Scanne le QR code ou saisis le code.')),
  h('div', { class: 'card' }, list),
  action,
  h('details', { class: 'card' }, h('summary', {}, 'Règles du jeu'), rules()),
  muteButton());
}

function briefingScreen() {
  const button = h('button', { class: 'big primary', onclick: () => { unlockAudio(); send({ type: 'ready' }); } });
  const info = h('p', { class: 'hint' });
  const minutes = Math.round(state.briefing.duration / 60000);
  setScreen({
    name: 'briefing',
    update() {
      button.disabled = state.briefing.ready;
      button.textContent = state.briefing.ready ? 'On attend les autres…' : 'J’ai compris';
      this.tick();
    },
    tick() {
      const online = state.players.filter((p) => p.connected).length;
      info.textContent = `${state.briefing.count}/${online} prêts · début dans ${seconds(left(state.briefing.left))} s`;
    },
  },
  h('h1', {}, 'Avant le casse'),
  h('p', { class: 'hint' }, `Partie de ${minutes} minutes. Parlez-vous !`),
  h('div', { class: 'card' }, rules()),
  h('div', { class: 'sticky' }, info, button),
  muteButton());
}

function gauge(label, kind) {
  const fill = h('i');
  const value = h('b');
  return {
    node: h('div', { class: `gauge ${kind}` }, h('span', {}, label), h('div', { class: 'bar' }, fill), value),
    set(v) { fill.style.width = `${v}%`; value.textContent = `${Math.round(v)} %`; },
  };
}

function gameScreen() {
  const vault = gauge('💰 Coffre', 'vault');
  const alarm = gauge('🚨 Alarme', 'alarm');
  const chrono = h('div', { class: 'chrono' });
  const phase = h('div', { class: 'phase' });
  const jobLine = h('div', { class: 'job' });
  const dictations = h('div', { class: 'dictations' });
  const area = h('div', { class: 'area' });
  const waitText = h('p', { class: 'hint' });
  const wait = h('div', { class: 'card center wait' }, waitText);
  const roleButton = h('button', { onclick: () => { roleOpen = true; render(); } }, '🎭 Mon rôle');
  const meetingButton = h('button', {
    onclick: () => {
      if (meetingButton.dataset.armed) return send({ type: 'meeting' });
      meetingButton.dataset.armed = '1'; // double appui : évite les réunions accidentelles
      meetingButton.textContent = 'Confirmer ?';
      setTimeout(() => { delete meetingButton.dataset.armed; screen?.tick?.(); }, 3000);
    },
  });
  let task = null;
  const dropTask = () => {
    task?.stop();
    task?.node.remove();
    task = null;
  };

  setScreen({
    name: 'game',
    dropTask,
    update() {
      const g = state.game;
      vault.set(g.vault);
      alarm.set(g.alarm);
      phase.textContent = `Phase ${g.phase + 1} : ${g.phaseName}`;
      const [icon, label] = JOBS[state.you.job];
      jobLine.textContent = `${icon} ${state.you.name}, ${label}`;

      if (state.task && task?.id !== state.task.id) {
        dropTask();
        task = buildTask(state.task, send);
        area.append(task.node);
        fx('task');
      } else if (state.task) task.update(state.task);
      else dropTask();
      wait.hidden = !!task;

      dictations.replaceChildren(...(state.dictations || []).map((d) => h('div', { class: 'dictation' },
        h('p', {}, 'Dicte à ', h('b', {}, d.name), ' :'),
        h('ol', {}, d.order.map((w, i) => h('li', {
          class: i < d.done ? 'done' : '',
          style: { '--wire': w.hex },
        }, w.label))))));
      this.tick();
    },
    tick() {
      const g = state.game;
      chrono.textContent = clockText(g.paused ? g.timeLeft : left(g.timeLeft));
      chrono.classList.toggle('urgent', g.timeLeft < 60_000);
      if (!task) {
        waitText.textContent = g.arrested
          ? '⛓️ Tu es arrêté. Tu ne joues plus.'
          : `Prochaine tâche dans ${seconds(left(state.nextIn ?? 0))} s…`;
      }
      const m = state.meetingButton;
      if (m && !meetingButton.dataset.armed) {
        const wait = left(m.wait);
        meetingButton.disabled = !m.can && (m.used || m.closed || wait > 0 || g.arrested);
        meetingButton.textContent = m.closed ? 'Traître arrêté'
          : m.used ? 'Réunion utilisée'
            : wait > 0 ? `Réunion (${seconds(wait)} s)` : '📣 Réunion';
      }
      const sab = document.getElementById('sabotage-status');
      if (sab && state.sabotage) {
        const wait = left(state.sabotage.wait);
        sab.textContent = wait > 0 ? `Recharge : ${seconds(wait)} s` : 'Choisis une victime';
        for (const b of overlay.querySelectorAll('[data-sabotage]')) b.disabled = wait > 0;
      }
    },
  },
  h('header', { class: 'hud' },
    h('div', { class: 'row' }, chrono, phase, muteButton()),
    vault.node, alarm.node, jobLine),
  dictations, area, wait,
  h('nav', { class: 'bottom' }, roleButton, meetingButton));
  area.parentElement.classList.add('in-game');
}

function roleSheet() {
  const g = state.game;
  const traitor = g.role === 'traitre';
  const close = () => { roleOpen = false; render(); };
  const targets = state.players.filter((p) => p.id !== state.you.id);
  return h('div', { class: `sheet ${traitor ? 'traitor' : 'loyal'}` },
    h('h2', {}, traitor ? '🐍 Tu es LE TRAÎTRE' : '🤝 Tu es loyal'),
    h('p', {}, traitor
      ? 'Fais sonner l’alarme ou traîner le casse, sans te faire repérer.'
      : 'Ouvrez le coffre et démasquez le traître.'),
    state.sabotage && [
      h('p', { id: 'sabotage-status', class: 'hint' }),
      h('ul', { class: 'targets' }, targets.map((p) => h('li', {},
        h('span', {}, p.name),
        ['brouiller', 'retourner'].map((kind) => h('button', {
          'data-sabotage': kind,
          onclick: () => { send({ type: 'sabotage', target: p.id, kind }); toast('Sabotage armé', 'warn'); close(); },
        }, kind === 'brouiller' ? '📡 Brouiller' : '🙃 Retourner'))))),
    ],
    h('button', { class: 'big', onclick: close }, 'Cacher'));
}

function meetingSheet() {
  const m = state.meeting;
  if (m.result) {
    const r = m.result;
    return h('div', { class: 'sheet' },
      h('h2', {}, r.arrestedName ? `${r.arrestedName} est arrêté` : 'Personne n’est arrêté'),
      h('p', { class: 'verdict' }, !r.arrestedName ? 'Pas de majorité.'
        : r.traitor ? '🎯 C’était le traître ! L’alarme baisse. Ouvrez le coffre.'
          : '❌ Innocent ! L’alarme monte.'));
  }
  const choice = (id, label) => h('button', {
    class: `big${m.hasVoted && m.yourVote === id ? ' chosen' : ''}`,
    disabled: m.hasVoted || !m.canVote,
    onclick: () => send({ type: 'vote', target: id }),
  }, label);
  return h('div', { class: 'sheet' },
    h('h2', {}, `📣 Réunion de ${m.callerName}`),
    h('div', { id: 'meeting-timer', class: 'chrono' }),
    h('p', { class: 'hint' }, `Débattez, puis votez. ${m.voted.length} vote(s).`),
    state.players.filter((p) => !p.arrested).map((p) => choice(p.id, `${p.name}${p.id === state.you.id ? ' (toi)' : ''}`)),
    choice(null, 'Passer'));
}

function endSheet() {
  const r = state.result;
  const team = r.winner === 'team';
  return h('div', { class: `sheet end ${team ? 'loyal' : 'traitor'}` },
    h('h1', {}, team ? '💰 L’équipe gagne !' : '🐍 Le traître gagne !'),
    h('p', { class: 'verdict' }, r.reason),
    h('p', {}, 'Le traître était'),
    h('div', { class: 'traitor-name' }, r.traitorName),
    state.you.host
      ? h('button', { class: 'big primary', onclick: () => send({ type: 'replay' }) }, 'Rejouer avec le même groupe')
      : h('p', { class: 'hint' }, 'En attente de l’hôte pour rejouer…'),
    h('button', { class: 'ghost', onclick: () => send({ type: 'leave' }) }, 'Quitter'));
}

let endPlayed = false;

function render() {
  const wanted = state.phase === 'lobby' ? 'lobby' : state.phase === 'briefing' ? 'briefing' : 'game';
  if (screen?.name !== wanted) {
    closeOverlay();
    roleOpen = false;
    ({ lobby: lobbyScreen, briefing: briefingScreen, game: gameScreen })[wanted]();
  }
  screen.update();

  if (state.phase === 'ended') {
    if (!endPlayed) {
      endPlayed = true;
      const traitor = state.game.role === 'traitre';
      fx((state.result.winner === 'traitor') === traitor ? 'win' : 'lose');
    }
    openOverlay(`end-${state.you.host}`, endSheet);
  } else {
    endPlayed = false;
    if (state.meeting) {
      roleOpen = false;
      const m = state.meeting;
      openOverlay(`meeting-${m.voted.length}-${m.hasVoted}-${!!m.result}`, meetingSheet);
    } else if (roleOpen && state.game) {
      const names = state.players.map((p) => p.name).join();
      openOverlay(`role-${!!state.sabotage}-${names}`, roleSheet);
    } else closeOverlay();
    screen.tick?.();
    tickOverlay();
  }
}

function tickOverlay() {
  const timer = document.getElementById('meeting-timer');
  if (timer && state?.meeting) timer.textContent = clockText(left(state.meeting.left));
}

setInterval(() => {
  if (!state || state.phase === 'ended') return;
  screen?.tick?.();
  tickOverlay();
}, 250);

// Empêche le zoom par pincement ou double appui (iOS ignore user-scalable).
for (const type of ['gesturestart', 'dblclick', 'contextmenu']) {
  document.addEventListener(type, (e) => e.preventDefault(), { passive: false });
}
document.addEventListener('pointerdown', unlockAudio, { once: true });

connect();
