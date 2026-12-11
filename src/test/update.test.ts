import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { commandFor, installLatestArgs, registryUrl } from '../update.js'

describe('installLatestArgs', () => {
  it('installs the latest restriflow from the given registry and asks it for a fresh answer', () => {
    assert.deepEqual(installLatestArgs('https://registry.example/'), [
      'install',
      '-g',
      'restriflow@latest',
      '--registry',
      'https://registry.example/',
      '--prefer-online',
    ])
  })

  it('uses the production registry', () => {
    assert.equal(registryUrl, 'https://registry.respati.web.id/')
  })
})

describe('commandFor', () => {
  it('starts npm through cmd.exe on Windows, and directly elsewhere', () => {
    assert.deepEqual(commandFor('win32', 'npm', ['-v']), ['cmd.exe', ['/d', '/c', 'npm', '-v']])
    assert.deepEqual(commandFor('linux', 'npm', ['-v']), ['npm', ['-v']])
  })
})
