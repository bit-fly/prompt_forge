import { describe, expect, it, vi } from 'vitest';
import {
  completionUrl,
  createChatCompletion,
  normalizeBaseUrl,
  parseJsonObject,
  redactSensitive,
  testConnection,
  validateBaseUrl
} from './api';

describe('API configuration helpers', () => {
  function slowStreamResponse(
    chunks: string[],
    intervalMs: number,
    stall: boolean,
    signal?: AbortSignal
  ): Response {
    const encoder = new TextEncoder();
    let index = 0;
    let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        streamController = controller;
        if (index < chunks.length) {
          await new Promise((resolve) => setTimeout(resolve, intervalMs));
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({ choices: [{ delta: { content: chunks[index] } }] })}\n\n`
            )
          );
          index += 1;
          return;
        }
        if (stall) {
          await new Promise((resolve) => setTimeout(resolve, 30));
          return;
        }
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      }
    });
    signal?.addEventListener('abort', () => {
      try {
        streamController?.error(new DOMException('Aborted', 'AbortError'));
      } catch {
        // the stream may already be closed
      }
    });
    return new Response(body, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' }
    });
  }

  it('normalizes a base URL without changing its path', () => {
    expect(normalizeBaseUrl(' https://api.example.com/v1/// ')).toBe('https://api.example.com/v1');
    expect(completionUrl('https://api.example.com/v1/')).toBe(
      'https://api.example.com/v1/chat/completions'
    );
  });

  it('accepts HTTPS and local HTTP but rejects remote HTTP', () => {
    expect(validateBaseUrl('https://api.example.com/v1').valid).toBe(true);
    expect(validateBaseUrl('http://localhost:11434/v1').valid).toBe(true);
    expect(validateBaseUrl('http://api.example.com/v1').valid).toBe(false);
  });

  it('parses plain, fenced, thinking-prefixed, and commentary-wrapped JSON objects', () => {
    expect(parseJsonObject('{"includeIds":["one"]}')).toEqual({ includeIds: ['one'] });
    expect(parseJsonObject('```json\n{"scene":"software"}\n```')).toEqual({ scene: 'software' });
    expect(parseJsonObject('<think>analyzing...</think>\n{"scene":"product","reason":"PRD"}')).toEqual({
      scene: 'product',
      reason: 'PRD'
    });
    expect(parseJsonObject('Result:\n{"scene":"writing"}\nDone.')).toEqual({ scene: 'writing' });
  });

  it('redacts bearer credentials and key-like values', () => {
    const safe = redactSensitive('Bearer sk-secret and api_key="sk-secret"', 'sk-secret');
    expect(safe).not.toContain('sk-secret');
    expect(safe).toContain('[redacted]');
  });

  it('consumes CRLF-delimited streaming responses', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          'data: {"choices":[{"delta":{"content":"Hello"}}]}\r\n\r\n' +
            'data: {"choices":[{"delta":{"content":" world"},"finish_reason":"stop"}]}\r\n\r\n' +
            'data: [DONE]\r\n\r\n',
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
        )
      )
    );
    const deltas: string[] = [];
    const result = await createChatCompletion(
      { baseUrl: 'https://api.example.com/v1', apiKey: 'test-key', model: 'demo' },
      [{ role: 'user', content: 'Hello' }],
      {
        stream: true,
        temperature: 0,
        maxOutputTokens: 32,
        timeoutMs: 1_000,
        onDelta: (delta) => deltas.push(delta)
      }
    );
    expect(result.content).toBe('Hello world');
    expect(deltas).toEqual(['Hello', ' world']);
    vi.unstubAllGlobals();
  });

  it('omits temperature from the connection test request', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    await testConnection(
      { baseUrl: 'https://api.example.com/v1', apiKey: 'test-key', model: 'temperature-locked' },
      1_000
    );

    const request = fetchMock.mock.calls[0]?.[1] as RequestInit | undefined;
    const body = JSON.parse(String(request?.body));
    expect(body).not.toHaveProperty('temperature');
    vi.unstubAllGlobals();
  });

  it('retries without temperature when a model rejects that parameter', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              message:
                "Unsupported value: 'temperature' does not support 0.0 with this model. Only the default (1) value is supported.",
              param: 'temperature',
              code: 'unsupported_value'
            }
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        )
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
      );
    vi.stubGlobal('fetch', fetchMock);

    const result = await createChatCompletion(
      { baseUrl: 'https://api.example.com/v1', apiKey: 'test-key', model: 'temperature-locked' },
      [{ role: 'user', content: 'Hello' }],
      {
        stream: false,
        temperature: 0,
        maxOutputTokens: 32,
        timeoutMs: 1_000
      }
    );

    expect(result.content).toBe('OK');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const firstBody = JSON.parse(String((fetchMock.mock.calls[0]?.[1] as RequestInit).body));
    const fallbackBody = JSON.parse(String((fetchMock.mock.calls[1]?.[1] as RequestInit).body));
    expect(firstBody).toHaveProperty('temperature', 0);
    expect(fallbackBody).not.toHaveProperty('temperature');
    vi.unstubAllGlobals();
  });

  it('keeps a slow stream alive as long as data keeps arriving', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) =>
        slowStreamResponse(['a', 'b', 'c', 'd'], 60, false, init.signal as AbortSignal)
      )
    );
    const result = await createChatCompletion(
      { baseUrl: 'https://api.example.com/v1', apiKey: 'test-key', model: 'slow-model' },
      [{ role: 'user', content: 'Hello' }],
      { stream: true, temperature: null, maxOutputTokens: 32, timeoutMs: 150 }
    );
    expect(result.content).toBe('abcd');
    vi.unstubAllGlobals();
  });

  it('times out a stream that stops producing data', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) =>
        slowStreamResponse(['a'], 10, true, init.signal as AbortSignal)
      )
    );
    await expect(
      createChatCompletion(
        { baseUrl: 'https://api.example.com/v1', apiKey: 'test-key', model: 'stalling-model' },
        [{ role: 'user', content: 'Hello' }],
        { stream: true, temperature: null, maxOutputTokens: 32, timeoutMs: 120 }
      )
    ).rejects.toMatchObject({ kind: 'timeout' });
    vi.unstubAllGlobals();
  });

  it('emits reasoning and content activity events during SSE streaming', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          'data: {"choices":[{"delta":{"reasoning_content":"step 1"}}]}\n\n' +
            'data: {"choices":[{"delta":{"content":"Final answer"}}]}\n\n' +
            'data: [DONE]\n\n',
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
        )
      )
    );
    const activities: string[] = [];
    const result = await createChatCompletion(
      { baseUrl: 'https://api.example.com/v1', apiKey: 'test-key', model: 'deepseek-flash' },
      [{ role: 'user', content: 'Hello' }],
      {
        stream: true,
        temperature: null,
        maxOutputTokens: 64,
        timeoutMs: 1_000,
        onActivity: (kind) => activities.push(kind)
      }
    );
    expect(result.content).toBe('Final answer');
    expect(activities).toEqual(['reasoning', 'content']);
    vi.unstubAllGlobals();
  });

  it('streams single-newline SSE lines immediately and falls back when a stream request returns JSON', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          'data: {"choices":[{"delta":{"content":"Part 1"}}]}\n' +
            'data: {"choices":[{"delta":{"content":" Part 2"}}]}\n' +
            'data: [DONE]\n',
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
        )
      )
    );
    const deltas: string[] = [];
    const streamed = await createChatCompletion(
      { baseUrl: 'https://api.example.com/v1', apiKey: 'test-key', model: 'deepseek-flash' },
      [{ role: 'user', content: 'Hello' }],
      {
        stream: true,
        temperature: null,
        maxOutputTokens: 64,
        timeoutMs: 1_000,
        onDelta: (delta) => deltas.push(delta)
      }
    );
    expect(streamed.content).toBe('Part 1 Part 2');
    expect(deltas).toEqual(['Part 1', ' Part 2']);

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ choices: [{ message: { content: 'JSON fallback' } }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
      )
    );
    const jsonDeltas: string[] = [];
    const fallback = await createChatCompletion(
      { baseUrl: 'https://api.example.com/v1', apiKey: 'test-key', model: 'deepseek-flash' },
      [{ role: 'user', content: 'Hello' }],
      {
        stream: true,
        temperature: null,
        maxOutputTokens: 64,
        timeoutMs: 1_000,
        onDelta: (delta) => jsonDeltas.push(delta)
      }
    );
    expect(fallback.content).toBe('JSON fallback');
    expect(jsonDeltas).toEqual(['JSON fallback']);
    vi.unstubAllGlobals();
  });
});
