import { ApiError, createChatCompletion, isTransientError, parseJsonObject, type ApiConfig } from './api';
import {
  CALL_CAP,
  MAX_MEMORY_ENTRIES,
  MAX_MEMORY_OUTPUT_CHARS,
  PLANNING_CONCURRENCY,
  PLANNING_MAX_OUTPUT_TOKENS,
  SCENE_IDS
} from './constants';
import {
  buildPipelinePlan,
  canAppendRepair,
  chunkReferenceFile,
  createRunState,
  detectLanguage,
  detectSceneHeuristic,
  memoryWindows,
  prefilterReferenceChunks,
  shouldRunContextSelection,
  shouldRunTaskAnalysis,
  splitLeadingCommand,
  trimMemory,
  trimVersions,
  validateFinalOutput,
  type PipelineStagePlan
} from './pipeline';
import {
  buildAppendRepairMessages,
  buildFinalSystemPrompt,
  buildFinalUserMessage,
  buildJsonStageMessages,
  buildRepairMessages,
  type PromptContext
} from './prompts';
import type {
  MemoryEntry,
  PersistedSettings,
  ReferenceChunk,
  RunState,
  SceneId,
  SessionState,
  TierId,
  VersionRecord
} from './types';
import { diffLines } from './diff';
import { getStageCache, setStageCache } from './storage';

export interface RunRequest {
  runId: string;
  tier: TierId;
  session: SessionState;
  settings: PersistedSettings;
  apiKey: string;
  onUpdate: (state: RunState) => Promise<void> | void;
  signal: AbortSignal;
}

export interface RunResult {
  output: string;
  session: SessionState;
  run: RunState;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timeoutId = setTimeout(resolve, ms);
    const abort = () => {
      clearTimeout(timeoutId);
      reject(new ApiError('cancelled', 'The request was cancelled.'));
    };
    signal.addEventListener('abort', abort, { once: true });
  });
}

function fnv1aHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16);
}

function selectionFromJson(
  value: Record<string, unknown>,
  key: string
): { provided: boolean; ids: string[] } {
  if (!Array.isArray(value[key])) return { provided: false, ids: [] };
  return {
    provided: true,
    ids: (value[key] as unknown[]).filter((id): id is string => typeof id === 'string')
  };
}

function selectMemoryByIds(
  selection: { provided: boolean; ids: string[] },
  candidates: MemoryEntry[]
): MemoryEntry[] {
  if (selection.provided) {
    return candidates.filter((entry) => selection.ids.includes(entry.id));
  }
  return candidates.slice(0, 2);
}

function selectReferencesByIds(
  selection: { provided: boolean; ids: string[] },
  candidates: ReferenceChunk[]
): ReferenceChunk[] {
  if (selection.provided) {
    return candidates.filter((chunk) => selection.ids.includes(chunk.id));
  }
  return candidates.slice(0, 8);
}

function sceneFromJson(value: Record<string, unknown>): SceneId {
  return typeof value.scene === 'string' && (SCENE_IDS as readonly string[]).includes(value.scene)
    ? (value.scene as SceneId)
    : 'generic';
}

function summarizeEditDirection(previous: string, current: string): string | undefined {
  if (!previous || previous === current) return undefined;
  const diff = diffLines(previous, current);
  const added = diff.filter((line) => line.kind === 'added').slice(0, 3);
  const removed = diff.filter((line) => line.kind === 'removed').slice(0, 3);
  const parts = [
    added.length ? `Added: ${added.map((line) => line.text).join(' | ')}` : '',
    removed.length ? `Removed: ${removed.map((line) => line.text).join(' | ')}` : ''
  ].filter(Boolean);
  return parts.join('\n').slice(0, 1_000) || 'The user edited the previous result.';
}

function memoryEntryChars(entry: MemoryEntry): number {
  return (
    entry.input.length +
    Math.min(entry.output.length, MAX_MEMORY_OUTPUT_CHARS) +
    (entry.editDirection?.length ?? 0)
  );
}

function withMemoryBudget(memory: MemoryEntry[], contextBudget: number): MemoryEntry[] {
  const maxMemoryChars = Math.max(2_000, Math.round(contextBudget * 1.2));
  let used = 0;
  const selected: MemoryEntry[] = [];
  for (const entry of memory) {
    const size = memoryEntryChars(entry);
    if (used + size > maxMemoryChars && selected.length) break;
    selected.push(entry);
    used += size;
  }
  return selected;
}

