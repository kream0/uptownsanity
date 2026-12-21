# usdcraft-props: attribution

**What:** 45 props (server racks, safes, an ATM, a forklift, a drone, street furniture).

**Created by:** NVIDIA (USDCraft-10K, https://huggingface.co/datasets/nvidia/USDCraft-10K).

**License:** Apache-2.0 (licence file in this folder).

**What we changed:** Converted from OpenUSD to GLB with scripts/convert_usdcraft.py in https://github.com/harpreetsahota204/grand-theft-gpu: collision meshes removed, meshes over 4,000 triangles decimated, Z-up converted to Y-up, joints extracted to manifest.json. In Uptown Sanity v5.2.0, the 10 street furniture props (`street-lamp.glb`, `fire-hydrant.glb`, `parking-meter.glb`, `street-mailbox.glb`, `public-trash-can.glb`, `bus-stop-sign.glb`, `traffic-cone.glb`, `street-sign-post.glb`, `park-bench.glb`, `bike-share-dock.glb`) were further decimated in Blender 4.0.2 and compressed with Meshopt + WebP via `@gltf-transform/cli` while preserving all embedded decals (`TEXCOORD_0`, `alphaMode=MASK`) and PBR material extensions (`clearcoat`, `transmission`, `ior`). See NOTICE.md.
