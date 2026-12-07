import { redirect } from 'next/navigation'
import { GuidesScreen } from '@/components/screens/GuidesScreen'
import { getSessionUser } from '@/lib/firebase/session'

export default async function GuidesPage() {
  const user = await getSessionUser()
  if (!user) redirect('/login')
  return <GuidesScreen />
}
