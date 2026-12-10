import assert from 'node:assert/strict'
import { createCipheriv, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { openSignInBox } from '../cloud/box.js'
import { readCredentials, writeCredentials } from '../cloud/credentials.js'
import { signIn } from '../cloud/login.js'

// Seals a token the way the portal does, so the loopback round trip runs against the real layout.
function sealLikePortal(clientPublicKey: string, token: string): string {
  const spki = Buffer.from('302a300506032b656e032100', 'hex')
  const clientRaw = Buffer.from(clientPublicKey, 'base64url')
  const clientKey = createPublicKey({ key: Buffer.concat([spki, clientRaw]), format: 'der', type: 'spki' })
  const ephemeral = generateKeyPairSync('x25519')
  const serverRaw = ephemeral.publicKey.export({ format: 'der', type: 'spki' }).subarray(12)
  const shared = diffieHellman({ privateKey: ephemeral.privateKey, publicKey: clientKey })
  const key = Buffer.from(hkdfSync('sha256', shared, Buffer.concat([serverRaw, clientRaw]), Buffer.from('api-docs desktop sign-in v1'), 32))
  const header = Buffer.from([1])
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.concat([header, serverRaw]))
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()])
  return Buffer.concat([header, serverRaw, iv, cipher.getAuthTag(), ciphertext]).toString('base64url')
}

describe('cloud sign-in', () => {
  it('receives the sealed session on the loopback callback and returns the token', async () => {
    let opened = ''
    const pending = signIn(new URL('https://portal.test'), (url) => {
      opened = url
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    const link = new URL(opened)
    assert.equal(link.origin + link.pathname, 'https://portal.test/desktop-login')
    const redirect = new URL(link.searchParams.get('redirect') ?? '')
    assert.equal(redirect.hostname, '127.0.0.1')
    assert.equal(redirect.pathname, '/callback')

    const box = sealLikePortal(link.searchParams.get('pk') ?? '', 'session-token-1')
    const answer = await fetch(`${redirect.href}?state=${encodeURIComponent(link.searchParams.get('desktopLoginState') ?? '')}&box=${box}`)
    assert.equal(answer.status, 200)
    assert.equal(await pending, 'session-token-1')
  })

  it('closes its listener and every connection once the sign-in is received, so the command can exit', async () => {
    let opened = ''
    const pending = signIn(new URL('https://portal.test'), (url) => {
      opened = url
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    const link = new URL(opened)
    const redirect = new URL(link.searchParams.get('redirect') ?? '')
    const box = sealLikePortal(link.searchParams.get('pk') ?? '', 'session-token-3')
    // The browser keeps its connection open after the page loads, as it does in practice.
    const answer = await fetch(`${redirect.href}?state=${encodeURIComponent(link.searchParams.get('desktopLoginState') ?? '')}&box=${box}`)
    assert.equal(await answer.text(), 'Signed in successfully. You can close this tab and return to the terminal.')
    assert.equal(await pending, 'session-token-3')
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.equal(process.getActiveResourcesInfo().includes('TCPServerWrap'), false)
    assert.equal(process.getActiveResourcesInfo().includes('TCPSocketWrap'), false)
  })

  it('refuses a callback whose state does not match this attempt', async () => {
    let opened = ''
    const pending = signIn(new URL('https://portal.test'), (url) => {
      opened = url
    }, 2000).catch((error: Error) => error.message)
    await new Promise((resolve) => setTimeout(resolve, 50))
    const redirect = new URL(new URL(opened).searchParams.get('redirect') ?? '')
    const answer = await fetch(`${redirect.href}?state=wrong&box=abc`)
    assert.equal(answer.status, 400)
    assert.equal(await pending, 'Sign-in timed out. Run restriflow cloud login again.')
  })

  it('opens a box only with the key it was sealed for', () => {
    const pair = generateKeyPairSync('x25519')
    const publicKey = pair.publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64url')
    const box = sealLikePortal(publicKey, 'token-2')
    assert.equal(openSignInBox(pair.privateKey, box), 'token-2')
    const other = generateKeyPairSync('x25519')
    assert.throws(() => openSignInBox(other.privateKey, box))
  })
})

describe('cloud credentials', () => {
  it('are written private to the user and read back', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'restriflow-test-')), 'cloud.json')
    writeCredentials({ server: 'https://portal.test', token: 'secret', device: 'laptop' }, path)
    assert.deepEqual(readCredentials(path), { server: 'https://portal.test', token: 'secret', device: 'laptop' })
    assert.equal(statSync(path).mode & 0o777, 0o600)
    assert.match(readFileSync(path, 'utf8'), /secret/)
  })
})
