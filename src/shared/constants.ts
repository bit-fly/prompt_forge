import type { SceneId, TierId } from './types';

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

export interface SceneDefinition {
  id: SceneId;
  label: { zh: string; en: string };
  guidance: string;
  publishChapters: {
    zh: readonly [string, string, string, string, string, string, string, string, string];
    en: readonly [string, string, string, string, string, string, string, string, string];
  };
}

export const TIER_DEFINITIONS: Record<TierId, TierDefinition> = {
  standard: {
    id: 'standard',
    label: { zh: '标准', en: 'Standard' },
    shortLabel: { zh: '标准', en: 'Standard' },
    description: {
      zh: '极速清晰化与紧凑结构整理，本地识别场景，小上下文直通。',
      en: 'Fast clarification and compact structure with local scene detection and small-context passthrough.'
    },
    calls: { zh: '通常 1 次直出（大上下文 2 次）', en: 'Usually 1 call (2 for large context)' },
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
      zh: '按 9 类场景输出高可执行专业提示词骨架，复杂输入自动补充约束分析。',
      en: 'Outputs a scene-aware structured execution prompt with on-demand constraint analysis.'
    },
    calls: { zh: '场景 + 按需约束分析 + 生成', en: 'Scene + on-demand analysis + generation' },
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
      zh: '按场景一次性输出九章可验收规格与内置方案自评，尾部缺失自动续写补全。',
      en: 'Outputs a scene-adapted nine-chapter specification with built-in self-review and tail-continuation repair.'
    },
    calls: { zh: '场景 + 规格直出（1–2 次）', en: 'Scene + direct spec (1–2 calls)' },
    usesMemory: true,
    usesReferences: true,
    stages: ['scene-intent', 'context-selection', 'final'],
    defaultOutputTokens: 8192
  }
};

export const SCENE_IDS: readonly SceneId[] = [
  'software',
  'video',
  'product',
  'writing',
  'analysis',
  'marketing',
  'learning',
  'game',
  'generic'
] as const;

