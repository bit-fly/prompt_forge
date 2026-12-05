import { describe, expect, it } from 'vitest';
import { TIER_DEFINITIONS } from './constants';
import {
  buildPipelinePlan,
  canAppendRepair,
  chunkReferenceFile,
  detectLanguage,
  detectSceneHeuristic,
  extractRequiredElements,
  findMissingElements,
  memoryWindows,
  prefilterReferenceChunks,
  shouldRunContextSelection,
  shouldRunTaskAnalysis,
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
    expect(buildPipelinePlan('publish', false, false).stages.map((stage) => stage.id)).toEqual([
      'scene-intent',
      'final'
    ]);
    expect(buildPipelinePlan('publish', true, true).stages.map((stage) => stage.id)).toEqual([
      'scene-intent',
      'context-selection',
      'final'
    ]);
  });

  it('classifies all scenes locally when the signal is strong', () => {
    expect(detectSceneHeuristic('用 React 写一个接口，部署后调试接口')).toEqual({
      scene: 'software',
      confidence: 'high'
    });
    expect(detectSceneHeuristic('用 Remotion 写一个 1080p 60fps 代码视频，含分镜时间轴、动效转场和字幕')).toEqual({
      scene: 'video',
      confidence: 'high'
    });
    expect(detectSceneHeuristic('写一份产品需求文档 PRD，梳理用户画像和功能清单')).toEqual({
      scene: 'product',
      confidence: 'high'
    });
    expect(detectSceneHeuristic('帮我润色这篇公众号文章，优化标题和大纲')).toEqual({
      scene: 'writing',
      confidence: 'high'
    });
    expect(detectSceneHeuristic('做一份竞品市场调研报告，列出核心指标对比和趋势洞察')).toEqual({
      scene: 'analysis',
      confidence: 'high'
    });
    expect(detectSceneHeuristic('策划一场双十一增长活动策划，提升转化与拉新留存')).toEqual({
      scene: 'marketing',
      confidence: 'high'
    });
    expect(detectSceneHeuristic('给零基础学员设计一门 Python 入门课程教案与练习题')).toEqual({
      scene: 'learning',
      confidence: 'high'
    });
    expect(detectSceneHeuristic('设计一个游戏关卡，包含玩家角色、技能和装备')).toEqual({
      scene: 'game',
      confidence: 'high'
    });
    expect(detectSceneHeuristic('帮我把这段话写得更清楚')).toEqual({
      scene: 'generic',
      confidence: 'low'
    });
    expect(detectSceneHeuristic('讨论一下这个应用和另一个应用的区别')).toEqual({
      scene: 'generic',
      confidence: 'low'
    });
    expect(detectSceneHeuristic('制作一个three.js 沙漠暴力摩托html游戏，难度分三档')).toEqual({
      scene: 'software',
      confidence: 'high'
    });
  });

  it('gates context-selection and task-analysis based on complexity and context size', () => {
    const smallMemory = [
      { id: 'm1', tier: 'standard' as const, input: 'a', output: 'b', createdAt: 1 }
    ];
    const smallChunks = chunkReferenceFile(reference('small.md', '# Notes\n\nShort note.'));
    expect(shouldRunContextSelection(smallMemory, smallChunks, 16_000)).toBe(false);

    const manyMemory = Array.from({ length: 3 }, (_, index) => ({
      id: `m${index}`,
      tier: 'standard' as const,
      input: `in-${index}`,
      output: `out-${index}`,
      createdAt: index
    }));
    expect(shouldRunContextSelection(manyMemory, smallChunks, 16_000)).toBe(true);

    expect(shouldRunTaskAnalysis('帮我写一个登录接口提示词', false)).toBe(false);
    expect(shouldRunTaskAnalysis('帮我写一个登录接口提示词', true)).toBe(true);
    expect(shouldRunTaskAnalysis('第一行需求\n第二行约束\n第三行输出要求', false)).toBe(true);
  });

  it('identifies when Publish format failure qualifies for tail-continuation repair', () => {
    const firstSeven = Array.from(
      { length: 7 },
      (_, index) => `## ${index + 1}. 章节 ${index + 1}\n- 要求`
    ).join('\n\n');
    const tailMissing = validateFinalOutput('publish', firstSeven);
    expect(tailMissing.missingChapters).toEqual([8, 9]);
    expect(tailMissing.missingSelfReview).toBe(true);
    expect(canAppendRepair(tailMissing)).toBe(true);

    const middleMissing = validateFinalOutput(
      'publish',
      [1, 2, 4, 5, 6, 7, 8, 9].map((num) => `## ${num}. 章节 ${num}`).join('\n') + '\n## 方案自评\n通过'
    );
    expect(middleMissing.missingChapters).toEqual([3]);
    expect(canAppendRepair(middleMissing)).toBe(false);

    const tooShort = validateFinalOutput('publish', '## 1. 目标\n## 2. 范围');
    expect(canAppendRepair(tooShort)).toBe(false);
  });

  it('selects recent memory in the tier-specific windows', () => {
    const memory = Array.from({ length: 10 }, (_, index) => ({
      id: String(index + 1),
      tier: 'standard' as const,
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

  it('accepts Markdown, Chinese, and Chapter headings for Publish and reports exact missing chapters', () => {
    const plainZh =
      Array.from({ length: 9 }, (_, index) => `${'一二三四五六七八九'[index]}、Chapter ${index + 1}`).join('\n') +
      '\n\n【方案自评】\n一、一致性核对：通过。';
    expect(validateFinalOutput('publish', plainZh).valid).toBe(true);

    const markdownNumbered =
      Array.from({ length: 9 }, (_, index) => `## ${index + 1}. 章节标题 ${index + 1}\n- 要点`).join('\n\n') +
      '\n\n## 方案自评\n- 一致性：通过。';
    expect(validateFinalOutput('publish', markdownNumbered).valid).toBe(true);

    const markdownZhChapter =
      Array.from({ length: 9 }, (_, index) => `### 第${index + 1}章 内容 ${index + 1}`).join('\n') +
      '\n\n## Solution Self-Review\nAll checks passed.';
    expect(validateFinalOutput('publish', markdownZhChapter).valid).toBe(true);

    const truncated =
      Array.from({ length: 7 }, (_, index) => `## ${index + 1}. 章节 ${index + 1}\n1. 子项\n2. 子项\n3. 子项\n4. 子项\n5. 子项\n6. 子项\n7. 子项\n8. 子项\n9. 子项`).join('\n') +
      '\n\n## 方案自评\n通过';
    const truncatedResult = validateFinalOutput('publish', truncated);
    expect(truncatedResult.valid).toBe(false);
    expect(truncatedResult.formatIssues[0]).toContain('8, 9');

    expect(validateFinalOutput('publish', '1. Goal\n2. Scope').valid).toBe(false);
    expect(validateFinalOutput('standard', 'A clear prompt').valid).toBe(true);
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
    expect(validateFinalOutput('standard', '请调用 myApi 生成结果', input).valid).toBe(false);
    expect(validateFinalOutput('standard', '请调用 myApi 生成 3 个结果', input).valid).toBe(true);
  });

  it('limits history without changing tier definitions', () => {
    const versions: VersionRecord[] = Array.from({ length: 12 }, (_, index) => ({
      id: String(index),
      baseline: 'baseline',
      input: `input-${index}`,
      result: `result-${index}`,
      tier: 'standard',
      createdAt: index
    }));
    const trimmed = trimVersions(versions, 10);
    expect(trimmed).toHaveLength(10);
    expect(trimmed[0].id).toBe('11');
    expect(TIER_DEFINITIONS.publish.defaultOutputTokens).toBeGreaterThan(
      TIER_DEFINITIONS.standard.defaultOutputTokens
    );
  });
});
