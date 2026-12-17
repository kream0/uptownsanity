# Uptown Sanity (v2.0)

A **Midtown Madness**-inspired 3D open-city San Francisco stunt driving browser game built with **Three.js**, **TypeScript**, and **Vite** — featuring **photo-matched 1968 muscle cars & San Francisco landmarks**, an authentic **non-web AAA console racing HUD & full-bleed 3D showroom**, and a full HDR PBR + BVH path-traced rendering pipeline published live on GitHub Pages.

**Play Live:** https://kream0.github.io/uptownsanity/

## Game Modes
1. **Lesson 06: Bonnie & Collide** — Hunt down and ram the fleeing photo-matched **'68 Dodge Charger R/T 440** getaway car to `0%` integrity across hilly San Francisco streets (with leaking oil slicks, progressive smoke/flames, PIT/T-bone/Wall-Crush bonuses, and Stunt Director radio commentary).
2. **Blitz Race: Golden Gate Rush** — Race the clock through 6 glowing 3D checkpoints sweeping Financial District, Chinatown Gate, Russian Hill, Nob Hill, Civic Plaza, and Embarcadero.
3. **Lesson 05: The Heat Is On** — Outrun two aggressive SFPD Interceptor cruisers with spatial Doppler sirens and reach the Embarcadero Pier Safehouse.
4. **Free Cruise SF** — Explore San Francisco hills, launch off stunt ramps for Big Air jump distance tracking, smash fire hydrants, and snap shots in BVH Path-Traced Photo Mode.

## Photo-Matched 3D Fleet & Model Studio (`?studio=<asset>`)
- **'68 Fastback GT** (`JJZ 109` — Dark Highland Green clearcoat, smooth Bezier fastback roofline, louvered rear quarter glass, recessed honeycomb grille, triple vertical taillights, hollow-barrel 5-spoke Torq-Thrust mags)
- **'68 Charger R/T 440** (`R/T 440` — Hidden-headlight split grille, flying buttress rear pillars, R/T bumblebee stripe, quad round taillights, Magnum 500 redline tires)
- **SFPD Interceptor** (`SFPD-06` — Heavy pushbar ram & flashing red/blue lightbar)
- **Panoz GTR-1** (`GTR-1` — 145 MPH iridescent-paint supercar with GT rear wing)
- **SF Yellow Cab** (`SF-CAB` — Nimble high-grip drift taxi)
- **Muni City Bus** — Classic Midtown Madness wrecking ball with heavy collision mass
- **Interactive 3-Angle Inspection Studio**: Open `?studio=mustang`, `?studio=charger`, or `?studio=landmarks` to inspect hero 3D models under 3-point studio lighting.

## AAA Console Racing UI & HUD
- **Full-Bleed 3D Showroom Title Screen**: Unblurred live San Francisco street orbiting the hero car, chamfered bottom `< STEPPER >` console dock (`VEHICLE`, `EVENT`, `CLASS`, `LIGHTING`), and direct keyboard/click launch.
- **High-DPI Analog Tachometer & Chassis Schematic**: Custom brushed-chrome `<canvas>` 0–8 RPM dial with crimson redline & sweeping needle, centered digital `MPH`, glowing curved cyan `NITRO` pressure arc, italic `GEAR` numeral, and live top-down car & 4-wheel damage schematic.
- **Circular Brushed-Chrome GPS Compass Radar**: Heading-up rotating San Francisco road map centered on your car, rotating crimson `N` + `E/S/W` compass markers, edge-clamped target chevrons, and borderless district readout.
- **Zero-Native-Input Engine Blade (`[G]`)**: Pure console `< STEPPER >` controls for live time-of-day, weather/rain puddles, CSM shadows, SH GI, tone mapping, color grading LUTs, Bloom, GTAO, Bokeh DoF, AA, and render scale.

## Implemented AAA Rendering & Game Systems
- **Lighting & GI**: 3-Split Cascaded Shadow Maps (`CSM`) with cascade fade blending, dynamic `CubeCamera` Reflection Probes, Spherical Harmonics (`SH`) `LightProbe` GI, multi-bounce canyon fill light, LTC `RectAreaLight` storefronts, streamed pooled practical streetlamps, physically based Kelvin temperatures & Lux/EV100 readouts, and grounded vehicle contact shadows.
- **Atmosphere & Water**: Physical Rayleigh/Mie Sky, procedural FBM volumetric raymarched clouds with Mie silver-lining scattering, moving ground cloud shadows, crepuscular god-ray shafts, physical sun anamorphic lensflare, coastal bay fog banks, storm lightning, rain-puddle ripple shaders, and multi-octave Gerstner Bay water with shallow caustics, subsurface translucency, Alcatraz lighthouse, Marin Headlands, and bobbing ferries.
- **Ray Tracing & BVH**: Spatial BVH (`BLAS` city colliders + dynamic `TLAS` vehicles) powering real-time inline sun-occlusion Auto-Exposure queries AND an interactive **2-Bounce Monte Carlo BVH Path-Traced Photo Mode (`[F]`)** with R2 blue-noise sampling, RTGI color bleeding, Fresnel RT reflections, and RT shadows.
- **Photo-Matched SF Landmarks & World**: 4-tier Art Deco Golden Gate Bridge with chamfered portal haunches, sweeping catenary cables & instanced suspender ropes; Painted Ladies Victorian pastel row with 3-sided bay windows, gables, porch balustrades & stepped stoops; animated Powell-Hyde Cable Cars with hollow oak windshields & emerald clerestory roofs; Chinatown Dragon Gate; Transamerica Pyramid; Coit Tower; Embarcadero Ferry Building & palms; vertex-wind instanced trees; and GPU-instanced park grass that bends interactively under car tires.
- **Performance & Batching**: Material-level `mergeGeometries` batching across city blocks, road networks, photo-matched landmarks, and vehicle chassis/wheels, plus adaptive frame-budget scaling.
- **Characters, Audio & Controls**: Articulated hierarchical pedestrians with walk/anticipation/dive-dodge/recover state machines & hill-slope IK, destructible props with erupting hydrant geysers, 3D HRTF spatial audio with Doppler police sirens, urban canyon convolution reverb, adaptive 1970s funk/rock chase music, and full Keyboard + Gamepad rumble support.

## Controls
- `W A S D` / Arrow Keys / Gamepad — Drive & Steer (Left/Right + `Enter` in Showroom)
- `Space` / Gamepad A — Handbrake Drift / 180° J-turn
- `Shift` / Gamepad B — Stunt Nitro Boost
- `C` — Cycle Camera (Chase / Hood / Action)
- `M` — Zoom GPS Radar · `R` — Reset Car · `F` — BVH Photo Mode · `G` — Console Engine Blade · `P` / `Esc` — Pause
