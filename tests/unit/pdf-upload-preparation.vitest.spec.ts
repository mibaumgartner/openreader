import { beforeEach, expect, test, vi } from 'vitest';
import { DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand } from '@aws-sdk/client-s3';
import { advancePdfPreparation, drainPdfPreparations, enqueuePdfPreparation } from '@/lib/server/documents/pdf-preparation';
import { ComputeAdmissionLimitedError } from '@/lib/server/compute-limits/run-admitted';

const mocks = vi.hoisted(() => ({
  scope: vi.fn(), prepare: vi.fn(), providers: vi.fn(), create: vi.fn(), admit: vi.fn(),
  send: vi.fn(), release: vi.fn(), lease: vi.fn(),
}));
vi.mock('@/lib/server/tts/segments-auth', () => ({ resolveUserDocumentScope: mocks.scope }));
vi.mock('@/lib/server/reader/bootstrap', () => ({ resolveOwnedReaderPreparation: mocks.prepare }));
vi.mock('@/lib/server/admin/providers', () => ({ listAdminProviders: mocks.providers }));
vi.mock('@/lib/server/runtime-config', () => ({ getResolvedRuntimeConfig: async () => ({ computeLimitPolicies: {} }) }));
vi.mock('@/lib/server/compute-worker/client', () => ({
  isComputeWorkerAvailable: () => true, getComputeWorkerClient: () => ({ createTtsPlaybackOperation: mocks.create }),
}));
vi.mock('@/lib/server/compute-limits/run-admitted', () => ({
  ComputeAdmissionLimitedError: class extends Error { retryAfterMs = 1000; },
  createAdmittedComputeOperation: mocks.admit,
}));
vi.mock('@/lib/server/documents/blob-lease', () => ({ tryAcquireDocumentBlobLease: mocks.lease }));
vi.mock('@/lib/server/storage/s3', () => ({
  isS3Configured: () => true, getS3Config: () => ({ bucket: 'bucket', prefix: 'test' }),
  getS3InternalClient: () => ({ send: mocks.send }),
}));

const item = { userId: 'user', documentId: 'pdf', documentVersion: 5, isAnonymous: false, mayGenerate: true };
const settings = { providerRef: 'speech', providerType: 'custom-openai', language: 'de', voice: 'saved' };
const prepared = {
  initialPosition: null,
  document: { language: 'de' },
  settings: { language: 'auto' },
  readyPlan: {
    plan: { planObjectKey: 'plan', segments: [{ ordinal: 0 }, { ordinal: 1 }] },
    request: { settings },
    workerRequest: {
      userId: 'user', storageUserId: 'user', documentId: 'pdf', documentVersion: 5, readerType: 'pdf',
      settingsHash: 'hash', planning: { language: 'de' }, settingsJson: JSON.stringify(settings),
    },
  },
};
const local = { slug: 'speech', enabled: true, providerType: 'custom-openai', baseUrl: 'http://127.0.0.1:8000/v1', apiKeyCiphertext: 'secret-sentinel' };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.scope.mockResolvedValue({ readerType: 'pdf', documentVersion: 5 });
  mocks.prepare.mockResolvedValue(prepared);
  mocks.providers.mockResolvedValue([local]);
  mocks.admit.mockImplementation(({ create }) => create());
  mocks.lease.mockResolvedValue({ release: mocks.release });
});

test('uses the admitted reader plan and detected-language voice without opening or changing a live session', async () => {
  expect(await advancePdfPreparation(item)).toBe('done');
  expect(mocks.prepare).toHaveBeenCalledWith(null, 'pdf', expect.anything(), { throwAdmissionLimit: true });
  expect(mocks.admit).toHaveBeenCalledWith(expect.objectContaining({
    action: 'tts_playback', subject: { userId: 'user', isAnonymous: false },
    requestKey: expect.stringMatching(/^tts-session:tts-upload-[a-f0-9]+:\d+$/),
  }));
  expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({
    sessionId: expect.stringMatching(/^tts-upload-/), generationRunId: 'upload:first-segment',
    settingsJson: JSON.stringify(settings), planning: { language: 'de', selectedOrdinal: 0 },
  }));
  expect(JSON.stringify(mocks.create.mock.calls)).not.toContain('secret-sentinel');
});

test('never synthesizes for stale ownership, missing scope, resumed reading, or remote providers', async () => {
  mocks.scope.mockResolvedValueOnce(null).mockResolvedValueOnce({ readerType: 'pdf', documentVersion: 6 });
  await advancePdfPreparation(item);
  await advancePdfPreparation(item);
  expect(mocks.prepare).not.toHaveBeenCalled();
  await advancePdfPreparation({ ...item, mayGenerate: false });
  mocks.prepare.mockResolvedValueOnce({ ...prepared, initialPosition: { segmentOrdinal: 12 } });
  await advancePdfPreparation(item);
  mocks.providers.mockResolvedValue([{ ...local, baseUrl: 'https://speech.example.com' }]);
  await advancePdfPreparation(item);
  mocks.providers.mockResolvedValue([local]);
  mocks.prepare.mockResolvedValueOnce({
    ...prepared, readyPlan: {
      ...prepared.readyPlan,
      request: { settings: { ...settings, ttsModel: 'kokoro', voice: 'af_heart' } },
    },
  });
  await advancePdfPreparation(item);
  expect(mocks.admit).not.toHaveBeenCalled();
});

test('durable marker survives admission refusal and pending work until the worker accepts synthesis', async () => {
  vi.stubEnv('VERCEL', '1');
  try {
    await enqueuePdfPreparation(item);
    const put = mocks.send.mock.calls[0]![0];
    expect(put).toBeInstanceOf(PutObjectCommand);
    const Key = put.input.Key;
    expect(Key).toMatch(/\/[a-f0-9]{64}$/);
    expect(JSON.parse(put.input.Body.toString())).toEqual(item);
    mocks.send.mockImplementation(async command => {
      if (command instanceof ListObjectsV2Command) return { Contents: [{ Key, LastModified: new Date() }] };
      if (command instanceof GetObjectCommand) return { Body: { transformToString: async () => put.input.Body.toString() } };
      return {};
    });
    mocks.prepare.mockRejectedValueOnce(new ComputeAdmissionLimitedError(1000))
      .mockResolvedValueOnce({ result: { status: 'pending' } });
    await drainPdfPreparations();
    await drainPdfPreparations();
    expect(mocks.send.mock.calls.some(([cmd]) => cmd instanceof DeleteObjectCommand)).toBe(false);
    await drainPdfPreparations();
    expect(mocks.create).toHaveBeenCalledOnce();
    expect(mocks.send.mock.calls.at(-1)?.[0]).toBeInstanceOf(DeleteObjectCommand);
    expect(mocks.release).toHaveBeenCalledTimes(3);
  } finally {
    vi.unstubAllEnvs();
  }
});
