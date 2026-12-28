[![GitHub Release](https://img.shields.io/github/v/release/richardr1126/openreader)](https://github.com/richardr1126/openreader/releases)
[![License](https://img.shields.io/github/license/richardr1126/openreader)](LICENSE)
[![Docs](https://img.shields.io/badge/docs-openreader-0a6c74)](https://docs.openreader.richardr.dev/)
[![Playwright Tests](https://github.com/richardr1126/openreader/actions/workflows/playwright.yml/badge.svg)](https://github.com/richardr1126/openreader/actions/workflows/playwright.yml)
[![Docs Check](https://github.com/richardr1126/openreader/actions/workflows/docs-check.yml/badge.svg)](https://github.com/richardr1126/openreader/actions/workflows/docs-check.yml)

[![GitHub Stars](https://img.shields.io/github/stars/richardr1126/openreader)](https://github.com/richardr1126/openreader/stargazers)
[![GitHub Forks](https://img.shields.io/github/forks/richardr1126/openreader)](https://github.com/richardr1126/openreader/network/members)
[![Discussions](https://img.shields.io/badge/Discussions-Ask%20a%20Question-blue)](https://github.com/richardr1126/openreader/discussions)

# 📄🔊 OpenReader

OpenReader is an open-source, self-host-friendly text-to-speech document reader built with Next.js for **EPUB, PDF, TXT, MD, and DOCX** with multilingual, synchronized read-along playback.

> Previously named **OpenReader-WebUI**.

## 💻 Download the Desktop App

**[OpenReader Desktop](https://openreader.richardr.dev/download)** is the full reader in one app for macOS, Windows, and Linux, with local voices, audiobook export, and automatic updates. No server, Docker, or account to set up.

| Platform | Installers |
| --- | --- |
| macOS 12+ | `.dmg` for Apple silicon (signed and notarized); Intel Macs use the local runner (`pnpm start:intel-mac`) or Docker Compose |
| Windows 10+ | `.exe` for x64 and Arm |
| Linux | `AppImage` and `.deb` for x86-64 and ARM64 |

**[Download for your computer](https://openreader.richardr.dev/download)** · [Desktop docs](https://docs.openreader.richardr.dev/desktop-app) · [All releases](https://github.com/richardr1126/openreader/releases)

### Intel Mac (`darwin-x64`) quick start

Intel Macs do not have a signed `.dmg` because `onnxruntime-node` no longer ships `darwin-x64` binaries. Run OpenReader locally from a checkout with Node.js (22+ / 26 recommended) and `pnpm@12`:

```bash
git clone https://github.com/mibaumgartner/openreader.git
cd openreader
pnpm install

# First start only: set an initial admin email and a 16+ character password
# in .env or your shell so you can configure a speech provider in Admin -> Providers.
BOOTSTRAP_ADMIN_EMAIL=you@example.com BOOTSTRAP_ADMIN_PASSWORD='<16+ char password>' pnpm start:intel-mac
```

The runner binds locally to `127.0.0.1` (default port `3003`, customizable with `--port <n>`), downloads SHA-256-verified `darwin-x64` `nats-server` and `weed` binaries if missing, generates a persistent `AUTH_SECRET` (`docstore/intel-mac-auth-secret`) before building, and opens OpenReader once ready. After signing in, change your password in **Settings → Account** to unlock **Settings → Admin → Providers** and configure a cloud or self-hosted TTS server (PDFs use the text layer automatically on Intel Macs).

Want to self-host for several people instead? **Get started in the [docs](https://docs.openreader.richardr.dev/)**. On iPhone, iPad, or Mac, try the separate native app on [TestFlight](https://testflight.apple.com/join/eJTYjDwV).

## ✨ Highlights

- ▶️ **Progressive background generation and playback** — begin listening as soon as the first
  segment is ready while the worker continues generating ahead into one durable document timeline;
  cached audio is reused across seeks, reloads, and exports.
- 🧱 **Layout-aware PDF parsing** with PP-DocLayoutV3 (ONNX) — structured block detection, cross-page stitching, and geometry-based highlighting for precise read-along sync.
- ⏱️ **Word-by-word highlighting** from local Kokoro's own phoneme durations, or ONNX Whisper alignment for other providers, through the compute worker control plane (NATS JetStream-backed).
- 📚 **Five readable formats** — synchronized EPUB, PDF, TXT, MD, and worker-converted DOCX,
  with generated PDF/EPUB library previews.
- 🎯 **Multi-provider TTS** — Kokoro running locally with no API key, self-hosted OpenAI-compatible servers (Kokoro-FastAPI, KittenTTS-FastAPI, Orpheus-FastAPI, Supertonic), or cloud APIs (OpenAI, Replicate, Google AI Studio, Fish Audio, and OpenRouter).
- 🎙️ **Your own voice** — record or import a short sample and narrate with it through Fish Audio or a voice-cloning OpenRouter model.
- 🎨 **Reading your way** — typography, highlight colors, follow-or-browse narration, skipped citations and brackets, and added pauses, as app defaults with per-book overrides.
- 🌐 **Multilingual support** — choose a document language for language-aware narration and highlighting. Available languages depend on the configured TTS provider and voice.
- 🎧 **Audiobook export** in M4B or MP3, assembled by the worker from the same playback cache.
- 🗂️ **Flexible backend** — embedded SeaweedFS or S3-compatible storage, SQLite or Postgres, server library import, and device sync.
- 🤖 **Connect AI assistants and apps** — a built-in [MCP server](https://docs.openreader.richardr.dev/reference/mcp) and a versioned [REST API](https://docs.openreader.richardr.dev/reference/public-api) let approved clients add documents and make audiobooks, with [scoped OAuth sign-in](https://docs.openreader.richardr.dev/reference/oauth) and no API keys to copy.
- 💻 **Desktop app** for macOS, Windows, and Linux, with local voices and automatic updates.
- 🐳 **Self-host friendly** — Docker (amd64/arm64), built-in auth/session support, and automatic startup migrations.

## 🚀 Start Here

| Goal | Link |
| --- | --- |
| Install the desktop app | [Download](https://openreader.richardr.dev/download) · [Desktop App docs](https://docs.openreader.richardr.dev/desktop-app) |
| Run with Docker Compose | [Docker Compose](https://docs.openreader.richardr.dev/deploy/docker-compose) |
| Deploy on Vercel | [Vercel Deployment](https://docs.openreader.richardr.dev/deploy/vercel-deployment) |
| Deploy external compute worker | [Compute Worker (NATS JetStream)](https://docs.openreader.richardr.dev/deploy/compute-worker) |
| Develop locally | [Local Development](https://docs.openreader.richardr.dev/deploy/local-development) |
| Configure auth | [Auth](https://docs.openreader.richardr.dev/configure/auth) |
| Configure SQL database | [Database and Migrations](https://docs.openreader.richardr.dev/configure/database) |
| Configure object storage | [Object / Blob Storage](https://docs.openreader.richardr.dev/configure/object-blob-storage) |
| Configure TTS providers | [TTS Providers](https://docs.openreader.richardr.dev/configure/tts-providers) |
| Run Kokoro locally | [Kokoro-FastAPI](https://docs.openreader.richardr.dev/configure/tts-provider-guides/kokoro-fastapi) |
| Run KittenTTS locally | [KittenTTS-FastAPI](https://docs.openreader.richardr.dev/configure/tts-provider-guides/kitten-tts-fastapi) |
| Connect an AI assistant or app | [Connected Apps](https://docs.openreader.richardr.dev/guide/connected-apps) · [MCP](https://docs.openreader.richardr.dev/reference/mcp) |
| Build on the API | [Public API](https://docs.openreader.richardr.dev/reference/public-api) · [OAuth clients](https://docs.openreader.richardr.dev/reference/oauth) |
| Upgrade a v4 instance | [Upgrade from v4](https://docs.openreader.richardr.dev/deploy/upgrade-from-v4) |
| Get support or contribute | [Support and Contributing](https://docs.openreader.richardr.dev/about/support-and-contributing) |

## 🧭 Community

- Questions and ideas: [GitHub Discussions](https://github.com/richardr1126/openreader/discussions)
- Bug reports: [GitHub Issues](https://github.com/richardr1126/openreader/issues)
- Contributions: open a pull request

## 📜 License

MIT. See [LICENSE](LICENSE).
