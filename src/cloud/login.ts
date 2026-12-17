import { generateKeyPairSync, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { openSignInBox } from './box.js'

const signInTimeoutMs = 5 * 60_000

// Windows: not `cmd /c start`, because cmd cuts the URL at the first `&`.
export function browserCommand(platform: NodeJS.Platform, url: string): [string, string[]] {
  if (platform === 'win32') return ['rundll32', ['url.dll,FileProtocolHandler', url]]
  return [platform === 'darwin' ? 'open' : 'xdg-open', [url]]
}

// Opens the portal's sign-in page with a loopback address of this process. The page approves the session for this
// attempt's public key and sends the sealed box back here. Only the matching state is accepted.
export async function signIn(portal: URL, onUrl: (url: string) => void, timeoutMs = signInTimeoutMs): Promise<string> {
  const pair = generateKeyPairSync('x25519')
  const publicKey = pair.publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64url')
  const state = randomBytes(32).toString('base64url')

  return new Promise<string>((resolve, reject) => {
    let server: Server
    const finish = (error: Error | null, token = '') => {
      clearTimeout(timer)
      server.close()
      // Browsers keep the callback connection open, and close() waits for it.
      server.closeAllConnections()
      if (error) reject(error)
      else resolve(token)
    }
    const timer = setTimeout(() => finish(new Error('Sign-in timed out. Run restriflow cloud login again.')), timeoutMs)

    server = createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      if (url.pathname !== '/callback') {
        response.writeHead(404).end()
        return
      }
      const given = Buffer.from(url.searchParams.get('state') ?? '')
      const expected = Buffer.from(state)
      const box = url.searchParams.get('box') ?? ''
      if (given.length !== expected.length || !timingSafeEqual(given, expected) || !box) {
        response.writeHead(400, { 'content-type': 'text/plain' }).end('This sign-in does not match the command line attempt.')
        return
      }
      let token: string
      try {
        token = openSignInBox(pair.privateKey, box)
      } catch {
        response.writeHead(400, { 'content-type': 'text/plain' }).end('The sign-in could not be opened.')
        finish(new Error('The sign-in could not be opened.'))
        return
      }
      response.writeHead(200, { 'content-type': 'text/plain' }).end('Signed in successfully. You can close this tab and return to the terminal.')
      finish(null, token)
    })

    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo
      const url = new URL('/desktop-login', portal)
      url.searchParams.set('desktopLoginState', state)
      url.searchParams.set('redirect', `http://127.0.0.1:${port}/callback`)
      url.searchParams.set('pk', publicKey)
      onUrl(url.toString())
    })
  })
}
