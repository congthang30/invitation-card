import * as THREE from 'three'

export type BodyAnimationState =
  | 'Idle'
  | 'Appear'
  | 'Wave'
  | 'Talking'
  | 'Celebrate'
  | 'FinalIdle'

interface BonePoseDelta {
  /** Character-space axis [x, y, z] + angle in radians */
  axis: [number, number, number]
  angle: number
}

type KeyframePose = Record<string, BonePoseDelta[]>

const BONE_NAME_CANDIDATES: Record<string, readonly string[]> = {
  Humano_Waist: ['Humano_Waist', 'Hrig_Hips'],
  Humano_Spine01: ['Humano_Spine01', 'Hrig_Spine'],
  Humano_Spine02: ['Humano_Spine02', 'Hrig_Spine2', 'Hrig_Spine1'],
  Humano_NeckTwist01: ['Humano_NeckTwist01', 'Hrig_Neck'],
  Humano_Head: ['Humano_Head', 'Hrig_Head'],
  Humano_L_Clavicle: ['Humano_L_Clavicle', 'Hrig_LeftShoulder'],
  Humano_R_Clavicle: ['Humano_R_Clavicle', 'Hrig_RightShoulder'],
  Humano_L_Upperarm: ['Humano_L_Upperarm', 'Hrig_LeftArm'],
  Humano_R_Upperarm: ['Humano_R_Upperarm', 'Hrig_RightArm'],
  Humano_L_Forearm: ['Humano_L_Forearm', 'Hrig_LeftForeArm'],
  Humano_R_Forearm: ['Humano_R_Forearm', 'Hrig_RightForeArm'],
  Humano_L_Hand: ['Humano_L_Hand', 'Hrig_LeftHand'],
  Humano_R_Hand: ['Humano_R_Hand', 'Hrig_RightHand'],
}

/**
 * Three.js AnimationMixer controller generating clean skeletal AnimationClips
 * relative to the Humano character's exact bind pose (rest quaternions).
 *
 * Guarantees:
 * - Zero morph target tracks (never overrides facial lip-sync / expressions).
 * - Lower-body legs & feet remain planted on the card surface (no foot sliding).
 * - Smooth crossfade transitions and pause/resume/reset support.
 */
export class BodyAnimationController {
  private mixer: THREE.AnimationMixer | null = null
  private readonly actions = new Map<BodyAnimationState, THREE.AnimationAction>()
  private readonly boneRestLocal = new Map<string, THREE.Quaternion>()
  private readonly boneRestWorld = new Map<string, THREE.Quaternion>()
  private readonly resolvedBoneNames = new Map<string, string>()
  private currentState: BodyAnimationState | null = null
  private paused = false

  init(modelRoot: THREE.Object3D): void {
    this.dispose()
    this.mixer = new THREE.AnimationMixer(modelRoot)

    modelRoot.updateMatrixWorld(true)
    modelRoot.traverse((obj) => {
      const bone = obj as THREE.Bone
      if (!bone.isBone) return
      this.boneRestLocal.set(bone.name, bone.quaternion.clone())
      const wq = new THREE.Quaternion()
      bone.getWorldQuaternion(wq)
      this.boneRestWorld.set(bone.name, wq)
    })

    this.resolvedBoneNames.clear()
    for (const [canonicalName, candidates] of Object.entries(BONE_NAME_CANDIDATES)) {
      const match = candidates.find((candidate) => this.boneRestLocal.has(candidate))
      if (match) {
        this.resolvedBoneNames.set(canonicalName, match)
      }
    }

    const clips: Record<BodyAnimationState, THREE.AnimationClip> = {
      Idle: this.buildIdleClip('Idle', 6.0, 1.0),
      Appear: this.buildAppearClip(),
      Wave: this.buildWaveClip(),
      Talking: this.buildTalkingClip(),
      Celebrate: this.buildCelebrateClip(),
      FinalIdle: this.buildIdleClip('FinalIdle', 6.4, 0.88),
    }

    for (const [stateName, clip] of Object.entries(clips) as [BodyAnimationState, THREE.AnimationClip][]) {
      const action = this.mixer.clipAction(clip)
      if (stateName === 'Appear' || stateName === 'Celebrate') {
        action.setLoop(THREE.LoopOnce, 1)
        action.clampWhenFinished = true
      } else {
        action.setLoop(THREE.LoopRepeat, Infinity)
      }
      this.actions.set(stateName, action)
    }
  }

