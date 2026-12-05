import './styles.css';
import {
  CALL_CAP,
  DEFAULT_SETTINGS,
  MAX_REFERENCE_FILE_BYTES,
  MAX_VERSIONS,
  SCENE_DEFINITIONS,
  SCENE_IDS,
  TIER_DEFINITIONS,
  UI_COPY,
  type UiLanguage
} from '../shared/constants';
import { hostPermissionPattern, validateBaseUrl } from '../shared/api-config';
import type { ClientMessage, MessageResponse, ServerMessage } from '../shared/protocol';
import { createDefaultSession } from '../shared/session';
import { getPublicState } from '../shared/storage';
import type {
  FullSettings,
  PersistedSettings,
  PublicState,
  ReferenceFile,
  RunState,
  SceneId,
  SessionState,
  TierId,
} from '../shared/types';

type Surface = 'popup' | 'workspace';
type ViewId = 'optimize' | 'context' | 'settings';
type ResultMode = 'preview' | 'source';
type CopyKey = keyof typeof UI_COPY.en;
type MultiCallConsent = { approved: boolean; remember: boolean };
type MarkdownRenderer = (markdown: string) => string;
type DiffModule = typeof import('../shared/diff');
const EDITOR_MIN_LINES = 3;
const EDITOR_MAX_LINES = 8;
const RESULT_HEADING_HEIGHT = 60;

function cloneDefaultSettings(): PersistedSettings {
  return {
    ...DEFAULT_SETTINGS,
    maxOutputTokens: { ...DEFAULT_SETTINGS.maxOutputTokens }
  };
}

