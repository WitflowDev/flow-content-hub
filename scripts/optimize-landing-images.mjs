import { readdir, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'

const groups = [
  {
    dir: 'public/assets/guide_photos',
    widths: [640, 1200],
  },
  {
    files: ['public/assets/mock_videos/reel_explainer_poster.jpg'],
    widths: [640],
  },
  {
    files: ['public/assets/flow-logo-black.png', 'public/assets/flow-logo-white.png'],
    widths: [280, 480],
  },
]

const meta = {}
let before = 0
let after = 0

async function filesIn(group) {
  if (group.files) return group.files
  const entries = await readdir(group.dir)
  return entries.filter((name) => /\.(jpe?g|png)$/i.test(name)).map((name) => path.join(group.dir, name))
}

for (const group of groups) {
  for (const file of await filesIn(group)) {
    const source = await stat(file)
    before += source.size
    const image = sharp(file)
    const info = await image.metadata()
    const width = info.width ?? 0
    const height = info.height ?? 0
    const widths = [...new Set(group.widths.filter((item) => item < width).concat([Math.min(width, Math.max(...group.widths))]))].sort(
      (left, right) => left - right,
    )
    const stem = file.replace(/\.(jpe?g|png)$/i, '')
    for (const target of widths) {
      const resized = sharp(file).rotate().resize({ width: target, withoutEnlargement: true })
      const webpPath = `${stem}-${target}.webp`
      const avifPath = `${stem}-${target}.avif`
      await resized.clone().webp({ quality: 70, effort: 5, smartSubsample: true }).toFile(webpPath)
      await resized.clone().avif({ quality: 45, effort: 5 }).toFile(avifPath)
      after += (await stat(webpPath)).size + (await stat(avifPath)).size
    }
    const publicPath = `/${file.replaceAll('\\', '/').replace(/^public\//, '')}`
    meta[publicPath] = { width, height, widths }
    console.log(`${path.basename(file)}\t${source.size}\t${width}x${height}\t${widths.join(',')}`)
  }
}

await writeFile('src/lib/image-meta.json', `${JSON.stringify(meta, null, 2)}\n`)
console.log(`SOURCE_BYTES ${before}`)
console.log(`VARIANT_BYTES ${after}`)
