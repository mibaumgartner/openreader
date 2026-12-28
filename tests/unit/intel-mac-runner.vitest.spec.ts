import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  buildBootstrapLaunchArgs,
  checkX64Dependencies,
  ensureIntelMacBinaries,
  inspectCachedBinary,
  isBinaryAvailable,
  loadIntelMacBinaryPins,
  parseIntelMacArgs,
  parseStrictPort,
  prepareIntelMacEnv,
  prependPath,
  resolveIntelMacBinaryPins,
} from '../../scripts/intel-mac-run.mjs';
import { RUNTIME_SEED, runtimeSeedForPlatform } from '../../desktop/src/runtime.mjs';

const tempDirs: string[] = [];

function makeTempDir(prefix: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Intel Mac runner and darwin-x64 runtime support', () => {
  test('parses CLI flags and validates --port', () => {
    expect(parseIntelMacArgs([])).toEqual({
      dev: false,
      build: false,
      check: false,
      open: true,
      port: null,
      binDir: null,
      help: false,
    });

    expect(parseIntelMacArgs(['--dev', '--build', '--check', '--no-open', '--port', '4123'])).toMatchObject({
      dev: true,
      build: true,
      check: true,
      open: false,
      port: 4123,
    });

    expect(() => parseIntelMacArgs(['--port', '0'])).toThrow(/Invalid --port/);
    expect(() => parseIntelMacArgs(['--port', '70000'])).toThrow(/Invalid --port/);
    expect(() => parseIntelMacArgs(['--port', '3003abc'])).toThrow(/Invalid --port/);
    expect(() => parseIntelMacArgs(['--port', '3003.5'])).toThrow(/Invalid --port/);
    expect(() => parseIntelMacArgs(['--unknown'])).toThrow(/Unknown argument/);
    expect(parseStrictPort('4040')).toBe(4040);
  });

  test('builds bootstrap launch args with local-only bind and explicit custom port', () => {
    expect(buildBootstrapLaunchArgs({ dev: false, port: 4123 })).toEqual([
      '--filter', '@openreader/bootstrap', 'start',
      'pnpm', 'exec', 'next', 'start', '-H', '127.0.0.1', '-p', '4123',
    ]);
    expect(buildBootstrapLaunchArgs({ dev: true, host: '127.0.0.1', port: 4567 })).toEqual([
      '--filter', '@openreader/bootstrap', 'dev',
      'pnpm', 'exec', 'next', 'dev', '-H', '127.0.0.1', '-p', '4567',
    ]);
  });

  test('pins verified darwin-x64 nats-server and weed binaries in desktop/runtime-binaries.json', () => {
    const pins = loadIntelMacBinaryPins();
    expect(pins.nats.url).toMatch(/^https:\/\/.*darwin-amd64\.tar\.gz$/);
    expect(pins.nats.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(pins.weed.url).toMatch(/^https:\/\/.*darwin_amd64\.tar\.gz$/);
    expect(pins.weed.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(() => resolveIntelMacBinaryPins({})).toThrow(/darwin-x64/);
  });

  test('omits kokoro-local desktop seed on darwin-x64 while preserving it on Apple silicon', () => {
    expect(runtimeSeedForPlatform('darwin', 'x64')).toBeNull();
    expect(runtimeSeedForPlatform('darwin', 'arm64')).toBe(RUNTIME_SEED);
    expect(runtimeSeedForPlatform('linux', 'x64')).toBe(RUNTIME_SEED);
  });

  test('populates persistent AUTH_SECRET and BASE_URL before build without overwriting user files', () => {
    const repoDir = makeTempDir('or-intel-env-');
    const secretPath = path.join(repoDir, 'docstore', 'intel-mac-auth-secret');
    const binDir = path.join(repoDir, 'docstore', 'bin', 'darwin-x64');

    const first = prepareIntelMacEnv({ repoRoot: repoDir, env: {}, binDir, secretPath });
    expect(first.generatedAuthSecret).toBe(true);
    expect(first.env.AUTH_SECRET?.length).toBeGreaterThanOrEqual(32);
    expect(first.env.BASE_URL).toBe('http://127.0.0.1:3003');
    expect(first.env.PORT).toBe('3003');
    expect(first.env.USE_EMBEDDED_WEED_MINI).toBe('true');
    if (process.platform !== 'win32') {
      expect(fs.statSync(secretPath).mode & 0o777).toBe(0o600);
    }

    const second = prepareIntelMacEnv({ repoRoot: repoDir, env: {}, binDir, secretPath });
    expect(second.generatedAuthSecret).toBe(false);
    expect(second.env.AUTH_SECRET).toBe(first.env.AUTH_SECRET);
    expect(first.host).toBe('127.0.0.1');
    expect(first.env.HOSTNAME).toBe('127.0.0.1');
  });

  test('rejects malformed PORT, short AUTH_SECRET, and symlinked secret files', () => {
    const repoDir = makeTempDir('or-intel-guard-');
    expect(() => prepareIntelMacEnv({ repoRoot: repoDir, env: { PORT: '3003abc' }, createSecret: false }))
      .toThrow(/Invalid PORT/);
    expect(() => prepareIntelMacEnv({ repoRoot: repoDir, env: { AUTH_SECRET: 'too-short' }, createSecret: false }))
      .toThrow(/at least 32 characters/);

    const target = path.join(repoDir, 'other-file');
    fs.writeFileSync(target, 'x'.repeat(40));
    const symlinkSecret = path.join(repoDir, 'docstore', 'intel-mac-auth-secret');
    fs.mkdirSync(path.dirname(symlinkSecret), { recursive: true });
    fs.symlinkSync(target, symlinkSecret);
    expect(() => prepareIntelMacEnv({ repoRoot: repoDir, env: {}, secretPath: symlinkSecret }))
      .toThrow(/symlinked secret file/);
  });

  test('respects shell > .env.local > .env precedence and updates localhost BASE_URL when --port is given', () => {
    const repoDir = makeTempDir('or-intel-precedence-');
    fs.writeFileSync(path.join(repoDir, '.env'), 'AUTH_SECRET=from-dotenv-secret-value-1234567890\nBASE_URL=http://localhost:3003\n');
    fs.writeFileSync(path.join(repoDir, '.env.local'), 'AUTH_SECRET=from-dotenv-local-secret-1234567890\n');

    const prepared = prepareIntelMacEnv({
      repoRoot: repoDir,
      env: {},
      port: 3456,
      createSecret: false,
    });
    expect(prepared.env.AUTH_SECRET).toBe('from-dotenv-local-secret-1234567890');
    expect(prepared.env.BASE_URL).toBe('http://localhost:3456');
    expect(prepared.env.PORT).toBe('3456');

    const withShell = prepareIntelMacEnv({
      repoRoot: repoDir,
      env: { AUTH_SECRET: 'shell-secret-wins-123456789012345678' },
      createSecret: false,
    });
    expect(withShell.env.AUTH_SECRET).toBe('shell-secret-wins-123456789012345678');
  });

  test('does not create a secret file during --check (createSecret: false)', () => {
    const repoDir = makeTempDir('or-intel-check-');
    const secretPath = path.join(repoDir, 'docstore', 'intel-mac-auth-secret');
    const prepared = prepareIntelMacEnv({ repoRoot: repoDir, env: {}, secretPath, createSecret: false });
    expect(prepared.env.AUTH_SECRET).toBeUndefined();
    expect(fs.existsSync(secretPath)).toBe(false);
  });

  test('provisions missing darwin-x64 binaries into binDir and prepends PATH cleanly', async () => {
    const binDir = makeTempDir('or-intel-bins-');
    const pins = loadIntelMacBinaryPins();
    const downloadVerifiedFn = vi.fn(async (_url: string, archivePath: string) => {
      fs.writeFileSync(archivePath, 'fake-archive');
    });
    const extractArchiveFn = vi.fn((archivePath: string, dest: string) => {
      const name = archivePath.includes('nats') ? 'nats-server' : 'weed';
      fs.writeFileSync(path.join(dest, name), '#!/bin/sh\necho ok\n');
    });

    const result = await ensureIntelMacBinaries({
      binDir,
      pins,
      env: { PATH: '/usr/bin:/bin' },
      downloadVerifiedFn,
      extractArchiveFn,
      isAvailableFn: () => false,
      inspectCachedFn: () => ({ state: 'missing', detail: 'not cached' }),
      log: () => {},
    });

    expect(result.provisioned).toEqual(['nats-server', 'weed']);
    expect(fs.existsSync(path.join(binDir, 'nats-server'))).toBe(true);
    expect(fs.existsSync(path.join(binDir, 'weed'))).toBe(true);
    expect(result.path.split(path.delimiter)[0]).toBe(binDir);
    expect(prependPath(binDir, result.path)).toBe(result.path);
  });

  test('distinguishes unusable cached binaries (missing +x or nonzero exit) and replaces them', async () => {
    const binDir = makeTempDir('or-intel-unusable-');
    const nonExec = path.join(binDir, 'nats-server');
    fs.writeFileSync(nonExec, '#!/bin/sh\nexit 0\n', { mode: 0o644 });
    expect(inspectCachedBinary(nonExec, 'nats-server')).toMatchObject({ state: 'unusable' });

    const failing = path.join(binDir, 'weed');
    fs.writeFileSync(failing, '#!/bin/sh\nexit 2\n', { mode: 0o755 });
    expect(inspectCachedBinary(failing, 'weed')).toMatchObject({ state: 'unusable' });
    expect(isBinaryAvailable('weed', { PATH: binDir })).toBe(false);

    const pins = loadIntelMacBinaryPins();
    const downloadVerifiedFn = vi.fn(async (_url: string, archivePath: string) => {
      fs.writeFileSync(archivePath, 'fake-archive');
    });
    const extractArchiveFn = vi.fn((archivePath: string, dest: string) => {
      const name = archivePath.includes('nats') ? 'nats-server' : 'weed';
      fs.writeFileSync(path.join(dest, name), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    });

    const replaced = await ensureIntelMacBinaries({
      binDir,
      pins,
      env: { PATH: '/usr/bin:/bin' },
      downloadVerifiedFn,
      extractArchiveFn,
      isAvailableFn: () => false,
      log: () => {},
    });
    expect(replaced.provisioned).toEqual(['nats-server', 'weed']);
    expect(inspectCachedBinary(nonExec, 'nats-server')).toMatchObject({ state: 'usable' });
    expect(inspectCachedBinary(failing, 'weed')).toMatchObject({ state: 'usable' });
  });

  test('verifies x64 native runtime dependencies', () => {
    const fakeFfmpeg = path.join(makeTempDir('or-intel-ffmpeg-'), 'ffmpeg');
    fs.writeFileSync(fakeFfmpeg, 'bin');

    const passing = checkX64Dependencies({
      env: { FFMPEG_BIN: fakeFfmpeg },
      requireImpl: ((name: string) => ({ name })) as never,
    });
    expect(passing.ok).toBe(true);

    const failing = checkX64Dependencies({
      env: { PATH: '' },
      requireImpl: ((name: string) => {
        if (name === 'better-sqlite3') throw new Error('ABI mismatch');
        if (name === 'ffmpeg-static') throw new Error('missing');
        return {};
      }) as never,
    });
    expect(failing.ok).toBe(false);
    expect(failing.results.find((entry) => entry.name === 'better-sqlite3')?.ok).toBe(false);
    expect(failing.results.find((entry) => entry.name === 'better-sqlite3')?.detail).toContain('pnpm rebuild better-sqlite3');
  });
});
