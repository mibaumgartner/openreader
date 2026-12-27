# Agent Development Guide: Speech & Inference Models, Configuration, Troubleshooting, and Multi-Agent Workflows

This document is the shared technical reference for coding agents working on
OpenReader (Claude Code, Codex, Gemini/Antigravity, Cursor, GitHub Copilot,
OpenCode, and custom agents). Keep `AGENTS.md` as the top-level rulebook; use
this guide for deep operational context across speech/inference pipelines,
configuration boundaries, debugging, and cross-agent collaboration.

---

## 1. Speech & Inference Models

OpenReader splits execution across two runtimes:

- **Next.js app (`src/`)** — owns auth, SQL, provider settings, encrypted
  provider credentials, and API/UI boundaries. Never imports `onnxruntime-node`.
- **Compute worker (`packages/compute-worker/`)** — owns ONNX inference,
  document parsing, TTS generation, forced word alignment, cover previews, and
  audiobook assembly. Shared provider/policy logic lives in `packages/tts/` and
  `packages/runtime-config/`.

### 1.1 Built-in local ONNX models (compute worker)

All local ONNX inference runs on dedicated Node.js worker threads inside
`packages/compute-worker/src/inference/` so CPU-heavy runs never block audio
streaming, SSE events, or NATS acks. Native availability is gated once in
`packages/compute-worker/src/inference/platform.ts`:

```ts
export const supportsNativeInference = !(process.platform === 'darwin' && process.arch === 'x64');
```

| Model | Purpose | Entry point & manifest | Storage path | Mirror / override env | Intel Mac (`darwin-x64`) behavior |
| --- | --- | --- | --- | --- | --- |
| **Kokoro-82M** (`kokoro-local`) | Local zero-key neural TTS + phoneme-duration word timings | `packages/compute-worker/src/inference/kokoro/engine.ts` (`model-files.ts`) | `docstore/model/kokoro/` | `KOKORO_MODEL_BASE_URL` | Disabled; fails fast with message to pick a configured speech server |
| **Whisper Tiny English** (`tiny-english`) | Forced word-level alignment for English audio without native timings | `packages/compute-worker/src/inference/whisper/align.ts` (`assets/tiny-en-manifest.json`) | `docstore/model/whisper-tiny.en_timestamped/` | — (pinned HuggingFace commit) | Disabled; returns `[]` (sentence highlight continues without word timings) |
| **Whisper Base Multilingual** (`base-multilingual`) | Forced word-level alignment for non-English audio | `packages/compute-worker/src/inference/whisper/align.ts` (`assets/manifest.json`) | `docstore/model/whisper-base_timestamped/` | `WHISPER_MODEL_BASE_URL` | Disabled; returns `[]` |
| **PP-DocLayoutV3** | Layout-aware PDF reading order, block classification, cross-page stitching | `packages/compute-worker/src/inference/pdf/parse.ts` (`assets/manifest.json`) | `docstore/model/PP-DocLayoutV3.onnx` (+ `.data`) | `PDF_LAYOUT_MODEL_BASE_URL` | Disabled; falls back to PDF.js text layer (`TEXT_PARSER_VERSION`) |

Key invariants for local ONNX models:
- **No GPL phonemizers**: Kokoro-82M uses the Misaki English port (`misaki/g2p.ts`)
  and learned G2P tables for Spanish, Hindi, Italian, and Brazilian Portuguese
  (`misaki/learned-g2p.ts`) — never espeak.
- **Word timing precedence**:
  1. `kokoro-local` emits exact timings directly from phoneme durations (no Whisper pass).
  2. Native `fish-audio` and supported Fish models on `openrouter` return word
     timings from upstream; Whisper runs only when timings are missing/incomplete
     or a passage had to be split across upstream calls.
  3. All other providers (`openai`, `google-ai-studio`, `custom-openai`,
     `replicate`, non-Fish OpenRouter models) align via Whisper ONNX when
     `supportsNativeInference` is true.
