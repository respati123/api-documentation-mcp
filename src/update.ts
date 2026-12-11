import { spawn } from 'node:child_process'

// The RestriFlow registry that publishes this package. Installs always come from here, never from the local npm config.
export const registryUrl = 'https://registry.respati.web.id/'

// --prefer-online asks the registry for the newest version even when npm has it cached.
export function installLatestArgs(registry: string): string[] {
  return ['install', '-g', 'restriflow@latest', '--registry', registry, '--prefer-online']
}

export function runUpdate(): Promise<void> {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  return new Promise((resolve, reject) => {
    const child = spawn(npm, installLatestArgs(registryUrl), { stdio: 'inherit' })
    child.on('error', reject)
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`restriflow update failed (npm exit code ${code}). The installed version still works.`))))
  })
}