export const SCENE_DEFINITIONS: Record<SceneId, SceneDefinition> = {
  software: {
    id: 'software',
    label: { zh: '软件开发', en: 'Software' },
    guidance:
      'Focus on interfaces, data contracts, state boundaries, error handling, security, performance, and verifiable engineering acceptance criteria.',
    publishChapters: {
      zh: [
        '目标与角色',
        '范围与边界',
        '技术约束与架构',
        '核心功能需求',
        '数据与状态设计',
        '交互与接口规范',
        '受控扩展方向',
        '交付与限制条件',
        '可测试验收清单'
      ],
      en: [
        'Goal and Roles',
        'Scope and Boundaries',
        'Technical Constraints and Architecture',
        'Core Functional Requirements',
        'Data and State Design',
        'Interaction and Interface Contract',
        'Bounded Extension Directions',
        'Delivery and Limitations',
        'Testable Acceptance Checklist'
      ]
    }
  },
  video: {
    id: 'video',
    label: { zh: '代码视频', en: 'Code Video' },
    guidance:
      'Focus on video format specs (resolution, aspect ratio, FPS, duration), programmatic rendering stack (e.g. Remotion, HyperFrames, Manim, Motion Canvas, HTML/GSAP, FFmpeg), scene-by-scene storyboard and timeline beats, motion choreography and transitions, typography/palette/safe zones, audio/voiceover/caption sync, and deterministic frame-accurate export.',
    publishChapters: {
      zh: [
        '视频目标与目标观众',
        '成片规格与内容边界',
        '渲染技术栈与确定性约束',
        '分镜脚本与时间轴编排',
        '视觉资产、字幕与音频设计',
        '动效节奏、转场与镜头语言',
        '受控模板化与扩展方向',
        '渲染输出、性能与限制条件',
        '逐帧与成片可验收清单'
      ],
      en: [
        'Video Goal and Target Audience',
        'Output Specs and Content Boundaries',
        'Rendering Stack and Determinism Constraints',
        'Storyboard and Timeline Choreography',
        'Visual Assets, Captions, and Audio Design',
        'Motion Pacing, Transitions, and Camera Work',
        'Bounded Templating and Extension Paths',
        'Export Pipeline, Performance, and Limits',
        'Frame-Accurate Acceptance Checklist'
      ]
    }
  },
  product: {
    id: 'product',
    label: { zh: '产品 / PRD', en: 'Product / PRD' },
    guidance:
      'Focus on user personas, core jobs-to-be-done, user journeys, prioritization (MVP vs later), edge states, success metrics, and rollout constraints.',
    publishChapters: {
      zh: [
        '产品目标与目标用户',
        '需求范围与不做项',
        '业务规则与合规约束',
        '核心流程与功能规格',
        '信息架构与数据指标',
        '页面交互与状态反馈',
        '后续迭代与扩展方向',
        '发布节奏与已知限制',
        '上线验收标准'
      ],
      en: [
        'Product Goal and Target Users',
        'Scope and Non-Goals',
        'Business Rules and Constraints',
        'Core Flows and Feature Specs',
        'Information Architecture and Metrics',
        'UX Flows and UI States',
        'Phased Iteration Directions',
        'Rollout Plan and Limitations',
        'Launch Acceptance Criteria'
      ]
    }
  },
  writing: {
    id: 'writing',
    label: { zh: '写作 / 文案', en: 'Writing / Copy' },
    guidance:
      'Focus on audience, thesis/angle, tone and voice, narrative structure, factual accuracy, style taboos, length targets, and editorial quality criteria.',
    publishChapters: {
      zh: [
        '创作目标与读者画像',
        '主题范围与内容禁区',
        '文风语气与表达规范',
        '核心论点与结构大纲',
        '素材依据与案例要求',
        '排版节奏与呈现形式',
        '多版本适配与延展方向',
        '字数篇幅与交付限制',
        '成稿审校验收清单'
      ],
      en: [
        'Objective and Target Audience',
        'Topic Scope and Guardrails',
        'Tone, Voice, and Style Guide',
        'Core Thesis and Narrative Outline',
        'Evidence, Sources, and Examples',
        'Formatting and Presentation',
        'Adaptation and Repurposing Options',
        'Length, Format, and Delivery Limits',
        'Editorial Quality Checklist'
      ]
    }
  },
  analysis: {
    id: 'analysis',
    label: { zh: '研究 / 分析', en: 'Research / Analysis' },
    guidance:
      'Focus on research questions, definitions and metrics, methodology, evidence standards, assumptions, comparison dimensions, bias/risk checks, and decision-ready outputs.',
    publishChapters: {
      zh: [
        '分析目标与核心问题',
        '研究范围与口径边界',
        '分析方法与数据约束',
        '核心维度与指标拆解',
        '数据来源与证据要求',
        '报告结构与可视化呈现',
        '延伸假设与深化方向',
        '时效局限与风险声明',
        '结论可验证验收清单'
      ],
      en: [
        'Objective and Key Questions',
        'Scope and Metric Definitions',
        'Methodology and Data Constraints',
        'Core Dimensions and Breakdown',
        'Data Sources and Evidence Rules',
        'Report Structure and Visuals',
        'Follow-up Hypotheses and Deep Dives',
        'Limitations and Risk Caveats',
        'Verification and Decision Checklist'
      ]
    }
  },
  marketing: {
    id: 'marketing',
    label: { zh: '运营 / 营销', en: 'Marketing / Ops' },
    guidance:
      'Focus on campaign objective, target segment, value proposition, channel rules, conversion funnel, CTA mechanics, compliance guardrails, and measurable KPIs.',
    publishChapters: {
      zh: [
        '活动目标与受众分层',
        '投放范围与合规红线',
        '渠道约束与品牌规范',
        '核心卖点与转化路径',
        '素材内容与激励设计',
        '触达节奏与互动机制',
        '复盘优化与扩量方向',
        '预算排期与执行限制',
        '效果核验与 KPI 清单'
      ],
      en: [
        'Campaign Goal and Audience Segments',
        'Scope and Compliance Guardrails',
        'Channel Constraints and Brand Rules',
        'Value Proposition and Funnel',
        'Creative Assets and Incentives',
        'Touchpoints and Engagement Mechanics',
        'Optimization and Scaling Directions',
        'Budget, Timeline, and Operational Limits',
        'KPI and Launch Readiness Checklist'
      ]
    }
  },
  learning: {
    id: 'learning',
    label: { zh: '教学 / 学习', en: 'Learning / Teaching' },
    guidance:
      'Focus on learner level, prerequisites, clear learning objectives, progressive scaffolding, concrete examples, common misconceptions, exercises, and mastery checks.',
    publishChapters: {
      zh: [
        '学习目标与受众基础',
        '知识范围与先修边界',
        '教学策略与难度约束',
        '核心知识点与渐进路径',
        '示例拆解与易错辨析',
        '互动练习与反馈机制',
        '进阶拓展与实践方向',
        '课时节奏与材料限制',
        '掌握度检验清单'
      ],
      en: [
        'Learning Goals and Learner Profile',
        'Topic Scope and Prerequisites',
        'Pedagogy and Difficulty Constraints',
        'Core Concepts and Progression',
        'Worked Examples and Misconceptions',
        'Exercises and Feedback Loop',
        'Further Reading and Practice Paths',
        'Pacing and Material Constraints',
        'Mastery Assessment Checklist'
      ]
    }
  },
  game: {
    id: 'game',
    label: { zh: '游戏策划', en: 'Game Design' },
    guidance:
      'Focus on core gameplay loop, player fantasy, rules and mechanics, progression and numerical balance, level/content pacing, controls/UI feedback, and playtest verification.',
    publishChapters: {
      zh: [
        '设计目标与玩家体验',
        '玩法范围与系统边界',
        '引擎性能与规则约束',
        '核心循环与机制规格',
        '数值体系与内容设计',
        '操控手感与界面反馈',
        '受控扩展与长线方向',
        '原型范围与实现限制',
        '可试玩验收清单'
      ],
      en: [
        'Design Goal and Player Fantasy',
        'Gameplay Scope and Boundaries',
        'Engine, Performance, and Rule Constraints',
        'Core Loop and Mechanics',
        'Progression, Economy, and Content',
        'Controls, Game Feel, and UI Feedback',
        'Bounded Live-Ops and Expansion Paths',
        'Prototype Delivery and Limitations',
        'Playtest Acceptance Checklist'
      ]
    }
  },
  generic: {
    id: 'generic',
    label: { zh: '通用', en: 'Generic' },
    guidance:
      'Use clear, domain-neutral structure with explicit objectives, boundaries, constraints, deliverables, and verifiable completion criteria without forcing software architecture.',
    publishChapters: {
      zh: [
        '目标与角色',
        '范围与边界',
        '核心约束与前提条件',
        '关键任务与执行要求',
        '内容与信息规范',
        '交互与呈现方式',
        '受控扩展方向',
        '交付要求与限制条件',
        '可验证验收清单'
      ],
      en: [
        'Goal and Roles',
        'Scope and Boundaries',
        'Constraints and Prerequisites',
        'Core Requirements',
        'Content and Data Guidelines',
        'Interaction and Presentation',
        'Bounded Extension Directions',
        'Delivery and Limitations',
        'Verifiable Acceptance Checklist'
      ]
    }
  }
};

