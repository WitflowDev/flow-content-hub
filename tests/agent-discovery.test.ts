import { expect, test } from 'vitest'
import { ardManifest, llmsBody, robotsBody } from '@/lib/agent-discovery'

test('robots.txt allows the public site and points at the sitemap', () => {
  const body = robotsBody('https://hub.example.com')
  expect(body.startsWith('User-agent: *\nAllow: /\n')).toBe(true)
  expect(body).toContain('Disallow: /api/')
  expect(body).toContain('Sitemap: https://hub.example.com/sitemap.xml')
  expect(body.toLowerCase()).not.toContain('<html')
})

test('llms.txt is markdown text with a title, summary, and absolute links', () => {
  const body = llmsBody('https://hub.example.com')
  expect(body.startsWith('# Flow Content Hub\n')).toBe(true)
  expect(body).toContain('> Flow Content Hub is the private library')
  expect(body).toContain('[Content Day and Content Hub](https://hub.example.com/)')
  expect(body).toContain('## Páginas principais')
  expect(body).toContain('## Serviços / Produtos')
  expect(body).toContain('## Contacto')
  expect(body.toLowerCase()).not.toContain('<html')
  expect(body.length).toBeGreaterThan(50)
})

test('the ARD manifest is valid JSON with the required entry fields', () => {
  const manifest = ardManifest('https://hub.example.com')
  expect(Array.isArray(manifest.entries)).toBe(true)
  expect(manifest.entries.length).toBeGreaterThan(0)
  for (const entry of manifest.entries) {
    expect(entry.identifier).toMatch(/^urn:air:flowproductions\.pt:content-hub:[a-z]+$/)
    expect(entry.displayName.length).toBeGreaterThan(0)
    expect(entry.type).toMatch(/^(text|application)\/[a-z0-9.+-]+$/)
    expect(entry.url.startsWith('https://hub.example.com/')).toBe(true)
    expect(entry).not.toHaveProperty('data')
    expect(entry.representativeQueries.length).toBeGreaterThanOrEqual(2)
    expect(entry.representativeQueries.length).toBeLessThanOrEqual(5)
  }
  expect(() => JSON.parse(JSON.stringify(manifest))).not.toThrow()
})
