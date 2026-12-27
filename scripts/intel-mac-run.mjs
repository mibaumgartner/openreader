#!/usr/bin/env node
// Easy local runner for Intel Macs (darwin-x64), where the official Apple
// silicon Desktop .dmg cannot run and onnxruntime-node has no native binding.
//
// What it handles automatically:
//   - Verifies supported x64 native dependencies (better-sqlite3, @napi-rs/canvas,
//     ffmpeg-static / ffmpeg) and reports Intel Mac ONNX fallback clearly.
//   - Verifies nats-server and weed are executable and exit 0; downloads and
//     SHA-256-verifies the pinned darwin-x64 binaries from
//     desktop/runtime-binaries.json into docstore/bin/darwin-x64 when missing or
//     unusable.
//   - Guarantees persistent AUTH_SECRET (mode 0600, refusing symlinks) and
//     local-only BASE_URL/HOSTNAME (127.0.0.1) BEFORE running `pnpm build` or
//     launching the server, without overwriting an existing .env file.
//   - Launches bootstrap with `pnpm exec next start/dev -H <host> -p <port>` so
//     custom `--port` works cleanly without hardcoded 3003 scripts.
//
// Usage:
//   node scripts/intel-mac-run.mjs [--dev] [--build] [--check] [--port <n>] [--no-open] [--bin-dir <dir>]

import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { downloadVerified, extractArchive } from '../packaging/download.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = path.resolve(here, '..');
export const DEFAULT_PORT = 3003;
export const DEFAULT_HOST = '127.0.0.1';
export const INTEL_MAC_TARGET = 'darwin-x64';
const READY_TIMEOUT_MS = 120_000;
const STRICT_PORT_RE = /^\d+$/;

export function usageText() {
  return [
    'OpenReader Intel Mac (darwin-x64) Runner',
    '',
    'Usage:',
    '  pnpm start:intel-mac [options]',
    '  node scripts/intel-mac-run.mjs [options]',
    '',
    'Options:',
    '  --dev             Run in development mode (Next dev + worker watch)',
    '  --build           Force a fresh `pnpm build` before starting',
    '  --check           Verify x64 dependencies, binaries, and env without starting',
    '  --port <port>     Port to listen on (default: 3003, or PORT env)',
    '  --bin-dir <dir>   Cache directory for downloaded darwin-x64 nats-server/weed',
    '  --no-open         Do not open the browser automatically once ready',
    '  -h, --help        Show this help message',
    '',
    'First-time admin setup (required to configure a speech provider):',
    '  Set BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD (16+ chars) in .env',
    '  or your shell before the first start, then sign in and change the password',
    '  in Settings -> Account to unlock Settings -> Admin -> Providers.',
    '',
    'Notes for Intel Macs:',
    '  - Built-in Kokoro, Whisper alignment, and PP-DocLayoutV3 require native ONNX',
    '    (onnxruntime-node has no darwin-x64 binary), so OpenReader automatically uses',
    '    the PDF text layer and works with any configured cloud or self-hosted TTS',
    '    provider (Fish Audio, OpenRouter, OpenAI, Google AI Studio, or Kokoro-FastAPI).',
  ].join('\n');
}

/**
 * Strictly parses a TCP port number from a CLI flag or env string.
 * Rejects trailing characters, decimals, negatives, 0, and values > 65535.
 *
 * @param {string | undefined} raw
 * @param {string} label
 * @returns {number}
 */
export function parseStrictPort(raw, label = 'port') {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!STRICT_PORT_RE.test(trimmed)) {
    throw new Error(`Invalid ${label} value: ${raw ?? '(missing)'} (expected an integer 1-65535).`);
  }
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`Invalid ${label} value: ${raw} (expected an integer 1-65535).`);
  }
  return parsed;
}

export function parseIntelMacArgs(argv) {
  const args = {
    dev: false,
    build: false,
    check: false,
    open: true,
    port: null,
    binDir: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--dev') args.dev = true;
    else if (token === '--build') args.build = true;
    else if (token === '--check') args.check = true;
    else if (token === '--no-open') args.open = false;
    else if (token === '-h' || token === '--help') args.help = true;
    else if (token === '--port') {
      args.port = parseStrictPort(argv[++i], '--port');
    } else if (token === '--bin-dir') {
      const raw = argv[++i];
      if (!raw) throw new Error('Missing directory after --bin-dir');
      args.binDir = path.resolve(raw);
    } else {
      throw new Error(`Unknown argument: ${token}`);
    }
  }
  return args;
}

