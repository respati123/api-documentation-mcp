import { execFile, spawn } from 'node:child_process'

// The RestriFlow registry that publishes this package. Installs always come from here, never from the local npm config.
export const registryUrl = 'https://registry.respati.web.id/'

// --prefer-online asks the registry for the newest version even when npm has it cached.
export function installLatestArgs(registry: string): string[] {
  return ['install', '-g', 'restriflow@latest', '--registry', registry, '--prefer-online']
}

// npm and restriflow are .cmd files on Windows, which Node can only start through cmd.exe. Every argument here is fixed text without spaces.
export function commandFor(platform: NodeJS.Platform, command: string, args: string[]): [string, string[]] {
  return platform === 'win32' ? ['cmd.exe', ['/d', '/c', command, ...args]] : [command, args]
}

export function runUpdate(): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(...commandFor(process.platform, 'npm', installLatestArgs(registryUrl)), { stdio: 'inherit' })
    child.on('error', reject)
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`restriflow update failed (npm exit code ${code}). The installed version still works.`))))
  })
}

// Prints the version that is now installed. Runs the global binary, so it reports the new version, not this process.
export function printInstalledVersion(): Promise<void> {
  return new Promise((resolve) => {
    execFile(...commandFor(process.platform, 'restriflow', ['--version']), (error, stdout) => {
      if (!error) process.stdout.write(`restriflow ${stdout.trim()} is installed.\n`)
      resolve()
    })
  })
}
