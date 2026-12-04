import { Suspense } from 'react'
import { AssetScreen } from '@/components/screens/AssetScreen'
import { LibraryRefresh } from '@/components/shell/LibraryRefresh'
import { loadAssetDetailLibrary, loadViewedAccount } from '@/lib/drive/library'
import { CatalogProvider } from '@/state/Catalog'

export default async function AssetPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  return (
    <Suspense fallback={<div className="page"><p className="collection-empty">Loading asset…</p></div>}>
      <AssetCatalog id={decodeURIComponent(id)} />
    </Suspense>
  )
}

async function AssetCatalog({ id }: { id: string }) {
  const account = await loadViewedAccount()
  if (!account) return <AssetScreen />
  const library = await loadAssetDetailLibrary(account, id)
  return (
    <CatalogProvider media={library.items} collections={library.collections} preparing={library.preparing}>
      <LibraryRefresh active={library.preparing} version={library.version} />
      <AssetScreen />
    </CatalogProvider>
  )
}
