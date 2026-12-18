import { NextResponse } from 'next/server'
import { ardManifest } from '@/lib/agent-discovery'
import { siteOrigin } from '@/lib/site-origin'

export async function GET() {
  const origin = await siteOrigin()
  return NextResponse.json(ardManifest(origin), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    },
  })
}
