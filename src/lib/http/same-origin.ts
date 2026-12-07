export function isSameOrigin(request: Request): boolean {
  const fetchSite = request.headers.get('sec-fetch-site')
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'same-site' && fetchSite !== 'none') {
    return false
  }
  const origin = request.headers.get('origin')
  if (!origin) return true
  try {
    const urlOrigin = new URL(request.url).origin
    if (origin === urlOrigin) return true
    const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim()
    const forwardedProto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() || 'https'
    return Boolean(forwardedHost && origin === `${forwardedProto}://${forwardedHost}`)
  } catch {
    return false
  }
}
