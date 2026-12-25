# Le Braquage

Jeu d'ambiance en français pour 4 à 8 joueurs dans la même pièce, chacun sur son téléphone.
L'équipe doit ouvrir le coffre ; un traître secret sabote le casse.

## Lancer en local

Il faut Node.js 20 ou plus récent.

```bash
npm install
npm start          # http://localhost:3000
```

Pour jouer avec des téléphones sur le même wifi, ouvrez **sur l'appareil de l'hôte**
l'adresse IP de l'ordinateur (ex. `http://192.168.1.20:3000`), pas `localhost` :
le QR code reprend l'adresse utilisée. En HTTP, c'est suffisant pour essayer.

Pour un essai en HTTPS par internet sans hébergeur, avec
[cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) :

```bash
npm start
cloudflared tunnel --url http://localhost:3000   # affiche une adresse https://…
```

Ouvrez cette adresse sur le téléphone de l'hôte.

## Mettre en ligne

Les parties sont gardées en mémoire : lancez **une seule instance**. Un redémarrage efface
les parties en cours. L'hébergement doit accepter les WebSockets.

### En un clic depuis GitHub (Render)

[Déployer sur Render](https://render.com/deploy?repo=https://github.com/ZeKels123/jeu-braquage/tree/claude/dazzling-cori-czbe9a)

La configuration est dans `render.yaml` (offre gratuite, région Francfort).
Après fusion dans `main`, retirez `/tree/…` à la fin du lien.

### Hébergeur Node.js (Render, Railway…)

1. Créez un « Web Service » à partir de ce dépôt.
2. Commande de construction : `npm ci` ; commande de démarrage : `npm start`.
3. Contrôle de santé (facultatif) : `/healthz`.
4. Définissez `PUBLIC_URL` avec l'adresse `https://…` fournie.

Le HTTPS est fourni par l'hébergeur, et `PORT` est en général défini par lui.
Les offres gratuites peuvent mettre le service en veille : ouvrez la page quelques minutes avant de jouer.

### Docker

```bash
docker build -t braquage .
docker run -d --restart unless-stopped -p 127.0.0.1:3000:3000 \
  -e PUBLIC_URL=https://braquage.example.com braquage
```

### Serveur personnel avec Caddy (certificat automatique)

```
braquage.example.com {
    reverse_proxy localhost:3000
}
```

Avec nginx, transmettez les en-têtes `Upgrade`, `Connection`, `Host` et `X-Forwarded-Proto`.

## Configuration

| Variable | Défaut | Rôle |
|---|---|---|
| `PORT` | `3000` | Port d'écoute |
| `HOST` | `0.0.0.0` | Interface d'écoute |
| `GAME_DURATION_SECONDS` | `600` | Durée d'une partie (60 à 3600) |
| `PUBLIC_URL` | (adresse de la requête) | Adresse mise dans le QR code |
| `TLS_CERT`, `TLS_KEY` | (aucun) | Fichiers PEM pour servir le HTTPS sans proxy |
| `MAX_ROOMS` | `200` | Nombre maximal de salles |
| `TIME_SCALE` | `1` | Accélère l'horloge (tests seulement) |

## Règles

- Un traître tiré au hasard. Le rôle s'affiche avec « Mon rôle » ; les sabotages du traître sont au même endroit.
- Métiers : Crocheteur, Hacker, Électricien (un autre joueur voit l'ordre des fils et le dicte), Guetteur.
- Trois phases selon le coffre : Entrée (0 %), Couloirs (33 %), Chambre forte (66 %).
- Sabotage : brouiller ou retourner la prochaine tâche d'un joueur, avec recharge de 45 s.
- Réunion : une par joueur, 60 s entre deux, chrono en pause. La majorité relative arrête ;
  égalité (vote « Passer » compris) : personne. Le vote se clôt dès que tous ont voté.
- Traître arrêté : alarme −25. Innocent arrêté : alarme +15.

## Tests

```bash
npm test                   # règles + partie complète à 5 joueurs par WebSocket (environ 1 min)
npm run test:equilibrage   # milliers de parties simulées, de 4 à 8 joueurs
```

Affichage sur téléphone (4 tailles d'écran, captures dans `test/screenshots/`) :

```bash
npm i --no-save playwright && npx playwright install chromium
npm run test:mobile
```

## Équilibrage

Les réglages sont dans `server/rules.js`. D'après la simulation, avec un traître discret :

| Réussite des loyaux | Victoire de l'équipe | Coffre ouvert en |
|---|---|---|
| 95 % | ~100 % | 6,5 à 7 min |
| 85 % | plus de 95 % | 7 à 8 min |
| 75 % | 15 à 55 % (moins à 8 joueurs) | 7,5 à 8,5 min |
| 55 % | ~0 % | (perdu) |

La simulation ne modélise ni les réunions ni le comportement réel des joueurs : à ajuster après quelques parties.

## Limites connues

- Les iPhone n'autorisent pas les vibrations depuis le web ; les sons fonctionnent (vérifiez le mode silencieux).
- Au Crocheteur, le téléphone indique l'instant de l'appui pour compenser le réseau. Le serveur le borne
  à 1,5 s de sa propre horloge et recalcule la position, mais un joueur qui modifie le code de la page
  pourrait tricher dans cette marge.
- Un joueur déconnecté ne reçoit pas de pénalité : sa tâche l'attend.

## Organisation

```
server/   config, serveur HTTP + WebSocket, salles, mini-jeux, équilibrage
public/   client sans framework (HTML, CSS, JavaScript)
test/     règles, partie complète, équilibrage, affichage mobile
```
