# Uptown Sanity — Technical & Rendering Roadmap

**Uptown Sanity** is a Midtown Madness-inspired open-city arcade driving browser game built on Three.js (WebGL2, architected for WebGPU/TSL upgrades).

## Iteration 0 — MVP v0.1: "Bonnie & Collide" (Implemented)
Faithful recreation of the iconic *San Francisco Stunt School — Lesson 06: Bonnie & Collide* takedown challenge, establishing the core rendering, physics, audio, and world-building architecture:
- **Gameplay**: Open-grid hilly San Francisco district, fleeing getaway target AI with damage model & progressive smoke/oil/sparks, civilian traffic, dodging pedestrians, destructible props (hydrants with water jets, lampposts, crates, cones), vehicle selector (1968 Mustang Fastback, SF City Bus, Pursuit Interceptor), countdown & takedown scoring, interactive minimap, 3D overhead directional arrow.
- **Lighting & Sky**: Physical Sky Atmosphere (Rayleigh + Mie scattering), Time-of-Day presets with Kelvin color temperatures (Golden Hour, Noon, Foggy Dusk, Night), PMREM HDRI Image-Based Lighting (IBL), Sky Light / Hemisphere SH fill, Cascaded/Directional PCF Soft Shadows with slope bias, vehicle practical headlights & emissive brake lights.
- **Materials & Surfaces**: Procedural PBR Metallic/Roughness workflow, generated Normal/Roughness/AO/Emissive trim-sheet & asphalt textures, Clear Coat car paint, Wetness / Rain Puddle surface toggle, road skid-mark decals, edge wear & grime layers.
- **Water & Foliage**: Animated Gerstner wave San Francisco Bay with Fresnel reflections, depth-based color, shoreline foam, and vertex-wind animated instanced trees & park ground cover.
- **Post-Processing & Camera**: HDR HalfFloat pipeline, ACES Filmic & AgX tone mapping, EV100 exposure control, Unreal Bloom, optional GTAO (Ground-Truth Ambient Occlusion), speed-reactive radial Motion Blur, Chromatic Aberration, Vignette, Film Grain, White Balance, SMAA/FXAA anti-aliasing, Dynamic Resolution scaling, Chase/Hood/Action cameras with look-ahead & spring lag.
- **VFX, Game Feel & Audio**: Pooled HDR spark bursts, tire smoke, progressive vehicle damage smoke & fire, hydrant spray, hit-stop micro-freeze, directional camera shake, procedural Web Audio V8 engine synth, tire screech, spatialized crash impacts, Doppler pass-by, and ambient SF Bay soundscape.
- **Performance**: Instanced meshes for city props/trees, frustum culling, live frame-budget profiler (FPS, frame ms, draw calls, triangles).

---

## Planned Subsequent Iterations

### Iteration 1 — Advanced Lighting, Shadows & Reflections
- Full Cascaded Shadow Maps (`CSM`) with cascade blending & contact shadows
- Screen-Space Reflections (`SSR` / Hi-Z SSR) & box-projected reflection probes for wet SF streets & bayfront glass towers
- Screen-Space GI (`SSGI`) & Irradiance Volumes / Light Probes for urban canyon color bleeding
- Clustered Forward lighting for dozens of dynamic streetlamps, traffic lights, and car headlights with IES-like cookie projections

### Iteration 2 — Atmosphere, Weather & Water Overhaul
- Volumetric Froxel Fog, Crepuscular God Rays / Light Shafts, and Volumetric Bay Clouds with cloud shadows
- Full dynamic Weather System (Sun, SF Coastal Fog, Rain with screen-space droplets & dynamic wet puddles/ripples, Wind gusts)
- FFT Ocean bay waves, underwater fog, refraction, and dynamic boat wakes

### Iteration 3 — Materials, Geometry & World Streaming
- Parallax Occlusion Mapping (POM) for cobblestones & brick, Triplanar terrain blending, Stochastic anti-tiling
- LOD / HLOD building clusters, Octahedral tree impostors, Hi-Z occlusion culling, World Partition streaming
- Expanded San Francisco landmarks (Lombard Street zig-zag, Fisherman's Wharf, Embarcadero piers, Golden Gate Bridge drivable deck, Chinatown gate, cable cars on rails)

### Iteration 4 — Physics, Destruction & Characters
- Soft-body / vertex-deforming car chassis damage, detachable bumpers/doors/hoods, fractured wooden & glass props
- Skeletal animated pedestrians with IK foot placement & dodge state machines
- Full Crash Course campaign (Brake Dancing, The Heat Is On, Midterm Exams) + Blitz, Checkpoint, Cruise & Cops-and-Robbers modes

### Iteration 5 — WebGPU, Ray Tracing & Next-Gen Post-Processing
- Three.js `WebGPURenderer` + TSL (Three Shading Language) migration with Compute Shaders for GPU particles, Indirect Draw & Meshlet culling
- Software/Inline BVH Ray-Traced Reflections, Shadows & RTGI with SVGF temporal denoising
- TAA / TSR temporal reprojection with motion vectors, per-object motion blur, Bokeh Depth of Field, Auto-Exposure / Local Exposure & LUT color grading
- HRTF Spatial Audio, Convolution Reverb Zones (tunnels, underpasses, open bay), and Adaptive Chase Music
