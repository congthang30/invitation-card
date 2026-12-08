import type {
  AnchorOrientationMode,
  InvitationConfig,
  QualityPreset,
} from '../config/InvitationConfig'
import type { ExperienceState } from '../state/ExperienceStateMachine'

export interface InvitationUICallbacks {
  onStartAR: () => void
  onStartPreview: () => void
  onReplay: () => void
  onSkipToOutro: () => void
  onToggleMute: () => void
  onQualityChange: (preset: QualityPreset) => void
  onOrientationToggle: () => void
}

/**
 * Futuristic holographic HUD overlay for HOLOLAB AR Invitation.
 * Keeps the AR viewport unobstructed after speech completes, showing a compact Replay button.
 */
export class InvitationUI {
  private readonly root: HTMLElement
  private readonly callbacks: InvitationUICallbacks

  private startOverlay!: HTMLElement
  private startArBtn!: HTMLButtonElement
  private scanningOverlay!: HTMLElement
  private replayDock!: HTMLElement
  private replayBtn!: HTMLButtonElement
  private errorBanner!: HTMLElement
  private errorMsgEl!: HTMLElement

  constructor(
    container: HTMLElement,
    _config: InvitationConfig,
    callbacks: InvitationUICallbacks,
  ) {
    this.root = container
    this.callbacks = callbacks
    this.render()
    this.bindEvents()
  }

  private render(): void {
    this.root.innerHTML = `
      <div class="holo-hud">
        <section class="holo-overlay holo-start-overlay" data-role="start-overlay">
          <div class="holo-start-actions">
            <button type="button" class="holo-primary-btn" data-role="start-ar-btn" disabled>
              Mở Camera
            </button>
          </div>
        </section>

        <section class="holo-overlay holo-scanning-overlay" data-role="scanning-overlay" hidden>
          <div class="holo-reticle" aria-hidden="true">
            <span class="corner tl"></span>
            <span class="corner tr"></span>
            <span class="corner bl"></span>
            <span class="corner br"></span>
          </div>
        </section>

        <div class="holo-replay-dock" data-role="replay-dock" hidden>
          <button type="button" class="holo-replay-btn" data-role="replay-btn">
            ↻ Replay
          </button>
        </div>

        <div class="holo-error-banner" data-role="error-banner" hidden>
          <span data-role="error-message"></span>
        </div>
      </div>
    `

    this.startOverlay = this.q('[data-role="start-overlay"]')
    this.startArBtn = this.q('[data-role="start-ar-btn"]') as HTMLButtonElement
    this.scanningOverlay = this.q('[data-role="scanning-overlay"]')
    this.replayDock = this.q('[data-role="replay-dock"]')
    this.replayBtn = this.q('[data-role="replay-btn"]') as HTMLButtonElement
    this.errorBanner = this.q('[data-role="error-banner"]')
    this.errorMsgEl = this.q('[data-role="error-message"]')
  }

  private q(selector: string): HTMLElement {
    const el = this.root.querySelector<HTMLElement>(selector)
    if (!el) throw new Error(`Missing UI element: ${selector}`)
    return el
  }

  private bindEvents(): void {
    this.startArBtn.addEventListener('click', () => this.callbacks.onStartAR())
    this.replayBtn.addEventListener('click', () => this.callbacks.onReplay())
  }

  setAssetsReady(ready: boolean, _statusText?: string): void {
    this.startArBtn.disabled = !ready
  }

  hideStartOverlay(): void {
    this.startOverlay.hidden = true
  }

  setQuality(_preset: QualityPreset): void {}

  setOrientation(_mode: AnchorOrientationMode): void {}

  setMuted(_muted: boolean): void {}

  updateState(state: ExperienceState, errorMessage: string | null = null): void {
    this.scanningOverlay.hidden = state !== 'SCANNING' && state !== 'TRACKING_LOST'
    this.replayDock.hidden =
      state !== 'INVITATION_DISPLAY' && state !== 'COMPLETED'

    if (state === 'ERROR' && errorMessage) {
      this.errorBanner.hidden = false
      this.errorMsgEl.textContent = errorMessage
    } else if (state !== 'ERROR') {
      this.errorBanner.hidden = true
    }
  }

  updatePerfStats(_fps: number, _drawCalls: number, _particles: number): void {}

  dispose(): void {
    this.root.innerHTML = ''
  }
}
