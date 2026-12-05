// Numeric self-test of the WASM kernel.
//
// Memory layout recap (all kernel pointers are BYTE offsets):
//   node block (SoA) : x plane @ base, y plane @ base + n*4, z plane @ base + n*8
//   beam block (SoA) : plane p @ base + p*nb*4
//   beam force block : plane p @ base + p*nb*4   (0=fx 1=fy 2=fz 3=|f|)
//   node force block : x @ base, y @ base + nc*4, z @ base + nc*8
//   mesh buffers     : AoS xyz (stride 12)
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const bytes = readFileSync(resolve(root, 'public/wasm/kernel.wasm'));
const { instance } = await WebAssembly.instantiate(bytes, {});
const ex = instance.exports;
const mem = ex.memory;

const grow = (need) => {
  const have = mem.buffer.byteLength;
  if (have < need) mem.grow(Math.ceil((need - have) / 65536) + 4);
};
grow(1 << 20);

const F = () => new Float32Array(mem.buffer);
const I = () => new Int32Array(mem.buffer);
const putF = (byteOff, v) => { F()[byteOff >> 2] = v; };
const getF = (byteOff) => F()[byteOff >> 2];
const putI = (byteOff, v) => { I()[byteOff >> 2] = v; };

let failures = 0;
const approx = (a, b, tol, label) => {
  const ok = Number.isFinite(a) && Math.abs(a - b) <= tol;
  if (!ok) failures++;
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}: ${a.toFixed(5)} (expected ${b.toFixed(5)})`);
};

// =========================== quaternion rotation ===========================
{
  const n = 4;
  const rest = 0, plastic = 256, deform = 512, out = 768;
  // SoA: node i -> x @ base+4i, y @ base+n*4+4i, z @ base+n*8+4i
  // node0 = (1,0,0) node1 = (0,1,0) node2 = (0,0,1)
  putF(rest + 0, 1); putF(rest + 4, 0); putF(rest + 8, 0);
  putF(rest + 16, 0); putF(rest + 20, 1); putF(rest + 24, 0);
  putF(rest + 32, 0); putF(rest + 36, 0); putF(rest + 40, 1);
  const s = Math.SQRT1_2;
  ex.transformNodes(n, rest, plastic, deform, out, 0, s, 0, s, 0, 0, 0);
  // +90 deg about Y: (1,0,0) -> (0,0,-1), (0,1,0) -> (0,1,0), (0,0,1) -> (1,0,0)
  approx(getF(out + 0), 0, 1e-5, 'rot90Y node0.x');
  approx(getF(out + 32), -1, 1e-5, 'rot90Y node0.z');
  approx(getF(out + 20), 1, 1e-5, 'rot90Y node1.y');
  approx(getF(out + 8), 1, 1e-5, 'rot90Y node2.x');
  approx(getF(out + 40), 0, 1e-5, 'rot90Y node2.z');
}

// =========================== spring forces ================================
const NB = 4;
const BEAM = 4096;
const beamP = (plane) => BEAM + plane * NB * 4;
const BOUT = BEAM + NB * 15 * 4;
{
  for (let i = 0; i < NB; i++) {
    putF(beamP(0) + i * 4, 0); putF(beamP(1) + i * 4, 0); putF(beamP(2) + i * 4, 0);
    putF(beamP(3) + i * 4, 0); putF(beamP(4) + i * 4, 0); putF(beamP(5) + i * 4, 1.1);
    putF(beamP(12) + i * 4, 1.0);  // rest length
    putF(beamP(13) + i * 4, 100);  // stiffness
    putF(beamP(14) + i * 4, 0);    // damping
  }
  ex.beamForces(NB, BEAM, BOUT);
  approx(getF(BOUT + 0), 0, 1e-3, 'spring fx');
  approx(getF(BOUT + 1 * NB * 4), 0, 1e-3, 'spring fy');
  approx(getF(BOUT + 2 * NB * 4), 10, 1e-3, 'spring fz = k*stretch');
  approx(getF(BOUT + 3 * NB * 4), 10, 1e-3, 'spring |f|');
}
// damping term
{
  for (let i = 0; i < NB; i++) {
    putF(beamP(9) + i * 4, 0); putF(beamP(10) + i * 4, 0); putF(beamP(11) + i * 4, 2);
    putF(beamP(14) + i * 4, 5);
  }
  ex.beamForces(NB, BEAM, BOUT);
  approx(getF(BOUT + 3 * NB * 4), 20, 1e-3, 'spring |f| incl damping');
}

// =========================== node integration =============================
{
  const n = 4;
  const deform = 8192, vel = 8448, force = 8704, invMass = 8960;
  putF(force + 0, 10); putF(invMass + 0, 1);
  ex.integrateDeform(n, deform, vel, force, invMass, 0.1, 1.0);
  approx(getF(vel + 0), 1.0, 1e-5, 'node velocity after one step');
  approx(getF(deform + 0), 0.1, 1e-5, 'node position after one step');
}

// =========================== mesh skinning ================================
// Linear blend skinning keeps the rest pose of the vertex and applies the
// weighted node displacement on top of it.
{
  const n = 4;
  const nodePos = 12288, nodeRest = 12352, src = 12416, idxAttr = 12448, wAttr = 12480, dst = 12512;
  // node 1 rests at (1,2,3) and is displaced to (5,6,7) -> offset (4,4,4)
  putF(nodeRest + 4, 1); putF(nodeRest + n * 4 + 4, 2); putF(nodeRest + n * 8 + 4, 3);
  putF(nodePos + 4, 5); putF(nodePos + n * 4 + 4, 6); putF(nodePos + n * 8 + 4, 7);
  // the vertex rests at (0.5, 0.5, 0.5) and is fully bound to node 1
  putF(src + 0, 0.5); putF(src + 4, 0.5); putF(src + 8, 0.5);
  putI(idxAttr + 0, 1); putI(idxAttr + 4, 0); putI(idxAttr + 8, 0); putI(idxAttr + 12, 0);
  putF(wAttr + 0, 1); putF(wAttr + 4, 0); putF(wAttr + 8, 0); putF(wAttr + 12, 0);
  ex.skinMesh(1, src, idxAttr, wAttr, dst, nodePos, nodeRest, n);
  approx(getF(dst + 0), 4.5, 1e-5, 'skinned x keeps the rest pose');
  approx(getF(dst + 4), 4.5, 1e-5, 'skinned y keeps the rest pose');
  approx(getF(dst + 8), 4.5, 1e-5, 'skinned z keeps the rest pose');

  // an undeformed lattice must reproduce the rest pose exactly
  putF(nodePos + 4, 1); putF(nodePos + n * 4 + 4, 2); putF(nodePos + n * 8 + 4, 3);
  ex.skinMesh(1, src, idxAttr, wAttr, dst, nodePos, nodeRest, n);
  approx(getF(dst + 0), 0.5, 1e-5, 'undeformed lattice preserves x');
  approx(getF(dst + 4), 0.5, 1e-5, 'undeformed lattice preserves y');
  approx(getF(dst + 8), 0.5, 1e-5, 'undeformed lattice preserves z');
}

// =========================== vertex normals ================================
{
  const pos = 16384, idx = 16640, nrm = 16768;
  putF(pos + 0, 0); putF(pos + 4, 0); putF(pos + 8, 0);
  putF(pos + 12, 0); putF(pos + 16, 0); putF(pos + 20, 1);
  putF(pos + 24, 1); putF(pos + 28, 0); putF(pos + 32, 0);
  putI(idx + 0, 0); putI(idx + 4, 1); putI(idx + 8, 2);
  ex.computeNormals(pos, idx, 3, nrm, 3);
  approx(getF(nrm + 4), 1, 1e-4, 'vertex normal y');
  approx(getF(nrm + 0), 0, 1e-4, 'vertex normal x');
}

// =========================== force scatter =================================
{
  const nb = 4;
  const i1 = 20480, i2 = 20544, bf = 20608, nf = 20864;
  const nc = 8;
  for (let i = 0; i < nb; i++) {
    putI(i1 + i * 4, 0); putI(i2 + i * 4, 1);
    putF(bf + i * 4, 1); putF(bf + 1 * nb * 4 + i * 4, 2); putF(bf + 2 * nb * 4 + i * 4, 3);
  }
  ex.accumulateForces(nb, i1, i2, bf, nf, nc);
  // node a is the first endpoint and receives +f, node b receives -f
  approx(getF(nf + 0), 4, 1e-4, 'node0.x receives +f');
  approx(getF(nf + 4), -4, 1e-4, 'node1.x receives -f');
  approx(getF(nf + nc * 4 + 4), -8, 1e-4, 'node1.y receives -f');
  approx(getF(nf + nc * 8 + 4), -12, 1e-4, 'node1.z receives -f');
}

// ---- a stretched spring must pull its two nodes together ------------------
{
  const nb = 4;
  const beam = 30000;
  const beamP = (plane) => beam + plane * nb * 4;
  const bout = beam + nb * 15 * 4;
  // beam: a = (0,0,0), b = (0,0,1.1), rest length 1.0 -> stretched
  for (let i = 0; i < nb; i++) {
    putF(beamP(0) + i * 4, 0); putF(beamP(1) + i * 4, 0); putF(beamP(2) + i * 4, 0);
    putF(beamP(3) + i * 4, 0); putF(beamP(4) + i * 4, 0); putF(beamP(5) + i * 4, 1.1);
    putF(beamP(6) + i * 4, 0); putF(beamP(7) + i * 4, 0); putF(beamP(8) + i * 4, 0);
    putF(beamP(9) + i * 4, 0); putF(beamP(10) + i * 4, 0); putF(beamP(11) + i * 4, 0);
    putF(beamP(12) + i * 4, 1.0);
    putF(beamP(13) + i * 4, 100);
    putF(beamP(14) + i * 4, 0);
  }
  ex.beamForces(nb, beam, bout);
  // the force vector points from a towards b (+z)
  approx(getF(bout + 2 * nb * 4), 10, 1e-3, 'stretched beam force points towards b');

  const i1 = 30400, i2 = 30464, nf = 30528;
  const nc = 8;
  for (let i = 0; i < nb; i++) {
    putI(i1 + i * 4, 0); putI(i2 + i * 4, 1);
  }
  ex.accumulateForces(nb, i1, i2, bout, nf, nc);
  // a (at z=0) must be pulled towards +z, b (at z=1.1) must be pulled towards -z
  approx(getF(nf + nc * 8 + 0), 40, 1e-3, 'stretched spring pulls node a towards b');
  approx(getF(nf + nc * 8 + 4), -40, 1e-3, 'stretched spring pulls node b towards a');
}

// =========================================================================
// Multi-block regression tests.
//
// The kernel is SIMD over 4 lanes.  Every test above fits in a single SIMD
// iteration, so a kernel that ignored the lane offset would still pass.
// These blocks deliberately use 8+ elements so that a broken stride is
// detected.
// =========================================================================

// ---- transformNodes over two SIMD iterations -------------------------------
{
  const n = 8;
  const rest = 24000, plastic = 24300, deform = 24600, out = 24900;
  // node i = (i, i+100, i+200) on the x/y/z planes
  for (let i = 0; i < n; i++) {
    putF(rest + i * 4, i);
    putF(rest + n * 4 + i * 4, i + 100);
    putF(rest + n * 8 + i * 4, i + 200);
    putF(plastic + i * 4, 0);
    putF(plastic + n * 4 + i * 4, 0);
    putF(plastic + n * 8 + i * 4, 0);
    putF(deform + i * 4, 0);
    putF(deform + n * 4 + i * 4, 0);
    putF(deform + n * 8 + i * 4, 0);
  }
  // identity quaternion, no translation
  ex.transformNodes(n, rest, plastic, deform, out, 0, 0, 0, 1, 0, 0, 0);
  let ok = true;
  for (let i = 0; i < n; i++) {
    if (Math.abs(getF(out + i * 4) - i) > 1e-4) ok = false;
    if (Math.abs(getF(out + n * 4 + i * 4) - (i + 100)) > 1e-4) ok = false;
    if (Math.abs(getF(out + n * 8 + i * 4) - (i + 200)) > 1e-4) ok = false;
  }
  if (!ok) failures++;
  console.log(`${ok ? '  ok  ' : ' FAIL '} transformNodes covers every lane of an 8 node block`);
}

// ---- beamForces over two SIMD iterations -----------------------------------
{
  const nb = 8;
  const beam = 26000;
  const beamP = (plane) => beam + plane * nb * 4;
  const bout = beam + nb * 15 * 4;
  // beam i: length (1 + i*0.1), rest length 1, stiffness 100, no damping
  for (let i = 0; i < nb; i++) {
    putF(beamP(0) + i * 4, 0); putF(beamP(1) + i * 4, 0); putF(beamP(2) + i * 4, 0);
    putF(beamP(3) + i * 4, 0); putF(beamP(4) + i * 4, 0); putF(beamP(5) + i * 4, 1 + i * 0.1);
    putF(beamP(6) + i * 4, 0); putF(beamP(7) + i * 4, 0); putF(beamP(8) + i * 4, 0);
    putF(beamP(9) + i * 4, 0); putF(beamP(10) + i * 4, 0); putF(beamP(11) + i * 4, 0);
    putF(beamP(12) + i * 4, 1.0);
    putF(beamP(13) + i * 4, 100);
    putF(beamP(14) + i * 4, 0);
  }
  ex.beamForces(nb, beam, bout);
  let ok = true;
  for (let i = 0; i < nb; i++) {
    const expected = 100 * (1 + i * 0.1 - 1);
    if (Math.abs(getF(bout + 2 * nb * 4 + i * 4) - expected) > 1e-3) ok = false;
  }
  if (!ok) failures++;
  console.log(`${ok ? '  ok  ' : ' FAIL '} beamForces computes a distinct force for every beam`);
}

// ---- accumulateForces scatters the matching force to every beam -----------
{
  const nb = 8;
  const i1 = 28000, i2 = 28128, bf = 28256, nf = 28544;
  const nc = 8;
  for (let i = 0; i < nb; i++) {
    putI(i1 + i * 4, 0); putI(i2 + i * 4, 1);
    putF(bf + i * 4, i + 1);
    putF(bf + nb * 4 + i * 4, (i + 1) * 2);
    putF(bf + nb * 8 + i * 4, (i + 1) * 3);
  }
  ex.accumulateForces(nb, i1, i2, bf, nf, nc);
  // node0 (endpoint a) gets +sum(f), node1 (endpoint b) gets -sum(f)
  const sx = 1 + 2 + 3 + 4 + 5 + 6 + 7 + 8;
  const sy = 2 * sx;
  const sz = 3 * sx;
  let ok = true;
  if (Math.abs(getF(nf + 0) - sx) > 1e-4) ok = false;
  if (Math.abs(getF(nf + 4) + sx) > 1e-4) ok = false;
  if (Math.abs(getF(nf + nc * 4 + 4) + sy) > 1e-4) ok = false;
  if (Math.abs(getF(nf + nc * 8 + 4) + sz) > 1e-4) ok = false;
  if (!ok) failures++;
  console.log(`${ok ? '  ok  ' : ' FAIL '} accumulateForces scatters each beam's own force`);
}

