/**
 * A quick look at the game.
 *
 *   node scripts/shot-hud.mjs [mapId]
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
    const { readFileSync } = await import('node:fs');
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
const mapId = process.argv[2];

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
await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
await page.evaluateOnNewDocument(() => {
  localStorage.setItem('beamng-web.settings.v1', JSON.stringify({ quality: 'medium', autoQuality: false, shadows: true, bloom: false }));
  localStorage.setItem('beamng.quality.auto', 'manual');
});
await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => document.getElementById('loading')?.classList.contains('hidden'), {
  timeout: 120000,
});
if (mapId) {
  await page.evaluate((m) => {
    localStorage.setItem('beamng.map', m);
  }, mapId);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.getElementById('loading')?.classList.contains('hidden'), { timeout: 120000 });
}
await page.evaluate(() => document.querySelector('.menu-btn[data-action="play"]')?.click());
await page.waitForFunction(() => !document.getElementById('hud')?.classList.contains('hidden'), {
  timeout: 60000,
});
await page.waitForFunction(() => (window.beamng?.frame ?? 0) > 3, { timeout: 60000 });
await page.keyboard.down('KeyW');
await sleep(3000);
await page.keyboard.up('KeyW');
await sleep(600);
await page.evaluate(() => { const b = document.getElementById('notifications'); if (b) b.innerHTML = ''; });
await sleep(300);
await page.screenshot({ path: 'artifacts/look/hud.png' });
await page.screenshot({
  path: 'artifacts/look/hud-cluster.png',
  clip: { x: 800, y: 400, width: 480, height: 320 },
});
console.log('shot taken');
await browser.close();
