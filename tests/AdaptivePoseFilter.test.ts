import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { AdaptivePoseFilter } from '../src/ar/AdaptivePoseFilter'
import type { RawTargetPose } from '../src/ar/TargetAnchor'

function makePose(
  x = 0,
  y = 0,
  z = -1.2,
  yawRad = 0,
  scale = 1,
): RawTargetPose {
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yawRad)
  return {
    position: { x, y, z },
    rotation: { x: q.x, y: q.y, z: q.z, w: q.w },
    scale,
  }
}

describe('AdaptivePoseFilter', () => {
  it('snaps on first pose and rejects invalid poses safely', () => {
    const filter = new AdaptivePoseFilter()
    expect(
      filter.filter(
        {
          position: { x: Number.NaN, y: 0, z: -1 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
          scale: 1,
        },
        0.016,
      ),
    ).toBeNull()

    const first = filter.filter(makePose(0.1, -0.2, -1.5, 0.25, 0.9), 0.016)
    expect(first).not.toBeNull()
    expect(first!.position.x).toBeCloseTo(0.1, 5)
    expect(first!.position.y).toBeCloseTo(-0.2, 5)
    expect(first!.position.z).toBeCloseTo(-1.5, 5)
    expect(first!.scale).toBeCloseTo(0.9, 5)
  })

  it('damps stationary handheld micro-jitter in position, rotation, and scale', () => {
    const filter = new AdaptivePoseFilter()
    filter.snap(makePose(0, 0, -1.0, 0, 1.0))

    // Apply ±3mm position jitter, ±0.015 rad rotation jitter, ±1.5% scale jitter
    const rawPose = makePose(0.003, -0.002, -1.002, 0.015, 1.015)
    const filtered = filter.filter(rawPose, 1 / 60)
    expect(filtered).not.toBeNull()
    expect(filtered!.position.x).toBeGreaterThan(0)
    expect(filtered!.position.x).toBeLessThan(0.0012)
    expect(filtered!.rotation.y).toBeGreaterThan(0)
    expect(filtered!.rotation.y).toBeLessThan(rawPose.rotation.y * 0.5)
    expect(filtered!.scale).toBeGreaterThan(1.0)
    expect(filtered!.scale).toBeLessThan(1.006)
    expect(filter.getMotionSpeed().linearSpeed).toBeLessThan(0.3)
  })

  it('tracks rapid pans/rotations with minimal lag and settles cleanly on sudden stop', () => {
    const filter = new AdaptivePoseFilter()
    filter.snap(makePose(0, 0, -1.0, 0, 1.0))

    // Rapid pan at ~0.9 m/s and ~2.4 rad/s over 10 frames (1/60s each)
    let x = 0
    let yaw = 0
    let lastOut: RawTargetPose | null = null
    for (let i = 1; i <= 10; i++) {
      x = i * 0.015
      yaw = i * 0.04
      lastOut = filter.filter(makePose(x, 0, -1.0, yaw, 1.0), 1 / 60)
    }

    expect(lastOut).not.toBeNull()
    expect(filter.getMotionSpeed().linearSpeed).toBeGreaterThan(0.5)
    expect(filter.getMotionSpeed().angularSpeed).toBeGreaterThan(1.2)
    // Lag during fast motion must be tiny (< 6mm)
    expect(Math.abs(lastOut!.position.x - x)).toBeLessThan(0.006)

    // Sudden stop at final pose -> settles within 3 frames without overshoot
    for (let i = 0; i < 4; i++) {
      lastOut = filter.filter(makePose(x, 0, -1.0, yaw, 1.0), 1 / 60)
    }
    expect(lastOut!.position.x).toBeCloseTo(x, 3)
    expect(lastOut!.position.x).toBeLessThanOrEqual(x + 1e-6)
  })

  it('rejects 1-frame homography glitch spikes while accepting consistent 2-frame jumps', () => {
    const filter = new AdaptivePoseFilter()
    filter.snap(makePose(0, 0, -1.0, 0, 1.0))

    // 1-frame 0.8m glitch spike -> ignored, stays at (0, 0, -1.0)
    const afterGlitch = filter.filter(makePose(0.8, 0, -1.0, 0, 1.0), 1 / 60)
    expect(afterGlitch!.position.x).toBeCloseTo(0, 5)

    // Next frame returns to normal tracking -> glitch absorbed completely
    const backNormal = filter.filter(makePose(0.002, 0, -1.0, 0, 1.0), 1 / 60)
    expect(backNormal!.position.x).toBeLessThan(0.01)

    // Genuine rapid jump sustained across 2 consecutive frames -> snaps cleanly on frame 2
    filter.filter(makePose(0.6, 0, -1.2, 0.3, 1.0), 1 / 60)
    const confirmedJump = filter.filter(makePose(0.61, 0, -1.2, 0.3, 1.0), 1 / 60)
    expect(confirmedJump!.position.x).toBeCloseTo(0.61, 5)
    expect(confirmedJump!.position.z).toBeCloseTo(-1.2, 5)
  })
})
