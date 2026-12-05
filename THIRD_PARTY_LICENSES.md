# Third-Party Licenses & Attributions

## 1. @8thwall/engine & @8thwall/image-target-cli
- **Source**: https://github.com/8thwall/8thwall
- **License**: MIT License
- **Usage**: Open-source 8th Wall Image Tracking (`XrController` with `disableWorldTracking: true`, `GlTextureRenderer`, `Threejs`, `FullWindowCanvas`) and Image Target Processor CLI. Proprietary SLAM (`@8thwall/engine-binary`) is NOT used.

## 2. Fireworks Particle & Aerial Shell Engine
- **Source**: https://github.com/toddegray/fireworks (`index.html`)
- **License**: MIT License, Copyright (c) 2026 Todd Gray
- **Usage**: Adapted into `src/effects/FireworksEffect.ts` as a modular Three.js AR overlay preserving the SoA particle system, 12-frame trail ring buffer, shader star heads, and 12 aerial shell burst types.

## 3. Three.js
- **Source**: https://github.com/mrdoob/three.js
- **License**: MIT License

## 4. NVIDIA Audio2Face-3D (`Audio2Face-3D-v2.3.1-Claire`)
- **Source**: https://huggingface.co/nvidia/Audio2Face-3D-v2.3.1-Claire & https://github.com/NVIDIA/Audio2Face-3D-SDK
- **License**: NVIDIA Open Model License (model weights); MIT License (Audio2Face-3D-SDK blendshape solver reference).
- **Usage**: Offline preprocessing of Vietnamese invitation audio into ARKit 52-blendshape keyframes (`assets/animations/invitation-lipsync.json`). Not executed on mobile client.

## 5. Humano 3D Character (`Humano_Rig-Plus_080-4620`)
- **Source**: https://humano3d.com/
- **License / Terms**: https://humano3d.com/terms-license-agreement/
- **Notice**: `Humano_Rig-Plus_080-4620_01_A-LOD2.fbx` is converted locally to `assets/models/avatar.glb`. Verify your Humano3D license tier (commercial / web redistribution rights for embedded 3D assets) before public production distribution.

## 6. gTTS (Google Translate Text-to-Speech)
- **License**: MIT License
- **Usage**: Offline prototype Vietnamese voice synthesis (`scripts/generate-tts.py`). Not called from mobile client browsers.

## 7. Khronos KTX-Software & Basis Universal Transcoder
- **Source**: https://github.com/KhronosGroup/KTX-Software & Three.js `examples/jsm/libs/basis`
- **License**: Apache License 2.0
- **Usage**: Offline KTX2 (`KHR_texture_basisu` UASTC + ETC1S) texture compression via `scripts/compress-avatar-ktx2.mjs` and runtime GPU transcoding via Three.js `KTX2Loader`.
