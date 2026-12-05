import {
  CALL_CAP,
  MAX_MEMORY_ENTRIES,
  MAX_REFERENCE_CHUNK_CHARS,
  MAX_REFERENCE_CHUNKS,
  MAX_VERSIONS,
  TIER_DEFINITIONS
} from './constants';
import type {
  MemoryEntry,
  ReferenceChunk,
  ReferenceFile,
  RunState,
  SceneOverride,
  StageState,
  TierId,
  VersionRecord
} from './types';

export type PipelineStageKind = 'json' | 'final';

export interface PipelineStagePlan {
  id: string;
  kind: PipelineStageKind;
  label: { zh: string; en: string };
  requiresMemory?: boolean;
  requiresReferences?: boolean;
  requiresContext?: boolean;
}

export interface PipelinePlan {
  tier: TierId;
  stages: PipelineStagePlan[];
  callCap: number;
}

export interface LanguageDetection {
  language: 'zh' | 'en';
  confidence: 'low' | 'medium' | 'high';
}

export interface PrefixSplit {
  prefix: string;
  body: string;
}

export interface ValidationResult {
  valid: boolean;
  issues: string[];
  formatIssues: string[];
  coverageIssues: string[];
  missingElements: string[];
}

export interface SceneDetection {
  scene: Exclude<SceneOverride, 'auto'>;
  confidence: 'high' | 'low';
}

const SOFTWARE_HINTS =
  /(?:api|sdk|http|json|sql|css|html|html5|javascript|typescript|webgl|three|canvas|shader|glsl|vue|react|python|java|rust|golang|js|代码|函数|接口|数据库|前端|后端|组件|部署|脚本|插件|算法|程序|开发|软件|工程|框架|服务端|客户端|网页|网站|应用|仓库|调试)/giu;
const GAME_HINTS =
  /(?:游戏|关卡|玩家|角色|副本|电竞|剧情|怪物|装备|技能|竞技|通关|gameplay|quest|npc|角色扮演|卡牌|射击|回合制)/giu;

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'that',
  'this',
  'from',
  'into',
  '要',
  '请',
  '将',
  '并',
  '的',
  '是',
  '在',
  '以及',
  '一个',
  '进行'
]);

function normalizeText(value: string): string {
  return value.replace(/\r\n?/g, '\n').trim();
}

function wordsForSearch(value: string): string[] {
  const lower = value.toLocaleLowerCase();
  const latin = lower.match(/[a-z0-9][a-z0-9_-]{1,}/g) ?? [];
  const cjk = lower.match(/[\u3400-\u9fff]{2,}/g) ?? [];
  return [...latin, ...cjk]
    .map((word) => word.trim())
    .filter((word) => word.length > 1 && !STOP_WORDS.has(word))
    .slice(0, 32);
}

function headingPathForLine(headings: string[], line: string): string[] {
  const match = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
  if (!match) return headings;
  const depth = match[1].length;
  return [...headings.slice(0, depth - 1), match[2]];
}

function splitOversizedBlock(block: string): string[] {
  const normalized = normalizeText(block);
  if (normalized.length <= MAX_REFERENCE_CHUNK_CHARS) return [normalized];

  const paragraphs = normalized.split(/\n{2,}/);
  const chunks: string[] = [];
  let current = '';
  for (const paragraph of paragraphs) {
    if (!current) {
      current = paragraph;
      continue;
    }
    if ((current + '\n\n' + paragraph).length <= MAX_REFERENCE_CHUNK_CHARS) {
      current += `\n\n${paragraph}`;
    } else {
      chunks.push(current);
      current = paragraph;
    }
  }
  if (current) chunks.push(current);

  return chunks.flatMap((chunk) => {
    if (chunk.length <= MAX_REFERENCE_CHUNK_CHARS) return [chunk];
    const slices: string[] = [];
    for (let start = 0; start < chunk.length; start += MAX_REFERENCE_CHUNK_CHARS) {
      slices.push(chunk.slice(start, start + MAX_REFERENCE_CHUNK_CHARS));
    }
    return slices;
  });
}

