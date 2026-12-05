import * as THREE from 'three'
import type { ExperienceState } from '../state/ExperienceStateMachine'
import type { LipSyncController } from './LipSyncController'

interface MeshMorphBinding {
  mesh: THREE.Mesh
  influences: number[]
  /** Maps index i in LipSyncController.blendshapeNames -> index in mesh.morphTargetInfluences (or -1) */
  lipSyncToTargetIndex: Int16Array
  eyeBlinkLeftIdx: number
  eyeBlinkRightIdx: number
  mouthSmileLeftIdx: number
  mouthSmileRightIdx: number
  cheekSquintLeftIdx: number
  cheekSquintRightIdx: number
}

function findMorphIndex(dict: Record<string, number>, name: string): number {
  if (name in dict) return dict[name]
  const lower = name.toLowerCase()
  for (const [k, v] of Object.entries(dict)) {
    if (k.toLowerCase() === lower) return v
  }
  return -1
}

/**
 * Drives facial morphTargetInfluences across all facial meshes on the avatar.
 * Dynamically resolves blendshape names against each mesh's actual morphTargetDictionary
 * (never hardcodes 52-blendshape order) and layers subtle natural blinks & expressions.
 */
export class FacialAnimationController {
  private bindings: MeshMorphBinding[] = []
  private blinkTimer = 1.8
  private blinkProgress = -1
  private currentSmile = 0

  bindMeshes(root: THREE.Object3D, lipSyncNames: readonly string[]): number {
    this.bindings = []
    root.traverse((obj) => {
      const mesh = obj as THREE.Mesh
      if (!mesh.isMesh || !mesh.morphTargetDictionary || !mesh.morphTargetInfluences) {
        return
      }
      const dict = mesh.morphTargetDictionary
      const map = new Int16Array(lipSyncNames.length)
      for (let i = 0; i < lipSyncNames.length; i++) {
        map[i] = findMorphIndex(dict, lipSyncNames[i])
      }
      this.bindings.push({
        mesh,
        influences: mesh.morphTargetInfluences,
        lipSyncToTargetIndex: map,
        eyeBlinkLeftIdx: findMorphIndex(dict, 'eyeBlinkLeft'),
        eyeBlinkRightIdx: findMorphIndex(dict, 'eyeBlinkRight'),
        mouthSmileLeftIdx: findMorphIndex(dict, 'mouthSmileLeft'),
        mouthSmileRightIdx: findMorphIndex(dict, 'mouthSmileRight'),
        cheekSquintLeftIdx: findMorphIndex(dict, 'cheekSquintLeft'),
        cheekSquintRightIdx: findMorphIndex(dict, 'cheekSquintRight'),
      })
    })
    return this.bindings.length
  }

  getBoundMeshCount(): number {
    return this.bindings.length
  }

  update(
    dt: number,
    state: ExperienceState,
    lipSync: LipSyncController,
    audioTimeSec: number,
  ): void {
    if (this.bindings.length === 0) return

    const isSpeaking = state === 'SPEAKING'
    const lipWeights = isSpeaking ? lipSync.sampleAtTime(audioTimeSec) : null

    // Natural eye blink state machine
    this.blinkTimer -= dt
    if (this.blinkTimer <= 0 && this.blinkProgress < 0) {
      this.blinkProgress = 0
      this.blinkTimer = 2.6 + Math.random() * 2.8
    }
    let blinkAmount = 0
    if (this.blinkProgress >= 0) {
      this.blinkProgress += dt / 0.16 // ~160ms crisp blink
      if (this.blinkProgress >= 1) {
        this.blinkProgress = -1
      } else {
        blinkAmount = Math.sin(this.blinkProgress * Math.PI)
      }
    }

    // Gentle expression smile outside intense articulation
    let targetSmile = 0.08
    if (state === 'GREETING') targetSmile = 0.32
    else if (state === 'CELEBRATING' || state === 'FIREWORKS') targetSmile = 0.42
    else if (state === 'INVITATION_DISPLAY' || state === 'COMPLETED') targetSmile = 0.24
    else if (state === 'SPEAKING') targetSmile = 0.0
    this.currentSmile += (targetSmile - this.currentSmile) * Math.min(1, dt * 6)

    for (let b = 0; b < this.bindings.length; b++) {
      const binding = this.bindings[b]
      const inf = binding.influences

      if (lipWeights) {
        // Apply Audio2Face-3D weights dynamically mapped by blendshape name
        const map = binding.lipSyncToTargetIndex
        for (let i = 0; i < map.length; i++) {
          const targetIdx = map[i]
          if (targetIdx >= 0) {
            inf[targetIdx] = Math.max(0, Math.min(1, lipWeights[i]))
          }
        }
      } else {
        // Smoothly decay speaking weights back to neutral
        for (let i = 0; i < inf.length; i++) {
          inf[i] *= Math.max(0, 1 - dt * 10)
          if (inf[i] < 0.002) inf[i] = 0
        }
      }

      // Layer natural blinking (never suppresses full Audio2Face blink if higher)
      if (binding.eyeBlinkLeftIdx >= 0) {
        inf[binding.eyeBlinkLeftIdx] = Math.max(inf[binding.eyeBlinkLeftIdx], blinkAmount)
      }
      if (binding.eyeBlinkRightIdx >= 0) {
        inf[binding.eyeBlinkRightIdx] = Math.max(inf[binding.eyeBlinkRightIdx], blinkAmount)
      }

      // Layer warm expression smile when not speaking
      if (!isSpeaking && this.currentSmile > 0.005) {
        if (binding.mouthSmileLeftIdx >= 0) {
          inf[binding.mouthSmileLeftIdx] = Math.max(inf[binding.mouthSmileLeftIdx], this.currentSmile)
        }
        if (binding.mouthSmileRightIdx >= 0) {
          inf[binding.mouthSmileRightIdx] = Math.max(inf[binding.mouthSmileRightIdx], this.currentSmile)
        }
        if (binding.cheekSquintLeftIdx >= 0) {
          inf[binding.cheekSquintLeftIdx] = Math.max(inf[binding.cheekSquintLeftIdx], this.currentSmile * 0.35)
        }
        if (binding.cheekSquintRightIdx >= 0) {
          inf[binding.cheekSquintRightIdx] = Math.max(inf[binding.cheekSquintRightIdx], this.currentSmile * 0.35)
        }
      }
    }
  }

  reset(): void {
    this.blinkProgress = -1
    this.blinkTimer = 1.6
    this.currentSmile = 0
    for (let b = 0; b < this.bindings.length; b++) {
      const inf = this.bindings[b].influences
      for (let i = 0; i < inf.length; i++) {
        inf[i] = 0
      }
    }
  }
}
