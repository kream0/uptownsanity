# vehicles-objaverse: attribution

**What:** 13 realistic low-poly vehicles: police sedan, taxi, compact cars, sedan, muscle cars, vans, ambulance, fire truck, city bus, mini truck, vintage sedan.

**Created by:** Individual Sketchfab artists (per-model credits in ATTRIBUTION.md), via Objaverse. Original: https://objaverse.allenai.org/

**Converted to web-ready GLB by:** codepawl, in the Hugging Face dataset
[`codepawl/objaverse-clean-glb`](https://huggingface.co/datasets/codepawl/objaverse-clean-glb), mirrored here at revision
`83269ae32d3169d0c10c33cc10cce37d02c6b162`. Their original card is kept as `SOURCE_README.md`.

**License:** CC-BY-4.0. The full text is in `LICENSE` (and `LICENSES.md`, from the source).

**What we kept:** 13 items, tiers: `objects/`, `lods/`, `collision/`.
Kept item names start with: (all).


**What we changed:** renamed item folders and files to drop real brand names (`carbon-motors-e7-police-cities-skylines-692c68c4` → `police-sedan-692c68c4`, `carbon-motors-e7-taxi-cities-skylines-210f95a0` → `taxi-sedan-210f95a0`, `isuzu-erga-mio-bus-050e8acd` → `city-bus-050e8acd`, `3221-gaz-3221-ambulance-r-2-f3daf79e` → `ambulance-van-f3daf79e`); file contents are unchanged. set every model to real-world length (Upstream normalised every model to ~1 m on its longest side, with mixed orientations. Lengths are typical for each vehicle type; every vehicle ends up with its length along z and its front facing +z (checked on renders).) by adding one transform node to the glTF scene; geometry, materials and textures are unchanged. `metadata.jsonl` is filtered to
the items kept; rows still point at upstream tiers (`engine/`, `thumbs/`, `objects_ktx2/`)
that aren't mirrored here, and those remain available in the source dataset.

**Note for three.js:** `objects/` files use meshopt compression. Call
`gltfLoader.setMeshoptDecoder(MeshoptDecoder)` (from `three/addons/libs/meshopt_decoder.module.js`).

## Credits

| Item | Title | Creator | Original | License |
|---|---|---|---|---|
| `ambulance-van-f3daf79e` | ГАЗ-3221 Скорая помощь / GAZ-3221 Ambulance R.2 | [Yo.Ri](https://sketchfab.com/grox777) | [link](https://sketchfab.com/3d-models/f3daf79ea4e843c8a159e8ead7af6e74) | CC-BY-4.0 |
| `british-compact-car-low-poly-model-e9dd83b4` | British compact car - Low poly model | [Daniel Zhabotinsky](https://sketchfab.com/DanielZhabotinsky) | [link](https://sketchfab.com/3d-models/e9dd83b45ce841ac85da3feaa02b9274) | CC-BY-4.0 |
| `british-compact-car-low-poly-model-f1e9c43c` | British compact car - Low poly model | [Daniel Zhabotinsky](https://sketchfab.com/DanielZhabotinsky) | [link](https://sketchfab.com/3d-models/f1e9c43c61bb492a9b15d84f9a16c0f7) | CC-BY-4.0 |
| `city-bus-050e8acd` | Isuzu Erga Mio bus | [own.guest](https://sketchfab.com/own.guest) | [link](https://sketchfab.com/3d-models/050e8acd0bbc4da0902a8a874ef10fca) | CC-BY-4.0 |
| `classic-muscle-car-641efc88` | Classic Muscle car | [Lexyc16](https://sketchfab.com/Lexyc16) | [link](https://sketchfab.com/3d-models/641efc889e5f4543bae51d0922e6f4b3) | CC-BY-4.0 |
| `fancy-car-780c75b7` | Fancy Car | [rajibkc](https://sketchfab.com/rajibkc) | [link](https://sketchfab.com/3d-models/780c75b7713b4811b0f7b447df310889) | CC-BY-4.0 |
| `fire-truck-e0fadd42` | Fire Truck | [codexito](https://sketchfab.com/codexito) | [link](https://sketchfab.com/3d-models/e0fadd42bd3b448eaa0eb660764c170a) | CC-BY-4.0 |
| `french-delivery-van-a350a422` | French delivery van | [Daniel Zhabotinsky](https://sketchfab.com/DanielZhabotinsky) | [link](https://sketchfab.com/3d-models/a350a422d200485ea57778dc42139edc) | CC-BY-4.0 |
| `japanese-mini-truck-d5d93879` | Japanese Mini Truck | [chirag.swamy.1993](https://sketchfab.com/chirag.swamy.1993) | [link](https://sketchfab.com/3d-models/d5d938791b30473498507ade5ad92066) | CC-BY-4.0 |
| `low-poly-car-6cee6dbd` | Low poly car | [artyrey](https://sketchfab.com/artyrey) | [link](https://sketchfab.com/3d-models/6cee6dbdb78849bc89c6526a824744e2) | CC-BY-4.0 |
| `muscle-low-poly-011ebf82` | Muscle Low Poly | [Ashkelon](https://sketchfab.com/Ashkelon) | [link](https://sketchfab.com/3d-models/011ebf82993745b89f48405820145c35) | CC-BY-4.0 |
| `police-sedan-692c68c4` | CARBON MOTORS E7 POLICE (Cities Skylines) | [TSB3DMODELS](https://sketchfab.com/TSB3DMODELS) | [link](https://sketchfab.com/3d-models/692c68c4f6374a3c8f114c11497fe1c2) | CC-BY-4.0 |
| `taxi-sedan-210f95a0` | CARBON MOTORS E7 TAXI (Cities Skylines) | [TSB3DMODELS](https://sketchfab.com/TSB3DMODELS) | [link](https://sketchfab.com/3d-models/210f95a0ea374c4fbdd27849f8c3c7a0) | CC-BY-4.0 |
