import { Suspense } from 'react'
import { CollectionDetailScreen } from '@/components/screens/CollectionDetailScreen'
import { LibraryRefresh } from '@/components/shell/LibraryRefresh'
import { loadCollectionDetailLibrary, loadViewedAccount } from '@/lib/drive/library'
import { CatalogProvider } from '@/state/Catalog'

export default async function CollectionDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>
}) {
  const { slug } = await params
  return (
    <Suspense fallback={<div className="page"><p className="collection-empty">Loading collection…</p></div>}>
      <CollectionDetailCatalog slug={decodeURIComponent(slug)} />
    </Suspense>
  )
}

async function CollectionDetailCatalog({ slug }: { slug: string }) {
  const account = await loadViewedAccount()
  if (!account) return <CollectionDetailScreen />
  const library = await loadCollectionDetailLibrary(account, slug)
  return (
    <CatalogProvider media={library.items} collections={library.collections} preparing={library.preparing}>
      <LibraryRefresh active={library.preparing} version={library.version} />
      <CollectionDetailScreen />
    </CatalogProvider>
  )
}
