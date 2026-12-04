/**
 * Bundles and runs the headless smoke test.
 *
 * The test exercises the pure simulation modules (maps, soft bodies, garage
 * pipeline, solver) without a browser so regressions are caught in CI.
 */
import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const outDir = mkdtempSync(join(tmpdir(), 'beamng-smoke-'));
const outFile = join(outDir, 'smoke.mjs');

await build({
  entryPoints: [join(here, 'smoke.ts')],
  outfile: outFile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  sourcemap: false,
  logLevel: 'warning',
});

const child = spawn(process.execPath, [outFile], {
  cwd: root,
  stdio: 'inherit',
});

child.on('exit', (code) => {
  rmSync(outDir, { recursive: true, force: true });
  process.exit(code ?? 1);
});
