import invitationData from './invitation-data.json'

export type QualityPreset = 'low' | 'medium' | 'high'
export type AnchorOrientationMode = 'tabletop' | 'upright'

export interface InvitationAssetPaths {
  avatarModel: string
  avatarVideo: string
  audioMp3: string
  lipSyncJson: string
  imageTargetJson: string
  cardPreviewImage: string
}

export interface InvitationConfig {
  brand: string
  eventName: string
  date: string
  spokenDate: string
  time: string
  spokenTime: string
  location: string
  address: string
  dressCode: string
  contact: string
  closingMessage: string
  speechTemplate: string
  assets: InvitationAssetPaths
}

export const DEFAULT_INVITATION_ASSETS: InvitationAssetPaths = {
  avatarModel: '/assets/models/avatar.glb',
  avatarVideo: '/assets/videos/lam-alpha.mp4',
  audioMp3: '/assets/audio/audio.mp3',
  lipSyncJson: '/assets/animations/invitation-lipsync.json',
  imageTargetJson: '/assets/image-targets/hololab-card/hololab-card.json',
  cardPreviewImage: '/assets/image-targets/hololab-card/hololab-card_original.png',
}

export const DEFAULT_INVITATION_CONFIG: InvitationConfig = {
  ...invitationData,
  assets: DEFAULT_INVITATION_ASSETS,
}

/**
 * Formats the Vietnamese spoken invitation text from structured event metadata.
 * Kept aligned with `scripts/generate-tts.py` so audio and UI share one config source.
 */
export function buildInvitationSpeechText(
  config: Pick<
    InvitationConfig,
    'speechTemplate' | 'spokenTime' | 'spokenDate' | 'location' | 'address' | 'time' | 'date'
  > = DEFAULT_INVITATION_CONFIG,
): string {
  const spokenTime = config.spokenTime || config.time
  const spokenDate = config.spokenDate || config.date
  return config.speechTemplate
    .replaceAll('{spokenTime}', spokenTime)
    .replaceAll('{spokenDate}', spokenDate)
    .replaceAll('{time}', config.time)
    .replaceAll('{date}', config.date)
    .replaceAll('{location}', config.location)
    .replaceAll('{address}', config.address)
    .trim()
}
