import { execFile } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import Anthropic from '@anthropic-ai/sdk'
import { z } from 'zod'
import { anthropicModel, MissingCredentials, ModelRefusal, type StructuredModel } from '../src/label/model.js'
import { claudeTestWriter, type TestRequest } from '../src/verify/writer.js'
import { loadProject } from '../src/project.js'
import { testContext } from '../src/verify/context.js'
import { extract, tempProject } from './helpers.js'

const SOURCE = `
// @vantle: "Can this user export?"
export function canExport(plan: string, admin: boolean): boolean {
  if (plan === 'free') return false
  if (admin) return true
  return false
}
`

describe('a refusal while writing tests', () => {
  it('says the model declined to write tests, not to label', async () => {
    const refuses: StructuredModel = async () => {
      throw new ModelRefusal('The model declined to label this flow (cyber).', 'cyber')
    }
    const writer = claudeTestWriter(refuses, { model: 'claude-opus-5-5', effort: 'low' })
    const dir = tempProject({ 'main.ts': SOURCE })
    const flow = extract(dir)
    const request: TestRequest = { flow, context: testContext(loadProject(dir), flow), boxes: [], paths: [] }
    await expect(writer(request)).rejects.toThrow('The model declined to write tests for "can-export" (cyber).')
    await expect(writer(request)).rejects.toBeInstanceOf(ModelRefusal)
  })

  it('passes other errors through unchanged', async () => {
    const missing = new MissingCredentials('no key')
    const fails: StructuredModel = async () => {
      throw missing
    }
    const writer = claudeTestWriter(fails, { model: 'claude-opus-5-5', effort: 'low' })
    const dir = tempProject({ 'main.ts': SOURCE })
    const flow = extract(dir)
    await expect(writer({ flow, context: testContext(loadProject(dir), flow), boxes: [], paths: [] })).rejects.toBe(missing)
  })
})

describe('the model wrapper', () => {
  // A local stand-in for the Messages API that sends back whatever `reply` holds.
  let server: Server
  let reply: object = {}
  let seen: { beta: string; body: { output_config?: { format?: { type?: string } } } } | undefined
  let model: StructuredModel
  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = ''
      req.on('data', (d) => (body += d))
      req.on('end', () => {
        seen = { beta: String(req.headers['anthropic-beta'] ?? ''), body: JSON.parse(body) }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(reply))
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    model = anthropicModel(new Anthropic({ apiKey: 'test-key', baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }))
  })
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))

  const message = (content: object[], stop_reason: string, stop_details: object | null = null) => ({
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content,
    stop_reason,
    stop_details,
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5 },
  })
  const ask = () => model({ system: 's', prompt: 'p', schema: z.object({ answer: z.string() }), model: 'claude-opus-5-5', effort: 'low' })
  const refusal = { type: 'refusal', category: 'cyber', explanation: null }

  it.each([
    ['part-way through its answer', [{ type: 'text', text: '{"ans' }]],
    ['with an empty text block', [{ type: 'text', text: '' }]],
  ])('reports a refusal %s as a refusal', async (_, content) => {
    reply = message(content, 'refusal', refusal)
    await expect(ask()).rejects.toBeInstanceOf(ModelRefusal)
  })

  it('still parses a normal answer, and asks for structured output as before', async () => {
    reply = message([{ type: 'text', text: '{"answer":"yes"}' }], 'end_turn')
    const response = await ask()
    expect(response.output).toEqual({ answer: 'yes' })
    expect(seen!.beta).toContain('structured-outputs-2025-12-15')
    expect(seen!.body.output_config?.format?.type).toBe('json_schema')
  })
})

describe('vantle verify when the model refuses', () => {
  // A local stand-in for the Messages API that refuses every request.
  let server: Server
  let url = ''
  let requests = 0
  beforeAll(async () => {
    server = createServer((req, res) => {
      requests++
      req.resume()
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            id: 'msg_test',
            type: 'message',
            role: 'assistant',
            model: 'claude-opus-5-5',
            content: [],
            stop_reason: 'refusal',
            stop_details: { type: 'refusal', category: 'cyber', explanation: null },
            stop_sequence: null,
            usage: { input_tokens: 10, output_tokens: 0 },
          }),
        )
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))

  it('prints a short message and exits with the validation code, not a stack trace', async () => {
    const dir = tempProject({ 'main.ts': SOURCE })
    const cli = (...args: string[]) =>
      promisify(execFile)(path.resolve(import.meta.dirname, '../node_modules/.bin/tsx'), [path.resolve(import.meta.dirname, '../src/cli.ts'), '-p', dir, ...args], {
        env: { PATH: process.env.PATH, HOME: dir, ANTHROPIC_API_KEY: 'test-key', ANTHROPIC_BASE_URL: url },
      })
    await cli('extract')
    const run = await cli('verify').then(
      () => ({ code: 0, stderr: '' }),
      (error: { code: number; stderr: string }) => error,
    )
    expect(requests).toBeGreaterThan(0)
    expect(run.code).toBe(2)
    expect(run.stderr).toMatch(/^vantle: The model declined to write tests for "can-export" \(cyber\)\.\n$/)
  })
})
