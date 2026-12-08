import * as THREE from 'three'
import type { AnchorOrientationMode } from '../config/InvitationConfig'
import { AdaptivePoseFilter, isValidRawPose } from './AdaptivePoseFilter'

export interface RawTargetPose {
  position: { x: number; y: number; z: number }
  rotation: { x: number; y: number; z: number; w: number }
  scale: number
}

export class TargetAnchor {
  readonly root: THREE.Group
  readonly contentRoot: THREE.Group
  private orientationMode: AnchorOrientationMode = 'tabletop'
  private contentScale = 0.62
  private readonly poseFilter = new AdaptivePoseFilter()

  // Scratch math objects (zero per-frame allocations)
  private readonly _qBase = new THREE.Quaternion()
  private readonly _axis = new THREE.Vector3()

  constructor(orientationMode: AnchorOrientationMode = 'tabletop') {
    this.root = new THREE.Group()
    this.root.name = 'HololabTargetAnchorRoot'
    this.root.visible = false

    this.contentRoot = new THREE.Group()
    this.contentRoot.name = 'HololabTargetContentRoot'
    this.root.add(this.contentRoot)

    this.setOrientationMode(orientationMode)
  }

  /**
   * Validates, normalizes rotation quaternion, snaps the adaptive filter, and applies
   * the exact raw tracking pose directly to `root`.
   */
  applyRawPose(pose: RawTargetPose): boolean {
    if (!isValidRawPose(pose)) return false
    const snapped = this.poseFilter.snap(pose)
    if (!snapped) return false
    this.writeRootPose(snapped)
    return true
  }

  /**
   * Applies One-Euro adaptive pose filtering + 1-frame outlier rejection so handheld
   * tremor is damped while fast camera motion tracks with near-zero lag.
   */
  applyFilteredPose(pose: RawTargetPose, dtSec: number): boolean {
    const filtered = this.poseFilter.filter(pose, dtSec)
    if (!filtered) return false
    this.writeRootPose(filtered)
    return true
  }

  resetPoseFilter(): void {
    this.poseFilter.reset()
  }

  getMotionSpeed(): { linearSpeed: number; angularSpeed: number } {
    return this.poseFilter.getMotionSpeed()
  }

  private writeRootPose(pose: RawTargetPose): void {
    this.root.position.set(pose.position.x, pose.position.y, pose.position.z)
    this.root.quaternion
      .set(pose.rotation.x, pose.rotation.y, pose.rotation.z, pose.rotation.w)
      .normalize()
    this.root.scale.setScalar(pose.scale)
    this.updateLocalAlignment()
    this.root.updateMatrix()
  }

  setVisible(visible: boolean): void {
    this.root.visible = visible
  }

  isVisible(): boolean {
    return this.root.visible
  }

  getOrientationMode(): AnchorOrientationMode {
    return this.orientationMode
  }

  setContentScale(scale: number): void {
    this.contentScale = Math.max(0.1, scale)
    this.updateLocalAlignment()
  }

  getContentScale(): number {
    return this.contentScale
  }

  /**
   * - `tabletop`: character stands perpendicular out of the card surface (+Z normal).
   * - `upright`: character stands parallel to the card plane along +Y.
   */
  setOrientationMode(mode: AnchorOrientationMode): void {
    this.orientationMode = mode
    this.updateLocalAlignment()
  }

  private updateLocalAlignment(): void {
    this.contentRoot.scale.setScalar(this.contentScale)
    if (this.orientationMode === 'tabletop') {
      // Target local +Z points out of the card surface; rotating +90 deg around X maps local +Y -> target +Z
      this._qBase.setFromAxisAngle(this._axis.set(1, 0, 0), Math.PI / 2)
      this.contentRoot.position.set(0, -0.1, 0.002)
    } else {
      this._qBase.identity()
      this.contentRoot.position.set(0, -0.48, 0.04)
    }

    // Lock orientation rigidly to the card plane without camera-space compensation
    this.contentRoot.quaternion.copy(this._qBase)
  }
}
