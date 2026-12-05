import {
  DEFAULT_SETTINGS,
  MAX_MEMORY_ENTRIES,
  MAX_REFERENCE_FILES,
  MAX_VERSIONS,
  SCENE_IDS
} from './constants';
import { createDefaultSession } from './session';
import type {
  FullSettings,
  MemoryEntry,
  PersistedSettings,
  PublicState,
  ReferenceFile,
  RunState,
  SceneId,
  SceneOverride,
  SessionState,
  TierId,
  VersionRecord
} from './types';

const SETTINGS_KEY = 'promptForgeSettings';
const API_KEY_KEY = 'promptForgeApiKey';
const SESSION_API_KEY_KEY = 'promptForgeSessionApiKey';
const SESSION_KEY = 'promptForgeSession';
const AUTHORIZED_ORIGIN_KEY = 'promptForgeAuthorizedOrigin';
const STAGE_CACHE_KEY = 'promptForgeStageCache';
const STAGE_CACHE_LIMIT = 20;

interface StageCacheEntry {
  createdAt: number;
  value: Record<string, unknown>;
}

function isStorageAvailable(): boolean {
  return typeof chrome !== 'undefined' && Boolean(chrome.storage?.local && chrome.storage?.session);
}

function sanitizeReferenceFiles(value: unknown): ReferenceFile[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (item): item is ReferenceFile =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as ReferenceFile).id === 'string' &&
        typeof (item as ReferenceFile).name === 'string' &&
        typeof (item as ReferenceFile).content === 'string'
    )
    .slice(0, MAX_REFERENCE_FILES)
    .map((file) => ({
      id: file.id,
      name: file.name.slice(0, 240),
      content: file.content,
      size: Number.isFinite(file.size) ? file.size : file.content.length,
      type: typeof file.type === 'string' ? file.type : 'text/plain',
      addedAt: Number.isFinite(file.addedAt) ? file.addedAt : Date.now()
    }));
}

function normalizeTier(value: unknown): TierId {
  if (value === 'advanced' || value === 'publish') return value;
  return 'standard';
}

function normalizeSceneId(value: unknown): SceneId | undefined {
  return typeof value === 'string' && (SCENE_IDS as readonly string[]).includes(value)
    ? (value as SceneId)
    : undefined;
}

function normalizeSceneOverride(value: unknown): SceneOverride {
  return normalizeSceneId(value) ?? 'auto';
}

function sanitizeRunState(value: unknown): RunState | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const run = value as Partial<RunState>;
  if (typeof run.id !== 'string' || !Array.isArray(run.stages)) return undefined;
  return {
    ...(run as RunState),
    tier: normalizeTier(run.tier),
    detectedScene: normalizeSceneId(run.detectedScene)
  };
}

function sanitizeSession(value: unknown): SessionState {
  const base = createDefaultSession();
  if (!value || typeof value !== 'object') return base;
  const candidate = value as Partial<SessionState>;
  return {
    ...base,
    baselineInput: typeof candidate.baselineInput === 'string' ? candidate.baselineInput : '',
    currentInput: typeof candidate.currentInput === 'string' ? candidate.currentInput : '',
    result: typeof candidate.result === 'string' ? candidate.result : '',
    resultDirty: Boolean(candidate.resultDirty),
    memoryEnabled: candidate.memoryEnabled !== false,
    memoryResetPending: candidate.memoryResetPending === true,
    memory: Array.isArray(candidate.memory)
      ? candidate.memory
          .slice(-MAX_MEMORY_ENTRIES)
          .filter((entry): entry is MemoryEntry => Boolean(entry) && typeof entry === 'object')
          .map((entry) => ({ ...entry, tier: normalizeTier(entry.tier) }))
      : [],
    references: sanitizeReferenceFiles(candidate.references),
    versions: Array.isArray(candidate.versions)
      ? candidate.versions
          .filter((item): item is VersionRecord => Boolean(item) && typeof item === 'object')
          .map((item) => ({ ...item, tier: normalizeTier(item.tier) }))
          .sort((left, right) => (right.createdAt ?? 0) - (left.createdAt ?? 0))
          .slice(0, MAX_VERSIONS)
      : [],
    sessionExtraInstruction:
      typeof candidate.sessionExtraInstruction === 'string' ? candidate.sessionExtraInstruction : '',
    sceneOverride: normalizeSceneOverride(candidate.sceneOverride),
    outputLanguageOverride:
      candidate.outputLanguageOverride === 'zh' || candidate.outputLanguageOverride === 'en'
        ? candidate.outputLanguageOverride
        : 'auto',
    lastRun: sanitizeRunState(candidate.lastRun)
  };
}

