# Uptown Sanity

A **Midtown Madness**-inspired 3D open-city arcade driving browser game built with **Three.js**, **TypeScript**, and **Vite**.

**Live Demo (GitHub Pages):** https://kream0.github.io/uptownsanity/

## Current Release — MVP v0.1: "Bonnie & Collide"
Faithful recreation of Midtown Madness 2's *San Francisco Stunt School — Lesson 06: Bonnie & Collide*:
- **Takedown Chase**: Hunt down and ram the fleeing getaway coupe to `0%` integrity across hilly San Francisco streets before time expires.
- **Vehicles**: `'68 Fastback GT` (Bullitt spec), `SFPD Interceptor`, and the classic `Muni City Bus`.
- **San Francisco Open City**: Steep hill crests, stunt ramps, Victorian & Financial District blocks, Transamerica Pyramid, Coit Tower, Embarcadero Ferry Building, Golden Gate Bridge landmark, Gerstner-wave SF Bay water, knockable props (with erupting fire hydrants), and dodging pedestrians.
- **Live PBR & Post-Processing Engine (`G` key)**: Physical Rayleigh/Mie Sky, dynamic PMREM IBL, Time-of-Day presets, Weather & Wetness, AgX/ACES tone mapping, Bloom, GTAO, speed-reactive radial Motion Blur/Vignette/Grain, SMAA, dynamic resolution, and live frame-budget telemetry.

See [ROADMAP.md](./ROADMAP.md) for the full iterative AAA rendering & gameplay plan.

## Controls
- `W A S D` / Arrow Keys — Drive & Steer
- `Space` — Handbrake Drift / 180° J-turn
- `Shift` — Stunt Nitro Boost
- `C` — Cycle Camera (Chase / Hood / Action)
- `M` — Expand Minimap
- `R` — Reset Car
- `G` — Graphics & Engine Inspector
- `P` / `Esc` — Pause

## Local Development
```bash
npm install
npm run dev
```
