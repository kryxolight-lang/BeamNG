/**
 * Takes a picture of the scenery of a map.
 *
 * The game is put into the photo mode and the free camera is flown with
 * WASD, so the imported models can be looked at from every side.
 *
 *   node scripts/shot-scenery.mjs <mapId> [flySeconds] [fileName]
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core');

async function chromiumExecutable() {
  const chromium = require('@sparticuz/chromium').default;
  const exec = await chromium.executablePath();
  const libDir = '/tmp/al2023/lib';
  if (!existsSync(libDir)) {
    const pkg = require.resolve('@sparticuz/chromium', { paths: [process.cwd()] });
    const { brotliDecompressSync } = await import('node:zlib');
    const { readFileSync } = await('node:fs');
    const br = join(require('node:path').dirname(require('node:path').dirname(pkg)), 'bin', 'al2023.tar.br');
    writeFileSync('/tmp/al2023.tar', brotliDecompressSync(readFileSync(br)));
    mkdirSync('/tmp/al2023', { recursive: true });
    spawn('tar', ['-xf', '/tmp/al2023.tar', '-C', '/tmp/al2023']);
  }
  process.env.LD_LIBRARY_PATH = `${libDir}:/tmp:${process.env.LD_LIBRARY_PATH ?? ''}`;
  return exec;
}

const URL = process.env.CAPTURE_URL ?? 'http://127.0.0.1:4173';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mapId = process.argv[2] ?? 'westcoast';
const flySeconds = Number(process.argv[3] ?? 0.6);
const upSeconds = Number(process.argv[4] ?? 0);
const fileName = process.argv[5] ?? `scenery-${mapId}`;

mkdirSync('artifacts/look', { recursive: true });

const browser = await puppeteer.launch({
  executablePath: await chromiumExecutable(),
  headless: true,
  args: [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-dev-shm-usage',
    '--no-zygote',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--enable-features=SharedArrayBuffer',
    '--window-size=1280,720',
  ],
});

const page = await browser.newPage();
const problems = [];
page.on('console', (m) => {
  if (m.type() === 'error') problems.push(m.text().slice(0, 200));
});
page.on('pageerror', (e) => problems.push(String(e).slice(0, 200)));
await page.setViewport({ width: 1280, height: 720 });
await page.evaluateOnNewDocument(() => {
  localStorage.setItem('beamng-web.settings.v1', JSON.stringify({ quality: 'medium', autoQuality: false, shadows: true, bloom: false }));
  localStorage.setItem('beamng.quality.auto', 'manual');
});
await page.evaluateOnNewDocument((m) => {
  localStorage.setItem('beamng.map', m);
}, mapId);

await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => document.getElementById('loading')?.classList.contains('hidden'), { timeout: 180000 });
await page.evaluate(() => document.querySelector('.menu-btn[data-action="play"]')?.click());
await page.waitForFunction(() => (window.beamng?.frame ?? 0) > 3, { timeout: 60000 });

console.log('telemetry before photo', JSON.stringify(await page.evaluate(() => window.beamng)));
// the photo mode gives the free camera, so the scenery can be inspected
await page.keyboard.press('KeyF');
await sleep(600);
if (flySeconds > 0) {
  await page.keyboard.down('KeyW');
  await sleep(flySeconds * 1000);
  await page.keyboard.up('KeyW');
}
if (upSeconds > 0) {
  await page.keyboard.down('Space');
  await sleep(upSeconds * 1000);
  await page.keyboard.up('Space');
}
console.log('telemetry after photo', JSON.stringify(await page.evaluate(() => window.beamng)));
await sleep(500);
await page.evaluate(() => {
  const b = document.getElementById('notifications');
  if (b) b.innerHTML = '';
  for (const id of ['garage', 'menu', 'pause', 'hud']) {
    const el = document.getElementById(id);
    if (el) el.style.visibility = 'hidden';
  }
});
await sleep(300);
await page.screenshot({ path: `artifacts/look/${fileName}.png` });
console.log('shot', fileName, 'problems:', problems.slice(0, 6));
await browser.close();
