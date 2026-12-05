import {
  CALL_CAP,
  MAX_MEMORY_ENTRIES,
  MAX_MEMORY_OUTPUT_CHARS,
  MAX_REFERENCE_CHUNK_CHARS,
  MAX_REFERENCE_CHUNKS,
  MAX_VERSIONS,
  SCENE_IDS
} from './constants';
import type {
  MemoryEntry,
  ReferenceChunk,
  ReferenceFile,
  RunState,
  SceneId,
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
  presentChapters: number[];
  missingChapters: number[];
  missingSelfReview: boolean;
}

export interface SceneDetection {
  scene: SceneId;
  confidence: 'high' | 'low';
}

const SCENE_HINT_PATTERNS: Record<Exclude<SceneId, 'generic'>, RegExp> = {
  software:
    /(?:api|sdk|http|https|json|sql|css|html|html5|javascript|typescript|webgl|three|canvas|shader|glsl|vue|react|next\.?js|node\.?js|python|java|rust|golang|docker|kubernetes|git|regex|cli|bug|代码|函数|接口|数据库|前端|后端|组件|部署|脚本|插件|算法|程序|开发|软件|工程|框架|服务端|客户端|网页|网站|应用|仓库|调试|重构|报错)/giu,
  video:
    /(?:remotion|hyperframes|manim|motion canvas|ffmpeg|lottie|gsap|keyframes?|storyboard|timecode|fps|1080p|4k|mp4|webm|voiceover|subtitle|caption|代码视频|编程视频|视频渲染|分镜|时间轴|动效|转场|帧率|分辨率|字幕|旁白|配音|口播|剪辑|片头|信息图视频|动画视频|解说视频|导出视频)/giu,
  product:
    /(?:prd|mvp|roadmap|wireframe|user story|persona|jtbd|产品|需求文档|原型|用户故事|用户画像|功能清单|迭代规划|交互流程|竞品分析|业务流程|需求评审|商业模式|痛点|使用场景)/giu,
  writing:
    /(?:essay|article|blog|copywriting|newsletter|story|script|tone|editorial|写作|文章|文案|软文|公众号|小红书|推文|演讲稿|故事|小说|润色|改写|标题|大纲|摘要|邮件|新闻稿|剧本|专栏)/giu,
  analysis:
    /(?:analysis|research|benchmark|hypothesis|dataset|report|swot|dashboard|分析|调研|研究|报告|数据|指标|对比|评测|复盘|归因|趋势|洞察|财务|预测|统计|可视化|样本)/giu,
  marketing:
    /(?:campaign|seo|sem|ctr|cvr|roi|conversion|growth|landing page|launch|funnel|营销|运营|推广|转化|增长|拉新|留存|裂变|投放|活动策划|卖点|获客|品牌|社群|直播|种草|促活)/giu,
  learning:
    /(?:tutorial|syllabus|curriculum|quiz|lesson|study|exercise|pedagogy|教学|学习|课程|教案|教程|讲解|辅导|练习题|考试|备考|知识点|入门|零基础|拆解|培训|答疑|作业)/giu,
  game:
    /(?:gameplay|quest|npc|rpg|fps|moba|roguelike|level design|playtest|游戏|关卡|玩家|角色|副本|电竞|剧情|怪物|装备|技能|竞技|通关|卡牌|射击|回合制|数值策划|抽卡)/giu
};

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
  const scores = SCENE_IDS.filter((id): id is Exclude<SceneId, 'generic'> => id !== 'generic')
    .map((scene) => {
      const matches = text.match(SCENE_HINT_PATTERNS[scene]) ?? [];
      const uniqueHits = new Set(matches.map((token) => token.toLocaleLowerCase()));
      return {
        scene,
        score: uniqueHits.size
      };
    })
    .sort((left, right) => right.score - left.score);

  const best = scores[0];
  const second = scores[1];
  if (best && best.score >= 2 && best.score - (second?.score ?? 0) >= 1) {
    return { scene: best.scene, confidence: 'high' };
  }
  return { scene: 'generic', confidence: 'low' };
}

export function shouldRunContextSelection(
  memory: MemoryEntry[],
  references: ReferenceChunk[],
  contextBudget: number
): boolean {
  if (!memory.length && !references.length) return false;
  const memoryChars = memory.reduce(
    (total, entry) =>
      total +
      entry.input.length +
      Math.min(entry.output.length, MAX_MEMORY_OUTPUT_CHARS) +
      (entry.editDirection?.length ?? 0),
    0
  );
  const referenceChars = references.reduce((total, chunk) => total + chunk.content.length, 0);
  const totalChars = memoryChars + referenceChars;
  if (
    memory.length <= 2 &&
    references.length <= 3 &&
    totalChars < Math.min(6_000, contextBudget * 1.5)
  ) {
    return false;
  }
  return true;
}

