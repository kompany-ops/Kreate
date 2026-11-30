/**
 * Dropbox's content hash of a file, worked out on the phone: the SHA-256 of each 4 MB block,
 * joined, then the SHA-256 of that, in hex. It's what Dropbox reports for the file once uploaded,
 * so a clip can be matched with one already in Dropbox (the b-roll libraries) before it's sent.
 * https://www.dropbox.com/developers/reference/content-hash
 */
const BLOCK = 4 * 1024 * 1024

export async function dropboxContentHash(file: Blob): Promise<string> {
  const blocks: ArrayBuffer[] = []
  for (let start = 0; start < file.size; start += BLOCK) {
    blocks.push(await crypto.subtle.digest('SHA-256', await file.slice(start, start + BLOCK).arrayBuffer()))
  }
  const joined = new Uint8Array(blocks.length * 32)
  blocks.forEach((block, index) => joined.set(new Uint8Array(block), index * 32))
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', joined))
  return [...digest].map(byte => byte.toString(16).padStart(2, '0')).join('')
}
