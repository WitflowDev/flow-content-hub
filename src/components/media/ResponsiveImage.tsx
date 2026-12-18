import type { CSSProperties } from 'react'
import imageMeta from '@/lib/image-meta.json'

type ImageMeta = {
  width: number
  height: number
  widths: number[]
}

const metaBySrc = imageMeta as Record<string, ImageMeta>

export function ResponsiveImage({
  src,
  alt,
  sizes = '100vw',
  priority = false,
  className,
  style,
  width,
  height,
}: {
  src: string
  alt: string
  sizes?: string
  priority?: boolean
  className?: string
  style?: CSSProperties
  width?: number
  height?: number
}) {
  const meta = metaBySrc[src]
  const intrinsicWidth = meta?.width ?? width ?? 1200
  const intrinsicHeight = meta?.height ?? height ?? 800
  const loading = priority ? 'eager' : 'lazy'
  const fetchPriority = priority ? 'high' : undefined

  if (!meta || meta.widths.length === 0) {
    return (
      <img
        src={src}
        alt={alt}
        width={intrinsicWidth}
        height={intrinsicHeight}
        className={className}
        style={style}
        loading={loading}
        decoding="async"
        fetchPriority={fetchPriority}
      />
    )
  }

  const stem = src.replace(/\.(jpe?g|png)$/i, '')
  const avif = meta.widths.map((variant) => `${stem}-${variant}.avif ${variant}w`).join(', ')
  const webp = meta.widths.map((variant) => `${stem}-${variant}.webp ${variant}w`).join(', ')

  return (
    <picture>
      <source type="image/avif" srcSet={avif} sizes={sizes} />
      <source type="image/webp" srcSet={webp} sizes={sizes} />
      <img
        src={src}
        alt={alt}
        width={intrinsicWidth}
        height={intrinsicHeight}
        sizes={sizes}
        className={className}
        style={style}
        loading={loading}
        decoding="async"
        fetchPriority={fetchPriority}
      />
    </picture>
  )
}
