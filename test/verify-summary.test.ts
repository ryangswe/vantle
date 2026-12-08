import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import type { Verification } from '../src/schema/flow.js'
import { verificationFailed, verificationMark } from '../src/verify/verify.js'
import { tempProject } from './helpers.js'

function run(counts: Partial<Verification['counts']>, extra: Partial<Verification> = {}): Verification {
  return {
    verifiedAt: '2026-12-08T00:00:00.000Z',
    arrowsVerified: 0,
    arrowsTotal: 4,
    counts: { verified: 0, failed: 0, untestable: 0, unverified: 0, ...counts },
    codeChanged: false,
    generatedTests: 0,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: null,
    durationMs: 10,
    ...extra,
  }
}

const missingGap: Verification['completeness'] = {
  places: 1,
  reachedByPaths: 0,
  reachedOnChart: 0,
  gaps: [{ id: 'g1', status: 'missing', kind: 'exit', file: 'src/main.ts', line: 3, symbol: 'canExport', code: 'return 1' }],
}

describe("verify's summary mark", () => {
  it('shows a check when at least one path verified and nothing failed', () => {
    expect(verificationMark(run({ verified: 1, unverified: 2 }))).toBe('✔')
  })

  it('shows no check when no path verified', () => {
    expect(verificationMark(run({ unverified: 3 }))).toBe('○')
    expect(verificationMark(run({ untestable: 2 }))).toBe('○')
    expect(verificationMark(run({}))).toBe('○')
    expect(verificationFailed(run({ unverified: 3 }))).toBe(false)
  })

  it('shows a cross when a path failed, a branch is missing or the chart is out of date, whatever verified', () => {
    for (const verified of [0, 2]) {
      expect(verificationMark(run({ verified, failed: 1 }))).toBe('✖')
      expect(verificationMark(run({ verified }, { outOfDate: true }))).toBe('✖')
      expect(verificationMark(run({ verified }, { completeness: missingGap }))).toBe('✖')
    }
  })
})

describe('vantle verify with nothing verified', () => {
  it('prints no check mark, and exits 0', async () => {
    const dir = tempProject({
      'main.ts': `
// @vantle: "Can this user export?"
export function canExport(plan: string, admin: boolean): boolean {
  if (plan === 'free') return false
  if (admin) return true
  return false
}
`,
    })
    // No credentials and no saved tests, so every path stays unverified.
    const cli = (...args: string[]) =>
      promisify(execFile)(path.resolve(import.meta.dirname, '../node_modules/.bin/tsx'), [path.resolve(import.meta.dirname, '../src/cli.ts'), '-p', dir, ...args], {
        env: { PATH: process.env.PATH, HOME: dir },
      })
    await cli('extract')
    const { stdout } = await cli('verify')
    expect(stdout).toMatch(/^○ can-export {2}0 verified · 0 failed · 0 couldn't build a test · \d+ unverified/m)
    expect(stdout).not.toContain('✔')
    expect(stdout).toContain('No Anthropic credentials')
  }, 60_000)
})
