/**
 * Adapted from https://github.com/toddegray/fireworks (index.html)
 * MIT License — Copyright (c) 2026 Todd Gray
 *
 * Modular Three.js AR fireworks system integrated into TargetAnchor:
 * - Preserves the Structure-of-Arrays (SoA) particle pool, 12-frame trail ring buffer,
 *   additive sharp star-head ShaderMaterial, LineSegments comet trails, and all 12 aerial
 *   shell burst types (peony, chrysanthemum, willow, ring, crossette, palm, glitter,
 *   dahlia, pistil, spider, kamuro, multibreak).
 * - Removes standalone renderer, camera, scene, black background, starfield, and RAF loop.
 * - Uses HOLOLAB palette (cyan, gold, white, violet), finite 8s celebratory show, and
 *   quality presets (low / medium / high) with deterministic cleanup on completion/replay.
 */
import * as THREE from 'three'
import type { QualityPreset } from '../config/InvitationConfig'

type RgbTuple = readonly [number, number, number]
type ShellType =
  | 'peony'
  | 'chrysanthemum'
  | 'willow'
  | 'ring'
  | 'crossette'
  | 'palm'
  | 'glitter'
  | 'dahlia'
  | 'pistil'
  | 'spider'
  | 'kamuro'
  | 'multibreak'
type LiftStyle = 'spark' | 'dim' | 'colored' | 'faint'

interface ShellSpec {
  in: number
  stars: [number, number]
  spread: [number, number]
  rise: [number, number]
  life: [number, number]
  w: number
}

interface Rocket {
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
  type: ShellType
  palette: readonly RgbTuple[]
  shell: ShellSpec
  lift: LiftStyle
  liftCol: RgbTuple
}

interface ScheduledFire {
  at: number
  fn: () => void
}

interface SpawnOptions {
  size?: number
  drag?: number
  grav?: number
  wind?: number
  twinkle?: boolean
  splitIn?: number
  trail?: number
}

interface QualitySettings {
  maxParticles: number
  starScale: number
}

const QUALITY_SETTINGS: Record<QualityPreset, QualitySettings> = {
  low: { maxParticles: 2400, starScale: 0.28 },
  medium: { maxParticles: 4800, starScale: 0.42 },
  high: { maxParticles: 7500, starScale: 0.58 },
}

// Deep high-contrast pyrotechnic palette that stays vivid over bright AR camera feeds
const C = {
  cyan: [0, 185, 255] as const,
  gold: [255, 160, 0] as const,
  violet: [155, 40, 255] as const,
  rose: [255, 30, 120] as const,
  white: [255, 225, 130] as const,
}

const PALETTES: readonly (readonly RgbTuple[])[] = [
  [C.cyan, C.gold],
  [C.violet, C.rose],
  [C.cyan, C.violet],
  [C.gold, C.rose],
  [C.cyan, C.white],
  [C.gold, C.white],
  [C.violet, C.gold],
  [C.cyan, C.gold, C.violet, C.rose],
]

const SHELLS: readonly ShellSpec[] = [
  { in: 3, stars: [140, 190], spread: [33, 38], rise: [42, 66], life: [1.4, 2.0], w: 5.0 },
  { in: 4, stars: [180, 240], spread: [35, 40], rise: [48, 78], life: [1.5, 2.1], w: 6.0 },
  { in: 5, stars: [230, 310], spread: [37, 43], rise: [54, 90], life: [1.7, 2.3], w: 5.0 },
  { in: 6, stars: [300, 400], spread: [40, 46], rise: [60, 100], life: [1.9, 2.5], w: 4.0 },
  { in: 8, stars: [400, 540], spread: [43, 50], rise: [68, 110], life: [2.1, 2.8], w: 2.0 },
  { in: 10, stars: [540, 720], spread: [47, 54], rise: [76, 118], life: [2.4, 3.1], w: 1.0 },
  { in: 12, stars: [720, 950], spread: [51, 58], rise: [84, 126], life: [2.7, 3.5], w: 0.6 },
]

const TYPES: readonly ShellType[] = [
  'peony',
  'chrysanthemum',
  'chrysanthemum',
  'willow',
  'willow',
  'kamuro',
  'kamuro',
  'crossette',
  'palm',
  'spider',
  'dahlia',
  'pistil',
  'glitter',
]
const FINALE_TYPES: readonly ShellType[] = [
  'willow',
  'willow',
  'kamuro',
  'kamuro',
  'crossette',
  'palm',
  'chrysanthemum',
  'peony',
]
const LIFTS: readonly LiftStyle[] = ['spark', 'spark', 'spark', 'dim', 'colored', 'faint']