- **Model downloads & verification**: `downloadModelArtifact` streams directly
  to disk (`packages/compute-worker/src/inference/model-download.ts`), verifies
  SHA-256 and expected byte counts, and reports progress over operation SSE.
- **Thread concurrency**: Controlled by `getOnnxThreadsPerJob()` in
  `packages/compute-worker/src/infrastructure/config.ts`. Kokoro serializes runs
  on one queue because each run uses the full ONNX thread budget.

### 1.2 External, self-hosted, and cloud TTS providers

Provider IDs, capabilities, defaults, and request builders live in
`packages/tts/src/provider-catalog.ts`, `provider-policy.ts`, and `generate.ts`
(see `knowledge-docs/TTS_PROVIDERS.md` for provider-specific API details):

| Provider ID | Kind | Typical models | Native speed | Instructions | Word timings | Personal voice cloning |
| --- | --- | --- | --- | --- | --- | --- |
| `kokoro-local` | Local ONNX in worker | `kokoro` (82M) | Yes | No | Native phoneme durations | No |
| `custom-openai` | Self-hosted OpenAI-compatible (`/v1/audio/speech`) | Kokoro-FastAPI, KittenTTS-FastAPI, Orpheus-FastAPI, Supertonic, custom | Depends on server | No | Whisper ONNX | No |
| `openai` | Cloud | `gpt-4o-mini-tts`, `tts-1`, `tts-1-hd` | Yes (`speed`) | Model-dependent | Whisper ONNX | No |
| `fish-audio` | Cloud | `s3-pro-free` (default), S3 Pro, S2.1 Pro, S2 Pro, Drama 3 | Yes (`prosody.speed`, 0.5–2.0) | Yes (`[direction]` prefix) | Native (`/v1/tts/stream/with-timestamp`) | Yes (stateless MessagePack `references`) |
| `google-ai-studio` | Cloud | `gemini-3.8-flash-tts`, `gemini-3.8-flash-lite-tts` | No (player rate only) | Yes (`speech_metadata.style`) | Whisper ONNX | No |
| `openrouter` | Cloud catalog | `fish-audio/s2.1-pro-free:free` + catalog models | Model-dependent | Confirmed models only | Fish S2/S2.1/S3 Pro Free | Endpoints with `supports_voice_cloning` |
| `replicate` | Cloud | Model-dependent | Model-dependent | No | Whisper ONNX | No |

Cache & identity rules:
- Audio cache keys include provider, resolved model, voice (or `clone:<UUID>`
  plus reference digest), effective Instructions, and synthesis options.
  Changing a model or voice never reuses mismatched audio.
- Never substitute a paid model when a free or requested model fails.
- Never pass provider API keys in job payloads, SSE events, browser responses,
  logs, or artifacts; the worker fetches decrypted credentials on demand via the
  authenticated credential broker (`COMPUTE_CREDENTIAL_BROKER_URL`).

---

## 2. Configuration & Runtime Boundaries

### 2.1 Environment precedence

Loaded via `packages/runtime-config/src/env-files.mjs`:
1. Exported shell variables (highest priority)
2. `.env.local` (untracked)
3. `.env` (untracked; copy from main checkout when creating a worktree or seed from `.env.example`)

### 2.2 Required startup & build variables

| Variable | Required when | Purpose |
| --- | --- | --- |
| `AUTH_SECRET` | Always (including `pnpm build` / `next build`) | Signs sessions and encrypts saved provider keys. Keep constant across restarts. |
| `BASE_URL` | Always (including `pnpm build` / `next build`) | Canonical origin (e.g. `http://localhost:3003` or `https://reader.example.com`). |
| `BOOTSTRAP_ADMIN_EMAIL` / `BOOTSTRAP_ADMIN_PASSWORD` | Fresh install (optional once created) | Seeds the first administrator account (`>= 16` chars password). |
| `COMPUTE_WORKER_URL`, `COMPUTE_WORKER_TOKEN`, `COMPUTE_CREDENTIAL_BROKER_TOKEN`, `TTS_PLAYBACK_TOKEN_SECRET` | External compute worker only | Required together whenever `COMPUTE_WORKER_URL` is set; embedded mode generates/derives them automatically. |
| `USE_EMBEDDED_WEED_MINI` | Default `true` | Starts embedded SeaweedFS (`weed mini`). Set `false` + `S3_*` for external S3. |
| `API_BASE`, `API_MODEL_NAME`, `API_KEY` | Optional first-provider seed | Seeds a shared `custom-openai` provider when no providers exist yet. |
| `RUNTIME_SEED_JSON` / `RUNTIME_SEED_JSON_PATH` | Optional declarative seed | Seeds missing providers/settings once without overwriting existing rows. |