  getAvailableStates(): BodyAnimationState[] {
    return Array.from(this.actions.keys())
  }

  getCurrentState(): BodyAnimationState | null {
    return this.currentState
  }

  transitionTo(state: BodyAnimationState, fadeDurationSec = 0.35): void {
    const nextAction = this.actions.get(state)
    if (!nextAction) return
    if (this.currentState === state && nextAction.isRunning()) return

    const prevAction = this.currentState ? this.actions.get(this.currentState) : undefined
    nextAction.enabled = true
    nextAction.reset()
    nextAction.play()

    if (prevAction && prevAction !== nextAction) {
      prevAction.crossFadeTo(nextAction, fadeDurationSec, true)
    }
    this.currentState = state
  }

  setPaused(paused: boolean): void {
    this.paused = paused
  }

  update(dt: number): void {
    if (!this.mixer || this.paused) return
    this.mixer.update(Math.min(dt, 0.1))
  }

  reset(): void {
    this.paused = false
    if (!this.mixer) return
    this.mixer.stopAllAction()
    this.currentState = null
    this.transitionTo('Idle', 0.1)
  }

  dispose(): void {
    if (this.mixer) {
      this.mixer.stopAllAction()
      this.mixer = null
    }
    this.actions.clear()
    this.boneRestLocal.clear()
    this.boneRestWorld.clear()
    this.resolvedBoneNames.clear()
    this.currentState = null
  }

  /**
   * Computes local target quaternion = restLocal * (restWorld^-1 * axisAngle(worldAxis, angle) * restWorld)
   * so rotations always align cleanly with character space (+X pitch, +Y yaw, +Z roll).
   */
  private computeBoneQuat(boneName: string, deltas: BonePoseDelta[]): THREE.Quaternion | null {
    const restLocal = this.boneRestLocal.get(boneName)
    const restWorld = this.boneRestWorld.get(boneName)
    if (!restLocal || !restWorld) return null

    const invWorld = restWorld.clone().invert()
    const totalLocalDelta = new THREE.Quaternion()
    const worldAxis = new THREE.Vector3()
    const localAxis = new THREE.Vector3()
    const step = new THREE.Quaternion()

    for (const d of deltas) {
      worldAxis.set(d.axis[0], d.axis[1], d.axis[2]).normalize()
      localAxis.copy(worldAxis).applyQuaternion(invWorld).normalize()
      step.setFromAxisAngle(localAxis, d.angle)
      totalLocalDelta.multiply(step)
    }

    return restLocal.clone().multiply(totalLocalDelta)
  }

  private buildClipFromPoses(
    name: string,
    duration: number,
    times: number[],
    poses: KeyframePose[],
  ): THREE.AnimationClip {
    const boneMap = new Map<string, string>()
    for (const p of poses) {
      for (const canonicalName of Object.keys(p)) {
        const actualName =
          this.resolvedBoneNames.get(canonicalName) ??
          (this.boneRestLocal.has(canonicalName) ? canonicalName : undefined)
        if (actualName) {
          boneMap.set(canonicalName, actualName)
        }
      }
    }

    const tracks: THREE.KeyframeTrack[] = []
    for (const [canonicalName, actualName] of boneMap.entries()) {
      const values: number[] = []
      for (let i = 0; i < times.length; i++) {
        const deltas = poses[i][canonicalName] ?? []
        const q = this.computeBoneQuat(actualName, deltas) ?? new THREE.Quaternion()
        values.push(q.x, q.y, q.z, q.w)
      }
      tracks.push(new THREE.QuaternionKeyframeTrack(`${actualName}.quaternion`, times, values))
    }

    return new THREE.AnimationClip(name, duration, tracks)
  }

  private relaxedArmsBase(): KeyframePose {
    return {
      Humano_L_Upperarm: [{ axis: [0, 0, 1], angle: -0.52 }, { axis: [1, 0, 0], angle: 0.06 }],
      Humano_R_Upperarm: [{ axis: [0, 0, 1], angle: 0.52 }, { axis: [1, 0, 0], angle: 0.06 }],
      Humano_L_Forearm: [{ axis: [1, 0, 0], angle: -0.18 }],
      Humano_R_Forearm: [{ axis: [1, 0, 0], angle: -0.18 }],
    }
  }

  private mergePose(base: KeyframePose, override: KeyframePose): KeyframePose {
    return { ...base, ...override }
  }

