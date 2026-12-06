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
    uPortalOrigin: { value: new THREE.Vector3(0, 0, 0) },
    uPortalUpDivHeight: { value: new THREE.Vector3(0, 1 / 1.67, 0) },
    uScanGlowStrength: { value: 0.0 },
    uEarlyHoloMix: { value: 0.0 },
  }
  private readonly tmpOrigin = new THREE.Vector3()
  private readonly tmpTop = new THREE.Vector3()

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
varying vec3 vAppearWorldPos;`,
        )
        .replace(
          '#include <project_vertex>',
          `vAppearWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
#include <project_vertex>`,
        )

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
uniform float uDissolveProgress;
uniform float uFadeOpacity;
uniform vec3 uPortalOrigin;
uniform vec3 uPortalUpDivHeight;
uniform float uScanGlowStrength;
uniform float uEarlyHoloMix;
varying vec3 vAppearWorldPos;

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
if (uFadeOpacity < 0.999) {
  if (uFadeOpacity <= 0.001) discard;
  float appearIgn = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  if (appearIgn > uFadeOpacity) discard;
}
float appearH = clamp(dot(vAppearWorldPos - uPortalOrigin, uPortalUpDivHeight), 0.0, 1.0);
float appearDist = -1.0;
if (uDissolveProgress < 0.999 || uScanGlowStrength > 0.001) {
  float appearN = (appearNoise(vAppearWorldPos * 14.0) - 0.5) * 0.038;
  float appearEdge = uDissolveProgress * 1.08 - 0.04;
  appearDist = (appearH + appearN) - appearEdge;
  if (uDissolveProgress < 0.999 && appearDist > 0.0) discard;
}`,
        )
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
if (uScanGlowStrength > 0.001 || uEarlyHoloMix > 0.001) {
  float ndotv = clamp(abs(dot(normalize(normal), normalize(vViewPosition))), 0.0, 1.0);
  float appearFresnel = pow(1.0 - ndotv, 2.5);
  if (uScanGlowStrength > 0.001) {
    float scanLine = exp(-pow(appearDist / 0.018, 2.0)) * step(appearDist, 0.002);
    float scanTrail = smoothstep(-0.12, 0.0, appearDist) * step(appearDist, 0.002) * 0.28;
    vec3 cyanCore = vec3(0.68, 0.98, 1.0);
    vec3 cyberBlue = vec3(0.08, 0.68, 1.0);
    vec3 scanCol = mix(cyberBlue, cyanCore, scanLine);
    totalEmissiveRadiance += scanCol * (scanLine * 0.95 + scanTrail * (0.4 + 0.6 * appearFresnel)) * uScanGlowStrength;
  }
  if (uEarlyHoloMix > 0.001) {
    vec3 holoCyan = vec3(0.18, 0.86, 1.0);
    totalEmissiveRadiance += holoCyan * appearFresnel * uEarlyHoloMix;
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
    this.syncWorldBasis()
  }

  /**
   * Updates world-space origin and up-vector uniforms from `this.container.matrixWorld`
   * so feet-to-head dissolve works identically across quantized meshes, tilts, and AR scales.
   */
  syncWorldBasis(): void {
    this.container.updateMatrixWorld(true)
    this.tmpOrigin.set(0, 0, 0).applyMatrix4(this.container.matrixWorld)
    this.tmpTop.set(0, this.avatarHeight, 0).applyMatrix4(this.container.matrixWorld)
    this.tmpTop.sub(this.tmpOrigin)
    const lenSq = this.tmpTop.lengthSq()
    this.appearUniforms.uPortalOrigin.value.copy(this.tmpOrigin)
    if (lenSq > 1e-6) {
      this.appearUniforms.uPortalUpDivHeight.value.copy(this.tmpTop).divideScalar(lenSq)
    } else {
      this.appearUniforms.uPortalUpDivHeight.value.set(0, 1 / Math.max(0.5, this.avatarHeight), 0)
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
      appearMinY: 0,
      appearHeight: this.avatarHeight,
      riseOffsetY: this.container.position.y,
      clipCardPlane: 0,
      scanGlowStrength: this.appearUniforms.uScanGlowStrength.value,
      earlyHoloMix: this.appearUniforms.uEarlyHoloMix.value,
      scale: this.container.scale.x,
      positionY: this.container.position.y,
    }
  }

  /**
   * Drives grounded stance, subtle vertical settle, feet-to-head shader dissolve,
   * and warm Tet golden scanline + arrival pulse during APPEARING (`0..1`), returning to pure PBR at `1`.
   */
  setAppearanceProgress(
    progress: number,
    _timeSec = 0,
    visibilityAlpha = 1,
  ): void {
    const p = clamp01(progress)
    const scaleEased = 1 - Math.pow(1 - p, 3)
    const scale = 0.9 + 0.1 * scaleEased
    const riseEased = 1 - Math.pow(1 - p, 3)
    const riseOffsetY = p >= 1 ? 0 : -0.04 * (1 - riseEased)

    this.container.scale.setScalar(scale)
    this.container.position.y = riseOffsetY
    this.container.position.z = 0
    this.syncWorldBasis()

    const t = clamp01((p - 0.06) / 0.84)
    const dissolve = 0.5 - 0.5 * Math.cos(t * Math.PI)
    const appearAlpha = smoothstep01(0, 0.22, p)
    const scanStrength = p >= 0.91 ? 0 : Math.sin(t * Math.PI)
    const earlyHolo = p < 0.5 ? Math.sin((p / 0.5) * Math.PI) * 0.22 : 0
    const pulseT = clamp01((p - 0.84) / 0.14)
    const arrivalPulse = p >= 0.84 && p < 0.99 ? Math.sin(pulseT * Math.PI) * 0.3 : 0

    this.appearUniforms.uDissolveProgress.value = p >= 0.91 ? 1.0 : dissolve
    this.appearUniforms.uFadeOpacity.value = clamp01(appearAlpha * visibilityAlpha)
    this.appearUniforms.uScanGlowStrength.value = scanStrength
    this.appearUniforms.uEarlyHoloMix.value = p >= 0.99 ? 0 : earlyHolo + arrivalPulse
  }

  /**
   * Gradually dissolves and fades out the avatar (e.g. after stepping forward at the end of speech).
   */
  setDisappearProgress(progress: number, visibilityAlpha = 1, stepOffsetZ = 0): void {
    const p = clamp01(progress)
    const fadeEased = 1 - smoothstep01(0.08, 0.96, p)
    const dissolveT = smoothstep01(0.12, 0.95, p)
    const dissolve = 1 - (0.5 - 0.5 * Math.cos(dissolveT * Math.PI))
    const holoMix = p > 0.02 && p < 0.98 ? Math.sin(p * Math.PI) * 0.28 : 0
    const scanStrength = p > 0.08 && p < 0.92 ? Math.sin(dissolveT * Math.PI) * 0.85 : 0

    this.container.scale.setScalar(1)
    this.container.position.y = 0
    this.container.position.z = stepOffsetZ
    this.syncWorldBasis()

    this.appearUniforms.uDissolveProgress.value = p >= 0.96 ? 0.0 : dissolve
    this.appearUniforms.uFadeOpacity.value = clamp01(fadeEased * visibilityAlpha)
    this.appearUniforms.uScanGlowStrength.value = scanStrength
    this.appearUniforms.uEarlyHoloMix.value = holoMix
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
    this.container.position.z = 0

    this.appearUniforms.uDissolveProgress.value = 1.0
    this.appearUniforms.uFadeOpacity.value = clamp01(visibilityAlpha)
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
