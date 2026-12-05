# BeamNG Web

A browser-based soft-body driving and crash-physics sandbox inspired by *BeamNG.drive*.
Every vehicle is a real deformable lattice: the shell stretches, creases and tears under
load, panels detach, and the engine, suspension, brakes and tyres all fail independently.

Runs entirely in the browser. No server, no accounts — just a canvas, a Web Worker and a
hand-written WebAssembly physics kernel.

---

## Features

- **Soft-body vehicles** — 200-node / 542-beam lattices per car, simulated with a
  hand-authored SIMD WebAssembly kernel. Deformation is real, not a texture swap.
- **28 vehicles** across 28 classes (sedan, coupe, muscle, rally, sports, pickup,
  van, bus, truck, go-kart, tractor, police, ambulance ...) with per-axle mass
  distribution, drivetrain layout and damage profiles.  Twenty-five of them are
  built from imported models that carry their own bodywork, wheels and driver.
- **Damage model** — separate damage channels for the engine, radiator, transmission,
  suspension, brakes, steering, fuel tank, lights, windows, roof, and the four corners
  of the body. Damage changes how the car behaves, not just how it looks.
- **Tyre model** — combined-slip Magic Formula with load sensitivity, friction-circle
  limiting, temperature, ABS, and per-wheel damage.
- **Drivetrain** — torque curve, turbocharger with spool, clutch, automatic or manual
  gearbox, and open / limited-slip / locked differentials with realistic torque limits.
- **Three maps** — West Coast (10 roads), Crash Test Arena and Industrial District,
  with road-snapped spawns, traffic, scenery from the Kenney kits and destructible
  props.  The player picks the map from the menu and the choice is remembered.
- **Game modes** — Free Roam, Crash Test Arena, Drift (with combo scoring), Time Trial
  and Challenges.
- **Garage** — parts, tuning, paint and decals, all persisted locally.
- **Installable PWA** — works offline, with touch controls for mobile.
- **Automatic quality management** — resolution scale and effects tier adapt to the
  measured frame rate.

## Running it locally

```bash
npm install
npm run dev        # development server on http://localhost:5173
npm run build      # type-check, rebuild the WASM kernel, production bundle
npm run preview    # serve the production build on http://localhost:4173
```

The WebAssembly kernel lives in `wasm/kernel.wat` and is compiled with
[`wabt`](https://github.com/WebAssembly/wabt):

```bash
npm run build:wasm      # wasm/kernel.wat -> public/wasm/kernel.wasm
node scripts/test-wasm.mjs   # numerical regression suite for the kernel
node scripts/smoke-test.mjs   # headless regression suite for the whole simulation
```

The browser suite and the screenshot workflow need a production build:

```bash
npm run build && npm run preview &
node scripts/browser/validate.mjs   # 38 checks against the running build
node scripts/capture.mjs            # refreshes the screenshots in artifacts/
```

`scripts/capture.mjs` owns the published screenshots in `artifacts/`.  The
validation run writes its own diagnostic shots to `artifacts/validation/`,
which is not tracked.

## Controls

| Action | Keyboard | Touch |
| --- | --- | --- |
| Throttle | `W` / `↑` | right pedal |
| Brake / reverse | `S` / `↓` | left pedal |
| Steer | `A` `D` / `←` `→` | tilt or on-screen wheel |
| Handbrake | `Space` | — |
| Camera | `V` | `CAM` button |
| Engine start/stop | `E` | `IGN` button |
| Repair vehicle | `R` | `FIX` button |
| Respawn | `Backspace` | `RSP` button |
| Pause | `Esc` | `❚❚` button |

## Architecture

```
wasm/kernel.wat        Hand-authored SIMD WebAssembly kernel (nodes, beams, deformation)
src/physics/           Solver, tyre model, drivetrain, worker protocol, WASM bridge
src/vehicles/          Soft-body builder, 27-point profiles, vehicle data, garage
src/world/             Seeded terrain, road carving, maps, scenery placement
src/render/            Three.js renderer, vehicle mesh with deformation binding,
                       imported car and scenery loaders, VFX
src/game/              Cameras, drift scoring, game modes, crash replay
src/ui/                HUD, menus, garage UI, touch controls
```

The simulation runs at a fixed **120 Hz** inside a Web Worker, with up to six catch-up
steps per rendered frame. The renderer only ever receives snapshots, so a slow frame
never changes the physics.

### Telemetry API

While the game runs it publishes the state of the player car on `window.beamng`.
The object is read only and updated every frame:

```js
window.beamng = {
  frame: 1234,          // frames published so far
  hasPlayer: true,      // is the player in the world
  heading: -1.097,      // heading of the car in radians
  bodyHeading: -1.097,  // heading the car is actually drawn with
  speed: 12.4,          // speed in m/s
  position: [x, y, z],   // world position of the rigid body
  groundOffset: 0.52,   // height of the body origin above the road
  wheels: [{ x, y, z, radius, grounded, contactY, steerAngle, spin }, ...],
};
```

It is what the automated browser checks read, and it is a convenient hook for an
external logger or a replay tool.

### Body frame convention

Every module shares one convention: **`+X` forward, `+Y` up, `+Z` right**. The
quaternion rotates the body frame into the world frame, and the renderer draws colliders
with the same `rotation.y` value the physics uses, so what you see is what you hit.

## Third party assets

The scenery and the vehicle models come from the kits of Kenney
(https://kenney.nl/assets), which are published under the Creative Commons
Zero (CC0) public domain dedication:

- **Car Kit** - the karts of the garage, the car models and the colour map in
  `public/models/cars/Textures`
- **Nature Kit** - the trees, the rocks and the bushes of the maps, in
  `public/models/props/nature`
- **Fantasy Town Kit** - the buildings, the market stalls and the lanterns of
  the maps, in `public/models/props/town`

The samples in `public/audio` come from the Kenney Starter Kit Racing, which
is published under the MIT licence.  The details are in the `ATTRIBUTION.txt`
next to the files.

## Licence

Original work. All vehicle designs are fictional and brand-free.
