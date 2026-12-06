import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { ImageTrackingController } from '../ar/ImageTrackingController'
import { PreviewSceneController } from '../ar/PreviewSceneController'
import { TargetAnchor, type RawTargetPose } from '../ar/TargetAnchor'
import { TrackingLifecycleManager } from '../ar/TrackingLifecycleManager'
import { AudioController } from '../audio/AudioController'
import { AvatarController } from '../avatar/AvatarController'
import { BodyAnimationController } from '../avatar/BodyAnimationController'
import { FacialAnimationController } from '../avatar/FacialAnimationController'
import { LipSyncController } from '../avatar/LipSyncController'
import {
  DEFAULT_INVITATION_CONFIG,
  type AnchorOrientationMode,
  type InvitationConfig,
  type QualityPreset,
} from '../config/InvitationConfig'
import { FireworksEffect } from '../effects/FireworksEffect'
import { HologramEffect } from '../effects/HologramEffect'
import { ExperienceStateMachine, type ExperienceState } from '../state/ExperienceStateMachine'
import { InvitationUI } from '../ui/InvitationUI'

const APPEARING_DURATION_SEC = 2.2
const GREETING_DURATION_SEC = 3.0
const CELEBRATING_DURATION_SEC = 1.3
const FIREWORKS_TO_CARD_DELAY_SEC = 2.6
const TABLETOP_MODEL_TILT_X = 0

export interface PerformanceTelemetry {
  fps: number
  drawCalls: number
  triangles: number
  activeParticles: number
  state: ExperienceState
  avatarStats: { boneCount: number; morphTargetCount: number; heightMeters: number }
  lipSyncSource: string
}

/**
 * Top-level orchestrator for the HOLOLAB AR Invitation miniapp.
 * Owns lifecycle, preload, state transitions, tracking pause/resume, and full resource disposal.
 */
export class ARInvitationExperience {
  private readonly config: InvitationConfig
  private readonly canvas: HTMLCanvasElement
  private readonly uiRoot: HTMLElement

  private readonly stateMachine = new ExperienceStateMachine()
  private readonly targetAnchor = new TargetAnchor('tabletop')
  private readonly trackingLifecycle = new TrackingLifecycleManager()
  private readonly avatarController = new AvatarController()
  private readonly bodyAnimation = new BodyAnimationController()
  private readonly lipSync = new LipSyncController()
  private readonly facialAnimation = new FacialAnimationController()
  private readonly audioController: AudioController
  private readonly hologramEffect: HologramEffect
  private readonly fireworksEffect: FireworksEffect
  private readonly trackingController = new ImageTrackingController()
  private readonly previewController = new PreviewSceneController()
  private readonly ui: InvitationUI

  private renderer: THREE.WebGLRenderer | null = null
  private envRenderTarget: THREE.WebGLRenderTarget | null = null
  private keyLight: THREE.DirectionalLight | null = null
  private shadowCatcher: THREE.Mesh | null = null
  private shadowCatcherMat: THREE.ShadowMaterial | null = null
  private lastShadowScale = -1
  private imageTargetData: unknown = null
  private quality: QualityPreset = 'medium'
  private orientationMode: AnchorOrientationMode = 'tabletop'
  private isTargetVisible = false
  private activeDriver: 'none' | 'ar' | 'preview' = 'none'
  private sceneAttached = false
  private audioStartedForRun = false
  private speakingFallbackTimer = 0
  private totalTimeSec = 0

  // FPS & render telemetry accumulators
  private fpsFrameCount = 0
  private fpsElapsedAcc = 0
  private currentFps = 60

  private readonly visibilityHandler = () => {
    if (document.hidden) {
      this.handleVisibilityPause()
    } else {
      this.handleVisibilityResume()
    }
  }

  constructor(
    canvas: HTMLCanvasElement,
    uiRoot: HTMLElement,
    config: InvitationConfig = DEFAULT_INVITATION_CONFIG,
  ) {
    this.canvas = canvas
    this.uiRoot = uiRoot
    this.config = config
    this.quality = this.detectDefaultQuality()

    this.audioController = new AudioController(this.config.assets.audioMp3)
    this.hologramEffect = new HologramEffect(this.quality)
    this.fireworksEffect = new FireworksEffect(this.quality)

    this.ui = new InvitationUI(this.uiRoot, this.config, {
      onStartAR: () => void this.startAR(),
      onStartPreview: () => void this.startPreview(),
      onReplay: () => this.replay(),
      onSkipToOutro: () => this.skipToOutro(),
      onToggleMute: () => this.toggleMute(),
      onQualityChange: (preset) => this.setQuality(preset),
      onOrientationToggle: () => this.toggleOrientation(),
    })

    this.ui.setQuality(this.quality)
    this.ui.setOrientation(this.orientationMode)
    this.applyOrientationTilt()
    this.bindStateAndAudio()
    document.addEventListener('visibilitychange', this.visibilityHandler)
  }

