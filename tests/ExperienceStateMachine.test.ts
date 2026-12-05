import { describe, it, expect, vi } from 'vitest'
import { ExperienceStateMachine } from '../src/state/ExperienceStateMachine'

describe('ExperienceStateMachine', () => {
  it('follows the full happy-path timeline and guards single firework trigger per run', () => {
    const sm = new ExperienceStateMachine()
    const seen: string[] = []
    sm.onStateChange((next) => seen.push(next))

    expect(sm.getState()).toBe('LOADING')
    expect(sm.transition('SCANNING')).toBe(true)
    expect(sm.markTargetFound()).toBe(true)
    expect(sm.transition('APPEARING')).toBe(true)
    expect(sm.transition('GREETING')).toBe(true)
    expect(sm.transition('SPEAKING')).toBe(true)
    expect(sm.transition('CELEBRATING')).toBe(true)
    expect(sm.transition('FIREWORKS')).toBe(true)
    // Fireworks cannot be triggered twice in the same run
    expect(sm.hasFireworksTriggeredInRun()).toBe(true)
    expect(sm.transition('INVITATION_DISPLAY')).toBe(true)
    expect(sm.transition('COMPLETED')).toBe(true)

    expect(seen).toEqual([
      'SCANNING',
      'TARGET_FOUND',
      'APPEARING',
      'GREETING',
      'SPEAKING',
      'CELEBRATING',
      'FIREWORKS',
      'INVITATION_DISPLAY',
      'COMPLETED',
    ])
  })

  it('pauses on TRACKING_LOST and resumes exact state without restarting', () => {
    const sm = new ExperienceStateMachine()
    sm.transition('SCANNING')
    sm.markTargetFound()
    sm.transition('APPEARING')
    sm.transition('GREETING')
    sm.transition('SPEAKING')
    sm.advanceTime(12.5)

    expect(sm.markTrackingLost()).toBe(true)
    expect(sm.getState()).toBe('TRACKING_LOST')
    // Advancing time while lost must not progress timeline clock
    sm.advanceTime(5.0)
    expect(sm.getStateElapsedSec()).toBeCloseTo(12.5, 4)

    expect(sm.markTargetFound()).toBe(true)
    expect(sm.getState()).toBe('SPEAKING')
    expect(sm.getStateElapsedSec()).toBeCloseTo(12.5, 4)
  })

  it('pauses and resumes on tab visibility change', () => {
    const sm = new ExperienceStateMachine()
    sm.transition('SCANNING')
    sm.markTargetFound()
    sm.transition('APPEARING')

    expect(sm.pause()).toBe(true)
    expect(sm.getState()).toBe('PAUSED')
    expect(sm.resume()).toBe(true)
    expect(sm.getState()).toBe('APPEARING')
  })

  it('resets fireworks guard and emits state change on replay', () => {
    const sm = new ExperienceStateMachine()
    const listener = vi.fn()
    sm.onStateChange(listener)

    sm.transition('SCANNING')
    sm.markTargetFound()
    sm.transition('APPEARING')
    sm.transition('GREETING')
    sm.transition('SPEAKING')
    sm.transition('CELEBRATING')
    sm.transition('FIREWORKS')
    expect(sm.hasFireworksTriggeredInRun()).toBe(true)

    expect(sm.replay(true)).toBe('APPEARING')
    expect(sm.hasFireworksTriggeredInRun()).toBe(false)
    expect(sm.transition('GREETING')).toBe(true)
    expect(sm.transition('SPEAKING')).toBe(true)
    expect(sm.transition('CELEBRATING')).toBe(true)
    expect(sm.transition('FIREWORKS')).toBe(true)
  })
})
