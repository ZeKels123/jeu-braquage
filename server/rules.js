// Constantes de jeu et équilibrage. Toutes les durées sont en millisecondes.
export const MIN_PLAYERS = 4;
export const MAX_PLAYERS = 8;
export const NAME_MAX = 14;

export const JOBS = ['crocheteur', 'hacker', 'electricien', 'guetteur'];
export const JOB_LABELS = {
  crocheteur: 'Crocheteur',
  hacker: 'Hacker',
  electricien: 'Électricien',
  guetteur: 'Guetteur',
};
export const PHASES = ['Entrée', 'Couloirs', 'Chambre forte'];

export const BRIEFING_MS = 45_000;
export const FIRST_TASK_DELAY_MS = 3_000;
// Cadence minimale d'une tâche à la suivante : une équipe rapide ne finit pas en 3 minutes.
export const CYCLE_MS = 18_000;
export const PAUSE_MIN_MS = 3_500;
export const PAUSE_MAX_MS = 10_000;

export const SABOTAGE_COOLDOWN_MS = 45_000;
export const SABOTAGE_KINDS = ['brouiller', 'retourner'];

export const MEETING_MS = 60_000;
export const MEETING_RESULT_MS = 5_000;
export const MEETING_GAP_MS = 60_000;
export const ARREST_TRAITOR_ALARM = -25;
export const ARREST_INNOCENT_ALARM = 15;

export const LOBBY_GHOST_MS = 90_000;
export const HOST_GRACE_MS = 10_000;

// Réglages par phase (indice 0 à 2).
export const DIFFICULTY = {
  crocheteur: [
    { zone: 0.27, period: 3200, limit: 20_000 },
    { zone: 0.22, period: 2800, limit: 19_000 },
    { zone: 0.18, period: 2500, limit: 18_000 },
  ],
  hacker: [
    { length: 4, symbols: 6, show: 3500, limit: 18_000 },
    { length: 5, symbols: 6, show: 4000, limit: 19_000 },
    { length: 6, symbols: 8, show: 4500, limit: 20_000 },
  ],
  electricien: [
    { wires: 4, limit: 30_000 },
    { wires: 5, limit: 30_000 },
    { wires: 6, limit: 32_000 },
  ],
  guetteur: [
    { cells: 16, cols: 4, limit: 15_000 },
    { cells: 25, cols: 5, limit: 14_000 },
    { cells: 36, cols: 6, limit: 14_000 },
  ],
};

export function phaseFor(vault) {
  if (vault >= 66) return 2;
  if (vault >= 33) return 1;
  return 0;
}

// Équilibrage : calibré pour qu'une bonne équipe (75 à 90 % de réussite)
// ouvre le coffre en 7 à 9 minutes sur une partie de 10 minutes.
// Vérifié par test/balance.js.
export function balanceFor(playerCount, durationSeconds) {
  const ratio = durationSeconds / 600;
  const loyals = playerCount - 1;
  const successesToOpen = Math.max(3, Math.round(25 * loyals * ratio));
  const failuresToAlarm = Math.max(3, Math.round((5.5 * loyals + 19) * ratio));
  return {
    successesToOpen,
    failuresToAlarm,
    vaultPerSuccess: 100 / successesToOpen,
    alarmPerFailure: 100 / failuresToAlarm,
  };
}
