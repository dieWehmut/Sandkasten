import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Capacitor, CapacitorHttp } from '@capacitor/core'
import { decodeOutput, normalizeAddress, RemoteClient, RemoteError } from '../src/client'

const lanRequest = vi.hoisted(() => vi.fn())
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: vi.fn(), isPluginAvailable: vi.fn() },
  CapacitorHttp: { request: vi.fn() },
  registerPlugin: (name: string) => name === 'LanHttp' ? { request: lanRequest } : undefined,
}))
beforeEach(() => {
  vi.mocked(Capacitor.isNativePlatform).mockReturnValue(false)
  vi.mocked(Capacitor.isPluginAvailable).mockReturnValue(false)
})
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks() })
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status })

describe('computer address', () => {
  it.each([
    ['192.168.1.20', 'https://192.168.1.20:8080'],
    ['localhost:80', 'https://localhost:80'],
    ['[::1]', 'https://[::1]:8080'],
    ['[::1]:80', 'https://[::1]:80'],
    ['https://host.example/', 'https://host.example'],
    ['https://host.example:9000/sandbox/', 'https://host.example:9000/sandbox'],
    ['http://localhost:8080/', 'http://localhost:8080'],
    ['http://127.0.0.1:18082', 'http://127.0.0.1:18082'],
    ['http://10.0.2.2:80', 'http://10.0.2.2'],
    ['http://10.1.2.3:18082/', 'http://10.1.2.3:18082'],
    ['http://172.16.0.1:1', 'http://172.16.0.1:1'],
    ['http://172.31.255.254:65535', 'http://172.31.255.254:65535'],
    ['http://192.168.1.1', 'http://192.168.1.1'],
  ])('normalizes %s', (input, expected) => expect(normalizeAddress(input)).toBe(expected))
  it.each([
    '', 'file:///tmp', 'https://user:secret@host', 'https://@host', 'https://host#token', 'https://host?token=x',
    'http://host\n/path', 'host name', 'http://10.0.0.8:99999', 'http://10.0.0.8:0', 'http://10.0.0.8:080',
    'http://host.example:9000', 'http://0.0.0.0', 'http://8.8.8.8', 'http://127.0.0.2', 'http://169.254.1.1',
    'http://100.64.0.1', 'http://172.15.255.255', 'http://172.32.0.0', 'http://192.169.1.1', 'http://10.0.0.256',
    'http://10.0.0.1.example', 'http://localhost.example', 'http://localhost.', 'http://10.0.0.1.',
    'http://10.1', 'http://10.00.0.1', 'http://012.0.0.1', 'http://0x0a000001', 'http://167772161',
    'http://[::ffff:10.0.0.1]', 'http://%31%30.0.0.1', 'http://10。0.0.1', 'http:////10.0.0.1', 'http:/10.0.0.1',
    'http://foo@10.0.0.1', 'http://@10.0.0.1', 'http://10.0.0.1@public', 'http://10.0.0.1\\@public',
    'http://10.0.0.1?', 'http://10.0.0.1#', 'http://10.0.0.1/path', 'http://10.0.0.1\r\n',
  ])('rejects unsafe address %s', input => expect(() => normalizeAddress(input)).toThrow())

  it('blocks HTTP on native builds without the debug bridge before any request', () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true)
    expect(() => new RemoteClient('http://10.1.2.3:18082', 'fixture')).toThrow('仅支持 HTTPS')
    expect(() => new RemoteClient('http://localhost:8080')).toThrow('仅支持 HTTPS')
    expect(CapacitorHttp.request).not.toHaveBeenCalled()
    expect(lanRequest).not.toHaveBeenCalled()
  })
})

