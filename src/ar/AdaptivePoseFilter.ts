import * as THREE from 'three'
import type { RawTargetPose } from './TargetAnchor'

export interface AdaptivePoseFilterConfig {
  posMinCutoffHz?: number
  posBeta?: number
  rotMinCutoffHz?: number
  rotBeta?: number
  scaleMinCutoffHz?: number
  scaleBeta?: number
  derivCutoffHz?: number
  outlierPosJumpMeters?: number
  outlierRotJumpRad?: number
  outlierScaleRatio?: number
}

const DEFAULT_FILTER_CONFIG: Required<AdaptivePoseFilterConfig> = {
  posMinCutoffHz: 3.2,
  posBeta: 18.0,
  rotMinCutoffHz: 3.0,
  rotBeta: 12.0,
  scaleMinCutoffHz: 2.4,
  scaleBeta: 10.0,
  derivCutoffHz: 2.0,
  outlierPosJumpMeters: 0.35,
  outlierRotJumpRad: 1.05,
  outlierScaleRatio: 1.65,
}

export function isValidRawPose(pose: RawTargetPose | null | undefined): pose is RawTargetPose {
  if (!pose || !pose.position || !pose.rotation) return false
  const { position: p, rotation: r, scale } = pose
  if (
    !Number.isFinite(p.x) ||
    !Number.isFinite(p.y) ||
    !Number.isFinite(p.z) ||
    !Number.isFinite(r.x) ||
    !Number.isFinite(r.y) ||
    !Number.isFinite(r.z) ||
    !Number.isFinite(r.w) ||
    !Number.isFinite(scale) ||
    scale <= 0.001
  ) {
    return false
  }
  const qLenSq = r.x * r.x + r.y * r.y + r.z * r.z + r.w * r.w
  return qLenSq > 1e-12
}

function expAlpha(dt: number, cutoffHz: number): number {
  const tau = 1 / (2 * Math.PI * Math.max(0.01, cutoffHz))
  return 1 - Math.exp(-dt / tau)
}

function shortestArcAngle(a: THREE.Quaternion, b: THREE.Quaternion): number {
  const dot = Math.min(1, Math.abs(a.dot(b)))
  return 2 * Math.acos(dot)
}

/**
 * Zero-allocation adaptive One-Euro pose filter with 1-frame homography outlier guard
 * for 8th Wall planar image tracking (`disableWorldTracking: true`).
 *
 * - Suppresses handheld micro-jitter when stationary (`posMinCutoffHz`, `rotMinCutoffHz`).
 * - Ramps cutoff sharply during camera pans/rotations (`posBeta`, `rotBeta`) so there is no lag/drift.
 * - Absorbs 1-frame homography flips/spikes while accepting real rapid discontinuities on frame 2.
 */
export class AdaptivePoseFilter {
  private readonly config: Required<AdaptivePoseFilterConfig>
  private initialized = false
  private pendingOutlier = false

  private readonly filteredPos = new THREE.Vector3()
  private readonly filteredQuat = new THREE.Quaternion()
  private filteredScale = 1

  private readonly prevRawPos = new THREE.Vector3()
  private readonly prevRawQuat = new THREE.Quaternion()
  private prevRawScale = 1

  private readonly outlierPos = new THREE.Vector3()
  private readonly outlierQuat = new THREE.Quaternion()
  private outlierScale = 1

  private readonly rawPos = new THREE.Vector3()
  private readonly rawQuat = new THREE.Quaternion()

  private linearSpeed = 0
  private angularSpeed = 0
  private scaleSpeed = 0

  private readonly outPose: RawTargetPose = {
    position: { x: 0, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0, w: 1 },
    scale: 1,
  }

  constructor(config: AdaptivePoseFilterConfig = {}) {
    this.config = { ...DEFAULT_FILTER_CONFIG, ...config }
  }

  reset(): void {
    this.initialized = false
    this.pendingOutlier = false
    this.linearSpeed = 0
    this.angularSpeed = 0
    this.scaleSpeed = 0
  }

  getMotionSpeed(): { linearSpeed: number; angularSpeed: number } {
    return {
      linearSpeed: this.linearSpeed,
      angularSpeed: this.angularSpeed,
    }
  }

  private writeOutPose(): RawTargetPose {
    this.outPose.position.x = this.filteredPos.x
    this.outPose.position.y = this.filteredPos.y
    this.outPose.position.z = this.filteredPos.z
    this.outPose.rotation.x = this.filteredQuat.x
    this.outPose.rotation.y = this.filteredQuat.y
    this.outPose.rotation.z = this.filteredQuat.z
    this.outPose.rotation.w = this.filteredQuat.w
    this.outPose.scale = this.filteredScale
    return this.outPose
  }