  private buildIdleClip(name: string, duration: number, amp: number): THREE.AnimationClip {
    const steps = 16
    const times: number[] = []
    const poses: KeyframePose[] = []

    for (let k = 0; k <= steps; k++) {
      const frac = k / steps
      const phase = (k % steps) * ((Math.PI * 2) / steps)
      const breath = Math.sin(2 * phase)
      const upperBreath = Math.sin(2 * phase - 0.25)
      const clavicleBreath = Math.sin(2 * phase - 0.15)
      const sway = Math.sin(phase)
      const swayCos = Math.cos(phase)
      const headYaw = Math.sin(phase + 0.55)
      const headPitch = Math.sin(phase * 2 + 0.4)
      const headTilt = Math.cos(phase + 0.3)

      times.push(Number((frac * duration).toFixed(4)))
      poses.push({
        Humano_Waist: [
          { axis: [0, 0, 1], angle: sway * 0.01 * amp },
          { axis: [0, 1, 0], angle: swayCos * 0.014 * amp },
        ],
        Humano_Spine01: [
          { axis: [1, 0, 0], angle: breath * 0.012 * amp },
          { axis: [0, 1, 0], angle: sway * 0.008 * amp },
        ],
        Humano_Spine02: [{ axis: [1, 0, 0], angle: upperBreath * 0.018 * amp }],
        Humano_L_Clavicle: [{ axis: [0, 0, 1], angle: clavicleBreath * 0.02 * amp }],
        Humano_R_Clavicle: [{ axis: [0, 0, 1], angle: -clavicleBreath * 0.02 * amp }],
        Humano_L_Upperarm: [
          { axis: [0, 0, 1], angle: -0.52 + clavicleBreath * 0.014 * amp },
          { axis: [1, 0, 0], angle: 0.06 + breath * 0.01 * amp },
        ],
        Humano_R_Upperarm: [
          { axis: [0, 0, 1], angle: 0.52 - clavicleBreath * 0.014 * amp },
          { axis: [1, 0, 0], angle: 0.06 + breath * 0.01 * amp },
        ],
        Humano_L_Forearm: [{ axis: [1, 0, 0], angle: -0.18 - upperBreath * 0.012 * amp }],
        Humano_R_Forearm: [{ axis: [1, 0, 0], angle: -0.18 - upperBreath * 0.012 * amp }],
        Humano_NeckTwist01: [
          { axis: [0, 1, 0], angle: headYaw * 0.017 * amp },
          { axis: [1, 0, 0], angle: headPitch * 0.008 * amp },
          { axis: [0, 0, 1], angle: headTilt * 0.007 * amp },
        ],
        Humano_Head: [
          { axis: [0, 1, 0], angle: headYaw * 0.025 * amp },
          { axis: [1, 0, 0], angle: headPitch * 0.012 * amp },
          { axis: [0, 0, 1], angle: headTilt * 0.011 * amp },
        ],
      })
    }

    return this.buildClipFromPoses(name, duration, times, poses)
  }

  private buildAppearClip(): THREE.AnimationClip {
    const base = this.relaxedArmsBase()
    const duration = 1.35
    const times = [0, 0.45, 0.95, 1.35]
    const poses: KeyframePose[] = [
      this.mergePose(base, {
        Humano_Spine01: [{ axis: [1, 0, 0], angle: 0.025 }],
        Humano_Spine02: [{ axis: [1, 0, 0], angle: 0.03 }],
        Humano_NeckTwist01: [{ axis: [1, 0, 0], angle: 0.025 }],
        Humano_Head: [{ axis: [1, 0, 0], angle: 0.045 }],
        Humano_L_Clavicle: [{ axis: [0, 0, 1], angle: -0.015 }],
        Humano_R_Clavicle: [{ axis: [0, 0, 1], angle: 0.015 }],
      }),
      this.mergePose(base, {
        Humano_Spine01: [{ axis: [1, 0, 0], angle: 0.006 }],
        Humano_Spine02: [{ axis: [1, 0, 0], angle: -0.008 }],
        Humano_NeckTwist01: [{ axis: [1, 0, 0], angle: 0.006 }],
        Humano_Head: [{ axis: [1, 0, 0], angle: 0.01 }],
        Humano_L_Clavicle: [{ axis: [0, 0, 1], angle: 0.012 }],
        Humano_R_Clavicle: [{ axis: [0, 0, 1], angle: -0.012 }],
      }),
      this.mergePose(base, {
        Humano_Spine01: [{ axis: [1, 0, 0], angle: -0.004 }],
        Humano_Spine02: [{ axis: [1, 0, 0], angle: -0.004 }],
        Humano_NeckTwist01: [{ axis: [1, 0, 0], angle: -0.004 }],
        Humano_Head: [{ axis: [1, 0, 0], angle: -0.006 }],
      }),
      base,
    ]
    return this.buildClipFromPoses('Appear', duration, times, poses)
  }