function mergeSettings(value: unknown): PersistedSettings {
  const candidate = value && typeof value === 'object' ? (value as Partial<PersistedSettings>) : {};
  const rawTokens = candidate.maxOutputTokens as Partial<Record<string, unknown>> | undefined;
  const validToken = (tier: TierId): number => {
    const raw = rawTokens?.[tier];
    return typeof raw === 'number' && Number.isFinite(raw) && raw >= 256
      ? Math.round(raw)
      : DEFAULT_SETTINGS.maxOutputTokens[tier];
  };
  const maxOutputTokens: Record<TierId, number> = {
    standard: validToken('standard'),
    advanced: validToken('advanced'),
    publish: validToken('publish')
  };
  return {
    ...DEFAULT_SETTINGS,
    ...candidate,
    maxOutputTokens,
    uiLanguage:
      candidate.uiLanguage === 'zh' || candidate.uiLanguage === 'en' ? candidate.uiLanguage : 'auto',
    outputLanguage:
      candidate.outputLanguage === 'zh' || candidate.outputLanguage === 'en'
        ? candidate.outputLanguage
        : 'auto',
    theme:
      candidate.theme === 'light' || candidate.theme === 'dark' ? candidate.theme : 'system',
    defaultTier: normalizeTier(candidate.defaultTier),
    temperature:
      candidate.temperature === null
        ? null
        : typeof candidate.temperature === 'number' && Number.isFinite(candidate.temperature)
          ? Math.max(0, Math.min(2, candidate.temperature))
          : DEFAULT_SETTINGS.temperature,
    stream: candidate.stream !== false,
    contextBudget:
      typeof candidate.contextBudget === 'number' && Number.isFinite(candidate.contextBudget)
        ? Math.max(1_000, Math.round(candidate.contextBudget))
        : DEFAULT_SETTINGS.contextBudget,
    requestTimeoutMs:
      typeof candidate.requestTimeoutMs === 'number' && Number.isFinite(candidate.requestTimeoutMs)
        ? Math.max(5_000, Math.round(candidate.requestTimeoutMs))
        : DEFAULT_SETTINGS.requestTimeoutMs,
    pipelineTimeoutMs:
      typeof candidate.pipelineTimeoutMs === 'number' && Number.isFinite(candidate.pipelineTimeoutMs)
        ? Math.max(30_000, Math.round(candidate.pipelineTimeoutMs))
        : DEFAULT_SETTINGS.pipelineTimeoutMs,
    globalExtraInstruction:
      typeof candidate.globalExtraInstruction === 'string' ? candidate.globalExtraInstruction : '',
    preserveLeadingCommand: candidate.preserveLeadingCommand !== false,
    multiCallConsent: candidate.multiCallConsent === true,
    rememberApiKey: candidate.rememberApiKey === true
  };
}

export async function getSettings(): Promise<PersistedSettings> {
  if (!isStorageAvailable()) return mergeSettings(undefined);
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  return mergeSettings(stored[SETTINGS_KEY]);
}

export async function saveSettings(settings: PersistedSettings): Promise<PersistedSettings> {
  const next = mergeSettings(settings);
  await chrome.storage.local.set({ [SETTINGS_KEY]: next });
  return next;
}

export async function getApiKey(settings?: PersistedSettings): Promise<string> {
  const effectiveSettings = settings ?? (await getSettings());
  if (!isStorageAvailable()) return '';
  if (effectiveSettings.rememberApiKey) {
    const stored = await chrome.storage.local.get(API_KEY_KEY);
    return typeof stored[API_KEY_KEY] === 'string' ? stored[API_KEY_KEY] : '';
  }
  const stored = await chrome.storage.session.get(SESSION_API_KEY_KEY);
  return typeof stored[SESSION_API_KEY_KEY] === 'string' ? stored[SESSION_API_KEY_KEY] : '';
}

export async function saveApiKey(apiKey: string, remember: boolean): Promise<void> {
  if (!isStorageAvailable()) return;
  if (remember) {
    await chrome.storage.local.set({ [API_KEY_KEY]: apiKey });
    await chrome.storage.session.remove(SESSION_API_KEY_KEY);
  } else {
    await chrome.storage.session.set({ [SESSION_API_KEY_KEY]: apiKey });
    await chrome.storage.local.remove(API_KEY_KEY);
  }
}