export function shouldRunTaskAnalysis(input: string, hasContext: boolean): boolean {
  if (hasContext) return true;
  const trimmed = input.trim();
  if (trimmed.length >= 220) return true;
  const nonEmptyLines = trimmed.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (nonEmptyLines.length >= 3) return true;
  const clauseSeparators = trimmed.match(/[;；。！？\n]/gu) ?? [];
  return clauseSeparators.length >= 4;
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
    tier === 'standard'
      ? [
          [1, 2],
          [3, 5],
          [6, 10]
        ]
      : [
          [1, 2],
          [3, 5]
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
    ...(tier === 'standard'
      ? [
          stage('context-selection', 'json', '筛选记忆与参考资料', 'Select memory and references', {
            requiresContext: true
          })
        ]
      : []),
    ...(tier === 'advanced' || tier === 'publish'
      ? [
          stage('scene-intent', 'json', '识别任务与场景', 'Identify task scene'),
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

const ZH_CHAPTER_DIGITS: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9
};

function parseChapterNumber(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (/^[1-9]$/.test(trimmed)) return Number(trimmed);
  return ZH_CHAPTER_DIGITS[trimmed];
}

export function extractPublishChapterNumbers(output: string): Set<number> {
  const headingChapters = new Set<number>();
  const plainChapters = new Set<number>();
  let inCodeFence = false;

  const headingPattern =
    /^\s*#{1,6}\s*(?:[*_]{1,2}\s*)?(?:第\s*([1-9一二三四五六七八九])\s*[章节部分]?|Chapter\s*([1-9])|([1-9一二三四五六七八九])(?:\s*[、.．:：)\-—]|\s+))/iu;
  const explicitChapterPattern =
    /^\s*(?:[*_]{1,2}\s*)?(?:第\s*([1-9一二三四五六七八九])\s*[章节部分]|Chapter\s*([1-9])(?:[:：\s.\-—]|$))/iu;
  const boldHeadingPattern =
    /^\s*[*_]{2}\s*([1-9一二三四五六七八九])\s*[、.．:：)\-—]\s*.+[*_]{2}\s*$/u;
  const plainTopLevelPattern =
    /^\s{0,2}(?:([一二三四五六七八九])\s*[、.．)]|([1-9])\s*[、.．)])\s*\S+/u;

  for (const line of normalizeText(output).split('\n')) {
    if (/^\s*```/.test(line)) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;

    const headingMatch = headingPattern.exec(line);
    if (headingMatch) {
      const chapter = parseChapterNumber(headingMatch[1] ?? headingMatch[2] ?? headingMatch[3]);
      if (chapter) headingChapters.add(chapter);
      continue;
    }

    const explicitMatch = explicitChapterPattern.exec(line);
    if (explicitMatch) {
      const chapter = parseChapterNumber(explicitMatch[1] ?? explicitMatch[2]);
      if (chapter) headingChapters.add(chapter);
      continue;
    }

    const boldMatch = boldHeadingPattern.exec(line);
    if (boldMatch) {
      const chapter = parseChapterNumber(boldMatch[1]);
      if (chapter) headingChapters.add(chapter);
      continue;
    }

    const plainMatch = plainTopLevelPattern.exec(line);
    if (plainMatch) {
      const chapter = parseChapterNumber(plainMatch[1] ?? plainMatch[2]);
      if (chapter) plainChapters.add(chapter);
    }
  }

  return headingChapters.size > 0 ? headingChapters : plainChapters;
}

export function validateFinalOutput(tier: TierId, output: string, input = ''): ValidationResult {
  const formatIssues: string[] = [];
  const coverageIssues: string[] = [];
  const missingElements: string[] = [];
  let presentChapters: number[] = [];
  let missingChapters: number[] = [];
  let missingSelfReview = false;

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
    const chapters = extractPublishChapterNumbers(output);
    presentChapters = [1, 2, 3, 4, 5, 6, 7, 8, 9].filter((num) => chapters.has(num));
    missingChapters = [1, 2, 3, 4, 5, 6, 7, 8, 9].filter((num) => !chapters.has(num));
    if (missingChapters.length > 0) {
      formatIssues.push(
        `Publish output is missing chapter(s): ${missingChapters.join(', ')}.`
      );
    }
    missingSelfReview = !/(方案自评|自评判定|方案评审|自我评估|自评总结|方案自检|自检结论|self[- ]?review|solution review)/iu.test(
      output
    );
    if (missingSelfReview) {
      formatIssues.push('Publish output is missing the solution self-review block.');
    }
  }
  const issues = [...formatIssues, ...coverageIssues];
  return {
    valid: issues.length === 0,
    issues,
    formatIssues,
    coverageIssues,
    missingElements,
    presentChapters,
    missingChapters,
    missingSelfReview
  };
}

export function canAppendRepair(validation: ValidationResult): boolean {
  if (!validation.formatIssues.length) return false;
  if (!validation.missingChapters.length && !validation.missingSelfReview) return false;
  const present = new Set(validation.presentChapters);
  for (let chapter = 1; chapter <= 6; chapter += 1) {
    if (!present.has(chapter)) return false;
  }
  const highestPresent = Math.max(...validation.presentChapters);
  return validation.missingChapters.every((chapter) => chapter > highestPresent);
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
