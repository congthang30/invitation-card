import * as THREE from 'three'
import type { RawTargetPose } from './TargetAnchor'

export interface ImageTrackingCallbacks {
  onSceneReady: (ctx: {
    scene: THREE.Scene
    camera: THREE.PerspectiveCamera
    renderer: THREE.WebGLRenderer
  }) => void
  onImageFound: (pose: RawTargetPose) => void
  onImageUpdated: (pose: RawTargetPose) => void
  onImageLost: () => void
  onFrame: (dtSec: number) => void
  onError: (err: Error) => void
}

interface XR8Like {
  addCameraPipelineModule: (mod: unknown) => void
  addCameraPipelineModules: (mods: unknown[]) => void
  removeCameraPipelineModule?: (name: string) => void
  run: (config: { canvas: HTMLCanvasElement; allowedDevices?: string; webgl2?: boolean }) => void
  stop?: () => void
  pause?: () => void
  resume?: () => void
  XrConfig?: { device?: () => { ANY: string } }
  XrController: {
    configure: (cfg: {
      imageTargetData?: unknown[]
      disableWorldTracking?: boolean
    }) => void
    pipelineModule: () => unknown
    updateCameraProjectionMatrix: (opts: {
      origin: THREE.Vector3
      facing: THREE.Quaternion
    }) => void
  }
  GlTextureRenderer: {
    pipelineModule: () => unknown
  }
  Threejs: {
    pipelineModule: () => unknown
    xrScene: () => {
      scene: THREE.Scene
      camera: THREE.PerspectiveCamera
      renderer: THREE.WebGLRenderer
    }
  }
  FullWindowCanvas: {
    pipelineModule: () => unknown
  }
}

interface XRImageEventDetail {
  name?: string
  position: { x: number; y: number; z: number }
  rotation: { x: number; y: number; z: number; w: number }
  scale: number
}

function waitForXR8(timeoutMs = 15000): Promise<XR8Like> {
  const win = window as unknown as { XR8?: XR8Like }
  if (win.XR8) {
    return Promise.resolve(win.XR8)
  }
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = window.setTimeout(() => {
      if (settled) return
      settled = true
      reject(new Error('8th Wall XR8 engine script timed out while loading (/external/xr/xr.js).'))
    }, timeoutMs)

    window.addEventListener(
      'xrloaded',
      () => {
        if (settled) return
        settled = true
        window.clearTimeout(timer)
        if (win.XR8) {
          resolve(win.XR8)
        } else {
          reject(new Error('xrloaded fired but window.XR8 is undefined.'))
        }
      },
      { once: true },
    )
  })
}

/**
 * Integrates the MIT-licensed 8th Wall Open Source Engine (@8thwall/engine)
 * configured strictly for planar Image Tracking (`disableWorldTracking: true`).
 * Does NOT use SLAM or legacy 8th Wall Cloud.
 */
export class ImageTrackingController {
  private xr8: XR8Like | null = null
  private running = false
  private lastTimestampMs = 0
  private resizeHandler: (() => void) | null = null

  async start(
    canvas: HTMLCanvasElement,
    imageTargetMetadata: unknown,
    callbacks: ImageTrackingCallbacks,
  ): Promise<void> {
    // @8thwall/engine Threejs pipeline module expects global window.THREE
    ;(window as unknown as { THREE: typeof THREE }).THREE = THREE

    const XR8 = await waitForXR8()
    this.xr8 = XR8

    XR8.XrController.configure({
      imageTargetData: [imageTargetMetadata],
      disableWorldTracking: false,
    })

    const expectedTargetName =
      typeof (imageTargetMetadata as { name?: unknown } | null)?.name === 'string'
        ? (imageTargetMetadata as { name: string }).name
        : null

    const pipelineName = 'hololab-ar-invitation-pipeline'
    this.lastTimestampMs = performance.now()

    const applyHiDpiCanvasSize = (targetCanvas: HTMLCanvasElement) => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const w = Math.max(1, Math.round(window.innerWidth * dpr))
      const h = Math.max(1, Math.round(window.innerHeight * dpr))
      if (targetCanvas.width !== w || targetCanvas.height !== h) {
        targetCanvas.width = w
        targetCanvas.height = h
      }
      targetCanvas.style.width = '100%'
      targetCanvas.style.height = '100%'
    }

    const syncOrientationSize = (targetCanvas: HTMLCanvasElement, orientation: number) => {
      const w = window.innerWidth
      const h = window.innerHeight
      if (((orientation === 0 || orientation === 180) && w > h) || ((orientation === 90 || orientation === -90) && h > w)) {
        window.requestAnimationFrame(() => syncOrientationSize(targetCanvas, orientation))
        return
      }
      applyHiDpiCanvasSize(targetCanvas)
    }