  private detectDefaultQuality(): QualityPreset {
    const cores = navigator.hardwareConcurrency || 4
    const dpr = window.devicePixelRatio || 1
    if (cores <= 4 && dpr >= 2.5) return 'low'
    if (cores >= 8) return 'high'
    return 'medium'
  }

  private bindStateAndAudio(): void {
    this.stateMachine.onStateChange((next, prev) => {
      this.ui.updateState(next, this.stateMachine.getErrorMessage())
      this.onStateEntered(next, prev)
    })

    this.audioController.onEnded(() => {
      if (this.stateMachine.getState() === 'SPEAKING') {
        this.stateMachine.transition('CELEBRATING')
      }
    })
  }

  async init(): Promise<void> {
    this.ui.updateState('LOADING')
    this.ui.setAssetsReady(false, 'Đang tải nhân vật 3D, giọng nói & lip-sync...')

    try {
      const [modelRoot, lipData, targetRes] = await Promise.all([
        this.avatarController.load(this.config.assets.avatarModel),
        this.lipSync.load(this.config.assets.lipSyncJson),
        fetch(this.config.assets.imageTargetJson).then(async (res) => {
          if (!res.ok) throw new Error(`Failed to load image target JSON (${res.status})`)
          return res.json()
        }),
        this.audioController.preload(),
      ])

      this.imageTargetData = targetRes
      this.hologramEffect.setAvatarHeight(this.avatarController.getAvatarHeight())
      this.bodyAnimation.init(modelRoot)
      this.facialAnimation.bindMeshes(modelRoot, lipData.blendshapeNames)

      // Mount avatar, hologram pedestal, and fireworks under TargetAnchor.contentRoot
      this.targetAnchor.contentRoot.add(this.hologramEffect.group)
      this.targetAnchor.contentRoot.add(this.avatarController.container)
      this.targetAnchor.contentRoot.add(this.fireworksEffect.group)

      this.ui.setAssetsReady(
        true,
        'Sẵn sàng! Nhấn nút bên dưới để cấp quyền camera và âm thanh.',
      )
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.stateMachine.fail(`Không thể tải tài nguyên: ${msg}`)
      this.ui.setAssetsReady(false, `Lỗi tải tài nguyên: ${msg}`)
    }
  }

  async startAR(): Promise<void> {
    if (this.activeDriver !== 'none' || !this.imageTargetData) return
    await this.audioController.unlock()
    this.ui.hideStartOverlay()
    this.activeDriver = 'ar'
    this.trackingLifecycle.configure({
      minStableUpdates: 3,
      minReacquireUpdates: 2,
    })
    this.stateMachine.transition('SCANNING')

    try {
      await this.trackingController.start(this.canvas, this.imageTargetData, {
        onSceneReady: ({ scene, renderer }) => {
          this.attachToScene(scene, renderer)
        },
        onImageFound: (pose) => this.handleTargetFound(pose),
        onImageUpdated: (pose) => this.handleTargetUpdated(pose),
        onImageLost: () => this.handleTargetLost(),
        onFrame: (dt) => this.updateFrame(dt),
        onError: (err) => this.stateMachine.fail(`Lỗi AR Engine: ${err.message}`),
      })
    } catch (err) {
      this.activeDriver = 'none'
      const msg = err instanceof Error ? err.message : String(err)
      this.stateMachine.fail(`Không thể khởi động camera AR: ${msg}`)
    }
  }

  async startPreview(): Promise<void> {
    if (this.activeDriver !== 'none') return
    await this.audioController.unlock()
    this.ui.hideStartOverlay()
    this.activeDriver = 'preview'
    this.trackingLifecycle.configure({
      minStableUpdates: 1,
      minReacquireUpdates: 1,
    })
    this.stateMachine.transition('SCANNING')

    try {
      await this.previewController.start(
        this.canvas,
        this.config.assets.cardPreviewImage,
        {
          onSceneReady: ({ scene, renderer }) => {
            this.attachToScene(scene, renderer)
          },
          onImageFound: (pose) => this.handleTargetFound(pose),
          onFrame: (dt) => this.updateFrame(dt),
        },
      )
    } catch (err) {
      this.activeDriver = 'none'
      const msg = err instanceof Error ? err.message : String(err)
      this.stateMachine.fail(`Lỗi chế độ xem trước 3D: ${msg}`)
    }
  }

