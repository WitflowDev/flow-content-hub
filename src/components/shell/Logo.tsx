import { ResponsiveImage } from '@/components/media/ResponsiveImage'

export const LOGO_BLACK = '/assets/flow-logo-black.png'
export const LOGO_WHITE = '/assets/flow-logo-white.png'

export function Logo({
  theme = 'dark',
  className = '',
  loading,
}: {
  theme?: 'dark' | 'light'
  className?: string
  loading?: 'eager' | 'lazy'
  decoding?: 'async' | 'auto' | 'sync'
}) {
  const src = theme === 'light' ? LOGO_WHITE : LOGO_BLACK
  return (
    <ResponsiveImage
      className={className ? `flow-logo ${className}` : 'flow-logo'}
      src={src}
      alt="Flow Productions"
      sizes="180px"
      priority={loading === 'eager'}
    />
  )
}
