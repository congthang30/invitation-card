import { isValidRawPose } from './AdaptivePoseFilter'
import type { RawTargetPose } from './TargetAnchor'

export type TrackingPhase =
  | 'IDLE'
  | 'STABILIZING'
  | 'TRACKED'
  | 'MICRO_HOLD'
  | 'GRACE_HOLD'
  | 'LOST'
  | 'RECOVERING'

export interface TrackingLifecycleConfig {
  stabilityDelaySec?: number
  minStableUpdates?: number
  reacquireStabilitySec?: number
  minReacquireUpdates?: number
  microHoldSec?: number
  microFadeOutSec?: number
  maxMicroHoldLinearSpeed?: number
  maxMicroHoldAngularSpeed?: number
  graceHoldSec?: number
  briefRecoveryFadeSec?: number
  fadeInDurationSec?: number
  maxStabilityJumpMeters?: number
}

export interface TrackingStepResult {
  phase: TrackingPhase
  visibilityAlpha: number
  recoveryScale: number
  isRenderable: boolean
  hasFreshPose: boolean
  shouldSnapPose: boolean
  justConfirmedInitialTrack: boolean
  justConfirmedLost: boolean
  justRecoveredFromLost: boolean
}

const DEFAULT_CONFIG: Required<TrackingLifecycleConfig> = {
  stabilityDelaySec: 0.18,
  minStableUpdates: 3,
  reacquireStabilitySec: 0.1,
  minReacquireUpdates: 2,
  microHoldSec: 0.12,
  microFadeOutSec: 0.1,
  maxMicroHoldLinearSpeed: 0.3,
  maxMicroHoldAngularSpeed: 1.0,
  graceHoldSec: 0.55,
  briefRecoveryFadeSec: 0.16,
  fadeInDurationSec: 0.24,
  maxStabilityJumpMeters: 0.35,
}

function easeOutCubic(t: number): number {
  const inv = 1 - t
  return 1 - inv * inv * inv
}

/**
 * Coordinates 8th Wall Image Target tracking stability, velocity-gated micro-hold
 * for handheld blur/tremor blips, timeline grace hold, and clean re-acquisition.
 *
 * Invariant:
 * - While calm (`linearSpeed < 0.30 m/s` and `angularSpeed < 1.0 rad/s`), brief
 *   1–4 frame detection drops stay visible across `microHoldSec` (zero flicker).
 * - While moving or rotating briskly, `onImageLost()` drops renderability at 0ms
 *   so stale camera-space poses never drag along with the camera.
 * Zero per-frame heap allocations.
 */
export class TrackingLifecycleManager {
  private config: Required<TrackingLifecycleConfig>
  private phase: TrackingPhase = 'IDLE'
  private hasConfirmedOnce = false
  private rawPresent = false

  private stableElapsed = 0
  private stableUpdates = 0
  private lossElapsed = 0
  private visibilityAlpha = 0
  private activeFadeInDuration = DEFAULT_CONFIG.fadeInDurationSec
  private pendingPoseSnap = false
  private freshPosePending = false

  private readonly latestPose: RawTargetPose = {
    position: { x: 0, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0, w: 1 },
    scale: 1,
  }
  private hasLatestPose = false

  private readonly stepResult: TrackingStepResult = {
    phase: 'IDLE',
    visibilityAlpha: 0,
    recoveryScale: 1,
    isRenderable: false,
    hasFreshPose: false,
    shouldSnapPose: false,
    justConfirmedInitialTrack: false,
    justConfirmedLost: false,
    justRecoveredFromLost: false,
  }

