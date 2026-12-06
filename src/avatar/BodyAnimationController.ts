import * as THREE from 'three'

export type BodyAnimationState =
  | 'Idle'
  | 'Appear'
  | 'Bow'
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
  Humano_L_Thigh: ['Humano_L_Thigh', 'Hrig_LeftUpLeg'],
  Humano_R_Thigh: ['Humano_R_Thigh', 'Hrig_RightUpLeg'],
  Humano_L_Calf: ['Humano_L_Calf', 'Hrig_LeftLeg'],
  Humano_R_Calf: ['Humano_R_Calf', 'Hrig_RightLeg'],
  Humano_L_Foot: ['Humano_L_Foot', 'Hrig_LeftFoot'],
  Humano_R_Foot: ['Humano_R_Foot', 'Hrig_RightFoot'],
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
  Humano_L_Thumb1: ['Humano_L_Thumb1', 'Hrig_LeftHandThumb1'],
  Humano_L_Thumb2: ['Humano_L_Thumb2', 'Hrig_LeftHandThumb2'],
  Humano_L_Index1: ['Humano_L_Index1', 'Hrig_LeftHandIndex1'],
  Humano_L_Index2: ['Humano_L_Index2', 'Hrig_LeftHandIndex2'],
  Humano_L_Index3: ['Humano_L_Index3', 'Hrig_LeftHandIndex3'],
  Humano_L_Mid1: ['Humano_L_Mid1', 'Hrig_LeftHandMiddle1'],
  Humano_L_Mid2: ['Humano_L_Mid2', 'Hrig_LeftHandMiddle2'],
  Humano_L_Mid3: ['Humano_L_Mid3', 'Hrig_LeftHandMiddle3'],
  Humano_L_Ring1: ['Humano_L_Ring1', 'Hrig_LeftHandRing1'],
  Humano_L_Ring2: ['Humano_L_Ring2', 'Hrig_LeftHandRing2'],
  Humano_L_Ring3: ['Humano_L_Ring3', 'Hrig_LeftHandRing3'],
  Humano_L_Pinky1: ['Humano_L_Pinky1', 'Hrig_LeftHandPinky1'],
  Humano_L_Pinky2: ['Humano_L_Pinky2', 'Hrig_LeftHandPinky2'],
  Humano_L_Pinky3: ['Humano_L_Pinky3', 'Hrig_LeftHandPinky3'],
  Humano_R_Thumb1: ['Humano_R_Thumb1', 'Hrig_RightHandThumb1'],
  Humano_R_Thumb2: ['Humano_R_Thumb2', 'Hrig_RightHandThumb2'],
  Humano_R_Index1: ['Humano_R_Index1', 'Hrig_RightHandIndex1'],
  Humano_R_Index2: ['Humano_R_Index2', 'Hrig_RightHandIndex2'],
  Humano_R_Index3: ['Humano_R_Index3', 'Hrig_RightHandIndex3'],
  Humano_R_Mid1: ['Humano_R_Mid1', 'Hrig_RightHandMiddle1'],
  Humano_R_Mid2: ['Humano_R_Mid2', 'Hrig_RightHandMiddle2'],
  Humano_R_Mid3: ['Humano_R_Mid3', 'Hrig_RightHandMiddle3'],
  Humano_R_Ring1: ['Humano_R_Ring1', 'Hrig_RightHandRing1'],
  Humano_R_Ring2: ['Humano_R_Ring2', 'Hrig_RightHandRing2'],
  Humano_R_Ring3: ['Humano_R_Ring3', 'Hrig_RightHandRing3'],
  Humano_R_Pinky1: ['Humano_R_Pinky1', 'Hrig_RightHandPinky1'],
  Humano_R_Pinky2: ['Humano_R_Pinky2', 'Hrig_RightHandPinky2'],
  Humano_R_Pinky3: ['Humano_R_Pinky3', 'Hrig_RightHandPinky3'],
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
  private isTPoseRig = false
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
    this.isTPoseRig = this.boneRestLocal.has('Hrig_Hips')

    const clips: Record<BodyAnimationState, THREE.AnimationClip> = {
      Idle: this.buildIdleClip('Idle', 6.0, 1.0),
      Appear: this.buildAppearClip(),
      Bow: this.buildBowClip(),
      Wave: this.buildWaveClip(),
      Talking: this.buildTalkingClip(),
      Celebrate: this.buildCelebrateClip(),
      FinalIdle: this.buildIdleClip('FinalIdle', 6.4, 0.88),
    }

    for (const [stateName, clip] of Object.entries(clips) as [BodyAnimationState, THREE.AnimationClip][]) {
      const action = this.mixer.clipAction(clip)
      if (stateName === 'Appear' || stateName === 'Bow' || stateName === 'Celebrate') {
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
    this.isTPoseRig = false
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
      totalLocalDelta.premultiply(step)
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
    if (this.isTPoseRig) {
      return {
        Humano_L_Upperarm: [{ axis: [0, 0, 1], angle: -1.44 }, { axis: [1, 0, 0], angle: -0.14 }],
        Humano_R_Upperarm: [{ axis: [0, 0, 1], angle: 1.44 }, { axis: [1, 0, 0], angle: -0.14 }],
        Humano_L_Forearm: [{ axis: [0, 1, 0], angle: -0.12 }],
        Humano_R_Forearm: [{ axis: [0, 1, 0], angle: 0.12 }],
        Humano_L_Hand: [{ axis: [0, 0, 1], angle: -0.06 }],
        Humano_R_Hand: [{ axis: [0, 0, 1], angle: 0.06 }],
        Humano_L_Thumb1: [{ axis: [0, 1, 0], angle: 0.18 }, { axis: [0, 0, 1], angle: -0.16 }],
        Humano_L_Thumb2: [{ axis: [0, 0, 1], angle: -0.14 }],
        Humano_L_Index1: [{ axis: [0, 0, 1], angle: -0.22 }],
        Humano_L_Index2: [{ axis: [0, 0, 1], angle: -0.26 }],
        Humano_L_Mid1: [{ axis: [0, 0, 1], angle: -0.28 }],
        Humano_L_Mid2: [{ axis: [0, 0, 1], angle: -0.32 }],
        Humano_L_Ring1: [{ axis: [0, 0, 1], angle: -0.34 }],
        Humano_L_Ring2: [{ axis: [0, 0, 1], angle: -0.36 }],
        Humano_L_Pinky1: [{ axis: [0, 0, 1], angle: -0.38 }],
        Humano_L_Pinky2: [{ axis: [0, 0, 1], angle: -0.38 }],
        Humano_R_Thumb1: [{ axis: [0, 1, 0], angle: -0.18 }, { axis: [0, 0, 1], angle: 0.16 }],
        Humano_R_Thumb2: [{ axis: [0, 0, 1], angle: 0.14 }],
        Humano_R_Index1: [{ axis: [0, 0, 1], angle: 0.22 }],
        Humano_R_Index2: [{ axis: [0, 0, 1], angle: 0.26 }],
        Humano_R_Mid1: [{ axis: [0, 0, 1], angle: 0.28 }],
        Humano_R_Mid2: [{ axis: [0, 0, 1], angle: 0.32 }],
        Humano_R_Ring1: [{ axis: [0, 0, 1], angle: 0.34 }],
        Humano_R_Ring2: [{ axis: [0, 0, 1], angle: 0.36 }],
        Humano_R_Pinky1: [{ axis: [0, 0, 1], angle: 0.38 }],
        Humano_R_Pinky2: [{ axis: [0, 0, 1], angle: 0.38 }],
      }
    }
    return {
      Humano_L_Upperarm: [{ axis: [0, 0, 1], angle: -0.52 }, { axis: [1, 0, 0], angle: 0.06 }],
      Humano_R_Upperarm: [{ axis: [0, 0, 1], angle: 0.52 }, { axis: [1, 0, 0], angle: 0.06 }],
      Humano_L_Forearm: [{ axis: [1, 0, 0], angle: -0.18 }],
      Humano_R_Forearm: [{ axis: [1, 0, 0], angle: -0.18 }],
    }
  }

  private claspedHandsPose(breath = 0, bowPitchOffset = 0): KeyframePose {
    const leftUpperZ = -1.16 + 0.008 * breath
    const rightUpperZ = 1.16 - 0.008 * breath
    const leftUpperPitch = -0.145 - 0.006 * breath
    const rightUpperPitch = 0.015 - 0.006 * breath
    const leftUpperYaw = -0.56
    const rightUpperYaw = 0.54

    const leftElbowBend = 0.94 + 0.014 * breath
    const rightElbowBend = 1.12 + 0.014 * breath

    const leftUpper: BonePoseDelta[] = [
      { axis: [0, 0, 1], angle: leftUpperZ },
      { axis: [1, 0, 0], angle: leftUpperPitch },
      { axis: [0, 1, 0], angle: leftUpperYaw },
    ]
    const rightUpper: BonePoseDelta[] = [
      { axis: [0, 0, 1], angle: rightUpperZ },
      { axis: [1, 0, 0], angle: rightUpperPitch },
      { axis: [0, 1, 0], angle: rightUpperYaw },
    ]
    if (bowPitchOffset !== 0) {
      leftUpper.push({ axis: [1, 0, 0], angle: bowPitchOffset })
      rightUpper.push({ axis: [1, 0, 0], angle: bowPitchOffset })
    }

    return {
      Humano_L_Upperarm: leftUpper,
      Humano_R_Upperarm: rightUpper,
      Humano_L_Forearm: [
        { axis: [0, 1, 0], angle: -leftElbowBend },
        { axis: [1, 0, 0], angle: 0.5 },
      ],
      Humano_R_Forearm: [
        { axis: [0, 1, 0], angle: rightElbowBend },
        { axis: [1, 0, 0], angle: 0.44 },
      ],
      Humano_L_Hand: [{ axis: [0, 0, 1], angle: -0.14 }, { axis: [0, 1, 0], angle: -0.22 }],
      Humano_R_Hand: [{ axis: [0, 0, 1], angle: 0.28 }],
      Humano_L_Thumb1: [{ axis: [0, 1, 0], angle: 0.5 }, { axis: [0, 0, 1], angle: 0.3 }],
      Humano_L_Thumb2: [{ axis: [0, 0, 1], angle: -0.1 }],
      Humano_L_Index1: [{ axis: [0, 0, 1], angle: -0.46 }, { axis: [0, 1, 0], angle: 0.04 }],
      Humano_L_Index2: [{ axis: [0, 0, 1], angle: -0.52 }],
      Humano_L_Index3: [{ axis: [0, 0, 1], angle: -0.32 }],
      Humano_L_Mid1: [{ axis: [0, 0, 1], angle: -0.54 }, { axis: [0, 1, 0], angle: 0.0 }],
      Humano_L_Mid2: [{ axis: [0, 0, 1], angle: -0.58 }],
      Humano_L_Mid3: [{ axis: [0, 0, 1], angle: -0.36 }],
      Humano_L_Ring1: [{ axis: [0, 0, 1], angle: -0.56 }, { axis: [0, 1, 0], angle: -0.06 }],
      Humano_L_Ring2: [{ axis: [0, 0, 1], angle: -0.6 }],
      Humano_L_Ring3: [{ axis: [0, 0, 1], angle: -0.36 }],
      Humano_L_Pinky1: [{ axis: [0, 0, 1], angle: -0.58 }, { axis: [0, 1, 0], angle: -0.12 }],
      Humano_L_Pinky2: [{ axis: [0, 0, 1], angle: -0.62 }],
      Humano_L_Pinky3: [{ axis: [0, 0, 1], angle: -0.38 }],
      Humano_R_Thumb1: [{ axis: [0, 1, 0], angle: -0.58 }, { axis: [0, 0, 1], angle: -0.18 }],
      Humano_R_Thumb2: [{ axis: [0, 0, 1], angle: 0.32 }],
      Humano_R_Index1: [{ axis: [0, 0, 1], angle: 0.44 }, { axis: [0, 1, 0], angle: -0.1 }],
      Humano_R_Index2: [{ axis: [0, 0, 1], angle: 0.44 }],
      Humano_R_Mid1: [{ axis: [0, 0, 1], angle: 0.44 }, { axis: [0, 1, 0], angle: -0.02 }],
      Humano_R_Mid2: [{ axis: [0, 0, 1], angle: 0.44 }],
      Humano_R_Ring1: [{ axis: [0, 0, 1], angle: 0.44 }, { axis: [0, 1, 0], angle: 0.08 }],
      Humano_R_Ring2: [{ axis: [0, 0, 1], angle: 0.44 }],
      Humano_R_Pinky1: [{ axis: [0, 0, 1], angle: 0.44 }, { axis: [0, 1, 0], angle: 0.16 }],
      Humano_R_Pinky2: [{ axis: [0, 0, 1], angle: 0.44 }],
    }
  }

  private mergePose(base: KeyframePose, override: KeyframePose): KeyframePose {
    return { ...base, ...override }
  }

  private buildIdleClip(name: string, duration: number, amp: number): THREE.AnimationClip {
    const base = this.relaxedArmsBase()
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
      poses.push(
        this.mergePose(base, {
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
          Humano_L_Upperarm: this.isTPoseRig
            ? [
                { axis: [0, 0, 1], angle: -1.44 + clavicleBreath * 0.012 * amp },
                { axis: [1, 0, 0], angle: -0.14 - breath * 0.01 * amp },
              ]
            : [
                { axis: [0, 0, 1], angle: -0.52 + clavicleBreath * 0.014 * amp },
                { axis: [1, 0, 0], angle: 0.06 + breath * 0.01 * amp },
              ],
          Humano_R_Upperarm: this.isTPoseRig
            ? [
                { axis: [0, 0, 1], angle: 1.44 - clavicleBreath * 0.012 * amp },
                { axis: [1, 0, 0], angle: -0.14 - breath * 0.01 * amp },
              ]
            : [
                { axis: [0, 0, 1], angle: 0.52 - clavicleBreath * 0.014 * amp },
                { axis: [1, 0, 0], angle: 0.06 + breath * 0.01 * amp },
              ],
          Humano_L_Forearm: this.isTPoseRig
            ? [{ axis: [0, 1, 0], angle: -0.12 - upperBreath * 0.012 * amp }]
            : [{ axis: [1, 0, 0], angle: -0.18 - upperBreath * 0.012 * amp }],
          Humano_R_Forearm: this.isTPoseRig
            ? [{ axis: [0, 1, 0], angle: 0.12 + upperBreath * 0.012 * amp }]
            : [{ axis: [1, 0, 0], angle: -0.18 - upperBreath * 0.012 * amp }],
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
        }),
      )
    }

    return this.buildClipFromPoses(name, duration, times, poses)
  }

  private buildAppearClip(): THREE.AnimationClip {
    const base = this.relaxedArmsBase()
    const duration = 1.0
    const times = [0, 1.0]
    const poses: KeyframePose[] = [base, base]
    return this.buildClipFromPoses('Appear', duration, times, poses)
  }

  private buildBowClip(clipName = 'Bow', startClasped = false): THREE.AnimationClip {
    const base = this.relaxedArmsBase()
    const duration = 3.0
    const steps = 45
    const times: number[] = []
    const poses: KeyframePose[] = []
    const claspFactors: number[] = []

    const smootherstep = (t: number): number => {
      const c = Math.max(0, Math.min(1, t))
      return c * c * c * (c * (c * 6 - 15) + 10)
    }

    for (let k = 0; k <= steps; k++) {
      const time = (k / steps) * duration
      times.push(Number(time.toFixed(4)))

      // If starting from relaxed sides (GREETING), SLERP smoothly into clasped hands over 0..1.05s.
      // If starting after Talking (CELEBRATING), keep hands clasped throughout.
      claspFactors.push(startClasped ? 1 : smootherstep(time / 1.05))

      // 0.15-1.15s: head leads into gentle bow, upper body bends ~24 deg forward
      // 1.15-2.00s: hold respectful greeting pose (0.85s)
      // 2.00-2.95s: upper body rises, head restores last -> upright clasped pose
      let bodyFactor = 0
      let headFactor = 0

      if (time >= 0.15 && time < 1.15) {
        headFactor = smootherstep((time - 0.15) / 0.85)
        bodyFactor = smootherstep((time - 0.22) / 0.93)
      } else if (time >= 1.15 && time < 2.0) {
        headFactor = 1
        bodyFactor = 1
      } else if (time >= 2.0 && time < 2.95) {
        bodyFactor = 1 - smootherstep((time - 2.0) / 0.88)
        headFactor = 1 - smootherstep((time - 2.08) / 0.87)
      }

      // ~24 deg upper-body bow (Spine01 + Spine02), lower body & legs stationary
      const spine1Pitch = 0.24 * bodyFactor
      const spine2Pitch = 0.18 * bodyFactor
      // Chin gently lowers toward chest
      const neckPitch = 0.09 * headFactor
      const headPitch = 0.13 * headFactor
      // Counter-pitch clasped arms slightly as torso bends so hands stay cleanly in front of waist
      const bowArmPitchOffset = -0.24 * bodyFactor

      const armOverride: KeyframePose = this.isTPoseRig
        ? this.claspedHandsPose(0, bowArmPitchOffset)
        : {
            Humano_L_Upperarm: [
              { axis: [0, 0, 1], angle: -0.52 },
              { axis: [1, 0, 0], angle: -0.14 - 0.12 * bodyFactor },
            ],
            Humano_R_Upperarm: [
              { axis: [0, 0, 1], angle: 0.52 },
              { axis: [1, 0, 0], angle: -0.14 - 0.12 * bodyFactor },
            ],
            Humano_L_Forearm: [
              { axis: [1, 0, 0], angle: -0.18 - 0.24 * bodyFactor },
              { axis: [0, 0, 1], angle: -0.08 * bodyFactor },
            ],
            Humano_R_Forearm: [
              { axis: [1, 0, 0], angle: -0.18 - 0.24 * bodyFactor },
              { axis: [0, 0, 1], angle: 0.08 * bodyFactor },
            ],
          }

      poses.push(
        this.mergePose(base, {
          ...armOverride,
          Humano_Spine01: [{ axis: [1, 0, 0], angle: spine1Pitch }],
          Humano_Spine02: [{ axis: [1, 0, 0], angle: spine2Pitch }],
          Humano_NeckTwist01: [{ axis: [1, 0, 0], angle: neckPitch }],
          Humano_Head: [{ axis: [1, 0, 0], angle: headPitch }],
          Humano_L_Clavicle: [{ axis: [0, 0, 1], angle: -0.03 * bodyFactor }],
          Humano_R_Clavicle: [{ axis: [0, 0, 1], angle: 0.03 * bodyFactor }],
        }),
      )
    }

    const clip = this.buildClipFromPoses(clipName, duration, times, poses)
    if (!this.isTPoseRig || startClasped) {
      return clip
    }

    // SLERP arm/hand/finger tracks from relaxedArmsBase() -> claspedHandsPose() over 0..1.05s
    const claspedBoneSet = new Set(Object.keys(this.claspedHandsPose(0, 0)))
    const relaxedTrackQuats = new Map<string, THREE.Quaternion>()
    for (const canonicalName of claspedBoneSet) {
      const actualName =
        this.resolvedBoneNames.get(canonicalName) ??
        (this.boneRestLocal.has(canonicalName) ? canonicalName : undefined)
      if (!actualName) continue
      const qRelaxed = this.computeBoneQuat(actualName, base[canonicalName] ?? [])
      if (qRelaxed) {
        relaxedTrackQuats.set(`${actualName}.quaternion`, qRelaxed)
      }
    }

    const qTmp = new THREE.Quaternion()
    for (const track of clip.tracks) {
      const qRelaxed = relaxedTrackQuats.get(track.name)
      if (!qRelaxed) continue
      for (let i = 0; i < times.length; i++) {
        const f = claspFactors[i]
        if (f >= 1) continue
        const off = i * 4
        qTmp.set(track.values[off], track.values[off + 1], track.values[off + 2], track.values[off + 3])
        const qBlended = qRelaxed.clone().slerp(qTmp, f)
        track.values[off] = qBlended.x
        track.values[off + 1] = qBlended.y
        track.values[off + 2] = qBlended.z
        track.values[off + 3] = qBlended.w
      }
    }
    return clip
  }

  private buildWaveClip(): THREE.AnimationClip {
    const base = this.relaxedArmsBase()
    const duration = 2.4
    const times = [0, 0.4, 0.75, 1.1, 1.45, 1.8, 2.4]
    const raisedRightArm: KeyframePose = {
      Humano_R_Clavicle: [{ axis: [0, 0, 1], angle: -0.15 }],
      Humano_R_Upperarm: [{ axis: [0, 0, 1], angle: -0.95 }, { axis: [1, 0, 0], angle: -0.35 }],
      Humano_L_Upperarm: this.isTPoseRig
        ? [{ axis: [0, 0, 1], angle: -1.42 }, { axis: [1, 0, 0], angle: -0.12 }]
        : [{ axis: [0, 0, 1], angle: -0.52 }, { axis: [1, 0, 0], angle: 0.05 }],
      Humano_L_Forearm: this.isTPoseRig
        ? [{ axis: [0, 1, 0], angle: -0.14 }]
        : [{ axis: [1, 0, 0], angle: -0.2 }],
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
    const base = this.relaxedArmsBase()
    if (this.isTPoseRig) {
      const duration = 11.0
      const steps = 64
      const times: number[] = []
      const poses: KeyframePose[] = []

      for (let k = 0; k <= steps; k++) {
        const frac = k / steps
        const phase = (k % steps) * ((Math.PI * 2) / steps)

        const sway = Math.sin(phase) * 0.65
        const breath = Math.sin(phase) * 0.6

        times.push(Number((frac * duration).toFixed(4)))
        poses.push(
          this.mergePose(base, {
            ...this.claspedHandsPose(breath),
            Humano_Waist: [{ axis: [0, 1, 0], angle: sway * 0.01 }],
            Humano_Spine01: [
              { axis: [0, 1, 0], angle: sway * 0.016 },
              { axis: [1, 0, 0], angle: breath * 0.007 },
            ],
            Humano_Spine02: [{ axis: [1, 0, 0], angle: -0.008 + breath * 0.009 }],
            Humano_L_Clavicle: [{ axis: [0, 0, 1], angle: 0.007 * breath }],
            Humano_R_Clavicle: [{ axis: [0, 0, 1], angle: -0.007 * breath }],
            Humano_NeckTwist01: [
              { axis: [0, 1, 0], angle: Math.sin(phase + 0.35) * 0.018 },
              { axis: [1, 0, 0], angle: Math.sin(phase * 2 + 0.2) * 0.01 },
            ],
            Humano_Head: [
              { axis: [0, 1, 0], angle: Math.sin(phase + 0.5) * 0.028 },
              { axis: [1, 0, 0], angle: Math.sin(phase * 2 + 0.3) * 0.016 },
              { axis: [0, 0, 1], angle: Math.cos(phase + 0.2) * 0.014 },
            ],
          }),
        )
      }

      return this.buildClipFromPoses('Talking', duration, times, poses)
    }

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
    const duration = 1.3
    const steps = 16
    const times: number[] = []
    const poses: KeyframePose[] = []

    for (let k = 0; k <= steps; k++) {
      const frac = k / steps
      times.push(Number((frac * duration).toFixed(4)))
      const gentleNod = Math.sin(frac * Math.PI) * 0.025
      poses.push(
        this.mergePose(base, {
          ...(this.isTPoseRig ? this.claspedHandsPose(0, 0) : {}),
          Humano_Spine02: [{ axis: [1, 0, 0], angle: gentleNod * 0.5 }],
          Humano_Head: [{ axis: [1, 0, 0], angle: gentleNod }],
        }),
      )
    }

    return this.buildClipFromPoses('Celebrate', duration, times, poses)
  }
}