  private attachToScene(scene: THREE.Scene, renderer: THREE.WebGLRenderer): void {
    this.renderer = renderer
    this.avatarController.applyRendererCapabilities(renderer)

    if (!this.sceneAttached) {
      renderer.shadowMap.enabled = this.quality !== 'low'
      renderer.shadowMap.type = THREE.PCFSoftShadowMap

      // Soft studio IBL for natural skin, hair, and clothing depth
      try {
        const pmrem = new THREE.PMREMGenerator(renderer)
        const roomEnv = new RoomEnvironment()
        this.envRenderTarget = pmrem.fromScene(roomEnv, 0.04)
        scene.environment = this.envRenderTarget.texture
        scene.environmentIntensity = 0.5
        roomEnv.dispose()
        pmrem.dispose()
        renderer.setRenderTarget(null)
        renderer.state.reset()
      } catch {
        this.envRenderTarget = null
      }

      // World-aligned warm-neutral ambient fill
      const hemi = new THREE.HemisphereLight(0xfff8f0, 0x3a3f4d, 0.65)
      scene.add(hemi)

      // Anchor-aligned 3-point character lighting + shadow catcher
      const keyLight = new THREE.DirectionalLight(0xfff6eb, 1.55)
      keyLight.position.set(1.25, 2.55, 1.75)
      keyLight.target.position.set(0, 0.78, 0)
      keyLight.castShadow = this.quality !== 'low'
      keyLight.shadow.mapSize.setScalar(this.quality === 'high' ? 1024 : 512)
      keyLight.shadow.bias = -0.0005
      keyLight.shadow.normalBias = 0.025
      keyLight.shadow.radius = 2.5
      keyLight.shadow.camera.left = -0.85
      keyLight.shadow.camera.right = 0.85
      keyLight.shadow.camera.top = 1.65
      keyLight.shadow.camera.bottom = -0.4
      keyLight.shadow.camera.near = 0.25
      keyLight.shadow.camera.far = 6.5

      const fillLight = new THREE.DirectionalLight(0xdce8f8, 0.42)
      fillLight.position.set(-1.6, 1.35, 1.2)
      fillLight.target.position.set(0, 0.85, 0)

      const rimLight = new THREE.DirectionalLight(0xeef6ff, 0.55)
      rimLight.position.set(-0.85, 2.05, -1.6)
      rimLight.target.position.set(0, 1.0, 0)

      const shadowGeo = new THREE.PlaneGeometry(1.65, 1.65)
      shadowGeo.rotateX(-Math.PI / 2)
      const shadowMat = new THREE.ShadowMaterial({
        color: 0x0b101d,
        opacity: 0.28,
        depthWrite: false,
      })
      const shadowCatcher = new THREE.Mesh(shadowGeo, shadowMat)
      shadowCatcher.name = 'HololabShadowCatcher'
      shadowCatcher.position.y = 0.0012
      shadowCatcher.receiveShadow = true
      shadowCatcher.visible = this.quality !== 'low'

      this.targetAnchor.contentRoot.add(keyLight)
      this.targetAnchor.contentRoot.add(keyLight.target)
      this.targetAnchor.contentRoot.add(fillLight)
      this.targetAnchor.contentRoot.add(fillLight.target)
      this.targetAnchor.contentRoot.add(rimLight)
      this.targetAnchor.contentRoot.add(rimLight.target)
      this.targetAnchor.contentRoot.add(shadowCatcher)

      this.keyLight = keyLight
      this.shadowCatcher = shadowCatcher
      this.shadowCatcherMat = shadowMat
      this.lastShadowScale = -1

      scene.add(this.targetAnchor.root)
      this.sceneAttached = true
    }
  }

  private handleTargetFound(pose: RawTargetPose): void {
    this.trackingLifecycle.onImageFound(pose)
  }

  private handleTargetUpdated(pose: RawTargetPose): void {
    this.trackingLifecycle.onImageUpdated(pose)
  }