  private buildWaveClip(): THREE.AnimationClip {
    const base = this.relaxedArmsBase()
    const duration = 2.4
    const times = [0, 0.4, 0.75, 1.1, 1.45, 1.8, 2.4]
    const raisedRightArm: KeyframePose = {
      Humano_R_Clavicle: [{ axis: [0, 0, 1], angle: -0.15 }],
      Humano_R_Upperarm: [{ axis: [0, 0, 1], angle: -0.95 }, { axis: [1, 0, 0], angle: -0.35 }],
      Humano_L_Upperarm: [{ axis: [0, 0, 1], angle: -0.52 }, { axis: [1, 0, 0], angle: 0.05 }],
      Humano_L_Forearm: [{ axis: [1, 0, 0], angle: -0.2 }],
      Humano_Spine02: [{ axis: [0, 0, 1], angle: 0.04 }],
    }
    const poses: KeyframePose[] = [
      base,
      this.mergePose(raisedRightArm, {
        Humano_R_Forearm: [{ axis: [0, 0, 1], angle: -0.95 }, { axis: [1, 0, 0], angle: -0.3 }],
        Humano_R_Hand: [{ axis: [0, 0, 1], angle: -0.25 }],
        Humano_Head: [{ axis: [0, 0, 1], angle: 0.08 }, { axis: [0, 1, 0], angle: 0.06 }],
      }),
      this.mergePose(raisedRightArm, {
        Humano_R_Forearm: [{ axis: [0, 0, 1], angle: -1.3 }, { axis: [1, 0, 0], angle: -0.3 }],
        Humano_R_Hand: [{ axis: [0, 0, 1], angle: 0.25 }],
        Humano_Head: [{ axis: [0, 0, 1], angle: 0.1 }, { axis: [0, 1, 0], angle: 0.08 }],
      }),
      this.mergePose(raisedRightArm, {
        Humano_R_Forearm: [{ axis: [0, 0, 1], angle: -0.85 }, { axis: [1, 0, 0], angle: -0.3 }],
        Humano_R_Hand: [{ axis: [0, 0, 1], angle: -0.25 }],
        Humano_Head: [{ axis: [0, 0, 1], angle: 0.07 }, { axis: [0, 1, 0], angle: 0.04 }],
      }),
      this.mergePose(raisedRightArm, {
        Humano_R_Forearm: [{ axis: [0, 0, 1], angle: -1.3 }, { axis: [1, 0, 0], angle: -0.3 }],
        Humano_R_Hand: [{ axis: [0, 0, 1], angle: 0.25 }],
        Humano_Head: [{ axis: [0, 0, 1], angle: 0.09 }, { axis: [0, 1, 0], angle: 0.06 }],
      }),
      this.mergePose(raisedRightArm, {
        Humano_R_Forearm: [{ axis: [0, 0, 1], angle: -0.95 }, { axis: [1, 0, 0], angle: -0.3 }],
        Humano_R_Hand: [{ axis: [0, 0, 1], angle: -0.15 }],
        Humano_Head: [{ axis: [0, 0, 1], angle: 0.05 }],
      }),
      base,
    ]
    return this.buildClipFromPoses('Wave', duration, times, poses)
  }

