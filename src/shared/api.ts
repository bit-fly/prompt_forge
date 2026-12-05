import {
  hostPermissionPattern,
  normalizeBaseUrl,
  validateBaseUrl
} from './api-config';
import type { ChatMessage } from './prompts';

export { hostPermissionPattern, normalizeBaseUrl, validateBaseUrl } from './api-config';

export type ApiErrorKind =
  | 'configuration'
  | 'permission'
  | 'network'
  | 'timeout'
  | 'rate_limit'
  | 'server'
  | 'auth'
  | 'protocol'
  | 'cancelled';

export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status?: number;
  readonly retryable: boolean;

  constructor(
    kind: ApiErrorKind,
    message: string,
    options: { status?: number; retryable?: boolean } = {}
  ) {
    super(message);
    this.name = 'ApiError';
    this.kind = kind;
    this.status = options.status;
    this.retryable = options.retryable ?? false;
  }
}

export interface ChatCompletionOptions {
  stream: boolean;
  temperature: number | null;
  maxOutputTokens: number;
  timeoutMs: number;
  signal?: AbortSignal;
  onDelta?: (delta: string) => void;
  onActivity?: (kind: 'reasoning' | 'content') => void;
}

export interface ApiConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface CompletionResult {
  content: string;
  model?: string;
}

export function completionUrl(baseUrl: string): string {
  return `${normalizeBaseUrl(baseUrl)}/chat/completions`;
}