function withContextBudget(
  chunks: ReferenceChunk[],
  memory: MemoryEntry[],
  input: string,
  contextBudget: number
): ReferenceChunk[] {
  const maxCharacters = Math.max(2_000, contextBudget * 4 - input.length * 2);
  let used = memory.reduce((total, entry) => total + memoryEntryChars(entry), 0);
  const selected: ReferenceChunk[] = [];
  for (const chunk of chunks) {
    if (used + chunk.content.length > maxCharacters && selected.length) break;
    selected.push(chunk);
    used += chunk.content.length;
  }
  return selected;
}

function markStage(
  run: RunState,
  stageId: string,
  status: RunState['stages'][number]['status'],
  options: { cached?: boolean } = {}
): void {
  const stage = run.stages.find((item) => item.id === stageId);
  if (!stage) return;
  stage.status = status;
  if (options.cached !== undefined) stage.cached = options.cached;
  if (status === 'running') {
    stage.startedAt = Date.now();
    run.currentStageId = stageId;
  } else if (stage.startedAt) {
    stage.elapsedMs = Date.now() - stage.startedAt;
  }
  run.updatedAt = Date.now();
}

function checkAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new ApiError('cancelled', 'The request was cancelled.');
}

export async function executeOptimization(request: RunRequest): Promise<RunResult> {
  const { tier, settings, onUpdate } = request;
  const pipelineController = new AbortController();
  const forwardAbort = () => pipelineController.abort();
  request.signal.addEventListener('abort', forwardAbort, { once: true });
  if (request.signal.aborted) pipelineController.abort();
  const signal = pipelineController.signal;
  const session = structuredClone(request.session);
  const source = (session.currentInput || session.baselineInput).trim();
  if (!source) throw new ApiError('configuration', 'A prompt is required before optimizing.');

  const detectedLanguage = session.outputLanguageOverride === 'auto'
    ? detectLanguage(source).language
    : session.outputLanguageOverride;
  const hasMemory =
    session.memoryEnabled && session.memory.length > 0 && !session.memoryResetPending;
  const hasReferences = session.references.length > 0;
  const plan = buildPipelinePlan(tier, hasMemory, hasReferences, CALL_CAP);
  const run = createRunState(request.runId, tier, plan, detectedLanguage);
  let callCount = 0;
  let selectedMemory: MemoryEntry[] = [];
  let selectedReferences: ReferenceChunk[] = [];
  let analysis: Record<string, unknown> = {};
  let scene: SceneId = session.sceneOverride === 'auto' ? 'generic' : session.sceneOverride;
  const allMemory = hasMemory ? memoryWindows(session.memory, tier).flat() : [];
  const allReferences = hasReferences
    ? session.references.flatMap((file) => chunkReferenceFile(file))
    : [];
  const prefixSplit = splitLeadingCommand(source, settings.preserveLeadingCommand);
  const currentBody = prefixSplit.body.trim();
  if (session.sceneOverride !== 'auto') {
    run.detectedScene = session.sceneOverride;
  } else if (tier === 'standard') {
    const localScene = detectSceneHeuristic(currentBody);
    if (localScene.confidence === 'high') {
      scene = localScene.scene;
      run.detectedScene = scene;
    }
  }
  const apiConfig: ApiConfig = {
    baseUrl: settings.baseUrl,
    apiKey: request.apiKey,
    model: settings.model
  };

  let throttleTimer: ReturnType<typeof setTimeout> | undefined;
  const clearThrottle = (): void => {
    if (throttleTimer) {
      clearTimeout(throttleTimer);
      throttleTimer = undefined;
    }
  };

  const update = async () => {
    clearThrottle();
    run.callCount = callCount;
    run.updatedAt = Date.now();
    await onUpdate(structuredClone(run));
  };

  const scheduleUpdate = (): void => {
    if (throttleTimer) return;
    throttleTimer = setTimeout(() => {
      throttleTimer = undefined;
      void onUpdate(structuredClone({ ...run, callCount, updatedAt: Date.now() }));
    }, 100);
  };

  const callStage = async (
    stage: PipelineStagePlan,
    messages: Parameters<typeof createChatCompletion>[1],
    stream: boolean,
    callbacks: {
      onDelta?: (delta: string) => void;
      onActivity?: (kind: 'reasoning' | 'content') => void;
    } = {}
  ): Promise<string> => {
    checkAborted(signal);
    if (callCount >= plan.callCap) {
      throw new ApiError('protocol', 'The pipeline call cap was reached before this stage.', {
        retryable: false
      });
    }

    const maxOutputTokens =
      stage.kind === 'json'
        ? Math.min(PLANNING_MAX_OUTPUT_TOKENS, settings.maxOutputTokens[tier])
        : settings.maxOutputTokens[tier];

    let attempt = 0;
    while (true) {
      checkAborted(signal);
      callCount += 1;
      await update();
      try {
        const result = await createChatCompletion(apiConfig, messages, {
          stream,
          temperature: settings.temperature,
          maxOutputTokens,
          timeoutMs: settings.requestTimeoutMs,
          signal,
          onDelta: callbacks.onDelta,
          onActivity: callbacks.onActivity
        });
        return result.content;
      } catch (error) {
        if (error instanceof ApiError && error.kind === 'cancelled') throw error;
        if (isTransientError(error) && attempt === 0 && callCount < plan.callCap) {
          attempt += 1;
          await sleep(600, signal);
          continue;
        }
        throw error;
      }
    }
  };

  const pipelineDeadline = Date.now() + settings.pipelineTimeoutMs;
  let pipelineTimedOut = false;
  const timeoutId = setTimeout(() => {
    pipelineTimedOut = true;
    pipelineController.abort();
  }, settings.pipelineTimeoutMs);

  try {
    run.status = 'running';
    run.phase = plan.stages.some((stage) => stage.id !== 'final') ? 'planning' : 'waiting';
    run.lastActivityAt = Date.now();
    await update();
    const planningStages = plan.stages.filter((stage) => stage.id !== 'final');
    const finalStage = plan.stages.find((stage) => stage.id === 'final');

    const planningContext = (): PromptContext => ({
      tier,
      input: currentBody,
      baseline: session.baselineInput || source,
      memory: allMemory,
      references: prefilterReferenceChunks(allReferences, currentBody),
      outputLanguage: detectedLanguage,
      scene,
      globalExtraInstruction: settings.globalExtraInstruction,
      sessionExtraInstruction: session.sessionExtraInstruction,
      analysis
    });

    const applyStageResult = (
      stageId: string,
      json: Record<string, unknown>,
      referenceCandidates: ReferenceChunk[]
    ): void => {
      if (stageId === 'scene-intent') {
        scene = session.sceneOverride === 'auto' ? sceneFromJson(json) : session.sceneOverride;
        run.detectedScene = scene;
      } else if (stageId === 'context-selection') {
        selectedMemory = withMemoryBudget(
          selectMemoryByIds(selectionFromJson(json, 'memoryIncludeIds'), allMemory),
          settings.contextBudget
        );
        selectedReferences = withContextBudget(
          selectReferencesByIds(selectionFromJson(json, 'referenceIncludeIds'), referenceCandidates),
          selectedMemory,
          currentBody,
          settings.contextBudget
        );
      } else {
        analysis = { ...analysis, [stageId]: json };
      }
    };

    const runPlanningStage = async (stage: PipelineStagePlan): Promise<void> => {
      checkAborted(signal);
      if (Date.now() > pipelineDeadline) {
        throw new ApiError('timeout', 'The optimization pipeline timed out.', { retryable: false });
      }
      run.phase = 'planning';
      run.lastActivityAt = Date.now();
      markStage(run, stage.id, 'running');
      await update();

      if (stage.id === 'scene-intent') {
        if (session.sceneOverride !== 'auto') {
          scene = session.sceneOverride;
          run.detectedScene = scene;
          markStage(run, stage.id, 'skipped');
          await update();
          return;
        }
        const heuristic = detectSceneHeuristic(currentBody);
        if (heuristic.confidence === 'high') {
          scene = heuristic.scene;
          run.detectedScene = scene;
          markStage(run, stage.id, 'skipped');
          await update();
          return;
        }
      }

      if (stage.id === 'context-selection') {
        const referenceCandidates = prefilterReferenceChunks(allReferences, currentBody);
        if (!shouldRunContextSelection(allMemory, referenceCandidates, settings.contextBudget)) {
          selectedMemory = withMemoryBudget(allMemory, settings.contextBudget);
          selectedReferences = withContextBudget(
            referenceCandidates,
            selectedMemory,
            currentBody,
            settings.contextBudget
          );
          markStage(run, stage.id, 'skipped');
          await update();
          return;
        }
      }

      if (stage.id === 'task-analysis' && !shouldRunTaskAnalysis(currentBody, hasMemory || hasReferences)) {
        markStage(run, stage.id, 'skipped');
        await update();
        return;
      }

      const context = planningContext();
      const cacheKey = fnv1aHash(
        JSON.stringify([
          stage.id,
          tier,
          currentBody,
          settings.model,
          settings.baseUrl,
          scene,
          stage.id === 'context-selection' ? allMemory : [],
          stage.id === 'context-selection' ? context.references : []
        ])
      );
      const cached = await getStageCache(cacheKey);
      let json: Record<string, unknown>;
      let fromCache = false;
      if (cached) {
        json = cached;
        fromCache = true;
      } else {
        const jsonText = await callStage(stage, buildJsonStageMessages(stage.id, context), false);
        json = parseJsonObject(jsonText);
        await setStageCache(cacheKey, json);
      }
      applyStageResult(stage.id, json, context.references);
      run.lastActivityAt = Date.now();
      markStage(run, stage.id, 'done', { cached: fromCache });
      await update();
    };

    // Planning stages are independent model calls, so overlap them instead of
    // paying their round trips back to back.
    const runPlanningStages = async (stages: PipelineStagePlan[]): Promise<void> => {
      let cursor = 0;
      let failure: unknown;
      const worker = async (): Promise<void> => {
        while (cursor < stages.length && !failure) {
          const stage = stages[cursor];
          cursor += 1;
          try {
            await runPlanningStage(stage);
          } catch (error) {
            failure = error;
            throw error;
          }
        }
      };
      const workers = Array.from(
        { length: Math.min(PLANNING_CONCURRENCY, stages.length) },
        () => worker()
      );
      await Promise.all(workers);
    };

    const runFinalStage = async (stage: PipelineStagePlan): Promise<void> => {
      checkAborted(signal);
      if (Date.now() > pipelineDeadline) {
        throw new ApiError('timeout', 'The optimization pipeline timed out.', { retryable: false });
      }
      run.phase = settings.stream ? 'waiting' : 'streaming';
      run.receivedChars = 0;
      run.lastActivityAt = Date.now();
      markStage(run, stage.id, 'running');
      await update();
      const context: PromptContext = {
        tier,
        input: currentBody,
        baseline: session.baselineInput || source,
        memory: selectedMemory,
        references: withContextBudget(
          selectedReferences,
          selectedMemory,
          currentBody,
          settings.contextBudget
        ),
        outputLanguage: detectedLanguage,
        scene,
        globalExtraInstruction: settings.globalExtraInstruction,
        sessionExtraInstruction: session.sessionExtraInstruction,
        analysis
      };
      let partial = '';
      const finalResult = await callStage(
        stage,
        [
          { role: 'system', content: buildFinalSystemPrompt(context) },
          { role: 'user', content: buildFinalUserMessage(context) }
        ],
        settings.stream,
        {
          onActivity: (kind) => {
            run.phase = kind === 'reasoning' ? 'thinking' : 'streaming';
            run.lastActivityAt = Date.now();
            if (kind === 'reasoning') scheduleUpdate();
          },
          onDelta: (delta) => {
            partial += delta;
            run.phase = 'streaming';
            run.output = prefixSplit.prefix ? `${prefixSplit.prefix} ${partial}` : partial;
            run.receivedChars = partial.length;
            run.lastActivityAt = Date.now();
            scheduleUpdate();
          }
        }
      );
      const candidate = prefixSplit.prefix ? `${prefixSplit.prefix} ${finalResult.trim()}` : finalResult.trim();
      let accepted = candidate;
      run.output = candidate;
      run.receivedChars = candidate.length;
      const validation = validateFinalOutput(tier, candidate, currentBody);
      let missingElements = validation.missingElements;
      if (validation.formatIssues.length > 0) {
        const appendMode = tier === 'publish' && canAppendRepair(validation);
        const repairStage: PipelineStagePlan = {
          id: 'format-repair',
          kind: 'final',
          label: appendMode
            ? { zh: '续写补全缺失章节', en: 'Continue missing tail sections' }
            : { zh: '修复输出格式', en: 'Repair output format' }
        };
        run.stages.push({ id: repairStage.id, label: repairStage.label.en, status: 'pending' });
        run.phase = 'repairing';
        run.receivedChars = appendMode ? candidate.length : 0;
        run.lastActivityAt = Date.now();
        markStage(run, repairStage.id, 'running');
        await update();
        partial = '';
        const repairMessages = appendMode
          ? buildAppendRepairMessages(
              context,
              candidate,
              validation.missingChapters,
              validation.missingSelfReview
            )
          : buildRepairMessages(context, candidate, validation.formatIssues);
        const repaired = await callStage(repairStage, repairMessages, settings.stream, {
          onActivity: (kind) => {
            run.phase = kind === 'reasoning' ? 'thinking' : 'repairing';
            run.lastActivityAt = Date.now();
            if (kind === 'reasoning') scheduleUpdate();
          },
          onDelta: (delta) => {
            partial += delta;
            run.phase = 'repairing';
            run.output = appendMode
              ? `${candidate}\n\n${partial}`
              : prefixSplit.prefix
                ? `${prefixSplit.prefix} ${partial}`
                : partial;
            run.receivedChars = run.output.length;
            run.lastActivityAt = Date.now();
            scheduleUpdate();
          }
        });
        const repairedCandidate = appendMode
          ? `${candidate}\n\n${repaired.trim()}`
          : prefixSplit.prefix
            ? `${prefixSplit.prefix} ${repaired.trim()}`
            : repaired.trim();
        const repairedValidation = validateFinalOutput(tier, repairedCandidate, currentBody);
        if (repairedValidation.formatIssues.length) {
          run.output = repairedCandidate || candidate;
          markStage(run, repairStage.id, 'failed');
          throw new ApiError(
            'protocol',
            `The model output did not satisfy the ${tier} contract: ${repairedValidation.formatIssues.join(' ')}`,
            { retryable: false }
          );
        }
        missingElements = repairedValidation.missingElements;
        accepted = repairedCandidate;
        run.output = accepted;
        run.receivedChars = accepted.length;
        markStage(run, repairStage.id, 'done');
      }
      if (missingElements.length) run.warning = missingElements.slice(0, 8).join(', ');
      markStage(run, stage.id, 'done');
      await update();
    };

    const sceneStage = planningStages.find((stage) => stage.id === 'scene-intent');
    const remainingPlanningStages = planningStages.filter((stage) => stage.id !== 'scene-intent');
    if (sceneStage) await runPlanningStage(sceneStage);
    await runPlanningStages(remainingPlanningStages);
    if (finalStage) await runFinalStage(finalStage);
    const output = run.output?.trim();
    if (!output) throw new ApiError('protocol', 'The pipeline completed without a result.');
    run.status = 'succeeded';
    run.phase = undefined;
    run.currentStageId = undefined;
    run.updatedAt = Date.now();
    const now = Date.now();
    const memoryEntry: MemoryEntry = {
      id: `${request.runId}-memory`,
      tier,
      input: source,
      output,
      editDirection: summarizeEditDirection(session.result, source),
      createdAt: now
    };
    const version: VersionRecord = {
      id: `${request.runId}-version`,
      baseline: session.baselineInput || source,
      input: source,
      result: output,
      tier,
      createdAt: now
    };
    session.baselineInput = session.baselineInput || source;
    session.currentInput = source;
    session.result = output;
    session.resultDirty = false;
    session.versions = trimVersions([version, ...session.versions]);
    if (session.memoryEnabled) {
      session.memory = session.memoryResetPending
        ? [memoryEntry]
        : trimMemory([...session.memory, memoryEntry]).slice(-MAX_MEMORY_ENTRIES);
    }
    session.memoryResetPending = false;
    session.lastRun = structuredClone(run);
    await update();
    return { output, session, run };
  } catch (error) {
    clearThrottle();
    // Stop sibling planning calls that are still in flight.
    pipelineController.abort();
    if (pipelineTimedOut) {
      error = new ApiError('timeout', 'The optimization pipeline timed out.', { retryable: false });
    }
    if (error instanceof ApiError && error.kind === 'cancelled') {
      run.status = 'cancelled';
      run.error = undefined;
    } else {
      run.status = 'failed';
      run.error = error instanceof Error ? error.message : 'The optimization failed.';
    }
    for (const stage of run.stages) {
      if (stage.status === 'running') stage.status = 'failed';
    }
    run.phase = undefined;
    run.currentStageId = undefined;
    run.updatedAt = Date.now();
    session.lastRun = structuredClone(run);
    await update();
    throw error;
  } finally {
    clearThrottle();
    clearTimeout(timeoutId);
    request.signal.removeEventListener('abort', forwardAbort);
  }
}