/** Parses simple KEY=VALUE lines from a .env file without mutating process.env. */
export function parseEnvFile(filePath) {
  const values = {};
  if (!fs.existsSync(filePath)) return values;
  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

export function resolveIntelMacBinaryPins(pinsJson) {
  const nats = pinsJson?.nats?.targets?.[INTEL_MAC_TARGET];
  const weed = pinsJson?.weed?.targets?.[INTEL_MAC_TARGET];
  if (!nats?.url || !nats?.sha256) {
    throw new Error(`desktop/runtime-binaries.json is missing a ${INTEL_MAC_TARGET} pin for nats.`);
  }
  if (!weed?.url || !weed?.sha256) {
    throw new Error(`desktop/runtime-binaries.json is missing a ${INTEL_MAC_TARGET} pin for weed.`);
  }
  return { nats, weed };
}

export function loadIntelMacBinaryPins(repoRoot = DEFAULT_REPO_ROOT) {
  const pinsPath = path.join(repoRoot, 'desktop', 'runtime-binaries.json');
  return resolveIntelMacBinaryPins(JSON.parse(fs.readFileSync(pinsPath, 'utf8')));
}

function versionArgsForBinary(binaryName) {
  return binaryName === 'weed' ? ['version'] : ['-v'];
}

/**
 * Checks that `binaryName` can be executed on PATH and exits cleanly (status 0).
 *
 * @param {string} binaryName
 * @param {Record<string, string | undefined>} [env]
 */
export function isBinaryAvailable(binaryName, env = process.env) {
  const result = spawnSync(binaryName, versionArgsForBinary(binaryName), {
    env,
    stdio: 'ignore',
  });
  return !result.error && result.status === 0;
}

/**
 * Checks whether a cached binary file at `binaryPath` is present, executable,
 * and actually runnable on this host (exits with status 0).
 *
 * @param {string} binaryPath
 * @param {string} binaryName
 * @param {Record<string, string | undefined>} [env]
 */
export function inspectCachedBinary(binaryPath, binaryName, env = process.env) {
  if (!fs.existsSync(binaryPath)) return { state: 'missing', detail: 'not cached' };
  try {
    const stat = fs.statSync(binaryPath);
    if (!stat.isFile()) return { state: 'unusable', detail: 'not a regular file' };
    fs.accessSync(binaryPath, fs.constants.X_OK);
  } catch {
    return { state: 'unusable', detail: 'missing executable permission' };
  }
  const probe = spawnSync(binaryPath, versionArgsForBinary(binaryName), {
    env,
    stdio: 'ignore',
  });
  if (probe.error || probe.status !== 0) {
    const reason = probe.error ? probe.error.message : `exited with status ${probe.status}`;
    return { state: 'unusable', detail: reason };
  }
  return { state: 'usable', detail: binaryPath };
}

export function prependPath(binDir, currentPath = '') {
  const parts = currentPath ? currentPath.split(path.delimiter).filter(Boolean) : [];
  if (parts[0] === binDir) return currentPath;
  return [binDir, ...parts.filter((part) => part !== binDir)].join(path.delimiter);
}

function findFileRecursive(root, filename) {
  for (const entry of fs.readdirSync(root, { withFileTypes: true, recursive: true })) {
    if (entry.isFile() && entry.name === filename) {
      return path.join(entry.parentPath, entry.name);
    }
  }
  throw new Error(`${filename} not found after extracting archive in ${root}`);
}

/**
 * @param {{
 *   binDir: string,
 *   pins: { nats: { url: string, sha256: string }, weed: { url: string, sha256: string } },
 *   env?: Record<string, string | undefined>,
 *   downloadVerifiedFn?: typeof downloadVerified,
 *   extractArchiveFn?: typeof extractArchive,
 *   isAvailableFn?: typeof isBinaryAvailable,
 *   inspectCachedFn?: typeof inspectCachedBinary,
 *   log?: (...args: unknown[]) => void,
 * }} options
 */
export async function ensureIntelMacBinaries({
  binDir,
  pins,
  env = process.env,
  downloadVerifiedFn = downloadVerified,
  extractArchiveFn = extractArchive,
  isAvailableFn = isBinaryAvailable,
  inspectCachedFn = inspectCachedBinary,
  log = console.log,
}) {
  fs.mkdirSync(binDir, { recursive: true });
  const envWithCache = { ...env, PATH: prependPath(binDir, env.PATH ?? '') };
  const provisioned = [];

  for (const [key, binaryName] of [['nats', 'nats-server'], ['weed', 'weed']]) {
    const cachedBinary = path.join(binDir, binaryName);
    const cached = inspectCachedFn(cachedBinary, binaryName, envWithCache);
    if (cached.state === 'usable') continue;
    if (cached.state === 'unusable') {
      log(`[intel-mac] cached ${binaryName} at ${cachedBinary} is unusable (${cached.detail}); replacing...`);
      fs.rmSync(cachedBinary, { force: true });
    } else if (isAvailableFn(binaryName, env)) {
      continue;
    }

    const pin = pins[key];
    const work = fs.mkdtempSync(path.join(os.tmpdir(), `openreader-intel-${key}-`));
    try {
      const archiveName = path.basename(new URL(pin.url).pathname);
      const archivePath = path.join(work, archiveName);
      log(`[intel-mac] downloading pinned ${binaryName} (${INTEL_MAC_TARGET})...`);
      await downloadVerifiedFn(pin.url, archivePath, pin.sha256);
      const unpacked = path.join(work, 'unpacked');
      fs.mkdirSync(unpacked, { recursive: true });
      extractArchiveFn(archivePath, unpacked);
      const extracted = findFileRecursive(unpacked, binaryName);
      fs.copyFileSync(extracted, cachedBinary);
      fs.chmodSync(cachedBinary, 0o755);
      provisioned.push(binaryName);
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }

  return { binDir, provisioned, path: envWithCache.PATH };
}

function assertNotSymlink(filePath) {
  try {
    const stat = fs.lstatSync(filePath);
    if (stat.isSymbolicLink()) {
      throw new Error(`Refusing to use symlinked secret file: ${filePath}`);
    }
    if (!stat.isFile()) {
      throw new Error(`Secret path is not a regular file: ${filePath}`);
    }
    return true;
  } catch (error) {
    if (error && error.code === 'ENOENT') return false;
    throw error;
  }
}

export function readOrCreateAuthSecret(secretPath) {
  if (assertNotSymlink(secretPath)) {
    const existing = fs.readFileSync(secretPath, 'utf8').trim();
    if (existing.length >= 32) {
      if (process.platform !== 'win32') fs.chmodSync(secretPath, 0o600);
      return { secret: existing, created: false };
    }
  }
  fs.mkdirSync(path.dirname(secretPath), { recursive: true });
  const secret = randomBytes(32).toString('base64url');
  const tmpPath = `${secretPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, `${secret}\n`, { mode: 0o600, flag: 'wx' });
  if (process.platform !== 'win32') fs.chmodSync(tmpPath, 0o600);
  fs.renameSync(tmpPath, secretPath);
  return { secret, created: true };
}

function isLocalhostName(hostname) {
  const normalized = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1';
}

/**
 * Prepares the environment required BEFORE running `pnpm build` or launching
 * OpenReader on Intel Mac. Preserves shell > .env.local > .env precedence,
 * defaults to local-only binding (`127.0.0.1`), validates PORT strictly, and
 * guarantees AUTH_SECRET and BASE_URL are populated so Next.js build and
 * bootstrap preflight both succeed on a fresh checkout.
 *
 * @param {{
 *   repoRoot?: string,
 *   env?: Record<string, string | undefined>,
 *   port?: number | null,
 *   binDir?: string,
 *   secretPath?: string,
 *   createSecret?: boolean,
 * }} [options]
 */
export function prepareIntelMacEnv({
  repoRoot = DEFAULT_REPO_ROOT,
  env = process.env,
  port = null,
  binDir = path.join(repoRoot, 'docstore', 'bin', INTEL_MAC_TARGET),
  secretPath = path.join(repoRoot, 'docstore', 'intel-mac-auth-secret'),
  createSecret = true,
} = {}) {
  const fromDotEnv = parseEnvFile(path.join(repoRoot, '.env'));
  const fromDotEnvLocal = parseEnvFile(path.join(repoRoot, '.env.local'));
  const mergedFiles = { ...fromDotEnv, ...fromDotEnvLocal };

  const resolveValue = (key) => {
    const shellValue = env[key];
    if (typeof shellValue === 'string' && shellValue.trim()) return shellValue.trim();
    const fileValue = mergedFiles[key];
    if (typeof fileValue === 'string' && fileValue.trim()) return fileValue.trim();
    return '';
  };

  let resolvedPort;
  if (port !== null && port !== undefined) {
    resolvedPort = parseStrictPort(String(port), '--port');
  } else {
    const configuredPort = resolveValue('PORT');
    resolvedPort = configuredPort ? parseStrictPort(configuredPort, 'PORT') : DEFAULT_PORT;
  }

  const host = resolveValue('HOSTNAME') || DEFAULT_HOST;
  const nextEnv = { ...env };
  nextEnv.PORT = String(resolvedPort);
  nextEnv.HOSTNAME = host;
  nextEnv.PATH = prependPath(binDir, nextEnv.PATH ?? '');

  let generatedAuthSecret = false;
  let authSecret = resolveValue('AUTH_SECRET');
  if (!authSecret) {
    if (createSecret) {
      const stored = readOrCreateAuthSecret(secretPath);
      authSecret = stored.secret;
      generatedAuthSecret = stored.created;
    } else if (assertNotSymlink(secretPath)) {
      const existing = fs.readFileSync(secretPath, 'utf8').trim();
      if (existing.length >= 32) authSecret = existing;
    }
  } else if (authSecret.length < 32) {
    throw new Error('AUTH_SECRET must be at least 32 characters long.');
  }
  if (authSecret) {
    nextEnv.AUTH_SECRET = authSecret;
  }

  let baseUrl = resolveValue('BASE_URL');
  const defaultOrigin = `http://${DEFAULT_HOST}:${resolvedPort}`;
  if (!baseUrl) {
    baseUrl = defaultOrigin;
  } else if (port !== null && port !== undefined) {
    // Explicit --port updates a local BASE_URL port so auth cookies and
    // OAuth origins stay aligned with the requested listener.
    try {
      const parsed = new URL(baseUrl);
      if (isLocalhostName(parsed.hostname)) {
        parsed.port = String(resolvedPort);
        baseUrl = parsed.origin;
      }
    } catch {
      // Keep explicit BASE_URL and let bootstrap preflight report it.
    }
  }
  nextEnv.BASE_URL = baseUrl;

  if (!resolveValue('USE_EMBEDDED_WEED_MINI')) {
    nextEnv.USE_EMBEDDED_WEED_MINI = 'true';
  }

  return {
    env: nextEnv,
    host,
    port: resolvedPort,
    baseUrl,
    generatedAuthSecret,
    secretPath,
  };
}

/**
 * Builds the `pnpm` argument list that invokes `@openreader/bootstrap` with
 * an explicit Next.js host and port instead of the hardcoded-3003 scripts.
 *
 * @param {{ dev?: boolean, host?: string, port: number }} options
 */
export function buildBootstrapLaunchArgs({ dev = false, host = DEFAULT_HOST, port }) {
  const validPort = parseStrictPort(String(port), 'port');
  const bootstrapScript = dev ? 'dev' : 'start';
  const nextSubcommand = dev ? 'dev' : 'start';
  return [
    '--filter',
    '@openreader/bootstrap',
    bootstrapScript,
    'pnpm',
    'exec',
    'next',
    nextSubcommand,
    '-H',
    host,
    '-p',
    String(validPort),
  ];
}

/**
 * @param {{
 *   repoRoot?: string,
 *   requireImpl?: NodeRequire,
 *   env?: Record<string, string | undefined>,
 * }} [options]
 */
export function checkX64Dependencies({
  repoRoot = DEFAULT_REPO_ROOT,
  requireImpl = createRequire(path.join(repoRoot, 'package.json')),
  env = process.env,
} = {}) {
  const results = [];

  for (const pkg of ['better-sqlite3', '@napi-rs/canvas']) {
    try {
      requireImpl(pkg);
      results.push({ name: pkg, ok: true, detail: 'loaded' });
    } catch (error) {
      results.push({
        name: pkg,
        ok: false,
        detail: `${error instanceof Error ? error.message : String(error)} — try \`pnpm install\` or \`pnpm rebuild ${pkg}\``,
      });
    }
  }

  const configuredFfmpeg = env.FFMPEG_BIN?.trim();
  if (configuredFfmpeg && fs.existsSync(configuredFfmpeg)) {
    results.push({ name: 'ffmpeg', ok: true, detail: `FFMPEG_BIN=${configuredFfmpeg}` });
  } else {
    let ffmpegOk = false;
    let detail = 'not found';
    try {
      const staticPath = requireImpl('ffmpeg-static');
      if (typeof staticPath === 'string' && fs.existsSync(staticPath)) {
        ffmpegOk = true;
        detail = staticPath;
      }
    } catch {
      // Fall through to system PATH check.
    }
    if (!ffmpegOk) {
      const probe = spawnSync('ffmpeg', ['-version'], { env, stdio: 'ignore' });
      if (!probe.error && probe.status === 0) {
        ffmpegOk = true;
        detail = 'system PATH';
      }
    }
    results.push({
      name: 'ffmpeg',
      ok: ffmpegOk,
      detail: ffmpegOk ? detail : 'missing ffmpeg-static and system ffmpeg (run `pnpm install` or set FFMPEG_BIN)',
    });
  }

  return {
    ok: results.every((entry) => entry.ok),
    results,
  };
}

export function needsBuild(repoRoot = DEFAULT_REPO_ROOT) {
  return !fs.existsSync(path.join(repoRoot, '.next', 'required-server-files.json'))
    || !fs.existsSync(path.join(repoRoot, 'packages', 'compute-worker', 'dist', 'server.js'));
}

function isPortAvailable(port, host = DEFAULT_HOST) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once('error', () => resolve(false));
    server.listen(port, host, () => server.close(() => resolve(true)));
  });
}

