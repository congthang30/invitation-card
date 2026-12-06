import * as THREE from 'three'
import type { QualityPreset } from '../config/InvitationConfig'

const PARTICLE_COUNTS: Record<QualityPreset, number> = {
  low: 28,
  medium: 48,
  high: 72,
}

const PETAL_COUNTS: Record<QualityPreset, number> = {
  low: 10,
  medium: 18,
  high: 26,
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v
}

function smoothstep01(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / Math.max(1e-5, edge1 - edge0))
  return t * t * (3 - 2 * t)
}

/**
 * Vietnamese Lunar New Year 2027 Rising Spring Portal effect:
 * 1. Portal Activation: crimson & metallic gold concentric counter-rotating rings + traditional cloud patterns.
 * 2. Energy Gathering: spiraling golden particles & subtle vertical golden light beams.
 * 3. Bottom-to-Top Emergence: synchronized horizontal golden portal scan ring & holographic motes.
 * 4. Spring Celebration: expanding golden target-plane ripple & floating golden Hoa Mai petals.
 */
export class HologramEffect {
  readonly group: THREE.Group

  private readonly contactShadowUniforms = {
    uOpacity: { value: 0 },
  }
  private readonly portalUniforms = {
    uTime: { value: 0 },
    uPortalOpacity: { value: 0 },
    uPortalOpen: { value: 0 },
    uCloudGlow: { value: 0 },
    uRippleRadius: { value: 0.1 },
    uRippleOpacity: { value: 0 },
    uFootGlowOpacity: { value: 0 },
  }
  private readonly beamUniforms = {
    uTime: { value: 0 },
    uOpacity: { value: 0 },
  }
  private readonly scanUniforms = {
    uTime: { value: 0 },
    uOpacity: { value: 0 },
  }
  private readonly particleUniforms = {
    uTime: { value: 0 },
    uOpacity: { value: 0 },
    uGatherMix: { value: 1 },
    uHeight: { value: 1.72 },
  }
  private readonly petalUniforms = {
    uTime: { value: 0 },
    uCelebrateTime: { value: 0 },
    uOpacity: { value: 0 },
    uHeight: { value: 1.72 },
  }

  private readonly contactShadowMesh: THREE.Mesh
  private readonly portalMesh: THREE.Mesh
  private readonly beamMesh: THREE.Mesh
  private readonly scanRing: THREE.Mesh

  private particles: THREE.Points | null = null
  private particleGeo: THREE.BufferGeometry | null = null
  private readonly particleMat: THREE.ShaderMaterial

  private petals: THREE.Points | null = null
  private petalGeo: THREE.BufferGeometry | null = null
  private readonly petalMat: THREE.ShaderMaterial

