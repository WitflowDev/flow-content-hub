import { expect, test } from 'vitest'
import { selectZipFiles } from '@/lib/drive/zip-request'

test('selectZipFiles rejects more than 150 ids before mapping them', () => {
  const fileIds = Array.from({ length: 151 }, () => ({
    toString() {
      throw new Error('mapped too early')
    },
  }))

  expect(selectZipFiles(fileIds, 'Coleção')).toEqual({ ok: false, reason: 'too-many' })
})

test('selectZipFiles maps ids only after the length check passes', () => {
  const fileIds = ['file1234567890', 'file0987654321']
  expect(selectZipFiles(fileIds, 'Coleção')).toEqual({
    ok: true,
    fileIds,
    name: 'Coleção',
  })
})