  private handleTargetLost(): void {
    this.trackingLifecycle.onImageLost(this.targetAnchor.getMotionSpeed())
    // Immediately hide when moving fast; keep brief micro-hold only when camera was calm.
    if (!this.trackingLifecycle.isRenderableNow()) {
      this.targetAnchor.setVisible(false)
      if (this.keyLight) {
        this.keyLight.castShadow = false
      }
    }
  }

  private onStateEntered(next: ExperienceState, prev: ExperienceState): void {
    const resumingFromInterrupt = prev === 'TRACKING_LOST' || prev === 'PAUSED'

    if (next === 'TRACKING_LOST' || next === 'PAUSED') {
      this.audioController.pause()
      this.bodyAnimation.setPaused(true)
      this.fireworksEffect.setPaused(true)
      if (next === 'TRACKING_LOST') {
        this.targetAnchor.setVisible(false)
      }
      return
    }

    if (resumingFromInterrupt) {
      this.targetAnchor.setVisible(this.isTargetVisible)
      this.bodyAnimation.setPaused(false)
      this.fireworksEffect.setPaused(false)
      if (next === 'SPEAKING') {
        void this.audioController.resume()
      }
      return
    }

    switch (next) {
      case 'TARGET_FOUND':
        this.stateMachine.transition('APPEARING')
        break

      case 'APPEARING':
        this.audioStartedForRun = false
        this.speakingFallbackTimer = 0
        this.targetAnchor.setVisible(this.isTargetVisible)
        this.avatarController.setAppearanceProgress(0, 0, 1)
        this.bodyAnimation.setPaused(false)
        this.bodyAnimation.transitionTo('Appear', 0.15)
        break

      case 'GREETING':
        this.avatarController.restoreNaturalMaterials()
        this.bodyAnimation.transitionTo('Bow', 0.45)
        break

      case 'SPEAKING':
        this.bodyAnimation.transitionTo('Talking', 0.5)
        if (!this.audioStartedForRun) {
          this.audioStartedForRun = true
          void this.audioController.playFromStart().catch(() => {
            // If browser blocked audio unexpectedly, still drive lip-sync timer via fallback
          })
        }
        break

      case 'CELEBRATING':
        this.facialAnimation.update(0.016, 'CELEBRATING', this.lipSync, 0)
        this.bodyAnimation.transitionTo('Celebrate', 0.45)
        break

      case 'FIREWORKS':
        this.fireworksEffect.trigger()
        break

      case 'INVITATION_DISPLAY':
        this.bodyAnimation.transitionTo('FinalIdle', 0.45)
        break

      case 'COMPLETED':
        this.bodyAnimation.transitionTo('FinalIdle', 0.4)
        break

      default:
        break
    }
  }