### 2.3 Security & process isolation boundaries

- **`APP_ONLY_ENV` (`packages/bootstrap/src/runtime-secrets.mjs`)**: Bootstrap
  strips `AUTH_SECRET`, `POSTGRES_URL`, `SQLITE_DB_PATH`, and
  `DESKTOP_LAUNCH_TOKEN` before spawning embedded worker, NATS, or SeaweedFS.
- **Credential broker**: Worker calls `POST /api/internal/compute/tts-credentials`
  using `COMPUTE_CREDENTIAL_BROKER_TOKEN`. Never query SQLite/Postgres from
  `packages/compute-worker/`.
- **`installProfile`**: Presentation-only (`server` vs `desktop`). Never gate
  security or authorization on it.
- **Required boundary guards** (run after touching routes, worker imports, or install profile):
  ```bash
  pnpm lint:route-errors
  pnpm check:compute-boundary
  pnpm check:install-profile
  ```

---

## 3. Troubleshooting Playbook

| Symptom | Root cause | Fix |
| --- | --- | --- |
| `pnpm build` or startup fails with `AUTH_SECRET is not set` / `BASE_URL is not set` | Missing env vars before Next.js build or bootstrap preflight | Export `AUTH_SECRET` and `BASE_URL`, add them to `.env`, or use `pnpm start:intel-mac` (which populates both before building). |
| `Built-in Kokoro is unavailable on Intel Macs` or `onnxruntime-node has no darwin-x64 build` | `onnxruntime-node` dropped `darwin-x64` after 1.24 | Expected on Intel Mac. Configure a cloud provider (Fish Audio, OpenRouter, OpenAI, Google AI Studio) or self-hosted server (Kokoro-FastAPI in Docker) in **Settings → Admin → Providers**. Use `pnpm start:intel-mac` to run locally without Homebrew NATS/SeaweedFS. |
| `nats-server` or `weed` not found on `PATH` | Embedded services missing from shell `PATH` | Install via Homebrew (`brew install seaweedfs nats-server`), use Docker Compose, or run `pnpm start:intel-mac` on Intel Mac (auto-downloads pinned SHA-256 binaries to `docstore/bin/darwin-x64`). |
| Port `3003` already in use / Playwright fails to start stack | Manual `pnpm dev` / `pnpm start` still running alongside Playwright | Stop the manual stack (`lsof -i :3003`) before running `pnpm test:e2e`. Never run manual and Playwright stacks simultaneously. |
| `better-sqlite3` `NODE_MODULE_VERSION` mismatch | Switched Node.js major versions (e.g. Node 22 vs 26) | Run `pnpm rebuild better-sqlite3` (or `pnpm install` under the target Node version). |
| `pnpm` refuses to run with `packageManager` mismatch | Older global `pnpm` (v10 or earlier) | Upgrade to `pnpm@12` (`brew upgrade pnpm` or `npm install -g pnpm@12`). |
| SeaweedFS SSE-S3 decryption error after upgrading `weed` | SeaweedFS 4.26+ `.mini_sse_kek` drifted from filer `/etc/s3/sse_kek` | Bootstrap automatically reconciles `.mini_sse_kek` and restarts `weed` once; check `docstore/seaweedfs/.mini_sse_kek` permissions (`0600`) and filer reachability. |
| Worker or NATS fails right after boot under heavy load | Readiness check returned before `/healthz` or `/health/ready` answered HTTP 200 | Bootstrap requires HTTP 2xx on `/healthz` and `/health/ready`; inspect bootstrap logs for NATS JetStream store permissions or port conflicts (`4222`, `8222`, `8081`, `8333`). |
| DOCX upload fails with LibreOffice missing | `soffice` not installed or not on `PATH` | Install LibreOffice (`brew install --cask libreoffice` on macOS, `apt install libreoffice` on Debian/Ubuntu). |
| Safari / iOS audio play fails via connected app or remote command | Browser autoplay requires a prior user gesture on the tab's audio element | Tap/click once anywhere on the page (`src/lib/client/tts/page-audio.ts` unlocks the single tab audio element). |
| Translucent glass overlay hard to read on WebKit/iOS | `backdrop-filter` disabled or low pane opacity over text | Ensure `@openreader/ui/styles.css` glass tokens are built and avoid unguarded empty CSS variables in `backdrop-filter`; users can also adjust **Settings → Customize → Interface → Glass** down to `0` (solid). |
| Schema or API drift after changing worker endpoints | OpenAPI spec or generated client out of sync | Run `pnpm compute:openapi:generate` (verify with `pnpm compute:openapi:check`). |

