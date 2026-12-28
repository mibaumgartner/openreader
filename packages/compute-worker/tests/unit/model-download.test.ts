import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { downloadModelArtifact } from '../../src/inference/model-download';

const cleanupDirs: string[] = [];

afterEach(async () => {
  await Promise.all(cleanupDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('model artifact downloads', () => {
  test('streams byte progress while preserving the downloaded artifact', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'openreader-model-download-'));
    cleanupDirs.push(dir);
    const outPath = join(dir, 'model.bin');
    const progress: Array<{ downloadedBytes: number; totalBytes: number }> = [];
    const fetchImpl = vi.fn(async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Uint8Array.from([1, 2]));
        controller.enqueue(Uint8Array.from([3, 4, 5]));
        controller.close();
      },
    }), {
      status: 200,
      headers: { 'content-length': '5' },
    }));

    await expect(downloadModelArtifact({
      url: 'https://models.example/model.bin',
      outPath,
      expectedBytes: 5,
      fetchImpl,
      onProgress: (snapshot) => { progress.push(snapshot); },
    })).resolves.toBe(5);

    expect([...await readFile(outPath)]).toEqual([1, 2, 3, 4, 5]);
    expect(progress).toEqual([
      { downloadedBytes: 0, totalBytes: 5 },
      { downloadedBytes: 2, totalBytes: 5 },
      { downloadedBytes: 5, totalBytes: 5 },
    ]);
  });

  test('handles invalid Content-Length headers without emitting NaN progress', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'openreader-model-download-'));
    cleanupDirs.push(dir);
    const outPath = join(dir, 'model.bin');
    const progress: Array<{ downloadedBytes: number; totalBytes: number }> = [];
    const fetchImpl = vi.fn(async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Uint8Array.from([7, 8, 9]));
        controller.close();
      },
    }), {
      status: 200,
      headers: { 'content-length': 'not-a-number' },
    }));

    await expect(downloadModelArtifact({
      url: 'https://models.example/model.bin',
      outPath,
      fetchImpl,
      onProgress: (snapshot) => { progress.push(snapshot); },
    })).resolves.toBe(3);

    expect(progress.every((entry) => Number.isFinite(entry.totalBytes))).toBe(true);
  });

  test('rejects streams truncated below their declared Content-Length', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'openreader-model-download-'));
    cleanupDirs.push(dir);
    const outPath = join(dir, 'truncated.bin');
    const fetchImpl = vi.fn(async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Uint8Array.from([1, 2]));
        controller.close();
      },
    }), {
      status: 200,
      headers: { 'content-length': '10' },
    }));

    await expect(downloadModelArtifact({
      url: 'https://models.example/truncated.bin',
      outPath,
      fetchImpl,
    })).rejects.toThrow(/Truncated download.*2 of 10 bytes/);
  });

  test('does not reject decoded bytes against compressed Content-Length when Content-Encoding is set', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'openreader-model-download-'));
    cleanupDirs.push(dir);
    const outPath = join(dir, 'gzipped.bin');
    const fetchImpl = vi.fn(async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]));
        controller.close();
      },
    }), {
      status: 200,
      headers: {
        'content-encoding': 'gzip',
        'content-length': '4',
      },
    }));

    await expect(downloadModelArtifact({
      url: 'https://models.example/gzipped.bin',
      outPath,
      expectedBytes: 8,
      fetchImpl,
    })).resolves.toBe(8);
    expect([...await readFile(outPath)]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });
});
