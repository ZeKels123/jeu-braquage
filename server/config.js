// Configuration par variables d'environnement.
function num(name, fallback, min, max) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const v = Number(raw);
  if (!Number.isFinite(v) || v < min || v > max) {
    throw new Error(`${name} invalide : "${raw}" (attendu entre ${min} et ${max})`);
  }
  return v;
}

export function loadConfig() {
  return {
    port: num('PORT', 3000, 0, 65535),
    host: process.env.HOST || '0.0.0.0',
    durationSeconds: num('GAME_DURATION_SECONDS', 600, 60, 3600),
    // Adresse publique utilisée dans le QR code (ex. https://braquage.exemple.fr).
    publicUrl: (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, ''),
    tlsCert: process.env.TLS_CERT || '',
    tlsKey: process.env.TLS_KEY || '',
    // Accélère l'horloge du jeu, pour les tests uniquement.
    timeScale: num('TIME_SCALE', 1, 0.1, 100),
    maxRooms: num('MAX_ROOMS', 200, 1, 10000),
  };
}
