import { describe, it, expect } from 'vitest'
import { TrackingLifecycleManager } from '../src/ar/TrackingLifecycleManager'
import type { RawTargetPose } from '../src/ar/TargetAnchor'

function makePose(x = 0, y = 0, z = -1.2, scale = 1): RawTargetPose {
  return {
    position: { x, y, z },
    rotation: { x: 0, y: 0, z: 0, w: 1 },
    scale,
  }
}

describe('TrackingLifecycleManager', () => {
  it('rejects single-frame false positives before stabilityDelaySec and minStableUpdates', () => {
    const mgr = new TrackingLifecycleManager({
      stabilityDelaySec: 0.18,
      minStableUpdates: 3,
    })

    mgr.onImageFound(makePose())
    let step = mgr.update(0.05)
    expect(step.phase).toBe('STABILIZING')
    expect(step.isRenderable).toBe(false)
    expect(step.justConfirmedInitialTrack).toBe(false)

    // Lost before confirming lock -> reverts cleanly to IDLE
    mgr.onImageLost()
    expect(mgr.isRenderableNow()).toBe(false)
    step = mgr.update(0.05)
    expect(step.phase).toBe('IDLE')
    expect(step.isRenderable).toBe(false)
    expect(step.justConfirmedInitialTrack).toBe(false)
  })

  it('resets stabilization timer on large pose jump spikes during initial lock', () => {
    const mgr = new TrackingLifecycleManager({
      stabilityDelaySec: 0.18,
      minStableUpdates: 3,
      maxStabilityJumpMeters: 0.35,
    })

    mgr.onImageFound(makePose(0, 0, -1.0))
    mgr.update(0.1)
    mgr.onImageUpdated(makePose(0.01, 0, -1.0))
    mgr.update(0.06)

    // Sudden 0.8m glitch jump resets stability counter & elapsed time
    mgr.onImageUpdated(makePose(0.8, 0, -1.0))
    let step = mgr.update(0.05)
    expect(step.phase).toBe('STABILIZING')
    expect(step.justConfirmedInitialTrack).toBe(false)

    // Subsequent steady updates confirm lock
    mgr.onImageUpdated(makePose(0.81, 0, -1.0))
    mgr.update(0.07)
    mgr.onImageUpdated(makePose(0.81, 0, -1.0))
    step = mgr.update(0.07)
    expect(step.phase).toBe('TRACKED')
    expect(step.justConfirmedInitialTrack).toBe(true)
    expect(step.shouldSnapPose).toBe(true)
    expect(step.isRenderable).toBe(true)
    expect(step.visibilityAlpha).toBe(1)
  })

  it('absorbs brief calm blur/tremor blips in MICRO_HOLD with zero flicker and no jump', () => {
    const mgr = new TrackingLifecycleManager({
      stabilityDelaySec: 0.1,
      minStableUpdates: 2,
      microHoldSec: 0.12,
      microFadeOutSec: 0.1,
      graceHoldSec: 0.55,
    })

    mgr.onImageFound(makePose())
    mgr.update(0.06)
    mgr.onImageUpdated(makePose())
    expect(mgr.update(0.06).justConfirmedInitialTrack).toBe(true)

    // Calm loss (0.08s <= 0.12s microHoldSec) -> keeps full visibility without blinking
    mgr.onImageLost({ linearSpeed: 0.04, angularSpeed: 0.1 })
    expect(mgr.isRenderableNow()).toBe(true)

    const held = mgr.update(0.08)
    expect(held.phase).toBe('MICRO_HOLD')
    expect(held.isRenderable).toBe(true)
    expect(held.visibilityAlpha).toBe(1)
    expect(held.justConfirmedLost).toBe(false)

    // Returns within microHoldSec -> straight back to TRACKED with zero flicker or snap reset
    mgr.onImageUpdated(makePose(0.002, 0, -1.2))
    const recovered = mgr.update(0.016)
    expect(recovered.phase).toBe('TRACKED')
    expect(recovered.isRenderable).toBe(true)
    expect(recovered.hasFreshPose).toBe(true)
    expect(recovered.shouldSnapPose).toBe(false)
    expect(recovered.visibilityAlpha).toBe(1)
  })

  it('immediately hides on imagelost when camera is moving/rotating fast so model never follows camera', () => {
    const mgr = new TrackingLifecycleManager({
      stabilityDelaySec: 0.1,
      minStableUpdates: 2,
      microHoldSec: 0.12,
      maxMicroHoldLinearSpeed: 0.3,
      maxMicroHoldAngularSpeed: 1.0,
      graceHoldSec: 0.45,
      briefRecoveryFadeSec: 0.16,
    })

    mgr.onImageFound(makePose())
    mgr.update(0.06)
    mgr.onImageUpdated(makePose())
    expect(mgr.update(0.06).justConfirmedInitialTrack).toBe(true)

    // Brisk camera movement -> skips MICRO_HOLD and hides at 0ms
    mgr.onImageLost({ linearSpeed: 0.55, angularSpeed: 0.4 })
    expect(mgr.isRenderableNow()).toBe(false)

    mgr.update(0.1)
    const graceStep = mgr.update(0.1)
    expect(graceStep.phase).toBe('GRACE_HOLD')
    expect(graceStep.isRenderable).toBe(false)
    expect(graceStep.visibilityAlpha).toBe(0)
    expect(graceStep.justConfirmedLost).toBe(false)

    // Target returns during GRACE_HOLD -> snaps to new pose and fades back in cleanly
    mgr.onImageFound(makePose(0.22, 0, -1.1))
    expect(mgr.isRenderableNow()).toBe(true)
    const recoverStart = mgr.update(0.08)
    expect(recoverStart.phase).toBe('RECOVERING')
    expect(recoverStart.isRenderable).toBe(true)
    expect(recoverStart.shouldSnapPose).toBe(true)
    expect(recoverStart.visibilityAlpha).toBeCloseTo(0.5, 4)
    expect(recoverStart.justConfirmedInitialTrack).toBe(false)
    expect(recoverStart.justRecoveredFromLost).toBe(false)

    const recoverDone = mgr.update(0.08)
    expect(recoverDone.phase).toBe('TRACKED')
    expect(recoverDone.visibilityAlpha).toBe(1)
    expect(recoverDone.recoveryScale).toBe(1)
  })

  it('fades out from MICRO_HOLD into GRACE_HOLD then LOST on extended loss and recovers across multiple cycles', () => {
    const mgr = new TrackingLifecycleManager({
      stabilityDelaySec: 0.1,
      minStableUpdates: 2,
      reacquireStabilitySec: 0.1,
      minReacquireUpdates: 2,
      microHoldSec: 0.1,
      microFadeOutSec: 0.1,
      graceHoldSec: 0.4,
      fadeInDurationSec: 0.24,
    })

    mgr.onImageFound(makePose())
    mgr.update(0.06)
    mgr.onImageUpdated(makePose())
    expect(mgr.update(0.06).justConfirmedInitialTrack).toBe(true)

    for (let cycle = 0; cycle < 3; cycle++) {
      mgr.onImageLost({ linearSpeed: 0.02, angularSpeed: 0.05 })
      mgr.update(0.08) // still in MICRO_HOLD
      const fading = mgr.update(0.07) // 0.15s -> halfway through microFadeOutSec
      expect(fading.phase).toBe('MICRO_HOLD')
      expect(fading.visibilityAlpha).toBeCloseTo(0.5, 4)

      const hidden = mgr.update(0.06) // 0.21s -> GRACE_HOLD
      expect(hidden.phase).toBe('GRACE_HOLD')
      expect(hidden.isRenderable).toBe(false)
      expect(hidden.visibilityAlpha).toBe(0)

      mgr.update(0.1)
      const lost = mgr.update(0.1) // 0.41s >= 0.4s -> LOST
      expect(lost.phase).toBe('LOST')
      expect(lost.isRenderable).toBe(false)
      expect(lost.justConfirmedLost).toBe(true)

      mgr.onImageFound(makePose(0.1 * (cycle + 1), 0, -1.1))
      mgr.update(0.06)
      mgr.onImageUpdated(makePose(0.1 * (cycle + 1), 0, -1.1))
      const recovered = mgr.update(0.06)
      expect(recovered.phase).toBe('RECOVERING')
      expect(recovered.isRenderable).toBe(true)
      expect(recovered.justRecoveredFromLost).toBe(true)
      expect(recovered.shouldSnapPose).toBe(true)
      expect(recovered.justConfirmedInitialTrack).toBe(false)

      mgr.update(0.08)
      mgr.update(0.08)
      const settled = mgr.update(0.08)
      expect(settled.phase).toBe('TRACKED')
      expect(settled.visibilityAlpha).toBe(1)
      expect(settled.recoveryScale).toBe(1)
    }
  })
})
