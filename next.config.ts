import type { NextConfig } from 'next'

const isDev = process.env.NODE_ENV !== 'production'

function customAuthHost(): string {
  const raw = process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN?.trim().toLowerCase() ?? ''
  const host = raw.replace(/^https?:\/\//, '').split('/')[0]?.split(':')[0]?.replace(/\.$/, '') ?? ''
  if (!/^[a-z0-9.-]+$/.test(host)) return ''
  if (host === 'localhost' || host.endsWith('.localhost')) return ''
  if (host.endsWith('.firebaseapp.com') || host.endsWith('.web.app')) return ''
  return host
}

const authSource = customAuthHost() ? ` https://${customAuthHost()}` : ''

const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' https://www.google.com/recaptcha/ https://www.gstatic.com/recaptcha/${isDev ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "media-src 'self' blob:",
  `connect-src 'self' https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://firebaseinstallations.googleapis.com https://firestore.googleapis.com https://www.googleapis.com https://*.googleapis.com https://www.google.com/recaptcha/ https://recaptcha.google.com${authSource}`,
  `frame-src 'self' https://*.firebaseapp.com https://*.web.app https://www.google.com/recaptcha/ https://recaptcha.google.com/recaptcha/${authSource}`,
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
  'upgrade-insecure-requests',
].join('; ')

const trustedTypesReportOnly = "require-trusted-types-for 'script'"

const nextConfig: NextConfig = {
  agentRules: false,
  devIndicators: false,
  serverExternalPackages: ['google-auth-library', 'firebase-admin'],
  async headers() {
    return [
      {
        source: '/assets/:path*',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=2592000, stale-while-revalidate=86400' },
        ],
      },
      {
        source: '/captions/:path*',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=2592000, stale-while-revalidate=86400' },
        ],
      },
      {
        source: '/',
        headers: [{ key: 'Link', value: '</.well-known/ard.json>; rel="ard"' }],
      },
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: contentSecurityPolicy },
          { key: 'Content-Security-Policy-Report-Only', value: trustedTypesReportOnly },
          { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
          { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
    ]
  },
}

export default nextConfig
