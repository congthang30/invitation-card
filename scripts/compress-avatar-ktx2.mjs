import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const GLB_PATH = path.join(ROOT, 'assets', 'models', 'avatar.glb')
const GLTF_TRANSFORM_CLI = path.join(ROOT, 'node_modules', '@gltf-transform', 'cli', 'bin', 'cli.js')
const CACHED_KTX_BIN = '/home/congthang/.cache/ktx-software/KTX-Software-4.4.2-Linux-x86_64/bin'

function parseGlbInfo(filePath) {
  const buf = fs.readFileSync(filePath)
  const chunkLen = buf.readUInt32LE(12)
  const gltf = JSON.parse(buf.subarray(20, 20 + chunkLen).toString('utf8'))
  const morphMesh = gltf.meshes?.find((m) => (m.extras?.targetNames?.length ?? 0) > 0) ?? gltf.meshes?.[0]
  return {
    sizeBytes: buf.length,
    extensionsUsed: gltf.extensionsUsed ?? [],
    joints: gltf.skins?.[0]?.joints?.length ?? 0,
    morphTargets: morphMesh?.extras?.targetNames?.length ?? 0,
    images: (gltf.images ?? []).map((im) => ({
      name: im.name,
      mimeType: im.mimeType,
      bytes: im.bufferView !== undefined ? gltf.bufferViews[im.bufferView].byteLength : 0,
    })),
  }
}

function buildEnv() {
  const env = { ...process.env }
  if (fs.existsSync(CACHED_KTX_BIN)) {
    env.PATH = `${CACHED_KTX_BIN}:${env.PATH ?? ''}`
  }
  return env
}

function main() {
  if (!fs.existsSync(GLB_PATH)) {
    throw new Error(`Missing GLB at ${GLB_PATH}. Run scripts/prepare-avatar.py first.`)
  }

  const env = buildEnv()
  try {
    execFileSync('ktx', ['--version'], { env, stdio: 'pipe' })
  } catch {
    throw new Error(
      `Khronos 'ktx' binary not found in PATH or ${CACHED_KTX_BIN}. Install KTX-Software >= 4.x.`,
    )
  }

  const before = parseGlbInfo(GLB_PATH)
  console.log('Before KTX2 compression:', {
    sizeMB: Number((before.sizeBytes / 1048576).toFixed(2)),
    images: before.images,
  })

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hololab-ktx2-'))
  const stage0 = path.join(tmpDir, 'stage0-resize.glb')
  const stage1 = path.join(tmpDir, 'stage1-uastc.glb')
  const stage2 = path.join(tmpDir, 'stage2-ktx2.glb')
  const stage3 = path.join(tmpDir, 'stage3-meshopt.glb')

  try {
    console.log('Resizing oversized textures to max 1024x1024...')
    execFileSync(
      process.execPath,
      [GLTF_TRANSFORM_CLI, 'resize', GLB_PATH, stage0, '--width', '1024', '--height', '1024'],
      { env, stdio: 'inherit' },
    )

    console.log('Compressing normal & metallicRoughness textures with UASTC...')
    execFileSync(
      process.execPath,
      [
        GLTF_TRANSFORM_CLI,
        'uastc',
        stage0,
        stage1,
        '--slots',
        '{normalTexture,metallicRoughnessTexture}',
        '--level',
        '2',
        '--zstd',
        '18',
      ],
      { env, stdio: 'inherit' },
    )

    console.log('Compressing baseColor & specularColor textures with ETC1S...')
    execFileSync(
      process.execPath,
      [
        GLTF_TRANSFORM_CLI,
        'etc1s',
        stage1,
        stage2,
        '--slots',
        '{baseColorTexture,specularColorTexture}',
        '--quality',
        '220',
        '--compression',
        '3',
      ],
      { env, stdio: 'inherit' },
    )

    console.log('Compressing geometry & morph targets with meshopt...')
    execFileSync(
      process.execPath,
      [GLTF_TRANSFORM_CLI, 'meshopt', stage2, stage3, '--level', 'medium'],
      { env, stdio: 'inherit' },
    )

    const after = parseGlbInfo(stage3)
    if (after.joints !== before.joints) {
      throw new Error(`Joint count changed during compression: ${before.joints} -> ${after.joints}`)
    }
    if (after.morphTargets !== before.morphTargets) {
      throw new Error(
        `Morph target count changed during compression: ${before.morphTargets} -> ${after.morphTargets}`,
      )
    }
    if (!after.extensionsUsed.includes('KHR_texture_basisu')) {
      throw new Error('KHR_texture_basisu extension missing after KTX2 compression')
    }

    fs.copyFileSync(stage3, GLB_PATH)

    console.log('After KTX2 compression:', {
      sizeMB: Number((after.sizeBytes / 1048576).toFixed(2)),
      extensionsUsed: after.extensionsUsed,
      joints: after.joints,
      morphTargets: after.morphTargets,
      images: after.images,
    })
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

main()
