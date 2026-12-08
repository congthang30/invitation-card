import * as THREE from 'three'

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v
}

function smoothstep01(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / Math.max(1e-5, edge1 - edge0))
  return t * t * (3 - 2 * t)
}

const VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`

const FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uVideoTex;
  uniform float uDissolveProgress;
  uniform float uFadeOpacity;
  uniform float uScanGlowStrength;
  uniform float uEarlyHoloMix;
  uniform float uHasTexture;

  varying vec2 vUv;

  void main() {
    if (uHasTexture < 0.5) {
      discard;
    }

    vec2 rgbUv = vec2(vUv.x * 0.5, vUv.y);
    vec2 alphaUv = vec2(vUv.x * 0.5 + 0.5, vUv.y);

    vec3 col = texture2D(uVideoTex, rgbUv).rgb;
    float rawAlpha = texture2D(uVideoTex, alphaUv).r;
    float matte = smoothstep(0.06, 0.92, rawAlpha);

    float normY = vUv.y;
    float reveal = 1.0;
    float scanBand = 0.0;

    if (uDissolveProgress < 0.995) {
      reveal = 1.0 - smoothstep(uDissolveProgress - 0.035, uDissolveProgress + 0.025, normY);
      float dist = (normY - uDissolveProgress) / 0.034;
      scanBand = exp(-dist * dist) * uScanGlowStrength;
    }

    if (uEarlyHoloMix > 0.001) {
      float luma = dot(col, vec3(0.299, 0.587, 0.114));
      vec3 holoTint = vec3(0.48, 0.88, 1.0) * (luma + 0.22);
      col = mix(col, holoTint, clamp(uEarlyHoloMix, 0.0, 0.65));
    }

    vec3 scanColor = vec3(1.0, 0.86, 0.48);
    col += scanColor * scanBand * 0.85;

    float finalAlpha = matte * reveal * uFadeOpacity;
    if (finalAlpha < 0.03) {
      discard;
    }

    gl_FragColor = vec4(col, finalAlpha);
  }
`

/**
 * Loads and renders a side-by-side RGB + Alpha video on an upright 3D plane
 * anchored to the invitation card, supporting first-frame freeze during APPEARING,
 * bottom-to-top hologram dissolve transitions, and synchronized audio playback.
 */
export class VideoAvatarController {
  readonly container: THREE.Group

  private video: HTMLVideoElement | null = null
  private texture: THREE.VideoTexture | null = null
  private mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial> | null = null
  private material: THREE.ShaderMaterial | null = null
  private avatarHeight = 2.0
  private loaded = false
  private muted = false
  private endedListeners = new Set<() => void>()

  private readonly uniforms = {
    uVideoTex: { value: null as THREE.VideoTexture | null },
    uDissolveProgress: { value: 1.0 },
    uFadeOpacity: { value: 1.0 },
    uScanGlowStrength: { value: 0.0 },
    uEarlyHoloMix: { value: 0.0 },
    uHasTexture: { value: 0.0 },
  }

  private readonly onVideoEnded = () => {
    for (const listener of this.endedListeners) {
      listener()
    }
  }

  constructor() {
    this.container = new THREE.Group()
    this.container.name = 'HololabVideoAvatarContainer'
  }

  async load(videoUrl: string): Promise<void> {
    if (this.loaded && this.video) {
      return
    }

    const video = document.createElement('video')
    video.src = videoUrl
    video.playsInline = true
    video.setAttribute('playsinline', '')
    video.setAttribute('webkit-playsinline', '')
    video.crossOrigin = 'anonymous'
    video.preload = 'auto'
    video.loop = false
    video.muted = this.muted
    video.addEventListener('ended', this.onVideoEnded)

    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        video.removeEventListener('loadeddata', handleReady)
        video.removeEventListener('error', handleError)
      }
      const handleReady = () => {
        cleanup()
        resolve()
      }
      const handleError = () => {
        cleanup()
        const code = video.error?.code ?? 'unknown'
        reject(new Error(`Failed to load video (${videoUrl}, code ${code})`))
      }