  private updateFrame(rawDt: number): void {
    const dt = Math.min(Math.max(rawDt, 0), 0.05)
    this.totalTimeSec += dt

    const track = this.trackingLifecycle.update(dt)
    const latestPose = this.trackingLifecycle.getLatestPose()
    if (track.shouldSnapPose) {
      if (latestPose) {
        this.targetAnchor.applyRawPose(latestPose)
      }
    } else if (
      track.hasFreshPose &&
      (track.phase === 'TRACKED' || track.phase === 'RECOVERING')
    ) {
      if (latestPose) {
        this.targetAnchor.applyFilteredPose(latestPose, dt)
      }
    }

    if (track.justConfirmedInitialTrack) {
      this.isTargetVisible = true
      this.targetAnchor.setVisible(true)
      this.stateMachine.markTargetFound()
    } else if (track.justRecoveredFromLost) {
      this.isTargetVisible = true
      this.targetAnchor.setVisible(true)
      this.stateMachine.markTargetFound()
    } else if (track.justConfirmedLost) {
      this.isTargetVisible = false
      this.targetAnchor.setVisible(false)
      this.targetAnchor.resetPoseFilter()
      this.stateMachine.markTrackingLost()
    }

    this.stateMachine.advanceTime(dt)

    const state = this.stateMachine.getState()
    const stateElapsed = this.stateMachine.getStateElapsedSec()

    const canRenderAnchor =
      track.isRenderable &&
      state !== 'LOADING' &&
      state !== 'SCANNING' &&
      state !== 'TRACKING_LOST'
    this.targetAnchor.setVisible(canRenderAnchor)

    // Sync directional shadow frustum to current target world scale
    if (this.keyLight) {
      const worldScale = Math.max(
        0.1,
        this.targetAnchor.root.scale.x * this.targetAnchor.getContentScale(),
      )
      if (Math.abs(worldScale - this.lastShadowScale) > 0.04) {
        this.lastShadowScale = worldScale
        const cam = this.keyLight.shadow.camera
        cam.left = -0.85 * worldScale
        cam.right = 0.85 * worldScale
        cam.top = 1.65 * worldScale
        cam.bottom = -0.4 * worldScale
        cam.near = 0.25 * worldScale
        cam.far = 6.5 * worldScale
        cam.updateProjectionMatrix()
      }
      this.keyLight.castShadow = this.quality !== 'low' && canRenderAnchor
    }

    // Timeline progression
    let shadowAlphaFactor = 1
    if (state === 'APPEARING') {
      const p = Math.min(1, stateElapsed / APPEARING_DURATION_SEC)
      shadowAlphaFactor = Math.min(1, p * 1.25)
      this.avatarController.setAppearanceProgress(p, this.totalTimeSec, track.visibilityAlpha)
      if (p >= 1) {
        this.stateMachine.transition('GREETING')
      }
    } else if (state === 'CELEBRATING') {
      const disappearP = Math.max(0, Math.min(1, stateElapsed / 1.15))
      shadowAlphaFactor = 1 - disappearP
      this.avatarController.setDisappearProgress(disappearP, track.visibilityAlpha, 0)
      if (stateElapsed >= CELEBRATING_DURATION_SEC) {
        this.stateMachine.transition('FIREWORKS')
      }
    } else if (state === 'FIREWORKS' || state === 'INVITATION_DISPLAY' || state === 'COMPLETED') {
      shadowAlphaFactor = 0
      this.avatarController.setDisappearProgress(1, track.visibilityAlpha, 0)
      if (state === 'FIREWORKS') {
        if (stateElapsed >= FIREWORKS_TO_CARD_DELAY_SEC) {
          this.stateMachine.transition('INVITATION_DISPLAY')
        }
      } else if (state === 'INVITATION_DISPLAY') {
        if (this.fireworksEffect.isComplete() || stateElapsed >= 7.0) {
          this.stateMachine.transition('COMPLETED')
        }
      }
    } else {
      this.avatarController.setVisibilityFade(track.visibilityAlpha, track.recoveryScale)
      if (state === 'GREETING') {
        if (stateElapsed >= GREETING_DURATION_SEC) {
          this.stateMachine.transition('SPEAKING')
        }
      } else if (state === 'SPEAKING') {
        this.speakingFallbackTimer += dt
        const expectedDur =
          this.audioController.getDuration() || this.lipSync.getData()?.duration || 43
        if (
          !this.audioController.isPlaying() &&
          this.speakingFallbackTimer > expectedDur + 0.6
        ) {
          this.stateMachine.transition('CELEBRATING')
        }
      }
    }

    // Update subsystems
    const activeOnCard = canRenderAnchor

    const appearProgress =
      state === 'APPEARING' ? Math.min(1, stateElapsed / APPEARING_DURATION_SEC) : 1

    if (this.shadowCatcherMat) {
      this.shadowCatcherMat.opacity = 0.28 * shadowAlphaFactor * track.visibilityAlpha
    }

    this.hologramEffect.update(
      dt,
      state === 'APPEARING',
      appearProgress,
      activeOnCard,
      track.visibilityAlpha,
    )
    this.bodyAnimation.update(dt)

    const audioTime = this.audioController.isPlaying()
      ? this.audioController.getCurrentTime()
      : this.speakingFallbackTimer
    this.facialAnimation.update(dt, state, this.lipSync, audioTime)

    this.fireworksEffect.update(dt)

    // Measure live FPS and WebGL draw calls every 0.5s
    this.fpsFrameCount++
    this.fpsElapsedAcc += dt
    if (this.fpsElapsedAcc >= 0.5) {
      this.currentFps = this.fpsFrameCount / this.fpsElapsedAcc
      this.fpsFrameCount = 0
      this.fpsElapsedAcc = 0
      const draws = this.renderer?.info.render.calls ?? 0
      this.ui.updatePerfStats(
        this.currentFps,
        draws,
        this.fireworksEffect.getActiveParticleCount(),
      )
    }
  }

