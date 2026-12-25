import http from 'node:http';
import https from 'node:https';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import QRCode from 'qrcode';
import { loadConfig } from './config.js';
import { Room, GameError } from './room.js';
import { rand } from './random.js';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/tasks.js': ['tasks.js', 'text/javascript; charset=utf-8'],
  '/fx.js': ['fx.js', 'text/javascript; charset=utf-8'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
};
// Sans I ni O, pour éviter les confusions à la saisie.
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const EMPTY_ROOM_MS = 10 * 60_000;
const MAX_CONNECTIONS = 2000;

export function startServer(config = loadConfig()) {
  const rooms = new Map();
  const origin = Date.now();
  const clock = () => (Date.now() - origin) * config.timeScale;

  const newCode = () => {
    for (;;) {
      const code = Array.from({ length: 4 }, () => LETTERS[rand(LETTERS.length)]).join('');
      if (!rooms.has(code)) return code;
    }
  };

  const createRoom = () => {
    if (rooms.size >= config.maxRooms) throw new GameError('Serveur complet, réessaie plus tard.');
    const sockets = new Map();
    const room = new Room(newCode(), {
      clock,
      durationSeconds: config.durationSeconds,
      tolerance: 1500 * config.timeScale,
      send: (playerId, message) => sendTo(sockets.get(playerId), message),
    });
    room.sockets = sockets;
    rooms.set(room.code, room);
    return room;
  };

  const sendTo = (ws, message) => {
    if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
  };

  function baseUrl(req) {
    if (config.publicUrl) return config.publicUrl;
    const forwarded = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
    const proto = forwarded === 'https' || req.socket.encrypted ? 'https' : 'http';
    const host = /^[\w.\-:[\]]+$/.test(req.headers.host || '') ? req.headers.host : `localhost:${config.port}`;
    return `${proto}://${host}`;
  }

  async function handleHttp(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy',
      "default-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:; style-src 'self' 'unsafe-inline'");
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405).end();
    const { pathname } = new URL(req.url, 'http://x');
    if (pathname === '/healthz') return res.writeHead(200).end('ok');
    const qr = pathname.match(/^\/qr\/([A-Z]{4})\.svg$/);
    if (qr) {
      if (!rooms.has(qr[1])) return res.writeHead(404).end();
      const svg = await QRCode.toString(`${baseUrl(req)}/?c=${qr[1]}`, { type: 'svg', margin: 2 });
      res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' });
      return res.end(svg);
    }
    const file = Object.hasOwn(STATIC, pathname) ? STATIC[pathname] : null;
    if (!file) return res.writeHead(404).end('Introuvable');
    const body = await readFile(path.join(PUBLIC_DIR, file[0]));
    res.writeHead(200, { 'Content-Type': file[1], 'Cache-Control': 'no-cache' });
    res.end(body);
  }

  const onRequest = (req, res) => handleHttp(req, res).catch((err) => {
    console.error(err);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });

  const server = config.tlsCert
    ? https.createServer({ cert: readFileSync(config.tlsCert), key: readFileSync(config.tlsKey) }, onRequest)
    : http.createServer(onRequest);

  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 2048 });

  wss.on('connection', (ws) => {
    if (wss.clients.size > MAX_CONNECTIONS) return ws.close(1013);
    let room = null;
    let playerId = null;
    let tokens = 40; // limite de débit : 20 messages/s, rafales de 40
    let last = Date.now();
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('error', () => {});

    const attach = (r, player) => {
      room = r;
      playerId = player.id;
      const old = room.sockets.get(playerId);
      room.sockets.set(playerId, ws);
      if (old && old !== ws) {
        sendTo(old, { type: 'replaced' });
        old.close(4000);
      }
      sendTo(ws, { type: 'joined', code: room.code, token: player.token });
    };

    const detach = () => {
      room = null;
      playerId = null;
    };

    const findRoom = (code) => {
      const r = rooms.get(String(code || '').toUpperCase());
      if (!r) throw new GameError('Aucune partie avec ce code.');
      return r;
    };

    function handle(msg) {
      if (msg.type === 'ping') return sendTo(ws, { type: 'pong' });
      if (!room) {
        if (msg.type === 'create') {
          const r = createRoom();
          try {
            attach(r, r.addPlayer(msg.name));
          } catch (err) {
            rooms.delete(r.code);
            throw err;
          }
          return r.flush();
        }
        if (msg.type === 'join') {
          const r = findRoom(msg.code);
          attach(r, r.addPlayer(msg.name));
          return r.flush();
        }
        if (msg.type === 'resume') {
          const r = rooms.get(String(msg.code || ''));
          const player = r?.players.find((p) => p.token === msg.token);
          // « passive » : ne pas voler la place d'un autre onglet ouvert.
          if (!player || (msg.passive && player.connected)) {
            return sendTo(ws, { type: 'resume_failed', busy: Boolean(player) });
          }
          attach(r, player);
          r.reconnect(player.id);
          r.dirty = true;
          return r.flush();
        }
        return;
      }
      switch (msg.type) {
        case 'start': room.start(playerId); break;
        case 'ready': room.ready(playerId); break;
        case 'task': room.taskAction(playerId, msg); break;
        case 'sabotage': room.sabotage(playerId, msg.target, msg.kind); break;
        case 'meeting': room.callMeeting(playerId); break;
        case 'vote': room.vote(playerId, msg.target); break;
        case 'replay': room.replay(playerId); break;
        case 'leave':
          room.leave(playerId);
          room.sockets.delete(playerId);
          sendTo(ws, { type: 'left' });
          room.flush();
          return detach();
        default: return;
      }
      room.flush();
    }

    ws.on('message', (data) => {
      const now = Date.now();
      tokens = Math.min(40, tokens + ((now - last) / 1000) * 20);
      last = now;
      if (tokens < 1) return;
      tokens -= 1;
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;
      try {
        handle(msg);
      } catch (err) {
        if (!(err instanceof GameError)) console.error(err);
        sendTo(ws, { type: 'error', message: err instanceof GameError ? err.message : 'Erreur du serveur.' });
      }
    });

    ws.on('close', () => {
      if (!room || room.sockets.get(playerId) !== ws) return;
      room.sockets.delete(playerId);
      room.disconnect(playerId);
      room.flush();
    });
  });

  const ticker = setInterval(() => {
    for (const [code, room] of rooms) {
      try {
        room.tick();
      } catch (err) {
        console.error(`Salle ${code} :`, err);
      }
      if (room.emptySince !== null && clock() - room.emptySince > EMPTY_ROOM_MS * config.timeScale) {
        rooms.delete(code);
      }
    }
  }, config.timeScale > 1 ? 20 : 100);

  // Coupe les connexions mortes (téléphone verrouillé, réseau perdu).
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) ws.terminate();
      else {
        ws.isAlive = false;
        ws.ping();
      }
    }
  }, 10_000);

  const close = () => new Promise((resolve) => {
    clearInterval(ticker);
    clearInterval(heartbeat);
    for (const ws of wss.clients) ws.terminate();
    wss.close(() => server.close(() => resolve()));
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, () => {
      resolve({ server, rooms, port: server.address().port, close });
    });
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const config = loadConfig();
  startServer(config).then(({ port }) => {
    console.log(`Le Braquage écoute sur ${config.tlsCert ? 'https' : 'http'}://localhost:${port}`);
  });
}