export async function getSession(): Promise<SessionState> {
  if (!isStorageAvailable()) return createDefaultSession();
  const stored = await chrome.storage.session.get(SESSION_KEY);
  return sanitizeSession(stored[SESSION_KEY]);
}

export async function saveSession(session: SessionState): Promise<SessionState> {
  const next = sanitizeSession(session);
  await chrome.storage.session.set({ [SESSION_KEY]: next });
  return next;
}

export async function clearSession(): Promise<void> {
  if (!isStorageAvailable()) return;
  await chrome.storage.session.remove([SESSION_KEY, STAGE_CACHE_KEY]);
}

function readStageCache(value: unknown): Record<string, StageCacheEntry> {
  return value && typeof value === 'object' ? { ...(value as Record<string, StageCacheEntry>) } : {};
}

export async function getStageCache(key: string): Promise<Record<string, unknown> | undefined> {
  if (!isStorageAvailable()) return undefined;
  const stored = await chrome.storage.session.get(STAGE_CACHE_KEY);
  const entry = readStageCache(stored[STAGE_CACHE_KEY])[key];
  return entry && typeof entry === 'object' ? entry.value : undefined;
}

export async function setStageCache(key: string, value: Record<string, unknown>): Promise<void> {
  if (!isStorageAvailable()) return;
  const stored = await chrome.storage.session.get(STAGE_CACHE_KEY);
  const cache = readStageCache(stored[STAGE_CACHE_KEY]);
  cache[key] = { createdAt: Date.now(), value };
  const trimmed = Object.entries(cache)
    .sort((left, right) => right[1].createdAt - left[1].createdAt)
    .slice(0, STAGE_CACHE_LIMIT);
  await chrome.storage.session.set({ [STAGE_CACHE_KEY]: Object.fromEntries(trimmed) });
}

export async function recoverStaleRun(hasActiveRun: boolean): Promise<void> {
  if (!isStorageAvailable() || hasActiveRun) return;
  const session = await getSession();
  const run = session.lastRun;
  if (run?.status !== 'running') return;
  session.lastRun = {
    ...run,
    status: 'failed',
    error: 'The run was interrupted when the extension restarted.',
    currentStageId: undefined,
    updatedAt: Date.now()
  };
  await saveSession(session);
}

export async function clearApiKey(): Promise<void> {
  if (!isStorageAvailable()) return;
  await Promise.all([
    chrome.storage.local.remove(API_KEY_KEY),
    chrome.storage.session.remove(SESSION_API_KEY_KEY)
  ]);
}

export async function getAuthorizedOrigin(): Promise<string | undefined> {
  if (!isStorageAvailable()) return undefined;
  const stored = await chrome.storage.local.get(AUTHORIZED_ORIGIN_KEY);
  return typeof stored[AUTHORIZED_ORIGIN_KEY] === 'string'
    ? stored[AUTHORIZED_ORIGIN_KEY]
    : undefined;
}

export async function setAuthorizedOrigin(origin: string | undefined): Promise<void> {
  if (!isStorageAvailable()) return;
  if (origin) {
    await chrome.storage.local.set({ [AUTHORIZED_ORIGIN_KEY]: origin });
  } else {
    await chrome.storage.local.remove(AUTHORIZED_ORIGIN_KEY);
  }
}

export async function getPublicState(): Promise<PublicState> {
  if (!isStorageAvailable()) {
    return {
      session: createDefaultSession(),
      settings: mergeSettings(undefined),
      hasApiKey: false,
      running: false
    };
  }

  const [local, sessionStore] = await Promise.all([
    chrome.storage.local.get([SETTINGS_KEY, API_KEY_KEY, AUTHORIZED_ORIGIN_KEY]),
    chrome.storage.session.get([SESSION_KEY, SESSION_API_KEY_KEY])
  ]);
  const settings = mergeSettings(local[SETTINGS_KEY]);
  const apiKey = settings.rememberApiKey
    ? local[API_KEY_KEY]
    : sessionStore[SESSION_API_KEY_KEY];
  const session = sanitizeSession(sessionStore[SESSION_KEY]);
  return {
    session,
    settings,
    hasApiKey: typeof apiKey === 'string' && Boolean(apiKey),
    authorizedOrigin:
      typeof local[AUTHORIZED_ORIGIN_KEY] === 'string'
        ? local[AUTHORIZED_ORIGIN_KEY]
        : undefined,
    running: session.lastRun?.status === 'running'
  };
}

export type StoredSettings = FullSettings;

export { createDefaultSession } from './session';
