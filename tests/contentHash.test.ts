import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { dropboxContentHash } from '../app/utils/contentHash'

describe('dropboxContentHash', () => {
  it('is the SHA-256 of each 4 MB block’s SHA-256, joined', async () => {
    const bytes = new Uint8Array(4 * 1024 * 1024 + 10).map((_, i) => i % 251)
    const blocks = [bytes.subarray(0, 4 * 1024 * 1024), bytes.subarray(4 * 1024 * 1024)]
    const expected = createHash('sha256').update(Buffer.concat(blocks.map(block => createHash('sha256').update(block).digest()))).digest('hex')
    expect(await dropboxContentHash(new Blob([bytes]))).toBe(expected)
    // an empty file is the hash of nothing joined
    expect(await dropboxContentHash(new Blob([]))).toBe(createHash('sha256').update(Buffer.alloc(0)).digest('hex'))
  })
})
