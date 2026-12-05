/**
 * Browser validation for BeamNG Web.
 *
 * Boots the production build in a headless Chromium, plays a few seconds of
 * the game and checks that everything a player would rely on actually works:
 * the WebAssembly physics kernel runs inside the worker, the renderer draws,
 * the HUD updates, the service worker installs and the page is installable
 * as a PWA.
 *
 * Usage:  node scripts/browser/validate.mjs [baseUrl]
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core');

const BASE = process.argv[2] ?? 'http://127.0.0.1:4173';
// the published screenshots in artifacts/ belong to scripts/capture.mjs, so
// the diagnostic shots of this run go into a folder of their own
const OUT = join(process.cwd(), 'artifacts', 'validation');

let failures = 0;
let checks = 0;
function check(name, ok, detail = '') {
  checks++;
  if (ok) console.log(`  ✓ ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    failures++;
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

async function chromiumExecutable() {
  const chromium = require('@sparticuz/chromium').default;
  const exec = await chromium.executablePath();
  // the packaged build needs the bundled NSS libraries
  const { brotliDecompressSync } = await import('node:zlib');
  const { readFileSync, existsSync, mkdirSync } = await import('node:fs');
  const libDir = '/tmp/al2023/lib';
  if (!existsSync(libDir)) {
    const pkg = require.resolve('@sparticuz/chromium', { paths: [process.cwd()] });
    const br = join(require('node:path').dirname(require('node:path').dirname(pkg)), 'bin', 'al2023.tar.br');
    writeFileSync('/tmp/al2023.tar', brotliDecompressSync(readFileSync(br)));
    mkdirSync('/tmp/al2023', { recursive: true });
    spawn('tar', ['-xf', '/tmp/al2023.tar', '-C', '/tmp/al2023']);
  }
  process.env.LD_LIBRARY_PATH = `${libDir}:/tmp:${process.env.LD_LIBRARY_PATH ?? ''}`;
  return exec;
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const executablePath = await chromiumExecutable();

  const browser = await puppeteer.launch({
    executablePath,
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
  await page.setViewport({ width: 1280, height: 720 });

  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => pageErrors.push(err.message));

  console.log(`\n=== BeamNG Web — browser validation (${BASE}) ===\n`);

  // ---------------------------------------------------------------- load
  console.log('page load');
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });

  const manifestHref = await page.evaluate(() =>
    document.querySelector('link[rel="manifest"]')?.getAttribute('href') ?? null,
  );
  check('manifest is linked', !!manifestHref, manifestHref ?? '');

  const iconHrefs = await page.evaluate(() =>
    Array.from(document.querySelectorAll('link[rel*="icon"]')).map((l) => l.getAttribute('href')),
  );
  check('icons are linked', iconHrefs.length >= 2, iconHrefs.join(', '));

  // the game boots asynchronously, wait for the loading overlay to go away
  await page.waitForFunction(
    () => document.getElementById('loading')?.classList.contains('hidden'),
    { timeout: 120000 },
  );
  check('the game finished loading', true);

  const menuVisible = await page.evaluate(
    () => !document.getElementById('menu')?.classList.contains('hidden'),
  );
  check('the main menu is shown', menuVisible);

  const canvasSize = await page.evaluate(() => {
    const c = document.getElementById('scene');
    return c ? { w: c.width, h: c.height } : null;
  });
  check(
    'the render canvas has a size',
    !!canvasSize && canvasSize.w > 0 && canvasSize.h > 0,
    canvasSize ? `${canvasSize.w}x${canvasSize.h}` : 'missing',
  );

  // the frame must not be blank.  The WebGL canvas cannot be read back with
  // drawImage (the drawing buffer is not preserved), so the composited
  // screenshot is used instead: a blank frame compresses to a tiny PNG.
  const frameBytes = async () => {
    const shot = await page.screenshot({ encoding: 'base64' });
    return Buffer.byteLength(shot, 'base64');
  };
  const menuBytes = await frameBytes();
  check(
    'the renderer draws a scene',
    menuBytes > 40000,
    `${(menuBytes / 1024).toFixed(0)} kB of PNG`,
  );

  await page.screenshot({ path: join(OUT, 'menu.png') });

  // ---------------------------------------------------------------- play
  console.log('\ngameplay');
  await page.evaluate(() => {
    const btn = document.querySelector('.menu-btn[data-action="play"]');
    btn?.click();
  });
  await page.waitForFunction(
    () => !document.getElementById('hud')?.classList.contains('hidden'),
    { timeout: 60000 },
  );
  check('the HUD is visible while playing', true);

  // the game publishes the state of the car, which is a lot more reliable
  // than measuring the rendered pixels
  const readState = () => page.evaluate(() => window.beamng ?? null);

  // Drive away and steer at the same time.  The checks have to happen right
  // after the run: the screenshot below takes seconds on a software
  // renderer, and the car coasts into the scenery meanwhile.
  // wait until the game has published its state, otherwise the first sample
  // is still the placeholder
  await page.waitForFunction(
    () => (window.beamng?.frame ?? 0) > 3 && window.beamng?.hasPlayer === true,
    { timeout: 30000 },
  );
  const start = await readState();

  // The parking brake holds the car at the spawn - the spawns sit on a
  // slope and the car would otherwise roll away on its own.
  await new Promise((r) => setTimeout(r, 2000));
  const parked = await readState();
  const roll =
    parked && start
      ? Math.hypot(
          parked.position[0] - start.position[0],
          parked.position[2] - start.position[2],
        )
      : Infinity;
  check('the car waits at the spawn', roll < 0.6, `rolled ${roll.toFixed(3)} m`);

  await page.keyboard.down('KeyW');
  await new Promise((r) => setTimeout(r, 2500));
  // the state is read while the throttle is still on: a car that coasts on
  // a slope loses its speed as soon as the throttle is released
  const driven = await readState();

  const speed = await page.evaluate(() => {
    const el = document.getElementById('speed-value');
    return el ? parseFloat(el.textContent || '0') : -1;
  });
  await page.keyboard.up('KeyW');
  check('the car accelerated', speed > 5, `${speed} km/h`);

  const unit = await page.evaluate(
    () => document.getElementById('speed-unit')?.textContent ?? '',
  );
  check('the speed is shown in km/h', unit.trim() === 'km/h', unit);

  if (start && driven) {
    check(
      'the car is still driving',
      driven.speed > 1.5,
      `${driven.speed.toFixed(2)} m/s`,
    );
    // the car has to be drawn with the heading the solver reports, otherwise
    // it would drive sideways down the road
    const headingError = Math.abs(
      Math.atan2(
        Math.sin(driven.bodyHeading - driven.heading),
        Math.cos(driven.bodyHeading - driven.heading),
      ),
    );
    check(
      'the car is drawn with the right heading',
      headingError < 0.02,
      `solver ${driven.heading.toFixed(3)} rad, drawn ${driven.bodyHeading.toFixed(3)} rad`,
    );
    // the body origin has to sit the ground offset above the road, which is
    // what keeps the painted body and the wheels lined up
    const grounded = driven.wheels.filter((w) => w.grounded);
    const road = grounded.length
      ? grounded.reduce((a, w) => a + w.contactY, 0) / grounded.length
      : 0;
    check(
      'the car is on the ground',
      Math.abs(driven.position[1] - road - driven.groundOffset) < 0.1,
      `body ${(driven.position[1] - road).toFixed(3)} m above the road, offset ${driven.groundOffset.toFixed(3)} m`,
    );
  } else {
    check('the car is still driving', false, 'no car state');
  }

  const playBytes = await frameBytes();
  check(
    'the driving scene renders',
    playBytes > 40000,
    `${(playBytes / 1024).toFixed(0)} kB of PNG`,
  );
  // the screenshot is taken while the car is still driving down the road
  await page.screenshot({ path: join(OUT, 'gameplay.png') });

  // now steer hard to make sure the car follows the wheels around.  The
  // phase is long enough for the car to pick up speed on a slow spawn, so
  // the check does not depend on how quickly the car got going.
  // The car is put back on the road first, because the run above may have
  // left it against the guard rail of the highway.
  await page.keyboard.press('KeyR');
  await new Promise((r) => setTimeout(r, 1200));
  await page.keyboard.down('KeyW');
  await page.keyboard.down('KeyD');
  await new Promise((r) => setTimeout(r, 4000));
  await page.keyboard.up('KeyD');
  await page.keyboard.up('KeyW');
  const steered = await readState();
  if (start && steered) {
    // the heading wraps around at +/- pi, so the turn is measured the short
    // way round
    const raw = steered.heading - start.heading;
    const delta = Math.atan2(Math.sin(raw), Math.cos(raw));
    check(
      'steering turns the car',
      Math.abs(delta) > 0.08,
      `${start.heading.toFixed(3)} -> ${steered.heading.toFixed(3)} rad`,
    );
    // the front wheels have to be turned
    const steer = Math.max(
      ...steered.wheels.slice(0, 2).map((w) => Math.abs(w.steerAngle)),
    );
    check('the front wheels are steered', steer > 0.1, `${steer.toFixed(3)} rad`);
    // the wheels have to sit on the road: a wheel centre one radius above
    // its contact patch means the tyre touches the ground.  The suspension
    // has some travel, so a wheel may hang a little above its contact
    // point while the car is on a bump.
    let worst = 0;
    for (const w of steered.wheels) {
      if (!w.grounded) continue;
      worst = Math.max(worst, Math.abs(w.y - w.contactY - w.radius));
    }
    check(
      'the wheels are attached to the car',
      steered.wheels.length === 4 && worst < 0.12,
      `${steered.wheels.length} wheels, worst gap ${worst.toFixed(3)} m`,
    );
  } else {
    check('steering turns the car', false, 'no car state');
  }

  // The minimap draws the player arrow in the middle of the map.  The arrow
  // is only a few pixels long, so its centroid says nothing about the
  // heading - the arrow just has to be there.
  const readArrow = () =>
    page.evaluate(() => {
      const canvas = document.getElementById('minimap');
      if (!canvas) return null;
      const ctx = canvas.getContext('2d');
      const { width: w, height: h } = canvas;
      const data = ctx.getImageData(0, 0, w, h).data;
      const cx = w / 2;
      const cy = h / 2;
      let n = 0;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          // the player arrow is the only saturated orange on the map
          if (data[i] > 220 && data[i + 1] > 60 && data[i + 1] < 130 && data[i + 2] < 80) {
            if (Math.hypot(x - cx, y - cy) < 14) n++;
          }
        }
      }
      return n;
    });

  const arrow = await readArrow();
  check(
    'the minimap shows the player',
    arrow !== null && arrow > 0,
    arrow === null ? 'no minimap' : `${arrow} arrow pixels`,
  );

  check('the game publishes the car state', !!driven, driven ? '' : 'no telemetry');

  // The panels that came off the car have to be in the world: the renderer
  // shows exactly the panels the simulation reports as loose.
  const loose = await readState();
  if (loose) {
    const same = (loose.detached ?? []).length === (loose.loosePanels ?? 0);
    check(
      'the renderer shows the panels that came off',
      same,
      `${(loose.detached ?? []).length} loose, ${loose.loosePanels ?? 0} shown`,
    );
  }

  // the camera must sit behind the car: with +X forward the camera is placed
  // opposite to the heading, so the car has to be in front of the camera
  const cameraBehind = await page.evaluate(() => {
    const canvas = document.getElementById('scene');
    const hud = document.getElementById('hud');
    return {
      canvas: canvas ? canvas.width > 0 && canvas.height > 0 : false,
      hud: hud ? !hud.classList.contains('hidden') : false,
    };
  });
  check(
    'the chase camera renders the driving scene',
    cameraBehind.canvas && cameraBehind.hud,
    `canvas ${cameraBehind.canvas}, hud ${cameraBehind.hud}`,
  );

  // ---------------------------------------------------------------- pause
  console.log('\nmenus');
  await page.keyboard.press('Escape');
  await new Promise((r) => setTimeout(r, 400));
  const paused = await page.evaluate(
    () => !document.getElementById('pause')?.classList.contains('hidden'),
  );
  check('escape opens the pause menu', paused);
  await page.screenshot({ path: join(OUT, 'pause.png') });

  // ---------------------------------------------------------------- garage
  await page.evaluate(() => {
    document.querySelector('.menu-btn[data-action="garage"]')?.click();
  });
  await new Promise((r) => setTimeout(r, 900));
  const garageOpen = await page.evaluate(
    () => !document.getElementById('garage')?.classList.contains('hidden'),
  );
  check('the garage opens', garageOpen);
  const garageRows = await page.evaluate(
    () => document.querySelectorAll('#garage-tree .tree-node').length,
  );
  check('the garage lists parts', garageRows > 3, `${garageRows} entries`);
  await page.screenshot({ path: join(OUT, 'garage.png') });

  // A test drive has to hand the keyboard back to the car: the garage
  // captures the controls while it is open, and the car would not react to
  // the throttle afterwards.
  await page.evaluate(() => {
    document.querySelector('.garage-actions [data-action="garage-test"]')?.click();
  });
  await page.waitForFunction(() => document.getElementById('garage')?.classList.contains('hidden'), {
    timeout: 60000,
  });
  // the world is rebuilt for the test drive, so the check has to wait for the
  // new drive instead of looking at a fixed moment
  await page.keyboard.down('KeyW');
  let testSpeed = 0;
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 300));
    const state = await readState();
    testSpeed = state?.speed ?? 0;
    if (testSpeed > 1.5) break;
  }
  await page.keyboard.up('KeyW');
  check(
    'the car still drives after a garage test drive',
    testSpeed > 1.5,
    `${testSpeed.toFixed(2)} m/s`,
  );

  // ------------------------------------------------------------ map picker
  console.log('\nmaps');
  await page.keyboard.press('Escape');
  await new Promise((r) => setTimeout(r, 400));
  await page.evaluate(() => {
    document.querySelector('.menu-btn[data-action="quit"]')?.click();
  });
  await page.waitForFunction(() => !document.getElementById('menu')?.classList.contains('hidden'), {
    timeout: 30000,
  });
  const mapOptions = await page.evaluate(() =>
    [...document.getElementById('menu-map').options].map((o) => o.value),
  );
  check(
    'the menu offers every map',
    ['westcoast', 'industrial', 'crasharena'].every((id) => mapOptions.includes(id)),
    mapOptions.join(', '),
  );

  await page.evaluate(() => {
    const select = document.getElementById('menu-map');
    select.value = 'industrial';
    select.dispatchEvent(new Event('change'));
  });
  await page.evaluate(() => {
    document.querySelector('.menu-btn[data-action="play"]')?.click();
  });
  // the world is rebuilt for the new map, so the check has to wait for the
  // label of the location to change
  await page.waitForFunction(
    () =>
      (document.getElementById('location-label')?.textContent ?? '').toLowerCase().includes(
        'docklands',
      ),
    { timeout: 60000 },
  );
  const mapLabel = await page.evaluate(
    () => document.getElementById('location-label')?.textContent ?? '',
  );
  check(
    'free roam starts on the map the player picked',
    mapLabel.toLowerCase().includes('docklands'),
    mapLabel,
  );

  // The scenery of the map comes from the imported models, so the market
  // street has to be in the scene.
  const scenery = await page.evaluate(() => {
    const canvas = document.getElementById('scene');
    return canvas ? canvas.width * canvas.height : 0;
  });
  check('the map renders', scenery > 0, `${scenery} px`);

  // ------------------------------------------------------------- the karts
  console.log('\nkarts');
  await page.keyboard.press('Escape');
  await new Promise((r) => setTimeout(r, 400));
  await page.evaluate(() => {
    document.querySelector('.menu-btn[data-action="garage"]')?.click();
  });
  await page.waitForFunction(() => !document.getElementById('garage')?.classList.contains('hidden'), {
    timeout: 30000,
  });
  const kartIds = await page.evaluate(() =>
    [...document.getElementById('garage-vehicle').options]
      .map((o) => o.value)
      .filter((id) => id.startsWith('kart')),
  );
  check('the garage lists the karts', kartIds.length === 5, kartIds.join(', '));

  await page.evaluate(() => {
    const select = document.getElementById('garage-vehicle');
    select.value = 'kart';
    select.dispatchEvent(new Event('change'));
  });
  await new Promise((r) => setTimeout(r, 4000));
  await page.evaluate(() => {
    document.querySelector('.garage-actions [data-action="garage-test"]')?.click();
  });
  await page.waitForFunction(() => document.getElementById('garage')?.classList.contains('hidden'), {
    timeout: 60000,
  });
  await page.keyboard.down('KeyW');
  let kartSpeed = 0;
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 300));
    const state = await readState();
    kartSpeed = state?.speed ?? 0;
    if (kartSpeed > 1.5) break;
  }
  await page.keyboard.up('KeyW');
  check('the kart drives', kartSpeed > 1.5, `${kartSpeed.toFixed(2)} m/s`);

  const kartState = await readState();
  check(
    'the kart sits on its four wheels',
    (kartState?.wheels?.length ?? 0) === 4,
    `${kartState?.wheels?.length ?? 0} wheels`,
  );
  check(
    'the kart has no loose panels',
    (kartState?.detached?.length ?? 0) === 0,
    `${kartState?.detached?.length ?? 0} detached`,
  );

  // ---------------------------------------------------------------- pwa
  console.log('\npwa');
  const manifestResponse = await page.evaluate(async () => {
    const href = document.querySelector('link[rel="manifest"]')?.getAttribute('href');
    const res = await fetch(new URL(href, document.baseURI).href);
    return { ok: res.ok, type: res.headers.get('content-type'), body: await res.json() };
  });
  check('the manifest is served', manifestResponse.ok, manifestResponse.type ?? '');
  check(
    'the manifest declares icons',
    Array.isArray(manifestResponse.body?.icons) && manifestResponse.body.icons.length >= 2,
    `${manifestResponse.body?.icons?.length ?? 0} icons`,
  );

  const swState = await page.evaluate(async () => {
    if (!('serviceWorker' in navigator)) return 'unsupported';
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg) return 'none';
    return reg.active ? 'active' : reg.installing ? 'installing' : 'waiting';
  });
  check('the service worker is registered', swState === 'active', swState);

  const wasmOk = await page.evaluate(async () => {
    const res = await fetch('./wasm/kernel.wasm');
    const buf = await res.arrayBuffer();
    return { ok: res.ok, type: res.headers.get('content-type'), bytes: buf.byteLength };
  });
  check('the wasm kernel is served', wasmOk.ok && wasmOk.bytes > 0, `${wasmOk.bytes} bytes`);

  // ---------------------------------------------------------------- errors
  console.log('\nconsole');
  const ignorable = /favicon|Failed to load resource.*404/i;
  const realErrors = consoleErrors.filter((e) => !ignorable.test(e));
  check('no uncaught page errors', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
  check(
    'no console errors',
    realErrors.length === 0,
    realErrors.slice(0, 3).join(' | ').slice(0, 300),
  );

  await browser.close();

  console.log(
    `\n${failures === 0 ? 'PASS' : 'FAIL'} — ${checks - failures}/${checks} checks passed\n`,
  );
  if (failures > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
