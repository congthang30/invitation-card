import { describe, it, expect } from 'vitest'
import {
  buildInvitationSpeechText,
  DEFAULT_INVITATION_CONFIG,
} from '../src/config/InvitationConfig'

describe('InvitationConfig', () => {
  it('contains official HOLOLAB card.png event metadata and builds complete Vietnamese speech text', () => {
    expect(DEFAULT_INVITATION_CONFIG.brand).toBe('HOLOLAB')
    expect(DEFAULT_INVITATION_CONFIG.date).toBe('20/12/2026')
    expect(DEFAULT_INVITATION_CONFIG.time).toBe('18:30')
    expect(DEFAULT_INVITATION_CONFIG.location).toBe('HoloLab Experience Center')

    const speech = buildInvitationSpeechText(DEFAULT_INVITATION_CONFIG)
    expect(speech).toContain('HOLOLAB')
    expect(speech).toContain('18 giờ 30')
    expect(speech).toContain('20 tháng 12 năm 2026')
    expect(speech).toContain('HoloLab Experience Center')
    expect(speech).toContain('123 Nguyễn Huệ, Quận 1, TP. Hồ Chí Minh')
    expect(speech).not.toContain('{')
  })
})
