import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { getDefaultCrop } from '../node_modules/@8thwall/image-target-cli/src/crop.js'
import { applyCrop } from '../node_modules/@8thwall/image-target-cli/src/apply.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const SOURCE_IMAGE = path.join(ROOT, 'card-v3.png')
const TARGET_NAME = 'hololab-card'
const OUTPUT_DIR = path.join(ROOT, 'assets', 'image-targets', TARGET_NAME)

async function main() {
  try {
    await fs.access(SOURCE_IMAGE)
  } catch {
    throw new Error(`Official invitation card image not found at ${SOURCE_IMAGE}`)
  }

  const rawImage = sharp(SOURCE_IMAGE)
  rawImage.autoOrient()
  const { autoOrient: metadata } = await rawImage.metadata()
  if (!metadata?.width || !metadata?.height) {
    throw new Error(`Could not read image dimensions from ${SOURCE_IMAGE}`)
  }

  // card-v3.png is 1089x1445 portrait, so isRotated = false
  const isRotated = metadata.width > metadata.height
  const geometry = getDefaultCrop(
    { width: metadata.width, height: metadata.height },
    isRotated,
  )

  const { dataPath } = await applyCrop(
    rawImage,
    { type: 'PLANAR', geometry },
    OUTPUT_DIR,
    TARGET_NAME,
    true,
  )

  const targetJson = JSON.parse(await fs.readFile(dataPath, 'utf8'))
  targetJson.imagePath = `/assets/image-targets/${TARGET_NAME}/${targetJson.resources.luminanceImage}`
  targetJson.metadata = {
    brand: 'HOLOLAB',
    isPlaceholder: false,
    sourceFile: 'card-v3.png',
  }
  await fs.writeFile(dataPath, `${JSON.stringify(targetJson, null, 2)}\n`, 'utf8')

  const lumMeta = await sharp(path.join(OUTPUT_DIR, targetJson.resources.luminanceImage)).metadata()
  console.log('Image target prepared:', {
    dataPath: path.relative(ROOT, dataPath),
    imagePath: targetJson.imagePath,
    type: targetJson.type,
    properties: targetJson.properties,
    luminanceSize: `${lumMeta.width}x${lumMeta.height}`,
  })
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
