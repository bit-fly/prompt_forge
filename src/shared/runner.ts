import { ApiError, createChatCompletion, isTransientError, parseJsonObject, type ApiConfig } from './api';
import { CALL_CAP, MAX_MEMORY_ENTRIES, PLANNING_CONCURRENCY, TIER_DEFINITIONS } from './constants';
import {
  buildPipelinePlan,
  createRunState,
  detectSceneHeuristic,
  memoryWindows,
  prefilterReferenceChunks,
  splitLeadingCommand,
  trimMemory,
  trimVersions,
  validateFinalOutput,
  type PipelineStagePlan
} from './pipeline';
import {
  buildFinalSystemPrompt,
  buildFinalUserMessage,
  buildJsonStageMessages,
  buildRepairMessages,
  buildReviseMessages,
  type ReviewIssue,
  type PromptContext
} from './prompts';
import type {
  MemoryEntry,
  PersistedSettings,
  ReferenceChunk,
  RunState,
  SessionState,
  TierId,
  VersionRecord
} from './types';
import { chunkReferenceFile, detectLanguage } from './pipeline';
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

function safeString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function fnv1aHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16);
}

function idsFromJson(value: Record<string, unknown>, key: string): string[] {
  return Array.isArray(value[key])
    ? (value[key] as unknown[]).filter((id): id is string => typeof id === 'string')
    : [];
}

function selectMemoryByIds(ids: string[], candidates: MemoryEntry[]): MemoryEntry[] {
  const selected = candidates.filter((entry) => ids.includes(entry.id));
  return selected.length ? selected : candidates.slice(0, 3);
}

function selectReferencesByIds(ids: string[], candidates: ReferenceChunk[]): ReferenceChunk[] {
  const selected = candidates.filter((chunk) => ids.includes(chunk.id));
  return selected.length ? selected : candidates.slice(0, 12);
}

