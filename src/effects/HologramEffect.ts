import * as THREE from 'three'
import type { QualityPreset } from '../config/InvitationConfig'

const PARTICLE_COUNTS: Record<QualityPreset, number> = {
  low: 24,
  medium: 42,
  high: 64,
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v
}

/**
 * Refined cinematic appearance effects for realistic WebAR human presentation:
 * - Soft elliptical contact shadow under the feet to anchor the model on the marker
 * - Delicate expanding pearl-white light ring + subtle under-foot grounding glow
 * - Crisp feet-to-head light scan halo synchronized with avatar shader dissolve
 * - Sparse champagne/pearl rising light motes that fade out cleanly after arrival
 */
export class HologramEffect {
  readonly group: THREE.Group

  private readonly contactShadowUniforms = {
    uOpacity: { value: 0 },
  }
  private readonly ringUniforms = {
    uTime: { value: 0 },
    uRingOpacity: { value: 0 },
    uRingRadius: { value: 0.14 },
    uFootGlowOpacity: { value: 0 },
  }
  private readonly scanUniforms = {
    uOpacity: { value: 0 },
  }
  private readonly particleUniforms = {
    uTime: { value: 0 },
    uOpacity: { value: 0 },
    uHeight: { value: 1.72 },
  }

  private readonly contactShadowMesh: THREE.Mesh
  private readonly ringMesh: THREE.Mesh
  private readonly scanRing: THREE.Mesh
  private particles: THREE.Points | null = null
  private particleGeo: THREE.BufferGeometry | null = null
  private readonly particleMat: THREE.ShaderMaterial

  private avatarHeight = 1.67
  private tiltX = 0
  private elapsed = 0
  private postAppearElapsed = 0
  private wasAppearing = false