describe('Sandkasten HTTP protocol', () => {
  it('uses only the debug bridge for LAN catalog, run, read and stop, with no redirect fallback', async () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true)
    vi.mocked(Capacitor.isPluginAvailable).mockImplementation(name => name === 'LanHttp')
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    const address = 'http://10.1.2.3:18082'
    const client = new RemoteClient(address, 'fixture')
    const run = { language: 'python', source: 'print(input())', stdin: '你好' }
    lanRequest
      .mockResolvedValueOnce({ status: 200, data: '{"runtimes":[{"language":"python"}]}' })
      .mockResolvedValueOnce({ status: 202, data: '{"jobId":"a1","status":"JOB_STATUS_QUEUED"}' })
      .mockResolvedValueOnce({ status: 200, data: '{"jobId":"a1","status":"JOB_STATUS_RUNNING","stdout":"你好"}' })
      .mockResolvedValueOnce({ status: 200, data: '{"jobId":"a1","status":"JOB_STATUS_CANCELED"}' })
      .mockResolvedValueOnce({ status: 307, data: '' })
    expect(await client.runtimes()).toEqual([{ language: 'python' }])
    expect(await client.submit(run)).toMatchObject({ jobId: 'a1' })
    expect(await client.job('a1')).toMatchObject({ stdout: '你好' })
    expect(await client.cancel('a1')).toMatchObject({ status: 'JOB_STATUS_CANCELED' })
    await expect(client.runtimes()).rejects.toMatchObject({ status: 307 })
    expect(lanRequest.mock.calls.map(([call]) => [call.method, call.path])).toEqual([
      ['GET', '/v1/runtimes'], ['POST', '/v1/run'], ['GET', '/v1/jobs/a1'],
      ['POST', '/v1/jobs/a1/cancel'], ['GET', '/v1/runtimes'],
    ])
    for (const [call] of lanRequest.mock.calls) expect(call).toMatchObject({ address, token: 'fixture' })
    expect(JSON.parse(lanRequest.mock.calls[1][0].body)).toEqual({ ...run, wait: false })
    expect(CapacitorHttp.request).not.toHaveBeenCalled()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('prevents browser redirects for private IPs', async () => {
    const fetcher = vi.fn().mockResolvedValue(json({}))
    vi.stubGlobal('fetch', fetcher)
    await new RemoteClient('http://192.168.1.1:18082', 'fixture').runtimes()
    expect(fetcher).toHaveBeenCalledWith('http://192.168.1.1:18082/v1/runtimes',
      expect.objectContaining({ redirect: 'error', credentials: 'omit' }))
  })

  it('reads catalog, submits without waiting, polls all output fields, and cancels using real API routes', async () => {
    const runtime = { language: 'python', status: 'active', default_entrypoint: 'main.py', aliases: ['py'], version: '3.14' }
    const complete = { jobId: 'job /1', status: 'JOB_STATUS_SUCCEEDED', stdout: '你好\n', compileStderr: '', stdoutEncoding: 'utf8', durationMs: 8 }
    const fetcher = vi.fn()
      .mockResolvedValueOnce(json({ runtimes: [runtime] }))
      .mockResolvedValueOnce(json({ jobId: 'job /1', status: 'JOB_STATUS_QUEUED' }, 202))
      .mockResolvedValueOnce(json(complete))
      .mockResolvedValueOnce(json({ jobId: 'job /1', status: 'JOB_STATUS_CANCELED' }))
    vi.stubGlobal('fetch', fetcher)
    const client = new RemoteClient('https://computer/sandbox', 'secret')
    expect(await client.runtimes()).toEqual([runtime])
    const request = { language: 'python', source: 'print("你好")', stdin: 'test', args: ['a b'], files: [{ name: 'data.txt', content: 'data' }], runTimeoutMs: 12000 }
    expect(await client.submit(request)).toMatchObject({ jobId: 'job /1' })
    expect(await client.job('job /1')).toEqual(complete)
    expect(await client.cancel('job /1')).toMatchObject({ status: 'JOB_STATUS_CANCELED' })
    expect(fetcher.mock.calls.map(call => call[0])).toEqual([
      'https://computer/sandbox/v1/runtimes', 'https://computer/sandbox/v1/run',
      'https://computer/sandbox/v1/jobs/job%20%2F1', 'https://computer/sandbox/v1/jobs/job%20%2F1/cancel',
    ])
    const options = fetcher.mock.calls[1]![1]
    expect(options.headers).toMatchObject({ Accept: 'application/json', 'Content-Type': 'application/json', Authorization: 'Bearer secret' })
    expect(JSON.parse(options.body)).toEqual({ ...request, wait: false })
    expect(options).toMatchObject({ redirect: 'error', credentials: 'omit' })
    expect(fetcher.mock.calls[3]![1].method).toBe('POST')
    expect(fetcher.mock.calls.map(call => call[0]).join()).not.toContain('secret')
  })
  it('uses the native HTTP bridge with bounded timeouts and no redirect for bearer credentials', async () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true)
    vi.mocked(CapacitorHttp.request).mockResolvedValue({ status: 202, data: { jobId: 'native', status: 'JOB_STATUS_QUEUED' }, headers: {}, url: 'https://host:8080/v1/run' })
    expect(await new RemoteClient('host', 'native-secret').submit({ language: 'go', source: 'package main' })).toMatchObject({ jobId: 'native' })
    expect(CapacitorHttp.request).toHaveBeenCalledWith(expect.objectContaining({
      url: 'https://host:8080/v1/run', method: 'POST', headers: expect.objectContaining({ Authorization: 'Bearer native-secret' }),
      data: { language: 'go', source: 'package main', wait: false }, connectTimeout: 10000, readTimeout: 20000, disableRedirects: true,
    }))
  })
  it('accepts an empty protobuf catalog', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({})))
    expect(await new RemoteClient('host').runtimes()).toEqual([])
  })
  it('retains HTTP status and API error code even for authentication and plain text failures', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(json({ error: 'unauthorized', message: 'invalid credentials' }, 401)).mockResolvedValueOnce(new Response('Unavailable', { status: 503 }))
    vi.stubGlobal('fetch', fetcher)
    const client = new RemoteClient('host')
    await expect(client.runtimes()).rejects.toMatchObject({ status: 401, code: 'unauthorized' })
    await expect(client.runtimes()).rejects.toBeInstanceOf(RemoteError)
  })
  it('rejects unexpected HTML and malformed catalog entries', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(new Response('<html>proxy</html>')).mockResolvedValueOnce(json({ runtimes: [{}] })).mockResolvedValueOnce(json({ runtimes: [{ language: 'go', aliases: 'golang' }] }))
    vi.stubGlobal('fetch', fetcher)
    const client = new RemoteClient('host')
    await expect(client.runtimes()).rejects.toThrow('无法识别')
    await expect(client.runtimes()).rejects.toThrow('语言名称')
    await expect(client.runtimes()).rejects.toThrow('别名')
  })
  it('rejects missing job IDs and empty submissions', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ status: 'JOB_STATUS_QUEUED' })))
    const client = new RemoteClient('host')
    await expect(client.submit({ language: 'go', source: 'package main' })).rejects.toThrow('任务 ID')
    await expect(client.submit({ language: '', source: 'code' })).rejects.toThrow('运行时')
    await expect(client.submit({ language: 'go', source: ' ' })).rejects.toThrow('源代码')
    await expect(client.job('')).rejects.toThrow('任务 ID')
    await expect(client.cancel('')).rejects.toThrow('任务 ID')
  })
})

describe('encoded output', () => {
  it('decodes Unicode UTF-8 base64 while keeping raw output', () => {
    const raw = '5L2g5aW9Cg=='
    expect(decodeOutput(raw, 'base64')).toEqual({ text: '你好\n', raw, undecodable: false })
    expect(decodeOutput('hello', 'utf8').text).toBe('hello')
  })
  it.each(['/w==', 'broken-base64'])('retains undecodable content %s with a visible warning', raw => expect(decodeOutput(raw, 'base64')).toMatchObject({ text: raw, raw, undecodable: true, warning: expect.any(String) }))
  it('labels unknown encodings instead of treating them as text', () => expect(decodeOutput('raw', 'gzip')).toMatchObject({ undecodable: true, warning: expect.stringContaining('gzip') }))
})

it.each(['job', 'cancel'] as const)('rejects a %s response for a different job', async method => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ jobId: 'other', status: 'JOB_STATUS_CANCELED' })))
  await expect(new RemoteClient('host')[method]('active')).rejects.toThrow('任务 ID 与请求不符')
})