const TL = 12
const GY = 9
const LAUNCH_DURATION_SEC = 5.0

const rand = (a: number, b: number) => a + Math.random() * (b - a)
const pick = <T,>(a: readonly T[]): T => a[(Math.random() * a.length) | 0]
const chance = (p: number) => Math.random() < p

function uDir(): [number, number, number] {
  const u = rand(-1, 1)
  const t = rand(0, 6.2831853)
  const s = Math.sqrt(1 - u * u)
  return [Math.cos(t) * s, u, Math.sin(t) * s]
}

function shellOf(inch: number): ShellSpec {
  return SHELLS.find((s) => s.in === inch) ?? SHELLS[3]
}

function pickShell(minIn = 0): ShellSpec {
  const pool = minIn ? SHELLS.filter((s) => s.in >= minIn) : SHELLS
  let tw = 0
  for (const s of pool) tw += s.w
  let r = Math.random() * tw
  for (const s of pool) {
    r -= s.w
    if (r <= 0) return s
  }
  return pool[pool.length - 1]
}

export class FireworksEffect {
  readonly group: THREE.Group

  private quality: QualityPreset
  private maxParticles = 0
  private starScale = 0.6

  // SoA buffers
  private pos!: Float32Array
  private ppos!: Float32Array
  private col!: Float32Array
  private alp!: Float32Array
  private siz!: Float32Array
  private vel!: Float32Array
  private base!: Float32Array
  private bsz!: Float32Array
  private life!: Float32Array
  private maxl!: Float32Array
  private drg!: Float32Array
  private grv!: Float32Array
  private wnd!: Float32Array
  private twk!: Uint8Array
  private pha!: Float32Array
  private flk!: Float32Array
  private spl!: Float32Array
  private spd_!: Uint8Array
  private hist!: Float32Array
  private ptl!: Uint8Array
  private lpos!: Float32Array
  private lcol!: Float32Array
  private lalp!: Float32Array

  private geo: THREE.BufferGeometry | null = null
  private mat: THREE.ShaderMaterial | null = null
  private points: THREE.Points | null = null
  private lgeo: THREE.BufferGeometry | null = null
  private lmat: THREE.ShaderMaterial | null = null
  private lines: THREE.LineSegments | null = null

  private count = 0
  private frameN = 0
  private now = 0
  private active = false
  private paused = false
  private triggeredInRun = false
  private showCompleted = false
  private windSign = 1
  private rockets: Rocket[] = []
  private timers: ScheduledFire[] = []

  // Scratch vectors (zero per-frame allocations)
  private readonly _v = new THREE.Vector3()
  private readonly _a = new THREE.Vector3()
  private readonly _b = new THREE.Vector3()
  private readonly _up = new THREE.Vector3()

  constructor(quality: QualityPreset = 'medium') {
    this.group = new THREE.Group()
    this.group.name = 'HololabFireworksEffect'
    // Positioned right over the card center where the avatar just disappeared
    this.group.position.set(0, 0.22, 0)
    // Scale 100-unit aerial coordinates cleanly to AR card dimensions
    this.group.scale.setScalar(0.022)
    this.group.visible = false

    this.quality = quality
    this.allocateBuffers(quality)
  }

