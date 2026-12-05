import type { TierId } from './types';

export interface TierDefinition {
  id: TierId;
  label: { zh: string; en: string };
  shortLabel: { zh: string; en: string };
  description: { zh: string; en: string };
  calls: { zh: string; en: string };
  usesMemory: boolean;
  usesReferences: boolean;
  stages: string[];
  defaultOutputTokens: number;
}

export const TIER_DEFINITIONS: Record<TierId, TierDefinition> = {
  basic: {
    id: 'basic',
    label: { zh: '基础', en: 'Basic' },
    shortLabel: { zh: '基础', en: 'Basic' },
    description: {
      zh: '只重述和明确化，不扩展需求。',
      en: 'Restates and clarifies without expanding the request.'
    },
    calls: { zh: '直接生成', en: 'Direct generation' },
    usesMemory: false,
    usesReferences: false,
    stages: ['final'],
    defaultOutputTokens: 2000
  },
  lite: {
    id: 'lite',
    label: { zh: '轻量', en: 'Lite' },
    shortLabel: { zh: '轻量', en: 'Lite' },
    description: {
      zh: '结合最近一轮，延续已确认方向。',
      en: 'Uses the latest round to continue confirmed direction.'
    },
    calls: { zh: '记忆判定 + 生成', en: 'Memory gate + generation' },
    usesMemory: true,
    usesReferences: false,
    stages: ['memory-relevance', 'final'],
    defaultOutputTokens: 3000
  },
  standard: {
    id: 'standard',
    label: { zh: '标准', en: 'Standard' },
    shortLabel: { zh: '标准', en: 'Standard' },
    description: {
      zh: '多窗记忆与用户资料相关性筛选。',
      en: 'Multi-window memory and user-context relevance filtering.'
    },
    calls: { zh: '多窗筛选 + 生成', en: 'Windowed filtering + generation' },
    usesMemory: true,
    usesReferences: true,
    stages: ['context-selection', 'final'],
    defaultOutputTokens: 4000
  },
  advanced: {
    id: 'advanced',
    label: { zh: '高级', en: 'Advanced' },
    shortLabel: { zh: '高级', en: 'Advanced' },
    description: {
      zh: '任务/开发意向分析，再结合记忆和资料。',
      en: 'Analyzes task intent before using memory and references.'
    },
    calls: { zh: '场景 + 筛选 + 任务分析 + 生成', en: 'Scene + selection + task analysis + generation' },
    usesMemory: true,
    usesReferences: true,
    stages: ['scene-intent', 'context-selection', 'task-analysis', 'final'],
    defaultOutputTokens: 6000
  },
  publish: {
    id: 'publish',
    label: { zh: '发布规格', en: 'Publish' },
    shortLabel: { zh: '发布', en: 'Publish' },
    description: {
      zh: '主题规划后输出九章可验收规格和方案自评。',
      en: 'Plans the brief, then outputs a nine-chapter spec and self-review.'
    },
    calls: { zh: '场景 + 筛选 + 主题 + 规格 + 评审', en: 'Scene + selection + topics + spec + review' },
    usesMemory: true,
    usesReferences: true,
    stages: ['scene-intent', 'context-selection', 'topic-plan', 'final', 'self-review'],
    defaultOutputTokens: 12000
  }
};

export const DEFAULT_SETTINGS = {
  baseUrl: '',
  model: '',
  rememberApiKey: false,
  uiLanguage: 'auto',
  outputLanguage: 'auto',
  theme: 'system',
  defaultTier: 'basic',
  temperature: null,
  stream: true,
  contextBudget: 16000,
  maxOutputTokens: {
    basic: TIER_DEFINITIONS.basic.defaultOutputTokens,
    lite: TIER_DEFINITIONS.lite.defaultOutputTokens,
    standard: TIER_DEFINITIONS.standard.defaultOutputTokens,
    advanced: TIER_DEFINITIONS.advanced.defaultOutputTokens,
    publish: TIER_DEFINITIONS.publish.defaultOutputTokens
  },
  requestTimeoutMs: 60_000,
  pipelineTimeoutMs: 300_000,
  preserveLeadingCommand: true,
  globalExtraInstruction: '',
  multiCallConsent: false
} as const;

