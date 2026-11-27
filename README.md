# Drive — browser driving game (three.js + Rapier)

Driving feel first. Phases 0–3 of the plan are in: a proving ground, five cars tuned to within
~10% of their real 0–100, braking, top-speed and cornering figures, full car physics, keyboard
smoothing, manual/auto gearbox, chase camera, procedural engine sound, skid marks and smoke, and
procedurally modelled bodies (or your own GLB models), a studio garage with paint, stats and settings,
and a HUD with performance timers. The big map comes next.

## Run

```
npm install
npm run dev          # http://localhost:5173
```

## Controls

| Key | Action |
| --- | --- |
| W / S | Throttle / brake. In auto, hold S at a stop for reverse |
| A / D | Steer |
| Space | Handbrake |
| M | Automatic ↔ manual |
| E / Q | Upshift / downshift (manual). Q from 1st → N → R |
| Shift | Rocket thrusters (Roadster) |
| C | Camera: chase, far, hood, bumper |
| Right-drag | Look around the car (eases back behind when you drive on) |
| Scroll | Zoom the camera in / out (field of view in hood/bumper view) |
| R | Put the car back on its wheels |
| T | Driver aids (TC, ABS, stability) on/off |
| Esc / G | Back to the garage (car select) |
| \` / P / H | Telemetry / tuning sliders / controls help |

Key bindings live in `src/config/controls.ts` (swap two arrays to flip the shift keys).

## Real car models (optional)

Each car is drawn from a procedural body described in its config (`look` in `src/cars/*.ts`).
To use a real model instead, put a `.glb` in `public/models/` and add to that car's look:

```ts
model: { url: '/models/z06.glb' },
```

The loader scales it to the car's real length, sits it on the ground, lines the wheels up with the
physics axles and repaints body panels in the car's colour. Wheels are found by node name
(`wheel`, `tire`, `rim`…); if yours are named differently, list them:
`wheels: ['FL', 'FR', 'RL', 'RR']`. Draco and Meshopt compression are supported. If the model faces
the wrong way, add `rotateY: 180`. Check the licence of any model you download.

### Suggested free models (CC Attribution, downloadable with a free Sketchfab account)

| Car | Model | Faces |
| --- | --- | --- |
| Rolls-Royce Phantom | [2022 Rolls-Royce Phantom Extended Series II](https://sketchfab.com/3d-models/none-1923bdcbc32f442e97dd49201aa2c928) by ig.ghazigfx (lighter: [rolls royce phantom](https://sketchfab.com/3d-models/none-3f14b8ce7b394b438e37cd398e0ad6bb) by steflinga) | 774k / 230k |
| Corvette C8 Z06 | [2023 Chevrolet Corvette C8 Z06 Z07 Perf Pack](https://sketchfab.com/3d-models/none-7a239780dadd4574a064f3a7cb4f050e) by adrianaflak09 | 78k |
| Aventador SVJ | [Lamborghini Aventador SVJ SDC (FREE)](https://sketchfab.com/3d-models/none-784e4656aca649cca55d6b18740a19b2) by Lambo_SC04 | 508k |
| Koenigsegg Jesko | [2020 Koenigsegg Jesko](https://sketchfab.com/3d-models/none-c657f51fb0db43e38fea172dfa385287) by ddiaz-design | 78k |
| Tesla Roadster | [Tesla Roadster](https://sketchfab.com/3d-models/none-6ad8555df20f4f56985de23a587998cb) by Car2022 (or [Tesla Roadster 2020](https://sketchfab.com/3d-models/none-1fbf29e297bd4a17ac39a00a378441d8) by metarex.4d) | 176k / 609k |

These five are installed. The originals live in `models-src/` (not served, not in git) and
`node scripts/prepModel.mjs <car>` turns one into the game-ready `public/models/<car>.glb`:
it splits the wheels into four spinning corner wheels (even when the download merged them),
turns the car to face forward, marks the paint material and simplifies heavy meshes. Each car's
recipe (orientation, which parts are wheels, which material is paint) is at the top of that script.
Authors are credited in the garage and in CREDITS.md. CC Attribution
means the author must be credited if you share the game. Heavy models can be slimmed with
`npx @gltf-transform/cli optimize in.glb out.glb --compress meshopt --texture-size 2048`.

## Engine sound

Combustion cars use **real recordings** (CC0 "Performance Cars" pack by muted.io) played by a
granular engine (`public/worklets/grain-engine.js`): an idle recording for low revs, and a
recording of an engine pulling up through the revs whose pitch has been traced, so at any rpm the
engine plays short overlapping grains from the matching moment. Off throttle it's muffled, with
afterfire pops; turbo cars add whistle and blow-off. Each car picks its recordings in
`sound.recorded` (idle, pull, pitch, muffling, tone).

- `python -I scripts/buildEngineSamples.py` re-cuts the recordings from `audio-src/` (the pack's
  original WAVs, not shipped) into `public/audio/engine/` with their pitch tables.
- `node scripts/renderGrain.mjs` renders each car (idle → full-throttle pull → lift-off) to
  `audio-preview/<car>_real.wav` to listen outside the game.

The electric Roadster uses the synthesiser in `public/worklets/engine-synth.js` (motor, inverter
and gear whine), which is also the fallback while recordings load.

## Headless tests

The physics runs in Node, so every car can be measured without a browser:

```
npm run test:cars            # 0-100, 0-200, 100-0 braking, top speed, lateral g vs. real targets
npm run test:handling        # full steering input at 60/120/200 km/h, aids on/off: spins?
npm run test:handling -- z06 corner   # braking into a corner / lifting off: does the rear step out?
npm run trace:launch -- z06  # launch trace (rpm, clutch, slip, traction control)
```

## Where things are

- `src/vehicle/` — the car: `Vehicle.ts` (suspension, drivetrain substeps, assists, steering),
  `Tire.ts` (combined-slip tyre model), `Engine.ts`, `Gearbox.ts`, `Controls.ts` (key smoothing)
- `src/cars/` — one config file per car
- `src/core/loop.ts` — fixed 120 Hz physics with 4 tyre/drivetrain substeps (480 Hz), interpolated rendering
- `src/render/bodyGen.ts` — lofted procedural bodies; `wheels.ts` rims and tyres; `modelLoader.ts` GLB fitting
- `src/audio/` — engine sound synthesised from firing frequency, tyre squeal, wind, thrusters
- `src/world/TestTrack.ts` — straight, slalom, skidpad, ramp, 10° hill, braking boards