function chunkMarkdownOrText(file: ReferenceFile): ReferenceChunk[] {
  const lines = normalizeText(file.content).split('\n');
  const blocks: Array<{ headingPath: string[]; content: string }> = [];
  let headings: string[] = [];
  let current: string[] = [];

  const flush = () => {
    const content = normalizeText(current.join('\n'));
    if (!content) return;
    for (const piece of splitOversizedBlock(content)) {
      blocks.push({ headingPath: headings, content: piece });
    }
    current = [];
  };

  for (const line of lines) {
    if (/^#{1,6}\s+/.test(line)) {
      flush();
      headings = headingPathForLine(headings, line);
      current.push(line);
      continue;
    }
    if (!line.trim() && current.length) {
      flush();
      continue;
    }
    current.push(line);
  }
  flush();

  if (!blocks.length && file.content.trim()) {
    return splitOversizedBlock(file.content).map((content, index) => ({
      id: `${file.id}-${index}`,
      fileId: file.id,
      fileName: file.name,
      headingPath: [],
      content,
      score: 0
    }));
  }

  return blocks.map((block, index) => ({
    id: `${file.id}-${index}`,
    fileId: file.id,
    fileName: file.name,
    headingPath: block.headingPath,
    content: block.content,
    score: 0
  }));
}

function chunkJson(file: ReferenceFile): ReferenceChunk[] {
  try {
    const parsed: unknown = JSON.parse(file.content);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return splitOversizedBlock(JSON.stringify(parsed, null, 2)).map((content, index) => ({
        id: `${file.id}-${index}`,
        fileId: file.id,
        fileName: file.name,
        headingPath: [],
        content,
        score: 0
      }));
    }

    const entries = Object.entries(parsed as Record<string, unknown>);
    return entries.flatMap(([key, value], index) =>
      splitOversizedBlock(JSON.stringify({ [key]: value }, null, 2)).map((content, pieceIndex) => ({
        id: `${file.id}-${index}-${pieceIndex}`,
        fileId: file.id,
        fileName: file.name,
        headingPath: [key],
        content,
        score: 0
      }))
    );
  } catch {
    return chunkMarkdownOrText(file);
  }
}

export function chunkReferenceFile(file: ReferenceFile): ReferenceChunk[] {
  const isJson = file.name.toLocaleLowerCase().endsWith('.json') || file.type === 'application/json';
  return (isJson ? chunkJson(file) : chunkMarkdownOrText(file)).slice(0, MAX_REFERENCE_CHUNKS);
}

export function prefilterReferenceChunks(
  chunks: ReferenceChunk[],
  query: string,
  limit = 24
): ReferenceChunk[] {
  const terms = wordsForSearch(query);
  return chunks
    .map((chunk) => {
      const searchable = `${chunk.fileName} ${chunk.headingPath.join(' ')} ${chunk.content}`.toLocaleLowerCase();
      const filenameAndHeadings = `${chunk.fileName} ${chunk.headingPath.join(' ')}`.toLocaleLowerCase();
      const score = terms.reduce((total, term) => {
        const contentHits = searchable.split(term).length - 1;
        const metadataHits = filenameAndHeadings.split(term).length - 1;
        return total + contentHits + metadataHits * 4;
      }, 0);
      return { ...chunk, score };
    })
    .sort((left, right) => right.score - left.score || left.id.localeCompare(right.id))
    .slice(0, limit);
}

export function detectLanguage(text: string): LanguageDetection {
  const chineseCount = (text.match(/[\u3400-\u9fff]/g) ?? []).length;
  const latinCount = (text.match(/[A-Za-z]/g) ?? []).length;
  if (!chineseCount && !latinCount) return { language: 'en', confidence: 'low' };
  if (chineseCount > latinCount * 0.2) {
    return {
      language: 'zh',
      confidence: chineseCount > latinCount ? 'high' : 'medium'
    };
  }
  return {
    language: 'en',
    confidence: latinCount > chineseCount * 3 ? 'high' : 'medium'
  };
}

