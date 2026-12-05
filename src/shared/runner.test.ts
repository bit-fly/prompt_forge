import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, PLANNING_MAX_OUTPUT_TOKENS } from './constants';
import { executeOptimization, type RunRequest } from './runner';
import { createDefaultSession, getSession, getSettings } from './storage';
import type { PersistedSettings, RunState, SessionState, TierId } from './types';

function sseResponse(chunks: string[], reasoningChunks: string[] = []): Response {
  const reasoningLines = reasoningChunks
    .map((chunk) => `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: chunk } }] })}\n\n`)
    .join('');
  const lines =
    reasoningLines +
    chunks
      .map((chunk) => `data: ${JSON.stringify({ choices: [{ delta: { content: chunk } }] })}\n\n`)
      .join('') +
    'data: [DONE]\n\n';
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
  maxTokens: number;
  system: string;
  user: string;
}

interface ProviderCall {
  stage: string;
  start: number;
  end: number;
}

function mockProvider(options: {
  finalChunks: string[];
  reasoningChunks?: string[];
  repairChunks?: string[];
  delayMs?: number;
  stagePayloads?: Record<string, unknown>;
}) {
  const calls: FetchCall[] = [];
  const timeline: ProviderCall[] = [];
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as {
      stream?: boolean;
      max_tokens: number;
      messages: Array<{ content: string }>;
    };
    const system = body.messages[0].content;
    const user = body.messages[1].content;
    const isPlanning = system.includes('Required JSON shape');
    const stage = isPlanning
      ? (/^Stage: (\S+)/m.exec(user)?.[1] ?? 'unknown')
      : system.includes('structural format check') || system.includes('missing trailing sections')
        ? 'format-repair'
        : 'final';
    const start = Date.now();
    if (options.delayMs) {
      await new Promise((resolve) => setTimeout(resolve, options.delayMs));
    }
    const chunks =
      stage === 'format-repair' ? (options.repairChunks ?? options.finalChunks) : options.finalChunks;
    calls.push({ stage, stream: Boolean(body.stream), maxTokens: body.max_tokens, system, user });
    timeline.push({ stage, start, end: Date.now() });
    if (body.stream) {
      return sseResponse(chunks, stage === 'final' ? (options.reasoningChunks ?? []) : []);
    }
    if (isPlanning) {
      const payload = options.stagePayloads?.[stage] ?? { ok: true };
      return jsonCompletion(JSON.stringify(payload));
    }
    return jsonCompletion(chunks.join(''));
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, timeline, fetchMock };
}

function stubChromeStorage(
  initialLocal: Record<string, unknown> = {},
  initialSession: Record<string, unknown> = {}
): void {
  const sessionMap = new Map<string, unknown>(Object.entries(initialSession));
  const localMap = new Map<string, unknown>(Object.entries(initialLocal));
  const area = (map: Map<string, unknown>) => ({
    get: async (key: string | string[]) => {
      const keys = Array.isArray(key) ? key : [key];
      return Object.fromEntries(keys.map((name) => [name, map.get(name)]));
    },
    set: async (items: Record<string, unknown>) => {
      for (const [name, value] of Object.entries(items)) map.set(name, value);
    },
    remove: async (key: string | string[]) => {
      for (const name of Array.isArray(key) ? key : [key]) map.delete(name);
    }
  });
  vi.stubGlobal('chrome', { storage: { local: area(localMap), session: area(sessionMap) } });
}

function publishMarkdown(marker: string): string {
  const chapters = Array.from(
    { length: 9 },
    (_, index) => `## ${index + 1}. 章节 ${index + 1}（${marker}）\n- 明确要求`
  ).join('\n\n');
  return `${chapters}\n\n## 方案自评\n- 一致性核对：通过。`;
}

function makeSession(input: string): SessionState {
  return { ...createDefaultSession(), baselineInput: input, currentInput: input };
}

function makeSettings(overrides: Partial<PersistedSettings> = {}): PersistedSettings {
  return {
    ...(DEFAULT_SETTINGS as unknown as PersistedSettings),
    baseUrl: 'https://api.example.com/v1',
    model: 'deepseek-flash',
    ...overrides
  };
}