  snap(pose: RawTargetPose): RawTargetPose | null {
    if (!isValidRawPose(pose)) return null

    this.filteredPos.set(pose.position.x, pose.position.y, pose.position.z)
    this.filteredQuat
      .set(pose.rotation.x, pose.rotation.y, pose.rotation.z, pose.rotation.w)
      .normalize()
    this.filteredScale = pose.scale

    this.prevRawPos.copy(this.filteredPos)
    this.prevRawQuat.copy(this.filteredQuat)
    this.prevRawScale = this.filteredScale

    this.linearSpeed = 0
    this.angularSpeed = 0
    this.scaleSpeed = 0
    this.pendingOutlier = false
    this.initialized = true

    return this.writeOutPose()
  }

  filter(raw: RawTargetPose, dtSec: number): RawTargetPose | null {
    if (!isValidRawPose(raw)) return null
    if (!this.initialized || dtSec <= 0) {
      return this.snap(raw)
    }

    const dt = Math.max(1 / 240, Math.min(0.1, dtSec))

    this.rawPos.set(raw.position.x, raw.position.y, raw.position.z)
    this.rawQuat
      .set(raw.rotation.x, raw.rotation.y, raw.rotation.z, raw.rotation.w)
      .normalize()
    const rawScale = raw.scale

    const posDelta = this.rawPos.distanceTo(this.prevRawPos)
    const rotDelta = shortestArcAngle(this.rawQuat, this.prevRawQuat)
    const scaleRatio = rawScale / Math.max(this.prevRawScale, 0.001)

    const isOutlier =
      posDelta > this.config.outlierPosJumpMeters ||
      rotDelta > this.config.outlierRotJumpRad ||
      scaleRatio > this.config.outlierScaleRatio ||
      scaleRatio < 1 / this.config.outlierScaleRatio

    if (this.pendingOutlier) {
      const outPosDelta = this.rawPos.distanceTo(this.outlierPos)
      const outRotDelta = shortestArcAngle(this.rawQuat, this.outlierQuat)
      const outScaleRatio = rawScale / Math.max(this.outlierScale, 0.001)
      const consistentWithOutlier =
        outPosDelta <= this.config.outlierPosJumpMeters * 0.5 &&
        outRotDelta <= this.config.outlierRotJumpRad * 0.5 &&
        outScaleRatio <= Math.sqrt(this.config.outlierScaleRatio) &&
        outScaleRatio >= 1 / Math.sqrt(this.config.outlierScaleRatio)

      if (consistentWithOutlier) {
        return this.snap(raw)
      }
      this.pendingOutlier = false
    } else if (isOutlier) {
      this.pendingOutlier = true
      this.outlierPos.copy(this.rawPos)
      this.outlierQuat.copy(this.rawQuat)
      this.outlierScale = rawScale
      return this.writeOutPose()
    }

    const alphaDeriv = expAlpha(dt, this.config.derivCutoffHz)
    const instLinearSpeed = posDelta / dt
    const instAngularSpeed = rotDelta / dt
    const instScaleSpeed =
      Math.abs(rawScale - this.prevRawScale) / (Math.max(this.prevRawScale, 0.001) * dt)

    this.linearSpeed += (instLinearSpeed - this.linearSpeed) * alphaDeriv
    this.angularSpeed += (instAngularSpeed - this.angularSpeed) * alphaDeriv
    this.scaleSpeed += (instScaleSpeed - this.scaleSpeed) * alphaDeriv

    const posCutoff = this.config.posMinCutoffHz + this.config.posBeta * this.linearSpeed
    const rotCutoff = this.config.rotMinCutoffHz + this.config.rotBeta * this.angularSpeed
    const scaleCutoff = this.config.scaleMinCutoffHz + this.config.scaleBeta * this.scaleSpeed

    const alphaPos = expAlpha(dt, posCutoff)
    const alphaRot = expAlpha(dt, rotCutoff)
    const alphaScale = expAlpha(dt, scaleCutoff)

    this.filteredPos.lerp(this.rawPos, alphaPos)
    if (this.filteredQuat.dot(this.rawQuat) < 0) {
      this.rawQuat.set(-this.rawQuat.x, -this.rawQuat.y, -this.rawQuat.z, -this.rawQuat.w)
    }
    this.filteredQuat.slerp(this.rawQuat, alphaRot).normalize()
    this.filteredScale += (rawScale - this.filteredScale) * alphaScale

    this.prevRawPos.copy(this.rawPos)
    this.prevRawQuat.copy(this.rawQuat)
    this.prevRawScale = rawScale

    return this.writeOutPose()
  }
}
