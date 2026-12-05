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

/**
 * Drops the on screen toasts.  They live for three and a half rendered
 * seconds, which a software renderer stretches out enormously, so waiting
 * for them would take minutes.  Removing them gives the same picture a
 * player sees a moment later.
 */
async function clearNotifications(page) {
  await page.evaluate(() => {
    const box = document.getElementById('notifications');
    if (box) box.innerHTML = '';
  });
}

/**
 * Waits until the on screen notifications have faded away on their own.
 */
async function waitForNoNotifications(page) {
  const timeout = Number(process.env.CAPTURE_SETTLE ?? 25000);
  try {
    await page.waitForFunction(
      () => (document.getElementById('notifications')?.childElementCount ?? 0) === 0,
      { timeout, polling: 500 },
    );
  } catch {
    await clearNotifications(page);
  }
  await sleep(500);
}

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
  // the camera toasts would cover the car
  await waitForNoNotifications(page);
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

  /**
   * Reads the state of the last rendered frame from the HUD.  The telemetry
   * runs ahead of the renderer, so the numbers on screen are the ones the
   * screenshot is going to show.
   */
  const hudState = () =>
    page.evaluate(() => {
      const rows = [...document.querySelectorAll('#objective-list li')];
      const crashRow = rows.find((li) => li.textContent?.includes('Crash'));
      const progress = crashRow?.querySelector('.obj-progress')?.textContent ?? '0 / 0';
      return {
        speed: Number(document.getElementById('speed-value')?.textContent ?? 0),
        crashes: Number(progress.split('/')[0].trim()) || 0,
      };
    });

  let captured = false;
  for (let attempt = 0; attempt < 3 && !captured; attempt++) {
    await page.keyboard.down('KeyW');
    // the renderer is slow, so the capture waits for the car to actually
    // pick up speed instead of guessing a duration
    for (let i = 0; i < 150; i++) {
      await sleep(150);
      const state = await hudState();
      // a crash means the car left the road, so the shot is retaken
      if (state.crashes > 0) break;
      if (state.speed >= 15) {
        // the "Free Roam" toast would sit in the middle of the shot
        await clearNotifications(page);
        await page.screenshot({ path: 'artifacts/gameplay.png' });
        captured = true;
        break;
      }
    }
    await page.keyboard.up('KeyW');
    if (captured) break;
    // back to the spawn point for another try
    await page.keyboard.press('KeyT');
    await sleep(2500);
  }
  if (!captured) console.warn('the car never reached the road, keeping the old shot');

  await page.close();
}

console.log('captures written');
await browser.close();