export function redactSensitive(value: string, apiKey = ''): string {
  let redacted = value.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]');
  if (apiKey) redacted = redacted.split(apiKey).join('[redacted]');
  return redacted.replace(/(["']?(?:api[_-]?key|token|secret)["']?\s*[:=]\s*["']?)[^"',\s}]+/gi, '$1[redacted]');
}

function errorMessageFromPayload(payload: unknown): string {
  if (typeof payload === 'string') return payload.slice(0, 400);
  if (!payload || typeof payload !== 'object') return '';
  const record = payload as Record<string, unknown>;
  const error = record.error;
  if (typeof error === 'string') return error.slice(0, 400);
  if (error && typeof error === 'object') {
    const message = (error as Record<string, unknown>).message;
    if (typeof message === 'string') return message.slice(0, 400);
  }
  if (typeof record.message === 'string') return record.message.slice(0, 400);
  return '';
}

async function readProviderError(response: Response, apiKey: string): Promise<string> {
  try {
    const text = (await response.text()).slice(0, 2_000);
    try {
      const parsed: unknown = JSON.parse(text);
      return redactSensitive(errorMessageFromPayload(parsed) || `HTTP ${response.status}`, apiKey);
    } catch {
      return redactSensitive(text || `HTTP ${response.status}`, apiKey);
    }
  } catch {
    return `HTTP ${response.status}`;
  }
}

function createTimedSignal(signal: AbortSignal | undefined, timeoutMs: number): {
  signal: AbortSignal;
  cleanup: () => void;
  timedOut: () => boolean;
  reset: () => void;
} {
  const controller = new AbortController();
  let didTimeout = false;
  let timeoutId: ReturnType<typeof setTimeout>;
  const arm = (): void => {
    clearTimeout(timeoutId);
    timeoutId = setTimeout(() => {
      didTimeout = true;
      controller.abort();
    }, timeoutMs);
  };
  arm();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  return {
    signal: controller.signal,
    reset: arm,
    cleanup: () => {
      clearTimeout(timeoutId);
      signal?.removeEventListener('abort', abort);
    },
    timedOut: () => didTimeout
  };
}

function extractContent(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';
  return value
    .map((part) => {
      if (typeof part === 'string') return part;
      if (part && typeof part === 'object') {
        const text = (part as Record<string, unknown>).text;
        return typeof text === 'string' ? text : '';
      }
      return '';
    })
    .join('');
}

function parseCompletionPayload(payload: unknown): CompletionResult {
  if (!payload || typeof payload !== 'object') {
    throw new ApiError('protocol', 'The provider returned an invalid response.', { retryable: false });
  }
  const record = payload as Record<string, unknown>;
  const choices = record.choices;
  if (!Array.isArray(choices) || !choices.length || !choices[0] || typeof choices[0] !== 'object') {
    throw new ApiError('protocol', 'The provider response did not include choices.', { retryable: false });
  }
  const choice = choices[0] as Record<string, unknown>;
  const message = choice.message;
  const content =
    message && typeof message === 'object'
      ? extractContent((message as Record<string, unknown>).content)
      : extractContent(choice.text);
  if (!content.trim()) {
    throw new ApiError('protocol', 'The provider response contained no text.', { retryable: false });
  }
  return {
    content,
    model: typeof record.model === 'string' ? record.model : undefined
  };
}

function parseStreamDelta(payload: unknown): {
  delta: string;
  reasoning: string;
  model?: string;
  done: boolean;
} {
  if (!payload || typeof payload !== 'object') return { delta: '', reasoning: '', done: false };
  const record = payload as Record<string, unknown>;
  const choices = record.choices;
  if (!Array.isArray(choices) || !choices.length || !choices[0] || typeof choices[0] !== 'object') {
    return { delta: '', reasoning: '', done: false };
  }
  const choice = choices[0] as Record<string, unknown>;
  const deltaObject =
    choice.delta && typeof choice.delta === 'object'
      ? (choice.delta as Record<string, unknown>)
      : undefined;
  const delta = deltaObject ? extractContent(deltaObject.content) : extractContent(choice.text);
  const reasoning = deltaObject
    ? extractContent(deltaObject.reasoning_content ?? deltaObject.reasoning ?? deltaObject.thinking)
    : '';
  return {
    delta,
    reasoning,
    model: typeof record.model === 'string' ? record.model : undefined,
    done: choice.finish_reason !== undefined && choice.finish_reason !== null
  };
}

async function consumeSse(
  response: Response,
  onDelta: (delta: string) => void,
  onReset: () => void,
  onActivity?: (kind: 'reasoning' | 'content') => void
): Promise<CompletionResult> {
  if (!response.body) throw new ApiError('protocol', 'The provider returned an empty stream.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let lineBuffer = '';
  let dataLines: string[] = [];
  let content = '';
  let model: string | undefined;

  const tryEmitPayload = (raw: string): boolean => {
    const trimmed = raw.trim();
    if (!trimmed) return true;
    if (trimmed === '[DONE]') return true;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return false;
    }
    const result = parseStreamDelta(parsed);
    if (result.model) model = result.model;
    if (result.reasoning) {
      onActivity?.('reasoning');
    }
    if (result.delta) {
      content += result.delta;
      onActivity?.('content');
      onDelta(result.delta);
    }
    return true;
  };

  const flushData = () => {
    if (!dataLines.length) return;
    tryEmitPayload(dataLines.join('\n'));
    dataLines = [];
  };

  const consumeLine = (rawLine: string) => {
    const line = rawLine.replace(/\r$/, '');
    if (!line.trim()) {
      flushData();
      return;
    }
    if (!line.startsWith('data:')) return;
    const payload = line.slice(5).trim();
    if (!payload) return;
    if (!dataLines.length && tryEmitPayload(payload)) {
      return;
    }
    dataLines.push(payload);
    if (tryEmitPayload(dataLines.join('\n'))) {
      dataLines = [];
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    onReset();
    lineBuffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
    const lines = lineBuffer.split('\n');
    lineBuffer = lines.pop() ?? '';
    lines.forEach(consumeLine);
    if (done) break;
  }
  if (lineBuffer.trim()) consumeLine(lineBuffer);
  flushData();
  if (!content.trim()) throw new ApiError('protocol', 'The provider stream contained no text.');
  return { content, model };
}

function classifyHttpError(status: number, message: string): ApiError {
  if (status === 401 || status === 403) {
    return new ApiError('auth', message || 'Authentication or authorization failed.', {
      status,
      retryable: false
    });
  }
  if (status === 429) {
    return new ApiError('rate_limit', message || 'The provider rate-limited this request.', {
      status,
      retryable: true
    });
  }
  if (status >= 500) {
    return new ApiError('server', message || 'The provider returned a server error.', {
      status,
      retryable: true
    });
  }
  return new ApiError('protocol', message || `The provider returned HTTP ${status}.`, {
    status,
    retryable: false
  });
}

function isUnsupportedTemperatureError(status: number, message: string): boolean {
  return (
    status === 400 &&
    /temperature.*(?:does not support|unsupported|only the default)|(?:unsupported|invalid).*temperature/iu.test(
      message
    )
  );
}

export async function createChatCompletion(
  config: ApiConfig,
  messages: ChatMessage[],
  options: ChatCompletionOptions
): Promise<CompletionResult> {
  const baseValidation = validateBaseUrl(config.baseUrl);
  if (!baseValidation.valid) throw new ApiError('configuration', baseValidation.message ?? 'Invalid Base URL.');
  if (!config.apiKey.trim()) throw new ApiError('configuration', 'API Key is required.');
  if (!config.model.trim()) throw new ApiError('configuration', 'Model is required.');

  const timed = createTimedSignal(options.signal, options.timeoutMs);
  try {
    const body: Record<string, unknown> = {
      model: config.model.trim(),
      messages,
      stream: options.stream,
      max_tokens: options.maxOutputTokens
    };
    if (options.temperature !== null) body.temperature = options.temperature;

    const sendRequest = async (requestBody: Record<string, unknown>): Promise<Response> => {
      try {
        return await fetch(completionUrl(config.baseUrl), {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${config.apiKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(requestBody),
          cache: 'no-store',
          signal: timed.signal
        });
      } catch (error) {
        if (timed.timedOut()) {
          throw new ApiError('timeout', 'The request timed out.', { retryable: true });
        }
        if (timed.signal.aborted) {
          throw new ApiError('cancelled', 'The request was cancelled.', { retryable: false });
        }
        throw new ApiError('network', 'The provider could not be reached.', { retryable: true });
      }
    };

    let response = await sendRequest(body);

    if (!response.ok) {
      const message = await readProviderError(response, config.apiKey);
      if (isUnsupportedTemperatureError(response.status, message) && 'temperature' in body) {
        const fallbackBody = { ...body };
        delete fallbackBody.temperature;
        response = await sendRequest(fallbackBody);
      } else {
        throw classifyHttpError(response.status, message);
      }
    }
    if (!response.ok) {
      throw classifyHttpError(response.status, await readProviderError(response, config.apiKey));
    }
    if (options.stream) {
      const contentType = response.headers.get('content-type')?.toLocaleLowerCase() ?? '';
      if (contentType.includes('application/json')) {
        let payload: unknown;
        try {
          payload = await response.json();
        } catch {
          throw new ApiError('protocol', 'The provider returned invalid JSON.', { retryable: false });
        }
        const parsed = parseCompletionPayload(payload);
        options.onActivity?.('content');
        options.onDelta?.(parsed.content);
        return parsed;
      }
      try {
        return await consumeSse(
          response,
          options.onDelta ?? (() => undefined),
          timed.reset,
          options.onActivity
        );
      } catch (error) {
        if (timed.timedOut()) {
          throw new ApiError('timeout', 'The request timed out.', { retryable: true });
        }
        if (timed.signal.aborted) {
          throw new ApiError('cancelled', 'The request was cancelled.', { retryable: false });
        }
        throw error;
      }
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new ApiError('protocol', 'The provider returned invalid JSON.', { retryable: false });
    }
    return parseCompletionPayload(payload);
  } finally {
    timed.cleanup();
  }
}

function extractBalancedJsonObject(text: string): string | undefined {
  let start = -1;
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (char === '\\') {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === '{') {
      if (depth === 0) start = index;
      depth += 1;
    } else if (char === '}' && depth > 0) {
      depth -= 1;
      if (depth === 0 && start !== -1) {
        return text.slice(start, index + 1);
      }
    }
  }
  return undefined;
}

export function parseJsonObject(text: string): Record<string, unknown> {
  const withoutThinking = text.replace(/<think>[\s\S]*?<\/think>/giu, '').trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)\s*```/iu.exec(withoutThinking);
  const candidates = [
    withoutThinking
      .replace(/^```(?:json)?\s*/iu, '')
      .replace(/\s*```$/u, '')
      .trim(),
    ...(fenced ? [fenced[1].trim()] : [])
  ];
  const balanced = extractBalancedJsonObject(withoutThinking);
  if (balanced) candidates.push(balanced);

  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Try next extracted candidate.
    }
  }
  throw new ApiError('protocol', 'The planning stage returned invalid JSON.', { retryable: false });
}

export function isTransientError(error: unknown): error is ApiError {
  return error instanceof ApiError && error.retryable;
}

export async function testConnection(config: ApiConfig, timeoutMs: number): Promise<CompletionResult> {
  return createChatCompletion(
    config,
    [
      { role: 'system', content: 'Reply with the single word OK.' },
      { role: 'user', content: 'Connection test. Reply OK.' }
    ],
    {
      stream: false,
      temperature: null,
      maxOutputTokens: 8,
      timeoutMs
    }
  );
}
