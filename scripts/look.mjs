/**
 * Ad-hoc look at the cars in the game.  Opens the garage of every vehicle
 * and takes a picture of it, so the imported models can be judged.
 *
 *   node scripts/look.mjs [vehicleId ...]
 */
import { spawn } from 'node:child_process';
import { writeFileSync, existsSync, mkdirSync } from 'node:fs';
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
    const br = join(
      require('node:path').dirname(require('node:path').dirname(pkg)),
      'bin',
      'al2023.tar.br',
    );
    writeFileSync('/tmp/al2023.tar', brotliDecompressSync(readFileSync(br)));
    mkdirSync('/tmp/al2023', { recursive: true });
    spawn('tar', ['-xf', '/tmp/al2023.tar', '-C', '/tmp/al2023']);
  }
  process.env.LD_LIBRARY_PATH = `${libDir}:/tmp:${process.env.LD_LIBRARY_PATH ?? ''}`;
  return exec;
}

const URL = process.env.CAPTURE_URL ?? 'http://127.0.0.1:4173';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const only = process.argv.slice(2);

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
await page.evaluateOnNewDocument(() => {
  localStorage.setItem(
    'beamng-web.settings.v1',
    JSON.stringify({ quality: 'medium', autoQuality: false, shadows: true, bloom: false }),
  );
  localStorage.setItem('beamng.quality.auto', 'manual');
});
await page.setViewport({ width: 1280, height: 720 });
await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => document.getElementById('loading')?.classList.contains('hidden'), {
  timeout: 180000,
});

await page.evaluate(() => document.querySelector('.menu-btn[data-action="garage"]')?.click());
await page.waitForFunction(() => !document.getElementById('garage')?.classList.contains('hidden'), {
  timeout: 30000,
});
await sleep(1200);

const ids = await page.evaluate(() =>
  [...document.getElementById('garage-vehicle').options].map((o) => o.value),
);
const wanted = only.length ? ids.filter((id) => only.includes(id)) : ids;
console.log('vehicles:', wanted.join(', '));

for (const id of wanted) {
  await page.evaluate((v) => {
    const sel = document.getElementById('garage-vehicle');
    sel.value = v;
    sel.dispatchEvent(new Event('change'));
  }, id);
  await sleep(2600);
  await page.evaluate(() => {
    const box = document.getElementById('notifications');
    if (box) box.innerHTML = '';
    // the garage panel covers the scene, so it is hidden for the picture
    for (const id of ['garage', 'menu', 'pause', 'hud']) {
      const el = document.getElementById(id);
      if (el) el.style.visibility = 'hidden';
    }
  });
  await sleep(400);
  await page.screenshot({ path: `artifacts/look/${id}.png` });
  await page.evaluate(() => {
    for (const id of ['garage', 'menu', 'pause', 'hud']) {
      const el = document.getElementById(id);
      if (el) el.style.visibility = '';
    }
  });
  console.log('shot', id);
}

await browser.close();
console.log('done');
