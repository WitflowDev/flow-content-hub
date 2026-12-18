'use client'

import { useEffect, useRef, useState } from 'react'
import { VideoCaptions } from '@/components/media/VideoCaptions'
import type { FormEvent } from 'react'
import { blankPhoto, PhotoRail, readCustomSize, type PhotoDraft, type ReadyCustomSize } from '@/components/admin/PhotoFormats'
import { Icon } from '@/components/icons'
import { UploadMaps, type DraftMap } from '@/components/screens/UploadMaps'
import { EXPORT_FORMATS } from '@/data/exports'
import type { AdminAccount, AdminCollectionRow } from '@/lib/admin/types'
import {
  finalizeUploadBatch,
  isImageFile,
  runSeveralFormatUpload,
  runSingleFormatUpload,
  type UploadBatchResult,
} from '@/lib/admin/upload-orchestrator'
import { useApp } from '@/state/AppState'

function CoverChoices({
  items,
  selected,
  disabled,
  onSelect,
}: {
  items: Array<{ key: string; label: string; url: string; video: boolean }>
  selected: number
  disabled: boolean
  onSelect: (index: number) => void
}) {
  if (items.length === 0) return null
  const current = selected >= 0 && selected < items.length ? selected : 0
  return (
    <div className="field">
      <label>Banner</label>
      <div className="cover-choices">
        {items.map((item, index) => (
          <button
            key={item.key}
            type="button"
            className={index === current ? 'cover-choice on' : 'cover-choice'}
            disabled={disabled}
            aria-pressed={index === current}
            onClick={() => onSelect(index)}
          >
            {item.video ? (
              <video src={item.url} muted playsInline width={160} height={100}>
                <VideoCaptions />
              </video>
            ) : (
              <img src={item.url} alt="" width={160} height={100} />
            )}
            <span>{item.label}</span>
          </button>
        ))}
      </div>
      <p className="field-note">Shown across the top of the collection in Showroom. You can change it later.</p>
    </div>
  )
}