---

## 4. Working on OpenReader Across Coding Agents

OpenReader is worked on with multiple coding agents (Claude Code, Codex,
Gemini/Antigravity, Cursor, GitHub Copilot, OpenCode). Follow these shared
conventions so handoffs between agents and humans stay predictable:

### 4.1 Single source of truth for instructions

- **`AGENTS.md`** is the canonical entrypoint read by Codex, Gemini/Antigravity,
  OpenCode, and other AGENTS-aware tools.
- **`CLAUDE.md`** is a thin pointer to `AGENTS.md` and this guide — never
  duplicate or fork policy rules into tool-specific files.
- **Domain architecture docs** live under `knowledge-docs/` (see the table in
  `AGENTS.md`). Read the relevant doc before touching that subsystem.
- **In-flight PR plans** live under `knowledge-docs/prs/<slug>.md` while a
  branch is active, then fold durable decisions into `knowledge-docs/` and
  delete the PR plan before merge.

### 4.2 Worktree and workspace hygiene

- Keep each feature or agent run in its own git worktree and branch.
- Copy `.env` from the main checkout only if needed (keep it untracked; never
  commit `.env*` or `docstore/`).
- Preserve untracked or in-progress files owned by a coordinator or another
  engineer (for example temporary screenshot/review configs).
- Never commit, push, bump versions, tag, deploy, or run production migrations
  unless explicitly instructed.

### 4.3 Standard verification ladder

Run the narrowest checks first while iterating, then widen before handoff:

1. **Focused unit tests** (temporary SQLite, never touches `docstore/` or `POSTGRES_URL`):
   ```bash
   pnpm test <path/to/test.spec.ts>
   ```
2. **Typechecks (both app and compute worker)**:
   ```bash
   pnpm exec tsc --noEmit
   pnpm --dir packages/compute-worker exec tsc --noEmit
   ```
3. **Lint & architectural boundary checks**:
   ```bash
   pnpm lint
   pnpm lint:route-errors
   pnpm check:compute-boundary
   pnpm check:install-profile
   ```
4. **Full unit suite & production build**:
   ```bash
   pnpm test
   pnpm build
   ```
5. **Browser E2E suite** (ensure port `3003` is free first; keep Playwright at 50% workers):
   ```bash
   pnpm test:e2e:core   # fast non-playback matrix (Chromium + WebKit)
   pnpm test:e2e        # full suite including playback journeys
   ```

### 4.4 Coordinating sub-agents and reviews

- Split responsibilities clearly (e.g., implementation + focused unit tests vs.
  dependency install + full E2E/visual screenshot verification + commit/PR).
- Report back concisely with:
  - exact files changed (grouped by area),
  - commands/tests actually run and their outcomes,
  - any unverified paths, platform limitations (such as `darwin-x64` native ONNX),
    or follow-up steps left for the coordinator.
- When updating user-facing setup, CLI runners, or UI behavior, also check and
  update the corresponding pages in `docs-site/` and `README.md`.