export function detectSceneHeuristic(text: string): SceneDetection {
  const software = (text.match(SOFTWARE_HINTS) ?? []).length;
  const game = (text.match(GAME_HINTS) ?? []).length;
  const top = Math.max(software, game);
  if (top >= 2 && Math.abs(software - game) >= 2) {
    return { scene: software > game ? 'software' : 'game', confidence: 'high' };
  }
  return { scene: 'generic', confidence: 'low' };
}

export function splitLeadingCommand(input: string, preserve: boolean): PrefixSplit {
  if (!preserve) return { prefix: '', body: input };
  const match = /^(\s*\/[^\s/]+)(\s+|$)/u.exec(input);
  if (!match || !input.slice(match[0].length).trim()) {
    return { prefix: '', body: input };
  }
  return {
    prefix: match[1],
    body: input.slice(match[0].length)
  };
}

export function memoryWindows(memory: MemoryEntry[], tier: TierId): MemoryEntry[][] {
  const newestFirst = [...memory].sort((left, right) => right.createdAt - left.createdAt);
  const ranges =
    tier === 'lite'
      ? [[1, 1]]
      : tier === 'standard'
        ? [
            [1, 2],
            [3, 5],
            [6, 10]
          ]
        : [
            [1, 1],
            [2, 3]
          ];

  return ranges.map(([start, end]) => newestFirst.slice(start - 1, end));
}

function stage(
  id: string,
  kind: PipelineStageKind,
  zh: string,
  en: string,
  options: Pick<PipelineStagePlan, 'requiresMemory' | 'requiresReferences' | 'requiresContext'> = {}
): PipelineStagePlan {
  return { id, kind, label: { zh, en }, ...options };
}

export function buildPipelinePlan(
  tier: TierId,
  hasMemory: boolean,
  hasReferences: boolean,
  callCap = CALL_CAP
): PipelinePlan {
  const allStages: PipelineStagePlan[] = [
    ...(tier === 'lite'
      ? [stage('memory-relevance', 'json', '判定最近一轮记忆', 'Check the latest memory round', { requiresMemory: true })]
      : []),
    ...(tier === 'standard'
      ? [
          stage('context-selection', 'json', '筛选记忆与参考资料', 'Select memory and references', {
            requiresContext: true
          })
        ]
      : []),
    ...(tier === 'advanced' || tier === 'publish'
      ? [
          stage('scene-intent', 'json', '分析任务与场景', 'Analyze task and scene'),
          stage(
            'context-selection',
            'json',
            '筛选记忆与参考资料',
            'Select memory and references',
            { requiresContext: true }
          )
        ]
      : []),
    ...(tier === 'advanced'
      ? [stage('task-analysis', 'json', '整理任务约束', 'Structure task constraints')]
      : []),
    ...(tier === 'publish'
      ? [stage('topic-plan', 'json', '规划规格主题', 'Plan specification topics')]
      : []),
    stage('final', 'final', '生成最终结果', 'Generate final result')
  ];

  const available = allStages.filter((item) => {
    if (item.requiresMemory && !hasMemory) return false;
    if (item.requiresReferences && !hasReferences) return false;
    if (item.requiresContext && !hasMemory && !hasReferences) return false;
    return true;
  });
  const reservedFinal = available.filter((item) => item.id === 'final');
  const optional = available.filter((item) => item.id !== 'final');
  return {
    tier,
    stages: [...optional.slice(0, Math.max(0, callCap - reservedFinal.length)), ...reservedFinal],
    callCap
  };
}

export function createStageStates(plan: PipelinePlan): StageState[] {
  return plan.stages.map((item) => ({
    id: item.id,
    label: item.label.en,
    status: 'pending'
  }));
}

export function trimVersions(versions: VersionRecord[], max = MAX_VERSIONS): VersionRecord[] {
  return [...versions].sort((left, right) => right.createdAt - left.createdAt).slice(0, max);
}

