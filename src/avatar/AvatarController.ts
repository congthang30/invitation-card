import * as THREE from 'three'
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js'
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js'

const BASIS_TRANSCODER_PATH = '/external/basis/'

/**
 * Probes WebGL compressed texture support without creating an extra THREE.WebGLRenderer.
 */
function detectKtx2Support(ktx2Loader: KTX2Loader): void {
  const probeCanvas = document.createElement('canvas')
  const gl =
    probeCanvas.getContext('webgl2') ??
    probeCanvas.getContext('webgl')
  if (!gl) return

  const extensionCache = new Map<string, unknown>()
  const probeRenderer = {
    extensions: {
      has: (name: string) => {
        if (!extensionCache.has(name)) {
          extensionCache.set(name, gl.getExtension(name))
        }
        return extensionCache.get(name) !== null
      },
      get: (name: string) => {
        if (!extensionCache.has(name)) {
          extensionCache.set(name, gl.getExtension(name))
        }
        return extensionCache.get(name)
      },
    },
  }
  ktx2Loader.detectSupport(probeRenderer as unknown as THREE.WebGLRenderer)
  const loseCtx = gl.getExtension('WEBGL_lose_context')
  loseCtx?.loseContext()
}

interface MaterialSnapshot {
  material: THREE.MeshStandardMaterial
  emissive: THREE.Color
  emissiveIntensity: number
  opacity: number
  transparent: boolean
  alphaTest: number
  depthWrite: boolean
}

export interface AvatarAppearanceUniformSnapshot {
  dissolveProgress: number
  fadeOpacity: number
  appearMinY: number
  appearHeight: number
  riseOffsetY: number
  clipCardPlane: number
  scanGlowStrength: number
  earlyHoloMix: number
  scale: number
  positionY: number
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v
}

function smoothstep01(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / Math.max(1e-5, edge1 - edge0))
  return t * t * (3 - 2 * t)
}

/**
 * Loads and manages the single cached Humano 3D avatar GLB instance.
 * Preserves realistic PBR skin/hair/clothing textures without transparent overdraw,
 * drives bottom-to-top shader dissolve & IGN fade during appearance/tracking transitions,
 * and guarantees clean material restoration and disposal.
 */
export class AvatarController {
  readonly container: THREE.Group
  private gltf: GLTF | null = null
  private ktx2Loader: KTX2Loader | null = null
  private modelRoot: THREE.Object3D | null = null
  private materialSnapshots: MaterialSnapshot[] = []
  private avatarHeight = 1.67
  private boneCount = 0
  private morphTargetCount = 0
  private loaded = false

  private readonly appearUniforms = {
    uDissolveProgress: { value: 1.0 },
    uFadeOpacity: { value: 1.0 },
    uAppearMinY: { value: 0.0 },
    uAppearHeight: { value: 1.66 },
    uRiseOffsetY: { value: 0.0 },
    uClipCardPlane: { value: 0.0 },
    uScanGlowStrength: { value: 0.0 },
    uEarlyHoloMix: { value: 0.0 },
  }

  constructor() {
    this.container = new THREE.Group()
    this.container.name = 'HololabAvatarContainer'
  }

  async load(modelUrl: string): Promise<THREE.Object3D> {
    if (this.loaded && this.modelRoot) {
      return this.modelRoot
    }

    const loader = new GLTFLoader()
    if (!this.ktx2Loader) {
      this.ktx2Loader = new KTX2Loader()
        .setTranscoderPath(BASIS_TRANSCODER_PATH)
        .setWorkerLimit(2)
      detectKtx2Support(this.ktx2Loader)
    }
    loader.setKTX2Loader(this.ktx2Loader)
    loader.setMeshoptDecoder(MeshoptDecoder)

    const gltf = await loader.loadAsync(modelUrl)
    this.gltf = gltf
    this.modelRoot = gltf.scene

    this.prepareModel(this.modelRoot)
    this.container.clear()
    this.container.add(this.modelRoot)
    this.loaded = true
    return this.modelRoot
  }

