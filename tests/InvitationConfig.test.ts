import { describe, it, expect } from 'vitest'
import {
  buildInvitationSpeechText,
  DEFAULT_INVITATION_CONFIG,
} from '../src/config/InvitationConfig'

describe('InvitationConfig', () => {
  it('uses audio.mp3 and builds complete Vietnamese Year-End 2026 & New Year 2027 speech text', () => {
    expect(DEFAULT_INVITATION_CONFIG.brand).toBe('HOLOLAB')
    expect(DEFAULT_INVITATION_CONFIG.assets.audioMp3).toBe('/assets/audio/audio.mp3')
    expect(DEFAULT_INVITATION_CONFIG.date).toBe('20/01/2027')
    expect(DEFAULT_INVITATION_CONFIG.time).toBe('19:00')
    expect(DEFAULT_INVITATION_CONFIG.location).toBe('Khách sạn Park Hyatt Saigon')

    const speech = buildInvitationSpeechText(DEFAULT_INVITATION_CONFIG)
    expect(speech).toContain('Tiệc Tất Niên 2026 và Mừng Năm Mới 2027')
    expect(speech).toContain('19 giờ')
    expect(speech).toContain('20 tháng 1 năm 2027')
    expect(speech).toContain('Khách sạn Park Hyatt Saigon')
    expect(speech).toContain('số 2 Công trường Lam Sơn, phường Bến Nghé, Thành phố Hồ Chí Minh')
    expect(speech).not.toContain('{')
  })
})
