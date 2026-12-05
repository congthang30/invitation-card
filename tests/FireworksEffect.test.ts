import { describe, it, expect } from 'vitest'
import { FireworksEffect } from '../src/effects/FireworksEffect'

describe('FireworksEffect', () => {
  it('triggers once per run, spawns and simulates particles, and finishes within finite show window', () => {
    const fx = new FireworksEffect('low')
    expect(fx.isRunning()).toBe(false)
    expect(fx.trigger()).toBe(true)
    // Guarded against duplicate triggers within same run
    expect(fx.trigger()).toBe(false)
    expect(fx.isRunning()).toBe(true)
    expect(fx.group.visible).toBe(true)

    let peakParticles = 0
    for (let step = 0; step < 420; step++) {
      fx.update(1 / 30) // up to 14 seconds total
      peakParticles = Math.max(peakParticles, fx.getActiveParticleCount())
    }

    expect(peakParticles).toBeGreaterThan(100)
    expect(fx.isComplete()).toBe(true)
    expect(fx.isRunning()).toBe(false)
    expect(fx.getActiveParticleCount()).toBe(0)

    // Replay resets guard cleanly
    fx.reset()
    expect(fx.hasTriggeredInRun()).toBe(false)
    expect(fx.trigger()).toBe(true)
    fx.dispose()
  })

  it('supports switching quality presets and pausing without advancing simulation', () => {
    const fx = new FireworksEffect('medium')
    fx.setQuality('high')
    expect(fx.getQuality()).toBe('high')

    fx.trigger()
    fx.update(0.1)
    fx.setPaused(true)
    const countBefore = fx.getActiveParticleCount()
    fx.update(0.5)
    expect(fx.getActiveParticleCount()).toBe(countBefore)
    fx.dispose()
  })
})