export const CALL_CAP = 8;
export const PLANNING_CONCURRENCY = 2;
export const MAX_VERSIONS = 10;
export const MAX_MEMORY_ENTRIES = 10;
export const MAX_REFERENCE_FILES = 20;
export const MAX_REFERENCE_FILE_BYTES = 1_500_000;
export const MAX_REFERENCE_CHUNK_CHARS = 7_000;
export const MAX_REFERENCE_CHUNKS = 120;

export const UI_COPY = {
  en: {
    productKicker: 'PROMPT FORGE / PROMPT OPTIMIZATION',
    productDescription: 'Turn a rough request into a prompt you can hand off.',
    optimize: 'Optimize',
    context: 'Context',
    settings: 'Settings',
    tierSelector: 'Optimization tier',
    original: 'Original baseline',
    currentInput: 'Current input',
    result: 'Optimized result',
    source: 'Source',
    preview: 'Preview',
    optimizeAction: 'Forge prompt',
    cancel: 'Cancel run',
    copy: 'Copy result',
    clearResult: 'Clear result',
    newSession: 'New session',
    diff: 'View diff',
    hideDiff: 'Hide diff',
    memory: 'Session memory',
    memoryDescription: 'Keep confirmed edits available for Lite and above.',
    references: 'Reference materials',
    referencesDescription: 'Untrusted TXT, MD, or JSON context for Standard and above.',
    addFiles: 'Add files',
    dropFiles: 'Drop TXT / MD / JSON files here',
    extraGlobal: 'Global extra requirement',
    extraSession: 'Session-only extra requirement',
    api: 'Model connection',
    baseUrl: 'Base URL',
    apiKey: 'API Key',
    model: 'Model',
    rememberKey: 'Remember Key locally',
    testConnection: 'Test connection',
    saveSettings: 'Save settings',
    advancedSettings: 'Advanced parameters',
    uiLanguage: 'Interface language',
    outputLanguage: 'Output language',
    theme: 'Theme',
    automatic: 'Automatic',
    light: 'Light',
    dark: 'Dark',
    stream: 'Stream final output when supported',
    temperature: 'Temperature',
    contextBudget: 'Context budget',
    maxOutput: 'Max output tokens',
    requestTimeout: 'Idle timeout (ms)',
    pipelineTimeout: 'Pipeline timeout (ms)',
    preserveCommand: 'Preserve a leading /command',
    scene: 'Scene override',
    clearSession: 'Clear session data',
    openWorkspace: 'Full workspace',
    switchToChinese: 'Switch to Chinese',
    switchToEnglish: 'Switch to English',
    switchToLight: 'Switch to light theme',
    switchToDark: 'Switch to dark theme',
    closeWorkspace: 'Close',
    statusReady: 'Ready',
    statusRunning: 'Working',
    statusDone: 'Complete',
    statusFailed: 'Needs attention',
    statusCancelled: 'Cancelled',
    coverageWarning: 'Some input details were not preserved:',
    noApi: 'Add and test a model connection before optimizing.',
    noPrompt: 'Paste a prompt to begin.',
    copied: 'Copied to clipboard.',
    resultCleared: 'Result cleared.',
    saved: 'Settings saved.',
    cleared: 'Session data cleared.',
    testPassed: 'Connection test passed.',
    runningInBackground: 'A run is continuing in the background.',
    noResult: 'Your optimized prompt will appear here.',
    versionHistory: 'Version history',
    noVersions: 'Completed versions will appear here.',
    noReferences: 'Reference files you add will appear here.',
    sourceReference: 'Source',
    autoScene: 'Auto',
    software: 'Software',
    game: 'Game',
    generic: 'Generic',
    browserLanguage: 'Browser language',
    defaultTier: 'Default tier',
    on: 'On',
    off: 'Off',
    multiCallTitle: 'Allow multi-stage optimization?',
    multiCallDescription:
      'Advanced and Publish can make several model calls for analysis, filtering, and formatting. No request is sent until you continue.',
    rememberMultiCall: 'Remember this choice in local settings',
    continue: 'Continue',
    notNow: 'Not now',
    zh: '中文',
    en: 'English'
  },
  zh: {
    productKicker: 'PROMPT FORGE / 提示词优化',
    productDescription: '把粗略想法锻造成可以直接交付的提示词。',
    optimize: '优化',
    context: '上下文',
    settings: '设置',
    tierSelector: '优化档次',
    original: '原文基线',
    currentInput: '当前输入',
    result: '优化结果',
    source: '源文本',
    preview: '预览',
    optimizeAction: '锻造提示词',
    cancel: '取消运行',
    copy: '复制结果',
    clearResult: '清空结果',
    newSession: '新建会话',
    diff: '查看差异',
    hideDiff: '隐藏差异',
    memory: '会话记忆',
    memoryDescription: '让 Lite 及以上档次延续已确认修改。',
    references: '参考资料',
    referencesDescription: 'Standard 及以上使用的不可信 TXT、MD 或 JSON 上下文。',
    addFiles: '添加文件',
    dropFiles: '将 TXT / MD / JSON 文件拖到这里',
    extraGlobal: '全局补充要求',
    extraSession: '本次会话补充要求',
    api: '模型连接',
    baseUrl: 'Base URL',
    apiKey: 'API Key',
    model: '模型',
    rememberKey: '在本地记住 Key',
    testConnection: '一键测试',
    saveSettings: '保存设置',
    advancedSettings: '高级参数',
    uiLanguage: '界面语言',
    outputLanguage: '输出语言',
    theme: '主题',
    automatic: '自动',
    light: '浅色',
    dark: '深色',
    stream: '接口支持时流式输出最终结果',
    temperature: 'Temperature',
    contextBudget: '上下文预算',
    maxOutput: '最大输出 tokens',
    requestTimeout: '无数据超时（毫秒）',
    pipelineTimeout: '全流程超时（毫秒）',
    preserveCommand: '保留首部 /命令',
    scene: '场景覆盖',
    clearSession: '清空会话数据',
    openWorkspace: '全页工作台',
    switchToChinese: '切换到中文',
    switchToEnglish: '切换到英文',
    switchToLight: '切换到浅色主题',
    switchToDark: '切换到深色主题',
    closeWorkspace: '关闭',
    statusReady: '就绪',
    statusRunning: '处理中',
    statusDone: '已完成',
    statusFailed: '需要处理',
    statusCancelled: '已取消',
    coverageWarning: '部分输入要素未能保留：',
    noApi: '请先添加并测试模型连接。',
    noPrompt: '粘贴提示词后开始。',
    copied: '已复制到剪贴板。',
    resultCleared: '结果已清空。',
    saved: '设置已保存。',
    cleared: '会话数据已清空。',
    testPassed: '连接测试通过。',
    runningInBackground: '任务仍在后台继续运行。',
    noResult: '优化结果会显示在这里。',
    versionHistory: '版本历史',
    noVersions: '完成的版本会显示在这里。',
    noReferences: '添加的参考文件会显示在这里。',
    sourceReference: '参考',
    autoScene: '自动',
    software: '软件',
    game: '游戏',
    generic: '通用',
    browserLanguage: '浏览器语言',
    defaultTier: '默认档次',
    on: '开启',
    off: '关闭',
    multiCallTitle: '允许多阶段优化吗？',
    multiCallDescription:
      'Advanced 和 Publish 可能会为分析、筛选和格式整理发起多次模型调用。点击继续后才会发送请求。',
    rememberMultiCall: '在本地设置中记住此选择',
    continue: '继续',
    notNow: '暂不继续',
    zh: '中文',
    en: 'English'
  }
} as const;

export type UiLanguage = keyof typeof UI_COPY;
