import { NextResponse } from 'next/server'
import { robotsBody } from '@/lib/agent-discovery'
import { siteOrigin } from '@/lib/site-origin'

export async function GET() {
  const origin = await siteOrigin()
  return new NextResponse(robotsBody(origin), {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    },
  })
}
