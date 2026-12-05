export interface LipSyncFrame {
  time: number
  weights: number[]
}

export interface LipSyncData {
  version: string
  source: string
  model?: string
  fps: number
  duration: number
  frameCount: number
  blendshapeNames: string[]
  frames: LipSyncFrame[]
}

/**
 * Loads Audio2Face-3D JSON blendshape tracks and interpolates weights cleanly
 * at the authoritative audio playback timestamp with zero per-frame allocations.
 */
export class LipSyncController {
  private data: LipSyncData | null = null
  private sampleBuffer = new Float32Array(0)
  private cursorIndex = 0

  async load(url: string): Promise<LipSyncData> {
    const res = await fetch(url)
    if (!res.ok) {
      throw new Error(`Failed to load lip-sync data (${res.status}): ${url}`)
    }
    const parsed = (await res.json()) as LipSyncData
    this.setData(parsed)
    return parsed
  }

  setData(data: LipSyncData): void {
    this.data = data
    this.sampleBuffer = new Float32Array(data.blendshapeNames.length)
    this.cursorIndex = 0
  }

  getData(): LipSyncData | null {
    return this.data
  }

  getBlendshapeNames(): readonly string[] {
    return this.data?.blendshapeNames ?? []
  }

  resetCursor(): void {
    this.cursorIndex = 0
  }

  /**
   * Samples linearly interpolated blendshape weights for `audioTimeSec` into a
   * reusable Float32Array (no heap allocation per frame).
   */
  sampleAtTime(audioTimeSec: number): Float32Array {
    const data = this.data
    if (!data || data.frames.length === 0) {
      return this.sampleBuffer
    }

    const frames = data.frames
    const count = frames.length
    const t = Math.max(0, Math.min(audioTimeSec, data.duration))

    if (t <= frames[0].time) {
      const w0 = frames[0].weights
      for (let i = 0; i < this.sampleBuffer.length; i++) {
        this.sampleBuffer[i] = w0[i] ?? 0
      }
      this.cursorIndex = 0
      return this.sampleBuffer
    }

    if (t >= frames[count - 1].time) {
      const wLast = frames[count - 1].weights
      for (let i = 0; i < this.sampleBuffer.length; i++) {
        this.sampleBuffer[i] = wLast[i] ?? 0
      }
      this.cursorIndex = count - 1
      return this.sampleBuffer
    }

    // Advance/rewind cached cursor locally (O(1) during sequential playback)
    let idx = Math.min(this.cursorIndex, count - 2)
    while (idx > 0 && frames[idx].time > t) {
      idx--
    }
    while (idx < count - 2 && frames[idx + 1].time < t) {
      idx++
    }
    this.cursorIndex = idx

    const f0 = frames[idx]
    const f1 = frames[idx + 1]
    const span = f1.time - f0.time
    const alpha = span > 1e-6 ? Math.max(0, Math.min(1, (t - f0.time) / span)) : 0
    const w0 = f0.weights
    const w1 = f1.weights

    for (let i = 0; i < this.sampleBuffer.length; i++) {
      const a = w0[i] ?? 0
      const b = w1[i] ?? 0
      this.sampleBuffer[i] = a + (b - a) * alpha
    }

    return this.sampleBuffer
  }
}
