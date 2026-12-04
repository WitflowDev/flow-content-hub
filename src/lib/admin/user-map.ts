import { parseRole } from '@/lib/auth'
import { parseInterfaceTheme, readFlowLogo } from '@/lib/interface-theme'
import type { AdminUser } from '@/lib/admin/types'
import { readStoredPalette } from '@/lib/theme-palette'

export const ADMIN_USER_PAGE_SIZE = 5

export function mapAdminUser(id: string, data: Record<string, unknown>): AdminUser {
  const driveFolderId = data.driveFolderId
  const interfaceTheme = parseInterfaceTheme(data.interfaceTheme)
  return {
    id,
    email: textValue(data.email),
    name: textValue(data.name),
    companyName: textValue(data.companyName),
    role: parseRole(data.role),
    hasFolder: typeof driveFolderId === 'string' && driveFolderId.length > 0,
    interfaceTheme,
    flowLogo: readFlowLogo(data.flowLogo),
    logoFileId: textValue(data.logoFileId) || null,
    bannerFileId: textValue(data.bannerFileId) || null,
    themeColors: readStoredPalette(data.themeColors, interfaceTheme),
  }
}

function textValue(value: unknown): string {
  return typeof value === 'string' ? value : ''
}
