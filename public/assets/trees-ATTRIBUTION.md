# trees-google-poly: attribution

**What:** 8 low-poly trees: street trees (elm, sycamore, oak), Embarcadero palms (queen, royal, date, palm) and a potted lady palm.

**Created by:** Google Poly artists (per-model credits in ATTRIBUTION.md). Original: https://poly.google.com/

**Converted to web-ready GLB by:** codepawl, in the Hugging Face dataset
[`codepawl/google-poly-glb`](https://huggingface.co/datasets/codepawl/google-poly-glb), mirrored here at revision
`f5d2974f859088bb587867192a85fca73611a750`. Their original card is kept as `SOURCE_README.md`.

**License:** CC-BY-3.0. The full text is in `LICENSE` (and `LICENSES.md`, from the source).

**What we kept:** 8 items, tiers: `objects/`.
Kept item names start with: (all).


**What we changed:** nothing in the files themselves. set every model to real-world height (Upstream normalised every model to ~1 m. Heights are typical for SF street trees and Embarcadero palms.) by adding one transform node to the glTF scene; geometry, materials and textures are unchanged. `metadata.jsonl` is filtered to
the items kept; rows still point at upstream tiers (`engine/`, `thumbs/`, `objects_ktx2/`)
that aren't mirrored here, and those remain available in the source dataset.

**Note for three.js:** `objects/` files use meshopt compression. Call
`gltfLoader.setMeshoptDecoder(MeshoptDecoder)` (from `three/addons/libs/meshopt_decoder.module.js`).

## Credits

| Item | Title | Creator | Original | License |
|---|---|---|---|---|
| `date-palm-tree-f9hq8fjxn-o` | Date palm tree | Poly by Google | [link](https://polygone.art/#page=model&guid=f9HQ8FJxn-o) | CC-BY-3.0 |
| `elm-tree-68ool4zl6co` | Elm tree | Poly by Google | [link](https://polygone.art/#page=model&guid=68OOL4zL6Co) | CC-BY-3.0 |
| `lady-palm-tree-e0abya90ux5` | Lady palm tree | Poly by Google | [link](https://polygone.art/#page=model&guid=e0AbYA90ux5) | CC-BY-3.0 |
| `oak-tree-0dtszfstwza` | Oak tree | Poly by Google | [link](https://polygone.art/#page=model&guid=0DtsZfSTWzA) | CC-BY-3.0 |
| `palm-tree-0wynxxlgrpx` | Palm tree | Poly by Google | [link](https://polygone.art/#page=model&guid=0wynxxLgrpX) | CC-BY-3.0 |
| `queen-palm-tree-ficlbijglik` | Queen Palm Tree | Poly by Google | [link](https://polygone.art/#page=model&guid=ficLBIjGliK) | CC-BY-3.0 |
| `royal-palm-tree-7b7jn9ax3qs` | Royal palm tree | Poly by Google | [link](https://polygone.art/#page=model&guid=7b7jN9aX3qS) | CC-BY-3.0 |
| `sycamore-tree-2s3-h6xexyc` | Sycamore tree | Poly by Google | [link](https://polygone.art/#page=model&guid=2S3-H6XeXyC) | CC-BY-3.0 |
