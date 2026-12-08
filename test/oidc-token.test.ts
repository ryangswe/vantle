import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

// scripts/github-oidc-token.sh fetches a GitHub Actions identity token. These runs put a fake
// curl first on PATH, so nothing goes over the network.
const script = path.resolve(import.meta.dirname, '../scripts/github-oidc-token.sh')
const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function run(curl: { stdout: string; exit: number }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'vantle-oidc-'))
  dirs.push(dir)
  const bin = path.join(dir, 'bin')
  const args = path.join(dir, 'curl-args')
  writeFileSync(path.join(dir, 'reply'), curl.stdout)
  mkdirSync(bin)
  writeFileSync(path.join(bin, 'curl'), `#!/bin/sh\nprintf '%s\\n' "$@" > '${args}'\ncat '${path.join(dir, 'reply')}'\nexit ${curl.exit}\n`)
  chmodSync(path.join(bin, 'curl'), 0o755)
  const tokenFile = path.join(dir, 'token')
  writeFileSync(tokenFile, 'old\n', { mode: 0o600 })
  const result = spawnSync('bash', [script], {
    encoding: 'utf8',
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'request-token',
      ACTIONS_ID_TOKEN_REQUEST_URL: 'https://example.invalid/token?x=1',
      ANTHROPIC_IDENTITY_TOKEN_FILE: tokenFile,
    },
  })
  return {
    status: result.status,
    stderr: result.stderr,
    token: readFileSync(tokenFile, 'utf8'),
    curlArgs: existsSync(args) ? readFileSync(args, 'utf8').split('\n') : [],
    leftovers: readdirSync(dir).filter((f) => f.startsWith('token.')),
    mode: statSync(tokenFile).mode & 0o777,
  }
}

describe('github-oidc-token.sh', () => {
  it('writes the token GitHub sends, with a time limit on the request', () => {
    const r = run({ stdout: '{"value":"tok123","count":1}', exit: 0 })
    expect(r.status).toBe(0)
    expect(r.token).toBe('tok123\n')
    expect(r.curlArgs).toContain('-fsS')
    expect(r.curlArgs).toContain('--max-time')
    expect(r.leftovers).toEqual([])
    expect(r.mode).toBe(0o600)
  })

  it.each([
    ['GitHub answers with an HTTP error', { stdout: '', exit: 22 }, "didn't return an identity token (curl exit 22)"],
    ['the request times out', { stdout: '', exit: 28 }, "didn't return an identity token (curl exit 28)"],
    ['the reply has no token', { stdout: '{"message":"Bad credentials"}', exit: 0 }, 'no token in it'],
    ["the reply isn't JSON", { stdout: '<html>busy</html>', exit: 0 }, 'no token in it'],
  ])('fails, and keeps the old file, when %s', (_, curl, message) => {
    const r = run(curl)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain(message)
    expect(r.token).toBe('old\n')
    expect(r.leftovers).toEqual([])
  })
})
