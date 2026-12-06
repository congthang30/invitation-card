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
  private readonly config: InvitationConfig
  private readonly callbacks: InvitationUICallbacks

  private startOverlay!: HTMLElement
  private startArBtn!: HTMLButtonElement
  private startPreviewBtn!: HTMLButtonElement
  private loadingTextEl!: HTMLElement
  private scanningOverlay!: HTMLElement
  private trackingLostOverlay!: HTMLElement
  private replayDock!: HTMLElement
  private replayBtn!: HTMLButtonElement
  private skipToOutroBtn!: HTMLButtonElement
  private muteBtn!: HTMLButtonElement
  private qualityBtn!: HTMLButtonElement
  private orientationBtn!: HTMLButtonElement
  private stateBadge!: HTMLElement
  private perfBadge!: HTMLElement
  private errorBanner!: HTMLElement
  private errorMsgEl!: HTMLElement

  private quality: QualityPreset = 'medium'
  private muted = false

  constructor(
    container: HTMLElement,
    config: InvitationConfig,
    callbacks: InvitationUICallbacks,
  ) {
    this.root = container
    this.config = config
    this.callbacks = callbacks
    this.render()
    this.bindEvents()
  }

  private render(): void {
    const c = this.config
    this.root.innerHTML = `
      <div class="holo-hud">
        <header class="holo-topbar">
          <div class="holo-brand-chip">
            <span class="holo-dot"></span>
            <span class="holo-brand-text">${c.brand}</span>
            <span class="holo-state-pill" data-role="state-pill">LOADING</span>
          </div>
          <div class="holo-controls">
            <button type="button" class="holo-icon-btn" data-role="skip-to-outro-btn" title="Tua đến đoạn kết (bước lên & biến mất)" hidden>⏭ Tua cuối</button>
            <button type="button" class="holo-icon-btn" data-role="orientation-btn" title="Chuyển chế độ đặt thiệp">Vuông góc</button>
            <button type="button" class="holo-icon-btn" data-role="quality-btn" title="Chất lượng đồ họa">Med</button>
            <button type="button" class="holo-icon-btn" data-role="mute-btn" aria-label="Bật tắt âm thanh">🔊</button>
          </div>
        </header>

        <div class="holo-perf-pill" data-role="perf-pill" hidden></div>

        <section class="holo-overlay holo-start-overlay" data-role="start-overlay">
          <div class="holo-glass-panel">
            <div class="holo-logo-lockup">
              <svg class="holo-logo-svg" viewBox="0 0 180 38" width="160" height="34" aria-hidden="true">
                <defs>
                  <linearGradient id="hololabGrad" x1="0%" y1="0%" x2="100%" y2="0%">
                    <stop offset="0%" stop-color="#38e8ff" />
                    <stop offset="100%" stop-color="#a569ff" />
                  </linearGradient>
                </defs>
                <polygon points="16,4 28,11 28,25 16,32 4,25 4,11" fill="none" stroke="url(#hololabGrad)" stroke-width="2.2" />
                <circle cx="16" cy="18" r="4.5" fill="url(#hololabGrad)" />
                <text x="40" y="25" fill="url(#hololabGrad)" font-family="system-ui, -apple-system, sans-serif" font-weight="800" font-size="21" letter-spacing="2">HOLOLAB</text>
              </svg>
            </div>
            <h1 class="holo-title">Thiệp Mời AR Tương Tác</h1>
            <p class="holo-subtitle">${c.eventName}</p>
            <p class="holo-hint" data-role="loading-text">Đang chuẩn bị mô hình 3D & âm thanh...</p>
            <div class="holo-start-actions">
              <button type="button" class="holo-primary-btn" data-role="start-ar-btn" disabled>
                Mở Camera Quét Thiệp
              </button>
              <button type="button" class="holo-secondary-btn" data-role="start-preview-btn" disabled>
                Xem trước 3D (Desktop)
              </button>
            </div>
          </div>
        </section>

        <section class="holo-overlay holo-scanning-overlay" data-role="scanning-overlay" hidden>
          <div class="holo-reticle">
            <span class="corner tl"></span>
            <span class="corner tr"></span>
            <span class="corner bl"></span>
            <span class="corner br"></span>
            <div class="holo-scan-beam"></div>
          </div>
          <div class="holo-scan-caption">
            <strong>Quét thiệp mời HOLOLAB</strong>
            <span>Đưa camera hướng thẳng vào mặt thiệp để kích hoạt hologram</span>
          </div>
        </section>

        <section class="holo-overlay holo-lost-overlay" data-role="lost-overlay" hidden>
          <div class="holo-lost-pill">
            <span class="holo-lost-icon">⌖</span>
            <div>
              <strong>Đã mất dấu thiệp mời</strong>
              <p>Vui lòng đưa camera trở lại vùng thiệp để tiếp tục</p>
            </div>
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
    this.startPreviewBtn = this.q('[data-role="start-preview-btn"]') as HTMLButtonElement
    this.loadingTextEl = this.q('[data-role="loading-text"]')
    this.scanningOverlay = this.q('[data-role="scanning-overlay"]')
    this.trackingLostOverlay = this.q('[data-role="lost-overlay"]')
    this.replayDock = this.q('[data-role="replay-dock"]')
    this.replayBtn = this.q('[data-role="replay-btn"]') as HTMLButtonElement
    this.skipToOutroBtn = this.q('[data-role="skip-to-outro-btn"]') as HTMLButtonElement
    this.muteBtn = this.q('[data-role="mute-btn"]') as HTMLButtonElement
    this.qualityBtn = this.q('[data-role="quality-btn"]') as HTMLButtonElement
    this.orientationBtn = this.q('[data-role="orientation-btn"]') as HTMLButtonElement
    this.stateBadge = this.q('[data-role="state-pill"]')
    this.perfBadge = this.q('[data-role="perf-pill"]')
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
    this.startPreviewBtn.addEventListener('click', () => this.callbacks.onStartPreview())
    this.replayBtn.addEventListener('click', () => this.callbacks.onReplay())
    this.skipToOutroBtn.addEventListener('click', () => this.callbacks.onSkipToOutro())
    this.muteBtn.addEventListener('click', () => this.callbacks.onToggleMute())
    this.orientationBtn.addEventListener('click', () => this.callbacks.onOrientationToggle())
    this.qualityBtn.addEventListener('click', () => {
      const order: QualityPreset[] = ['low', 'medium', 'high']
      const next = order[(order.indexOf(this.quality) + 1) % order.length]
      this.setQuality(next)
      this.callbacks.onQualityChange(next)
    })
  }

  setAssetsReady(ready: boolean, statusText?: string): void {
    this.startArBtn.disabled = !ready
    this.startPreviewBtn.disabled = !ready
    if (statusText) {
      this.loadingTextEl.textContent = statusText
    }
  }

  hideStartOverlay(): void {
    this.startOverlay.hidden = true
  }

  setQuality(preset: QualityPreset): void {
    this.quality = preset
    this.qualityBtn.textContent = preset === 'low' ? 'Low' : preset === 'medium' ? 'Med' : 'High'
  }

  setOrientation(mode: AnchorOrientationMode): void {
    this.orientationBtn.textContent = mode === 'tabletop' ? 'Vuông góc' : 'Song song'
  }

  setMuted(muted: boolean): void {
    this.muted = muted
    this.muteBtn.textContent = this.muted ? '🔇' : '🔊'
  }

  updateState(state: ExperienceState, errorMessage: string | null = null): void {
    this.stateBadge.textContent = state
    this.scanningOverlay.hidden = state !== 'SCANNING'
    this.trackingLostOverlay.hidden = state !== 'TRACKING_LOST'
    this.replayDock.hidden =
      state !== 'INVITATION_DISPLAY' && state !== 'COMPLETED'
    this.skipToOutroBtn.hidden =
      state !== 'APPEARING' && state !== 'GREETING' && state !== 'SPEAKING'

    if (state === 'ERROR' && errorMessage) {
      this.errorBanner.hidden = false
      this.errorMsgEl.textContent = errorMessage
    } else if (state !== 'ERROR') {
      this.errorBanner.hidden = true
    }
  }

  updatePerfStats(fps: number, drawCalls: number, particles: number): void {
    this.perfBadge.hidden = false
    this.perfBadge.textContent = `${Math.round(fps)} FPS · ${drawCalls} draws · ${particles} pts`
  }

  dispose(): void {
    this.root.innerHTML = ''
  }
}