  private patchAppearanceShader(mat: THREE.MeshStandardMaterial): void {
    mat.customProgramCacheKey = () => 'hololab-human-appear-v1'
    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.appearUniforms)

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
varying vec3 vAppearLocalPos;`,
        )
        .replace(
          '#include <project_vertex>',
          `vAppearLocalPos = transformed;
#include <project_vertex>`,
        )

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
uniform float uDissolveProgress;
uniform float uFadeOpacity;
uniform float uAppearMinY;
uniform float uAppearHeight;
uniform float uRiseOffsetY;
uniform float uClipCardPlane;
uniform float uScanGlowStrength;
uniform float uEarlyHoloMix;
varying vec3 vAppearLocalPos;

float appearHash3(vec3 p) {
  p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

float appearNoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(
      mix(appearHash3(i + vec3(0.0, 0.0, 0.0)), appearHash3(i + vec3(1.0, 0.0, 0.0)), f.x),
      mix(appearHash3(i + vec3(0.0, 1.0, 0.0)), appearHash3(i + vec3(1.0, 1.0, 0.0)), f.x),
      f.y
    ),
    mix(
      mix(appearHash3(i + vec3(0.0, 0.0, 1.0)), appearHash3(i + vec3(1.0, 0.0, 1.0)), f.x),
      mix(appearHash3(i + vec3(0.0, 1.0, 1.0)), appearHash3(i + vec3(1.0, 1.0, 1.0)), f.x),
      f.y
    ),
    f.z
  );
}`,
        )
        .replace(
          '#include <alphatest_fragment>',
          `#include <alphatest_fragment>
