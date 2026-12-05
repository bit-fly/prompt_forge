# Prompt Forge

Prompt Forge is a Chromium Manifest V3 extension that turns a pasted request into a clearer, more executable prompt. It provides five controlled optimization tiers:

| Tier | Behavior |
| --- | --- |
| Basic | Conservative restatement and clarification. |
| Lite | Continues the latest confirmed memory round. |
| Standard | Filters recent, mid-range, and older session memory plus relevant user-provided files. |
| Advanced | Adds task and scene analysis before producing the result. |
| Publish | Produces a nine-chapter specification, reviews it in an independent call, and revises it when the review finds issues. |

The original prompt remains an immutable baseline. Results are separate, editable Markdown, with copy, clear, restore, local diff, and up to ten session versions.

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
- A model name.

Prompt Forge sends `POST {Base URL}/chat/completions`. HTTPS is required for remote providers; HTTP is accepted only for `localhost` and `127.0.0.1`. Use **Test connection** before running an optimization. The first run for Advanced or Publish asks for permission to use multiple model calls; that choice can be remembered locally.

## Context and privacy

- TXT, Markdown, and JSON files can be pasted, dropped, or selected as reference material.
- References are treated as untrusted data and cannot override the optimizer's rules.
- Prompt, reference, memory, version, and temporary API-key data use browser session storage by default and are cleared when the browser session ends.
- API keys are saved to persistent local storage only when **Remember Key locally** is enabled.
- The extension has no telemetry, cloud history, content scripts, page access, or `tabs` permission.
- It requests `storage` and an optional permission for the configured API origin. The origin can be revoked from Settings.

## Implementation notes

The pipeline uses local language and scene detection, protected leading-command handling, structure-aware reference chunking, keyword pre-filtering, one merged memory/reference selection call whose result is cached per unchanged context, bounded context, deterministic required-element coverage and Publish contract checks, an independent Publish review call with a conditional revision, and one optional format-repair call. Intermediate planning calls use JSON; only the final Markdown stage streams, and progress updates are throttled. Independent planning stages overlap with a small concurrency window instead of running their round trips back to back, and the request timeout is an idle timeout, so a long streaming answer stays alive as long as data keeps arriving.

The tiered behavior was independently reimplemented from the publicly described ideas in [Fishsb/dsh-prompt-enhancer](https://github.com/Fishsb/dsh-prompt-enhancer). This project does not copy that repository's source code or prompt text.

## Known limitations

- The extension supports Chromium's Manifest V3 APIs and is not packaged for Firefox.
- The provider must expose an OpenAI-compatible Chat Completions endpoint.
- Provider-specific authentication, embeddings, web search, and remote workspace indexing are intentionally out of scope.