      if (video.readyState >= 2) {
        resolve()
        return
      }
      video.addEventListener('loadeddata', handleReady)
      video.addEventListener('error', handleError)
      video.load()
    })

    // Ensure paused on the very first frame for the APPEARING hologram effect
    video.pause()
    if (video.currentTime !== 0) {
      video.currentTime = 0
    }

    const texture = new THREE.VideoTexture(video)
    texture.colorSpace = THREE.NoColorSpace
    texture.minFilter = THREE.LinearFilter
    texture.magFilter = THREE.LinearFilter
    texture.generateMipmaps = false
    texture.needsUpdate = true

    const halfWidth = video.videoWidth > 0 ? video.videoWidth * 0.5 : 540
    const vidHeight = video.videoHeight > 0 ? video.videoHeight : 960
    const aspect = halfWidth / vidHeight
    const planeWidth = this.avatarHeight * aspect

    const geometry = new THREE.PlaneGeometry(planeWidth, this.avatarHeight)
    geometry.translate(0, this.avatarHeight * 0.5, 0)

    this.uniforms.uVideoTex.value = texture
    this.uniforms.uHasTexture.value = 1.0

    const material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      transparent: true,
      depthWrite: true,
      side: THREE.DoubleSide,
    })

    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = 'HololabVideoAvatarPlane'
    mesh.frustumCulled = false

    this.video = video
    this.texture = texture
    this.material = material
    this.mesh = mesh
    this.container.add(mesh)
    this.loaded = true
  }

  /**
   * Unlocks the <video> element inside a user gesture so later playback with audio
   * is permitted by iOS Safari / Android Chrome autoplay policies.
   */
  async unlock(): Promise<void> {
    if (!this.video) return
    const wasMuted = this.muted
    try {
      this.video.muted = true
      await this.video.play()
      this.video.pause()
      this.video.currentTime = 0
    } catch {
      // Ignore if browser rejects silent unlock; playFromStart() will retry
    } finally {
      this.video.muted = wasMuted
    }
  }

  showFirstFrame(): void {
    if (!this.video) return
    this.video.pause()
    if (Math.abs(this.video.currentTime) > 0.01) {
      this.video.currentTime = 0
    }
    if (this.texture) {
      this.texture.needsUpdate = true
    }
  }

  async playFromStart(): Promise<void> {
    if (!this.video) return
    this.video.currentTime = 0
    this.video.muted = this.muted
    await this.video.play()
  }

  pause(): void {
    this.video?.pause()
  }

  async resume(): Promise<void> {
    if (!this.video || this.video.ended) return
    this.video.muted = this.muted
    await this.video.play()
  }

  reset(): void {
    this.showFirstFrame()
  }

  isPlaying(): boolean {
    if (!this.video) return false
    return !this.video.paused && !this.video.ended
  }

  getCurrentTime(): number {
    return this.video?.currentTime ?? 0
  }

  getDuration(): number {
    const dur = this.video?.duration ?? 0
    return Number.isFinite(dur) ? dur : 0
  }

  setMuted(muted: boolean): void {
    this.muted = muted
    if (this.video) {
      this.video.muted = muted
    }
  }

  isMuted(): boolean {
    return this.muted
  }

  onEnded(listener: () => void): () => void {
    this.endedListeners.add(listener)
    return () => {
      this.endedListeners.delete(listener)
    }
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

  setAppearanceProgress(progress: number, _timeSec = 0, visibilityAlpha = 1): void {
    const p = clamp01(progress)
    const scaleEased = 1 - Math.pow(1 - p, 3)
    const scale = 0.9 + 0.1 * scaleEased
    const riseEased = 1 - Math.pow(1 - p, 3)
    const riseOffsetY = p >= 1 ? 0 : -0.04 * (1 - riseEased)

    this.container.scale.setScalar(scale)
    this.container.position.y = riseOffsetY
    this.container.position.z = 0

    const t = clamp01((p - 0.06) / 0.84)
    const dissolve = 0.5 - 0.5 * Math.cos(t * Math.PI)
    const appearAlpha = smoothstep01(0, 0.22, p)
    const scanStrength = p >= 0.91 ? 0 : Math.sin(t * Math.PI)
    const earlyHolo = p < 0.5 ? Math.sin((p / 0.5) * Math.PI) * 0.22 : 0
    const pulseT = clamp01((p - 0.84) / 0.14)
    const arrivalPulse = p >= 0.84 && p < 0.99 ? Math.sin(pulseT * Math.PI) * 0.3 : 0

    this.uniforms.uDissolveProgress.value = p >= 0.91 ? 1.0 : dissolve
    this.uniforms.uFadeOpacity.value = clamp01(appearAlpha * visibilityAlpha)
    this.uniforms.uScanGlowStrength.value = scanStrength
    this.uniforms.uEarlyHoloMix.value = p >= 0.99 ? 0 : earlyHolo + arrivalPulse
  }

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

    this.uniforms.uDissolveProgress.value = p >= 0.96 ? 0.0 : dissolve
    this.uniforms.uFadeOpacity.value = clamp01(fadeEased * visibilityAlpha)
    this.uniforms.uScanGlowStrength.value = scanStrength
    this.uniforms.uEarlyHoloMix.value = holoMix
  }

  setVisibilityFade(visibilityAlpha: number, recoveryScale = 1): void {
    this.uniforms.uFadeOpacity.value = clamp01(visibilityAlpha)
    this.container.scale.setScalar(recoveryScale)
    this.container.position.y = 0
  }

  restoreNaturalMaterials(visibilityAlpha = 1): void {
    this.container.scale.setScalar(1)
    this.container.position.y = 0
    this.container.position.z = 0

    this.uniforms.uDissolveProgress.value = 1.0
    this.uniforms.uFadeOpacity.value = clamp01(visibilityAlpha)
    this.uniforms.uScanGlowStrength.value = 0.0
    this.uniforms.uEarlyHoloMix.value = 0.0
  }

  dispose(): void {
    this.endedListeners.clear()
    if (this.video) {
      this.video.removeEventListener('ended', this.onVideoEnded)
      this.video.pause()
      this.video.removeAttribute('src')
      this.video.load()
      this.video = null
    }
    if (this.texture) {
      this.texture.dispose()
      this.texture = null
    }
    if (this.mesh) {
      this.container.remove(this.mesh)
      this.mesh.geometry.dispose()
      this.mesh = null
    }
    if (this.material) {
      this.material.dispose()
      this.material = null
    }
    this.uniforms.uVideoTex.value = null
    this.uniforms.uHasTexture.value = 0.0
    this.loaded = false
  }
}