  private allocateBuffers(quality: QualityPreset): void {
    this.disposeBuffers()

    const cfg = QUALITY_SETTINGS[quality]
    this.maxParticles = cfg.maxParticles
    this.starScale = cfg.starScale
    const MAX = this.maxParticles

    this.pos = new Float32Array(MAX * 3)
    this.ppos = new Float32Array(MAX * 3)
    this.col = new Float32Array(MAX * 3)
    this.alp = new Float32Array(MAX)
    this.siz = new Float32Array(MAX)
    this.vel = new Float32Array(MAX * 3)
    this.base = new Float32Array(MAX * 3)
    this.bsz = new Float32Array(MAX)
    this.life = new Float32Array(MAX)
    this.maxl = new Float32Array(MAX)
    this.drg = new Float32Array(MAX)
    this.grv = new Float32Array(MAX)
    this.wnd = new Float32Array(MAX)
    this.twk = new Uint8Array(MAX)
    this.pha = new Float32Array(MAX)
    this.flk = new Float32Array(MAX)
    this.spl = new Float32Array(MAX)
    this.spd_ = new Uint8Array(MAX)
    this.hist = new Float32Array(MAX * TL * 3)
    this.ptl = new Uint8Array(MAX)
    this.lpos = new Float32Array(MAX * 6)
    this.lcol = new Float32Array(MAX * 6)
    this.lalp = new Float32Array(MAX * 2)

    this.geo = new THREE.BufferGeometry()
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage))
    this.geo.setAttribute('aColor', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage))
    this.geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.alp, 1).setUsage(THREE.DynamicDrawUsage))
    this.geo.setAttribute('aSize', new THREE.BufferAttribute(this.siz, 1).setUsage(THREE.DynamicDrawUsage))
    this.geo.setDrawRange(0, 0)

    const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2)
    this.mat = new THREE.ShaderMaterial({
      transparent: true,
      depthTest: true,
      depthWrite: false,
      toneMapped: false,
      blending: THREE.NormalBlending,
      uniforms: {
        uDpr: { value: dpr },
      },
      vertexShader: `
        attribute float aSize;
        attribute vec3 aColor;
        attribute float aAlpha;
        uniform float uDpr;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vColor = aColor;
          vAlpha = aAlpha;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = clamp(aSize * uDpr * (1.55 / max(0.45, -mv.z)), 1.5 * uDpr, 4.2 * uDpr);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: `
        precision highp float;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vec2 uv = gl_PointCoord - 0.5;
          float r2 = dot(uv, uv) * 4.0;
          if (r2 > 1.0) discard;
          // High-contrast sharp spark core + subtle diffraction glint so colors pop in bright AR lighting
          float core = exp(-r2 * 22.0);
          float halo = exp(-r2 * 5.5) * 0.55;
          float spike = (exp(-abs(uv.x) * 30.0) * exp(-abs(uv.y) * 9.0)
            + exp(-abs(uv.y) * 30.0) * exp(-abs(uv.x) * 9.0)) * 0.4;
          vec3 col = mix(vColor, vec3(1.0, 0.96, 0.88), core * 0.16);
          float alpha = clamp((core + halo + spike) * vAlpha * 1.45, 0.0, 1.0);
          gl_FragColor = vec4(col, alpha);
        }
      `,
    })

    this.points = new THREE.Points(this.geo, this.mat)
    this.points.frustumCulled = false
    this.group.add(this.points)

    this.lgeo = new THREE.BufferGeometry()
    this.lgeo.setAttribute('position', new THREE.BufferAttribute(this.lpos, 3).setUsage(THREE.DynamicDrawUsage))
    this.lgeo.setAttribute('aColor', new THREE.BufferAttribute(this.lcol, 3).setUsage(THREE.DynamicDrawUsage))
    this.lgeo.setAttribute('aAlpha', new THREE.BufferAttribute(this.lalp, 1).setUsage(THREE.DynamicDrawUsage))
    this.lgeo.setDrawRange(0, 0)

    this.lmat = new THREE.ShaderMaterial({
      transparent: true,
      toneMapped: false,
      depthTest: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      vertexShader: `
        attribute vec3 aColor;
        attribute float aAlpha;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vColor = aColor;
          vAlpha = aAlpha;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        precision mediump float;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          gl_FragColor = vec4(vColor, clamp(vAlpha * 1.35, 0.0, 1.0));
        }
      `,
    })

    this.lines = new THREE.LineSegments(this.lgeo, this.lmat)
    this.lines.frustumCulled = false
    this.group.add(this.lines)
  }

  private disposeBuffers(): void {
    if (this.points) {
      this.group.remove(this.points)
      this.points = null
    }
    if (this.lines) {
      this.group.remove(this.lines)
      this.lines = null
    }
    this.geo?.dispose()
    this.mat?.dispose()
    this.lgeo?.dispose()
    this.lmat?.dispose()
    this.geo = null
    this.mat = null
    this.lgeo = null
    this.lmat = null
  }

  setQuality(quality: QualityPreset): void {
    if (quality === this.quality && this.geo) return
    this.quality = quality
    const wasActive = this.active
    this.reset()
    this.allocateBuffers(quality)
    if (wasActive) {
      this.trigger()
    }
  }

  getQuality(): QualityPreset {
    return this.quality
  }

  getActiveParticleCount(): number {
    return this.count
  }

  isRunning(): boolean {
    return this.active
  }

  isComplete(): boolean {
    return this.showCompleted
  }

  hasTriggeredInRun(): boolean {
    return this.triggeredInRun
  }

  /**
   * Triggers a finite (~8–9s) choreographed HOLOLAB celebration show.
   * Guarded so it cannot be triggered multiple times before `reset()`.
   */
  trigger(): boolean {
    if (this.triggeredInRun) return false
    this.triggeredInRun = true
    this.active = true
    this.paused = false
    this.showCompleted = false
    this.now = 0
    this.frameN = 0
    this.count = 0
    this.rockets = []
    this.timers = []
    this.windSign = Math.random() < 0.5 ? 1 : -1
    this.group.visible = true

    this.choreographShow()
    return true
  }

  setPaused(paused: boolean): void {
    this.paused = paused
  }

  reset(): void {
    this.active = false
    this.paused = false
    this.triggeredInRun = false
    this.showCompleted = false
    this.now = 0
    this.frameN = 0
    this.count = 0
    this.rockets = []
    this.timers = []
    this.group.visible = false
    this.geo?.setDrawRange(0, 0)
    this.lgeo?.setDrawRange(0, 0)
  }

  private choreographShow(): void {
    // Centered right over the spot where the avatar just disappeared
    const xrCenter = () => rand(-22, 22)
    const zr = () => rand(-8, 8)

    // 1. Opening centerpiece + symmetric volley (0.0s - 1.2s)
    this.fire(0.05, 0, 0, shellOf(4), [C.cyan, C.gold], 'chrysanthemum')
    this.fire(0.25, -16, zr(), shellOf(3), [C.violet, C.rose], 'peony')
    this.fire(0.45, 16, zr(), shellOf(3), [C.cyan, C.white], 'glitter')

    // 2. Choreographed color theme & volley (1.2s - 2.9s)
    this.fire(1.2, -14, zr(), shellOf(5), [C.violet, C.cyan], 'pistil')
    this.fire(1.5, 14, zr(), shellOf(5), [C.gold, C.rose], 'crossette')
    this.fire(2.0, -22, zr(), shellOf(4), [C.cyan, C.gold], 'dahlia')
    this.fire(2.25, 22, zr(), shellOf(4), [C.rose, C.violet], 'spider')
    this.fire(2.7, 0, 0, shellOf(6), [C.gold, C.cyan, C.rose], 'ring')

    // 3. Grand Finale (3.1s - 4.8s)
    const finaleCount = this.quality === 'low' ? 5 : this.quality === 'medium' ? 7 : 9
    for (let i = 0; i < finaleCount; i++) {
      const t = 3.1 + (i / finaleCount) * 1.6 + rand(0, 0.1)
      const sh = i % 3 === 0 ? shellOf(6) : pick([shellOf(3), shellOf(4), shellOf(5)])
      this.fire(t, xrCenter(), zr(), sh, pick(PALETTES), pick(FINALE_TYPES))
    }
    // Centerpiece kamuro + willow finale crowns
    this.fire(4.5, -12, 0, shellOf(6), [C.gold, C.rose], 'kamuro')
    this.fire(4.7, 12, 0, shellOf(6), [C.cyan, C.violet], 'willow')
  }

  private fire(
    at: number,
    x: number,
    z: number,
    shell: ShellSpec,
    palette: readonly RgbTuple[],
    type: ShellType,
  ): void {
    this.timers.push({
      at,
      fn: () => this.launch(x, z, shell, palette, type),
    })
  }

  private launch(
    x: number,
    z: number,
    shell?: ShellSpec,
    palette?: readonly RgbTuple[],
    type?: ShellType,
  ): void {
    const sh = shell ?? pickShell()
    const apexY = rand(sh.rise[0], sh.rise[1])
    const pal = palette ?? pick(PALETTES)
    this.rockets.push({
      x,
      y: 0,
      z,
      vx: rand(-2.5, 2.5),
      vy: Math.sqrt(2 * GY * apexY),
      vz: rand(-2.5, 2.5),
      type: type ?? (chance(0.04) ? 'ring' : pick(TYPES)),
      palette: pal,
      shell: sh,
      lift: pick(LIFTS),
      liftCol: pick(pal),
    })
  }

  private spawn(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    rgb: RgbTuple,
    lifeSec: number,
    o: SpawnOptions = {},
  ): void {
    if (this.count >= this.maxParticles) return
    const i = this.count++
    const i3 = i * 3
    this.pos[i3] = x
    this.pos[i3 + 1] = y
    this.pos[i3 + 2] = z
    this.ppos[i3] = x
    this.ppos[i3 + 1] = y
    this.ppos[i3 + 2] = z
    for (let k = 0; k < TL; k++) {
      const h = (i * TL + k) * 3
      this.hist[h] = x
      this.hist[h + 1] = y
      this.hist[h + 2] = z
    }
    this.vel[i3] = vx
    this.vel[i3 + 1] = vy
    this.vel[i3 + 2] = vz
    this.base[i3] = rgb[0] / 255
    this.base[i3 + 1] = rgb[1] / 255
    this.base[i3 + 2] = rgb[2] / 255
    this.life[i] = lifeSec
    this.maxl[i] = lifeSec
    this.bsz[i] = o.size ?? 4.6
    this.drg[i] = o.drag ?? 1.2
    this.grv[i] = o.grav ?? 1
    this.wnd[i] = o.wind ?? 1
    this.twk[i] = o.twinkle ? 1 : 0
    this.pha[i] = rand(0, 6.2831853)
    this.flk[i] = rand(7, 14)
    this.spl[i] = o.splitIn ?? 0
    this.spd_[i] = 0
    this.ptl[i] = Math.max(1, Math.min(TL - 1, o.trail ?? 2))
  }

  private copyP(a: number, b: number): void {
    const a3 = a * 3
    const b3 = b * 3
    for (let k = 0; k < 3; k++) {
      this.pos[b3 + k] = this.pos[a3 + k]
      this.ppos[b3 + k] = this.ppos[a3 + k]
      this.vel[b3 + k] = this.vel[a3 + k]
      this.base[b3 + k] = this.base[a3 + k]
    }
    this.bsz[b] = this.bsz[a]
    this.life[b] = this.life[a]
    this.maxl[b] = this.maxl[a]
    this.drg[b] = this.drg[a]
    this.grv[b] = this.grv[a]
    this.wnd[b] = this.wnd[a]
    this.twk[b] = this.twk[a]
    this.pha[b] = this.pha[a]
    this.flk[b] = this.flk[a]
    this.spl[b] = this.spl[a]
    this.spd_[b] = this.spd_[a]
    const baseSrc = a * TL * 3
    const baseDst = b * TL * 3
    for (let k = 0; k < TL * 3; k++) {
      this.hist[baseDst + k] = this.hist[baseSrc + k]
    }
    this.ptl[b] = this.ptl[a]
  }

  private burst(
    x: number,
    y: number,
    z: number,
    pal: readonly RgbTuple[],
    type: ShellType,
    shellInput?: ShellSpec,
  ): void {
    const shell = shellInput ?? pickShell()
    const stars = (rand(shell.stars[0], shell.stars[1]) * this.starScale) | 0
    const spread = rand(shell.spread[0], shell.spread[1])
    const dur = () => rand(shell.life[0], shell.life[1])
    const dsize = 4.6
    const col1 = () => pick(pal)
    const q = this.count > this.maxParticles * 0.72 ? 0.5 : 1
    const N = (n: number) => Math.max(6, (n * q) | 0)

    if (type === 'peony') {
      const n = N(stars)
      for (let k = 0; k < n; k++) {
        const d = uDir()
        const v = spread * rand(0.9, 1.02)
        this.spawn(x, y, z, d[0] * v, d[1] * v, d[2] * v, col1(), dur(), { size: dsize, drag: 1.5, trail: 2 })
      }
    } else if (type === 'chrysanthemum') {
      const n = N(stars)
      const c = col1()
      for (let k = 0; k < n; k++) {
        const d = uDir()
        const v = spread * rand(0.85, 1.0)
        this.spawn(x, y, z, d[0] * v, d[1] * v, d[2] * v, c, dur() * 1.25, { size: dsize, drag: 1.05, trail: 10 })
      }
    } else if (type === 'willow') {
      const c = pick([C.gold, C.cyan, C.white])
      const n = N((stars * 0.7) | 0)
      for (let k = 0; k < n; k++) {
        const d = uDir()
        const v = spread * 0.55 * rand(0.8, 1.0)
        this.spawn(x, y, z, d[0] * v, d[1] * v, d[2] * v, c, dur() * 1.25, {
          size: dsize,
          drag: 0.6,
          grav: 1.0,
          wind: 1.6,
          trail: 11,
        })
      }
    } else if (type === 'ring') {
      const n = N(Math.min(stars, 30 + shell.in * 18))
      const c = col1()
      this._a.set(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize()
      this._b.crossVectors(this._a, this._v.set(rand(-1, 1), rand(-1, 1), rand(-1, 1))).normalize()
      for (let k = 0; k < n; k++) {
        const ang = (k / n) * 6.2831853
        const cx = Math.cos(ang)
        const sy = Math.sin(ang)
        this.spawn(
          x,
          y,
          z,
          (this._a.x * cx + this._b.x * sy) * spread,
          (this._a.y * cx + this._b.y * sy) * spread,
          (this._a.z * cx + this._b.z * sy) * spread,
          c,
          dur(),
          { size: dsize, drag: 1.1, trail: 3 },
        )
      }
    } else if (type === 'crossette') {
      const n = N(Math.max(12, (stars * 0.14) | 0))
      const c = col1()
      for (let k = 0; k < n; k++) {
        const d = uDir()
        const v = spread * 0.85 * rand(0.8, 1.0)
        this.spawn(x, y, z, d[0] * v, d[1] * v, d[2] * v, c, dur(), {
          size: dsize,
          drag: 0.9,
          splitIn: rand(0.55, 0.85),
          trail: 7,
        })
      }
    } else if (type === 'palm') {
      const n = N(6 + (shell.in | 0))
      const c = pick([C.gold, C.cyan])
      for (let k = 0; k < n; k++) {
        const a = rand(0, 6.2831853)
        const r = rand(0.2, 0.7)
        const v = spread * 1.25 * rand(0.85, 1.05)
        this.spawn(
          x,
          y,
          z,
          Math.cos(a) * r * v,
          (1 - r) * v + rand(6, 14),
          Math.sin(a) * r * v,
          c,
          dur() * 1.15,
          { size: dsize, drag: 0.55, grav: 1.2, wind: 1.2, trail: 10 },
        )
      }
    } else if (type === 'glitter') {
      const n = N(stars)
      const c = col1()
      for (let k = 0; k < n; k++) {
        const d = uDir()
        const v = spread * 0.6 * Math.random()
        this.spawn(x, y, z, d[0] * v, d[1] * v, d[2] * v, c, dur(), {
          size: dsize,
          twinkle: true,
          grav: 0.7,
          trail: 3,
        })
      }
    } else if (type === 'dahlia') {
      const n = N((stars * 0.5) | 0)
      const c = col1()
      for (let k = 0; k < n; k++) {
        const d = uDir()
        const v = spread * 1.25 * rand(0.92, 1.05)
        this.spawn(x, y, z, d[0] * v, d[1] * v, d[2] * v, c, dur() * 1.2, { size: dsize, drag: 0.9, trail: 8 })
      }
    } else if (type === 'pistil') {
      const outer = col1()
      const inner = pick([C.white, C.gold, C.cyan, C.violet])
      const no = N((stars * 0.7) | 0)
      for (let k = 0; k < no; k++) {
        const d = uDir()
        const v = spread * rand(0.9, 1.02)
        this.spawn(x, y, z, d[0] * v, d[1] * v, d[2] * v, outer, dur(), { size: dsize, drag: 1.5, trail: 3 })
      }
      const ni = N((stars * 0.35) | 0)
      for (let k = 0; k < ni; k++) {
        const d = uDir()
        const v = spread * 0.45 * rand(0.8, 1.0)
        this.spawn(x, y, z, d[0] * v, d[1] * v, d[2] * v, inner, dur() * 0.9, { size: dsize, drag: 1.7, trail: 2 })
      }
    } else if (type === 'spider') {
      const n = N((stars * 0.5) | 0)
      const c = col1()
      for (let k = 0; k < n; k++) {
        const d = uDir()
        const v = spread * 1.6 * rand(0.95, 1.05)
        this.spawn(x, y, z, d[0] * v, d[1] * v, d[2] * v, c, dur() * 0.9, {
          size: dsize,
          drag: 2.3,
          grav: 0.9,
          trail: 8,
        })
      }
    } else if (type === 'kamuro') {
      const c = pick([C.gold, C.white])
      const n = N((stars * 0.85) | 0)
      for (let k = 0; k < n; k++) {
        const d = uDir()
        const v = spread * 0.7 * rand(0.85, 1.0)
        this.spawn(x, y, z, d[0] * v, d[1] * v, d[2] * v, c, dur() * 1.35, {
          size: dsize,
          twinkle: true,
          drag: 0.55,
          grav: 1.0,
          wind: 1.5,
          trail: 11,
        })
      }
    } else if (type === 'multibreak') {
      const idx = SHELLS.indexOf(shell)
      const sub = SHELLS[Math.max(0, idx - 2)]
      this.burst(x, y, z, pal, pick(['peony', 'chrysanthemum', 'ring']), shell)
      const b = 2 + ((Math.random() * 2) | 0)
      for (let k = 0; k < b; k++) {
        const dx = rand(-16, 16)
        const dy = rand(-12, 8)
        const dz = rand(-6, 6)
        const p2 = pick(PALETTES)
        this.timers.push({
          at: this.now + rand(0.35, 0.85),
          fn: () => this.burst(x + dx, y + dy, z + dz, p2, pick(['peony', 'glitter', 'ring']), sub),
        })
      }
    }
  }

  private crossetteSplit(i: number): void {
    const i3 = i * 3
    this._v.set(this.vel[i3], this.vel[i3 + 1], this.vel[i3 + 2])
    this._up.set(0, 1, 0)
    if (Math.abs(this._v.y) > 0.9 * this._v.length()) this._up.set(1, 0, 0)
    this._a.crossVectors(this._v, this._up).normalize()
    this._b.crossVectors(this._v, this._a).normalize()
    const rgb: RgbTuple = [this.base[i3] * 255, this.base[i3 + 1] * 255, this.base[i3 + 2] * 255]
    const sp = 16
    for (const s of [1, -1]) {
      for (const P of [this._a, this._b]) {
        this.spawn(
          this.pos[i3],
          this.pos[i3 + 1],
          this.pos[i3 + 2],
          this.vel[i3] * 0.3 + P.x * s * sp,
          this.vel[i3 + 1] * 0.3 + P.y * s * sp,
          this.vel[i3 + 2] * 0.3 + P.z * s * sp,
          rgb,
          rand(0.6, 1.0),
          { size: 3.8 },
        )
      }
    }
  }

  update(dtRaw: number): void {
    if (!this.active || this.paused) return
    const dt = Math.min(0.05, Math.max(0, dtRaw))
    this.now += dt

    const gust = 2.4 + 0.8 * Math.sin(this.now * 0.05) + 0.4 * Math.sin(this.now * 0.13)
    const windX = this.windSign * gust

    for (let i = this.timers.length - 1; i >= 0; i--) {
      if (this.timers[i].at <= this.now) {
        this.timers[i].fn()
        this.timers.splice(i, 1)
      }
    }

    for (let i = this.rockets.length - 1; i >= 0; i--) {
      const r = this.rockets[i]
      r.vy -= GY * dt
      r.x += r.vx * dt
      r.y += r.vy * dt
      r.z += r.vz * dt

      let emit = true
      let tcol: RgbTuple = C.gold
      let tsize = 3.8
      let tlife = rand(0.18, 0.4)
      if (r.lift === 'dim') {
        emit = chance(0.5)
        tsize = 3.2
        tlife = rand(0.12, 0.28)
      } else if (r.lift === 'faint') {
        emit = chance(0.25)
        tsize = 3.0
        tcol = C.cyan
        tlife = rand(0.1, 0.22)
      } else if (r.lift === 'colored') {
        tcol = r.liftCol
        tsize = 3.4
      }
      if (emit) {
        this.spawn(r.x, r.y, r.z, rand(-3, 3), rand(-3, 2), rand(-3, 3), tcol, tlife, {
          size: tsize,
          drag: 1.8,
          grav: 0.5,
        })
      }
      if (r.vy <= 0) {
        this.burst(r.x, r.y, r.z, r.palette, r.type, r.shell)
        this.rockets.splice(i, 1)
      }
    }

    const writeSlot = this.frameN % TL
    for (let i = 0; i < this.count;) {
      const i3 = i * 3
      this.ppos[i3] = this.pos[i3]
      this.ppos[i3 + 1] = this.pos[i3 + 1]
      this.ppos[i3 + 2] = this.pos[i3 + 2]

      let vx = this.vel[i3]
      let vy = this.vel[i3 + 1]
      let vz = this.vel[i3 + 2]
      vy -= GY * this.grv[i] * dt
      vx += windX * this.wnd[i] * dt
      const damp = Math.exp(-this.drg[i] * dt)
      vx *= damp
      vy *= damp
      vz *= damp
      this.vel[i3] = vx
      this.vel[i3 + 1] = vy
      this.vel[i3 + 2] = vz

      this.pos[i3] += vx * dt
      this.pos[i3 + 1] += vy * dt
      this.pos[i3 + 2] += vz * dt
      this.life[i] -= dt

      if (this.spl[i] > 0 && this.spd_[i] === 0) {
        this.spl[i] -= dt
        if (this.spl[i] <= 0) {
          this.spd_[i] = 1
          this.crossetteSplit(i)
        }
      }

      if (this.life[i] <= 0 || this.pos[i3 + 1] < 0) {
        const j = this.count - 1
        if (i !== j) this.copyP(j, i)
        this.count--
        continue
      }

      const lr = this.life[i] / this.maxl[i]
      let alpha = Math.min(1, lr * 2.0)
      if (this.twk[i]) {
        if (lr < 0.85) alpha *= 0.15 + 0.85 * Math.abs(Math.sin(this.now * 26 + this.pha[i]))
      } else if (lr < 0.3) {
        alpha *= 0.3 + 0.7 * Math.abs(Math.sin(this.now * this.flk[i] + this.pha[i]))
      }
      if (this.pos[i3 + 1] < 14) {
        alpha *= Math.max(0, this.pos[i3 + 1] / 14)
      }
      alpha = Math.max(0, Math.min(1, alpha))

      const cr = this.base[i3]
      const cg = this.base[i3 + 1]
      const cb = this.base[i3 + 2]
      this.col[i3] = cr
      this.col[i3 + 1] = cg
      this.col[i3 + 2] = cb
      this.alp[i] = alpha
      this.siz[i] = this.bsz[i] * (0.5 + 0.5 * lr)

      const readSlot = (((this.frameN - this.ptl[i]) % TL) + TL) % TL
      const rb = (i * TL + readSlot) * 3
      const wb = (i * TL + writeSlot) * 3
      const l6 = i * 6
      const l2 = i * 2
      this.lpos[l6] = this.hist[rb]
      this.lpos[l6 + 1] = this.hist[rb + 1]
      this.lpos[l6 + 2] = this.hist[rb + 2]
      this.lpos[l6 + 3] = this.pos[i3]
      this.lpos[l6 + 4] = this.pos[i3 + 1]
      this.lpos[l6 + 5] = this.pos[i3 + 2]
      this.lcol[l6] = cr
      this.lcol[l6 + 1] = cg
      this.lcol[l6 + 2] = cb
      this.lcol[l6 + 3] = cr
      this.lcol[l6 + 4] = cg
      this.lcol[l6 + 5] = cb
      this.lalp[l2] = 0
      this.lalp[l2 + 1] = alpha * 0.95
      this.hist[wb] = this.pos[i3]
      this.hist[wb + 1] = this.pos[i3 + 1]
      this.hist[wb + 2] = this.pos[i3 + 2]
      i++
    }

    if (this.geo && this.lgeo) {
      this.geo.setDrawRange(0, this.count)
      ;(this.geo.attributes.position as THREE.BufferAttribute).needsUpdate = true
      ;(this.geo.attributes.aColor as THREE.BufferAttribute).needsUpdate = true
      ;(this.geo.attributes.aAlpha as THREE.BufferAttribute).needsUpdate = true
      ;(this.geo.attributes.aSize as THREE.BufferAttribute).needsUpdate = true

      this.lgeo.setDrawRange(0, this.count * 2)
      ;(this.lgeo.attributes.position as THREE.BufferAttribute).needsUpdate = true
      ;(this.lgeo.attributes.aColor as THREE.BufferAttribute).needsUpdate = true
      ;(this.lgeo.attributes.aAlpha as THREE.BufferAttribute).needsUpdate = true
    }

    this.frameN++

    // Mark show complete once all scheduled launches and particles have faded out
    if (
      this.now > LAUNCH_DURATION_SEC + 1.2 &&
      this.timers.length === 0 &&
      this.rockets.length === 0 &&
      this.count === 0
    ) {
      this.active = false
      this.showCompleted = true
      this.group.visible = false
    }
  }

  dispose(): void {
    this.reset()
    this.disposeBuffers()
    this.group.clear()
  }
}
