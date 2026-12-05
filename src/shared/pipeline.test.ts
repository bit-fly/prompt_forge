import { describe, expect, it } from 'vitest';
import { TIER_DEFINITIONS } from './constants';
import {
  buildPipelinePlan,
  chunkReferenceFile,
  detectLanguage,
  detectSceneHeuristic,
  extractRequiredElements,
  findMissingElements,
  memoryWindows,
  prefilterReferenceChunks,
  splitLeadingCommand,
  trimVersions,
  validateFinalOutput
} from './pipeline';
import type { ReferenceFile, VersionRecord } from './types';

const reference = (name: string, content: string): ReferenceFile => ({
  id: name,
  name,
  content,
  size: content.length,
  type: name.endsWith('.json') ? 'application/json' : 'text/plain',
  addedAt: 1
});

describe('prompt pipeline helpers', () => {
  it('detects the dominant input language locally', () => {
    expect(detectLanguage('请把这个需求整理成可执行的提示词').language).toBe('zh');
    expect(detectLanguage('Turn this request into a testable prompt').language).toBe('en');
  });

  it('protects a leading slash command while exposing the body', () => {
    expect(splitLeadingCommand('/plan\nBuild a release checklist', true)).toEqual({
      prefix: '/plan',
      body: 'Build a release checklist'
    });
    expect(splitLeadingCommand('/plan only', false)).toEqual({
      prefix: '',
      body: '/plan only'
    });
  });

  it('keeps structure metadata when chunking Markdown and JSON', () => {
    const markdownChunks = chunkReferenceFile(
      reference('architecture.md', '# Architecture\n\n## Data Model\n\nUse a local store.')
    );
    expect(markdownChunks).toHaveLength(3);
    expect(markdownChunks.some((chunk) => chunk.headingPath.join('/') === 'Architecture/Data Model')).toBe(true);

    const jsonChunks = chunkReferenceFile(
      reference('settings.json', '{"endpoint":{"protocol":"https"},"model":"demo"}')
    );
    expect(jsonChunks.map((chunk) => chunk.headingPath[0])).toEqual(['endpoint', 'model']);
  });

  it('prefers reference chunks whose metadata and content match the request', () => {
    const chunks = chunkReferenceFile(
      reference('notes.md', '# Browser extension\n\nManifest V3 service worker permissions.')
    ).concat(
      chunkReferenceFile(reference('unrelated.md', '# Recipes\n\nA list of weekend meals.'))
    );
    const selected = prefilterReferenceChunks(chunks, 'Manifest V3 service worker permissions', 1);
    expect(selected).toHaveLength(1);
    expect(selected[0].fileName).toBe('notes.md');
    expect(selected[0].score).toBeGreaterThan(0);
  });

  it('maps each tier to its intended full-pipeline stages', () => {
    expect(buildPipelinePlan('basic', false, false).stages.map((stage) => stage.id)).toEqual(['final']);
    expect(buildPipelinePlan('standard', true, true).stages.map((stage) => stage.id)).toEqual([
      'context-selection',
      'final'
    ]);
    expect(buildPipelinePlan('standard', false, false).stages.map((stage) => stage.id)).toEqual(['final']);
    expect(buildPipelinePlan('advanced', true, false).stages.map((stage) => stage.id)).toEqual([
      'scene-intent',
      'context-selection',
      'task-analysis',
      'final'
    ]);
    expect(buildPipelinePlan('publish', true, true).stages.map((stage) => stage.id)).toContain('topic-plan');
  });

  it('classifies the scene locally only when the signal is strong', () => {
    expect(detectSceneHeuristic('用 React 写一个接口，部署后调试接口')).toEqual({
      scene: 'software',
      confidence: 'high'
    });
    expect(detectSceneHeuristic('设计一个游戏关卡，包含玩家角色、技能和装备')).toEqual({
      scene: 'game',
      confidence: 'high'
    });
    expect(detectSceneHeuristic('写一个游戏官网的前端页面')).toEqual({
      scene: 'generic',
      confidence: 'low'
    });
    expect(detectSceneHeuristic('帮我把这段话写得更清楚')).toEqual({
      scene: 'generic',
      confidence: 'low'
    });
    expect(detectSceneHeuristic('制作一个three.js 沙漠暴力摩托html游戏，难度分三档')).toEqual({
      scene: 'software',
      confidence: 'high'
    });
  });

  it('selects recent memory in the tier-specific windows', () => {
    const memory = Array.from({ length: 10 }, (_, index) => ({
      id: String(index + 1),
      tier: 'basic' as const,
      input: `input-${index + 1}`,
      output: `output-${index + 1}`,
      createdAt: index + 1
    }));
    expect(memoryWindows(memory, 'standard').map((window) => window.map((entry) => entry.id))).toEqual([
      ['10', '9'],
      ['8', '7', '6'],
      ['5', '4', '3', '2', '1']
    ]);
  });

  it('requires nine chapters and a self-review for Publish', () => {
    const valid = Array.from({ length: 9 }, (_, index) => `${'一二三四五六七八九'[index]}、Chapter ${index + 1}`).join('\n') +
      '\n\n【方案自评】\n一、一致性核对：通过。';
    expect(validateFinalOutput('publish', valid).valid).toBe(true);
    expect(validateFinalOutput('publish', '1. Goal\n2. Scope').valid).toBe(false);
    expect(validateFinalOutput('basic', 'A clear prompt').valid).toBe(true);
  });

  it('extracts only high-confidence required elements from the input', () => {
    expect(extractRequiredElements('调用 myApi v2 生成 3 个结果，时长 30 秒，不要输出多余内容')).toEqual([
      'myApi',
      'v2',
      '3个',
      '30秒'
    ]);
    expect(extractRequiredElements('write a clearer prompt about the release')).toEqual([]);
    expect(extractRequiredElements('/plan 整理 src/main.ts 的改动')).toEqual(['/plan', 'src/main.ts']);
    expect(extractRequiredElements('把“限时秒杀”写成一句提示词')).toEqual(['限时秒杀']);
  });

  it('reports input elements that the output dropped', () => {
    const input = '调用 myApi 生成 3 个结果';
    expect(findMissingElements(input, '请调用 myApi 生成 3 个结果')).toEqual([]);
    expect(findMissingElements(input, '请调用 myApi 生成结果')).toEqual(['3个']);
    expect(validateFinalOutput('basic', '请调用 myApi 生成结果', input).valid).toBe(false);
    expect(validateFinalOutput('basic', '请调用 myApi 生成 3 个结果', input).valid).toBe(true);
  });

  it('limits history without changing tier definitions', () => {
    const versions: VersionRecord[] = Array.from({ length: 12 }, (_, index) => ({
      id: String(index),
      baseline: 'baseline',
      input: `input-${index}`,
      result: `result-${index}`,
      tier: 'basic',
      createdAt: index
    }));
    const trimmed = trimVersions(versions, 10);
    expect(trimmed).toHaveLength(10);
    expect(trimmed[0].id).toBe('11');
    expect(TIER_DEFINITIONS.publish.defaultOutputTokens).toBeGreaterThan(
      TIER_DEFINITIONS.basic.defaultOutputTokens
    );
  });
});
