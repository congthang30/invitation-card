export type ExperienceState =
  | 'LOADING'
  | 'SCANNING'
  | 'TARGET_FOUND'
  | 'APPEARING'
  | 'GREETING'
  | 'SPEAKING'
  | 'CELEBRATING'
  | 'FIREWORKS'
  | 'INVITATION_DISPLAY'
  | 'COMPLETED'
  | 'TRACKING_LOST'
  | 'PAUSED'
  | 'ERROR'

export type StateChangeListener = (
  nextState: ExperienceState,
  prevState: ExperienceState,
) => void

const INTERRUPT_STATES = new Set<ExperienceState>([
  'TRACKING_LOST',
  'PAUSED',
  'ERROR',
])

const ALLOWED_TRANSITIONS: Record<ExperienceState, ReadonlySet<ExperienceState>> = {
  LOADING: new Set(['SCANNING', 'ERROR']),
  SCANNING: new Set(['TARGET_FOUND', 'APPEARING', 'PAUSED', 'ERROR']),
  TARGET_FOUND: new Set(['APPEARING', 'TRACKING_LOST', 'PAUSED', 'ERROR']),
  APPEARING: new Set(['GREETING', 'TRACKING_LOST', 'PAUSED', 'ERROR']),
  GREETING: new Set(['SPEAKING', 'TRACKING_LOST', 'PAUSED', 'ERROR']),
  SPEAKING: new Set(['CELEBRATING', 'TRACKING_LOST', 'PAUSED', 'ERROR']),
  CELEBRATING: new Set(['FIREWORKS', 'TRACKING_LOST', 'PAUSED', 'ERROR']),
  FIREWORKS: new Set(['INVITATION_DISPLAY', 'TRACKING_LOST', 'PAUSED', 'ERROR']),
  INVITATION_DISPLAY: new Set(['COMPLETED', 'APPEARING', 'TRACKING_LOST', 'PAUSED', 'ERROR']),
  COMPLETED: new Set(['APPEARING', 'SCANNING', 'TRACKING_LOST', 'PAUSED', 'ERROR']),
  TRACKING_LOST: new Set([
    'SCANNING',
    'TARGET_FOUND',
    'APPEARING',
    'GREETING',
    'SPEAKING',
    'CELEBRATING',
    'FIREWORKS',
    'INVITATION_DISPLAY',
    'COMPLETED',
    'PAUSED',
    'ERROR',
  ]),
  PAUSED: new Set([
    'SCANNING',
    'TARGET_FOUND',
    'APPEARING',
    'GREETING',
    'SPEAKING',
    'CELEBRATING',
    'FIREWORKS',
    'INVITATION_DISPLAY',
    'COMPLETED',
    'TRACKING_LOST',
    'ERROR',
  ]),
  ERROR: new Set(['LOADING', 'SCANNING']),
}

/**
 * Finite state machine coordinating the HOLOLAB AR Invitation timeline.
 * Prevents duplicate timelines, multiple firework triggers, and unintended restarts
 * when tracking is temporarily lost or the browser tab loses focus.
 */
export class ExperienceStateMachine {
  private state: ExperienceState = 'LOADING'
  private stateElapsedSec = 0
  private pausedFromState: ExperienceState | null = null
  private trackingLostFromState: ExperienceState | null = null
  private fireworksTriggeredInRun = false
  private errorMessage: string | null = null
  private readonly listeners = new Set<StateChangeListener>()

  getState(): ExperienceState {
    return this.state
  }

  getStateElapsedSec(): number {
    return this.stateElapsedSec
  }

  getErrorMessage(): string | null {
    return this.errorMessage
  }

  hasFireworksTriggeredInRun(): boolean {
    return this.fireworksTriggeredInRun
  }

  isActiveTimelineState(): boolean {
    return !INTERRUPT_STATES.has(this.state) && this.state !== 'LOADING' && this.state !== 'SCANNING'
  }

  onStateChange(listener: StateChangeListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  advanceTime(dtSec: number): void {
    if (this.state !== 'PAUSED' && this.state !== 'TRACKING_LOST' && this.state !== 'ERROR') {
      this.stateElapsedSec += Math.max(0, dtSec)
    }
  }

  transition(next: ExperienceState): boolean {
    if (next === this.state) {
      return false
    }
    const allowed = ALLOWED_TRANSITIONS[this.state]
    if (!allowed.has(next)) {
      return false
    }
    if (next === 'FIREWORKS') {
      if (this.fireworksTriggeredInRun) {
        return false
      }
      this.fireworksTriggeredInRun = true
    }

    const prev = this.state
    this.state = next
    if (!INTERRUPT_STATES.has(next)) {
      this.stateElapsedSec = 0
    }
    this.emit(next, prev)
    return true
  }

  markTargetFound(): boolean {
    if (this.state === 'SCANNING') {
      return this.transition('TARGET_FOUND')
    }
    if (this.state === 'TRACKING_LOST') {
      const resumeTo = this.trackingLostFromState ?? 'APPEARING'
      this.trackingLostFromState = null
      const prev = this.state
      this.state = resumeTo
      this.emit(resumeTo, prev)
      return true
    }
    return false
  }

  markTrackingLost(): boolean {
    if (
      this.state === 'LOADING' ||
      this.state === 'SCANNING' ||
      this.state === 'TRACKING_LOST' ||
      this.state === 'ERROR'
    ) {
      return false
    }
    if (this.state === 'PAUSED') {
      // Remember that tracking was also lost while paused
      if (!this.trackingLostFromState && this.pausedFromState && this.pausedFromState !== 'SCANNING') {
        this.trackingLostFromState = this.pausedFromState
      }
      return false
    }
    this.trackingLostFromState = this.state
    const prev = this.state
    this.state = 'TRACKING_LOST'
    this.emit('TRACKING_LOST', prev)
    return true
  }

  pause(): boolean {
    if (this.state === 'PAUSED' || this.state === 'LOADING' || this.state === 'ERROR') {
      return false
    }
    this.pausedFromState = this.state
    const prev = this.state
    this.state = 'PAUSED'
    this.emit('PAUSED', prev)
    return true
  }

  resume(): boolean {
    if (this.state !== 'PAUSED') {
      return false
    }
    const targetState = this.pausedFromState ?? 'SCANNING'
    this.pausedFromState = null
    const prev = this.state
    this.state = targetState
    this.emit(targetState, prev)
    return true
  }

  fail(message: string): void {
    this.errorMessage = message
    const prev = this.state
    this.state = 'ERROR'
    this.emit('ERROR', prev)
  }

  /**
   * Resets timeline guards and starts a fresh run from APPEARING (when tracked)
   * or SCANNING (when target is not currently visible).
   */
  replay(isTargetVisible: boolean): ExperienceState {
    this.fireworksTriggeredInRun = false
    this.pausedFromState = null
    this.trackingLostFromState = null
    this.errorMessage = null
    const next: ExperienceState = isTargetVisible ? 'APPEARING' : 'SCANNING'
    const prev = this.state
    this.state = next
    this.stateElapsedSec = 0
    this.emit(next, prev)
    return next
  }

  private emit(next: ExperienceState, prev: ExperienceState): void {
    for (const listener of this.listeners) {
      listener(next, prev)
    }
  }
}