    // Replace XR8.FullWindowCanvas (which caps canvas to 1x CSS pixels and blurs camera video on mobile)
    // with a HiDPI canvas sizer capped at 2x DPR while keeping XR8.Threejs renderer pixelRatio = 1.
    applyHiDpiCanvasSize(canvas)
    const hiDpiCanvasModule = {
      name: 'hololab-hidpi-canvas',
      onAttach: ({ canvas: c, orientation }: { canvas: HTMLCanvasElement; orientation: number }) => {
        syncOrientationSize(c, orientation)
        if (this.resizeHandler) {
          window.removeEventListener('resize', this.resizeHandler)
        }
        this.resizeHandler = () => applyHiDpiCanvasSize(c)
        window.addEventListener('resize', this.resizeHandler)
      },
      onDeviceOrientationChange: ({ orientation }: { orientation: number }) => {
        syncOrientationSize(canvas, orientation)
      },
      onDetach: () => {
        if (this.resizeHandler) {
          window.removeEventListener('resize', this.resizeHandler)
          this.resizeHandler = null
        }
      },
    }

    const customModule = {
      name: pipelineName,
      onStart: () => {
        const { scene, camera, renderer } = XR8.Threejs.xrScene()
        // Do NOT call renderer.setPixelRatio() here: XR8.Threejs manages physical buffer size
        // directly (pixelRatio = 1). Overriding pixelRatio shrinks GlTextureRenderer video to 1/4 screen.
        renderer.outputColorSpace = THREE.SRGBColorSpace
        renderer.toneMapping = THREE.ACESFilmicToneMapping
        renderer.toneMappingExposure = 0.98

        // Ensure background remains transparent so GlTextureRenderer camera feed shows through
        scene.background = null

        camera.position.set(0, 0, 0)
        camera.quaternion.set(0, 0, 0, 1)
        XR8.XrController.updateCameraProjectionMatrix({
          origin: camera.position,
          facing: camera.quaternion,
        })

        this.lastTimestampMs = performance.now()
        callbacks.onSceneReady({ scene, camera, renderer })
      },
      onUpdate: () => {
        const now = performance.now()
        const dt = Math.min(0.05, Math.max(0, (now - this.lastTimestampMs) / 1000))
        this.lastTimestampMs = now
        callbacks.onFrame(dt)
      },
      onException: (err: unknown) => {
        const error = err instanceof Error ? err : new Error(String(err))
        callbacks.onError(error)
      },
      listeners: [
        {
          event: 'reality.imagefound',
          process: ({ detail }: { detail?: XRImageEventDetail }) => {
            if (!detail || (expectedTargetName && detail.name && detail.name !== expectedTargetName)) {
              return
            }
            if (!detail.position || !detail.rotation) return
            callbacks.onImageFound({
              position: detail.position,
              rotation: detail.rotation,
              scale: detail.scale,
            })
          },
        },
        {
          event: 'reality.imageupdated',
          process: ({ detail }: { detail?: XRImageEventDetail }) => {
            if (!detail || (expectedTargetName && detail.name && detail.name !== expectedTargetName)) {
              return
            }
            if (!detail.position || !detail.rotation) return
            callbacks.onImageUpdated({
              position: detail.position,
              rotation: detail.rotation,
              scale: detail.scale,
            })
          },
        },
        {
          event: 'reality.imagelost',
          process: ({ detail }: { detail?: XRImageEventDetail }) => {
            if (expectedTargetName && detail?.name && detail.name !== expectedTargetName) {
              return
            }
            callbacks.onImageLost()
          },
        },
      ],
    }

    XR8.addCameraPipelineModules([
      XR8.GlTextureRenderer.pipelineModule(),
      XR8.Threejs.pipelineModule(),
      XR8.XrController.pipelineModule(),
      hiDpiCanvasModule,
      customModule,
    ])

    this.running = true
    XR8.run({
      canvas,
      allowedDevices: XR8.XrConfig?.device?.().ANY ?? 'any',
      webgl2: true,
    })
  }

  pause(): void {
    this.xr8?.pause?.()
  }

  resume(): void {
    this.lastTimestampMs = performance.now()
    this.xr8?.resume?.()
  }

  dispose(): void {
    if (this.resizeHandler) {
      window.removeEventListener('resize', this.resizeHandler)
      this.resizeHandler = null
    }
    if (this.running) {
      this.xr8?.removeCameraPipelineModule?.('hololab-hidpi-canvas')
      this.xr8?.removeCameraPipelineModule?.('hololab-ar-invitation-pipeline')
      this.xr8?.stop?.()
      this.running = false
    }
    this.xr8 = null
  }
}