export function UploadDialog({
  accounts,
  collections,
  onClose,
  onUploaded,
}: {
  accounts: AdminAccount[]
  collections: AdminCollectionRow[]
  onClose: () => void
  onUploaded: () => void
}) {
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? '')
  const [destination, setDestination] = useState('')
  const [collectionName, setCollectionName] = useState('')
  const [collectionDescription, setCollectionDescription] = useState('')
  const [tags, setTags] = useState('')
  const [suggestedUse, setSuggestedUse] = useState('')
  const [useMode, setUseMode] = useState<'shared' | 'each'>('shared')
  const [fileUses, setFileUses] = useState<string[]>([])
  const [standardNames, setStandardNames] = useState(false)
  const [picked, setPicked] = useState<File[]>([])
  const [maps, setMaps] = useState<DraftMap[]>([])
  const [formatMode, setFormatMode] = useState<'single' | 'several'>('single')
  const [severalMode, setSeveralMode] = useState<'ready' | 'make'>('ready')
  const [photos, setPhotos] = useState<PhotoDraft[]>([])
  const [coverIndex, setCoverIndex] = useState(0)
  const [coverPreviews, setCoverPreviews] = useState<Array<{ url: string; video: boolean }>>([])
  const photosRef = useRef<PhotoDraft[]>([])
  photosRef.current = photos
  const uploadControllerRef = useRef<AbortController | null>(null)
  const submitLock = useRef(false)
  const [uploading, setUploading] = useState(false)
  const [retryingFinalization, setRetryingFinalization] = useState(false)
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  const [recovery, setRecovery] = useState<Exclude<UploadBatchResult, { ok: true }> | null>(null)
  const { toast } = useApp()
  const destinations = collections.filter((collection) => collection.accountId === accountId)
  const canMap = formatMode === 'single' && destination !== '' && picked.length > 1
  const busy = uploading || retryingFinalization

  useEffect(() => {
    return () => {
      uploadControllerRef.current?.abort()
      for (const photo of photosRef.current) URL.revokeObjectURL(photo.url)
    }
  }, [])

  useEffect(() => {
    const next = picked.map((file) => ({
      url: URL.createObjectURL(file),
      video: file.type.startsWith('video/'),
    }))
    setCoverPreviews(next)
    return () => {
      for (const item of next) URL.revokeObjectURL(item.url)
    }
  }, [picked])

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitLock.current || busy) return
    submitLock.current = true
    try {
    if (!accountId) {
      setError('Choose a client account.')
      return
    }
    if (destination === 'new' && !collectionName.trim()) {
      setError('Name the collection.')
      return
    }
    if (formatMode === 'several') {
      await uploadSeveral()
      return
    }
    if (picked.length === 0) {
      setError('Choose a photo or video.')
      return
    }
    if (canMap && maps.some((map) => map.order.length < 2)) {
      setError('Each content map needs at least two files.')
      return
    }

    setUploading(true)
    setError('')
    setRecovery(null)
    const controller = new AbortController()
    uploadControllerRef.current = controller

    try {
    const result = await runSingleFormatUpload({
      accountId,
      destination,
      collectionName,
      collectionDescription,
      tags,
      suggestedUse,
      useMode,
      fileUses,
      standardNames,
      picked,
      maps,
      coverIndex,
      signal: controller.signal,
      onProgress: setProgress,
    })

    if (result.ok) {
      onUploaded()
      return
    }

    setRecovery(result)
    setError(result.error)
    } finally {
      uploadControllerRef.current = null
      setUploading(false)
      setProgress('')
    }
    } finally {
      submitLock.current = false
    }
  }

  function updatePhoto(next: PhotoDraft) {
    setPhotos((current) => current.map((photo) => (photo.key === next.key ? next : photo)))
  }

  function removePhoto(key: string) {
    setPhotos((current) => {
      const photo = current.find((item) => item.key === key)
      if (photo) URL.revokeObjectURL(photo.url)
      return current.filter((item) => item.key !== key)
    })
  }

  async function uploadSeveral() {
    if (photos.length === 0) {
      setError('Choose at least one photo.')
      return
    }
    const prepared: { photo: PhotoDraft; customs: ReadyCustomSize[] }[] = []
    for (const photo of photos) {
      if (!isImageFile(photo.file)) {
        setError('Each file needs to be a photo.')
        return
      }
      switch (severalMode) {
        case 'ready':
          for (const format of EXPORT_FORMATS) {
            const extra = photo.readyFiles[format.id]
            if (extra && !isImageFile(extra)) {
              setError(`${format.label} needs to be a photo.`)
              return
            }
          }
          prepared.push({ photo, customs: [] })
          break
        case 'make': {
          const customs = readReadyCustoms(photo)
          if ('error' in customs) {
            setError(customs.error)
            return
          }
          prepared.push({ photo, customs })
          break
        }
        default: {
          const unreachable: never = severalMode
          setError(unreachable)
          return
        }
      }
    }

    setUploading(true)
    setError('')
    setRecovery(null)
    const controller = new AbortController()
    uploadControllerRef.current = controller

    try {
    const result = await runSeveralFormatUpload({
      accountId,
      destination,
      collectionName,
      collectionDescription,
      tags,
      suggestedUse,
      standardNames,
      severalMode,
      prepared,
      coverIndex,
      signal: controller.signal,
      onProgress: setProgress,
    })

    if (result.ok) {
      onUploaded()
      return
    }

    setRecovery(result)
    setError(result.error)
    } finally {
      uploadControllerRef.current = null
      setUploading(false)
      setProgress('')
    }
  }

  async function onRetryFinalization() {
    if (!recovery?.pendingFinalization || busy || submitLock.current) return
    submitLock.current = true
    setRetryingFinalization(true)
    try {
    const retried = await finalizeUploadBatch(recovery.pendingFinalization)

    if (retried.ok && retried.pending.completeBatch) {
      setRecovery(null)
      setError('')
      onUploaded()
      return
    }

    if (retried.ok) {
      toast('Saved files synced to library', 'success')
      setRecovery({
        ...recovery,
        finalizationOk: true,
        finalizationError: null,
        pendingFinalization: null,
      })
      return
    }

    setRecovery({
      ...recovery,
      finalizationOk: false,
      finalizationError: retried.error,
      pendingFinalization: retried.pending,
    })
    setError(retried.error)
    } finally {
      setRetryingFinalization(false)
      submitLock.current = false
    }
  }

  return (
    <>
      <div className="modal-backdrop" onClick={() => (busy ? undefined : onClose())} />
      <form className="card upload-dialog upload-dialog-wide" onSubmit={(event) => void onSubmit(event)}>
        <div className="upload-head">
          <div>
            <div className="eyebrow">Google Drive</div>
            <h2>Upload assets</h2>
          </div>
          <button type="button" className="close" onClick={onClose} disabled={busy} aria-label="Close">
            <Icon name="close" />
          </button>
        </div>
        <p className="upload-note">
          Files are saved in the client folder inside Clients. A new collection stays hidden until you publish it. Files added
          to the library show up in My Content straight away.
        </p>
        <div className="field">
          <label htmlFor="upload-account">Client</label>
          <select
            id="upload-account"
            value={accountId}
            disabled={busy || accounts.length === 0}
            onChange={(event) => {
              setAccountId(event.target.value)
              setDestination('')
            }}
          >
            {accounts.length === 0 ? <option value="">No client folder yet</option> : null}
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.label}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="upload-destination">Destination</label>
          <select
            id="upload-destination"
            value={destination}
            disabled={busy}
            onChange={(event) => setDestination(event.target.value)}
          >
            <option value="">Library</option>
            {destinations.map((collection) => (
              <option key={collection.id} value={collection.id}>
                {collection.title} · {collection.published ? 'Published' : 'Draft'}
              </option>
            ))}
            <option value="new">New collection</option>
          </select>
        </div>
        {destination === 'new' ? (
          <div className="field">
            <label htmlFor="upload-collection">Collection name</label>
            <input
              id="upload-collection"
              value={collectionName}
              disabled={busy}
              onChange={(event) => setCollectionName(event.target.value)}
            />
          </div>
        ) : null}
        {destination === 'new' ? (
          <div className="field">
            <label htmlFor="upload-collection-description">Collection description</label>
            <textarea
              id="upload-collection-description"
              value={collectionDescription}
              disabled={busy}
              maxLength={500}
              placeholder="Optional. Shown on the collection."
              onChange={(event) => setCollectionDescription(event.target.value)}
            />
          </div>
        ) : null}
        {destination === 'new' ? (
          <CoverChoices
            items={
              formatMode === 'several'
                ? photos.map((photo) => ({ key: photo.key, label: photo.file.name, url: photo.url, video: false }))
                : coverPreviews.map((item, index) => ({
                    key: `${item.url}-${index}`,
                    label: picked[index]?.name ?? 'File',
                    url: item.url,
                    video: item.video,
                  }))
            }
            selected={coverIndex}
            disabled={busy}
            onSelect={setCoverIndex}
          />
        ) : null}
        <div className="field">
          <label htmlFor="upload-tags">Tags</label>
          <input
            id="upload-tags"
            value={tags}
            disabled={busy}
            placeholder="Instagram, Campaigns"
            onChange={(event) => setTags(event.target.value)}
          />
        </div>
        {picked.length > 1 ? (
          <div className="upload-choice">
            <span>Suggested use</span>
            <div className="inline-controls">
              <button type="button" className={useMode === 'shared' ? 'pill active' : 'pill'} disabled={busy} onClick={() => setUseMode('shared')}>
                Same for every file
              </button>
              <button type="button" className={useMode === 'each' ? 'pill active' : 'pill'} disabled={busy} onClick={() => setUseMode('each')}>
                Specific to each file
              </button>
            </div>
          </div>
        ) : null}
        {picked.length <= 1 || useMode === 'shared' ? (
          <div className="field">
            <label htmlFor="upload-use">Suggested use</label>
            <textarea
              id="upload-use"
              value={suggestedUse}
              disabled={busy}
              maxLength={500}
              placeholder="Optional. How the client should use this file."
              onChange={(event) => setSuggestedUse(event.target.value)}
            />
          </div>
        ) : (
          <div className="upload-uses">
            {picked.map((file, index) => (
              <label key={`${file.name}-${file.size}-${index}`} className="field">
                <span>{file.name}</span>
                <textarea
                  value={fileUses[index] ?? ''}
                  disabled={busy}
                  maxLength={500}
                  placeholder="Optional suggested use for this file."
                  onChange={(event) =>
                    setFileUses((current) => {
                      const next = picked.map((_, item) => current[item] ?? '')
                      next[index] = event.target.value
                      return next
                    })
                  }
                />
              </label>
            ))}
          </div>
        )}
        <div className="upload-choice">
          <span>Are all of these photos a single format?</span>
          <div className="inline-controls">
            <button
              type="button"
              className={formatMode === 'single' ? 'pill active' : 'pill'}
              disabled={busy}
              onClick={() => setFormatMode('single')}
            >
              One format
            </button>
            <button
              type="button"
              className={formatMode === 'several' ? 'pill active' : 'pill'}
              disabled={busy}
              onClick={() => {
                setFormatMode('several')
                setPicked([])
                setFileUses([])
                setMaps([])
                setUseMode('shared')
              }}
            >
              Several formats
            </button>
          </div>
        </div>
        {formatMode === 'single' ? (
          <div className="field">
            <label htmlFor="upload-files">Files</label>
            <input
              id="upload-files"
              type="file"
              accept="image/*,video/*"
              multiple
              disabled={busy}
              required={picked.length === 0}
              onChange={(event) => {
                const next = [...(event.target.files ?? [])]
                setPicked(next)
                setFileUses(next.map(() => ''))
                setUseMode('shared')
                setMaps([])
              }}
            />
          </div>
        ) : null}
        {formatMode === 'several' ? (
          <div className="format-uploads">
            <p>Add the photos people see in the library. Scroll sideways when there is more than one.</p>
            <div className="inline-controls">
              <button
                type="button"
                className={severalMode === 'ready' ? 'pill active' : 'pill'}
                disabled={busy}
                onClick={() => setSeveralMode('ready')}
              >
                Upload finished files
              </button>
              <button
                type="button"
                className={severalMode === 'make' ? 'pill active' : 'pill'}
                disabled={busy}
                onClick={() => setSeveralMode('make')}
              >
                Make formats here
              </button>
            </div>
            {severalMode === 'make' ? (
              <p>One photo is uploaded. Each format is created from the saved crop when someone downloads it.</p>
            ) : null}
            <label className="field">
              <span>Photos</span>
              <input
                type="file"
                accept="image/*"
                multiple
                disabled={busy}
                required={photos.length === 0}
                onChange={(event) => {
                  const files = [...(event.target.files ?? [])]
                  const images = files.filter(isImageFile)
                  if (images.length !== files.length) setError('Each file needs to be a photo.')
                  setPhotos((current) => [...current, ...images.map((file) => blankPhoto(file, current[0]))])
                  event.target.value = ''
                }}
              />
            </label>
            <PhotoRail
              photos={photos}
              mode={severalMode}
              uploading={busy}
              onChange={updatePhoto}
              onReplace={setPhotos}
              onRemove={removePhoto}
            />
          </div>
        ) : null}
        {(formatMode === 'single' && picked.length > 0) || (formatMode === 'several' && photos.length > 0) ? (
          <label className="upload-check">
            <input type="checkbox" checked={standardNames} disabled={busy} onChange={(event) => setStandardNames(event.target.checked)} />
            <span>Rename to Photo #1, Video #1, and so on. Numbers continue from the standard names already in this folder.</span>
          </label>
        ) : null}
        {canMap ? <UploadMaps files={picked} maps={maps} onChange={setMaps} /> : null}
        {error ? <div className="demo-note">{error}</div> : null}
        {recovery ? (
          <div className="demo-note" role="status">
            <div>
              {recovery.uploadedIds.length > 0
                ? `${recovery.uploadedIds.length} file(s) saved to Drive`
                : 'No files were saved to Drive.'}
              {recovery.failedItems.length > 0 ? ` · ${recovery.failedItems.length} file(s) not uploaded.` : ''}
            </div>
            {recovery.uploadedIds.length > 0 ? (
              <div>
                {recovery.finalizationOk
                  ? 'Saved files were synced to the library.'
                  : `Finalization needs retry: ${recovery.finalizationError || 'The upload could not be finalized.'}`}
              </div>
            ) : null}
            {recovery.pendingFinalization ? (
              <button
                type="button"
                className="btn ghost"
                disabled={busy}
                onClick={() => void onRetryFinalization()}
              >
                {retryingFinalization ? 'Retrying finalization...' : 'Retry finalization'}
              </button>
            ) : null}
          </div>
        ) : null}
        <button type="submit" className="btn primary wide" disabled={busy || accounts.length === 0}>
          {uploading ? progress || 'Uploading' : 'Save to Drive'}
        </button>
        {uploading ? (
          <button type="button" className="btn ghost wide" onClick={() => uploadControllerRef.current?.abort()}>
            Cancel upload
          </button>
        ) : null}
      </form>
    </>
  )
}

function readReadyCustoms(photo: PhotoDraft): ReadyCustomSize[] | { error: string } {
  const sizes: ReadyCustomSize[] = []
  for (const row of photo.customs) {
    const size = readCustomSize(row)
    if (!size) continue
    if ('error' in size) return size
    sizes.push(size)
  }
  return sizes
}
