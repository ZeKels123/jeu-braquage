// Affichage à la taille d'un téléphone : 4 navigateurs jouent le début d'une partie.
// Nécessite Playwright et Chromium (npm i -D playwright && npx playwright install chromium).
// Captures dans test/screenshots/.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { startServer } from '../server/index.js';
import { loadConfig } from '../server/config.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = fileURLToPath(new URL('./screenshots/', import.meta.url));
mkdirSync(OUT, { recursive: true });

const server = await startServer({ ...loadConfig(), port: 0, host: '127.0.0.1', durationSeconds: 90 });
const base = `http://127.0.0.1:${server.port}`;
const browser = await chromium.launch();
const errors = [];
// Du petit téléphone au grand.
const sizes = [[360, 640], [375, 667], [390, 844], [430, 932]];

async function shot(page, name) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 0, `${name} : défilement horizontal de ${overflow}px`);
  await page.screenshot({ path: `${OUT}${name}.png` });
}

// Les éléments de la tâche doivent rester au-dessus de la barre du bas.
async function checkReachable(page, name) {
  const hidden = await page.evaluate(() => {
    window.scrollTo(0, document.body.scrollHeight);
    const top = document.querySelector('.bottom').getBoundingClientRect().top;
    const bottom = document.querySelector('.area').getBoundingClientRect().bottom;
    window.scrollTo(0, 0);
    return bottom - top;
  });
  assert.ok(hidden <= 1, `${name} : ${hidden}px cachés par la barre du bas`);
}

try {
  const pages = [];
  for (const [i, [width, height]] of sizes.entries()) {
    const context = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    pages.push(page);
    await page.goto(i === 0 ? base : pages[0].url());
    if (i === 0) await shot(page, '01-accueil');
    await page.fill('#name', ['Alice', 'Bruno', 'Maximilienne14', '<img src=x>'][i]);
    await page.getByRole('button', { name: i === 0 ? 'Créer la partie' : 'Rejoindre' }).click();
    await page.locator('.room-code').waitFor();
  }
  const [host] = pages;
  await host.getByRole('button', { name: 'Lancer le casse' }).waitFor();
  await shot(host, '02-salon');
  assert.equal(await host.locator('.players img').count(), 0, 'pseudo interprété comme du HTML');
  await host.getByRole('button', { name: 'Lancer le casse' }).click();
  await pages[1].getByRole('button', { name: 'J’ai compris' }).waitFor();
  await shot(pages[1], '03-regles');
  for (const page of pages) await page.getByRole('button', { name: 'J’ai compris' }).click();

  for (const page of pages) await page.locator('.task').waitFor({ timeout: 10_000 });
  for (const [i, page] of pages.entries()) {
    const job = (await page.locator('.task h2').textContent()).split(' ')[0];
    await shot(page, `04-tache-${job}-${sizes[i][0]}x${sizes[i][1]}`);
    await checkReachable(page, `${job} ${sizes[i].join('x')}`);
    const broken = await page.evaluate(() => {
      const grid = document.querySelector('.grid');
      if (grid && getComputedStyle(grid).gridTemplateColumns.split(' ').length < 4) return 'grille mal formée';
      const lines = [...document.querySelectorAll('.wire .line')];
      if (lines.some((l) => getComputedStyle(l).backgroundColor === 'rgba(0, 0, 0, 0)')) return 'fils sans couleur';
      return null;
    });
    assert.equal(broken, null);
  }

  // Rechargement : même place et même tâche.
  const jobBefore = await pages[2].locator('.job').textContent();
  await pages[2].reload();
  await pages[2].locator('.job').waitFor();
  assert.equal(await pages[2].locator('.job').textContent(), jobBefore);

  await host.getByRole('button', { name: /Mon rôle/ }).click();
  await shot(host, '05-role');
  await host.getByRole('button', { name: 'Cacher' }).click();
  for (const [i, page] of pages.entries()) {
    await page.getByRole('button', { name: /Mon rôle/ }).click();
    if (await page.locator('.sheet.traitor').count()) await shot(page, `06-traitre-${sizes[i][0]}`);
    await page.getByRole('button', { name: 'Cacher' }).click();
  }

  const meetingButton = host.getByRole('button', { name: /Réunion$/ });
  await meetingButton.click({ timeout: 45_000 });
  await host.getByRole('button', { name: 'Confirmer ?' }).click();
  await pages[3].getByRole('button', { name: 'Passer' }).waitFor();
  await shot(pages[0], '07-reunion');
  for (const page of pages) await page.getByRole('button', { name: 'Passer' }).click();
  await host.getByText('Personne n’est arrêté').waitFor();

  await host.getByRole('button', { name: /Rejouer/ }).waitFor({ timeout: 90_000 });
  await shot(host, '08-fin');
  assert.deepEqual(errors, []);
  console.log(`Affichage OK. Captures dans ${OUT}`);
} finally {
  await browser.close();
  await server.close();
}
