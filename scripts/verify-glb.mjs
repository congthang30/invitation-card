import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const GLB_PATH = path.join(ROOT, 'assets/models/avatar.glb')
const INSPECTION_PATH = path.join(ROOT, 'assets/models/avatar-inspection.json')

function parseGlbJson(filePath) {
  const buf = fs.readFileSync(filePath)
  const magic = buf.readUInt32LE(0)
  if (magic !== 0x46546c67) {
    throw new Error(`Invalid GLB magic: 0x${magic.toString(16)}`)
  }
  const chunkLength = buf.readUInt32LE(12)
  const chunkType = buf.readUInt32LE(16)
  if (chunkType !== 0x4e4f534a) {
    throw new Error(`Expected JSON chunk first, got 0x${chunkType.toString(16)}`)
  }
  const jsonText = buf.subarray(20, 20 + chunkLength).toString('utf8')
  return { gltf: JSON.parse(jsonText), sizeBytes: buf.length }
}

const { gltf, sizeBytes } = parseGlbJson(GLB_PATH)
const skin = gltf.skins?.[0]
const morphMesh = gltf.meshes?.find((m) => (m.extras?.targetNames?.length ?? 0) > 0) ?? gltf.meshes?.[0]
const primitive = morphMesh?.primitives?.[0]
const targetNames = morphMesh?.extras?.targetNames ?? []
const posAccessor = gltf.accessors?.[primitive?.attributes?.POSITION]
const minBounds = posAccessor?.min ?? []
const maxBounds = posAccessor?.max ?? []

const summary = {
  fileSizeMB: Number((sizeBytes / (1024 * 1024)).toFixed(2)),
  nodeCount: gltf.nodes?.length ?? 0,
  skinJoints: skin?.joints?.length ?? 0,
  hasJointsAttr: primitive?.attributes?.JOINTS_0 !== undefined,
  hasWeightsAttr: primitive?.attributes?.WEIGHTS_0 !== undefined,
  morphTargetCount: primitive?.targets?.length ?? 0,
  targetNamesCount: targetNames.length,
  firstTargetNames: targetNames.slice(0, 8),
  materials: (gltf.materials ?? []).map((m) => ({
    name: m.name,
    alphaMode: m.alphaMode ?? 'OPAQUE',
    alphaCutoff: m.alphaCutoff ?? null,
  })),
  texturesCount: gltf.images?.length ?? 0,
  extensionsUsed: gltf.extensionsUsed ?? [],
  imageMimeTypes: (gltf.images ?? []).map((im) => im.mimeType),
  positionBoundsMin: minBounds,
  positionBoundsMax: maxBounds,
}

console.log('GLB Verification Summary:', JSON.stringify(summary, null, 2))

if (!summary.extensionsUsed.includes('KHR_texture_basisu')) {
  throw new Error('GLB is missing KHR_texture_basisu (KTX2) extension')
}
if (summary.imageMimeTypes.some((m) => m !== 'image/ktx2')) {
  throw new Error(`Expected all GLB textures to be image/ktx2, got ${summary.imageMimeTypes.join(', ')}`)
}

if (summary.skinJoints < 50) {
  throw new Error(`Expected full skeleton (>= 50 joints), got ${summary.skinJoints}`)
}
if (!summary.hasJointsAttr || !summary.hasWeightsAttr) {
  throw new Error('GLB mesh is missing skinning attributes JOINTS_0 / WEIGHTS_0')
}
if (summary.morphTargetCount !== 52 || summary.targetNamesCount !== 52) {
  throw new Error(`Expected 52 ARKit morph targets, got ${summary.morphTargetCount} / names=${summary.targetNamesCount}`)
}
if (fs.existsSync(INSPECTION_PATH)) {
  const inspection = JSON.parse(fs.readFileSync(INSPECTION_PATH, 'utf8'))
  console.log('Inspection ARKit coverage:', `${inspection.arkitPresentCount}/${inspection.arkit52Total}`)
}
console.log('GLB verification PASSED.')
