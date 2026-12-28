import { open, writeFile } from 'node:fs/promises';

export type ModelComponentState = 'pending' | 'downloading' | 'verifying' | 'ready' | 'failed';

/** One named part of a multi-file model, such as a voice's weights or data. */
export type ModelComponentProgress = {
  name: string;
  totalBytes: number;
  downloadedBytes: number;
  state: ModelComponentState;
};

export type ModelDownloadProgress = {
  downloadedBytes: number;
  totalBytes: number;
  components?: ModelComponentProgress[];
};

export type ModelDownloadProgressHandler = (
  progress: ModelDownloadProgress,
) => void | Promise<void>;

export type ModelFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export async function downloadModelArtifact(input: {
  url: string;
  outPath: string;
  expectedBytes?: number;
  fetchImpl?: ModelFetch;
  onProgress?: ModelDownloadProgressHandler;
  /** Stops the transfer; the partial file is left for the caller to remove. */
  signal?: AbortSignal;
}): Promise<number> {
  const response = await (input.fetchImpl ?? fetch)(input.url, { signal: input.signal });
  if (!response.ok) {
    throw new Error(`Download failed for ${input.url}: ${response.status} ${response.statusText}`);
  }

  const contentEncoding = (response.headers.get('content-encoding') ?? '').trim().toLowerCase();
  const hasContentEncoding = contentEncoding !== '' && contentEncoding !== 'identity';
  const rawContentLength = Number(response.headers.get('content-length') ?? 0);
  // Content-Length reflects the compressed wire size when content-encoding is set,
  // while fetch() yields decoded bytes; only compare decoded length against it when unencoded.
  const responseBytes = !hasContentEncoding && Number.isFinite(rawContentLength) && rawContentLength > 0
    ? rawContentLength
    : 0;
  const expectedBytes = Number.isFinite(Number(input.expectedBytes)) && Number(input.expectedBytes) > 0
    ? Number(input.expectedBytes)
    : 0;
  const totalBytes = expectedBytes || responseBytes;
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    input.signal?.throwIfAborted();
    if (responseBytes > 0 && bytes.byteLength !== responseBytes) {
      throw new Error(`Truncated download for ${input.url}: received ${bytes.byteLength} of ${responseBytes} bytes`);
    }
    await input.onProgress?.({ downloadedBytes: bytes.byteLength, totalBytes: totalBytes || bytes.byteLength });
    await writeFile(input.outPath, bytes);
    return bytes.byteLength;
  }

  // Written as it arrives: a model can be hundreds of megabytes, and holding
  // it in memory before writing would double the worker's peak.
  const reader = response.body.getReader();
  const file = await open(input.outPath, 'w');
  let downloadedBytes = 0;
  try {
    await input.onProgress?.({ downloadedBytes, totalBytes });
    for (;;) {
      input.signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      if (!value?.byteLength) continue;
      await file.write(value);
      downloadedBytes += value.byteLength;
      await input.onProgress?.({ downloadedBytes, totalBytes: totalBytes || downloadedBytes });
    }
    if (responseBytes > 0 && downloadedBytes !== responseBytes) {
      throw new Error(`Truncated download for ${input.url}: received ${downloadedBytes} of ${responseBytes} bytes`);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    await file.close();
  }
  return downloadedBytes;
}
