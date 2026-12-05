# 3D Avatar Mobile WebAR Optimization Report

**Source Model (Unmodified):** `girl_NamLong.glb`  
**Pipeline Script:** `scripts/optimize-avatar-lods.mjs`  
**Metrics JSON:** `assets/models/avatar-optimization-metrics.json`

---

## 1. Executive Summary

The original `girl_NamLong.glb` asset (**116.52 MiB / 122.18 MB**) was optimized for mobile WebAR delivery without modifying the source file. Three LOD tiers were generated, achieving **88.94% to 93.14% file size reduction** while preserving all **54 skeleton joints (`Hrig_*`)**, **52 ARKit facial morph targets (`Mesh.007`)**, PBR material fidelity, and compatibility with the existing Three.js + 8th Wall WebAR pipeline.

| Variant | File | Size (MiB) | Size (MB) | Compression Ratio | Size Reduction | Triangles | Vertices | Max Texture | Textures (KTX2) | Materials |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **Original** | `girl_NamLong.glb` | 116.52 | 122.18 | 1.00× | 0.00% | 184,280 | 107,455 | 4096×4096 | 19 (PNG) | 9 |
| **LOD 0 (Default)** | `assets/models/avatar-lod0.glb` (`avatar.glb`) | **12.89** | 13.52 | **9.04×** | **88.94%** | 184,280 | 107,455 | 1024×1024 | 17 (KTX2) | 8 |
| **LOD 1 (Mid)** | `assets/models/avatar-lod1.glb` | **12.50** | 13.11 | **9.32×** | **89.27%** | 144,912 | 87,261 | 1024×1024 | 17 (KTX2) | 8 |
| **LOD 2 (Low)** | `assets/models/avatar-lod2.glb` | **7.99** | 8.38 | **14.59×** | **93.14%** | 131,756 | 80,301 | 512×512 | 17 (KTX2) | 8 |

---

## 2. Baseline Analysis (`girl_NamLong.glb`)

- **File Size:** 122,184,536 bytes (116.52 MiB), consisting of ~50.90 MiB embedded uncompressed PNG textures and ~65.62 MiB geometry/morph-target buffers.
- **Meshes (10 meshes, 11 primitives, 184,280 triangles, 107,455 vertices):**
  - `Mesh.007` (`HL_Head`, 52 ARKit morph targets): 90,422 tris / 47,263 verts (~49% of total triangles).
  - `Mesh.008` (`HL_Skin`, 2 primitives): 33,632 tris / 18,126 verts.
  - `Mesh` (`HL_Hair`): 26,063 tris / 22,121 verts.
  - `Mesh.001` (`HL_Body` / `cloth`): 11,703 tris / 6,625 verts.
  - `Mesh.004` (`HL_Shoes`): 9,054 tris / 5,176 verts.
  - `Mesh.011` (`HL_Detail` / `khanco`): 7,498 tris / 5,108 verts.
  - `Mesh.005` & `Mesh.002` (`HL_CorneaLeft` / `Right`): 1,920 tris / 962 verts each.
  - `Mesh.006` & `Mesh.003` (`HL_PupilLeft` / `Right`): 1,034 tris / 556 verts each.
- **Rigging & Animations:** 1 `Armature` skin with 54 `Hrig_*` joints; 0 embedded animation clips (body animations are generated procedurally by `BodyAnimationController` and facial lip-sync by `FacialAnimationController`).
- **Textures:** 19 PNG images, including 3× 4096×4096 (`Cloth_*`) and multiple 2048×2048 (`khanco_*`, `Head_*`), plus 1 unused/duplicate texture and 1 duplicate skin material (`skin` / `skin.001`).

---

## 3. Optimization Techniques Applied

1. **Deduplication & Pruning (`dedup`, `prune`):**
   - Removed 1 duplicate material (`skin.001` merged/pruned to 8 materials), 2 redundant textures (19 → 17), 1 unused skin, and unused accessors.
2. **Selective Mesh Decimation (LOD 1 & LOD 2):**
   - Applied `MeshoptSimplifier.simplify` with `LockBorder` **only** to non-morph-target meshes (`HL_Hair`, `HL_Skin`, `HL_Body`, `HL_Shoes`, `HL_Detail`, `HL_Cornea*`) at ratio `0.55` (LOD 1) and `0.35` (LOD 2).
   - **Preserved `Mesh.007` (face with 52 ARKit morph targets) and eye pupils at 100% original topology** across all LODs so facial expressions and lip-sync remain crisp with zero morph-target artifacts.
3. **Texture Resizing:**
   - Downscaled oversized 4096×4096 and 2048×2048 textures to max **1024×1024** (LOD 0 & LOD 1) and **512×512** (LOD 2) to drastically cut mobile GPU VRAM usage.
4. **KTX2 / Basis Universal GPU Compression:**
   - Compressed `normalTexture` and `metallicRoughnessTexture` with **UASTC** (`--level 2 --zstd 18`) to preserve normal/roughness precision.
   - Compressed `baseColorTexture` and `specularColorTexture` with **ETC1S** (quality `220` / `180` / `150` for LOD 0 / 1 / 2).
5. **Geometry & Morph-Target Compression:**
   - Applied `EXT_meshopt_compression` + `KHR_mesh_quantization` (`meshopt --level medium`), compressing the large 52-morph-target facial buffers by ~5.4×.
6. **WebAR Pipeline Compatibility:**
   - Registered `MeshoptDecoder` alongside `KTX2Loader` in `src/avatar/AvatarController.ts`.
   - Preserved transparent `cornea` rendering (`transparent = true`, `depthWrite = false`) and `doubleSided` clothing/scarf/hair materials.
   - Added `Hrig_*` bone mapping in `src/avatar/BodyAnimationController.ts` so all procedural body animations (`Idle`, `Appear`, `Wave`, `Talking`, `Celebrate`, `FinalIdle`) drive the new rig cleanly.

---

## 4. Verification Status

| Check | Status | Notes |
| :--- | :--- | :--- |
| `node scripts/verify-glb.mjs` | **PASSED** | `avatar.glb`: 12.89 MiB, 54 joints, 52/52 ARKit morph targets, 17/17 `image/ktx2` |
| `npm run verify:assets` | **PASSED** | GLB, audio, lip-sync, and 8th Wall image target verified |
| `npm run typecheck` | **PASSED** | TypeScript `tsc --noEmit` clean |
| `npm run lint` | **PASSED** | ESLint clean across `src`, `tests`, `scripts` |
| `npm test` | **PASSED** | 8/8 test files, 24/24 tests passed |
| `npm run build` | **PASSED** | Production bundle + static assets copied to `dist/` |
| Physical mobile device FPS / memory test | **Not run** | Headless Linux environment; recommended to profile `avatar-lod0.glb` vs `avatar-lod2.glb` on target iOS/Android devices via remote DevTools. |