  private avatarHeight = 1.67
  private tiltX = 0
  private elapsed = 0
  private postAppearElapsed = 0
  private celebrateElapsed = 0
  private wasAppearing = false
  private celebrationTriggered = false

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
          gl_FragColor = vec4(0.04, 0.02, 0.02, alpha);
        }
      `,
    })
    this.contactShadowMesh = new THREE.Mesh(shadowGeo, shadowMat)
    this.contactShadowMesh.position.y = 0.0016
    this.contactShadowMesh.visible = false
    this.group.add(this.contactShadowMesh)

    // 2. Sci-Fi Cyber Cyan Tech Portal with segmented HUD arcs, radar ticks, and data nodes
    const portalGeo = new THREE.PlaneGeometry(1.42, 1.42)
    portalGeo.rotateX(-Math.PI / 2)
    const portalMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      side: THREE.DoubleSide,
      uniforms: this.portalUniforms,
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
        uniform float uPortalOpacity;
        uniform float uPortalOpen;
        uniform float uCloudGlow;
        uniform float uRippleRadius;
        uniform float uRippleOpacity;
        uniform float uFootGlowOpacity;
        varying vec3 vPos;

        void main() {
          float r = length(vPos.xz);
          float angle = atan(vPos.z, vPos.x);
          float openR = max(0.06, uPortalOpen);

          // Deep cyber-navy translucent base with subtle concentric scan rings
          float baseDisc = smoothstep(0.46 * openR, 0.24 * openR, r) * 0.46;
          float innerCore = smoothstep(0.26 * openR, 0.0, r) * 0.28;
          float concentricGrid = smoothstep(0.88, 0.98, cos(r * 95.0 - uTime * 2.2))
            * smoothstep(0.32 * openR, 0.06 * openR, r) * 0.14;

          // Outer segmented HUD arc (rotates clockwise)
          float outerAng = angle - uTime * 0.85;
          float outerR = 0.44 * openR;
          float outerLine = exp(-pow((r - outerR) / 0.005, 2.0));
          float outerSegMask = smoothstep(-0.35, -0.15, sin(outerAng * 3.0));
          float outerSubRim = exp(-pow((r - 0.415 * openR) / 0.003, 2.0)) * 0.55;
          float outerTech = outerLine * (0.35 + 0.65 * outerSegMask) + outerSubRim;

          // Counter-rotating radar degree ticks (36 fine ticks + 12 major notches)
          float tickAng = angle + uTime * 0.42;
          float tickBand = smoothstep(0.335 * openR, 0.348 * openR, r)
            * smoothstep(0.402 * openR, 0.388 * openR, r);
          float majorBand = smoothstep(0.325 * openR, 0.340 * openR, r)
            * smoothstep(0.408 * openR, 0.392 * openR, r);
          float fineTicks = smoothstep(0.90, 0.98, cos(tickAng * 36.0)) * tickBand * 0.48;
          float majorTicks = smoothstep(0.95, 0.995, cos(tickAng * 12.0)) * majorBand * 0.85;

          // Middle telemetry ring with 6 rotating data nodes
          float midR = 0.305 * openR;
          float midAng = angle - uTime * 0.6;
          float midArcMask = smoothstep(-0.55, -0.35, cos(midAng * 6.0));
          float midLine = exp(-pow((r - midR) / 0.0038, 2.0)) * (0.25 + 0.75 * midArcMask) * uCloudGlow;
          float nodePulse = smoothstep(0.96, 0.996, cos(midAng * 6.0))
            * exp(-pow((r - midR) / 0.011, 2.0)) * uCloudGlow * 1.1;

          // Inner precision ring (fast counter-clockwise)
          float innerAng = angle + uTime * 1.5;
          float innerR = 0.232 * openR;
          float innerLine = exp(-pow((r - innerR) / 0.0042, 2.0));
          float innerSeg = 0.45 + 0.55 * smoothstep(-0.1, 0.15, sin(innerAng * 4.0));
          float innerTech = innerLine * innerSeg;

          // Sci-fi palette: deep cyber navy, electric cyan, bright ice-cyan
          vec3 deepNavy = vec3(0.02, 0.07, 0.16);
          vec3 cyberBlue = vec3(0.05, 0.24, 0.46);
          vec3 electricCyan = vec3(0.06, 0.76, 0.98);
          vec3 iceCyan = vec3(0.62, 0.96, 1.0);

          vec3 baseCol = mix(deepNavy, cyberBlue, innerCore * 2.0);
          float techMask = clamp(
            outerTech + fineTicks + majorTicks + midLine + nodePulse + innerTech + concentricGrid,
            0.0,
            1.0
          );
          vec3 techCol = mix(electricCyan, iceCyan, clamp(outerLine + innerLine + nodePulse, 0.0, 1.0));

          // Expanding cyber shockwave ripple
          float rippleDist = abs(r - uRippleRadius);
          float ripple = exp(-pow(rippleDist / 0.0085, 2.0)) * uRippleOpacity;

          // Soft cyan foot anchor glow
          float footGlow = smoothstep(0.28, 0.0, r);
          footGlow = footGlow * footGlow * uFootGlowOpacity;

          vec3 finalCol = mix(baseCol, techCol, techMask);
          finalCol = mix(finalCol, iceCyan, clamp(ripple + footGlow * 0.85, 0.0, 1.0));

          float portalAlpha = clamp(baseDisc + techMask * 0.92, 0.0, 0.95) * uPortalOpacity;
          float totalAlpha = clamp(portalAlpha + ripple * 0.85 + footGlow * 0.75, 0.0, 0.96);
          if (totalAlpha < 0.004) discard;
          gl_FragColor = vec4(finalCol, totalAlpha);
        }
      `,
    })
    this.portalMesh = new THREE.Mesh(portalGeo, portalMat)
    this.portalMesh.position.y = 0.0038
    this.portalMesh.visible = false
    this.group.add(this.portalMesh)

    // 3. Subtle vertical cyber-cyan light beams rising from the portal
    const beamGeo = new THREE.CylinderGeometry(0.28, 0.36, 1.35, 28, 1, true)
    beamGeo.translate(0, 0.675, 0)
    const beamMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: this.beamUniforms,
      vertexShader: `
        varying vec2 vUv;
        varying vec3 vNormal;
        varying vec3 vViewDir;
        void main() {
          vUv = uv;
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          vNormal = normalize(normalMatrix * normal);
          vViewDir = normalize(-mvPos.xyz);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: `
        precision mediump float;
        uniform float uTime;
        uniform float uOpacity;
        varying vec2 vUv;
        varying vec3 vNormal;
        varying vec3 vViewDir;
        void main() {
          float verticalFade = smoothstep(0.0, 0.14, vUv.y) * pow(1.0 - vUv.y, 1.8);
          float streaks = 0.55 + 0.45 * sin(vUv.x * 6.28318 * 8.0 + uTime * 1.4);
          float rim = pow(abs(dot(normalize(vNormal), normalize(vViewDir))), 0.85);
          float alpha = verticalFade * streaks * rim * 0.24 * uOpacity;
          vec3 col = mix(vec3(0.06, 0.65, 0.98), vec3(0.58, 0.96, 1.0), 1.0 - vUv.y);
          gl_FragColor = vec4(col * alpha, alpha);
        }
      `,
    })
    this.beamMesh = new THREE.Mesh(beamGeo, beamMat)
    this.beamMesh.visible = false
    this.group.add(this.beamMesh)

    // 4. Crisp cyber-cyan hairline scan ribbon synchronized with dissolve frontier
    const scanGeo = new THREE.PlaneGeometry(0.86, 0.86)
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
        uniform float uTime;
        uniform float uOpacity;
        varying vec3 vPos;
        void main() {
          float r = length(vPos.xz);
          float ang = atan(vPos.z, vPos.x);
          float shimmer = 0.72 + 0.28 * sin(ang * 10.0 - uTime * 5.2);
          float core = exp(-pow((r - 0.27) / 0.0065, 2.0));
          float halo = exp(-pow((r - 0.27) / 0.024, 2.0)) * 0.22;
          vec3 iceHot = vec3(0.65, 0.97, 1.0);
          vec3 electricCyan = vec3(0.06, 0.70, 0.98);
          vec3 col = mix(electricCyan, iceHot, core);
          float alpha = clamp((core * 0.78 + halo) * shimmer * uOpacity * 0.68, 0.0, 1.0);
          gl_FragColor = vec4(col * alpha, alpha);
        }
      `,
    })
    this.scanRing = new THREE.Mesh(scanGeo, scanMat)
    this.scanRing.position.y = 0.014
    this.scanRing.visible = false
    this.group.add(this.scanRing)

    // 5. GPU-animated spiraling golden energy particles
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
        uniform float uGatherMix;
        uniform float uHeight;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vColor = aColor;
          float t = fract(aPhase + uTime * aSpeed);
          vec3 p = position;
          p.y = t * uHeight;
          float swirl = uTime * 1.35 + aPhase * 6.28318 + t * 3.14159;
          float gatherScale = mix(0.92 - 0.16 * t, 1.25 - 0.72 * t, uGatherMix);
          p.x = position.x * gatherScale + cos(swirl) * 0.04;
          p.z = position.z * gatherScale + sin(swirl) * 0.04;
          vAlpha = smoothstep(0.0, 0.16, t) * smoothstep(1.0, 0.52, t);
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_PointSize = clamp(aSize * (150.0 / max(0.3, -mv.z)), 2.0, 7.5);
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
          float soft = pow(1.0 - r2 * 4.0, 1.7);
          float a = soft * vAlpha * uOpacity;
          gl_FragColor = vec4(vColor * a, a);
        }
      `,
    })

    // 6. GPU-animated additive glowing cyber-cyan holographic light sparks
    this.petalMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: this.petalUniforms,
      vertexShader: `
        attribute float aSeed;
        attribute float aSpeed;
        attribute float aSize;
        uniform float uTime;
        uniform float uCelebrateTime;
        uniform float uHeight;
        varying float vAngle;
        varying float vAlpha;
        void main() {
          float t = clamp(uCelebrateTime * aSpeed * 0.45, 0.0, 1.0);
          vec3 p = position;
          // Rise gently from portal & drift in a holographic vortex
          p.y = 0.08 + t * (uHeight * 0.88);
          float drift = uTime * 1.1 + aSeed * 6.28318;
          p.x += cos(drift) * (0.06 + 0.16 * t);
          p.z += sin(drift * 0.85) * (0.06 + 0.16 * t);
          vAngle = uTime * (1.2 + aSpeed) + aSeed * 6.28318;
          vAlpha = smoothstep(0.0, 0.16, t) * smoothstep(1.0, 0.62, t);
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_PointSize = clamp(aSize * (150.0 / max(0.35, -mv.z)), 3.0, 8.5);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: `
        precision mediump float;
        uniform float uOpacity;
        varying float vAngle;
        varying float vAlpha;
        void main() {
          vec2 uv = gl_PointCoord - 0.5;
          float c = cos(vAngle);
          float s = sin(vAngle);
          vec2 p = vec2(c * uv.x - s * uv.y, s * uv.x + c * uv.y);

          float r2 = dot(p, p);
          if (r2 > 0.25) discard;
          // Soft luminous core + subtle 4-point holographic glint
          float glow = exp(-r2 * 22.0);
          float glint = (exp(-abs(p.x) * 28.0) * exp(-abs(p.y) * 8.0)
            + exp(-abs(p.y) * 28.0) * exp(-abs(p.x) * 8.0)) * 0.45;
          float intensity = clamp(glow + glint, 0.0, 1.0);

          vec3 electricCyan = vec3(0.10, 0.78, 1.0);
          vec3 iceCyan = vec3(0.75, 0.98, 1.0);
          vec3 col = mix(electricCyan, iceCyan, glow);

          float alpha = intensity * vAlpha * uOpacity * 0.9;
          gl_FragColor = vec4(col * alpha, alpha);
        }
      `,
    })

    this.setQuality(initialQuality)
  }

  setAvatarHeight(height: number): void {
    this.avatarHeight = Math.max(0.5, height)
    this.particleUniforms.uHeight.value = this.avatarHeight + 0.08
    this.petalUniforms.uHeight.value = this.avatarHeight + 0.12
  }

  setTiltX(radians: number): void {
    this.tiltX = radians
    this.scanRing.rotation.x = radians
  }

  setQuality(quality: QualityPreset): void {
    this.rebuildParticles(PARTICLE_COUNTS[quality])
    this.rebuildPetals(PETAL_COUNTS[quality])
  }

  private rebuildParticles(count: number): void {
    if (this.particles) {
      this.group.remove(this.particles)
      this.particleGeo?.dispose()
    }

    const pos = new Float32Array(count * 3)
    const phase = new Float32Array(count)
    const speed = new Float32Array(count)
    const size = new Float32Array(count)
    const color = new Float32Array(count * 3)

    const pureGold = [0.62, 0.97, 1.0]
    const warmAmber = [0.1, 0.78, 1.0]
    const crimsonSpark = [0.22, 0.55, 1.0]

    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2
      const rad = 0.15 + Math.random() * 0.28
      pos[i * 3] = Math.cos(ang) * rad
      pos[i * 3 + 1] = 0
      pos[i * 3 + 2] = Math.sin(ang) * rad

      phase[i] = Math.random()
      speed[i] = 0.26 + Math.random() * 0.32
      size[i] = 0.024 + Math.random() * 0.036

      const pick = i % 6 === 0 ? crimsonSpark : i % 2 === 0 ? pureGold : warmAmber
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

  private rebuildPetals(count: number): void {
    if (this.petals) {
      this.group.remove(this.petals)
      this.petalGeo?.dispose()
    }

    const pos = new Float32Array(count * 3)
    const seed = new Float32Array(count)
    const speed = new Float32Array(count)
    const size = new Float32Array(count)

    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2 + Math.random() * 0.4
      const rad = 0.18 + Math.random() * 0.26
      pos[i * 3] = Math.cos(ang) * rad
      pos[i * 3 + 1] = 0
      pos[i * 3 + 2] = Math.sin(ang) * rad

      seed[i] = Math.random()
      speed[i] = 0.35 + Math.random() * 0.35
      size[i] = 0.038 + Math.random() * 0.028
    }

    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1))
    geo.setAttribute('aSpeed', new THREE.BufferAttribute(speed, 1))
    geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1))

    this.petalGeo = geo
    this.petals = new THREE.Points(geo, this.petalMat)
    this.petals.frustumCulled = false
    this.petals.visible = false
    this.group.add(this.petals)
  }

  update(
    dt: number,
    isAppearing: boolean,
    appearProgress: number,
    activeInScene: boolean,
    visibilityAlpha = 1,
  ): void {
    this.elapsed += dt
    this.portalUniforms.uTime.value = this.elapsed
    this.beamUniforms.uTime.value = this.elapsed
    this.scanUniforms.uTime.value = this.elapsed
    this.particleUniforms.uTime.value = this.elapsed
    this.petalUniforms.uTime.value = this.elapsed

    const vis = clamp01(visibilityAlpha)

    if (!activeInScene || vis <= 0.003) {
      this.contactShadowUniforms.uOpacity.value = 0
      this.portalUniforms.uPortalOpacity.value = 0
      this.portalUniforms.uRippleOpacity.value = 0
      this.portalUniforms.uFootGlowOpacity.value = 0
      this.beamUniforms.uOpacity.value = 0
      this.scanUniforms.uOpacity.value = 0
      this.particleUniforms.uOpacity.value = 0
      this.petalUniforms.uOpacity.value = 0

      this.contactShadowMesh.visible = false
      this.portalMesh.visible = false
      this.beamMesh.visible = false
      this.scanRing.visible = false
      if (this.particles) this.particles.visible = false
      if (this.petals) this.petals.visible = false
      return
    }

    if (isAppearing) {
      this.wasAppearing = true
      this.postAppearElapsed = 0

      const p = clamp01(appearProgress)

      // 1. Portal Activation (0.00 -> 0.22) and sustained glow until Spring Celebration
      const openEase = 1 - Math.pow(1 - clamp01(p / 0.22), 3)
      const portalFadeOut = p > 0.84 ? 1 - smoothstep01(0.84, 1.0, p) * 0.55 : 1
      this.portalUniforms.uPortalOpen.value = openEase
      this.portalUniforms.uPortalOpacity.value = smoothstep01(0.0, 0.12, p) * portalFadeOut * vis
      this.portalUniforms.uCloudGlow.value = smoothstep01(0.06, 0.26, p) * portalFadeOut
      this.portalUniforms.uFootGlowOpacity.value = smoothstep01(0.2, 0.85, p) * 0.22 * vis

      // 2. Energy Gathering: vertical light beams & inward-spiraling golden particles
      const beamEnv = smoothstep01(0.08, 0.24, p) * (1 - smoothstep01(0.74, 0.92, p))
      this.beamUniforms.uOpacity.value = beamEnv * vis
      this.particleUniforms.uGatherMix.value = 1 - smoothstep01(0.22, 0.48, p)
      this.particleUniforms.uOpacity.value =
        smoothstep01(0.06, 0.2, p) * (1 - smoothstep01(0.82, 0.98, p) * 0.45) * 0.72 * vis

      // 3. Bottom-to-Top Dissolve Scan Ring: sweeps from feet to head in lockstep with avatar dissolve
      this.contactShadowUniforms.uOpacity.value = smoothstep01(0.05, 0.45, p) * 0.72 * vis
      const scanActive = p > 0.06 && p < 0.91
      this.scanRing.visible = scanActive
      if (scanActive) {
        const emergeT = clamp01((p - 0.06) / 0.84)
        const dissolve = 0.5 - 0.5 * Math.cos(emergeT * Math.PI)
        const scaleEased = 1 - Math.pow(1 - p, 3)
        const scale = 0.9 + 0.1 * scaleEased
        const riseOffsetY = -0.04 * (1 - scaleEased)
        const h = riseOffsetY + dissolve * this.avatarHeight * scale
        this.scanRing.rotation.x = this.tiltX
        this.scanRing.position.set(
          0,
          h * Math.cos(this.tiltX),
          h * Math.sin(this.tiltX),
        )
        this.scanUniforms.uOpacity.value = Math.sin(emergeT * Math.PI) * 0.72 * vis
      } else {
        this.scanUniforms.uOpacity.value = 0
      }

      // 5. Spring Celebration ripple & Hoa Mai petals starting at p >= 0.82
      if (p >= 0.82) {
        this.celebrationTriggered = true
        this.celebrateElapsed += dt
        const ripT = clamp01((p - 0.82) / 0.18)
        this.portalUniforms.uRippleRadius.value = 0.12 + 0.54 * (1 - Math.pow(1 - ripT, 2))
        this.portalUniforms.uRippleOpacity.value = Math.sin(ripT * Math.PI) * 0.85 * vis
        this.petalUniforms.uCelebrateTime.value = this.celebrateElapsed
        this.petalUniforms.uOpacity.value = smoothstep01(0.82, 0.9, p) * 0.92 * vis
      } else {
        this.celebrationTriggered = false
        this.celebrateElapsed = 0
        this.portalUniforms.uRippleOpacity.value = 0
        this.petalUniforms.uOpacity.value = 0
      }
    } else {
      if (this.wasAppearing) {
        this.postAppearElapsed += dt
        if (this.celebrationTriggered) {
          this.celebrateElapsed += dt
        }
      } else {
        this.postAppearElapsed = 3.0
      }

      const portalFade = clamp01(1 - this.postAppearElapsed / 1.1)
      const petalFade = this.celebrationTriggered
        ? clamp01(1 - Math.max(0, this.postAppearElapsed - 1.4) / 1.4)
        : 0

      this.contactShadowUniforms.uOpacity.value = 0.72 * vis
      this.portalUniforms.uPortalOpacity.value = portalFade * 0.45 * vis
      this.portalUniforms.uRippleOpacity.value = 0
      this.portalUniforms.uFootGlowOpacity.value = 0.16 * vis
      this.beamUniforms.uOpacity.value = 0
      this.scanUniforms.uOpacity.value = 0
      this.scanRing.visible = false
      this.particleUniforms.uOpacity.value = portalFade * 0.32 * vis
      this.petalUniforms.uCelebrateTime.value = this.celebrateElapsed
      this.petalUniforms.uOpacity.value = petalFade * 0.85 * vis
    }

    this.contactShadowMesh.visible = this.contactShadowUniforms.uOpacity.value > 0.003
    this.portalMesh.visible =
      this.portalUniforms.uPortalOpacity.value > 0.003 ||
      this.portalUniforms.uRippleOpacity.value > 0.003 ||
      this.portalUniforms.uFootGlowOpacity.value > 0.003
    this.beamMesh.visible = this.beamUniforms.uOpacity.value > 0.003
    if (this.particles) {
      this.particles.visible = this.particleUniforms.uOpacity.value > 0.003
    }
    if (this.petals) {
      this.petals.visible = this.petalUniforms.uOpacity.value > 0.003
    }
  }

  reset(): void {
    this.elapsed = 0
    this.postAppearElapsed = 0
    this.celebrateElapsed = 0
    this.wasAppearing = false
    this.celebrationTriggered = false

    this.contactShadowUniforms.uOpacity.value = 0
    this.portalUniforms.uPortalOpacity.value = 0
    this.portalUniforms.uPortalOpen.value = 0
    this.portalUniforms.uCloudGlow.value = 0
    this.portalUniforms.uRippleOpacity.value = 0
    this.portalUniforms.uFootGlowOpacity.value = 0
    this.beamUniforms.uOpacity.value = 0
    this.scanUniforms.uOpacity.value = 0
    this.particleUniforms.uOpacity.value = 0
    this.petalUniforms.uOpacity.value = 0

    this.contactShadowMesh.visible = false
    this.portalMesh.visible = false
    this.beamMesh.visible = false
    this.scanRing.visible = false
    if (this.particles) this.particles.visible = false
    if (this.petals) this.petals.visible = false
  }

  dispose(): void {
    this.contactShadowMesh.geometry.dispose()
    ;(this.contactShadowMesh.material as THREE.Material).dispose()
    this.portalMesh.geometry.dispose()
    ;(this.portalMesh.material as THREE.Material).dispose()
    this.beamMesh.geometry.dispose()
    ;(this.beamMesh.material as THREE.Material).dispose()
    this.scanRing.geometry.dispose()
    ;(this.scanRing.material as THREE.Material).dispose()
    this.particleGeo?.dispose()
    this.particleMat.dispose()
    this.petalGeo?.dispose()
    this.petalMat.dispose()
    this.group.clear()
  }
}
