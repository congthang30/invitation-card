import { describe, it, expect } from 'vitest'
import { AvatarController } from '../src/avatar/AvatarController'

describe('AvatarController appearance & natural material restoration', () => {
  it('drives grounded stance, feet-to-head dissolve, Tet golden arrival pulse, and restores pure PBR at completion', () => {
    const avatar = new AvatarController()

    // Start of appearance (p = 0)
    avatar.setAppearanceProgress(0, 0, 1)
    let u = avatar.getAppearanceUniforms()
    expect(u.scale).toBeCloseTo(0.9, 4)
    expect(u.positionY).toBeCloseTo(-0.04, 4)
    expect(u.dissolveProgress).toBe(0)
    expect(u.fadeOpacity).toBe(0)
    expect(u.scanGlowStrength).toBe(0)
    expect(u.earlyHoloMix).toBeCloseTo(0, 4)

    // Mid-appearance (p = 0.5): feet-to-head dissolve & golden scanline active
    avatar.setAppearanceProgress(0.5, 1.1, 1)
    u = avatar.getAppearanceUniforms()
    expect(u.scale).toBeGreaterThan(0.95)
    expect(u.scale).toBeLessThan(1.0)
    expect(u.positionY).toBeGreaterThan(-0.02)
    expect(u.positionY).toBeLessThan(0)
    expect(u.dissolveProgress).toBeGreaterThan(0.45)
    expect(u.dissolveProgress).toBeLessThan(0.65)
    expect(u.fadeOpacity).toBe(1)
    expect(u.scanGlowStrength).toBeGreaterThan(0.8)
    expect(u.earlyHoloMix).toBeCloseTo(0, 4)

    // Arrival pulse (p = 0.91)
    avatar.setAppearanceProgress(0.91, 2.0, 1)
    u = avatar.getAppearanceUniforms()
    expect(u.earlyHoloMix).toBeGreaterThan(0.2)

    // End of appearance (p = 1.0): zero emissive tint, zero clip, pure PBR
    avatar.setAppearanceProgress(1.0, 2.2, 1)
    u = avatar.getAppearanceUniforms()
    expect(u.scale).toBe(1)
    expect(u.positionY).toBe(0)
    expect(u.dissolveProgress).toBe(1)
    expect(u.fadeOpacity).toBe(1)
    expect(u.clipCardPlane).toBe(0)
    expect(u.scanGlowStrength).toBe(0)
    expect(u.earlyHoloMix).toBe(0)
  })

  it('applies smooth visibility fade and recovery scale without altering dissolve state', () => {
    const avatar = new AvatarController()
    avatar.restoreNaturalMaterials(1)

    avatar.setVisibilityFade(0.4, 0.975)
    const u = avatar.getAppearanceUniforms()
    expect(u.fadeOpacity).toBeCloseTo(0.4, 5)
    expect(u.scale).toBeCloseTo(0.975, 5)
    expect(u.positionY).toBe(0)
    expect(u.dissolveProgress).toBe(1)
    expect(u.scanGlowStrength).toBe(0)
  })

  it('preserves 30-degree backward tilt across appearance progress and material restoration', () => {
    const avatar = new AvatarController()
    const tilt = -Math.PI / 6
    avatar.setTiltX(tilt)
    expect(avatar.getTiltX()).toBeCloseTo(tilt, 5)

    avatar.setAppearanceProgress(0.5, 0.7, 1)
    expect(avatar.container.rotation.x).toBeCloseTo(tilt, 5)

    avatar.restoreNaturalMaterials(1)
    expect(avatar.container.rotation.x).toBeCloseTo(tilt, 5)
  })
})
