// Compiles wasm/kernel.wat -> public/wasm/kernel.wasm using wabt (no native toolchain needed).
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import wabtInit from 'wabt';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');
const watPath = resolve(root, 'wasm/kernel.wat');
const outPath = resolve(root, 'public/wasm/kernel.wasm');

const wabt = await wabtInit();
const source = readFileSync(watPath, 'utf8');

let mod;
try {
  mod = wabt.parseWat(watPath, source, {
    simd: true,
    bulk_memory: true,
    mutable_globals: true,
  });
  mod.resolveNames();
  mod.validate();
} catch (err) {
  console.error('[build-wasm] FAILED to compile kernel.wat:\n' + err.message);
  process.exit(1);
}

const { buffer } = mod.toBinary({ log: false, write_debug_names: true });
mod.destroy();

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, Buffer.from(buffer));

const simd = /\bv128\./.test(source);
console.log(`[build-wasm] kernel.wat -> kernel.wasm  (${buffer.length} bytes, SIMD: ${simd ? 'yes' : 'no'})`);
if (!existsSync(outPath)) process.exit(1);