function makeRequest(overrides: Partial<RunRequest> = {}): RunRequest {
  return {
    runId: 'run-1',
    tier: 'standard' as TierId,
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
  it('throttles streaming updates and reports thinking/streaming phases and char count', async () => {
    vi.useFakeTimers();
    mockProvider({
      reasoningChunks: ['thinking...'],
      finalChunks: Array.from({ length: 50 }, (_, index) => `chunk-${index}-`)
    });
    const snapshots: RunState[] = [];
    const result = await executeOptimization(
      makeRequest({
        onUpdate: (run) => {
          snapshots.push(run);
        }
      })
    );
    expect(result.output).toBe(
      Array.from({ length: 50 }, (_, index) => `chunk-${index}-`).join('')
    );
    expect(snapshots.length).toBeLessThan(15);
    expect(result.run.receivedChars).toBe(result.output.length);
  });

  it('stores the result, version, and memory entry after a standard run', async () => {
    mockProvider({ finalChunks: ['Optimized', ' prompt'] });
    const result = await executeOptimization(makeRequest());
    expect(result.output).toBe('Optimized prompt');
    expect(result.session.result).toBe('Optimized prompt');
    expect(result.session.versions).toHaveLength(1);
    expect(result.session.memory).toHaveLength(1);
    expect(result.run.status).toBe('succeeded');
  });

  it('passes small context directly without a selection call and detects scene locally for Standard', async () => {
    stubChromeStorage();
    const { calls } = mockProvider({ finalChunks: ['Standard result'] });
    const sessionWithSmallContext: SessionState = {
      ...makeSession('用 React 写一个登录接口并调试'),
      memory: [
        { id: 'm1', tier: 'standard', input: '旧需求', output: 'x'.repeat(2_000), createdAt: 1 }
      ],
      references: [
        {
          id: 'file-1',
          name: 'notes.md',
          content: '# Notes\n\nShort reference.',
          size: 30,
          type: 'text/markdown',
          addedAt: 1
        }
      ]
    };
    const result = await executeOptimization(
      makeRequest({ tier: 'standard', session: sessionWithSmallContext })
    );
    expect(calls.map((call) => call.stage)).toEqual(['final']);
    expect(result.run.detectedScene).toBe('software');
    expect(result.run.stages.find((stage) => stage.id === 'context-selection')?.status).toBe('skipped');
    expect(calls[0].user).toContain('...(truncated prior output)');
  });

  it('reuses cached selection results, respects explicit empty selection arrays, and uses compact max_tokens', async () => {
    stubChromeStorage();
    const { calls } = mockProvider({
      finalChunks: ['Standard result'],
      stagePayloads: {
        'context-selection': {
          memoryIncludeIds: [],
          referenceIncludeIds: [],
          rationale: 'unrelated topic'
        }
      }
    });
    const sessionWithLargeContext: SessionState = {
      ...makeSession('Summarize the notes'),
      memory: [
        { id: 'm1', tier: 'standard', input: 'unrelated-1', output: 'out-1', createdAt: 3 },
        { id: 'm2', tier: 'standard', input: 'unrelated-2', output: 'out-2', createdAt: 2 },
        { id: 'm3', tier: 'standard', input: 'unrelated-3', output: 'out-3', createdAt: 1 }
      ],
      references: [
        {
          id: 'file-1',
          name: 'notes.md',
          content: '# A\n\nOne.\n\n# B\n\nTwo.\n\n# C\n\nThree.\n\n# D\n\nFour.',
          size: 60,
          type: 'text/markdown',
          addedAt: 1
        }
      ]
    };
    const first = await executeOptimization(
      makeRequest({ tier: 'standard', session: sessionWithLargeContext })
    );
    const second = await executeOptimization(
      makeRequest({ tier: 'standard', session: sessionWithLargeContext, runId: 'run-2' })
    );
    expect(first.output).toBe('Standard result');
    expect(second.output).toBe('Standard result');
    const selectionCalls = calls.filter((call) => call.stage === 'context-selection');
    expect(selectionCalls).toHaveLength(1);
    expect(selectionCalls[0].maxTokens).toBe(PLANNING_MAX_OUTPUT_TOKENS);
    const finalCalls = calls.filter((call) => call.stage === 'final');
    expect(finalCalls).toHaveLength(2);
    expect(finalCalls[0].user).not.toContain('unrelated-1');
    expect(finalCalls[0].user).not.toContain('<confirmed_memory>');
    expect(finalCalls[0].user).not.toContain('<selected_reference_material>');
    expect(second.run.stages.find((stage) => stage.id === 'context-selection')?.cached).toBe(true);
  });

  it('skips scene-intent and simple task-analysis on concise Advanced inputs', async () => {
    stubChromeStorage();
    const { calls } = mockProvider({ finalChunks: ['Advanced result'] });
    const heuristicResult = await executeOptimization(
      makeRequest({
        tier: 'advanced',
        session: makeSession('用 React 写接口并部署，调试接口')
      })
    );
    expect(calls.map((call) => call.stage)).toEqual(['final']);
    expect(heuristicResult.run.detectedScene).toBe('software');
    expect(heuristicResult.run.stages.find((stage) => stage.id === 'scene-intent')?.status).toBe('skipped');
    expect(heuristicResult.run.stages.find((stage) => stage.id === 'task-analysis')?.status).toBe('skipped');

    const publishMock = mockProvider({ finalChunks: [publishMarkdown('marketing')] });
    const overrideResult = await executeOptimization(
      makeRequest({
        tier: 'publish',
        session: { ...makeSession('帮我整理一下'), sceneOverride: 'marketing' }
      })
    );
    expect(publishMock.calls.some((call) => call.stage === 'scene-intent')).toBe(false);
    expect(overrideResult.run.detectedScene).toBe('marketing');
    expect(overrideResult.run.stages.find((stage) => stage.id === 'scene-intent')?.status).toBe('skipped');
  });

  it('warns on dropped input elements without triggering an unnecessary format-repair rewrite', async () => {
    stubChromeStorage();
    const { calls } = mockProvider({
      finalChunks: ['请调用 myApi 生成结果']
    });
    const result = await executeOptimization(
      makeRequest({ session: makeSession('调用 myApi 生成 3 个结果') })
    );
    expect(calls.some((call) => call.stage === 'format-repair')).toBe(false);
    expect(result.run.status).toBe('succeeded');
    expect(result.output).toBe('请调用 myApi 生成结果');
    expect(result.run.warning).toContain('3个');
  });

  it('completes Publish in 1 call with Markdown headings and never runs independent self-review/revise', async () => {
    stubChromeStorage();
    const { calls } = mockProvider({
      finalChunks: [publishMarkdown('spec')]
    });
    const result = await executeOptimization(
      makeRequest({
        tier: 'publish',
        session: makeSession('设计一个游戏关卡，包含玩家角色、技能和装备')
      })
    );
    expect(calls.map((call) => call.stage)).toEqual(['final']);
    expect(result.run.detectedScene).toBe('game');
    expect(result.output).toBe(publishMarkdown('spec'));
  });

  it('uses tail-continuation append repair when Publish only misses trailing chapters or self-review', async () => {
    stubChromeStorage();
    const firstSeven = Array.from(
      { length: 7 },
      (_, index) => `## ${index + 1}. 章节 ${index + 1}\n- 明确要求`
    ).join('\n\n');
    const tail = '## 8. 发布节奏与已知限制\n- 限制条件\n\n## 9. 上线验收标准\n- 验收项\n\n## 方案自评\n- 通过。';
    const { calls } = mockProvider({
      finalChunks: [firstSeven],
      repairChunks: [tail]
    });
    const result = await executeOptimization(
      makeRequest({
        tier: 'publish',
        session: { ...makeSession('写一个产品需求文档 PRD'), sceneOverride: 'product' }
      })
    );
    expect(calls.map((call) => call.stage)).toEqual(['final', 'format-repair']);
    expect(calls[1].system).toContain('missing trailing sections');
    expect(result.output).toBe(`${firstSeven}\n\n${tail}`);
    expect(result.run.status).toBe('succeeded');
  });

  it('repairs Publish only when chapters/self-review are missing and preserves draft if repair still fails', async () => {
    stubChromeStorage();
    const { calls } = mockProvider({
      finalChunks: ['## 1. 目标\n## 2. 范围'],
      repairChunks: [publishMarkdown('repaired')]
    });
    const repaired = await executeOptimization(
      makeRequest({
        tier: 'publish',
        session: { ...makeSession('写一个产品需求文档 PRD'), sceneOverride: 'product' }
      })
    );
    expect(calls.map((call) => call.stage)).toEqual(['final', 'format-repair']);
    expect(repaired.output).toBe(publishMarkdown('repaired'));

    mockProvider({
      finalChunks: ['## 1. 目标\n## 2. 范围'],
      repairChunks: ['## 1. 目标\n## 2. 范围\n## 3. 约束']
    });
    let lastSnapshot: RunState | undefined;
    await expect(
      executeOptimization(
        makeRequest({
          tier: 'publish',
          session: { ...makeSession('写一个产品需求文档 PRD'), sceneOverride: 'product' },
          onUpdate: (run) => {
            lastSnapshot = run;
          }
        })
      )
    ).rejects.toThrow(/missing chapter\(s\): 4, 5, 6, 7, 8, 9/);
    expect(lastSnapshot?.output).toBe('## 1. 目标\n## 2. 范围\n## 3. 约束');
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

  it('migrates legacy basic/lite stored settings and session entries to standard', async () => {
    stubChromeStorage(
      {
        promptForgeSettings: {
          defaultTier: 'basic',
          maxOutputTokens: { basic: 2000, standard: 4200 }
        }
      },
      {
        promptForgeSession: {
          sceneOverride: 'product',
          memory: [{ id: 'm1', tier: 'lite', input: 'a', output: 'b', createdAt: 1 }],
          versions: [{ id: 'v1', baseline: 'a', input: 'a', result: 'b', tier: 'basic', createdAt: 1 }]
        }
      }
    );
    const settings = await getSettings();
    const session = await getSession();
    expect(settings.defaultTier).toBe('standard');
    expect(settings.maxOutputTokens.standard).toBe(4200);
    expect(settings.maxOutputTokens.publish).toBe(8192);
    expect(session.sceneOverride).toBe('product');
    expect(session.memory[0].tier).toBe('standard');
    expect(session.versions[0].tier).toBe('standard');
  });

  it('retains strictly the newest 10 versions sorted newest-first in session storage', async () => {
    const unsortedVersions = Array.from({ length: 13 }, (_, index) => ({
      id: `v-${index + 1}`,
      baseline: `base-${index + 1}`,
      input: `in-${index + 1}`,
      result: `res-${index + 1}`,
      tier: 'standard',
      createdAt: (index + 1) * 100
    }));
    stubChromeStorage({}, { promptForgeSession: { versions: unsortedVersions } });
    const session = await getSession();
    expect(session.versions).toHaveLength(10);
    expect(session.versions[0].id).toBe('v-13');
    expect(session.versions[9].id).toBe('v-4');
  });
});
