import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import type { RawTargetPose } from './TargetAnchor'

export interface PreviewControllerCallbacks {
  onSceneReady: (ctx: {
    scene: THREE.Scene
    camera: THREE.PerspectiveCamera
    renderer: THREE.WebGLRenderer
  }) => void
  onImageFound: (pose: RawTargetPose) => void
  onFrame: (dtSec: number) => void
}

/**
 * Optional desktop/headless preview driver (`?preview=1` or "Xem trước 3D") that hosts the
 * exact same Three.js AR scene, TargetAnchor, Avatar, LipSync, Hologram, and Fireworks
 * over a virtual textured `card.png` target when no physical camera/mobile device is present.
 */
export class PreviewSceneController {
  private renderer: THREE.WebGLRenderer | null = null
  private camera: THREE.PerspectiveCamera | null = null
  private controls: OrbitControls | null = null
  private cardMesh: THREE.Mesh | null = null
  private cardTexture: THREE.Texture | null = null
  private rafId = 0
  private paused = false
  private lastTimeMs = 0
  private resizeHandler: (() => void) | null = null

  async start(
    canvas: HTMLCanvasElement,
    cardImageUrl: string,
    callbacks: PreviewControllerCallbacks,
  ): Promise<void> {
    const renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.setSize(window.innerWidth, window.innerHeight, false)
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 0.98

    const scene = new THREE.Scene()
    scene.background = new THREE.Color(0x060b18)

    const camera = new THREE.PerspectiveCamera(
      45,
      window.innerWidth / Math.max(1, window.innerHeight),
      0.05,
      50,
    )
    camera.position.set(0, 0.92, 2.35)
    camera.lookAt(0, 0.52, 0)

    const controls = new OrbitControls(camera, canvas)
    controls.target.set(0, 0.55, 0)
    controls.enableDamping = true
    controls.dampingFactor = 0.08
    controls.enablePan = true
    controls.minDistance = 0.85
    controls.maxDistance = 4.5
    controls.minPolarAngle = 0.1
    controls.maxPolarAngle = Math.PI * 0.49
    controls.update()

    // Render physical card.png on the virtual tabletop target plane
    const texLoader = new THREE.TextureLoader()
    try {
      const tex = await texLoader.loadAsync(cardImageUrl)
      tex.colorSpace = THREE.SRGBColorSpace
      this.cardTexture = tex
    } catch {
      this.cardTexture = null
    }

    const cardGeo = new THREE.PlaneGeometry(0.75, 1.0)
    const cardMat = new THREE.MeshStandardMaterial({
      map: this.cardTexture,
      color: this.cardTexture ? 0xffffff : 0x102244,
      roughness: 0.45,
      metalness: 0.15,
    })
    const cardMesh = new THREE.Mesh(cardGeo, cardMat)
    cardMesh.rotation.x = -Math.PI / 2
    cardMesh.receiveShadow = false
    scene.add(cardMesh)

    this.renderer = renderer
    this.camera = camera
    this.controls = controls
    this.cardMesh = cardMesh

    this.resizeHandler = () => {
      if (!this.renderer || !this.camera) return
      const w = window.innerWidth
      const h = Math.max(1, window.innerHeight)
      this.camera.aspect = w / h
      this.camera.updateProjectionMatrix()
      this.renderer.setSize(w, h, false)
    }
    window.addEventListener('resize', this.resizeHandler)

    callbacks.onSceneReady({ scene, camera, renderer })

    // Place TargetAnchor identically on the flat tabletop card
    const tabletopPose: RawTargetPose = {
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: -Math.SQRT1_2, y: 0, z: 0, w: Math.SQRT1_2 },
      scale: 1,
    }
    callbacks.onImageFound(tabletopPose)

    this.lastTimeMs = performance.now()
    const loop = (nowMs: number) => {
      this.rafId = window.requestAnimationFrame(loop)
      const dt = Math.min(0.05, Math.max(0, (nowMs - this.lastTimeMs) / 1000))
      this.lastTimeMs = nowMs
      if (!this.paused) {
        callbacks.onFrame(dt)
      }
      controls.update()
      renderer.render(scene, camera)
    }
    this.rafId = window.requestAnimationFrame(loop)
  }

  setPaused(paused: boolean): void {
    this.paused = paused
  }

  dispose(): void {
    if (this.rafId) {
      window.cancelAnimationFrame(this.rafId)
      this.rafId = 0
    }
    if (this.resizeHandler) {
      window.removeEventListener('resize', this.resizeHandler)
      this.resizeHandler = null
    }
    this.controls?.dispose()
    this.cardMesh?.geometry.dispose()
    ;(this.cardMesh?.material as THREE.Material | undefined)?.dispose()
    this.cardTexture?.dispose()
    this.renderer?.dispose()
    this.controls = null
    this.renderer = null
    this.camera = null
    this.cardMesh = null
    this.cardTexture = null
  }
}
