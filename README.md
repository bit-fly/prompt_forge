# Prompt Forge

Prompt Forge (`v1.1.0`) is a Chromium Manifest V3 extension that turns a pasted request into a clearer, more executable prompt. It provides three streamlined optimization tiers and nine built-in scenes (**Software**, **Code Video**, **Product / PRD**, **Writing / Copy**, **Research / Analysis**, **Marketing / Ops**, **Learning / Teaching**, **Game Design**, and **Generic**, plus **Auto**):

| Tier | Behavior |
| --- | --- |
| Standard | Fast clarification and compact structure with zero-cost local scene detection and small-context passthrough. |
| Advanced | Scene-aware structured execution prompt with on-demand constraint analysis for complex or context-rich requests. |
| Publish | Outputs a scene-adapted nine-chapter Markdown specification with a built-in solution self-review and tail-continuation repair on truncation. |

## Key features

- **Fast tier & scene control**: Select both the optimization tier and scene override side-by-side on the main prompt surface, with live version badge display (`v1.1.0`).
- **Baseline-safe iteration**: The original prompt stays an immutable baseline; switching tiers reruns from the baseline by default, while manually editing the result switches the next run to iterate on your edits.
- **One-click workspace actions**: Editable Markdown result with live streaming Preview/Source switch, copy, **Clear input** (clears current input and stale result for a new prompt while keeping history and context), **Clear result**, and local line diff.
- **Live progress visibility**: Ticking elapsed timer, animated progress bar, phase indicators (planning, waiting, model thinking, streaming, repairing), received character count, detected scene badge, and per-stage status (`local` / `cached`).
- **Prompt history (`03 / trail`)**: Keeps the newest 10 dated records (`YYYY-MM-DD HH:mm`), highlights the active record, and supports one-click restore or per-item deletion.

## Build

```bash
npm install
npm test
npm run build
```

The production extension is written to `dist/`.

## Load in Chromium

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Select **Load unpacked**.
4. Choose the `dist` directory.
5. Open Prompt Forge from the extensions toolbar.

The full-page workspace is available from the popup or the extension details page.

## Configure a model

Open **Settings** and provide:

- An OpenAI-compatible Base URL, such as `https://api.example.com/v1`.
- An API key.
- A model name (works with fast/reasoning OpenAI-compatible models such as `deepseek-flash`).

Prompt Forge sends `POST {Base URL}/chat/completions`. HTTPS is required for remote providers; HTTP is accepted only for `localhost` and `127.0.0.1`. Use **Test connection** before running an optimization. The first run for Advanced or Publish asks for permission to use multiple model calls; that choice can be remembered locally.

## Context and privacy

- TXT, Markdown, and JSON files can be pasted, dropped, or selected as reference material (up to 20 files).
- References are treated as untrusted data and cannot override the optimizer's rules.
- Prompt, reference, memory, history, and temporary API-key data use browser session storage by default and are cleared when the browser session ends.
- API keys are saved to persistent local storage only when **Remember Key locally** is enabled.
- The extension has no telemetry, cloud history, content scripts, page access, or `tabs` permission.
- It requests `storage` and an optional permission for the configured API origin. The origin can be revoked from Settings.

## Implementation notes

- **Optimization pipeline**: Uses local language detection, deduplicated 9-scene local heuristics, protected leading-command handling, structure-aware reference chunking, keyword pre-filtering, small-context passthrough, and one merged `context-selection` call (cached per unchanged context and respecting explicit empty selection arrays). Prior memory outputs are truncated (`1,200` chars per entry) to prevent context bloat, and legacy `basic`/`lite` stored entries migrate automatically to `standard`.
- **Publish contract & reliability**: Validates nine numbered chapters across common Markdown, Chinese, and `Chapter N` heading formats plus a built-in self-review section. When only trailing chapters or the self-review are missing, `format-repair` runs in tail-continuation append mode instead of rewriting the entire specification; coverage gaps report as non-blocking warnings.
- **Model & streaming compatibility**: Planning calls use compact JSON with a tight token cap (`800` tokens) and `<think>`-tolerant JSON extraction; Publish defaults to `8,192` output tokens. SSE parsing runs line-by-line (handling both `\n\n` and single-`\n` streams plus JSON fallback), detects `reasoning_content`/`thinking` deltas, and re-arms the idle timeout on every incoming chunk.
- **Fast popup startup & resilience**: The popup hydrates directly from `chrome.storage` before deferring `chrome.runtime.Port` connection, lazy-loads `marked`/`DOMPurify` and `diff` only when needed, fixes initial popup dimensions, auto-reconnects dropped MV3 service-worker ports, and reads live in-memory run snapshots from the service worker.

The tiered behavior was independently reimplemented from the publicly described ideas in [Fishsb/dsh-prompt-enhancer](https://github.com/Fishsb/dsh-prompt-enhancer). This project does not copy that repository's source code or prompt text.

## Known limitations

- The extension supports Chromium's Manifest V3 APIs and is not packaged for Firefox.
- The provider must expose an OpenAI-compatible Chat Completions endpoint.
- Provider-specific authentication, embeddings, web search, and remote workspace indexing are intentionally out of scope.
