import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { NodeIO } from '@gltf-transform/core'
import { ALL_EXTENSIONS } from '@gltf-transform/extensions'
import { dedup, prune } from '@gltf-transform/functions'
import { MeshoptSimplifier } from 'meshoptimizer'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const SOURCE_GLB = path.join(ROOT, 'girl_NamLong.glb')
const MODELS_DIR = path.join(ROOT, 'assets', 'models')
const GLTF_TRANSFORM_CLI = path.join(ROOT, 'node_modules', '@gltf-transform', 'cli', 'bin', 'cli.js')
const CACHED_KTX_BIN = '/home/congthang/.cache/ktx-software/KTX-Software-4.4.2-Linux-x86_64/bin'

const LOD_CONFIGS = [
  {
    name: 'LOD0',
    outFile: 'avatar-lod0.glb',
    decimateRatio: 1.0,
    maxError: 0.0,
    maxTextureSize: 1024,
    etc1sQuality: 220,
    copyToDefaultAvatar: true,
  },
  {
    name: 'LOD1',
    outFile: 'avatar-lod1.glb',
    decimateRatio: 0.55,
    maxError: 0.01,
    maxTextureSize: 1024,
    etc1sQuality: 180,
    copyToDefaultAvatar: false,
  },
  {
    name: 'LOD2',
    outFile: 'avatar-lod2.glb',
    decimateRatio: 0.35,
    maxError: 0.02,
    maxTextureSize: 512,
    etc1sQuality: 150,
    copyToDefaultAvatar: false,
  },
]

function buildEnv() {
  const env = { ...process.env }
  if (fs.existsSync(CACHED_KTX_BIN)) {
    env.PATH = `${CACHED_KTX_BIN}:${env.PATH ?? ''}`
  }
  return env
}

function parseGlbStats(filePath) {
  const buf = fs.readFileSync(filePath)
  const chunkLen = buf.readUInt32LE(12)
  const gltf = JSON.parse(buf.subarray(20, 20 + chunkLen).toString('utf8'))

  let totalVerts = 0
  let totalTris = 0
  let morphTargetCount = 0
  let primitiveCount = 0

  for (const mesh of gltf.meshes ?? []) {
    const names = mesh.extras?.targetNames ?? []
    if (names.length > morphTargetCount) morphTargetCount = names.length
    for (const prim of mesh.primitives ?? []) {
      primitiveCount++
      const posAcc = gltf.accessors?.[prim.attributes?.POSITION]
      if (posAcc) totalVerts += posAcc.count
      if (prim.indices !== undefined) {
        const idxAcc = gltf.accessors?.[prim.indices]
        if (idxAcc) totalTris += Math.floor(idxAcc.count / 3)
      }
    }
  }

  return {
    bytes: buf.length,
    sizeMiB: Number((buf.length / 1048576).toFixed(2)),
    meshes: gltf.meshes?.length ?? 0,
    primitives: primitiveCount,
    vertices: totalVerts,
    triangles: totalTris,
    joints: gltf.skins?.[0]?.joints?.length ?? 0,
    morphTargets: morphTargetCount,
    materials: gltf.materials?.length ?? 0,
    textures: gltf.images?.length ?? 0,
    allKtx2: (gltf.images ?? []).every((im) => im.mimeType === 'image/ktx2'),
    extensionsUsed: gltf.extensionsUsed ?? [],
  }
}

/**
 * Selectively simplifies non-morph-target meshes while preserving facial geometry
 * (Mesh.007 with 52 ARKit blendshapes) and eye pupils intact.
 */
function simplifyNonMorphMeshes(doc, ratio, maxError) {
  if (ratio >= 0.999) return

  for (const mesh of doc.getRoot().listMeshes()) {
    const meshName = mesh.getName()
    for (const prim of mesh.listPrimitives()) {
      // Never decimate meshes carrying ARKit facial morph targets or tiny pupil geometry
      if (prim.listTargets().length > 0) continue
      if (meshName === 'Mesh.006' || meshName === 'Mesh.003') continue

      const posAcc = prim.getAttribute('POSITION')
      const idxAcc = prim.getIndices()
      if (!posAcc || !idxAcc) continue

      const positions = posAcc.getArray()
      const indices = idxAcc.getArray()
      if (!(positions instanceof Float32Array) || indices.length < 300) continue

      const targetIndexCount = Math.max(
        96,
        Math.floor((indices.length * ratio) / 3) * 3,
      )
      if (targetIndexCount >= indices.length) continue

      const [simplified] = MeshoptSimplifier.simplify(
        new Uint32Array(indices),
        positions,
        3,
        targetIndexCount,
        maxError,
        ['LockBorder'],
      )

      if (simplified && simplified.length > 0 && simplified.length < indices.length) {
        const TypedIdx = indices instanceof Uint16Array ? Uint16Array : Uint32Array
        idxAcc.setArray(new TypedIdx(simplified))
      }
    }
  }
}

