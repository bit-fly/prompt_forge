export type TierId = 'standard' | 'advanced' | 'publish';
export type LanguageOverride = 'auto' | 'zh' | 'en';
export type ThemeMode = 'system' | 'light' | 'dark';
export type SceneId =
  | 'software'
  | 'video'
  | 'product'
  | 'writing'
  | 'analysis'
  | 'marketing'
  | 'learning'
  | 'game'
  | 'generic';
export type SceneOverride = 'auto' | SceneId;
export type RunStatus = 'idle' | 'running' | 'succeeded' | 'failed' | 'cancelled';
export type RunPhase = 'planning' | 'waiting' | 'thinking' | 'streaming' | 'repairing';
export type StageStatus = 'pending' | 'running' | 'done' | 'skipped' | 'failed';

export interface ReferenceFile {
  id: string;
  name: string;
  content: string;
  size: number;
  type: string;
  addedAt: number;
}

export interface ReferenceChunk {
  id: string;
  fileId: string;
  fileName: string;
  headingPath: string[];
  content: string;
  score: number;
}

export interface MemoryEntry {
  id: string;
  tier: TierId;
  input: string;
  output: string;
  editDirection?: string;
  createdAt: number;
}

export interface VersionRecord {
  id: string;
  baseline: string;
  input: string;
  result: string;
  tier: TierId;
  createdAt: number;
}

export interface SessionState {
  baselineInput: string;
  currentInput: string;
  result: string;
  resultDirty: boolean;
  memoryEnabled: boolean;
  memoryResetPending: boolean;
  memory: MemoryEntry[];
  references: ReferenceFile[];
  versions: VersionRecord[];
  sessionExtraInstruction: string;
  sceneOverride: SceneOverride;
  outputLanguageOverride: LanguageOverride;
  lastRun?: RunState;
}

export interface PersistedSettings {
  baseUrl: string;
  model: string;
  rememberApiKey: boolean;
  uiLanguage: LanguageOverride;
  outputLanguage: LanguageOverride;
  theme: ThemeMode;
  defaultTier: TierId;
  temperature: number | null;
  stream: boolean;
  contextBudget: number;
  maxOutputTokens: Record<TierId, number>;
  requestTimeoutMs: number;
  pipelineTimeoutMs: number;
  preserveLeadingCommand: boolean;
  globalExtraInstruction: string;
  multiCallConsent: boolean;
}

export interface FullSettings extends PersistedSettings {
  apiKey: string;
}

export interface StageState {
  id: string;
  label: string;
  status: StageStatus;
  startedAt?: number;
  elapsedMs?: number;
  cached?: boolean;
}

export interface RunState {
  id: string;
  status: RunStatus;
  phase?: RunPhase;
  tier: TierId;
  stages: StageState[];
  currentStageId?: string;
  startedAt: number;
  updatedAt: number;
  lastActivityAt?: number;
  receivedChars?: number;
  callCount: number;
  callCap: number;
  detectedLanguage: 'zh' | 'en';
  detectedScene?: SceneId;
  output?: string;
  error?: string;
  warning?: string;
}

export interface PublicState {
  session: SessionState;
  settings: PersistedSettings;
  hasApiKey: boolean;
  authorizedOrigin?: string;
  running: boolean;
}