async function waitForAppReady(baseUrl, child) {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) return false;
    try {
      const response = await fetch(`${baseUrl}/api/auth/ok`, { signal: AbortSignal.timeout(2000) });
      if (response.ok) return true;
    } catch {
      // Keep polling until ready.
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  return false;
}

function runSyncChecked(cmd, args, options) {
  const result = spawnSync(cmd, args, { stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Command failed (${result.status}): ${cmd} ${args.join(' ')}`);
  }
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseIntelMacArgs(argv);
  if (args.help) {
    console.log(usageText());
    return 0;
  }

  const repoRoot = DEFAULT_REPO_ROOT;
  const binDir = args.binDir
    ?? (process.env.OPENREADER_BIN_CACHE_DIR?.trim()
      ? path.resolve(process.env.OPENREADER_BIN_CACHE_DIR.trim())
      : path.join(repoRoot, 'docstore', 'bin', INTEL_MAC_TARGET));

  if (process.platform !== 'darwin' || process.arch !== 'x64') {
    console.warn(
      `[intel-mac] Running on ${process.platform}-${process.arch} (this runner targets Intel Mac darwin-x64).`,
    );
  }

  const pnpmCheck = spawnSync('pnpm', ['--version'], { env: process.env, encoding: 'utf8' });
  if (pnpmCheck.error || pnpmCheck.status !== 0) {
    console.error('[intel-mac] `pnpm` was not found on PATH. Install pnpm 12 (`brew install pnpm` or `npm install -g pnpm@12`).');
    return 1;
  }

  const prepared = prepareIntelMacEnv({
    repoRoot,
    env: process.env,
    port: args.port,
    binDir,
    createSecret: !args.check,
  });
  const deps = checkX64Dependencies({ repoRoot, env: prepared.env });
  for (const entry of deps.results) {
    console.log(`[intel-mac] dependency ${entry.name}: ${entry.ok ? 'OK' : 'MISSING'} (${entry.detail})`);
  }
  if (!deps.ok) {
    console.error('[intel-mac] Required x64 runtime dependencies are missing. Run `pnpm install` first.');
    return 1;
  }

  const pins = loadIntelMacBinaryPins(repoRoot);
  if (args.check) {
    for (const binaryName of ['nats-server', 'weed']) {
      const cached = inspectCachedBinary(path.join(binDir, binaryName), binaryName, prepared.env);
      if (cached.state === 'usable') {
        console.log(`[intel-mac] binary ${binaryName}: available (${cached.detail})`);
      } else if (cached.state === 'unusable') {
        console.log(
          `[intel-mac] binary ${binaryName}: UNUSABLE cached binary (${cached.detail}) — will re-download pinned ${INTEL_MAC_TARGET} archive on start`,
        );
      } else if (isBinaryAvailable(binaryName, process.env)) {
        console.log(`[intel-mac] binary ${binaryName}: available (PATH)`);
      } else {
        console.log(
          `[intel-mac] binary ${binaryName}: not installed — will download pinned ${INTEL_MAC_TARGET} archive on start`,
        );
      }
    }
    console.log(`[intel-mac] BASE_URL=${prepared.baseUrl} HOSTNAME=${prepared.host} PORT=${prepared.port} (Node ${process.version}, pnpm ${pnpmCheck.stdout.trim()})`);
    if (!prepared.env.AUTH_SECRET) {
      console.log(`[intel-mac] AUTH_SECRET: will be generated once (mode 0600) at ${prepared.secretPath} on start`);
    }
    console.log('[intel-mac] First-time admin setup: set BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD (16+ chars) before first start, then change the password in Settings -> Account to unlock Admin -> Providers.');
    console.log('[intel-mac] Note: built-in Kokoro, Whisper timing, and PP-DocLayoutV3 are disabled on Intel Macs; PDFs use the text layer and playback uses any configured cloud or self-hosted TTS server.');
    console.log('[intel-mac] preflight check passed.');
    return 0;
  }

  const binaries = await ensureIntelMacBinaries({
    binDir,
    pins,
    env: prepared.env,
  });
  prepared.env.PATH = binaries.path;
  if (binaries.provisioned.length > 0) {
    console.log(`[intel-mac] provisioned ${binaries.provisioned.join(', ')} into ${binDir}`);
  }

  console.log(`[intel-mac] BASE_URL=${prepared.baseUrl} HOSTNAME=${prepared.host} PORT=${prepared.port} (Node ${process.version}, pnpm ${pnpmCheck.stdout.trim()})`);
  if (prepared.generatedAuthSecret) {
    console.log(`[intel-mac] generated persistent AUTH_SECRET (mode 0600) at ${prepared.secretPath}`);
  }
  console.log('[intel-mac] First-time admin setup: set BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD (16+ chars) before first start, then change the password in Settings -> Account to unlock Admin -> Providers.');
  console.log('[intel-mac] Note: built-in Kokoro, Whisper timing, and PP-DocLayoutV3 are disabled on Intel Macs; PDFs use the text layer and playback uses any configured cloud or self-hosted TTS server.');

  if (!await isPortAvailable(prepared.port, prepared.host)) {
    console.error(`[intel-mac] Port ${prepared.port} on ${prepared.host} is already in use. Stop the other server or pass --port <port>.`);
    return 1;
  }

  if (!args.dev && (args.build || needsBuild(repoRoot))) {
    console.log('[intel-mac] building OpenReader (with AUTH_SECRET and BASE_URL configured)...');
    runSyncChecked('pnpm', ['build'], { cwd: repoRoot, env: prepared.env });
  }

  const launchArgs = buildBootstrapLaunchArgs({
    dev: args.dev,
    host: prepared.host,
    port: prepared.port,
  });
  console.log(`[intel-mac] starting OpenReader on http://${prepared.host}:${prepared.port}...`);
  const child = spawn('pnpm', launchArgs, {
    cwd: repoRoot,
    env: prepared.env,
    stdio: 'inherit',
  });

  const forwardSignal = (signal) => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill(signal);
    }
  };
  process.once('SIGINT', () => forwardSignal('SIGINT'));
  process.once('SIGTERM', () => forwardSignal('SIGTERM'));

  if (args.open && process.platform === 'darwin') {
    void waitForAppReady(`http://${prepared.host}:${prepared.port}`, child).then((ready) => {
      if (ready) spawn('open', [prepared.baseUrl], { stdio: 'ignore', detached: true }).unref();
    });
  }

  return await new Promise((resolve) => {
    child.once('exit', (code, signal) => {
      if (typeof code === 'number') resolve(code);
      else if (signal) resolve(1);
      else resolve(0);
    });
    child.once('error', (error) => {
      console.error(`[intel-mac] failed to start pnpm: ${error.message}`);
      resolve(1);
    });
  });
}

function isEntrypoint() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
  }
}

if (isEntrypoint()) {
  main().then((code) => process.exit(code)).catch((error) => {
    console.error(`[intel-mac] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
