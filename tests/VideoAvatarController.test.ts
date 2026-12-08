import { describe, it, expect } from 'vitest'
import { VideoAvatarController } from '../src/avatar/VideoAvatarController'

describe('VideoAvatarController', () => {
  it('drives appearance, disappearance, and natural restoration cleanly', () => {
    const controller = new VideoAvatarController()

    expect(controller.getAvatarHeight()).toBe(2.0)
    expect(controller.isMuted()).toBe(false)

    controller.setMuted(true)
    expect(controller.isMuted()).toBe(true)

    controller.setTiltX(0.25)
    expect(controller.getTiltX()).toBeCloseTo(0.25, 5)

    controller.setAppearanceProgress(0, 0, 1)
    expect(controller.container.scale.x).toBeCloseTo(0.9, 5)
    expect(controller.container.position.y).toBeCloseTo(-0.04, 5)

    controller.setAppearanceProgress(1, 2.2, 1)
    expect(controller.container.scale.x).toBeCloseTo(1.0, 5)
    expect(controller.container.position.y).toBeCloseTo(0, 5)

    controller.setDisappearProgress(0.5, 0.8, 0)
    expect(controller.container.scale.x).toBeCloseTo(1.0, 5)

    controller.restoreNaturalMaterials(1)
    expect(controller.container.scale.x).toBeCloseTo(1.0, 5)
    expect(controller.container.position.y).toBeCloseTo(0, 5)

    controller.dispose()
  })
})
