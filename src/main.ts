import * as THREE from 'three'
import './styles/main.css'
import { DEFAULT_INVITATION_CONFIG } from './config/InvitationConfig'
import { ARInvitationExperience } from './experience/ARInvitationExperience'

// Expose THREE globally before @8thwall/engine Threejs pipeline initializes
;(window as unknown as { THREE: typeof THREE }).THREE = THREE

const canvas = document.getElementById('ar-canvas') as HTMLCanvasElement | null
const uiRoot = document.getElementById('ui-root')

if (!canvas || !uiRoot) {
  throw new Error('Missing #ar-canvas or #ui-root container in index.html')
}

const experience = new ARInvitationExperience(canvas, uiRoot, DEFAULT_INVITATION_CONFIG)

const win = window as unknown as {
  __HOLOLAB_EXPERIENCE__?: ARInvitationExperience
}
win.__HOLOLAB_EXPERIENCE__ = experience

void experience.init().then(() => {
  const params = new URLSearchParams(window.location.search)
  if (params.get('preview') === '1' && params.get('autostart') === '1') {
    void experience.startPreview()
  }
})

window.addEventListener('beforeunload', () => {
  experience.dispose()
})
