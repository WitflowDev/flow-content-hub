export function applyOptimisticToggle(current: readonly string[], fileId: string, had: boolean): string[] {
  if (had) return current.filter((id) => id !== fileId)
  return current.includes(fileId) ? [...current] : [...current, fileId]
}

export function reconcileFavoriteSuccess(
  current: readonly string[],
  fileId: string,
  serverIds: readonly string[],
  opSeq: number,
  latestGlobalSeq: number,
  latestFileSeq: number | undefined,
): string[] {
  if (opSeq === latestGlobalSeq) return [...serverIds]
  if (latestFileSeq !== opSeq) return [...current]
  const serverHas = serverIds.includes(fileId)
  return applyOptimisticToggle(current, fileId, !serverHas)
}

export function reconcileFavoriteRollback(
  current: readonly string[],
  fileId: string,
  had: boolean,
  opSeq: number,
  latestFileSeq: number | undefined,
): string[] {
  if (latestFileSeq !== opSeq) return [...current]
  return applyOptimisticToggle(current, fileId, !had)
}
