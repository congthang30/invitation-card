import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')

function assert(cond, message) {
  if (!cond) {
    throw new Error(`Asset verification failed: ${message}`)
  }
}

function verifyGlb() {
  const glbPath = path.join(ROOT, 'assets/models/avatar.glb')
  const inspPath = path.join(ROOT, 'assets/models/avatar-inspection.json')
  assert(fs.existsSync(glbPath), 'Missing assets/models/avatar.glb')
  assert(fs.existsSync(inspPath), 'Missing assets/models/avatar-inspection.json')

  const buf = fs.readFileSync(glbPath)
  assert(buf.length < 15 * 1024 * 1024, `GLB too large (${buf.length} bytes)`)
  assert(buf.readUInt32LE(0) === 0x46546c67, 'Invalid GLB magic header')

  const chunkLen = buf.readUInt32LE(12)
  const gltf = JSON.parse(buf.subarray(20, 20 + chunkLen).toString('utf8'))
  const skin = gltf.skins?.[0]
  const morphMesh = gltf.meshes?.find((m) => (m.extras?.targetNames?.length ?? 0) > 0) ?? gltf.meshes?.[0]
  const prim = morphMesh?.primitives?.[0]
  const targetNames = morphMesh?.extras?.targetNames ?? []

  assert((skin?.joints?.length ?? 0) >= 50, `Expected full skeleton (>= 50 joints), got ${skin?.joints?.length}`)
  assert(prim?.attributes?.JOINTS_0 !== undefined, 'Missing JOINTS_0')
  assert(prim?.attributes?.WEIGHTS_0 !== undefined, 'Missing WEIGHTS_0')
  assert(targetNames.length === 52, `Expected 52 ARKit morph target names, got ${targetNames.length}`)
  assert((gltf.extensionsUsed ?? []).includes('KHR_texture_basisu'), 'Missing KHR_texture_basisu extension')
  const images = gltf.images ?? []
  assert(images.length > 0 && images.every((im) => im.mimeType === 'image/ktx2'), 'Expected all textures compressed as image/ktx2')

  const inspection = JSON.parse(fs.readFileSync(inspPath, 'utf8'))
  assert(inspection.arkitPresentCount === 52, 'Inspection arkitPresentCount !== 52')
  assert(inspection.arkitMissingCount === 0, 'Inspection arkitMissingCount !== 0')

  return {
    glbSizeMB: Number((buf.length / (1024 * 1024)).toFixed(2)),
    joints: skin.joints.length,
    morphTargets: targetNames.length,
    ktx2Textures: images.length,
  }
}

function verifyAudio() {
  const mp3Path = path.join(ROOT, 'assets/audio/invitation.mp3')
  const wavPath = path.join(ROOT, 'assets/audio/invitation.wav')
  assert(fs.existsSync(mp3Path), 'Missing assets/audio/invitation.mp3')
  assert(fs.existsSync(wavPath), 'Missing assets/audio/invitation.wav')
  assert(fs.statSync(mp3Path).size > 10000, 'MP3 file unexpectedly small')

  const probe = (p) =>
    JSON.parse(
      execFileSync(
        'ffprobe',
        ['-v', 'error', '-show_entries', 'stream=codec_name,sample_rate,channels,duration', '-of', 'json', p],
        { encoding: 'utf8' },
      ),
    ).streams[0]

  const mp3Info = probe(mp3Path)
  const wavInfo = probe(wavPath)
  const wavDur = Number(wavInfo.duration)

  assert(wavInfo.codec_name === 'pcm_s16le', `Expected pcm_s16le WAV, got ${wavInfo.codec_name}`)
  assert(Number(wavInfo.sample_rate) === 16000, `Expected 16000 Hz WAV, got ${wavInfo.sample_rate}`)
  assert(Number(wavInfo.channels) === 1, `Expected mono WAV, got ${wavInfo.channels}`)
  assert(wavDur > 5, `Unexpectedly short audio duration: ${wavDur}`)

  return {
    mp3Codec: mp3Info.codec_name,
    wavSampleRate: Number(wavInfo.sample_rate),
    wavChannels: Number(wavInfo.channels),
    durationSec: Number(wavDur.toFixed(3)),
  }
}

function verifyLipSync(audioDurationSec) {
  const lipPath = path.join(ROOT, 'assets/animations/invitation-lipsync.json')
  assert(fs.existsSync(lipPath), 'Missing assets/animations/invitation-lipsync.json')
  const lip = JSON.parse(fs.readFileSync(lipPath, 'utf8'))

  assert(
    lip.source === 'nvidia-audio2face-3d-v2.3.1-claire-onnx',
    `Unexpected lip-sync source: ${lip.source}`,
  )
  assert(lip.blendshapeNames.length === 52, `Expected 52 blendshape names, got ${lip.blendshapeNames.length}`)
  assert(lip.frames.length > 500, `Expected > 500 lip-sync frames, got ${lip.frames.length}`)
  assert(
    Math.abs(lip.duration - audioDurationSec) <= 0.25,
    `Lip-sync duration ${lip.duration}s does not match WAV ${audioDurationSec}s`,
  )

  const jawIdx = lip.blendshapeNames.indexOf('jawOpen')
  assert(jawIdx >= 0, 'Missing jawOpen in blendshapeNames')
  let maxJaw = 0
  for (const fr of lip.frames) {
    maxJaw = Math.max(maxJaw, fr.weights[jawIdx] ?? 0)
  }
  assert(maxJaw > 0.15, `Peak jawOpen too small (${maxJaw})`)

  return {
    source: lip.source,
    fps: lip.fps,
    frameCount: lip.frameCount,
    maxJawOpen: Number(maxJaw.toFixed(4)),
  }
}

async function verifyImageTarget() {
  const jsonPath = path.join(ROOT, 'assets/image-targets/hololab-card/hololab-card.json')
  assert(fs.existsSync(jsonPath), 'Missing hololab-card.json')
  const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'))
  assert(data.type === 'PLANAR', `Expected PLANAR target, got ${data.type}`)
  assert(
    data.imagePath === '/assets/image-targets/hololab-card/hololab-card_luminance.png',
    `Unexpected imagePath: ${data.imagePath}`,
  )
  const lumPath = path.join(ROOT, 'assets/image-targets/hololab-card', data.resources.luminanceImage)
  assert(fs.existsSync(lumPath), `Missing luminance image: ${lumPath}`)
  const meta = await sharp(lumPath).metadata()
  assert(meta.width === 480 && meta.height === 640, `Expected 480x640 luminance, got ${meta.width}x${meta.height}`)

  return {
    name: data.name,
    type: data.type,
    luminance: `${meta.width}x${meta.height}`,
  }
}

async function main() {
  const glb = verifyGlb()
  const audio = verifyAudio()
  const lipsync = verifyLipSync(audio.durationSec)
  const target = await verifyImageTarget()
  console.log('ALL ASSETS VERIFIED:', JSON.stringify({ glb, audio, lipsync, target }, null, 2))
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