export const DEFAULT_SETTINGS = {
  baseUrl: '',
  model: '',
  rememberApiKey: false,
  uiLanguage: 'auto',
  outputLanguage: 'auto',
  theme: 'system',
  defaultTier: 'standard',
  temperature: null,
  stream: true,
  contextBudget: 16000,
  maxOutputTokens: {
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

export const CALL_CAP = 6;
export const PLANNING_CONCURRENCY = 2;
export const PLANNING_MAX_OUTPUT_TOKENS = 800;
export const MAX_MEMORY_OUTPUT_CHARS = 1_200;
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
    clearInput: 'Clear input',
    clearInputHint: 'Clear input and current result for a new prompt (keeps history and context)',
    clearResult: 'Clear result',
    newSession: 'New session',
    diff: 'View diff',
    hideDiff: 'Hide diff',
    memory: 'Session memory',
    memoryDescription: 'Keep confirmed edits available across optimization rounds.',
    references: 'Reference materials',
    referencesDescription: 'Untrusted TXT, MD, or JSON context used across all tiers.',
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
    phasePlanning: 'Planning context',
    phaseWaiting: 'Waiting for first token',
    phaseThinking: 'Model thinking',
    phaseStreaming: 'Streaming output',
    phaseRepairing: 'Repairing format',
    detectedScenePrefix: 'Scene',
    receivedCharsSuffix: 'chars',
    stageSkipped: 'local',
    stageCached: 'cached',
    inputFromBaseline: 'Next run uses original baseline',
    inputFromEditedResult: 'Next run iterates on edited result',
    coverageWarning: 'Some input details were not preserved:',
    noApi: 'Add and test a model connection before optimizing.',
    noPrompt: 'Paste a prompt to begin.',
    copied: 'Copied to clipboard.',
    inputCleared: 'Cleared for a new prompt.',
    resultCleared: 'Result cleared.',
    saved: 'Settings saved.',
    cleared: 'Session data cleared.',
    testPassed: 'Connection test passed.',
    runningInBackground: 'A run is continuing in the background.',
    noResult: 'Your optimized prompt will appear here.',
    versionHistory: 'Prompt history',
    noVersions: 'Completed prompt records will appear here.',
    currentVersion: 'Current',
    currentVersionEdited: 'Current (edited)',
    restoreVersion: 'Restore',
    deleteVersion: 'Delete',
    noReferences: 'Reference files you add will appear here.',
    sourceReference: 'Source',
    autoScene: 'Auto',
    software: 'Software',
    video: 'Code Video',
    product: 'Product / PRD',
    writing: 'Writing / Copy',
    analysis: 'Research / Analysis',
    marketing: 'Marketing / Ops',
    learning: 'Learning / Teaching',
    game: 'Game Design',
    generic: 'Generic',
    browserLanguage: 'Browser language',
    defaultTier: 'Default tier',
    on: 'On',
    off: 'Off',
    multiCallTitle: 'Allow multi-stage optimization?',
    multiCallDescription:
      'Advanced and Publish may make an extra model call when scene or context planning is needed. No request is sent until you continue.',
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
    clearInput: '清空输入',
    clearInputHint: '清空当前输入与结果，准备输入新提示词（保留提示词记录与上下文）',
    clearResult: '清空结果',
    newSession: '新建会话',
    diff: '查看差异',
    hideDiff: '隐藏差异',
    memory: '会话记忆',
    memoryDescription: '在后续优化中延续已确认的修改方向。',
    references: '参考资料',
    referencesDescription: '所有档次按需使用的不可信 TXT、MD 或 JSON 上下文。',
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
    phasePlanning: '正在分析上下文',
    phaseWaiting: '等待模型首字响应',
    phaseThinking: '模型思考中',
    phaseStreaming: '正在流式生成',
    phaseRepairing: '正在修复输出格式',
    detectedScenePrefix: '场景',
    receivedCharsSuffix: '字',
    stageSkipped: '直通/本地',
    stageCached: '命中缓存',
    inputFromBaseline: '下次优化将基于原文基线',
    inputFromEditedResult: '下次优化将基于已编辑结果继续迭代',
    coverageWarning: '部分输入要素未能保留：',
    noApi: '请先添加并测试模型连接。',
    noPrompt: '粘贴提示词后开始。',
    copied: '已复制到剪贴板。',
    inputCleared: '已清空，可直接输入新提示词。',
    resultCleared: '结果已清空。',
    saved: '设置已保存。',
    cleared: '会话数据已清空。',
    testPassed: '连接测试通过。',
    runningInBackground: '任务仍在后台继续运行。',
    noResult: '优化结果会显示在这里。',
    versionHistory: '提示词记录',
    noVersions: '已生成的提示词记录会显示在这里。',
    currentVersion: '当前记录',
    currentVersionEdited: '当前记录（已编辑）',
    restoreVersion: '恢复',
    deleteVersion: '删除',
    noReferences: '添加的参考文件会显示在这里。',
    sourceReference: '参考',
    autoScene: '自动',
    software: '软件开发',
    video: '代码视频',
    product: '产品 / PRD',
    writing: '写作 / 文案',
    analysis: '研究 / 分析',
    marketing: '运营 / 营销',
    learning: '教学 / 学习',
    game: '游戏策划',
    generic: '通用',
    browserLanguage: '浏览器语言',
    defaultTier: '默认档次',
    on: '开启',
    off: '关闭',
    multiCallTitle: '允许多阶段优化吗？',
    multiCallDescription:
      '高级和发布规格在需要场景或上下文规划时可能发起额外模型调用。点击继续后才会发送请求。',
    rememberMultiCall: '在本地设置中记住此选择',
    continue: '继续',
    notNow: '暂不继续',
    zh: '中文',
    en: 'English'
  }
} as const;

export type UiLanguage = keyof typeof UI_COPY;
