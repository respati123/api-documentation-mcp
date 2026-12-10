import { createDecipheriv, createPublicKey, diffieHellman, hkdfSync, type KeyObject } from 'node:crypto'

// Opens the sign-in box the portal seals with this attempt's public key. The server writes the same layout in
// cloud/server/src/services/desktop-box.ts: version (1) | server ephemeral public key (32) | iv (12) | tag (16) | ciphertext.
const version = 1
const spkiPrefix = Buffer.from('302a300506032b656e032100', 'hex')
const info = Buffer.from('api-docs desktop sign-in v1')

export function openSignInBox(privateKey: KeyObject, box: string): string {
  const data = Buffer.from(box, 'base64url')
  if (data.length < 62 || data[0] !== version) throw new Error('Unknown sign-in box.')
  const serverRaw = data.subarray(1, 33)
  const iv = data.subarray(33, 45)
  const tag = data.subarray(45, 61)
  const serverKey = createPublicKey({ key: Buffer.concat([spkiPrefix, serverRaw]), format: 'der', type: 'spki' })
  const clientRaw = createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).subarray(12)
  const shared = diffieHellman({ privateKey, publicKey: serverKey })
  const key = Buffer.from(hkdfSync('sha256', shared, Buffer.concat([serverRaw, clientRaw]), info, 32))
  const decipher = createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAAD(Buffer.concat([Buffer.from([version]), serverRaw]))
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(data.subarray(61)), decipher.final()]).toString('utf8')
}