  constructor(config: TrackingLifecycleConfig = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config }
  }

  configure(partial: Partial<TrackingLifecycleConfig>): void {
    this.config = { ...this.config, ...partial }
  }

  getPhase(): TrackingPhase {
    return this.phase
  }

  isRawTargetPresent(): boolean {
    return this.rawPresent
  }

  isRenderableNow(): boolean {
    return (
      this.phase === 'MICRO_HOLD' ||
      (this.rawPresent && (this.phase === 'TRACKED' || this.phase === 'RECOVERING'))
    )
  }

  getLatestPose(): RawTargetPose | null {
    return this.hasLatestPose ? this.latestPose : null
  }

  private copyPose(pose: RawTargetPose): void {
    this.latestPose.position.x = pose.position.x
    this.latestPose.position.y = pose.position.y
    this.latestPose.position.z = pose.position.z
    this.latestPose.rotation.x = pose.rotation.x
    this.latestPose.rotation.y = pose.rotation.y
    this.latestPose.rotation.z = pose.rotation.z
    this.latestPose.rotation.w = pose.rotation.w
    this.latestPose.scale = pose.scale
    this.hasLatestPose = true
  }

  onImageFound(pose: RawTargetPose): void {
    if (!isValidRawPose(pose)) return
    this.copyPose(pose)
    this.rawPresent = true
    this.freshPosePending = true

    if (this.phase === 'IDLE' || this.phase === 'LOST') {
      this.phase = 'STABILIZING'
      this.stableElapsed = 0
      this.stableUpdates = 1
    } else if (this.phase === 'MICRO_HOLD') {
      const wasFadingOut = this.lossElapsed > this.config.microHoldSec
      this.phase = 'TRACKED'
      this.lossElapsed = 0
      this.visibilityAlpha = 1
      this.pendingPoseSnap = wasFadingOut
    } else if (this.phase === 'GRACE_HOLD') {
      this.phase = 'RECOVERING'
      this.lossElapsed = 0
      this.visibilityAlpha = 0
      this.activeFadeInDuration = this.config.briefRecoveryFadeSec
      this.pendingPoseSnap = true
    }
  }

  onImageUpdated(pose: RawTargetPose): void {
    if (!isValidRawPose(pose)) return
    this.rawPresent = true
    this.freshPosePending = true

    if (this.phase === 'IDLE' || this.phase === 'LOST') {
      this.onImageFound(pose)
      return
    }

    if (this.phase === 'STABILIZING') {
      if (this.hasLatestPose) {
        const dx = pose.position.x - this.latestPose.position.x
        const dy = pose.position.y - this.latestPose.position.y
        const dz = pose.position.z - this.latestPose.position.z
        const dist = Math.hypot(dx, dy, dz)
        if (dist > this.config.maxStabilityJumpMeters) {
          this.stableElapsed = 0
          this.stableUpdates = 1
        } else {
          this.stableUpdates++
        }
      } else {
        this.stableUpdates++
      }
      this.copyPose(pose)
      return
    }

    this.copyPose(pose)

    if (this.phase === 'MICRO_HOLD') {
      const wasFadingOut = this.lossElapsed > this.config.microHoldSec
      this.phase = 'TRACKED'
      this.lossElapsed = 0
      this.visibilityAlpha = 1
      this.pendingPoseSnap = wasFadingOut
    } else if (this.phase === 'GRACE_HOLD') {
      this.phase = 'RECOVERING'
      this.lossElapsed = 0
      this.visibilityAlpha = 0
      this.activeFadeInDuration = this.config.briefRecoveryFadeSec
      this.pendingPoseSnap = true
    }
  }

  onImageLost(motionSpeed?: { linearSpeed: number; angularSpeed: number }): void {
    this.rawPresent = false
    this.freshPosePending = false
    this.pendingPoseSnap = false

    if (this.phase === 'STABILIZING') {
      this.phase = this.hasConfirmedOnce ? 'LOST' : 'IDLE'
      this.visibilityAlpha = 0
      this.stableElapsed = 0
      this.stableUpdates = 0
      return
    }

    if (this.phase === 'TRACKED' || this.phase === 'RECOVERING') {
      const wasCalm =
        (!motionSpeed ||
          (motionSpeed.linearSpeed < this.config.maxMicroHoldLinearSpeed &&
            motionSpeed.angularSpeed < this.config.maxMicroHoldAngularSpeed)) &&
        this.config.microHoldSec > 0 &&
        this.phase === 'TRACKED'

      this.lossElapsed = 0
      if (wasCalm) {
        this.phase = 'MICRO_HOLD'
        this.visibilityAlpha = 1
      } else {
        this.phase = 'GRACE_HOLD'
        this.visibilityAlpha = 0
      }
    }
  }

  update(dtSec: number): TrackingStepResult {
    const dt = Math.max(0, Math.min(0.1, Number.isFinite(dtSec) ? dtSec : 0))

    const hasFreshPose = this.freshPosePending
    this.freshPosePending = false
    let shouldSnapPose = this.pendingPoseSnap
    this.pendingPoseSnap = false

    let justConfirmedInitialTrack = false
    let justConfirmedLost = false
    let justRecoveredFromLost = false
    let recoveryScale = 1

    if (this.phase === 'STABILIZING' && this.rawPresent) {
      this.stableElapsed += dt
      const requiredDelay = this.hasConfirmedOnce
        ? this.config.reacquireStabilitySec
        : this.config.stabilityDelaySec
      const requiredUpdates = this.hasConfirmedOnce
        ? this.config.minReacquireUpdates
        : this.config.minStableUpdates

      if (this.stableElapsed >= requiredDelay && this.stableUpdates >= requiredUpdates) {
        shouldSnapPose = true
        if (!this.hasConfirmedOnce) {
          this.hasConfirmedOnce = true
          this.phase = 'TRACKED'
          this.visibilityAlpha = 1
          justConfirmedInitialTrack = true
        } else {
          this.phase = 'RECOVERING'
          this.visibilityAlpha = 0
          this.activeFadeInDuration = this.config.fadeInDurationSec
          recoveryScale = 0.96
          justRecoveredFromLost = true
        }
      }
    } else if (this.phase === 'MICRO_HOLD') {
      this.lossElapsed += dt
      const holdWindow = this.config.microHoldSec
      const totalMicro = holdWindow + this.config.microFadeOutSec
      if (this.lossElapsed <= holdWindow) {
        this.visibilityAlpha = 1
      } else if (this.lossElapsed < totalMicro) {
        const fadeT =
          (this.lossElapsed - holdWindow) / Math.max(0.001, this.config.microFadeOutSec)
        this.visibilityAlpha = Math.max(0, 1 - fadeT)
      } else {
        this.visibilityAlpha = 0
        this.phase = 'GRACE_HOLD'
        if (this.lossElapsed >= this.config.graceHoldSec) {
          this.phase = 'LOST'
          justConfirmedLost = true
        }
      }
    } else if (this.phase === 'GRACE_HOLD') {
      this.visibilityAlpha = 0
      this.lossElapsed += dt
      if (this.lossElapsed >= this.config.graceHoldSec) {
        this.phase = 'LOST'
        justConfirmedLost = true
      }
    } else if (this.phase === 'RECOVERING' && this.rawPresent) {
      const dur = Math.max(0.001, this.activeFadeInDuration)
      this.visibilityAlpha = Math.min(1, this.visibilityAlpha + dt / dur)
      recoveryScale = 0.96 + 0.04 * easeOutCubic(this.visibilityAlpha)
      if (this.visibilityAlpha >= 1) {
        this.visibilityAlpha = 1
        recoveryScale = 1
        this.phase = 'TRACKED'
      }
    } else if (this.phase === 'TRACKED' && this.rawPresent) {
      this.visibilityAlpha = 1
    } else {
      this.visibilityAlpha = 0
    }

    const isRenderable = this.isRenderableNow()

    this.stepResult.phase = this.phase
    this.stepResult.visibilityAlpha = this.visibilityAlpha
    this.stepResult.recoveryScale = recoveryScale
    this.stepResult.isRenderable = isRenderable
    this.stepResult.hasFreshPose = hasFreshPose
    this.stepResult.shouldSnapPose = shouldSnapPose
    this.stepResult.justConfirmedInitialTrack = justConfirmedInitialTrack
    this.stepResult.justConfirmedLost = justConfirmedLost
    this.stepResult.justRecoveredFromLost = justRecoveredFromLost
    return this.stepResult
  }

  reset(currentlyTracked: boolean): void {
    this.hasConfirmedOnce = currentlyTracked
    this.rawPresent = currentlyTracked
    this.phase = currentlyTracked ? 'TRACKED' : 'IDLE'
    this.visibilityAlpha = currentlyTracked ? 1 : 0
    this.stableElapsed = 0
    this.stableUpdates = 0
    this.lossElapsed = 0
    this.pendingPoseSnap = false
    this.freshPosePending = false
    this.activeFadeInDuration = this.config.fadeInDurationSec
  }
}