async function generateLod(io, env, tmpDir, cfg) {
  console.log(`\n=== Generating ${cfg.name} (${cfg.outFile}) ===`)
  const doc = await io.read(SOURCE_GLB)

  await doc.transform(dedup(), prune())
  simplifyNonMorphMeshes(doc, cfg.decimateRatio, cfg.maxError)
  await doc.transform(prune())

  const stageRaw = path.join(tmpDir, `${cfg.name}-raw.glb`)
  const stageResized = path.join(tmpDir, `${cfg.name}-resized.glb`)
  const stageUastc = path.join(tmpDir, `${cfg.name}-uastc.glb`)
  const stageEtc1s = path.join(tmpDir, `${cfg.name}-etc1s.glb`)
  const stageMeshopt = path.join(tmpDir, `${cfg.name}-meshopt.glb`)

  await io.write(stageRaw, doc)

  execFileSync(
    process.execPath,
    [
      GLTF_TRANSFORM_CLI,
      'resize',
      stageRaw,
      stageResized,
      '--width',
      String(cfg.maxTextureSize),
      '--height',
      String(cfg.maxTextureSize),
    ],
    { env, stdio: 'inherit' },
  )

  execFileSync(
    process.execPath,
    [
      GLTF_TRANSFORM_CLI,
      'uastc',
      stageResized,
      stageUastc,
      '--slots',
      '{normalTexture,metallicRoughnessTexture}',
      '--level',
      '2',
      '--zstd',
      '18',
    ],
    { env, stdio: 'inherit' },
  )

  execFileSync(
    process.execPath,
    [
      GLTF_TRANSFORM_CLI,
      'etc1s',
      stageUastc,
      stageEtc1s,
      '--slots',
      '{baseColorTexture,specularColorTexture}',
      '--quality',
      String(cfg.etc1sQuality),
      '--compression',
      '3',
    ],
    { env, stdio: 'inherit' },
  )

  execFileSync(
    process.execPath,
    [GLTF_TRANSFORM_CLI, 'meshopt', stageEtc1s, stageMeshopt, '--level', 'medium'],
    { env, stdio: 'inherit' },
  )

  const outPath = path.join(MODELS_DIR, cfg.outFile)
  fs.copyFileSync(stageMeshopt, outPath)
  if (cfg.copyToDefaultAvatar) {
    fs.copyFileSync(stageMeshopt, path.join(MODELS_DIR, 'avatar.glb'))
  }

  return parseGlbStats(outPath)
}

async function main() {
  if (!fs.existsSync(SOURCE_GLB)) {
    throw new Error(`Original model not found: ${SOURCE_GLB}`)
  }

  const env = buildEnv()
  execFileSync('ktx', ['--version'], { env, stdio: 'pipe' })
  await MeshoptSimplifier.ready

  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS)
  const baseline = parseGlbStats(SOURCE_GLB)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hololab-lods-'))

  const results = { baseline, lods: {} }
  try {
    for (const cfg of LOD_CONFIGS) {
      const stats = await generateLod(io, env, tmpDir, cfg)
      results.lods[cfg.name] = {
        file: `assets/models/${cfg.outFile}`,
        compressionRatio: Number((baseline.bytes / stats.bytes).toFixed(2)),
        sizeReductionPct: Number((((baseline.bytes - stats.bytes) / baseline.bytes) * 100).toFixed(2)),
        ...stats,
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }

  const metricsPath = path.join(MODELS_DIR, 'avatar-optimization-metrics.json')
  fs.writeFileSync(metricsPath, JSON.stringify(results, null, 2) + '\n')
  console.log('\nOptimization complete. Metrics summary:')
  console.log(JSON.stringify(results, null, 2))
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