function initialState(): PublicState {
  return {
    session: createDefaultSession(),
    settings: cloneDefaultSettings(),
    hasApiKey: false,
    running: false
  };
}

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing UI element: ${id}`);
  return element as T;
}

function setHidden(element: HTMLElement, hidden: boolean): void {
  element.hidden = hidden;
}

function formatBytes(bytes: number): string {
  if (bytes < 1_024) return `${bytes} B`;
  if (bytes < 1_024 * 1_024) return `${(bytes / 1_024).toFixed(1)} KB`;
  return `${(bytes / (1_024 * 1_024)).toFixed(1)} MB`;
}

function formatElapsed(startedAt?: number, now = Date.now()): string {
  if (!startedAt) return '';
  return `${Math.max(0, Math.round((now - startedAt) / 1_000))}s`;
}

function formatRecordDate(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

function extensionVersion(): string {
  try {
    const manifestVersion = chrome.runtime?.getManifest?.().version;
    if (manifestVersion) return `v${manifestVersion}`;
  } catch {
    // Fallback when running outside the extension runtime.
  }
  return 'v1.1.0';
}

function escapeStatic(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    };
    return entities[character];
  });
}

export function createApp(root: HTMLElement, surface: Surface): void {
  let state = initialState();
  let activeView: ViewId = 'optimize';
  let selectedTier: TierId = 'standard';
  let resultMode: ResultMode = 'preview';
  let showDiff = false;
  let settingsDirty = false;
  let optimisticRunning = false;
  let optimisticStartedAt: number | undefined;
  let startingOptimisticRun = false;
  let portHydrated = false;
  let lastRunUpdateAt = 0;
  let syncInFlight = false;
  let sessionSaveTimer: ReturnType<typeof setTimeout> | undefined;
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  let progressTimer: ReturnType<typeof setInterval> | undefined;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let streamRenderFrame: number | undefined;
  let previewRenderFrame: number | undefined;
  let previewRequest = 0;
  let renderedPreviewSource: string | undefined;
  let markdownRendererPromise: Promise<MarkdownRenderer> | undefined;
  let markdownRendererSync: MarkdownRenderer | undefined;
  let diffModulePromise: Promise<DiffModule> | undefined;
  let diffRequest = 0;
  let activeVersionId: string | undefined;
  let sessionWriteChain: Promise<void> = Promise.resolve();
  const maxOutputDrafts: Partial<Record<TierId, number>> = {};

  let port: chrome.runtime.Port | undefined;

  function uiLanguage(): UiLanguage {
    if (state.settings.uiLanguage === 'zh') return 'zh';
    if (state.settings.uiLanguage === 'en') return 'en';
    return navigator.language.toLocaleLowerCase().startsWith('zh') ? 'zh' : 'en';
  }

  function copy(key: CopyKey): string {
    return UI_COPY[uiLanguage()][key];
  }

  function send(message: ClientMessage): Promise<MessageResponse> {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(message, (response: MessageResponse | undefined) => {
        const runtimeError = chrome.runtime.lastError;
        if (runtimeError) {
          reject(new Error(runtimeError.message));
          return;
        }
        if (!response) {
          reject(new Error('The extension returned no response.'));
          return;
        }
        resolve(response);
      });
    });
  }

  function buildShell(): void {
    root.innerHTML = `
      <div class="app-shell">
        <div class="ambient-grid" aria-hidden="true"></div>
        <header class="topbar">
          <div class="brand-lockup">
            <div class="brand-mark" aria-hidden="true">
              <svg viewBox="0 0 32 32" fill="none">
                <path d="M6 8h20M6 16h13M6 24h20" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>
                <path d="M22 12v8M18 16h8" stroke="#ffc857" stroke-width="2.2" stroke-linecap="round"/>
              </svg>
            </div>
            <div>
              <div class="eyebrow" data-copy="productKicker"></div>
              <h1 class="brand-title">
                <span>Prompt Forge</span>
                <span id="appVersion" class="version-badge">${escapeStatic(extensionVersion())}</span>
              </h1>
              <p class="brand-description" data-copy="productDescription"></p>
            </div>
          </div>
          <div class="topbar-actions">
            <button id="openWorkspace" class="secondary-button" type="button" data-copy="openWorkspace"></button>
            <div class="quick-controls" role="group" aria-label="Quick controls">
              <button id="toggleLanguage" class="utility-button" type="button" aria-label="Switch language" title="Switch language">
                中 / EN
              </button>
              <button id="toggleTheme" class="utility-button" type="button" aria-label="Switch theme" title="Switch theme">
                浅 / 深
              </button>
            </div>
          </div>
        </header>

        <nav class="tab-bar" role="tablist" aria-label="Prompt Forge">
          <button class="tab-button" type="button" role="tab" data-view="optimize" data-copy="optimize"></button>
          <button class="tab-button" type="button" role="tab" data-view="context" data-copy="context"></button>
          <button class="tab-button" type="button" role="tab" data-view="settings" data-copy="settings"></button>
        </nav>

        <main>
          <section id="panel-optimize" class="view-panel" role="tabpanel">
            <section class="section">
              <div class="section-head">
                <div>
                  <h2 class="section-title">Prompt surface</h2>
                  <p class="section-note prompt-hint" data-copy="noPrompt"></p>
                </div>
                <div class="status-row surface-status">
                  <span id="surfaceStatus" class="status-label"></span>
                  <span id="callCap" class="meta-label"></span>
                </div>
              </div>
              <div class="tier-selector">
                <div class="tier-action-row">
                  <div class="field tier-select-field">
                    <label class="field-label" for="tierSelect" data-copy="tierSelector"></label>
                    <select id="tierSelect"></select>
                  </div>
                  <div class="field scene-select-field">
                    <label class="field-label" for="sceneOverride" data-copy="scene"></label>
                    <select id="sceneOverride">
                      <option value="auto" data-copy="autoScene"></option>
                      ${SCENE_IDS.map((sceneId) => `<option value="${sceneId}" data-copy="${sceneId}"></option>`).join('')}
                    </select>
                  </div>
                  <button id="optimizeAction" class="primary-button" type="button" data-copy="optimizeAction"></button>
                  <button id="cancelRun" class="danger-button" type="button" data-copy="cancel" hidden></button>
                </div>
                <p id="tierDescription" class="tier-description-note"></p>
              </div>
              <div id="editorGrid" class="editor-grid">
                <div class="editor-panel">
                  <textarea
                    id="originalInput"
                    spellcheck="false"
                    aria-label="Prompt input"
                    placeholder="Paste a rough prompt, brief, or request..."
                  ></textarea>
                  <div class="input-toolbar">
                    <span id="inputMeta" class="meta-label"></span>
                    <button id="clearInput" class="ghost-button input-clear-button" type="button" data-copy="clearInput"></button>
                  </div>
                </div>
                <div class="editor-panel result-panel">
                  <div id="resultShell" class="result-shell">
                    <div class="result-heading">
                      <label class="field-label" for="resultSource" data-copy="result"></label>
                      <div class="view-switch" role="group" aria-label="Result view">
                        <button id="previewMode" type="button" data-copy="preview"></button>
                        <button id="sourceMode" type="button" data-copy="source"></button>
                      </div>
                    </div>
                    <textarea id="resultSource" spellcheck="false" aria-label="Optimized result"></textarea>
                    <div id="resultPreview" class="result-preview" data-empty=""></div>
                  </div>
                  <div class="result-toolbar">
                    <span id="resultMeta" class="meta-label"></span>
                  </div>
                </div>
              </div>
              <div id="progressShell" class="progress-shell" hidden>
                <div class="progress-head">
                  <div class="progress-title-row">
                    <span id="progressPulse" class="progress-pulse" aria-hidden="true"></span>
                    <span class="stage-label" id="progressTitle"></span>
                  </div>
                  <span class="meta-label" id="progressElapsed"></span>
                </div>
                <div class="progress-track" aria-hidden="true">
                  <div id="progressBar" class="progress-bar"></div>
                </div>
                <div id="progressMeta" class="progress-meta"></div>
                <div id="stageList" class="stage-list"></div>
              </div>
              <div class="action-strip result-actions">
                <div class="control-row">
                  <button id="copyResult" class="ghost-button" type="button" data-copy="copy"></button>
                  <button id="clearResult" class="danger-button" type="button" data-copy="clearResult"></button>
                  <button id="newSession" class="secondary-button" type="button" data-copy="newSession"></button>
                </div>
              </div>
              <div id="diffView" class="diff-view" hidden></div>
              <div class="control-row" style="justify-content: flex-end; margin-top: 8px;">
                <button id="toggleDiff" class="ghost-button" type="button" data-copy="diff"></button>
              </div>
              <div id="statusMessage" class="status-message" role="status" aria-live="polite"></div>
            </section>

            <section class="section">
              <div class="section-head">
                <div>
                  <div class="section-kicker">03 / trail</div>
                  <h2 class="section-title" data-copy="versionHistory"></h2>
                </div>
                <span id="currentVersionBadge" class="meta-label history-current-summary" hidden></span>
              </div>
              <div id="historyList" class="history-list"></div>
            </section>
          </section>

          <section id="panel-context" class="view-panel" role="tabpanel" hidden>
            <section class="section">
              <div class="section-head">
                <div>
                  <div class="section-kicker">04 / memory</div>
                  <h2 class="section-title" data-copy="memory"></h2>
                  <p class="section-note" data-copy="memoryDescription"></p>
                </div>
              </div>
              <label class="toggle-field">
                <input id="memoryEnabled" type="checkbox" />
                <span>
                  <span class="toggle-title" data-copy="memory"></span>
                  <span class="toggle-description" data-copy="memoryDescription"></span>
                </span>
              </label>
              <div class="context-grid" style="margin-top: 12px;">
                <div class="field full">
                  <label class="field-label" for="outputLanguageOverride" data-copy="outputLanguage"></label>
                  <select id="outputLanguageOverride">
                    <option value="auto" data-copy="automatic"></option>
                    <option value="zh" data-copy="zh"></option>
                    <option value="en" data-copy="en"></option>
                  </select>
                </div>
              </div>
            </section>

            <section class="section">
              <div class="section-head">
                <div>
                  <div class="section-kicker">05 / references</div>
                  <h2 class="section-title" data-copy="references"></h2>
                  <p class="section-note" data-copy="referencesDescription"></p>
                </div>
                <button id="addFilesButton" class="secondary-button" type="button" data-copy="addFiles"></button>
              </div>
              <input id="fileInput" class="sr-only" type="file" accept=".txt,.md,.json,text/plain,application/json" multiple />
              <div id="dropZone" class="drop-zone" tabindex="0" role="button">
                <div>
                  <strong data-copy="dropFiles"></strong>
                  <span class="hint">UTF-8 text only. Files stay in this browser session.</span>
                </div>
              </div>
              <div id="fileList" class="file-list"></div>
            </section>

            <section class="section">
              <div class="section-head">
                <div>
                  <div class="section-kicker">06 / instructions</div>
                  <h2 class="section-title">Supplementary requirements</h2>
                </div>
              </div>
              <div class="context-grid">
                <div class="field">
                  <label class="field-label" for="sessionExtraInstruction" data-copy="extraSession"></label>
                  <textarea id="sessionExtraInstruction" style="min-height: 130px;" placeholder="Only for this session..."></textarea>
                </div>
                <div class="field">
                  <label class="field-label" for="globalExtraInstruction" data-copy="extraGlobal"></label>
                  <textarea id="globalExtraInstruction" style="min-height: 130px;" placeholder="Saved locally as a preference..."></textarea>
                </div>
              </div>
            </section>
          </section>

          <section id="panel-settings" class="view-panel" role="tabpanel" hidden>
            <section class="section">
              <div class="section-head">
                <div>
                  <div class="section-kicker">07 / endpoint</div>
                  <h2 class="section-title" data-copy="api"></h2>
                  <p class="section-note">OpenAI-compatible Chat Completions. The extension never chooses a provider for you.</p>
                </div>
              </div>
              <div class="settings-grid">
                <div class="field full">
                  <label class="field-label" for="baseUrl" data-copy="baseUrl"></label>
                  <input id="baseUrl" type="url" autocomplete="url" placeholder="https://api.example.com/v1" />
                </div>
                <div class="field">
                  <label class="field-label" for="apiKey" data-copy="apiKey"></label>
                  <input id="apiKey" type="password" autocomplete="off" placeholder="Leave blank to keep the current key" />
                </div>
                <div class="field">
                  <label class="field-label" for="model" data-copy="model"></label>
                  <input id="model" type="text" autocomplete="off" placeholder="model-name" />
                </div>
                <div class="field full">
                  <label class="toggle-field">
                    <input id="rememberKey" type="checkbox" />
                    <span>
                      <span class="toggle-title" data-copy="rememberKey"></span>
                      <span class="toggle-description">When off, the key is kept only in browser session storage.</span>
                    </span>
                  </label>
                </div>
              </div>
              <div class="action-strip">
                <div class="control-row">
                  <button id="clearApiKey" class="danger-button" type="button">Clear stored Key</button>
                  <button id="revokeOrigin" class="ghost-button" type="button">Revoke API domain</button>
                </div>
                <div class="control-row">
                  <button id="testConnection" class="secondary-button" type="button" data-copy="testConnection"></button>
                  <button id="saveSettings" class="primary-button" type="button" data-copy="saveSettings"></button>
                </div>
              </div>
              <div id="permissionLine" class="permission-line"></div>
            </section>

            <section class="section">
              <div class="section-head">
                <div>
                  <div class="section-kicker">08 / behavior</div>
                  <h2 class="section-title">Workspace behavior</h2>
                  <p class="section-note">Non-sensitive preferences persist locally. Prompt data remains session-scoped.</p>
                </div>
              </div>
              <div class="settings-grid">
                <div class="field">
                  <label class="field-label" for="uiLanguage" data-copy="uiLanguage"></label>
                  <select id="uiLanguage">
                    <option value="auto" data-copy="automatic"></option>
                    <option value="zh" data-copy="zh"></option>
                    <option value="en" data-copy="en"></option>
                  </select>
                </div>
                <div class="field">
                  <label class="field-label" for="theme" data-copy="theme"></label>
                  <select id="theme">
                    <option value="system" data-copy="automatic"></option>
                    <option value="light" data-copy="light"></option>
                    <option value="dark" data-copy="dark"></option>
                  </select>
                </div>
                <div class="field">
                  <label class="field-label" for="defaultTier" data-copy="defaultTier"></label>
                  <select id="defaultTier"></select>
                </div>
                <div class="field">
                  <label class="field-label" for="preserveCommand" data-copy="preserveCommand"></label>
                  <select id="preserveCommand">
                    <option value="true" data-copy="on"></option>
                    <option value="false" data-copy="off"></option>
                  </select>
                </div>
              </div>
              <details class="advanced-panel">
                <summary data-copy="advancedSettings"></summary>
                <div class="settings-grid">
                  <div class="field">
                    <label class="field-label" for="temperature" data-copy="temperature"></label>
                    <input id="temperature" type="number" min="0" max="2" step="0.1" placeholder="auto" />
                  </div>
                  <div class="field">
                    <label class="field-label" for="contextBudget" data-copy="contextBudget"></label>
                    <input id="contextBudget" type="number" min="1000" step="500" />
                  </div>
                  <div class="field">
                    <label class="field-label" for="maxOutput" data-copy="maxOutput"></label>
                    <input id="maxOutput" type="number" min="256" step="256" />
                  </div>
                  <div class="field">
                    <label class="field-label" for="requestTimeout" data-copy="requestTimeout"></label>
                    <input id="requestTimeout" type="number" min="5000" step="5000" />
                  </div>
                  <div class="field">
                    <label class="field-label" for="pipelineTimeout" data-copy="pipelineTimeout"></label>
                    <input id="pipelineTimeout" type="number" min="30000" step="10000" />
                  </div>
                  <div class="field">
                    <label class="toggle-field">
                      <input id="stream" type="checkbox" />
                      <span>
                        <span class="toggle-title" data-copy="stream"></span>
                        <span class="toggle-description">Only the final Markdown stage streams.</span>
                      </span>
                    </label>
                  </div>
                </div>
              </details>
            </section>

            <section class="section">
              <div class="section-head">
                <div>
                  <div class="section-kicker">09 / privacy</div>
                  <h2 class="section-title">Local by default</h2>
                  <p class="section-note">No telemetry, no content scripts, no page access, no cloud history.</p>
                </div>
                <button id="clearSession" class="danger-button" type="button" data-copy="clearSession"></button>
              </div>
            </section>
          </section>
        </main>
        <dialog id="multiCallDialog" class="consent-dialog">
          <form method="dialog">
            <div class="section-kicker">RUN GATE / CALL BUDGET</div>
            <h2 class="section-title" data-copy="multiCallTitle"></h2>
            <p id="multiCallDescription" class="section-note" data-copy="multiCallDescription"></p>
            <label class="toggle-field consent-toggle">
              <input id="rememberMultiCall" type="checkbox" />
              <span class="toggle-title" data-copy="rememberMultiCall"></span>
            </label>
            <div class="dialog-actions">
              <button id="cancelMultiCall" class="ghost-button" type="button" data-copy="notNow"></button>
              <button id="continueMultiCall" class="primary-button" type="submit" data-copy="continue"></button>
            </div>
          </form>
        </dialog>
        <div id="toast" class="toast" role="status" aria-live="polite" hidden></div>
      </div>
    `;
  }

  function renderTierSelect(): void {
    const select = byId<HTMLSelectElement>('tierSelect');
    if (!select.options.length) {
      (Object.keys(TIER_DEFINITIONS) as TierId[]).forEach((tierId) => {
        const option = document.createElement('option');
        option.value = tierId;
        option.dataset.tierOption = tierId;
        select.append(option);
      });
    }
    select.value = selectedTier;
    byId('tierDescription').textContent = TIER_DEFINITIONS[selectedTier].description[uiLanguage()];
    byId('callCap').textContent = TIER_DEFINITIONS[selectedTier].calls[uiLanguage()];
  }

  function resizeEditors(): void {
    const grid = byId('editorGrid');
    const original = byId<HTMLTextAreaElement>('originalInput');
    const resultSource = byId<HTMLTextAreaElement>('resultSource');
    const resultPreview = byId('resultPreview');
    const resultShell = byId('resultShell');
    const activeResult = resultMode === 'source' ? resultSource : resultPreview;

    if (!original.value && !activeResultText()) {
      grid.style.setProperty('--original-editor-height', '132px');
      grid.style.setProperty('--result-editor-height', '132px');
      original.style.overflowY = 'hidden';
      resultSource.style.overflowY = 'hidden';
      resultPreview.style.overflowY = 'hidden';
      return;
    }

    original.style.height = 'auto';
    original.style.minHeight = '0';
    original.style.flexBasis = 'auto';
    resultShell.style.height = 'auto';
    resultShell.style.minHeight = '0';
    resultShell.style.flexBasis = 'auto';
    activeResult.style.height = 'auto';
    activeResult.style.minHeight = '0';

    const originalStyle = getComputedStyle(original);
    const resultStyle = getComputedStyle(activeResult);
    const pixels = (value: string, fallback: number): number => {
      const parsed = Number.parseFloat(value);
      return Number.isFinite(parsed) ? parsed : fallback;
    };
    const originalLineHeight = pixels(originalStyle.lineHeight, 20);
    const originalVerticalSpace =
      pixels(originalStyle.paddingTop, 10) +
      pixels(originalStyle.paddingBottom, 10) +
      pixels(originalStyle.borderTopWidth, 1) +
      pixels(originalStyle.borderBottomWidth, 1);
    const resultLineHeight = pixels(resultStyle.lineHeight, 20);
    const resultBottomPadding = pixels(resultStyle.paddingBottom, 12);
    const originalMinHeight = originalLineHeight * EDITOR_MIN_LINES + originalVerticalSpace;
    const originalMaxHeight = originalLineHeight * EDITOR_MAX_LINES + originalVerticalSpace;
    const resultMinHeight =
      RESULT_HEADING_HEIGHT + resultLineHeight * EDITOR_MIN_LINES + resultBottomPadding;
    const resultMaxHeight =
      RESULT_HEADING_HEIGHT + resultLineHeight * EDITOR_MAX_LINES + resultBottomPadding;
    const originalContentHeight = original.scrollHeight;
    const resultContentHeight = Math.max(activeResult.scrollHeight, resultShell.scrollHeight);
    const clamp = (value: number, min: number, max: number): number =>
      Math.min(max, Math.max(min, value));
    const originalHeight = clamp(originalContentHeight, originalMinHeight, originalMaxHeight);
    const resultHeight = clamp(resultContentHeight, resultMinHeight, resultMaxHeight);

    grid.style.setProperty('--original-editor-height', `${Math.ceil(originalHeight)}px`);
    grid.style.setProperty('--result-editor-height', `${Math.ceil(resultHeight)}px`);
    original.style.overflowY = originalContentHeight > originalMaxHeight ? 'auto' : 'hidden';
    resultSource.style.overflowY = resultMode === 'source' ? 'auto' : 'hidden';
    resultPreview.style.overflowY = resultMode === 'preview' ? 'auto' : 'hidden';

    original.style.height = '';
    original.style.minHeight = '';
    original.style.flexBasis = '';
    resultShell.style.height = '';
    resultShell.style.minHeight = '';
    resultShell.style.flexBasis = '';
    activeResult.style.height = '';
    activeResult.style.minHeight = '';
  }

  function applyCopy(): void {
    document.documentElement.lang = uiLanguage() === 'zh' ? 'zh-CN' : 'en';
    document.querySelectorAll<HTMLElement>('[data-copy]').forEach((element) => {
      const key = element.dataset.copy as CopyKey | undefined;
      if (key && key in UI_COPY.en) element.textContent = copy(key);
    });
    document.querySelectorAll<HTMLOptionElement>('[data-tier-option]').forEach((element) => {
      const tier = element.dataset.tierOption as TierId;
      element.textContent = TIER_DEFINITIONS[tier].label[uiLanguage()];
    });
    byId<HTMLTextAreaElement>('resultPreview').dataset.empty = copy('noResult');
    byId<HTMLTextAreaElement>('originalInput').placeholder =
      uiLanguage() === 'zh' ? '粘贴粗略提示词、需求或任务描述……' : 'Paste a rough prompt, brief, or request...';
    byId<HTMLTextAreaElement>('sessionExtraInstruction').placeholder =
      uiLanguage() === 'zh' ? '仅用于本次会话……' : 'Only for this session...';
    byId<HTMLTextAreaElement>('globalExtraInstruction').placeholder =
      uiLanguage() === 'zh' ? '作为本地保存的偏好……' : 'Saved locally as a preference...';

    const languageButton = byId<HTMLButtonElement>('toggleLanguage');
    const languageLabel = uiLanguage() === 'zh' ? copy('switchToEnglish') : copy('switchToChinese');
    languageButton.textContent = '中 / EN';
    languageButton.setAttribute('aria-label', languageLabel);
    languageButton.title = languageLabel;

    const themeButton = byId<HTMLButtonElement>('toggleTheme');
    const resolvedTheme = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
    const themeLabel = resolvedTheme === 'light' ? copy('switchToDark') : copy('switchToLight');
    themeButton.textContent = uiLanguage() === 'zh' ? '浅 / 深' : 'Light / Dark';
    themeButton.setAttribute('aria-label', themeLabel);
    themeButton.title = themeLabel;
  }

  function applyTheme(): void {
    const theme = state.settings.theme;
    const resolved =
      theme === 'system'
        ? window.matchMedia('(prefers-color-scheme: light)').matches
          ? 'light'
          : 'dark'
        : theme;
    document.documentElement.dataset.theme = resolved;
  }

  function renderTabs(): void {
    document.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((button) => {
      const view = button.dataset.view as ViewId;
      const selected = view === activeView;
      button.setAttribute('aria-selected', String(selected));
      setHidden(byId(`panel-${view}`), !selected);
    });
  }

  function renderPromptInput(): void {
    const original = byId<HTMLTextAreaElement>('originalInput');
    if (document.activeElement !== original && original.value !== state.session.baselineInput) {
      original.value = state.session.baselineInput;
    }
    const text = original.value;
    byId('inputMeta').textContent = text
      ? `${text.length.toLocaleString()} ${copy('receivedCharsSuffix')}`
      : '';
    const running =
      optimisticRunning || state.running || state.session.lastRun?.status === 'running';
    const clearButton = byId<HTMLButtonElement>('clearInput');
    clearButton.disabled = running || (!text && !state.session.result);
    clearButton.title = copy('clearInputHint');
  }

  function stageLabel(stage: { id: string; label: string }): string {
    const zh = uiLanguage() === 'zh';
    if (stage.id === 'final') return zh ? '生成最终结果' : 'Generate final result';
    if (stage.id === 'format-repair') {
      if (stage.label === 'Continue missing tail sections') {
        return zh ? '续写补全缺失章节' : 'Continue missing tail sections';
      }
      return zh ? '修复输出格式' : 'Repair output format';
    }
    if (stage.id === 'scene-intent') return zh ? '识别任务与场景' : 'Identify task scene';
    if (stage.id === 'context-selection') return zh ? '筛选记忆与参考资料' : 'Select memory and references';
    if (stage.id === 'task-analysis') return zh ? '整理任务约束' : 'Structure task constraints';
    return stage.label;
  }

  function phaseLabel(phase: RunState['phase']): string {
    switch (phase) {
      case 'planning':
        return copy('phasePlanning');
      case 'waiting':
        return copy('phaseWaiting');
      case 'thinking':
        return copy('phaseThinking');
      case 'streaming':
        return copy('phaseStreaming');
      case 'repairing':
        return copy('phaseRepairing');
      default:
        return copy('statusRunning');
    }
  }

  function sceneLabel(scene: SceneId): string {
    return SCENE_DEFINITIONS[scene].label[uiLanguage()];
  }

  function computeProgressPercent(run: RunState): number {
    if (run.status === 'succeeded') return 100;
    const total = Math.max(1, run.stages.length);
    let units = 0;
    for (const stage of run.stages) {
      if (stage.status === 'done' || stage.status === 'skipped') {
        units += 1;
      } else if (stage.status === 'running') {
        if (run.phase === 'streaming' || run.phase === 'repairing') {
          const chars = run.receivedChars ?? run.output?.length ?? 0;
          units += Math.min(0.92, 0.4 + Math.min(chars, 4_000) / 7_500);
        } else if (run.phase === 'thinking') {
          units += 0.35;
        } else {
          units += 0.2;
        }
      }
    }
    return Math.max(8, Math.min(96, Math.round((units / total) * 100)));
  }

  function syncProgressTimer(running: boolean): void {
    if (running) {
      if (!progressTimer) {
        progressTimer = setInterval(() => {
          renderRun();
          const stale =
            !state.session.lastRun ||
            Date.now() - lastRunUpdateAt >= 2_500 ||
            !port;
          if (stale && !syncInFlight && !startingOptimisticRun) {
            ensurePortConnected();
            syncInFlight = true;
            void send({ type: 'get-state' })
              .then((response) => {
                if (!response.ok || !response.state || startingOptimisticRun) return;
                const incomingRun = response.state.session.lastRun;
                if (incomingRun) {
                  state = response.state;
                  optimisticRunning = state.running;
                  if (!state.running) optimisticStartedAt = undefined;
                  lastRunUpdateAt = Date.now();
                  render();
                } else if (!response.state.running && optimisticStartedAt && Date.now() - optimisticStartedAt >= 4_000) {
                  state = response.state;
                  optimisticRunning = false;
                  optimisticStartedAt = undefined;
                  render();
                }
              })
              .catch(() => undefined)
              .finally(() => {
                syncInFlight = false;
              });
          }
        }, 1_000);
      }
    } else if (progressTimer) {
      clearInterval(progressTimer);
      progressTimer = undefined;
    }
  }

  function activeResultText(): string {
    const run = state.session.lastRun;
    const running = optimisticRunning || state.running || run?.status === 'running';
    if (running && run?.output) return run.output;
    return state.session.result;
  }

  function scheduleStreamRender(): void {
    if (streamRenderFrame !== undefined) return;
    streamRenderFrame = window.requestAnimationFrame(() => {
      streamRenderFrame = undefined;
      renderRun();
      renderResult();
    });
  }

  function renderRun(): void {
    const run = state.session.lastRun;
    const running = optimisticRunning || state.running || run?.status === 'running';
    syncProgressTimer(running);
    const progress = byId('progressShell');
    setHidden(progress, !running && (!run || (run.status !== 'failed' && run.status !== 'cancelled')));
    progress.dataset.status = running ? 'running' : run?.status ?? 'idle';
    setHidden(byId('cancelRun'), !running);
    byId<HTMLButtonElement>('optimizeAction').disabled =
      running || !state.session.baselineInput.trim() || !state.hasApiKey || !state.settings.baseUrl || !state.settings.model;
    byId<HTMLButtonElement>('clearInput').disabled =
      running || (!state.session.baselineInput && !state.session.result);

    const surfaceStatus = byId('surfaceStatus');
    surfaceStatus.textContent = running
      ? copy('statusRunning')
      : run?.status === 'failed'
        ? copy('statusFailed')
        : run?.status === 'cancelled'
          ? copy('statusCancelled')
          : run?.status === 'succeeded'
            ? copy('statusDone')
            : copy('statusReady');

    const statusMessage = byId('statusMessage');
    statusMessage.dataset.level = run?.status === 'failed' ? 'error' : run?.status === 'succeeded' ? 'success' : '';
    if (!state.hasApiKey || !state.settings.baseUrl || !state.settings.model) {
      statusMessage.textContent = copy('noApi');
    } else if (!state.session.baselineInput.trim()) {
      statusMessage.textContent = copy('noPrompt');
    } else if (run?.status === 'failed') {
      statusMessage.textContent = run.error ?? copy('statusFailed');
    } else if (run?.status === 'cancelled') {
      statusMessage.textContent = copy('statusCancelled');
    } else if (run?.status === 'succeeded') {
      statusMessage.textContent = run.warning
        ? `${copy('statusDone')} · ${copy('coverageWarning')} ${run.warning}`
        : copy('statusDone');
    } else if (running) {
      statusMessage.textContent = run ? phaseLabel(run.phase) : copy('phaseWaiting');
    } else {
      statusMessage.textContent = copy('statusReady');
    }

    const pulse = byId('progressPulse');
    pulse.dataset.active = String(running);

    if (!run) {
      if (running) {
        byId('progressTitle').textContent = copy('phaseWaiting');
        byId('progressElapsed').textContent = formatElapsed(optimisticStartedAt ?? Date.now());
        byId('progressMeta').textContent = '';
        const bar = byId('progressBar');
        bar.style.transform = 'scaleX(0.12)';
        bar.dataset.active = 'true';
        byId('stageList').replaceChildren();
      }
      return;
    }

    const now = Date.now();
    const activeIndex = run.stages.findIndex((stage) => stage.status === 'running');
    const activeStage = activeIndex >= 0 ? run.stages[activeIndex] : undefined;
    const totalSteps = Math.max(1, run.stages.length);
    const stepPrefix =
      activeIndex >= 0
        ? uiLanguage() === 'zh'
          ? `步骤 ${activeIndex + 1}/${totalSteps}`
          : `Step ${activeIndex + 1}/${totalSteps}`
        : '';

    const chars = run.receivedChars ?? run.output?.length ?? 0;
    const charFragment =
      running && chars > 0 ? ` · ${chars.toLocaleString()} ${copy('receivedCharsSuffix')}` : '';

    byId('progressTitle').textContent = running
      ? activeStage
        ? `${stepPrefix} · ${stageLabel(activeStage)} · ${phaseLabel(run.phase)}${charFragment}`
        : `${phaseLabel(run.phase)}${charFragment}`
      : run.status === 'succeeded'
        ? copy('statusDone')
        : run.status === 'cancelled'
          ? copy('statusCancelled')
          : copy('statusFailed');

    const totalElapsed = formatElapsed(run.startedAt, now);
    const stageElapsed =
      running && activeStage?.startedAt ? formatElapsed(activeStage.startedAt, now) : '';
    byId('progressElapsed').textContent =
      stageElapsed && stageElapsed !== totalElapsed
        ? `${stageElapsed} / ${totalElapsed}`
        : totalElapsed;

    const bar = byId('progressBar');
    bar.style.transform = `scaleX(${computeProgressPercent(run) / 100})`;
    bar.dataset.active = String(running);

    const metaParts: string[] = [];
    if (run.detectedScene) {
      metaParts.push(`${copy('detectedScenePrefix')}: ${sceneLabel(run.detectedScene)}`);
    }
    if (run.callCount > 0) {
      metaParts.push(
        uiLanguage() === 'zh'
          ? `模型调用 ${run.callCount}/${run.callCap}`
          : `Calls ${run.callCount}/${run.callCap}`
      );
    }
    byId('progressMeta').textContent = metaParts.join(' · ');

    const stageList = byId('stageList');
    stageList.replaceChildren();
    run.stages.forEach((stage) => {
      const chip = document.createElement('span');
      chip.className = 'stage-chip';
      chip.dataset.status = stage.status;
      const elapsedSec =
        stage.status === 'running' && stage.startedAt
          ? formatElapsed(stage.startedAt, now)
          : stage.elapsedMs !== undefined
            ? `${Math.max(0, Math.round(stage.elapsedMs / 1_000))}s`
            : '';
      const badge =
        stage.status === 'skipped'
          ? copy('stageSkipped')
          : stage.cached
            ? copy('stageCached')
            : elapsedSec;
      chip.title = badge ? `${stageLabel(stage)} · ${badge}` : stageLabel(stage);
      const dot = document.createElement('span');
      dot.className = 'stage-dot';
      const label = document.createElement('span');
      label.className = 'stage-label';
      label.textContent = badge ? `${stageLabel(stage)} (${badge})` : stageLabel(stage);
      chip.append(dot, label);
      stageList.append(chip);
    });
  }

  function schedulePreviewRender(
    result: string,
    previousScrollTop: number,
    stickToBottom: boolean
  ): void {
    const preview = byId('resultPreview');
    const request = ++previewRequest;
    if (previewRenderFrame !== undefined) {
      window.cancelAnimationFrame(previewRenderFrame);
      previewRenderFrame = undefined;
    }

    if (!result) {
      renderedPreviewSource = '';
      preview.replaceChildren();
      return;
    }

    if (markdownRendererSync) {
      if (renderedPreviewSource !== result) {
        renderedPreviewSource = result;
        const rendered = markdownRendererSync(result);
        if (preview.innerHTML !== rendered) preview.innerHTML = rendered;
      }
      return;
    }

    if (renderedPreviewSource !== result) {
      preview.textContent = result;
    }

    previewRenderFrame = window.requestAnimationFrame(() => {
      previewRenderFrame = undefined;
      void (markdownRendererPromise ??= import('../shared/markdown').then(
        ({ renderSafeMarkdown }) => {
          markdownRendererSync = renderSafeMarkdown;
          return renderSafeMarkdown;
        }
      ))
        .then((renderSafeMarkdown) => {
          if (request !== previewRequest || activeResultText() !== result) return;
          renderedPreviewSource = result;
          const rendered = renderSafeMarkdown(result);
          if (preview.innerHTML !== rendered) preview.innerHTML = rendered;
          resizeEditors();
          const maxScrollTop = Math.max(0, preview.scrollHeight - preview.clientHeight);
          preview.scrollTop = stickToBottom
            ? maxScrollTop
            : Math.min(previousScrollTop, maxScrollTop);
        })
        .catch(() => {
          markdownRendererPromise = undefined;
        });
    });
  }

  function renderResult(): void {
    const result = activeResultText();
    const run = state.session.lastRun;
    const streaming = Boolean((optimisticRunning || state.running || run?.status === 'running') && run?.output);
    const source = byId<HTMLTextAreaElement>('resultSource');
    const preview = byId('resultPreview');
    const sourceScrollTop = source.scrollTop;
    const previewScrollTop = preview.scrollTop;
    const sourceWasNearBottom =
      source.scrollHeight - source.clientHeight - sourceScrollTop < 24;
    const previewWasNearBottom =
      preview.scrollHeight - preview.clientHeight - previewScrollTop < 24;
    if ((streaming || document.activeElement !== source) && source.value !== result) {
      source.value = result;
      source.scrollTop = sourceScrollTop;
    }
    setHidden(source, resultMode !== 'source');
    setHidden(preview, resultMode !== 'preview');
    byId('previewMode').setAttribute('aria-pressed', String(resultMode === 'preview'));
    byId('sourceMode').setAttribute('aria-pressed', String(resultMode === 'source'));
    if (resultMode === 'preview') {
      schedulePreviewRender(result, previewScrollTop, previewWasNearBottom || streaming);
    }
    byId('resultMeta').textContent = result
      ? streaming
        ? `${result.length.toLocaleString()} ${copy('receivedCharsSuffix')} · ${copy('phaseStreaming')}`
        : `${result.length.toLocaleString()} ${copy('receivedCharsSuffix')} · ${
            state.session.resultDirty ? copy('inputFromEditedResult') : copy('inputFromBaseline')
          }`
      : '';
    byId<HTMLButtonElement>('copyResult').disabled = !result || streaming;
    byId<HTMLButtonElement>('clearResult').disabled = !result || streaming;
    resizeEditors();
    if (resultMode === 'preview') {
      const maxScrollTop = Math.max(0, preview.scrollHeight - preview.clientHeight);
      preview.scrollTop = previewWasNearBottom || streaming
        ? maxScrollTop
        : Math.min(previewScrollTop, maxScrollTop);
    } else {
      const maxScrollTop = Math.max(0, source.scrollHeight - source.clientHeight);
      source.scrollTop = sourceWasNearBottom || streaming
        ? maxScrollTop
        : Math.min(sourceScrollTop, maxScrollTop);
    }
  }

  function renderDiff(): void {
    const diff = byId('diffView');
    setHidden(diff, !showDiff || !state.session.result);
    byId('toggleDiff').textContent = copy(showDiff ? 'hideDiff' : 'diff');
    if (!showDiff || !state.session.result) return;
    const request = ++diffRequest;
    const baseline = state.session.baselineInput;
    const result = state.session.result;
    void (diffModulePromise ??= import('../shared/diff'))
      .then(({ diffLines }) => {
        if (request !== diffRequest || !showDiff) return;
        diff.replaceChildren();
        diffLines(baseline, result).forEach((line) => {
          const element = document.createElement('span');
          element.className = 'diff-line';
          element.dataset.kind = line.kind;
          element.textContent = line.text || ' ';
          diff.append(element);
        });
      })
      .catch(() => {
        diffModulePromise = undefined;
      });
  }

  function renderFiles(): void {
    const list = byId('fileList');
    list.replaceChildren();
    if (!state.session.references.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = copy('noReferences');
      list.append(empty);
      return;
    }
    state.session.references.forEach((file) => {
      const row = document.createElement('div');
      row.className = 'file-row';
      const name = document.createElement('span');
      name.className = 'file-name';
      name.title = file.name;
      name.textContent = file.name;
      const size = document.createElement('span');
      size.className = 'file-size';
      size.textContent = formatBytes(file.size);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'remove-file';
      remove.setAttribute('aria-label', `Remove ${file.name}`);
      remove.textContent = '×';
      remove.addEventListener('click', () => {
        state.session.references = state.session.references.filter((item) => item.id !== file.id);
        queueSessionSave();
        render();
      });
      row.append(name, size, remove);
      list.append(row);
    });
  }

  function resolveCurrentVersionId(): string | undefined {
    const versions = state.session.versions;
    if (!versions.length) return undefined;
    if (activeVersionId && versions.some((version) => version.id === activeVersionId)) {
      return activeVersionId;
    }
    const currentResult = state.session.result;
    if (currentResult) {
      const matched = versions.find(
        (version) =>
          version.result === currentResult && version.baseline === state.session.baselineInput
      ) ?? versions.find((version) => version.result === currentResult);
      if (matched) return matched.id;
    }
    return undefined;
  }

  function renderHistory(): void {
    const list = byId('historyList');
    const summaryBadge = byId('currentVersionBadge');
    list.replaceChildren();
    const versions = [...state.session.versions]
      .sort((left, right) => right.createdAt - left.createdAt)
      .slice(0, MAX_VERSIONS);
    if (!versions.length) {
      setHidden(summaryBadge, true);
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = copy('noVersions');
      list.append(empty);
      return;
    }

    const currentVersionId = resolveCurrentVersionId();
    const total = versions.length;
    const countLabel = `${total}/${MAX_VERSIONS}`;
    const currentIndex = currentVersionId
      ? versions.findIndex((version) => version.id === currentVersionId)
      : -1;
    if (currentIndex >= 0) {
      const current = versions[currentIndex];
      const statusLabel = state.session.resultDirty
        ? copy('currentVersionEdited')
        : copy('currentVersion');
      summaryBadge.textContent = `${statusLabel} · ${formatRecordDate(current.createdAt)} · ${TIER_DEFINITIONS[current.tier].label[uiLanguage()]} · ${countLabel}`;
      setHidden(summaryBadge, false);
    } else if (state.session.result.trim()) {
      summaryBadge.textContent = `${copy('currentVersionEdited')} · ${countLabel}`;
      setHidden(summaryBadge, false);
    } else {
      summaryBadge.textContent = countLabel;
      setHidden(summaryBadge, false);
    }

    versions.forEach((version) => {
      const dateLabel = formatRecordDate(version.createdAt);
      const isCurrent = version.id === currentVersionId;
      const row = document.createElement('div');
      row.className = 'history-item';
      row.dataset.current = String(isCurrent);
      const text = document.createElement('div');
      text.style.minWidth = '0';
      const title = document.createElement('div');
      title.className = 'history-title';
      title.textContent = `${dateLabel} · ${version.input.slice(0, 96) || '(empty)'}`;
      const meta = document.createElement('div');
      meta.className = 'history-meta';
      meta.textContent = TIER_DEFINITIONS[version.tier].label[uiLanguage()];
      if (isCurrent) {
        const badge = document.createElement('span');
        badge.className = 'history-badge';
        badge.textContent = state.session.resultDirty
          ? copy('currentVersionEdited')
          : copy('currentVersion');
        meta.append(' ', badge);
      }
      text.append(title, meta);
      const actions = document.createElement('div');
      actions.className = 'history-actions';
      const restore = document.createElement('button');
      restore.type = 'button';
      restore.className = 'ghost-button';
      restore.disabled = isCurrent && !state.session.resultDirty;
      restore.textContent = isCurrent && !state.session.resultDirty
        ? copy('currentVersion')
        : copy('restoreVersion');
      restore.addEventListener('click', () => {
        activeVersionId = version.id;
        state.session.baselineInput = version.baseline;
        state.session.currentInput = version.input;
        state.session.result = version.result;
        state.session.resultDirty = false;
        state.session.memoryResetPending = true;
        queueSessionSave();
        render();
      });
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'ghost-button history-delete';
      remove.setAttribute('aria-label', `${copy('deleteVersion')} ${dateLabel}`);
      remove.textContent = copy('deleteVersion');
      remove.addEventListener('click', () => {
        if (activeVersionId === version.id) activeVersionId = undefined;
        state.session.versions = state.session.versions.filter((item) => item.id !== version.id);
        persistSessionNow();
        renderHistory();
      });
      actions.append(restore, remove);
      row.append(text, actions);
      list.append(row);
    });
  }

  function renderContext(): void {
    byId<HTMLInputElement>('memoryEnabled').checked = state.session.memoryEnabled;
    byId<HTMLSelectElement>('sceneOverride').value = state.session.sceneOverride;
    byId<HTMLSelectElement>('outputLanguageOverride').value = state.session.outputLanguageOverride;
    const sessionExtra = byId<HTMLTextAreaElement>('sessionExtraInstruction');
    const globalExtra = byId<HTMLTextAreaElement>('globalExtraInstruction');
    if (document.activeElement !== sessionExtra) sessionExtra.value = state.session.sessionExtraInstruction;
    if (!settingsDirty && document.activeElement !== globalExtra) {
      globalExtra.value = state.settings.globalExtraInstruction;
    }
    renderFiles();
  }

  function renderSettings(): void {
    if (settingsDirty) return;
    byId<HTMLInputElement>('baseUrl').value = state.settings.baseUrl;
    byId<HTMLInputElement>('model').value = state.settings.model;
    byId<HTMLInputElement>('rememberKey').checked = state.settings.rememberApiKey;
    byId<HTMLSelectElement>('uiLanguage').value = state.settings.uiLanguage;
    byId<HTMLSelectElement>('theme').value = state.settings.theme;
    byId<HTMLSelectElement>('defaultTier').value = state.settings.defaultTier;
    byId<HTMLSelectElement>('preserveCommand').value = String(state.settings.preserveLeadingCommand);
    byId<HTMLInputElement>('temperature').value =
      state.settings.temperature === null ? '' : String(state.settings.temperature);
    byId<HTMLInputElement>('contextBudget').value = String(state.settings.contextBudget);
    byId<HTMLInputElement>('maxOutput').value = String(
      maxOutputDrafts[selectedTier] ?? state.settings.maxOutputTokens[selectedTier]
    );
    byId<HTMLInputElement>('requestTimeout').value = String(state.settings.requestTimeoutMs);
    byId<HTMLInputElement>('pipelineTimeout').value = String(state.settings.pipelineTimeoutMs);
    byId<HTMLInputElement>('stream').checked = state.settings.stream;
    byId('permissionLine').textContent = state.authorizedOrigin
      ? `Authorized API origin: ${state.authorizedOrigin}`
      : 'No API origin authorized yet.';
  }

  function render(): void {
    applyTheme();
    renderTabs();
    renderTierSelect();
    applyCopy();
    renderPromptInput();
    renderResult();
    renderRun();
    renderDiff();
    renderHistory();
    renderContext();
    renderSettings();
    byId<HTMLButtonElement>('openWorkspace').hidden = surface === 'workspace';
  }

  function showToast(message: string, level: 'info' | 'success' | 'error' = 'info'): void {
    const toast = byId('toast');
    toast.textContent = message;
    toast.dataset.level = level;
    toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.hidden = true;
    }, 4_500);
  }

  function queueSessionSave(): void {
    if (sessionSaveTimer) clearTimeout(sessionSaveTimer);
    sessionSaveTimer = setTimeout(() => {
      sessionSaveTimer = undefined;
      persistSessionNow();
    }, 250);
  }

  function persistSessionNow(): void {
    if (sessionSaveTimer) {
      clearTimeout(sessionSaveTimer);
      sessionSaveTimer = undefined;
    }
    const session = structuredClone(state.session);
    sessionWriteChain = sessionWriteChain
      .then(async () => {
        const response = await send({ type: 'save-session', session });
        if (!response.ok) throw new Error(response.message ?? 'Could not save session.');
      })
      .catch((error: unknown) => {
        showToast(error instanceof Error ? error.message : 'Could not save session.', 'error');
      });
  }

  function settingsFromForm(): FullSettings {
    const temperatureValue = byId<HTMLInputElement>('temperature').value.trim();
    return {
      ...state.settings,
      baseUrl: byId<HTMLInputElement>('baseUrl').value.trim(),
      model: byId<HTMLInputElement>('model').value.trim(),
      rememberApiKey: byId<HTMLInputElement>('rememberKey').checked,
      uiLanguage: byId<HTMLSelectElement>('uiLanguage').value as PersistedSettings['uiLanguage'],
      theme: byId<HTMLSelectElement>('theme').value as PersistedSettings['theme'],
      defaultTier: byId<HTMLSelectElement>('defaultTier').value as TierId,
      preserveLeadingCommand: byId<HTMLSelectElement>('preserveCommand').value === 'true',
      temperature: temperatureValue ? Number(temperatureValue) : null,
      contextBudget: Number(byId<HTMLInputElement>('contextBudget').value),
      maxOutputTokens: {
        ...state.settings.maxOutputTokens,
        ...maxOutputDrafts
      },
      requestTimeoutMs: Number(byId<HTMLInputElement>('requestTimeout').value),
      pipelineTimeoutMs: Number(byId<HTMLInputElement>('pipelineTimeout').value),
      stream: byId<HTMLInputElement>('stream').checked,
      globalExtraInstruction: byId<HTMLTextAreaElement>('globalExtraInstruction').value,
      apiKey: byId<HTMLInputElement>('apiKey').value.trim()
    };
  }

  function requestApiOriginPermission(baseUrl: string): Promise<boolean> {
    const validation = validateBaseUrl(baseUrl);
    if (!validation.valid) {
      return Promise.reject(new Error(validation.message ?? 'Invalid Base URL.'));
    }
    return chrome.permissions.request({ origins: [hostPermissionPattern(baseUrl)] });
  }

  async function saveSettingsAction(clearKey = false): Promise<void> {
    const response = await send({
      type: 'save-settings',
      settings: settingsFromForm(),
      clearApiKey: clearKey
    });
    if (!response.ok || !response.settings) throw new Error(response.message ?? 'Settings could not be saved.');
    state.settings = response.settings;
    for (const tier of Object.keys(maxOutputDrafts) as TierId[]) delete maxOutputDrafts[tier];
    state.hasApiKey = clearKey ? false : Boolean(byId<HTMLInputElement>('apiKey').value.trim()) || state.hasApiKey;
    settingsDirty = false;
    if (!state.settings.rememberApiKey) byId<HTMLInputElement>('apiKey').value = '';
    selectedTier = state.settings.defaultTier;
    await refreshState();
    showToast(copy('saved'), 'success');
  }

  async function refreshState(): Promise<void> {
    const response = await send({ type: 'get-state' });
    if (!response.ok || !response.state) throw new Error(response.message ?? 'State could not be loaded.');
    state = response.state;
    selectedTier = state.settings.defaultTier;
    optimisticRunning = state.running;
    render();
  }

  async function clearSessionAction(): Promise<void> {
    if (sessionSaveTimer) {
      clearTimeout(sessionSaveTimer);
      sessionSaveTimer = undefined;
    }
    await sessionWriteChain;
    const response = await send({ type: 'clear-session' });
    if (!response.ok) throw new Error(response.message ?? 'Could not clear session.');
    state.session = createDefaultSession();
    state.running = false;
    optimisticRunning = false;
    activeVersionId = undefined;
    showDiff = false;
    render();
  }

  async function optimize(): Promise<void> {
    const permissionGranted = await requestApiOriginPermission(state.settings.baseUrl);
    if (!permissionGranted) {
      showToast(
        uiLanguage() === 'zh' ? '未授予 API 域名权限。' : 'API domain permission was not granted.',
        'error'
      );
      return;
    }
    if ((selectedTier === 'advanced' || selectedTier === 'publish') && !state.settings.multiCallConsent) {
      const consent = await requestMultiCallConsent();
      if (!consent.approved) return;
      if (consent.remember) {
        const response = await send({ type: 'set-multicall-consent', value: true });
        if (!response.ok || !response.settings) {
          throw new Error(response.message ?? 'Could not save multi-stage consent.');
        }
        state.settings = response.settings;
      }
    }
    const original = byId<HTMLTextAreaElement>('originalInput').value;
    const result = byId<HTMLTextAreaElement>('resultSource').value;
    const useEditedResult =
      !state.session.memoryResetPending && state.session.resultDirty && Boolean(result.trim());
    const currentInput = useEditedResult ? result : original;
    state.session = {
      ...state.session,
      baselineInput: original,
      currentInput,
      result,
      resultDirty: useEditedResult,
      lastRun: undefined
    };
    ensurePortConnected();
    startingOptimisticRun = true;
    try {
      await send({ type: 'save-session', session: state.session });
      activeVersionId = undefined;
      optimisticRunning = true;
      optimisticStartedAt = Date.now();
      lastRunUpdateAt = Date.now();
      render();
      const response = await send({ type: 'start-run', tier: selectedTier, session: state.session });
      if (!response.ok) {
        optimisticRunning = false;
        optimisticStartedAt = undefined;
        showToast(response.message ?? 'Could not start optimization.', 'error');
        render();
      }
    } finally {
      startingOptimisticRun = false;
    }
  }

  function requestMultiCallConsent(): Promise<MultiCallConsent> {
    const dialog = byId<HTMLDialogElement>('multiCallDialog');
    const description = byId('multiCallDescription');
    const remember = byId<HTMLInputElement>('rememberMultiCall');
    description.textContent = `${copy('multiCallDescription')} ${TIER_DEFINITIONS[selectedTier].label[uiLanguage()]} · ${CALL_CAP} calls max.`;
    remember.checked = false;
    return new Promise((resolve) => {
      let settled = false;
      let cleanup = (): void => undefined;
      const settle = (value: MultiCallConsent): void => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
        if (dialog.open) dialog.close();
      };
      const cancel = (): void => settle({ approved: false, remember: false });
      const continueButton = byId('continueMultiCall');
      const cancelButton = byId('cancelMultiCall');
      const onContinue = (): void => settle({ approved: true, remember: remember.checked });
      const onCancel = (): void => cancel();
      const onClose = (): void => cancel();
      continueButton.addEventListener('click', onContinue);
      cancelButton.addEventListener('click', onCancel);
      dialog.addEventListener('close', onClose);
      cleanup = () => {
        continueButton.removeEventListener('click', onContinue);
        cancelButton.removeEventListener('click', onCancel);
        dialog.removeEventListener('close', onClose);
      };
      dialog.showModal();
    });
  }

  async function handleFiles(files: FileList | File[]): Promise<void> {
    const incoming = Array.from(files);
    for (const file of incoming) {
      const validExtension = /\.(txt|md|json)$/iu.test(file.name);
      if (!validExtension) {
        showToast(`${file.name}: TXT, MD, or JSON only.`, 'error');
        continue;
      }
      if (file.size > MAX_REFERENCE_FILE_BYTES) {
        showToast(`${file.name}: file is larger than ${formatBytes(MAX_REFERENCE_FILE_BYTES)}.`, 'error');
        continue;
      }
      const content = await file.text();
      const reference: ReferenceFile = {
        id: `${file.name}-${file.lastModified}-${crypto.randomUUID()}`,
        name: file.name,
        content,
        size: file.size,
        type: file.type || 'text/plain',
        addedAt: Date.now()
      };
      state.session.references = [...state.session.references, reference];
    }
    queueSessionSave();
    render();
  }

  function bindEvents(): void {
    document.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((button) => {
      button.addEventListener('click', () => {
        activeView = button.dataset.view as ViewId;
        render();
      });
    });

    byId('openWorkspace').addEventListener('click', () => {
      void chrome.runtime.openOptionsPage();
    });
    byId('toggleLanguage').addEventListener('click', () => {
      const nextLanguage: PersistedSettings['uiLanguage'] = uiLanguage() === 'zh' ? 'en' : 'zh';
      byId<HTMLSelectElement>('uiLanguage').value = nextLanguage;
      state.settings.uiLanguage = nextLanguage;
      settingsDirty = true;
      render();
      void saveSettingsAction().catch((error: unknown) => {
        showToast(error instanceof Error ? error.message : 'Could not save language preference.', 'error');
      });
    });
    byId('toggleTheme').addEventListener('click', () => {
      const nextTheme: PersistedSettings['theme'] =
        document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
      byId<HTMLSelectElement>('theme').value = nextTheme;
      state.settings.theme = nextTheme;
      settingsDirty = true;
      render();
      void saveSettingsAction().catch((error: unknown) => {
        showToast(error instanceof Error ? error.message : 'Could not save theme preference.', 'error');
      });
    });
    byId<HTMLTextAreaElement>('originalInput').addEventListener('input', (event) => {
      const value = (event.target as HTMLTextAreaElement).value;
      const hadResult = Boolean(state.session.result);
      state.session.baselineInput = value;
      state.session.currentInput = value;
      state.session.resultDirty = false;
      if (hadResult) state.session.memoryResetPending = true;
      persistSessionNow();
      renderPromptInput();
      renderResult();
      renderRun();
      resizeEditors();
    });
    byId('clearInput').addEventListener('click', () => {
      if (!state.session.baselineInput && !state.session.result) return;
      activeVersionId = undefined;
      state.session.baselineInput = '';
      state.session.currentInput = '';
      state.session.result = '';
      state.session.resultDirty = false;
      state.session.memoryResetPending = true;
      state.session.lastRun = undefined;
      showDiff = false;
      persistSessionNow();
      render();
      byId<HTMLTextAreaElement>('originalInput').focus();
      showToast(copy('inputCleared'), 'info');
    });
    byId<HTMLSelectElement>('tierSelect').addEventListener('change', (event) => {
      selectedTier = (event.target as HTMLSelectElement).value as TierId;
      state.settings.defaultTier = selectedTier;
      byId<HTMLSelectElement>('defaultTier').value = selectedTier;
      render();
      void send({ type: 'set-default-tier', tier: selectedTier }).catch((error: unknown) => {
        showToast(error instanceof Error ? error.message : 'Could not remember the selected tier.', 'error');
      });
    });
    byId<HTMLTextAreaElement>('resultSource').addEventListener('input', (event) => {
      const value = (event.target as HTMLTextAreaElement).value;
      state.session.result = value;
      state.session.currentInput = value;
      state.session.resultDirty = true;
      persistSessionNow();
      renderResult();
      renderHistory();
      renderRun();
    });
    byId('previewMode').addEventListener('click', () => {
      resultMode = 'preview';
      renderResult();
    });
    byId('sourceMode').addEventListener('click', () => {
      resultMode = 'source';
      renderResult();
    });
    window.addEventListener('resize', resizeEditors);
    window.addEventListener('pagehide', persistSessionNow);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') persistSessionNow();
    });
    byId('copyResult').addEventListener('click', async () => {
      if (!state.session.result) return;
      await navigator.clipboard.writeText(state.session.result);
      showToast(copy('copied'), 'success');
    });
    byId('clearResult').addEventListener('click', () => {
      if (!state.session.result) return;
      activeVersionId = undefined;
      state.session.result = '';
      state.session.currentInput = state.session.baselineInput;
      state.session.resultDirty = false;
      queueSessionSave();
      showDiff = false;
      showToast(copy('resultCleared'), 'success');
      render();
    });
    byId('newSession').addEventListener('click', () => {
      if (!window.confirm(uiLanguage() === 'zh' ? '清空当前会话数据？' : 'Clear current session data?')) return;
      void clearSessionAction().catch((error: unknown) => {
        showToast(error instanceof Error ? error.message : 'Could not clear session.', 'error');
      });
    });
    byId('clearSession').addEventListener('click', () => {
      if (!window.confirm(uiLanguage() === 'zh' ? '清空当前会话数据？' : 'Clear current session data?')) return;
      void clearSessionAction().catch((error: unknown) => {
        showToast(error instanceof Error ? error.message : 'Could not clear session.', 'error');
      });
    });
    byId('toggleDiff').addEventListener('click', () => {
      showDiff = !showDiff;
      renderDiff();
    });
    byId('optimizeAction').addEventListener('click', () => {
      void optimize().catch((error: unknown) => {
        optimisticRunning = false;
        showToast(error instanceof Error ? error.message : 'Could not start optimization.', 'error');
        render();
      });
    });
    byId('cancelRun').addEventListener('click', () => {
      void send({ type: 'cancel-run', runId: state.session.lastRun?.id }).catch((error: unknown) => {
        showToast(error instanceof Error ? error.message : 'Could not cancel the run.', 'error');
      });
    });
    byId('memoryEnabled').addEventListener('change', (event) => {
      state.session.memoryEnabled = (event.target as HTMLInputElement).checked;
      queueSessionSave();
    });
    byId('sceneOverride').addEventListener('change', (event) => {
      state.session.sceneOverride = (event.target as HTMLSelectElement).value as SessionState['sceneOverride'];
      persistSessionNow();
    });
    byId('outputLanguageOverride').addEventListener('change', (event) => {
      state.session.outputLanguageOverride = (event.target as HTMLSelectElement).value as SessionState['outputLanguageOverride'];
      queueSessionSave();
    });
    byId('sessionExtraInstruction').addEventListener('input', (event) => {
      state.session.sessionExtraInstruction = (event.target as HTMLTextAreaElement).value;
      queueSessionSave();
    });
    byId('globalExtraInstruction').addEventListener('input', () => {
      settingsDirty = true;
    });
    byId('addFilesButton').addEventListener('click', () => byId<HTMLInputElement>('fileInput').click());
    byId('fileInput').addEventListener('change', (event) => {
      const files = (event.target as HTMLInputElement).files;
      if (files) void handleFiles(files);
    });
    const dropZone = byId('dropZone');
    dropZone.addEventListener('click', () => byId<HTMLInputElement>('fileInput').click());
    dropZone.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        byId<HTMLInputElement>('fileInput').click();
      }
    });
    dropZone.addEventListener('dragover', (event) => {
      event.preventDefault();
      dropZone.dataset.dragging = 'true';
    });
    dropZone.addEventListener('dragleave', () => {
      dropZone.dataset.dragging = 'false';
    });
    dropZone.addEventListener('drop', (event) => {
      event.preventDefault();
      dropZone.dataset.dragging = 'false';
      if (event.dataTransfer?.files) void handleFiles(event.dataTransfer.files);
    });

    document.querySelectorAll<HTMLInputElement | HTMLSelectElement>('#panel-settings input, #panel-settings select').forEach((field) => {
      field.addEventListener('input', () => {
        if (field.id === 'maxOutput') {
          const raw = (field as HTMLInputElement).value.trim();
          const value = Number(raw);
          if (raw && Number.isFinite(value)) {
            maxOutputDrafts[selectedTier] = value;
          } else {
            delete maxOutputDrafts[selectedTier];
          }
          return;
        }
        settingsDirty = true;
      });
      field.addEventListener('change', () => {
        if (field.id === 'maxOutput') return;
        settingsDirty = true;
        if (field.id === 'uiLanguage') {
          state.settings.uiLanguage = field.value as PersistedSettings['uiLanguage'];
          render();
        } else if (field.id === 'theme') {
          state.settings.theme = field.value as PersistedSettings['theme'];
          applyTheme();
        } else if (field.id === 'defaultTier') {
          selectedTier = field.value as TierId;
          state.settings.defaultTier = selectedTier;
          render();
        }
      });
    });
    byId('saveSettings').addEventListener('click', () => {
      void saveSettingsAction().catch((error: unknown) => {
        showToast(error instanceof Error ? error.message : 'Could not save settings.', 'error');
      });
    });
    byId('testConnection').addEventListener('click', () => {
      void (async () => {
        const settings = settingsFromForm();
        const permissionGranted = await requestApiOriginPermission(settings.baseUrl);
        if (!permissionGranted) {
          throw new Error(
            uiLanguage() === 'zh' ? '未授予 API 域名权限。' : 'API domain permission was not granted.'
          );
        }
        const response = await send({ type: 'test-connection', settings });
        if (!response.ok) throw new Error(response.message ?? 'Connection test failed.');
        settingsDirty = false;
        await refreshState();
        showToast(response.message ?? copy('testPassed'), 'success');
      })().catch((error: unknown) => {
        showToast(error instanceof Error ? error.message : 'Connection test failed.', 'error');
      });
    });
    byId('clearApiKey').addEventListener('click', () => {
      void saveSettingsAction(true).catch((error: unknown) => {
        showToast(error instanceof Error ? error.message : 'Could not clear the Key.', 'error');
      });
    });
    byId('revokeOrigin').addEventListener('click', () => {
      void send({ type: 'revoke-origin' })
        .then(() => showToast('API domain permission revoked.', 'info'))
        .catch((error: unknown) => showToast(error instanceof Error ? error.message : 'Could not revoke permission.', 'error'));
    });
  }

  function handlePortMessage(message: ServerMessage): void {
    if (message.type === 'state') {
      if (startingOptimisticRun && !message.state.running) {
        // Ignore the broadcast triggered by our own pre-run save-session before start-run kicks off.
        return;
      }
      const unchanged =
        !portHydrated &&
        !message.state.running &&
        JSON.stringify(message.state) === JSON.stringify(state);
      portHydrated = true;
      if (unchanged) return;
      state = message.state;
      if (
        activeVersionId &&
        !state.session.versions.some((version) => version.id === activeVersionId)
      ) {
        activeVersionId = undefined;
      }
      selectedTier = state.settings.defaultTier;
      optimisticRunning = state.running;
      if (!state.running) optimisticStartedAt = undefined;
      lastRunUpdateAt = Date.now();
      render();
    } else if (message.type === 'run-state') {
      lastRunUpdateAt = Date.now();
      state.session.lastRun = message.run;
      state.running = message.run.status === 'running';
      optimisticRunning = state.running;
      if (!state.running) optimisticStartedAt = undefined;
      if (message.run.status === 'succeeded' && message.run.output) {
        state.session.result = message.run.output;
        state.session.currentInput = message.run.output;
        state.session.resultDirty = false;
        renderPromptInput();
        renderRun();
        renderResult();
      } else if (message.run.status === 'failed' && message.run.output) {
        // Preserve any generated/repaired draft so the user can inspect or copy it.
        state.session.result = message.run.output;
        state.session.resultDirty = true;
        renderPromptInput();
        renderRun();
        renderResult();
      } else if (message.run.status === 'running') {
        scheduleStreamRender();
      } else {
        renderPromptInput();
        renderRun();
        renderResult();
      }
    } else if (message.type === 'toast') {
      if (message.level === 'error') {
        optimisticRunning = false;
        optimisticStartedAt = undefined;
      }
      showToast(message.message, message.level);
      renderRun();
    }
  }

  function ensurePortConnected(): void {
    if (port) return;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
    }
    try {
      const nextPort = chrome.runtime.connect({ name: `prompt-forge-${surface}` });
      port = nextPort;
      nextPort.onMessage.addListener(handlePortMessage);
      nextPort.onDisconnect.addListener(() => {
        if (port === nextPort) port = undefined;
        if (!reconnectTimer) {
          reconnectTimer = setTimeout(() => {
            reconnectTimer = undefined;
            if (optimisticRunning || state.running) ensurePortConnected();
          }, 800);
        }
      });
    } catch {
      port = undefined;
    }
  }

  window.addEventListener('pagehide', () => {
    syncProgressTimer(false);
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
    }
    if (streamRenderFrame !== undefined) {
      window.cancelAnimationFrame(streamRenderFrame);
      streamRenderFrame = undefined;
    }
    if (previewRenderFrame !== undefined) {
      window.cancelAnimationFrame(previewRenderFrame);
      previewRenderFrame = undefined;
    }
  });

  buildShell();
  renderTierSelect();
  byId<HTMLSelectElement>('defaultTier').replaceChildren();
  (Object.keys(TIER_DEFINITIONS) as TierId[]).forEach((tierId) => {
    const option = document.createElement('option');
    option.value = tierId;
    option.dataset.tierOption = tierId;
    option.textContent = TIER_DEFINITIONS[tierId].label[uiLanguage()];
    byId<HTMLSelectElement>('defaultTier').append(option);
  });
  bindEvents();
  render();

  // Hydrate directly from extension storage so the popup renders immediately without waiting
  // for a sleeping MV3 service worker to cold-start, then connect the live port after first paint.
  void getPublicState()
    .then((initial) => {
      if (portHydrated || lastRunUpdateAt > 0 || startingOptimisticRun) return;
      state = initial;
      selectedTier = state.settings.defaultTier;
      optimisticRunning = state.running;
      render();
    })
    .catch(() => undefined);

  window.requestAnimationFrame(() => {
    window.setTimeout(ensurePortConnected, 0);
  });
}
