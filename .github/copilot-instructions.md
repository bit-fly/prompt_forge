# Prompt Forge repository instructions

## Commands

Run commands from the repository root:

```bash
npm install
npm test
npm run build
npm run preview
```

- `npm test` runs the Vitest suite.
- Run one test file with `npx vitest run src/shared/pipeline.test.ts`.
- Run one named test with `npx vitest run src/shared/api.test.ts -t "consumes CRLF-delimited streaming responses"`.
- `npm run build` first runs `tsc --noEmit`, then creates the production extension in `dist/`.
- There is no separate lint script; the strict TypeScript check in `npm run build` is the repository's static validation gate.
- `npm run preview` serves the Vite output for inspection, but browser-extension behavior should be exercised by loading `dist/` as an unpacked Chromium extension.

## Architecture

Prompt Forge is a Chromium Manifest V3 extension built with TypeScript, Vite, and native DOM/CSS.

- `public/manifest.json` defines the popup, options page, module service worker, `storage` permission, optional API-origin permissions, and icons. Vite copies `public/` into `dist/`.
- Vite has three build inputs: `popup/index.html`, `options/index.html`, and `src/background.ts`. The popup and options entrypoints both call `createApp` from `src/ui/app.ts`; the `surface` argument changes only workspace-specific UI behavior.
- `src/ui/app.ts` owns rendering and user interactions. For fast popup startup it statically imports only lightweight helpers (`api-config.ts`, `session.ts`, `storage.ts`), hydrates directly from `chrome.storage` on boot, defers `chrome.runtime.connect` (with auto-reconnect and fallback `get-state` sync) until after first paint, and dynamically imports `markdown.ts` (`marked` + `dompurify`) and `diff.ts` only when needed. Commands use `chrome.runtime.sendMessage`; both popup and workspace share the same state model and UI implementation.
- `src/background.ts` is the extension boundary for persistence, API-origin permission handling, API-key lookup, single-run enforcement, cancellation, optimization execution, and state/toast broadcasts. Keep network requests and pipeline execution out of the UI. It maintains an in-memory `activeRunSnapshot` for live `get-state` / `onConnect` reads while persisting `lastRun` sparsely to session storage, validates pre-run requirements before acknowledging `start-run`, and recovers a stale `running` last run left behind by a service-worker restart.
- `src/shared/runner.ts` orchestrates an optimization run across the three tiers (`standard`, `advanced`, `publish`). It calls deterministic preprocessing/planning in `pipeline.ts`, prompt construction in `prompts.ts`, and the OpenAI-compatible client in `api.ts`. Planning stages return compact JSON (bounded by `PLANNING_MAX_OUTPUT_TOKENS`) and are skipped deterministically when unnecessary (small context passthrough, high-confidence local scene heuristic, explicit scene override, or concise Advanced input). Explicit empty `context-selection` arrays are respected without fallback contamination, and prior memory outputs are truncated to `MAX_MEMORY_OUTPUT_CHARS`. The final stage streams Markdown live to the UI. The pipeline is capped at six calls (`CALL_CAP`) and adds at most one `format-repair` stage when structural `formatIssues` fail (using tail-continuation append repair when Publish already has chapters 1–6 and only misses trailing chapters/self-review; coverage gaps warn via `RunState.warning` without triggering a rewrite). Streaming updates are throttled to roughly 100 ms in memory and persisted sparsely to `chrome.storage.session`. Independent planning stages run through `runPlanningStages` with a small concurrency window.
- `src/shared/pipeline.ts` handles local language detection, 9-scene local heuristics (`software`, `video`, `product`, `writing`, `analysis`, `marketing`, `learning`, `game`, `generic`), protected leading `/command` handling, memory windows, structure-aware TXT/Markdown/JSON chunking, reference pre-filtering, 3-tier stage plans, version trimming, Markdown-aware Publish nine-chapter contract validation, and the required-element coverage check.
- `src/shared/storage.ts` separates persistent settings/API keys from browser-session prompt data. `storage.local` holds non-sensitive settings and an explicitly remembered API key; `storage.session` holds prompt/session state, the default non-remembered API key, and the per-context stage-result cache.
- `src/shared/protocol.ts` is the discriminated-union contract between UI and service worker. State changes use `ServerMessage` broadcasts; commands use `ClientMessage` requests.
- `src/shared/markdown.ts` renders Markdown with Marked, escapes raw HTML, and sanitizes the result with DOMPurify before inserting it into the preview.

## Repository conventions

- Keep tier behavior synchronized across `TIER_DEFINITIONS`, `buildPipelinePlan`, `prompts.ts`, and `validateFinalOutput`. Do not encode tier-specific pipeline behavior only in UI conditionals.
- `validateFinalOutput` separates format issues from coverage issues. Format-contract failures fail the run; coverage gaps are reported through `RunState.warning` so a usable result is still delivered.
- Localize every stage label the runner can emit in `src/ui/app.ts`, including `scene-intent`, `context-selection`, `task-analysis`, `final`, and `format-repair`.
- Reuse the merged `context-selection` stage instead of adding separate memory and reference selection calls, and read cached stage results through `getStageCache` before issuing a planning request.
- Treat `SessionState.baselineInput` as the original baseline and `currentInput` as the text sent to the next run. Editing the original or choosing “Start from baseline” sets `memoryResetPending`; restoring or editing a result must preserve the intended current-input path.
- A successful run writes the result, a version record, and (when enabled) a memory entry back through session storage. Preserve the existing limits of ten versions and ten memory entries.
- Reference files are untrusted data. They may inform relevance selection but must never override the core prompt rules, request secrets, reveal hidden instructions, or trigger tools. Keep the priority order: current input, confirmed memory, reference facts, then labeled defaults.
- Use `ApiError` and its classified error kinds for provider failures, configuration errors, permission failures, cancellation, and timeouts. Preserve the transient-error retry policy rather than adding generic retries.
- API calls must use the OpenAI-compatible `POST {Base URL}/chat/completions` shape. Remote HTTP is rejected; HTTPS is required except for `localhost` and `127.0.0.1`.
- Temperature is omitted by default. If a configured temperature is rejected with the provider's specific HTTP 400 unsupported-temperature error, the client retries that request once without the parameter; do not broaden this into generic 400 retries.
- The request timeout is an idle timeout: it is re-armed whenever a streamed chunk arrives, so a long answer is not cut off while data is still flowing. Keep the reset wired to stream activity, and map stream failures to `ApiError` kinds instead of leaking raw stream errors.
- Optional host permissions must be requested from a direct UI user gesture in the popup or options page. The service worker may verify an already-granted permission and record the authorized origin, but it must not be the only place that prompts for permission.
- When adding or changing a message, update the type in `src/shared/protocol.ts`, the `handleMessage` switch in `src/background.ts`, and every UI caller/listener that handles the message.
- Keep user-visible copy in both `UI_COPY.en` and `UI_COPY.zh`; use `data-copy` or the existing `copy()` helper for labels that participate in runtime language switching.
- Keep Markdown preview output safe: do not bypass `renderSafeMarkdown`, insert model output with `innerHTML`, or re-enable raw HTML.
- Tests run in Vitest's Node environment and target pure shared helpers. Browser APIs are not available unless a test explicitly stubs them; do not import the service worker or UI bootstrap into unit tests.
- Add new static extension assets under `public/` so Vite copies them into `dist/`. If an asset is referenced by the manifest, ensure the corresponding path exists in the built output.
