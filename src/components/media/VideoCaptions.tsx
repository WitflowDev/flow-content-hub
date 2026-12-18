export function VideoCaptions({ src = '/captions/preview.pt.vtt' }: { src?: string }) {
  return <track kind="captions" src={src} srcLang="pt" label="Português" default />
}
