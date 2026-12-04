import { Suspense } from 'react'
import { HomeScreen } from '@/components/screens/HomeScreen'
import { LibraryRefresh } from '@/components/shell/LibraryRefresh'
import { loadHomeLibrary, loadViewedAccount } from '@/lib/drive/library'
import { CatalogProvider } from '@/state/Catalog'

export default function HomePage() {
  return (
    <Suspense fallback={<div className="page"><p className="collection-empty">Loading your library…</p></div>}>
      <HomeCatalog />
    </Suspense>
  )
}

async function HomeCatalog() {
  const account = await loadViewedAccount()
  if (!account) return <HomeScreen />
  const library = await loadHomeLibrary(account)
  return (
    <CatalogProvider media={library.items} collections={library.collections} preparing={library.preparing}>
      <LibraryRefresh active={library.preparing} version={library.version} />
      <HomeScreen />
    </CatalogProvider>
  )
}
