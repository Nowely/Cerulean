import { afterEach, describe, expect, it, vi } from 'vitest'
import { askModel, checkConnection, isConnected, modelOf, type Connection } from '~/domain/model'
import { promptInput, readResult, SCHEMA } from '~/domain/prompt'
import { demo } from '~/domain/seed'
import { challengeFor } from '~/domain/openrouter'

const answer = { kind: 'record', items: [{ text: 'Хлеб', note: '', pageId: 'p1', date: null, time: null, qty: null, option: null }] }
const conn = (c: Partial<Connection>): Connection => ({ provider: 'openai', apiKey: 'k', baseUrl: '', modelId: '', model: 'fast', ...c })

/** Every request the app makes, answered the way the service would */
function serve(reply: (url: string, body: Record<string, unknown>) => unknown, status = 200) {
  const calls: { url: string, headers: Headers, body: Record<string, unknown> }[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const body = JSON.parse(String(init?.body ?? '{}'))
    calls.push({ url, headers: new Headers(init?.headers), body })
    return new Response(JSON.stringify(reply(url, body)), { status, headers: { 'content-type': 'application/json' } })
  }))
  return calls
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('model connection', () => {
  it('picks the model: typed in, else Быстрая or Точная of the service', () => {
    expect(modelOf(conn({}))).toBe('gpt-6-luna')
    expect(modelOf(conn({ model: 'exact' }))).toBe('gpt-6-sol')
    expect(modelOf(conn({ provider: 'anthropic' }))).toBe('claude-haiku-5-5')
    expect(modelOf(conn({ modelId: ' my-model ' }))).toBe('my-model')
    expect(isConnected(conn({ provider: 'custom' }))).toBe(false)
    expect(isConnected(conn({ provider: 'custom', baseUrl: 'https://x/v1', modelId: 'm' }))).toBe(true)
  })

  it('asks OpenAI through the Responses API with a strict schema', async () => {
    const calls = serve(() => ({ id: 'r', object: 'response', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify(answer) }] }] }))
    const result = await askModel(conn({}), 'хлеб', [], Date.now())
    expect(result.items[0]!.pageId).toBe('p1')
    expect(calls[0]!.url).toBe('https://api.openai.com/v1/responses')
    expect(calls[0]!.body).toMatchObject({ model: 'gpt-6-luna', reasoning: { effort: 'low' }, store: false, text: { format: { type: 'json_schema', strict: true } } })
  })

  it('asks OpenRouter and other compatible APIs through Chat Completions', async () => {
    const calls = serve(() => ({ id: 'c', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: '```json\n' + JSON.stringify(answer) + '\n```' } }] }))
    const result = await askModel(conn({ provider: 'openrouter' }), 'хлеб', [], Date.now())
    expect(result.items[0]!.text).toBe('Хлеб')
    expect(calls[0]!.url).toBe('https://openrouter.ai/api/v1/chat/completions')
    expect(calls[0]!.body).toMatchObject({ model: 'openai/gpt-6-luna', response_format: { type: 'json_schema' } })
    await askModel(conn({ provider: 'custom', baseUrl: 'https://llm.example/v1', modelId: 'luna' }), 'хлеб', [], Date.now())
    expect(calls[1]!.url).toBe('https://llm.example/v1/chat/completions')
  })

  it('asks Anthropic straight from the browser with a forced tool call', async () => {
    const calls = serve(() => ({ content: [{ type: 'tool_use', id: 't', name: 'file_line', input: answer }] }))
    const result = await askModel(conn({ provider: 'anthropic' }), 'хлеб', [], Date.now())
    expect(result.kind).toBe('record')
    expect(calls[0]!.url).toBe('https://api.anthropic.com/v1/messages')
    expect(calls[0]!.headers.get('anthropic-dangerous-direct-browser-access')).toBe('true')
    expect(calls[0]!.headers.get('x-api-key')).toBe('k')
    expect(calls[0]!.body).toMatchObject({ model: 'claude-haiku-5-5', tool_choice: { type: 'tool', name: 'file_line' } })
  })

  it('tells a refused key from a missing model', async () => {
    serve(() => ({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }), 401)
    expect(await checkConnection(conn({ provider: 'anthropic' }))).toBe('key')
    serve(() => ({ error: { message: 'The model does not exist', type: 'invalid_request_error', code: 'model_not_found' } }), 404)
    expect(await checkConnection(conn({ modelId: 'gpt-nope' }))).toBe('model')
  })

  it('tells the model which pages are lists', () => {
    const now = Date.parse('2026-10-19T12:00:00Z')
    const input = JSON.parse(promptInput('хлеб', demo(now).pages, now)) as { today: string, pages: { title: string, list: boolean }[], line: string }
    expect(input.today).toBe('2026-10-19')
    expect(input.pages.find(p => p.title === 'Покупки')?.list).toBe(true)
    expect(input.pages.find(p => p.title === 'Задачи')?.list).toBe(false)
    expect(input.pages.some(p => p.title === 'Входящие')).toBe(false)
  })

  it('requires literal schedule fragments and ignores malformed arrays as a whole', () => {
    const schema = SCHEMA.properties.items.items
    expect(schema.required).toContain('dateParts')
    expect(schema.properties.dateParts).toEqual({ type: 'array', items: { type: 'string' } })
    const parts = (dateParts: unknown) => readResult({ items: [{ text: '排练', dateParts }] }).items[0]!.dateParts
    expect(parts(['明天', '07:30'])).toEqual(['明天', '07:30'])
    expect(parts(['明天', 123])).toBeUndefined()
    expect(parts('明天')).toBeUndefined()
  })

  it('reads a sloppy answer without failing', () => {
    expect(readResult('not json')).toEqual({ kind: 'record', items: [] })
    // An answer in the old shape (one pageId for every item) still files each item there
    expect(readResult({ kind: 'record', pageId: ' p2 ', items: [{ text: ' Сыр ' }, { text: '' }], guesses: ['a', 3] }))
      .toEqual({ kind: 'record', items: [{ text: 'Сыр', note: '', pageId: 'p2', date: null, time: null, qty: null, option: null }] })
    expect(readResult({ kind: 'question', items: [{ text: 'где ключи', pageId: null }] })).toEqual({ kind: 'question', items: [] })
  })

  it('reads several records, each with its own place and note (main flow, items 23, 25)', () => {
    expect(readResult({ kind: 'record', items: [
      { text: 'Молоко', note: '2,5%, большую пачку', pageId: 'shop', date: null, time: null, qty: null, option: null },
      { text: 'Позвонить маме', note: '', pageId: 'todo', date: '2026-10-20', time: '10:00', qty: null, option: null },
      { text: 'Подарок Оле', note: '', pageId: null, date: null, time: null, qty: null, option: null }
    ] }).items.map(i => [i.text, i.note, i.pageId, i.date])).toEqual([
      ['Молоко', '2,5%, большую пачку', 'shop', null],
      ['Позвонить маме', '', 'todo', '2026-10-20'],
      ['Подарок Оле', '', null, null]
    ])
  })

  it('makes the PKCE challenge of RFC 7636', async () => {
    expect(await challengeFor('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')
  })
})
