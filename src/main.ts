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

function isMobileDevice(): boolean {
  const ua = navigator.userAgent || ''
  const hasMobileUa = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile/i.test(ua)
  const isIpadOs = /Macintosh/i.test(ua) && navigator.maxTouchPoints > 1
  return hasMobileUa || isIpadOs
}

const params = new URLSearchParams(window.location.search)
const isPreview = params.get('preview') === '1'

if (!isMobileDevice() && !isPreview) {
  uiRoot.innerHTML = `
    <div class="holo-desktop-notice">
      <div class="holo-desktop-card">
        <div class="holo-desktop-icon" aria-hidden="true">📱</div>
        <h1 class="holo-desktop-title">Xin lỗi, trang web chỉ hỗ trợ mobile</h1>
        <p class="holo-desktop-desc">Vui lòng mở đường dẫn này trên điện thoại để trải nghiệm AR.</p>
      </div>
    </div>
  `
} else {
  const experience = new ARInvitationExperience(canvas, uiRoot, DEFAULT_INVITATION_CONFIG)

  const win = window as unknown as {
    __HOLOLAB_EXPERIENCE__?: ARInvitationExperience
  }
  win.__HOLOLAB_EXPERIENCE__ = experience

  void experience.init().then(() => {
    if (isPreview && params.get('autostart') === '1') {
      void experience.startPreview()
    }
  })

  window.addEventListener('beforeunload', () => {
    experience.dispose()
  })
}
