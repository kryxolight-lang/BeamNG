/**
 * Takes the screenshot set that is published with the project.
 *
 * Run against a production preview server:
 *   npm run build && npm run preview &
 *   node scripts/capture.mjs
 *
 * The stills are taken with the shadows enabled.  A software renderer has to
 * redraw the whole scene for the shadow map, which starves the physics
 * worker, so the driving shot is taken in a second pass without the extra
 * shadow pass.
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
  const { brotliDecompressSync } = await import('node:zlib');
  const { readFileSync } = await import('node:fs');
  const libDir = '/tmp/al2023/lib';
  if (!existsSync(libDir)) {
    const pkg = require.resolve('@sparticuz/chromium', { paths: [process.cwd()] });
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

/** Opens the game and returns a ready to use page. */
async function openGame(settings) {
  const page = await browser.newPage();
  await page.evaluateOnNewDocument((s) => {
    if (s) {
      localStorage.setItem('beamng-web.settings.v1', JSON.stringify(s));
      // the tier was picked by hand, so the automatic detection leaves it alone
      localStorage.setItem('beamng.quality.auto', 'manual');
    }
  }, settings ?? null);
  await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 2 });
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => document.getElementById('loading')?.classList.contains('hidden'), {
    timeout: 120000,
  });
  return page;
}

const telemetry = (page) => page.evaluate(() => window.beamng ?? null);

// ---------------------------------------------------------------------------
// Pass 1 - the stills, with the shadows on
// ---------------------------------------------------------------------------
{
  const page = await openGame({
    quality: 'medium',
    autoQuality: false,
    shadows: true,
    bloom: false,
  });

  await sleep(1200);
  await page.screenshot({ path: 'artifacts/menu.png' });

  await page.evaluate(() => document.querySelector('.menu-btn[data-action="garage"]')?.click());
  await page.waitForFunction(() => !document.getElementById('garage')?.classList.contains('hidden'), {
    timeout: 30000,
  });
  await sleep(1800);
  await page.screenshot({ path: 'artifacts/garage.png' });

  await page.evaluate(() =>
    document.querySelector('.garage-actions [data-action="garage-test"]')?.click(),
  );
  await page.waitForFunction(() => !document.getElementById('hud')?.classList.contains('hidden'), {
    timeout: 60000,
  });
  await page.waitForFunction(() => (window.beamng?.frame ?? 0) > 3, { timeout: 60000 });
  await sleep(2500);
  await page.screenshot({ path: 'artifacts/spawn.png' });

  // the orbit camera shows the whole car
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press('KeyV');
    await sleep(600);
  }
  // the camera toasts fade with the frame time, and the software renderer
  // is slow, so they need a while to disappear
  await sleep(Number(process.env.CAPTURE_SETTLE ?? 8000));
  await page.screenshot({ path: 'artifacts/car-zoom-full.png' });
  await page.screenshot({
    path: 'artifacts/car-zoom.png',
    clip: { x: 500, y: 280, width: 360, height: 200 },
  });

  await page.keyboard.press('Escape');
  await sleep(900);
  await page.screenshot({ path: 'artifacts/pause.png' });

  await page.close();
}

// ---------------------------------------------------------------------------
// Pass 2 - the car on the road
// ---------------------------------------------------------------------------
{
  const page = await openGame(null);
  await page.evaluate(() => document.querySelector('.menu-btn[data-action="play"]')?.click());
  await page.waitForFunction(() => !document.getElementById('hud')?.classList.contains('hidden'), {
    timeout: 60000,
  });
  await page.waitForFunction(() => (window.beamng?.frame ?? 0) > 3, { timeout: 60000 });
  await sleep(1500);

  await page.keyboard.down('KeyW');
  // the renderer is slow, so the capture waits for the car to actually pick
  // up speed instead of guessing a duration
  for (let i = 0; i < 60; i++) {
    await sleep(200);
    const state = await telemetry(page);
    if ((state?.speed ?? 0) > 4) break;
  }
  await page.screenshot({ path: 'artifacts/gameplay.png' });
  await page.keyboard.up('KeyW');

  await page.close();
}

console.log('captures written');
await browser.close();
