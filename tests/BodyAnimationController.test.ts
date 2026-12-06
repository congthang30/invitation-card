import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { BodyAnimationController } from '../src/avatar/BodyAnimationController'

function createMockTPoseRig(): {
  root: THREE.Group
  leftArm: THREE.Bone
  rightArm: THREE.Bone
  leftForeArm: THREE.Bone
  rightForeArm: THREE.Bone
  leftHand: THREE.Bone
  rightHand: THREE.Bone
} {
  const root = new THREE.Group()
  const hips = new THREE.Bone()
  hips.name = 'Hrig_Hips'
  root.add(hips)

  const spine = new THREE.Bone()
  spine.name = 'Hrig_Spine'
  hips.add(spine)

  const spine2 = new THREE.Bone()
  spine2.name = 'Hrig_Spine2'
  spine.add(spine2)

  const neck = new THREE.Bone()
  neck.name = 'Hrig_Neck'
  spine2.add(neck)

  const head = new THREE.Bone()
  head.name = 'Hrig_Head'
  neck.add(head)

  const leftShoulder = new THREE.Bone()
  leftShoulder.name = 'Hrig_LeftShoulder'
  spine2.add(leftShoulder)

  const leftArm = new THREE.Bone()
  leftArm.name = 'Hrig_LeftArm'
  leftArm.position.set(0.15, 0, 0)
  leftShoulder.add(leftArm)

  const leftForeArm = new THREE.Bone()
  leftForeArm.name = 'Hrig_LeftForeArm'
  leftForeArm.position.set(0.25, 0, 0)
  leftArm.add(leftForeArm)

  const leftHand = new THREE.Bone()
  leftHand.name = 'Hrig_LeftHand'
  leftHand.position.set(0.22, 0, 0)
  leftForeArm.add(leftHand)

  const rightShoulder = new THREE.Bone()
  rightShoulder.name = 'Hrig_RightShoulder'
  spine2.add(rightShoulder)

  const rightArm = new THREE.Bone()
  rightArm.name = 'Hrig_RightArm'
  rightArm.position.set(-0.15, 0, 0)
  rightShoulder.add(rightArm)

  const rightForeArm = new THREE.Bone()
  rightForeArm.name = 'Hrig_RightForeArm'
  rightForeArm.position.set(-0.25, 0, 0)
  rightArm.add(rightForeArm)

  const rightHand = new THREE.Bone()
  rightHand.name = 'Hrig_RightHand'
  rightHand.position.set(-0.22, 0, 0)
  rightForeArm.add(rightHand)

  root.updateMatrixWorld(true)
  return { root, leftArm, rightArm, leftForeArm, rightForeArm, leftHand, rightHand }
}

describe('BodyAnimationController T-pose rig gestures', () => {
  it('keeps upper arms lowered close to torso and bends forearms forward during Talking and Idle', () => {
    const rig = createMockTPoseRig()
    const controller = new BodyAnimationController()
    controller.init(rig.root)

    for (const state of ['Idle', 'Talking'] as const) {
      controller.transitionTo(state, 0.01)
      for (let i = 0; i < 12; i++) {
        controller.update(0.25)
        rig.root.updateMatrixWorld(true)

        const lShoulderPos = new THREE.Vector3()
        const lElbowPos = new THREE.Vector3()
        const lHandPos = new THREE.Vector3()
        rig.leftArm.getWorldPosition(lShoulderPos)
        rig.leftForeArm.getWorldPosition(lElbowPos)
        rig.leftHand.getWorldPosition(lHandPos)

        const lUpperDir = lElbowPos.clone().sub(lShoulderPos).normalize()
        // Upper arm should point predominantly downward (-Y > 0.85), never splayed horizontally
        expect(lUpperDir.y).toBeLessThan(-0.85)

        if (state === 'Talking') {
          const lForearmDir = lHandPos.clone().sub(lElbowPos).normalize()
          // Forearm should bend forward (+Z) during Talking
          expect(lForearmDir.z).toBeGreaterThan(0.45)
        }
      }
    }

    controller.dispose()
  })
})
