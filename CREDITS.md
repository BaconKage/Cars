# Credits

## 3D car models

All models are licensed under [Creative Commons Attribution 4.0](https://creativecommons.org/licenses/by/4.0/)
and were modified for real-time use (wheels separated, re-oriented, paint material renamed,
geometry simplified and compressed) with `scripts/prepModel.mjs`.

| Car | Model | Author |
| --- | --- | --- |
| phantom | [2022 Rolls-Royce Phantom Extended Series II](https://sketchfab.com/3d-models/none-1923bdcbc32f442e97dd49201aa2c928) | ig.ghazigfx |
| z06 | [2023 Chevrolet Corvette C8 Z06 Z07 Perf Pack](https://sketchfab.com/3d-models/none-7a239780dadd4574a064f3a7cb4f050e) | adrianaflak09 |
| svj | [Lamborghini Aventador SVJ SDC (FREE)](https://sketchfab.com/3d-models/none-784e4656aca649cca55d6b18740a19b2) | Lambo_SC04 |
| jesko | [2020 Koenigsegg Jesko](https://sketchfab.com/3d-models/none-c657f51fb0db43e38fea172dfa385287) | ddiaz-design |
| roadster | [Tesla Roadster](https://sketchfab.com/3d-models/none-6ad8555df20f4f56985de23a587998cb) | Car2022 |

## Engine sounds

Combustion engines use field recordings from the [Performance Cars free sample pack](https://muted.io/performance-cars/)
by muted.io, licensed [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) (no attribution required;
credited anyway). Segments were cut, filtered, pitch-traced and normalised with
`scripts/buildEngineSamples.py` and are played by the granular engine in `public/worklets/grain-engine.js`.

## Everything else

Physics, the granular engine and electric-motor synthesis, procedural bodies, UI and code: written for this project.
