export type AudioEndedCallback = () => void

/**
 * Single-instance HTMLAudio controller for the pre-generated Vietnamese invitation voiceover.
 * Ensures audio playback only begins after browser user interaction and preserves exact
 * playback time across pause/resume cycles (tracking loss or tab switch).
 */
export class AudioController {
  private readonly audio: HTMLAudioElement
  private readonly endedListeners = new Set<AudioEndedCallback>()
  private unlocked = false
  private muted = false
  private loaded = false
  private completed = false

  constructor(audioUrl: string) {
    this.audio = new Audio()
    this.audio.preload = 'auto'
    this.audio.crossOrigin = 'anonymous'
    this.audio.src = audioUrl
    this.audio.setAttribute('playsinline', 'true')

    this.audio.addEventListener('canplaythrough', () => {
      this.loaded = true
    })

    this.audio.addEventListener('ended', () => {
      this.completed = true
      for (const cb of this.endedListeners) {
        cb()
      }
    })
  }

  async preload(): Promise<void> {
    if (this.loaded || this.audio.readyState >= 3) {
      this.loaded = true
      return
    }
    this.audio.load()
    await new Promise<void>((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        this.loaded = true
        this.audio.removeEventListener('canplaythrough', finish)
        this.audio.removeEventListener('loadeddata', finish)
        this.audio.removeEventListener('error', finish)
        resolve()
      }
      this.audio.addEventListener('canplaythrough', finish)
      this.audio.addEventListener('loadeddata', finish)
      this.audio.addEventListener('error', finish)
      window.setTimeout(finish, 3000)
    })
  }

  /**
   * Must be invoked synchronously or directly inside a user gesture handler (click/tap)
   * so Android Chrome and iOS Safari allow programmatic playback later in the AR timeline.
   */
  async unlock(): Promise<void> {
    if (this.unlocked) return
    const prevMuted = this.audio.muted
    this.audio.muted = true
    try {
      await this.audio.play()
      this.audio.pause()
      this.audio.currentTime = 0
      this.unlocked = true
    } catch {
      // Ignore if browser rejects silent unlock; will retry on play()
    } finally {
      this.audio.muted = this.muted || prevMuted
    }
  }

  async playFromStart(): Promise<void> {
    this.completed = false
    this.audio.currentTime = 0
    this.audio.muted = this.muted
    await this.audio.play()
    this.unlocked = true
  }

  pause(): void {
    if (!this.audio.paused) {
      this.audio.pause()
    }
  }

  async resume(): Promise<void> {
    if (this.completed) return
    if (this.audio.paused && this.audio.currentTime > 0 && !this.audio.ended) {
      this.audio.muted = this.muted
      await this.audio.play()
    }
  }

  reset(): void {
    this.audio.pause()
    this.audio.currentTime = 0
    this.completed = false
  }

  setMuted(muted: boolean): void {
    this.muted = muted
    this.audio.muted = muted
  }

  isMuted(): boolean {
    return this.muted
  }

  isPlaying(): boolean {
    return !this.audio.paused && !this.audio.ended
  }

  getCurrentTime(): number {
    return this.audio.currentTime || 0
  }

  getDuration(): number {
    return Number.isFinite(this.audio.duration) ? this.audio.duration : 0
  }

  onEnded(cb: AudioEndedCallback): () => void {
    this.endedListeners.add(cb)
    return () => {
      this.endedListeners.delete(cb)
    }
  }

  dispose(): void {
    this.audio.pause()
    this.audio.src = ''
    this.endedListeners.clear()
  }
}
