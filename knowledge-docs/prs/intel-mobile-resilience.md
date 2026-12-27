# PR Plan: Intel Mac Runner, Cross-Agent Docs, iPhone/iPad UI, and Robustness Fixes

Branch: `feat/intel-mobile-resilience`

## Goals

1. **Easy Intel Mac (`darwin-x64`) runner & x64 support**
   - Pin official `darwin-x64` `nats-server` (`v2.11.17`) and `weed` (`4.59`) archives by SHA-256 in `desktop/runtime-binaries.json`.
   - Allow `desktop/scripts/stage.mjs` to prune `onnxruntime-node` cleanly on `darwin-x64` without failing (compute worker already disables native ONNX via `supportsNativeInference`).
   - Avoid seeding `kokoro-local` as default on `darwin-x64` in `desktop/src/runtime.mjs` while keeping `RUNTIME_SEED` intact for platforms with native inference.
   - Add an easy Intel Mac runner (`scripts/intel-mac-run.mjs`, `scripts/run-intel-mac.sh`, `pnpm start:intel-mac` / `pnpm dev:intel-mac`) that verifies supported x64 native dependencies (`better-sqlite3`, `@napi-rs/canvas`, `ffmpeg-static`), provisions pinned `nats-server` + `weed` into a local cache when missing from `PATH`, ensures persistent `AUTH_SECRET` and `BASE_URL` before any `next build` or startup, and launches OpenReader with clear Intel Mac guidance.
   - Update `README.md`, `docs-site/content/docs/(guide)/desktop-app.mdx`, `docs-site/content/docs/(self-host)/deploy/local-development.mdx`, and `knowledge-docs/DESKTOP_SHELL.md`.

2. **Cross-coding-agent documentation**
   - Add `knowledge-docs/AGENT_DEVELOPMENT_GUIDE.md` covering built-in ONNX inference models (Kokoro-82M, Whisper timestamped, PP-DocLayoutV3), external/cloud/self-hosted TTS providers, platform capability matrix (including `darwin-x64`), configuration & boundary rules, troubleshooting playbook, and workflows across coding agents (Claude Code, Codex, Gemini/Antigravity, Cursor, Copilot, OpenCode).
   - Link it from `AGENTS.md` and add a concise root `CLAUDE.md` pointer deferring to `AGENTS.md` so rules stay single-owned.

3. **iPhone & iPad web design polish**
   - Fix translucent WebKit/touch `glass-pane` overlays (avoid empty `var(--glass-refract,)` breaking WebKit `backdrop-filter`, increase pane frost/tint density, and strengthen coarse-pointer glass opacity so reader menus, popovers, and player bars never let underlying text collide with controls).
   - Fix phone library grid right-hand gap (`iconsGrid.ts` + `IconsView.tsx`) so narrow viewports lay out balanced full-width columns without breaking desktop single-row suppression.
   - Improve safe-area insets (`env(safe-area-inset-top/bottom/left/right)`) across `TopBar`, `ModalFrame`, `DrawerFrame`, `TTSPlayer`, `SelectionActionBar`, `IconsView`, `ListView`, `GalleryView`, `FinderSidebar`, and `SettingsPage`.
   - Improve touch targets and ergonomics across `Toolbar`, `FinderToolbar`, `TTSPlayer` (including coarse-pointer scrubber hit target + `touch-none`), `SpeedControl`, `VoicesControl`, `ReaderNavigator`, `ReaderHeader`, `DocumentHeaderMenu`, `ZoomControl`, `ListView` responsive mobile columns, `useReaderSidebarBounds` (`ResizeObserver` + `visualViewport`), and touch-aware tap-to-seek (`createTapGuard` / `bindTapToSeek`).

4. **Concrete robustness bug fixes + regression coverage**
   - `packages/bootstrap/src/embedded-seaweedfs.mjs` & `cli.mjs`: require HTTP 2xx (`requireOk: true`) when waiting for NATS `/healthz` and compute-worker `/health/ready`; bound internal port-probing loops against infinite hangs; add fetch timeout to `reconcileWeedMiniKek`.
   - `packages/runtime-config/src/external-fetch.ts`: reject truncated/aborted HTTP responses (`res.complete === false`, `aborted`/`close` before `end`) and wrap malformed redirect `Location` URLs cleanly.
   - `src/lib/server/documents/zip-entries.ts`: reject ZIP64 sentinels (`0xffff` / `0xffffffff`) and validate central directory entry bounds before slicing.
   - `src/lib/server/documents/web-loader.ts`: sanitize offered `Content-Disposition`/URL filenames against path separators and control characters.
   - `packages/compute-worker/src/operations/sse.ts`: prevent CR/LF injection in SSE `id`, `event`, and `comment` lines.
   - `packages/compute-worker/src/inference/model-download.ts`: check `AbortSignal` before non-streaming write and fail on truncated downloads when expected byte length is known.

## Architectural invariants kept

- Next.js / worker / credential broker boundaries unchanged (`check:compute-boundary`, `check:install-profile`, `lint:route-errors`).
- No database schema or migration changes; no version bumps; no commits or pushes.
- Single source of truth for UI tokens (`@openreader/ui`), agent instructions (`AGENTS.md`), and pinned runtime binaries (`desktop/runtime-binaries.json`).

## Verification

- Focused Vitest unit tests for all new and modified modules (Intel Mac runner, desktop runtime/staging, icons grid, tap-to-seek, SeaweedFS startup/ports/KEK, external-fetch, zip-entries, web-loader, SSE codec, model-download).
- App & compute-worker TypeScript typechecks (`tsc --noEmit`), ESLint, boundary checks (`lint:route-errors`, `check:compute-boundary`, `check:install-profile`).
- Coordinator handles full install, full suite, browser/visual screenshot review, commit, push, and PR.