// ---- integrateDeform advances every node of an 8 node block ---------------
{
  const n = 8;
  const deform = 28800, vel = 28944, force = 29088, invMass = 29232;
  for (let i = 0; i < n; i++) {
    putF(deform + i * 4, 0);
    putF(deform + n * 4 + i * 4, 0);
    putF(deform + n * 8 + i * 4, 0);
    putF(vel + i * 4, 0);
    putF(vel + n * 4 + i * 4, 0);
    putF(vel + n * 8 + i * 4, 0);
    putF(force + i * 4, 10);
    putF(force + n * 4 + i * 4, 0);
    putF(force + n * 8 + i * 4, 0);
    putF(invMass + i * 4, 1);
  }
  ex.integrateDeform(n, deform, vel, force, invMass, 0.1, 1.0);
  let ok = true;
  for (let i = 0; i < n; i++) {
    if (Math.abs(getF(vel + i * 4) - 1) > 1e-4) ok = false;
    if (Math.abs(getF(deform + i * 4) - 0.1) > 1e-4) ok = false;
  }
  if (!ok) failures++;
  console.log(`${ok ? '  ok  ' : ' FAIL '} integrateDeform advances every node of the block`);
}

console.log(failures === 0 ? '\nAll WASM kernel checks passed.' : `\n${failures} WASM kernel check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
