import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from './constants';
import { executeOptimization, type RunRequest } from './runner';
import { createDefaultSession } from './storage';
import type { PersistedSettings, SessionState, TierId } from './types';

function sseResponse(chunks: string[]): Response {
  const lines =
    chunks
      .map((chunk) => `data: ${JSON.stringify({ choices: [{ delta: { content: chunk } }] })}\n\n`)
      .join('') + 'data: [DONE]\n\n';
  return new Response(lines, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' }
  });
}

function jsonCompletion(content: string): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  });
}

interface FetchCall {
  stage: string;
  stream: boolean;
}

interface ProviderCall {
  stage: string;
  start: number;
  end: number;
}

function mockProvider(options: {
  finalChunks: string[];
  repairChunks?: string[];
  reviseChunks?: string[];
  delayMs?: number;
  stagePayloads?: Record<string, unknown>;
}) {
  const calls: FetchCall[] = [];
  const timeline: ProviderCall[] = [];
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as {
      stream?: boolean;
      messages: Array<{ content: string }>;
    };
    const system = body.messages[0].content;
    const user = body.messages[1].content;
    const isPlanning = system.includes('Required JSON shape');
    const stage = isPlanning
      ? (/^Stage: (\S+)/m.exec(user)?.[1] ?? 'unknown')
      : system.includes('deterministic contract check')
        ? 'format-repair'
        : system.includes('review issues')
          ? 'revise'
          : 'final';
    const start = Date.now();
    if (options.delayMs) {
      await new Promise((resolve) => setTimeout(resolve, options.delayMs));
    }
    const chunks =
      stage === 'format-repair'
        ? (options.repairChunks ?? options.finalChunks)
        : stage === 'revise'
          ? (options.reviseChunks ?? options.finalChunks)
          : options.finalChunks;
    calls.push({ stage, stream: Boolean(body.stream) });
    timeline.push({ stage, start, end: Date.now() });
    if (body.stream) return sseResponse(chunks);
    if (isPlanning) {
      const payload = options.stagePayloads?.[stage] ?? { ok: true };
      return jsonCompletion(JSON.stringify(payload));
    }
    return jsonCompletion(chunks.join(''));
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, timeline, fetchMock };
}

function stubChromeStorage(): void {
  const sessionMap = new Map<string, unknown>();
  const localMap = new Map<string, unknown>();
  const area = (map: Map<string, unknown>) => ({
    get: async (key: string) => ({ [key]: map.get(key) }),
    set: async (items: Record<string, unknown>) => {
      for (const [name, value] of Object.entries(items)) map.set(name, value);
    },
    remove: async (key: string | string[]) => {
      for (const name of Array.isArray(key) ? key : [key]) map.delete(name);
    }
  });
  vi.stubGlobal('chrome', { storage: { local: area(localMap), session: area(sessionMap) } });
}

function publishText(marker: string): string {
  const chapters = Array.from(
    { length: 9 },
    (_, index) => `${'一二三四五六七八九'[index]}、章节 ${index + 1}（${marker}）`
  ).join('\n');
  return `${chapters}\n\n【方案自评】\n一致性核对：通过。`;
}

function makeSession(input: string): SessionState {
  return { ...createDefaultSession(), baselineInput: input, currentInput: input };
}

function makeSettings(overrides: Partial<PersistedSettings> = {}): PersistedSettings {
  return {
    ...(DEFAULT_SETTINGS as unknown as PersistedSettings),
    baseUrl: 'https://api.example.com/v1',
    model: 'demo-model',
    ...overrides
  };
}

