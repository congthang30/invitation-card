import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { TargetAnchor } from '../src/ar/TargetAnchor'

describe('TargetAnchor', () => {
  it('defaults to perpendicular (tabletop) orientation and applies raw tracking pose without smoothing', () => {
    const anchor = new TargetAnchor()
    expect(anchor.isVisible()).toBe(false)
    expect(anchor.getOrientationMode()).toBe('tabletop')
    expect(anchor.contentRoot.rotation.x).toBeCloseTo(Math.PI / 2, 5)

    expect(
      anchor.applyRawPose({
        position: { x: 0.12, y: -0.34, z: -1.5 },
        rotation: { x: 0, y: 0.7071068, z: 0, w: 0.7071068 },
        scale: 0.85,
      }),
    ).toBe(true)

    expect(anchor.root.position.x).toBeCloseTo(0.12, 5)
    expect(anchor.root.position.y).toBeCloseTo(-0.34, 5)
    expect(anchor.root.position.z).toBeCloseTo(-1.5, 5)
    expect(anchor.root.quaternion.y).toBeCloseTo(0.7071068, 5)
    expect(anchor.root.scale.x).toBeCloseTo(0.85, 5)

    anchor.setOrientationMode('upright')
    expect(anchor.contentRoot.rotation.x).toBeCloseTo(0, 5)
    // Raw root pose must remain untouched by local orientation changes
    expect(anchor.root.position.z).toBeCloseTo(-1.5, 5)
  })

  it('tracks rapid pose updates 1:1 with normalized quaternions and rejects invalid poses', () => {
    const anchor = new TargetAnchor()

    // Non-normalized quaternion should be normalized cleanly
    expect(
      anchor.applyRawPose({
        position: { x: 0.05, y: 0.1, z: -1.2 },
        rotation: { x: 0, y: 0, z: 0, w: 2 },
        scale: 1.1,
      }),
    ).toBe(true)
    expect(anchor.root.quaternion.w).toBeCloseTo(1, 5)

    // Rapid sequential camera-pan pose update applies 1:1 with zero smoothing lag
    expect(
      anchor.applyRawPose({
        position: { x: 0.48, y: -0.22, z: -0.9 },
        rotation: { x: 0, y: 0, z: 0.3826834, w: 0.9238795 },
        scale: 1.35,
      }),
    ).toBe(true)
    expect(anchor.root.position.x).toBeCloseTo(0.48, 5)
    expect(anchor.root.position.y).toBeCloseTo(-0.22, 5)
    expect(anchor.root.position.z).toBeCloseTo(-0.9, 5)
    expect(anchor.root.quaternion.z).toBeCloseTo(0.3826834, 5)
    expect(anchor.root.scale.x).toBeCloseTo(1.35, 5)

    // Invalid NaN, non-positive scale, and zero-length quaternion must be rejected without mutating last valid pose
    expect(
      anchor.applyRawPose({
        position: { x: Number.NaN, y: 0, z: -1 },
        rotation: { x: 0, y: 0, z: 0, w: 1 },
        scale: 1,
      }),
    ).toBe(false)
    expect(
      anchor.applyRawPose({
        position: { x: 2, y: 2, z: -2 },
        rotation: { x: 0, y: 0, z: 0, w: 1 },
        scale: 0,
      }),
    ).toBe(false)
    expect(
      anchor.applyRawPose({
        position: { x: 2, y: 2, z: -2 },
        rotation: { x: 0, y: 0, z: 0, w: 0 },
        scale: 1,
      }),
    ).toBe(false)

    expect(anchor.root.position.x).toBeCloseTo(0.48, 5)
    expect(anchor.root.scale.x).toBeCloseTo(1.35, 5)
  })

  it('applies adaptive One-Euro filtering and resets cleanly via resetPoseFilter', () => {
    const anchor = new TargetAnchor()
    anchor.applyRawPose({
      position: { x: 0, y: 0, z: -1.0 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
      scale: 1.0,
    })

    // Small handheld tremor is damped
    expect(
      anchor.applyFilteredPose(
        {
          position: { x: 0.003, y: 0, z: -1.0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
          scale: 1.01,
        },
        1 / 60,
      ),
    ).toBe(true)
    expect(anchor.root.position.x).toBeGreaterThan(0)
    expect(anchor.root.position.x).toBeLessThan(0.0012)
    expect(anchor.getMotionSpeed().linearSpeed).toBeLessThan(0.3)

    // Resetting pose filter causes next filtered pose to snap immediately
    anchor.resetPoseFilter()
    expect(
      anchor.applyFilteredPose(
        {
          position: { x: 0.5, y: 0.1, z: -1.3 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
          scale: 1.2,
        },
        1 / 60,
      ),
    ).toBe(true)
    expect(anchor.root.position.x).toBeCloseTo(0.5, 5)
    expect(anchor.root.scale.x).toBeCloseTo(1.2, 5)
  })

  it('keeps model upright when card is tilted up to 45 degrees and clamps beyond 45 degrees', () => {
    const anchor = new TargetAnchor('upright')

    // 30-deg tilt around X -> model world up remains (0, 1, 0)
    const q30 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 6)
    expect(
      anchor.applyRawPose({
        position: { x: 0, y: 0, z: -1 },
        rotation: { x: q30.x, y: q30.y, z: q30.z, w: q30.w },
        scale: 1,
      }),
    ).toBe(true)
    anchor.root.updateMatrixWorld(true)
    const up30 = new THREE.Vector3(0, 1, 0).applyQuaternion(
      anchor.contentRoot.getWorldQuaternion(new THREE.Quaternion()),
    )
    expect(up30.y).toBeCloseTo(1, 4)

    // 75-deg tilt around Z -> clamped to 45 deg compensation, leaving 30 deg residual tilt (cos 30 deg ≈ 0.866)
    const q75 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), (75 * Math.PI) / 180)
    expect(
      anchor.applyRawPose({
        position: { x: 0, y: 0, z: -1 },
        rotation: { x: q75.x, y: q75.y, z: q75.z, w: q75.w },
        scale: 1,
      }),
    ).toBe(true)
    anchor.root.updateMatrixWorld(true)
    const up75 = new THREE.Vector3(0, 1, 0).applyQuaternion(
      anchor.contentRoot.getWorldQuaternion(new THREE.Quaternion()),
    )
    expect(up75.y).toBeCloseTo(Math.cos(Math.PI / 6), 4)
  })
})
