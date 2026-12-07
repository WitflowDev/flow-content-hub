export type ThumbnailFetchPlan = {
  href: string
  authorize: boolean
}

export function thumbnailFetchPlan(url: string): ThumbnailFetchPlan | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '')
  const userContent = host === 'googleusercontent.com' || host.endsWith('.googleusercontent.com')
  const googleApis = host === 'www.googleapis.com'
  if (!userContent && !googleApis) return null
  return { href: parsed.toString(), authorize: googleApis }
}
