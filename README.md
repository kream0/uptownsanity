# Uptown Sanity (v1.0)

A **Midtown Madness**-inspired 3D open-city arcade driving browser game built with **Three.js**, **TypeScript**, and **Vite** — published live on GitHub Pages.

**Play Live:** https://kream0.github.io/uptownsanity/

## Game Modes
1. **Lesson 06: Bonnie & Collide** — Hunt down and ram the fleeing getaway coupe to `0%` integrity across hilly San Francisco streets (with leaking oil slicks, progressive smoke/flames, PIT/T-bone/Wall-Crush bonuses, and Stunt Director radio commentary).
2. **Blitz Race: Golden Gate Rush** — Race the clock through 6 glowing 3D checkpoints sweeping Financial District, Chinatown Gate, Russian Hill, Nob Hill, Civic Plaza, and Embarcadero.
3. **Lesson 05: The Heat Is On** — Outrun two aggressive SFPD Interceptor cruisers with spatial Doppler sirens and reach the Embarcadero Pier Safehouse.
4. **Free Cruise SF** — Explore San Francisco hills, launch off stunt ramps for Big Air jump distance tracking, smash fire hydrants, and snap shots in BVH Path-Traced Photo Mode.

## Vehicles
- **'68 Fastback GT** (`BULLITT` — Dark Highland Green clearcoat muscle car)
- **SFPD Interceptor** (`SFPD-06` — Heavy pushbar ram & flashing red/blue lightbar)
- **Panoz GTR-1** (`GTR-1` — 145 MPH iridescent-paint fragile supercar with GT rear wing)
- **SF Yellow Cab** (`SF-CAB` — Nimble high-grip drift taxi)
- **Muni City Bus** — Classic Midtown Madness wrecking ball with massive collision mass

## Implemented AAA Rendering & Game Systems (`[G]` Engine Inspector & `[F]` Photo Mode)
- **Lighting & GI**: 3-Split Cascaded Shadow Maps (`CSM`) with cascade fade blending, dynamic `CubeCamera` Reflection Probes, Spherical Harmonics (`SH`) `LightProbe` GI, multi-bounce canyon fill light, LTC `RectAreaLight` storefronts, streamed pooled practical streetlamps, physically based Kelvin temperatures & Lux/EV100 readouts, and grounded vehicle contact shadows.
- **Atmosphere & Water**: Physical Rayleigh/Mie Sky, procedural FBM volumetric raymarched clouds with Mie silver-lining scattering, moving ground cloud shadows, crepuscular god-ray shafts, physical sun anamorphic lensflare, coastal bay fog banks, storm lightning, rain-puddle ripple shaders, and multi-octave Gerstner Bay water with shallow caustics, subsurface translucency, Alcatraz lighthouse, Marin Headlands, and bobbing ferries.
- **Ray Tracing & BVH**: Spatial BVH (`BLAS` city colliders + dynamic `TLAS` vehicles) powering real-time inline sun-occlusion Auto-Exposure queries AND an interactive **2-Bounce Monte Carlo BVH Path-Traced Photo Mode (`[F]`)** with R2 blue-noise sampling, RTGI color bleeding, Fresnel RT reflections, and RT shadows.
- **Materials, World & Foliage**: Batched procedural PBR asphalt/crosswalk/building trim sheets, Chinatown Dragon Gate, moving San Francisco Cable Cars, Transamerica Pyramid, Coit Tower, Embarcadero Ferry Building & palms, Golden Gate Bridge, vertex-wind instanced trees, and GPU-instanced park grass that bends interactively under car tires.
- **Post-Processing, Camera & AA**: HDR HalfFloat `EffectComposer`, AgX / ACES Filmic / Reinhard tone mapping, BVH Auto-Exposure, selectable Color Grading LUTs (`Bullitt '68`, `California Gold`, `Bay Noir`), Unreal Bloom, GTAO, Bokeh Depth of Field, CAS Sharpening, speed-reactive radial motion blur, chromatic aberration, film grain, SMAA / FXAA / MSAA, dynamic resolution scale, hit-stop, trauma shake, and Chase / Hood / Action cameras.
- **Characters, Audio & Controls**: Articulated hierarchical pedestrians with walk/anticipation/dive-dodge/recover state machines & hill-slope IK, destructible props with erupting hydrant geysers, 3D HRTF spatial audio with Doppler police sirens, urban canyon convolution reverb, adaptive 1970s funk/rock chase music, and full Keyboard + Gamepad rumble support.

## Controls
- `W A S D` / Arrow Keys / Gamepad — Drive & Steer
- `Space` / Gamepad A — Handbrake Drift / 180° J-turn
- `Shift` / Gamepad B — Stunt Nitro Boost
- `C` — Cycle Camera (Chase / Hood / Action)
- `M` — Expand Minimap · `R` — Reset Car · `F` — BVH Photo Mode · `G` — Graphics Engine Inspector · `P` / `Esc` — Pause