function sceneFromJson(value: Record<string, unknown>): 'software' | 'game' | 'generic' {
  return value.scene === 'software' || value.scene === 'game' || value.scene === 'generic'
    ? value.scene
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

function withContextBudget(
  chunks: ReferenceChunk[],
  memory: MemoryEntry[],
  input: string,
  contextBudget: number
): ReferenceChunk[] {
  const maxCharacters = Math.max(2_000, contextBudget * 4 - input.length * 2);
  let used = memory.reduce((total, entry) => total + entry.input.length + entry.output.length, 0);
  const selected: ReferenceChunk[] = [];
  for (const chunk of chunks) {
    if (used + chunk.content.length > maxCharacters && selected.length) break;
    selected.push(chunk);
    used += chunk.content.length;
  }
  return selected;
}

function stageCandidateText(
  stage: PipelineStagePlan,
  memory: MemoryEntry[],
  references: ReferenceChunk[],
  analysis: Record<string, unknown>
): string {
  if (stage.id === 'memory-relevance') {
    return JSON.stringify(
      memory.map((entry) => ({
        id: entry.id,
        input: entry.input,
        output: entry.output,
        editDirection: entry.editDirection
      })),
      null,
      2
    );
  }
  if (stage.id === 'context-selection') {
    return JSON.stringify(
      {
        memory: memory.map((entry) => ({
          id: entry.id,
          input: entry.input,
          output: entry.output,
          editDirection: entry.editDirection
        })),
        references: references.map((chunk) => ({
          id: chunk.id,
          source: `${chunk.fileName}${chunk.headingPath.length ? ` > ${chunk.headingPath.join(' > ')}` : ''}`,
          content: chunk.content
        }))
      },
      null,
      2
    );
  }
  return JSON.stringify(analysis, null, 2);
}

function markStage(run: RunState, stageId: string, status: RunState['stages'][number]['status']): void {
  const stage = run.stages.find((item) => item.id === stageId);
  if (!stage) return;
  stage.status = status;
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
  let scene: 'software' | 'game' | 'generic' = session.sceneOverride === 'auto' ? 'generic' : session.sceneOverride;
  const allMemory = hasMemory ? memoryWindows(session.memory, tier).flat() : [];
  const allReferences = hasReferences
    ? session.references.flatMap((file) => chunkReferenceFile(file))
    : [];
  const prefixSplit = splitLeadingCommand(source, settings.preserveLeadingCommand);
  const currentBody = prefixSplit.body.trim();
  const apiConfig: ApiConfig = {
    baseUrl: settings.baseUrl,
    apiKey: request.apiKey,
    model: settings.model
  };

  const update = async () => {
    run.callCount = callCount;
    run.updatedAt = Date.now();
    await onUpdate(structuredClone(run));
  };

  let throttleTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleUpdate = (): void => {
    if (throttleTimer) return;
    throttleTimer = setTimeout(() => {
      throttleTimer = undefined;
      void update();
    }, 100);
  };

  const callStage = async (
    stage: PipelineStagePlan,
    messages: Parameters<typeof createChatCompletion>[1],
    stream: boolean,
    onDelta?: (delta: string) => void
  ): Promise<string> => {
    checkAborted(signal);
    if (callCount >= plan.callCap) {
      throw new ApiError('protocol', 'The pipeline call cap was reached before this stage.', {
        retryable: false
      });
    }

    let attempt = 0;
    while (true) {
      checkAborted(signal);
      callCount += 1;
      await update();
      try {
        const result = await createChatCompletion(apiConfig, messages, {
          stream,
          temperature: settings.temperature,
          maxOutputTokens: settings.maxOutputTokens[tier],
          timeoutMs: settings.requestTimeoutMs,
          signal,
          onDelta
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
        analysis = { ...analysis, scene, developmentIntent: json.developmentIntent === true };
        run.detectedScene = scene;
      } else if (stageId === 'memory-relevance') {
        selectedMemory = selectMemoryByIds(idsFromJson(json, 'includeIds'), allMemory);
        analysis = { ...analysis, memorySelection: json };
      } else if (stageId === 'context-selection') {
        selectedMemory = selectMemoryByIds(idsFromJson(json, 'memoryIncludeIds'), allMemory);
        selectedReferences = withContextBudget(
          selectReferencesByIds(idsFromJson(json, 'referenceIncludeIds'), referenceCandidates),
          selectedMemory,
          currentBody,
          settings.contextBudget
        );
        analysis = { ...analysis, contextSelection: json };
      } else {
        analysis = { ...analysis, [stageId]: json };
      }
    };

    const runPlanningStage = async (stage: PipelineStagePlan): Promise<void> => {
      checkAborted(signal);
      if (Date.now() > pipelineDeadline) {
        throw new ApiError('timeout', 'The optimization pipeline timed out.', { retryable: false });
      }
      markStage(run, stage.id, 'running');
      await update();

      if (stage.id === 'scene-intent') {
        const heuristic = detectSceneHeuristic(currentBody);
        if (heuristic.confidence === 'high') {
          scene = session.sceneOverride === 'auto' ? heuristic.scene : session.sceneOverride;
          analysis = { ...analysis, scene, developmentIntent: false, sceneSource: 'heuristic' };
          run.detectedScene = scene;
          markStage(run, stage.id, 'skipped');
          await update();
          return;
        }
      }

      const context = planningContext();
      const candidateText = stageCandidateText(stage, allMemory, context.references, analysis);
      const cacheKey = fnv1aHash(
        JSON.stringify([
          stage.id,
          tier,
          currentBody,
          settings.model,
          settings.baseUrl,
          allMemory,
          context.references,
          candidateText
        ])
      );
      const cached = await getStageCache(cacheKey);
      let json: Record<string, unknown>;
      if (cached) {
        json = cached;
      } else {
        const jsonText = await callStage(stage, buildJsonStageMessages(stage.id, context, candidateText), false);
        json = parseJsonObject(jsonText);
        await setStageCache(cacheKey, json);
      }
      applyStageResult(stage.id, json, context.references);
      markStage(run, stage.id, 'done');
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
        (delta) => {
          partial += delta;
          run.output = partial;
          scheduleUpdate();
        }
      );
      const candidate = prefixSplit.prefix ? `${prefixSplit.prefix} ${finalResult.trim()}` : finalResult.trim();
      let accepted = candidate;
      run.output = candidate;
      const validation = validateFinalOutput(tier, candidate, currentBody);
      let missingElements = validation.missingElements;
      if (!validation.valid) {
        const repairStage: PipelineStagePlan = {
          id: 'format-repair',
          kind: 'final',
          label: { zh: '修复输出', en: 'Repair output' }
        };
        run.stages.push({ id: repairStage.id, label: repairStage.label.en, status: 'pending' });
        markStage(run, repairStage.id, 'running');
        await update();
        partial = '';
        const repaired = await callStage(
          repairStage,
          buildRepairMessages(context, candidate, validation.issues),
          settings.stream,
          (delta) => {
            partial += delta;
            run.output = partial;
            scheduleUpdate();
          }
        );
        const repairedCandidate = prefixSplit.prefix
          ? `${prefixSplit.prefix} ${repaired.trim()}`
          : repaired.trim();
        const repairedValidation = validateFinalOutput(tier, repairedCandidate, currentBody);
        if (repairedValidation.formatIssues.length) {
          throw new ApiError(
            'protocol',
            `The model output did not satisfy the ${tier} contract: ${repairedValidation.formatIssues.join(' ')}`,
            { retryable: false }
          );
        }
        missingElements = repairedValidation.missingElements;
        accepted = repairedCandidate;
        run.output = accepted;
        markStage(run, repairStage.id, 'done');
      }
      if (missingElements.length) run.warning = missingElements.slice(0, 8).join(', ');
      if (tier === 'publish') {
        const reviewStage: PipelineStagePlan = {
          id: 'self-review',
          kind: 'json',
          label: { zh: '评审终稿', en: 'Review final output' }
        };
        run.stages.push({ id: reviewStage.id, label: reviewStage.label.en, status: 'pending' });
        markStage(run, reviewStage.id, 'running');
        await update();
        const reviewPayload = JSON.stringify({
          output: accepted,
          deterministicReport: validateFinalOutput(tier, accepted, currentBody).issues
        });
        const reviewText = await callStage(
          reviewStage,
          buildJsonStageMessages(reviewStage.id, context, reviewPayload),
          false
        );
        const review = parseJsonObject(reviewText);
        const issues: ReviewIssue[] = (Array.isArray(review.issues) ? review.issues : []).filter(
          (issue): issue is ReviewIssue => Boolean(issue) && typeof issue === 'object'
        );
        markStage(run, reviewStage.id, 'done');
        await update();

        if (issues.length) {
          const reviseStage: PipelineStagePlan = {
            id: 'revise',
            kind: 'final',
            label: { zh: '修订终稿', en: 'Revise output' }
          };
          run.stages.push({ id: reviseStage.id, label: reviseStage.label.en, status: 'pending' });
          markStage(run, reviseStage.id, 'running');
          await update();
          let revisePartial = '';
          const revised = await callStage(
            reviseStage,
            buildReviseMessages(context, accepted, issues),
            settings.stream,
            (delta) => {
              revisePartial += delta;
              run.output = revisePartial;
              scheduleUpdate();
            }
          );
          const revisedCandidate = prefixSplit.prefix
            ? `${prefixSplit.prefix} ${revised.trim()}`
            : revised.trim();
          const revisedValidation = validateFinalOutput(tier, revisedCandidate, currentBody);
          if (revisedValidation.formatIssues.length) {
            throw new ApiError(
              'protocol',
              `The revised output did not satisfy the ${tier} contract: ${revisedValidation.formatIssues.join(' ')}`,
              { retryable: false }
            );
          }
          if (revisedValidation.coverageIssues.length) {
            run.warning = revisedValidation.missingElements.slice(0, 8).join(', ');
          }
          accepted = revisedCandidate;
          run.output = accepted;
          markStage(run, reviseStage.id, 'done');
          await update();
        }
      }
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
    run.currentStageId = undefined;
    run.updatedAt = Date.now();
    session.lastRun = structuredClone(run);
    await update();
    throw error;
  } finally {
    clearTimeout(timeoutId);
    if (throttleTimer) clearTimeout(throttleTimer);
    request.signal.removeEventListener('abort', forwardAbort);
  }
}