  replay(): void {
    this.audioStartedForRun = false
    this.speakingFallbackTimer = 0
    this.audioController.reset()
    this.lipSync.resetCursor()
    this.facialAnimation.reset()
    this.bodyAnimation.reset()
    this.hologramEffect.reset()
    this.fireworksEffect.reset()
    const tracked = this.trackingLifecycle.isRawTargetPresent()
    this.trackingLifecycle.reset(tracked)
    this.isTargetVisible = tracked
    this.avatarController.restoreNaturalMaterials(tracked ? 1 : 0)
    this.targetAnchor.setVisible(tracked)
    this.stateMachine.replay(tracked)
  }

  skipToOutro(): void {
    const cur = this.stateMachine.getState()
    if (cur !== 'APPEARING' && cur !== 'GREETING' && cur !== 'SPEAKING') {
      return
    }
    this.audioStartedForRun = true
    this.audioController.reset()
    this.avatarController.restoreNaturalMaterials(1)
    if (cur === 'APPEARING') {
      this.stateMachine.transition('GREETING')
      this.stateMachine.transition('SPEAKING')
      this.stateMachine.transition('CELEBRATING')
    } else if (cur === 'GREETING') {
      this.stateMachine.transition('SPEAKING')
      this.stateMachine.transition('CELEBRATING')
    } else {
      this.stateMachine.transition('CELEBRATING')
    }
  }

  private toggleMute(): void {
    const next = !this.audioController.isMuted()
    this.audioController.setMuted(next)
    this.ui.setMuted(next)
  }

  private setQuality(preset: QualityPreset): void {
    this.quality = preset
    this.hologramEffect.setQuality(preset)
    this.fireworksEffect.setQuality(preset)
    if (this.renderer) {
      this.renderer.shadowMap.enabled = preset !== 'low'
    }
    if (this.shadowCatcher) {
      this.shadowCatcher.visible = preset !== 'low'
    }
    if (this.keyLight) {
      this.keyLight.castShadow = preset !== 'low' && this.targetAnchor.isVisible()
      const desiredSize = preset === 'high' ? 1024 : 512
      if (this.keyLight.shadow.mapSize.x !== desiredSize) {
        this.keyLight.shadow.map?.dispose()
        this.keyLight.shadow.map = null
        this.keyLight.shadow.mapSize.setScalar(desiredSize)
      }
    }
  }

  private applyOrientationTilt(): void {
    const tilt = this.orientationMode === 'tabletop' ? TABLETOP_MODEL_TILT_X : 0
    this.avatarController.setTiltX(tilt)
    this.hologramEffect.setTiltX(tilt)
  }

  private toggleOrientation(): void {
    this.orientationMode = this.orientationMode === 'tabletop' ? 'upright' : 'tabletop'
    this.targetAnchor.setOrientationMode(this.orientationMode)
    this.applyOrientationTilt()
    this.ui.setOrientation(this.orientationMode)
  }

  private handleVisibilityPause(): void {
    if (this.activeDriver === 'ar') {
      this.trackingController.pause()
    } else if (this.activeDriver === 'preview') {
      this.previewController.setPaused(true)
    }
    this.stateMachine.pause()
  }

  private handleVisibilityResume(): void {
    this.targetAnchor.resetPoseFilter()
    if (this.activeDriver === 'ar') {
      this.trackingController.resume()
    } else if (this.activeDriver === 'preview') {
      this.previewController.setPaused(false)
    }
    this.stateMachine.resume()
  }

  getTelemetry(): PerformanceTelemetry {
    return {
      fps: Number(this.currentFps.toFixed(1)),
      drawCalls: this.renderer?.info.render.calls ?? 0,
      triangles: this.renderer?.info.render.triangles ?? 0,
      activeParticles: this.fireworksEffect.getActiveParticleCount(),
      state: this.stateMachine.getState(),
      avatarStats: this.avatarController.getStats(),
      lipSyncSource: this.lipSync.getData()?.source ?? 'unloaded',
    }
  }

  dispose(): void {
    document.removeEventListener('visibilitychange', this.visibilityHandler)
    this.trackingController.dispose()
    this.previewController.dispose()
    this.audioController.dispose()
    this.bodyAnimation.dispose()
    this.avatarController.dispose()
    this.hologramEffect.dispose()
    this.fireworksEffect.dispose()
    this.shadowCatcher?.geometry.dispose()
    this.shadowCatcherMat?.dispose()
    this.keyLight?.shadow.map?.dispose()
    this.envRenderTarget?.dispose()
    this.ui.dispose()
  }
}