function makeRequest(overrides: Partial<RunRequest> = {}): RunRequest {
  return {
    runId: 'run-1',
    tier: 'basic' as TierId,
    session: makeSession('Write a demo prompt'),
    settings: makeSettings(),
    apiKey: 'test-key',
    onUpdate: () => undefined,
    signal: new AbortController().signal,
    ...overrides
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('executeOptimization', () => {
  it('throttles streaming updates instead of emitting one per delta', async () => {
    vi.useFakeTimers();
    mockProvider({
      finalChunks: Array.from({ length: 50 }, (_, index) => `chunk-${index}-`)
    });
    let updates = 0;
    const result = await executeOptimization(
      makeRequest({
        onUpdate: () => {
          updates += 1;
        }
      })
    );
    expect(result.output).toBe(
      Array.from({ length: 50 }, (_, index) => `chunk-${index}-`).join('')
    );
    expect(updates).toBeLessThan(15);
  });

  it('stores the result, version, and memory entry after a basic run', async () => {
    mockProvider({ finalChunks: ['Optimized', ' prompt'] });
    const result = await executeOptimization(makeRequest());
    expect(result.output).toBe('Optimized prompt');
    expect(result.session.result).toBe('Optimized prompt');
    expect(result.session.versions).toHaveLength(1);
    expect(result.session.memory).toHaveLength(1);
    expect(result.run.status).toBe('succeeded');
  });

  it('reuses cached selection results for an unchanged context', async () => {
    stubChromeStorage();
    const { calls } = mockProvider({
      finalChunks: ['Standard result'],
      stagePayloads: {
        'context-selection': {
          memoryIncludeIds: [],
          referenceIncludeIds: [],
          rationale: 'ok'
        }
      }
    });
    const sessionWithReference: SessionState = {
      ...makeSession('Summarize the notes'),
      memoryEnabled: false,
      references: [
        {
          id: 'file-1',
          name: 'notes.md',
          content: '# Notes\n\nProject notes.',
          size: 30,
          type: 'text/markdown',
          addedAt: 1
        }
      ]
    };
    const first = await executeOptimization(
      makeRequest({ tier: 'standard', session: sessionWithReference })
    );
    const second = await executeOptimization(
      makeRequest({ tier: 'standard', session: sessionWithReference, runId: 'run-2' })
    );
    expect(first.output).toBe('Standard result');
    expect(second.output).toBe('Standard result');
    expect(calls.filter((call) => call.stage === 'context-selection')).toHaveLength(1);
    expect(calls.filter((call) => call.stage === 'final')).toHaveLength(2);
  });

  it('skips the scene-intent model call when the local heuristic is confident', async () => {
    stubChromeStorage();
    const { calls } = mockProvider({ finalChunks: ['Advanced result'] });
    const result = await executeOptimization(
      makeRequest({
        tier: 'advanced',
        session: makeSession('用 React 写接口并部署，调试接口')
      })
    );
    expect(calls.some((call) => call.stage === 'scene-intent')).toBe(false);
    expect(result.run.detectedScene).toBe('software');
    expect(result.run.stages.find((stage) => stage.id === 'scene-intent')?.status).toBe('skipped');
  });

  it('repairs the output when a required input element is dropped', async () => {
    stubChromeStorage();
    const { calls } = mockProvider({
      finalChunks: ['请调用 myApi 生成结果'],
      repairChunks: ['请调用 myApi 生成 3 个结果']
    });
    const result = await executeOptimization(
      makeRequest({ session: makeSession('调用 myApi 生成 3 个结果') })
    );
    expect(calls.some((call) => call.stage === 'format-repair')).toBe(true);
    expect(result.output).toBe('请调用 myApi 生成 3 个结果');
  });

  it('keeps the result and warns when a dropped element cannot be restored', async () => {
    stubChromeStorage();
    mockProvider({
      finalChunks: ['请调用 myApi 生成结果'],
      repairChunks: ['请调用 myApi 生成结果']
    });
    const result = await executeOptimization(
      makeRequest({ session: makeSession('调用 myApi 生成 3 个结果') })
    );
    expect(result.run.status).toBe('succeeded');
    expect(result.output).toBe('请调用 myApi 生成结果');
    expect(result.run.warning).toContain('3个');
  });

  it('runs an independent review and revises the publish draft when issues are found', async () => {
    stubChromeStorage();
    const { calls } = mockProvider({
      finalChunks: [publishText('draft')],
      reviseChunks: [publishText('revised')],
      stagePayloads: {
        'self-review': { issues: [{ chapter: '3', problem: '缺少约束', fix: '补充约束' }] }
      }
    });
    const result = await executeOptimization(
      makeRequest({ tier: 'publish', session: makeSession('帮我写一份游戏设计规格') })
    );
    expect(calls.map((call) => call.stage)).toEqual(
      expect.arrayContaining(['scene-intent', 'topic-plan', 'final', 'self-review', 'revise'])
    );
    expect(result.output).toBe(publishText('revised'));
    expect(result.run.stages.find((stage) => stage.id === 'revise')?.status).toBe('done');
  });

  it('skips the revise call when the review finds no issues', async () => {
    stubChromeStorage();
    const { calls } = mockProvider({
      finalChunks: [publishText('draft')],
      stagePayloads: { 'self-review': { issues: [] } }
    });
    const result = await executeOptimization(
      makeRequest({ tier: 'publish', session: makeSession('帮我写一份游戏设计规格') })
    );
    expect(calls.some((call) => call.stage === 'self-review')).toBe(true);
    expect(calls.some((call) => call.stage === 'revise')).toBe(false);
    expect(result.output).toBe(publishText('draft'));
  });

  it('overlaps independent planning calls instead of running them back to back', async () => {
    stubChromeStorage();
    const { timeline } = mockProvider({ finalChunks: ['Advanced result'], delayMs: 120 });
    const session: SessionState = {
      ...makeSession('整理这段内容并列出要点'),
      memory: [
        { id: 'm1', tier: 'advanced', input: '旧输入', output: '旧输出', createdAt: 3 },
        { id: 'm2', tier: 'advanced', input: '更旧', output: '更旧输出', createdAt: 2 },
        { id: 'm3', tier: 'advanced', input: '最旧', output: '最旧输出', createdAt: 1 }
      ],
      references: [
        {
          id: 'file-1',
          name: 'notes.md',
          content: '# Notes\n\n整理要点的方法。',
          size: 24,
          type: 'text/markdown',
          addedAt: 1
        }
      ]
    };
    await executeOptimization(makeRequest({ tier: 'advanced', session }));
    const selection = timeline.find((call) => call.stage === 'context-selection');
    const analysis = timeline.find((call) => call.stage === 'task-analysis');
    expect(selection).toBeDefined();
    expect(analysis).toBeDefined();
    expect(selection!.start).toBeLessThan(analysis!.end);
    expect(analysis!.start).toBeLessThan(selection!.end);
  });
});
