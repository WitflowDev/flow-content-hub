import { Suspense } from 'react'
import { ContentScreen } from '@/components/screens/ContentScreen'
import { LibraryRefresh } from '@/components/shell/LibraryRefresh'
import { loadContentLibrary, loadViewedAccount } from '@/lib/drive/library'
import { CatalogProvider } from '@/state/Catalog'

export default function ContentPage() {
  return (
    <Suspense fallback={<div className="page"><p className="collection-empty">Loading your library…</p></div>}>
      <ContentCatalog />
    </Suspense>
  )
}

async function ContentCatalog() {
  const account = await loadViewedAccount()
  if (!account) return <ContentScreen />
  const library = await loadContentLibrary(account)
  return (
    <CatalogProvider media={library.items} collections={library.collections} preparing={library.preparing}>
      <LibraryRefresh active={library.preparing} version={library.version} />
      <ContentScreen />
    </CatalogProvider>
  )
}