  private buildTalkingClip(): THREE.AnimationClip {
    const duration = 5.6
    const times = [0, 0.9, 1.8, 2.8, 3.8, 4.7, 5.6]
    const poses: KeyframePose[] = [
      {
        Humano_L_Upperarm: [{ axis: [0, 0, 1], angle: -0.45 }, { axis: [1, 0, 0], angle: -0.2 }],
        Humano_R_Upperarm: [{ axis: [0, 0, 1], angle: 0.45 }, { axis: [1, 0, 0], angle: -0.22 }],
        Humano_L_Forearm: [{ axis: [1, 0, 0], angle: -0.75 }, { axis: [0, 1, 0], angle: -0.2 }],
        Humano_R_Forearm: [{ axis: [1, 0, 0], angle: -0.8 }, { axis: [0, 1, 0], angle: 0.2 }],
        Humano_Spine01: [{ axis: [0, 1, 0], angle: 0.03 }],
        Humano_Spine02: [{ axis: [1, 0, 0], angle: -0.02 }],
        Humano_Head: [{ axis: [1, 0, 0], angle: -0.03 }, { axis: [0, 1, 0], angle: 0.04 }],
      },
      {
        Humano_L_Upperarm: [{ axis: [0, 0, 1], angle: -0.35 }, { axis: [1, 0, 0], angle: -0.32 }],
        Humano_R_Upperarm: [{ axis: [0, 0, 1], angle: 0.5 }, { axis: [1, 0, 0], angle: -0.12 }],
        Humano_L_Forearm: [{ axis: [1, 0, 0], angle: -1.0 }, { axis: [0, 1, 0], angle: -0.32 }],
        Humano_R_Forearm: [{ axis: [1, 0, 0], angle: -0.55 }, { axis: [0, 1, 0], angle: 0.1 }],
        Humano_L_Hand: [{ axis: [0, 1, 0], angle: -0.2 }],
        Humano_Spine01: [{ axis: [0, 1, 0], angle: -0.04 }],
        Humano_Spine02: [{ axis: [1, 0, 0], angle: 0.02 }],
        Humano_Head: [{ axis: [1, 0, 0], angle: 0.04 }, { axis: [0, 1, 0], angle: -0.07 }],
      },
      {
        Humano_L_Upperarm: [{ axis: [0, 0, 1], angle: -0.45 }, { axis: [1, 0, 0], angle: -0.18 }],
        Humano_R_Upperarm: [{ axis: [0, 0, 1], angle: 0.36 }, { axis: [1, 0, 0], angle: -0.34 }],
        Humano_L_Forearm: [{ axis: [1, 0, 0], angle: -0.62 }, { axis: [0, 1, 0], angle: -0.15 }],
        Humano_R_Forearm: [{ axis: [1, 0, 0], angle: -0.98 }, { axis: [0, 1, 0], angle: 0.35 }],
        Humano_R_Hand: [{ axis: [0, 1, 0], angle: 0.22 }],
        Humano_Spine01: [{ axis: [0, 1, 0], angle: 0.05 }],
        Humano_Spine02: [{ axis: [1, 0, 0], angle: -0.025 }],
        Humano_Head: [{ axis: [1, 0, 0], angle: -0.04 }, { axis: [0, 1, 0], angle: 0.08 }, { axis: [0, 0, 1], angle: 0.04 }],
      },
      {
        // Both hands open presenting the invitation
        Humano_L_Upperarm: [{ axis: [0, 0, 1], angle: -0.32 }, { axis: [1, 0, 0], angle: -0.28 }],
        Humano_R_Upperarm: [{ axis: [0, 0, 1], angle: 0.32 }, { axis: [1, 0, 0], angle: -0.28 }],
        Humano_L_Forearm: [{ axis: [1, 0, 0], angle: -0.9 }, { axis: [0, 1, 0], angle: 0.22 }],
        Humano_R_Forearm: [{ axis: [1, 0, 0], angle: -0.9 }, { axis: [0, 1, 0], angle: -0.22 }],
        Humano_Spine01: [{ axis: [0, 1, 0], angle: 0.0 }],
        Humano_Spine02: [{ axis: [1, 0, 0], angle: 0.02 }],
        Humano_Head: [{ axis: [1, 0, 0], angle: 0.02 }, { axis: [0, 1, 0], angle: 0.0 }],
      },
      {
        Humano_L_Upperarm: [{ axis: [0, 0, 1], angle: -0.48 }, { axis: [1, 0, 0], angle: -0.15 }],
        Humano_R_Upperarm: [{ axis: [0, 0, 1], angle: 0.42 }, { axis: [1, 0, 0], angle: -0.28 }],
        Humano_L_Forearm: [{ axis: [1, 0, 0], angle: -0.68 }],
        Humano_R_Forearm: [{ axis: [1, 0, 0], angle: -0.92 }, { axis: [0, 1, 0], angle: 0.25 }],
        Humano_Spine01: [{ axis: [0, 1, 0], angle: -0.03 }],
        Humano_Spine02: [{ axis: [1, 0, 0], angle: -0.02 }],
        Humano_Head: [{ axis: [1, 0, 0], angle: -0.05 }, { axis: [0, 1, 0], angle: -0.05 }, { axis: [0, 0, 1], angle: -0.04 }],
      },
      {
        Humano_L_Upperarm: [{ axis: [0, 0, 1], angle: -0.38 }, { axis: [1, 0, 0], angle: -0.26 }],
        Humano_R_Upperarm: [{ axis: [0, 0, 1], angle: 0.46 }, { axis: [1, 0, 0], angle: -0.18 }],
        Humano_L_Forearm: [{ axis: [1, 0, 0], angle: -0.88 }, { axis: [0, 1, 0], angle: -0.2 }],
        Humano_R_Forearm: [{ axis: [1, 0, 0], angle: -0.68 }],
        Humano_Spine01: [{ axis: [0, 1, 0], angle: 0.02 }],
        Humano_Spine02: [{ axis: [1, 0, 0], angle: 0.015 }],
        Humano_Head: [{ axis: [1, 0, 0], angle: 0.03 }, { axis: [0, 1, 0], angle: 0.05 }],
      },
      {
        Humano_L_Upperarm: [{ axis: [0, 0, 1], angle: -0.45 }, { axis: [1, 0, 0], angle: -0.2 }],
        Humano_R_Upperarm: [{ axis: [0, 0, 1], angle: 0.45 }, { axis: [1, 0, 0], angle: -0.22 }],
        Humano_L_Forearm: [{ axis: [1, 0, 0], angle: -0.75 }, { axis: [0, 1, 0], angle: -0.2 }],
        Humano_R_Forearm: [{ axis: [1, 0, 0], angle: -0.8 }, { axis: [0, 1, 0], angle: 0.2 }],
        Humano_Spine01: [{ axis: [0, 1, 0], angle: 0.03 }],
        Humano_Spine02: [{ axis: [1, 0, 0], angle: -0.02 }],
        Humano_Head: [{ axis: [1, 0, 0], angle: -0.03 }, { axis: [0, 1, 0], angle: 0.04 }],
      },
    ]
    return this.buildClipFromPoses('Talking', duration, times, poses)
  }

