import assert from 'node:assert/strict'
import { createCipheriv, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { openSignInBox } from '../cloud/box.js'
import { type Keychain, osKeychain, readCredentials, signOut, writeCredentials } from '../cloud/credentials.js'
import { browserCommand, signIn } from '../cloud/login.js'
import { callCloudTool } from '../cloud/rpc.js'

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
  it('hands the whole sign-in link to the browser on Windows, without a shell', () => {
    const url = 'https://portal.test/desktop-login?desktopLoginState=a&redirect=b&pk=c'
    assert.deepEqual(browserCommand('win32', url), ['rundll32', ['url.dll,FileProtocolHandler', url]])
  })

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
  function memoryKeychain(): Keychain {
    const tokens = new Map<string, string>()
    return (server) => ({
      getPassword: () => tokens.get(server) ?? null,
      setPassword: (token) => void tokens.set(server, token),
      deleteCredential: () => tokens.delete(server),
    })
  }
  const legacyFile = (content?: object) => {
    const path = join(mkdtempSync(join(tmpdir(), 'restriflow-test-')), 'cloud.json')
    if (content) writeFileSync(path, JSON.stringify(content))
    return path
  }
  const server = 'https://portal.test'

  it('are kept per server in the keychain', () => {
    const keychain = memoryKeychain()
    writeCredentials(keychain, { server, token: 'secret' }, legacyFile())
    assert.deepEqual(readCredentials(keychain, server, legacyFile()), { server, token: 'secret' })
    assert.equal(readCredentials(keychain, 'https://other.test', legacyFile()), undefined)
  })

  it('move out of the old plain file, which is removed', () => {
    const keychain = memoryKeychain()
    const path = legacyFile({ server, token: 'old', device: 'laptop' })
    assert.deepEqual(readCredentials(keychain, server, path), { server, token: 'old' })
    assert.equal(existsSync(path), false)
    assert.equal(keychain(server).getPassword(), 'old')
  })

  it('leave the file of another server alone', () => {
    const path = legacyFile({ server: 'https://other.test', token: 'old' })
    assert.equal(readCredentials(memoryKeychain(), server, path), undefined)
    assert.equal(existsSync(path), true)
  })

  it('keep the old file when the keychain refuses the token', () => {
    const path = legacyFile({ server, token: 'old' })
    const locked: Keychain = () => ({
      getPassword: () => null,
      setPassword: () => {
        throw new Error('locked')
      },
      deleteCredential: () => false,
    })
    assert.throws(() => readCredentials(locked, server, path), /locked/)
    assert.equal(existsSync(path), true)
  })

  it('are removed on sign-out, which also ends the session on the server', async () => {
    const keychain = memoryKeychain()
    writeCredentials(keychain, { server, token: 'secret' }, legacyFile())
    const realFetch = globalThis.fetch
    const calls: string[] = []
    globalThis.fetch = (async (url: URL, init: RequestInit) => {
      calls.push(`${init.method} ${url.href} ${(init.headers as Record<string, string>).authorization}`)
      return new Response(null, { status: 204 })
    }) as typeof fetch
    try {
      assert.deepEqual(await signOut(keychain, server, legacyFile()), { revoked: true })
    } finally {
      globalThis.fetch = realFetch
    }
    assert.deepEqual(calls, ['POST https://portal.test/api/auth/logout Bearer secret'])
    assert.equal(keychain(server).getPassword(), null)
  })

  // CI runs this on macOS and Windows. Linux runners have no Secret Service.
  it('round-trip through the real OS keychain', { skip: !process.env.RESTRIFLOW_KEYCHAIN_TEST }, async () => {
    const entry = (await osKeychain())('https://selftest.invalid')
    entry.setPassword('selftest')
    assert.equal(entry.getPassword(), 'selftest')
    assert.equal(entry.deleteCredential(), true)
    assert.equal(entry.getPassword(), null)
  })
})

describe('cloud tool answers', () => {
  it('reads JSON answers, and keeps a refusal that is a plain sentence', async (context) => {
    const answers = [{ content: [{ text: '{"ok":true}' }] }, { isError: true, content: [{ text: 'Default value is not supported.' }] }]
    context.mock.method(globalThis, 'fetch', async () => Response.json({ result: answers.shift() }))
    const credentials = { server: 'http://localhost', token: 'test' }
    assert.deepEqual(await callCloudTool(credentials, 'a', {}), { isError: false, value: { ok: true } })
    assert.deepEqual(await callCloudTool(credentials, 'a', {}), { isError: true, value: 'Default value is not supported.' })
  })
})