  constructor(initialQuality: QualityPreset = 'medium') {
    this.group = new THREE.Group()
    this.group.name = 'HololabHologramEffect'

    // 1. Soft elliptical contact shadow directly beneath stance
    const shadowGeo = new THREE.PlaneGeometry(0.95, 0.95)
    shadowGeo.rotateX(-Math.PI / 2)
    const shadowMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      uniforms: this.contactShadowUniforms,
      vertexShader: `
        varying vec3 vPos;
        void main() {
          vPos = position;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        precision mediump float;
        uniform float uOpacity;
        varying vec3 vPos;
        void main() {
          vec2 p = vPos.xz;
          float rCore = length(vec2(p.x * 1.15, p.y * 1.45));
          float rPenumbra = length(p);
          float core = exp(-rCore * rCore * 18.0) * 0.55;
          float penumbra = smoothstep(0.46, 0.04, rPenumbra) * 0.30;
          float alpha = clamp(core + penumbra, 0.0, 0.85) * uOpacity;
          gl_FragColor = vec4(0.03, 0.04, 0.07, alpha);
        }
      `,
    })
    this.contactShadowMesh = new THREE.Mesh(shadowGeo, shadowMat)
    this.contactShadowMesh.position.y = 0.0016
    this.contactShadowMesh.visible = false
    this.group.add(this.contactShadowMesh)

    // 2. Delicate expanding marker light ring + subtle under-foot ambient glow
    const ringGeo = new THREE.PlaneGeometry(1.12, 1.12)
    ringGeo.rotateX(-Math.PI / 2)
    const ringMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: this.ringUniforms,
      vertexShader: `
        varying vec3 vPos;
        void main() {
          vPos = position;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        precision mediump float;
        uniform float uTime;
        uniform float uRingOpacity;
        uniform float uRingRadius;
        uniform float uFootGlowOpacity;
        varying vec3 vPos;
        void main() {
          float r = length(vPos.xz);
          float angle = atan(vPos.z, vPos.x);
          float ringDist = abs(r - uRingRadius);
          float hairline = exp(-pow(ringDist / 0.011, 2.0));
          float halo = exp(-pow(ringDist / 0.042, 2.0)) * 0.28;
          float shimmer = 0.88 + 0.12 * sin(angle * 3.0 - uTime * 2.2);
          float ringStrength = (hairline + halo) * shimmer * uRingOpacity;

          float footGlow = smoothstep(0.34, 0.0, r);
          footGlow = footGlow * footGlow * uFootGlowOpacity;

          vec3 pearl = vec3(0.95, 0.97, 1.0);
          vec3 coolIce = vec3(0.76, 0.90, 1.0);
          vec3 warmPearl = vec3(0.96, 0.95, 0.92);
          vec3 ringCol = mix(coolIce, pearl, hairline);
          vec3 totalCol = ringCol * ringStrength + warmPearl * footGlow;
          float alpha = clamp(ringStrength + footGlow, 0.0, 1.0);
          gl_FragColor = vec4(totalCol, alpha);
        }
      `,
    })
    this.ringMesh = new THREE.Mesh(ringGeo, ringMat)
    this.ringMesh.position.y = 0.0045
    this.ringMesh.visible = false
    this.group.add(this.ringMesh)

    // 3. Sleek feet-to-head light scan halo synchronized with dissolve frontier
    const scanGeo = new THREE.PlaneGeometry(0.96, 0.96)
    scanGeo.rotateX(-Math.PI / 2)
    const scanMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: this.scanUniforms,
      vertexShader: `
        varying vec3 vPos;
        void main() {
          vPos = position;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        precision mediump float;
        uniform float uOpacity;
        varying vec3 vPos;
        void main() {
          float r = length(vPos.xz);
          float band = smoothstep(0.20, 0.30, r) * smoothstep(0.45, 0.34, r);
          float core = exp(-pow((r - 0.32) / 0.022, 2.0));
          vec3 warmWhite = vec3(1.0, 0.98, 0.94);
          vec3 coolIce = vec3(0.78, 0.92, 1.0);
          vec3 col = mix(coolIce, warmWhite, core);
          float alpha = clamp((core * 0.72 + band * 0.24) * uOpacity, 0.0, 1.0);
          gl_FragColor = vec4(col * alpha, alpha);
        }
      `,
    })
    this.scanRing = new THREE.Mesh(scanGeo, scanMat)
    this.scanRing.visible = false
    this.group.add(this.scanRing)

    // 4. Sparse GPU-animated rising light motes (zero per-frame CPU loop)
    this.particleMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: this.particleUniforms,
      vertexShader: `
        attribute float aPhase;
        attribute float aSpeed;
        attribute float aSize;
        attribute vec3 aColor;
        uniform float uTime;
        uniform float uHeight;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vColor = aColor;
          float t = fract(aPhase + uTime * aSpeed);
          vec3 p = position;
          p.y = t * uHeight;
          float swirl = uTime * 0.55 + aPhase * 6.28318;
          float radiusScale = 0.88 + 0.18 * (1.0 - t);
          p.x = position.x * radiusScale + cos(swirl) * 0.025;
          p.z = position.z * radiusScale + sin(swirl) * 0.025;
          vAlpha = smoothstep(0.0, 0.18, t) * smoothstep(1.0, 0.55, t);
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_PointSize = clamp(aSize * (135.0 / max(0.3, -mv.z)), 1.5, 6.5);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: `
        precision mediump float;
        uniform float uOpacity;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vec2 d = gl_PointCoord - 0.5;
          float r2 = dot(d, d);
          if (r2 > 0.25) discard;
          float soft = pow(1.0 - r2 * 4.0, 1.8);
          float a = soft * vAlpha * uOpacity;
          gl_FragColor = vec4(vColor * a, a);
        }
      `,
    })

    this.setQuality(initialQuality)
  }

  setAvatarHeight(height: number): void {
    this.avatarHeight = Math.max(0.5, height)
    this.particleUniforms.uHeight.value = this.avatarHeight + 0.08
  }

  setTiltX(radians: number): void {
    this.tiltX = radians
    this.scanRing.rotation.x = radians
  }

  setQuality(quality: QualityPreset): void {
    const count = PARTICLE_COUNTS[quality]
    if (this.particles) {
      this.group.remove(this.particles)
      this.particleGeo?.dispose()
    }

    const pos = new Float32Array(count * 3)
    const phase = new Float32Array(count)
    const speed = new Float32Array(count)
    const size = new Float32Array(count)
    const color = new Float32Array(count * 3)

    const champagne = [1.0, 0.97, 0.91]
    const pearlIce = [0.8, 0.93, 1.0]

    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2
      const rad = 0.16 + Math.random() * 0.28
      pos[i * 3] = Math.cos(ang) * rad
      pos[i * 3 + 1] = 0
      pos[i * 3 + 2] = Math.sin(ang) * rad

      phase[i] = Math.random()
      speed[i] = 0.2 + Math.random() * 0.28
      size[i] = 0.025 + Math.random() * 0.035

      const pick = i % 3 === 0 ? pearlIce : champagne
      color[i * 3] = pick[0]
      color[i * 3 + 1] = pick[1]
      color[i * 3 + 2] = pick[2]
    }

    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    geo.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1))
    geo.setAttribute('aSpeed', new THREE.BufferAttribute(speed, 1))
    geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1))
    geo.setAttribute('aColor', new THREE.BufferAttribute(color, 3))

    this.particleGeo = geo
    this.particles = new THREE.Points(geo, this.particleMat)
    this.particles.frustumCulled = false
    this.particles.visible = false
    this.group.add(this.particles)
  }

  /**
   * @param dt delta seconds
   * @param isAppearing true during APPEARING state
   * @param appearProgress normalized `0..1` during APPEARING
   * @param activeInScene true whenever avatar is presented on card
   * @param visibilityAlpha normalized `0..1` tracking visibility fade
   */
  update(
    dt: number,
    isAppearing: boolean,
    appearProgress: number,
    activeInScene: boolean,
    visibilityAlpha = 1,
  ): void {
    this.elapsed += dt
    this.ringUniforms.uTime.value = this.elapsed
    this.particleUniforms.uTime.value = this.elapsed

    const vis = clamp01(visibilityAlpha)

    if (!activeInScene || vis <= 0.003) {
      this.contactShadowUniforms.uOpacity.value = 0
      this.ringUniforms.uRingOpacity.value = 0
      this.ringUniforms.uFootGlowOpacity.value = 0
      this.scanUniforms.uOpacity.value = 0
      this.particleUniforms.uOpacity.value = 0

      this.contactShadowMesh.visible = false
      this.ringMesh.visible = false
      this.scanRing.visible = false
      if (this.particles) this.particles.visible = false
      return
    }

    if (isAppearing) {
      this.wasAppearing = true
      this.postAppearElapsed = 0

      const p = clamp01(appearProgress)
      const ringEase = 1 - Math.pow(1 - p, 3)
      this.ringUniforms.uRingRadius.value = 0.14 + 0.3 * ringEase
      this.ringUniforms.uRingOpacity.value = Math.sin(p * Math.PI) * 0.58 * vis
      this.ringUniforms.uFootGlowOpacity.value = (0.14 + 0.14 * Math.sin(p * Math.PI)) * vis

      const contactProgress = clamp01(p * 1.3)
      this.contactShadowUniforms.uOpacity.value = contactProgress * 0.72 * vis

      const t = clamp01((p - 0.06) / 0.86)
      const dissolve = Math.pow(t, 0.9)
      const scanActive = p > 0.06 && p < 0.94
      this.scanRing.visible = scanActive
      if (scanActive) {
        const h = dissolve * this.avatarHeight
        this.scanRing.rotation.x = this.tiltX
        this.scanRing.position.set(
          0,
          h * Math.cos(this.tiltX),
          h * Math.sin(this.tiltX),
        )
        this.scanUniforms.uOpacity.value = Math.sin(t * Math.PI) * 0.58 * vis
      } else {
        this.scanUniforms.uOpacity.value = 0
      }

      this.particleUniforms.uOpacity.value = Math.sin(p * Math.PI) * 0.45 * vis
    } else {
      if (this.wasAppearing) {
        this.postAppearElapsed += dt
      } else {
        this.postAppearElapsed = 1.0
      }

      const moteFade = clamp01(1 - this.postAppearElapsed / 0.9)
      this.contactShadowUniforms.uOpacity.value = 0.72 * vis
      this.ringUniforms.uRingOpacity.value = 0
      this.ringUniforms.uFootGlowOpacity.value = 0.14 * vis
      this.scanUniforms.uOpacity.value = 0
      this.scanRing.visible = false
      this.particleUniforms.uOpacity.value = moteFade * 0.25 * vis
    }

    this.contactShadowMesh.visible = this.contactShadowUniforms.uOpacity.value > 0.003
    this.ringMesh.visible =
      this.ringUniforms.uRingOpacity.value > 0.003 ||
      this.ringUniforms.uFootGlowOpacity.value > 0.003
    if (this.particles) {
      this.particles.visible = this.particleUniforms.uOpacity.value > 0.003
    }
  }

  reset(): void {
    this.elapsed = 0
    this.postAppearElapsed = 0
    this.wasAppearing = false
    this.contactShadowUniforms.uOpacity.value = 0
    this.ringUniforms.uRingOpacity.value = 0
    this.ringUniforms.uFootGlowOpacity.value = 0
    this.scanUniforms.uOpacity.value = 0
    this.particleUniforms.uOpacity.value = 0
    this.contactShadowMesh.visible = false
    this.ringMesh.visible = false
    this.scanRing.visible = false
    if (this.particles) this.particles.visible = false
  }

  dispose(): void {
    this.contactShadowMesh.geometry.dispose()
    ;(this.contactShadowMesh.material as THREE.Material).dispose()
    this.ringMesh.geometry.dispose()
    ;(this.ringMesh.material as THREE.Material).dispose()
    this.scanRing.geometry.dispose()
    ;(this.scanRing.material as THREE.Material).dispose()
    this.particleGeo?.dispose()
    this.particleMat.dispose()
    this.group.clear()
  }
}
