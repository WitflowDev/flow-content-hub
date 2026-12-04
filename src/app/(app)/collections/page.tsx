import { Suspense } from 'react'
import { CollectionsScreen } from '@/components/screens/CollectionsScreen'
import { LibraryRefresh } from '@/components/shell/LibraryRefresh'
import { loadCollectionsLibrary, loadViewedAccount } from '@/lib/drive/library'
import { CatalogProvider } from '@/state/Catalog'

export default function CollectionsPage() {
  return (
    <Suspense fallback={<div className="page"><p className="collection-empty">Loading your library…</p></div>}>
      <CollectionsCatalog />
    </Suspense>
  )
}

async function CollectionsCatalog() {
  const account = await loadViewedAccount()
  if (!account) return <CollectionsScreen />
  const library = await loadCollectionsLibrary(account)
  return (
    <CatalogProvider media={library.items} collections={library.collections} preparing={library.preparing}>
      <LibraryRefresh active={library.preparing} version={library.version} />
      <CollectionsScreen />
    </CatalogProvider>
  )
}
