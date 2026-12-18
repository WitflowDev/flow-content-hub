'use client'

import { useEffect, useState } from 'react'
import { InstagramCarousel } from '@/components/collections/InstagramCarousel'
import { VideoCaptions } from '@/components/media/VideoCaptions'
import { Logo } from '@/components/shell/Logo'
import type { MediaItem } from '@/data/types'
import { DOWNLOAD_FAILED, saveResponseFile } from '@/lib/downloadDriveFiles'
import type { SharedCollectionView, SharedFile } from '@/lib/share/types'

export function ShareScreen({ token, collection }: { token: string; collection: SharedCollectionView }) {
  const [openId, setOpenId] = useState<string | null>(null)
  const [downloadError, setDownloadError] = useState('')
  const [preparingDownload, setPreparingDownload] = useState(false)
  const [videoFailed, setVideoFailed] = useState(false)
  const openIndex = collection.files.findIndex((file) => file.id === openId)
  const open = openIndex >= 0 ? collection.files[openIndex] : null

  useEffect(() => {
    if (!open) return
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setOpenId(null)
      } else if (event.key === 'ArrowLeft' && openIndex > 0) {
        const previous = collection.files[openIndex - 1]
        if (previous) setOpenId(previous.id)
      } else if (event.key === 'ArrowRight' && openIndex < collection.files.length - 1) {
        const next = collection.files[openIndex + 1]
        if (next) setOpenId(next.id)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open, openIndex, collection.files])

  useEffect(() => {
    setVideoFailed(false)
  }, [open?.id])

  async function onDownload(files: readonly SharedFile[], title?: string) {
    if (preparingDownload || files.length === 0) return
    setPreparingDownload(true)
    setDownloadError('')
    try {
      await downloadFiles(token, files, title, setDownloadError)
    } finally {
      setPreparingDownload(false)
    }
  }
  const maps = collection.maps
    .map((map) => ({
      description: map.description,
      slides: map.fileIds.map((id) => collection.files.find((file) => file.id === id)).filter((file): file is SharedFile => Boolean(file)),
    }))
    .filter((map) => map.slides.length >= 2)

  return (
    <div className="share-shell">
      <header className="share-bar">
        <Logo />
      </header>
      <main className="page">
        <div className="collection-heading">
          <div>
            <div className="eyebrow">Shared collection</div>
            <h1>{collection.title}</h1>
            <p>
              {collection.files.length} assets{collection.date ? <span> · Updated {collection.date}</span> : null}
            </p>
            {collection.description ? <p className="collection-desc">{collection.description}</p> : null}
            <p className="share-note">View and download only. This link does not open the rest of the library.</p>
          </div>
          <div className="collection-actions">
            <button
              type="button"
              className="btn primary"
              disabled={collection.files.length === 0 || preparingDownload}
              aria-busy={preparingDownload}
              onClick={() => void onDownload(collection.files, collection.title)}
            >
              {preparingDownload ? 'Preparing…' : 'Download collection'}
            </button>
            {downloadError ? (
              <p className="demo-note" role="alert">
                {downloadError}
              </p>
            ) : null}
          </div>
        </div>
        {collection.files.length === 0 ? <p className="collection-empty">This collection has no files yet.</p> : null}
        <div className="media-grid">
          {collection.files.map((file) => (
            <button key={file.id} type="button" className="media-card share-card" onClick={() => setOpenId(file.id)}>
              <span className="thumb">
                <img src={fileUrl(token, file.id, 'thumbnail')} alt="" width={162} height={100} loading="lazy" decoding="async" />
              </span>
              <span className="media-card-title">{file.title}</span>
            </button>
          ))}
        </div>
        {maps.length > 0 ? (
          <section className="section">
            <div className="section-head">
              <div>
                <span className="section-kicker">Mini content map</span>
                <h2>How this content can run on Instagram</h2>
              </div>
            </div>
            <div className="ig-board">
              {maps.map((map, index) => (
                <InstagramCarousel
                  key={`${collection.title}-map-${index}`}
                  title={collection.title}
                  description={map.description}
                  items={map.slides.map((file) => toMedia(file, token))}
                />
              ))}
            </div>
          </section>
        ) : null}
      </main>
      {open ? (
        <div
          className="share-viewer"
          role="dialog"
          aria-modal="true"
          aria-label={open.title}
          onClick={(event) => {
            if (event.target === event.currentTarget) setOpenId(null)
          }}
        >
          <div className="card share-viewer-card">
            <div className="share-viewer-head">
              <b>{open.title}</b>
              <button type="button" className="btn ghost" onClick={() => setOpenId(null)}>
                Close
              </button>
            </div>
            {open.type === 'Video' ? (
              videoFailed ? (
                <p className="share-note">Video preview unavailable</p>
              ) : (
                <video
                  key={open.id}
                  controls
                  playsInline
                  preload="metadata"
                  poster={fileUrl(token, open.id, 'thumbnail')}
                  src={fileUrl(token, open.id, 'stream')}
                  width={1280}
                  height={720}
                  onError={() => setVideoFailed(true)}
                >
                  <VideoCaptions />
                </video>
              )
            ) : (
              <img src={fileUrl(token, open.id, 'preview')} alt={open.title} width={1280} height={720} />
            )}
            {open.description ? <p className="share-caption">{open.description}</p> : null}
            {downloadError ? (
              <p className="demo-note" role="alert">
                {downloadError}
              </p>
            ) : null}
            <div className="share-viewer-actions">
              <button
                type="button"
                className="btn ghost"
                disabled={openIndex <= 0}
                onClick={() => {
                  const previous = collection.files[openIndex - 1]
                  if (previous) setOpenId(previous.id)
                }}
              >
                Previous
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={preparingDownload}
                aria-busy={preparingDownload}
                onClick={() => void onDownload([open])}
              >
                {preparingDownload ? 'Preparing…' : 'Download'}
              </button>
              <button
                type="button"
                className="btn ghost"
                disabled={openIndex >= collection.files.length - 1}
                onClick={() => {
                  const next = collection.files[openIndex + 1]
                  if (next) setOpenId(next.id)
                }}
              >
                Next
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}

function toMedia(file: SharedFile, token: string): MediaItem {
  return {
    id: file.id,
    title: file.title,
    type: file.type,
    file: file.fileName,
    size: '',
    src: fileUrl(token, file.id, 'thumbnail'),
    channel: '',
    orientation: 'Square',
    collection: token,
    position: '50% 50%',
    description: file.description,
    driveFileId: file.id,
  }
}

function fileUrl(token: string, fileId: string, kind: 'thumbnail' | 'preview' | 'stream' | 'file'): string {
  const base = `/api/share/${token}/files/${fileId}`
  if (kind === 'file') return base
  return `${base}/${kind}`
}

async function downloadFiles(
  token: string,
  files: readonly SharedFile[],
  title: string | undefined,
  setDownloadError: (message: string) => void,
) {
  if (files.length === 0) return
  const single = files.length === 1 ? files[0] : null
  const href = single ? fileUrl(token, single.id, 'file') : `/api/share/${token}/zip`
  const filename = single ? single.fileName : `${(title || 'Shared_Collection').replace(/\s+/g, '_')}.zip`
  try {
    const response = await fetch(href)
    const saved = await saveResponseFile(response, filename)
    if (!saved.ok) {
      setDownloadError(saved.message)
      return
    }
    setDownloadError('')
  } catch {
    setDownloadError(DOWNLOAD_FAILED)
  }
}