export function trimMemory(memory: MemoryEntry[], max = MAX_MEMORY_ENTRIES): MemoryEntry[] {
  return [...memory].sort((left, right) => left.createdAt - right.createdAt).slice(-max);
}

const MAX_REQUIRED_ELEMENTS = 32;
const MAX_ELEMENT_LENGTH = 80;
const TECHNICAL_TOKEN = /[A-Za-z0-9][A-Za-z0-9_\-./]+/g;
const QUOTED_LITERAL = /"([^"\n]{2,80})"|\u201c([^\u201d\n]{2,80})\u201d|\u300c([^\u300d\n]{2,80})\u300d/g;
const NUMBER_WITH_UNIT =
  /\d+(?:\.\d+)?\s*(?:%|ms|px|em|rem|fps|kb|mb|gb|tokens?|s|字|秒|毫秒|分钟|小时|天|个|条|次|章|集|种|款|位|岁|年|月|日|元|号)/giu;

function compact(value: string): string {
  return value.replace(/\s+/g, '').toLowerCase();
}

function isTechnicalToken(token: string): boolean {
  if (token.length > MAX_ELEMENT_LENGTH) return false;
  if (/[._-]$/.test(token)) return false;
  if (!/[A-Za-z]/.test(token)) return false;
  return /[A-Z0-9_/]/.test(token.slice(1));
}

export function extractRequiredElements(input: string): string[] {
  const elements = new Set<string>();
  const slash = /^\s*(\/[^\s/]+)/u.exec(input);
  if (slash) elements.add(slash[1]);
  for (const match of input.matchAll(QUOTED_LITERAL)) {
    const literal = (match[1] ?? match[2] ?? match[3] ?? '').trim();
    if (literal) elements.add(literal);
  }
  for (const match of input.matchAll(TECHNICAL_TOKEN)) {
    if (isTechnicalToken(match[0])) elements.add(match[0]);
  }
  for (const match of input.matchAll(NUMBER_WITH_UNIT)) {
    elements.add(match[0].replace(/\s+/g, ''));
  }
  return [...elements].slice(0, MAX_REQUIRED_ELEMENTS);
}

export function findMissingElements(input: string, output: string): string[] {
  const compactOutput = compact(output);
  return extractRequiredElements(input).filter(
    (element) => !compactOutput.includes(compact(element))
  );
}

export function validateFinalOutput(tier: TierId, output: string, input = ''): ValidationResult {
  const formatIssues: string[] = [];
  const coverageIssues: string[] = [];
  const missingElements: string[] = [];
  if (!output.trim()) formatIssues.push('The model returned an empty result.');
  if (input.trim()) {
    const missing = findMissingElements(input, output);
    if (missing.length) {
      missingElements.push(...missing);
      coverageIssues.push(
        `The output dropped required element(s) from the input: ${missing.slice(0, 8).join(', ')}.`
      );
    }
  }
  if (tier === 'publish') {
    const chapterMatches = output.match(
      /^(?:\s*)(?:[一二三四五六七八九][、.)]|[1-9][.)])\s*.+$/gmu
    );
    const chapterCount = new Set(
      (chapterMatches ?? []).map((line) => line.replace(/^\s*/, '').split(/[、.)]/, 1)[0])
    ).size;
    if (chapterCount < 9) formatIssues.push('Publish output is missing one or more of the nine chapters.');
    if (!/(方案自评|自评判定|self-review|solution review)/iu.test(output)) {
      formatIssues.push('Publish output is missing the solution self-review block.');
    }
  }
  const issues = [...formatIssues, ...coverageIssues];
  return { valid: issues.length === 0, issues, formatIssues, coverageIssues, missingElements };
}

export function createRunState(
  id: string,
  tier: TierId,
  plan: PipelinePlan,
  detectedLanguage: 'zh' | 'en'
): RunState {
  const now = Date.now();
  return {
    id,
    status: 'running',
    tier,
    stages: createStageStates(plan),
    startedAt: now,
    updatedAt: now,
    callCount: 0,
    callCap: plan.callCap,
    detectedLanguage
  };
}
