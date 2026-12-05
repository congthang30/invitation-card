import * as THREE from 'three'
import { describe, it, expect } from 'vitest'
import { FacialAnimationController } from '../src/avatar/FacialAnimationController'
import { LipSyncController, type LipSyncData } from '../src/avatar/LipSyncController'

const SAMPLE_LIP_SYNC: LipSyncData = {
  version: '1.0',
  source: 'nvidia-audio2face-3d-v2.3.1-claire-onnx',
  fps: 30,
  duration: 1.0,
  frameCount: 3,
  blendshapeNames: ['jawOpen', 'mouthPucker', 'mouthSmileLeft'],
  frames: [
    { time: 0.0, weights: [0.0, 0.2, 0.1] },
    { time: 0.5, weights: [0.8, 0.0, 0.3] },
    { time: 1.0, weights: [0.2, 0.6, 0.5] },
  ],
}

describe('LipSyncController & FacialAnimationController', () => {
  it('interpolates blendshape weights linearly at arbitrary audio timestamps', () => {
    const lip = new LipSyncController()
    lip.setData(SAMPLE_LIP_SYNC)

    const mid = lip.sampleAtTime(0.25)
    expect(mid[0]).toBeCloseTo(0.4, 4)
    expect(mid[1]).toBeCloseTo(0.1, 4)
    expect(mid[2]).toBeCloseTo(0.2, 4)

    const clampedHigh = lip.sampleAtTime(2.5)
    expect(clampedHigh[0]).toBeCloseTo(0.2, 4)
    expect(clampedHigh[1]).toBeCloseTo(0.6, 4)
  })

  it('maps blendshapes dynamically by name across multiple meshes regardless of morphTargetDictionary order', () => {
    const root = new THREE.Group()

    const headMesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial())
    // Intentionally shuffled / non-canonical dictionary order
    headMesh.morphTargetDictionary = {
      mouthSmileLeft: 0,
      eyeBlinkLeft: 1,
      jawOpen: 2,
      eyeBlinkRight: 3,
      mouthPucker: 4,
    }
    headMesh.morphTargetInfluences = [0, 0, 0, 0, 0]

    const teethMesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial())
    teethMesh.morphTargetDictionary = {
      jawOpen: 0,
    }
    teethMesh.morphTargetInfluences = [0]

    root.add(headMesh, teethMesh)

    const lip = new LipSyncController()
    lip.setData(SAMPLE_LIP_SYNC)

    const facial = new FacialAnimationController()
    const bound = facial.bindMeshes(root, lip.getBlendshapeNames())
    expect(bound).toBe(2)

    facial.update(0.016, 'SPEAKING', lip, 0.5)
    expect(headMesh.morphTargetInfluences[2]).toBeCloseTo(0.8, 4) // jawOpen
    expect(headMesh.morphTargetInfluences[4]).toBeCloseTo(0.0, 4) // mouthPucker
    expect(headMesh.morphTargetInfluences[0]).toBeCloseTo(0.3, 4) // mouthSmileLeft
    expect(teethMesh.morphTargetInfluences[0]).toBeCloseTo(0.8, 4) // multi-mesh jawOpen

    facial.reset()
    expect(headMesh.morphTargetInfluences.every((v) => v === 0)).toBe(true)
    expect(teethMesh.morphTargetInfluences[0]).toBe(0)
  })
})
