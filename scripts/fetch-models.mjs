/**
 * Downloads the models of the Kenney kits from the GitHub mirror.
 *
 * The mirror keeps the original file names, so the licence of the kits is
 * untouched.  The files are fetched through the GitHub API, which serves
 * them without a redirect.
 *
 * A kit that comes with a colour map gets it as well, because the models
 * point at the file next to them.
 *
 *   node scripts/fetch-models.mjs [kit ...]
 */
import { mkdirSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';

const REPO = 'basedmaxs/kenney-assets';
const API = `https://api.github.com/repos/${REPO}/contents`;

/** where the models of a kit are put */
const FOLDER = {
  'car-kit': 'public/models/cars',
  'nature-kit': 'public/models/props/nature',
  'fantasy-town-kit': 'public/models/props/town',
};

/** the models that are fetched, and where they are put */
const WANTED = {
  'car-kit': [
    'kart-oobi.glb',
    'kart-oodi.glb',
    'kart-ooli.glb',
    'kart-oopi.glb',
    'kart-oozi.glb',
    'cone.glb',
    'cone-flat.glb',
    'box.glb',
    'debris-bumper.glb',
    'debris-door.glb',
    'debris-door-window.glb',
    'debris-plate-a.glb',
    'debris-plate-b.glb',
    'debris-spoiler-a.glb',
    'debris-tire.glb',
    'debris-nut.glb',
    'debris-bolt.glb',
    'debris-drivetrain.glb',
  ],
  'nature-kit': [
    'tree_default.glb',
    'tree_detailed.glb',
    'tree_oak.glb',
    'tree_pineDefaultA.glb',
    'tree_pineTallA.glb',
    'tree_pineRoundA.glb',
    'tree_palm.glb',
    'tree_fat.glb',
    'tree_simple.glb',
    'tree_blocks.glb',
    'rock_largeA.glb',
    'rock_largeC.glb',
    'rock_smallA.glb',
    'rock_tallA.glb',
    'plant_bush.glb',
    'plant_bushLarge.glb',
    'plant_bushSmall.glb',
    'stump_round.glb',
    'log.glb',
    'fence_simple.glb',
    'fence_planks.glb',
    'sign.glb',
    'grass.glb',
    'grass_large.glb',
    'mushroom_red.glb',
    'flower_yellowA.glb',
    'crop_pumpkin.glb',
    'statue_obelisk.glb',
    'tent_smallOpen.glb',
  ],
  'fantasy-town-kit': [
    'windmill.glb',
    'watermill.glb',
    'cart.glb',
    'cart-high.glb',
    'lantern.glb',
    'hedge.glb',
    'hedge-large.glb',
    'wall-block.glb',
    'wall-block-half.glb',
    'wall-corner.glb',
    'wall-window-stone.glb',
    'wall-door.glb',
    'roof-gable.glb',
    'roof-flat.glb',
    'wall-side.glb',
    'wall-half.glb',
    'fountain-round.glb',
    'stall-green.glb',
    'stall-red.glb',
    'tree-high.glb',
    'tree-crooked.glb',
    'rock-large.glb',
    'rock-small.glb',
    'banner-green.glb',
    'banner-red.glb',
  ],
};

/**
 * The colour map of a kit.  The models of the kit point at the file with
 * this name, next to them, so it has to be fetched as well.
 */
const TEXTURES = {
  'car-kit': ['colormap.png'],
  'fantasy-town-kit': ['colormap.png'],
};

const kits = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(WANTED);

function fetchFile(kit, path) {
  // curl is used because the sandbox only lets the proxy talk to the API
  const res = spawnSync(
    'curl',
    ['-sL', '-f', '-H', 'Accept: application/vnd.github.raw', `${API}/${kit}/${path}`],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  if (res.status !== 0) throw new Error(`${kit}/${path}: curl ${res.status}`);
  return res.stdout;
}

/** Fetches a file unless it is already there. */
function fetchInto(kit, remotePath, target) {
  if (existsSync(target) && statSync(target).size > 0) return true;
  mkdirSync(dirname(target), { recursive: true });
  try {
    const buf = fetchFile(kit, remotePath);
    writeFileSync(target, buf);
    console.log(`${kit}/${remotePath} -> ${target} (${buf.length} B)`);
    return true;
  } catch (err) {
    console.warn(`skip ${kit}/${remotePath}: ${err.message}`);
    return false;
  }
}

for (const kit of kits) {
  const names = WANTED[kit];
  const folder = FOLDER[kit];
  if (!names || !folder) continue;
  const outDir = join(process.cwd(), folder);
  mkdirSync(outDir, { recursive: true });
  let done = 0;
  for (const name of names) {
    const target = join(outDir, name);
    if (existsSync(target) && statSync(target).size > 0) {
      done++;
      continue;
    }
    if (fetchInto(kit, name, target)) done++;
  }
  console.log(`${kit}: ${done}/${names.length}`);
  // the colour map of the kit lives in a folder of its own
  for (const texture of TEXTURES[kit] ?? []) {
    fetchInto(kit, `Textures/${texture}`, join(outDir, 'Textures', texture));
  }
}