  private buildCelebrateClip(): THREE.AnimationClip {
    const base = this.relaxedArmsBase()
    const duration = 2.6
    const times = [0, 0.5, 1.1, 1.8, 2.6]
    const victoryPose: KeyframePose = {
      Humano_L_Clavicle: [{ axis: [0, 0, 1], angle: 0.16 }],
      Humano_R_Clavicle: [{ axis: [0, 0, 1], angle: -0.16 }],
      Humano_L_Upperarm: [{ axis: [0, 0, 1], angle: 0.95 }, { axis: [1, 0, 0], angle: -0.35 }],
      Humano_R_Upperarm: [{ axis: [0, 0, 1], angle: -0.95 }, { axis: [1, 0, 0], angle: -0.35 }],
      Humano_L_Forearm: [{ axis: [0, 0, 1], angle: 0.45 }, { axis: [1, 0, 0], angle: -0.35 }],
      Humano_R_Forearm: [{ axis: [0, 0, 1], angle: -0.45 }, { axis: [1, 0, 0], angle: -0.35 }],
      Humano_Spine02: [{ axis: [1, 0, 0], angle: -0.05 }],
      Humano_Head: [{ axis: [1, 0, 0], angle: -0.1 }],
    }
    const poses: KeyframePose[] = [
      base,
      victoryPose,
      this.mergePose(victoryPose, {
        Humano_L_Upperarm: [{ axis: [0, 0, 1], angle: 1.05 }, { axis: [1, 0, 0], angle: -0.25 }],
        Humano_R_Upperarm: [{ axis: [0, 0, 1], angle: -1.05 }, { axis: [1, 0, 0], angle: -0.25 }],
        Humano_Head: [{ axis: [1, 0, 0], angle: -0.14 }, { axis: [0, 1, 0], angle: 0.06 }],
      }),
      this.mergePose(victoryPose, {
        Humano_Head: [{ axis: [1, 0, 0], angle: -0.08 }, { axis: [0, 1, 0], angle: -0.05 }],
      }),
      base,
    ]
    return this.buildClipFromPoses('Celebrate', duration, times, poses)
  }
}