if (uClipCardPlane > 0.5 && (vAppearLocalPos.y + uRiseOffsetY - uAppearMinY) < -0.002) {
  discard;
}
if (uFadeOpacity < 0.999) {
  if (uFadeOpacity <= 0.001) discard;
  float appearIgn = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  if (appearIgn > uFadeOpacity) discard;
}
float appearH = clamp((vAppearLocalPos.y - uAppearMinY) / max(0.1, uAppearHeight), 0.0, 1.0);
float appearDist = -1.0;
if (uDissolveProgress < 0.999 || uScanGlowStrength > 0.001) {
  float appearN = (appearNoise(vAppearLocalPos * 14.0) - 0.5) * 0.055;
  float appearEdge = uDissolveProgress * 1.12 - 0.06;
  appearDist = (appearH + appearN) - appearEdge;
  if (uDissolveProgress < 0.999 && appearDist > 0.0) discard;
}`,
        )
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
if (uScanGlowStrength > 0.001 || uEarlyHoloMix > 0.001) {
  float ndotv = clamp(abs(dot(normalize(normal), normalize(vViewPosition))), 0.0, 1.0);
  float appearFresnel = pow(1.0 - ndotv, 2.6);
  if (uScanGlowStrength > 0.001) {
    float scanLine = exp(-pow(appearDist / 0.016, 2.0)) * step(appearDist, 0.002);
    float scanTrail = smoothstep(-0.11, 0.0, appearDist) * step(appearDist, 0.002) * 0.25;
    vec3 scanCol = mix(vec3(0.76, 0.92, 1.0), vec3(1.0, 0.98, 0.94), scanLine);
    totalEmissiveRadiance += scanCol * (scanLine * 0.85 + scanTrail * (0.4 + 0.6 * appearFresnel)) * uScanGlowStrength;
  }
  if (uEarlyHoloMix > 0.001) {
    totalEmissiveRadiance += vec3(0.80, 0.93, 1.0) * appearFresnel * uEarlyHoloMix;
  }
}`,
        )
    }
  }

  private prepareModel(root: THREE.Object3D): void {
    this.materialSnapshots = []
    this.boneCount = 0
    this.morphTargetCount = 0

    let geomMinY = Infinity
    let geomMaxY = -Infinity

    const seenBones = new Set<THREE.Bone>()
    const seenMats = new Set<THREE.Material>()

    root.traverse((obj) => {
      if ((obj as THREE.Bone).isBone) {
        seenBones.add(obj as THREE.Bone)
      }
      const mesh = obj as THREE.Mesh
      if (!mesh.isMesh) return

      mesh.frustumCulled = false
      mesh.castShadow = true
      mesh.receiveShadow = true

      if (mesh.geometry) {
        if (!mesh.geometry.boundingBox) {
          mesh.geometry.computeBoundingBox()
        }
        if (mesh.geometry.boundingBox) {
          geomMinY = Math.min(geomMinY, mesh.geometry.boundingBox.min.y)
          geomMaxY = Math.max(geomMaxY, mesh.geometry.boundingBox.max.y)
        }
      }

      if (mesh.morphTargetDictionary) {
        this.morphTargetCount = Math.max(
          this.morphTargetCount,
          Object.keys(mesh.morphTargetDictionary).length,
        )
      }

      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
      for (const mat of mats) {
        if (!mat || !(mat as THREE.MeshStandardMaterial).isMeshStandardMaterial) continue
        if (seenMats.has(mat)) continue
        seenMats.add(mat)

        const std = mat as THREE.MeshStandardMaterial
        const lowerName = std.name.toLowerCase()
        const isHair = lowerName.includes('hair')
        const isCornea = lowerName.includes('cornea')

        if (isCornea) {
          std.transparent = true
          std.alphaTest = 0
          std.depthWrite = false
          std.envMapIntensity = 0.85
        } else {
          // Keep opaque/alphaTest pipeline to preserve realistic PBR shading with zero overdraw
          std.transparent = false
          std.alphaTest = isHair ? 0.35 : 0.45
          std.depthWrite = true
          if (isHair) {
            std.side = THREE.DoubleSide
          }
          std.roughness = Math.max(0.45, std.roughness || 0.7)
          std.envMapIntensity = isHair ? 0.75 : 0.65

          const phys = std as THREE.MeshPhysicalMaterial
          if (phys.isMeshPhysicalMaterial) {
            phys.specularIntensity = Math.min(
              phys.specularIntensity ?? 0.5,
              isHair ? 0.55 : 0.45,
            )
          }
        }

        this.patchAppearanceShader(std)
        std.needsUpdate = true

        this.materialSnapshots.push({
          material: std,
          emissive: std.emissive.clone(),
          emissiveIntensity: std.emissiveIntensity,
          opacity: std.opacity,
          transparent: std.transparent,
          alphaTest: std.alphaTest,
          depthWrite: std.depthWrite,
        })
      }
    })

    this.boneCount = seenBones.size

    // Ensure feet sit precisely at local Y = 0
    root.updateMatrixWorld(true)
    const box = new THREE.Box3().setFromObject(root)
    if (Number.isFinite(box.min.y) && Number.isFinite(box.max.y)) {
      root.position.y -= box.min.y
      this.avatarHeight = Math.max(0.5, box.max.y - box.min.y)
    }

    if (Number.isFinite(geomMinY) && Number.isFinite(geomMaxY) && geomMaxY > geomMinY) {
      this.appearUniforms.uAppearMinY.value = geomMinY
      this.appearUniforms.uAppearHeight.value = Math.max(0.5, geomMaxY - geomMinY)
    } else {
      this.appearUniforms.uAppearMinY.value = 0
      this.appearUniforms.uAppearHeight.value = this.avatarHeight
    }
  }

  /**
   * Configures texture anisotropy against the active WebGL renderer capabilities
   * so skin, hair, and fabric textures stay crisp at oblique AR viewing angles.
   */
  applyRendererCapabilities(renderer: THREE.WebGLRenderer): void {
    const maxAniso = renderer.capabilities?.getMaxAnisotropy?.() ?? 1
    const anisotropy = Math.min(4, Math.max(1, maxAniso))
    for (let i = 0; i < this.materialSnapshots.length; i++) {
      const mat = this.materialSnapshots[i].material
      const maps = [mat.map, mat.normalMap, mat.roughnessMap]
      for (const tex of maps) {
        if (tex && tex.anisotropy !== anisotropy) {
          tex.anisotropy = anisotropy
          tex.needsUpdate = true
        }
      }
    }
  }

  getModelRoot(): THREE.Object3D | null {
    return this.modelRoot
  }

  getAvatarHeight(): number {
    return this.avatarHeight
  }

  setTiltX(radians: number): void {
    this.container.rotation.x = radians
  }

  getTiltX(): number {
    return this.container.rotation.x
  }

  getStats(): { boneCount: number; morphTargetCount: number; heightMeters: number } {
    return {
      boneCount: this.boneCount,
      morphTargetCount: this.morphTargetCount,
      heightMeters: Number(this.avatarHeight.toFixed(3)),
    }
  }

  getAppearanceUniforms(): AvatarAppearanceUniformSnapshot {
    return {
      dissolveProgress: this.appearUniforms.uDissolveProgress.value,
      fadeOpacity: this.appearUniforms.uFadeOpacity.value,
      appearMinY: this.appearUniforms.uAppearMinY.value,
      appearHeight: this.appearUniforms.uAppearHeight.value,
      riseOffsetY: this.appearUniforms.uRiseOffsetY.value,
      clipCardPlane: this.appearUniforms.uClipCardPlane.value,
      scanGlowStrength: this.appearUniforms.uScanGlowStrength.value,
      earlyHoloMix: this.appearUniforms.uEarlyHoloMix.value,
      scale: this.container.scale.x,
      positionY: this.container.position.y,
    }
  }

  /**
   * Drives grounded scale-up, gentle vertical rise, feet-to-head dissolve, and
   * subtle scanline edge during APPEARING (`0..1`), returning cleanly to pure PBR at `1`.
   */
  setAppearanceProgress(
    progress: number,
    _timeSec = 0,
    visibilityAlpha = 1,
  ): void {
    const p = clamp01(progress)
    const scaleEased = 1 - Math.pow(1 - p, 4)
    const scale = 0.86 + 0.14 * scaleEased
    const riseEased = 1 - Math.pow(1 - p, 3)
    const riseOffsetY = p >= 1 ? 0 : -0.055 * (1 - riseEased)

    this.container.scale.setScalar(scale)
    this.container.position.y = riseOffsetY

    const t = clamp01((p - 0.06) / 0.86)
    const dissolve = Math.pow(t, 0.9)
    const appearAlpha = smoothstep01(0, 0.25, p)
    const scanStrength = p >= 0.96 ? 0 : Math.sin(t * Math.PI)
    const earlyHolo = p < 0.45 ? Math.pow(1 - p / 0.45, 2) * 0.22 : 0

    this.appearUniforms.uDissolveProgress.value = p >= 0.96 ? 1.0 : dissolve
    this.appearUniforms.uFadeOpacity.value = clamp01(appearAlpha * visibilityAlpha)
    this.appearUniforms.uRiseOffsetY.value = riseOffsetY
    this.appearUniforms.uClipCardPlane.value =
      p < 0.96 && riseOffsetY < -0.001 ? 1.0 : 0.0
    this.appearUniforms.uScanGlowStrength.value = scanStrength
    this.appearUniforms.uEarlyHoloMix.value = earlyHolo
  }

  /**
   * Applies smooth visibility fade (and optional subtle settle scale) outside APPEARING
   * for tracking-loss grace fade-out and recovery without toggling transparent blending.
   */
  setVisibilityFade(visibilityAlpha: number, recoveryScale = 1): void {
    this.appearUniforms.uFadeOpacity.value = clamp01(visibilityAlpha)
    this.container.scale.setScalar(recoveryScale)
    this.container.position.y = 0
  }

  restoreNaturalMaterials(visibilityAlpha = 1): void {
    this.container.scale.setScalar(1)
    this.container.position.y = 0

    this.appearUniforms.uDissolveProgress.value = 1.0
    this.appearUniforms.uFadeOpacity.value = clamp01(visibilityAlpha)
    this.appearUniforms.uRiseOffsetY.value = 0.0
    this.appearUniforms.uClipCardPlane.value = 0.0
    this.appearUniforms.uScanGlowStrength.value = 0.0
    this.appearUniforms.uEarlyHoloMix.value = 0.0

    for (let i = 0; i < this.materialSnapshots.length; i++) {
      const snap = this.materialSnapshots[i]
      const mat = snap.material
      mat.emissive.copy(snap.emissive)
      mat.emissiveIntensity = snap.emissiveIntensity
      mat.opacity = snap.opacity
      if (mat.transparent !== snap.transparent) {
        mat.transparent = snap.transparent
        mat.depthWrite = snap.depthWrite
        mat.needsUpdate = true
      }
    }
  }

  dispose(): void {
    if (!this.gltf) return
    this.gltf.scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh
      if (!mesh.isMesh) return
      mesh.geometry?.dispose()
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
      for (const mat of mats) {
        if (!mat) continue
        const std = mat as THREE.MeshStandardMaterial
        std.map?.dispose()
        std.normalMap?.dispose()
        std.roughnessMap?.dispose()
        std.alphaMap?.dispose()
        mat.dispose()
      }
    })
    this.container.clear()
    this.ktx2Loader?.dispose()
    this.ktx2Loader = null
    this.materialSnapshots = []
    this.modelRoot = null
    this.gltf = null
    this.loaded = false
  }
}
