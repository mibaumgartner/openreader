import { createHash } from 'node:crypto';
import { DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand } from '@aws-sdk/client-s3';
import { getTtsLanguageCompatibilityWarnings } from '@openreader/tts/language';
import { buildTtsPlaybackCanonicalSessionId, UPLOAD_GENERATION_RUN } from '@openreader/tts/playback-scope';
import { listAdminProviders } from '@/lib/server/admin/providers';
import { buildTtsPlaybackAdmissionRequestKey } from '@/lib/server/compute-limits/admission';
import { ComputeAdmissionLimitedError, createAdmittedComputeOperation } from '@/lib/server/compute-limits/run-admitted';
import { getComputeWorkerClient, isComputeWorkerAvailable } from '@/lib/server/compute-worker/client';
import { serverLogger } from '@/lib/server/logger';
import { resolveOwnedReaderPreparation } from '@/lib/server/reader/bootstrap';
import { canWarmSpeech } from '@openreader/tts/credential-broker';
import { getResolvedRuntimeConfig } from '@/lib/server/runtime-config';
import { getS3Config, getS3InternalClient, isS3Configured } from '@/lib/server/storage/s3';
import { resolveUserDocumentScope } from '@/lib/server/tts/segments-auth';
import { tryAcquireDocumentBlobLease } from './blob-lease';

type Preparation = {
  userId: string;
  documentId: string;
  documentVersion: number;
  isAnonymous: boolean;
  mayGenerate: boolean;
};

/** Re-resolve ownership and preferences on every pass. Only the worker gets
 * synthesis jobs, and a reader opening concurrently reuses its plan and audio. */
export async function advancePdfPreparation(item: Preparation): Promise<'pending' | 'done'> {
  const { userId, documentId, isAnonymous } = item;
  const subject = { userId, isAnonymous };
  const scope = await resolveUserDocumentScope(subject, documentId);
  if (!scope || scope.readerType !== 'pdf' || scope.documentVersion !== item.documentVersion) return 'done';
  const prepared = await resolveOwnedReaderPreparation(null, documentId, scope, { throwAdmissionLimit: true });
  if (prepared instanceof Response) return 'done';
  if ('result' in prepared) return prepared.result.status === 'pending' ? 'pending' : 'done';
  const { plan, request, workerRequest } = prepared.readyPlan;
  const planObjectKey = plan.planObjectKey;
  if (!item.mayGenerate || !planObjectKey || !plan.segments.length || prepared.initialPosition) return 'done';
  if (getTtsLanguageCompatibilityWarnings({
    model: request.settings.ttsModel,
    providerType: request.settings.providerType,
    voice: request.settings.voice,
    configuredLanguage: prepared.settings.language,
    documentLanguage: prepared.document.language,
  }).length) return 'done';
  const provider = (await listAdminProviders()).find(p => p.enabled && p.slug === request.settings.providerRef);
  // Uploading is not consent to send document contents to a remote service
  // or pay for synthesis. Keep the chosen plan even when we skip the audio.
  if (!provider || provider.providerType !== request.settings.providerType || !canWarmSpeech(provider)) return 'done';
  const sessionId = buildTtsPlaybackCanonicalSessionId({ ...workerRequest, planObjectKey, purpose: 'upload' });
  await createAdmittedComputeOperation({
    policy: (await getResolvedRuntimeConfig()).computeLimitPolicies,
    action: 'tts_playback',
    requestKey: buildTtsPlaybackAdmissionRequestKey(sessionId, Date.now()),
    subject,
    create: () => getComputeWorkerClient().createTtsPlaybackOperation({
      ...workerRequest, sessionId, planObjectKey, generationRunId: UPLOAD_GENERATION_RUN,
      planning: { ...workerRequest.planning, selectedOrdinal: 0 },
      expiresAt: Date.now() + 10 * 60_000,
    }),
  });
  return 'done';
}

const prefix = () => `${getS3Config().prefix}/pending_pdf_preparation_v1/`;
const retentionMs = 48 * 60 * 60_000;
let timer: ReturnType<typeof setTimeout> | undefined;
let running = false;
let continuation: string | undefined;

/** A marker bridges the independently admitted layout, plan and
 * playback jobs. Its body contains ownership and version data only. */
export async function enqueuePdfPreparation(item: Preparation): Promise<void> {
  const body = Buffer.from(JSON.stringify(item));
  const key = prefix() + createHash('sha256').update(body).digest('hex');
  await getS3InternalClient().send(new PutObjectCommand({
    Bucket: getS3Config().bucket, Key: key, Body: body, ContentType: 'application/json',
  }));
}

/** One bounded page per pass. The scheduler recovers markers after restart,
 * and active uploads get a faster follow-up without blocking the request. */
export async function drainPdfPreparations(): Promise<void> {
  if (running || !isS3Configured() || !isComputeWorkerAvailable()) return;
  running = true;
  let retryMs = Infinity;
  try {
    const Bucket = getS3Config().bucket;
    const client = getS3InternalClient();
    const Prefix = prefix();
    const page = await client.send(new ListObjectsV2Command({ Bucket, Prefix, MaxKeys: 8, ContinuationToken: continuation }));
    continuation = page.NextContinuationToken;
    if (continuation) retryMs = 1000;
    for (const { Key, LastModified } of page.Contents ?? []) {
      if (!Key?.startsWith(Prefix)) continue;
      const lease = await tryAcquireDocumentBlobLease(`prepare:${Key.slice(Prefix.length)}`, { leaseMs: 120_000 });
      if (!lease) continue;
      try {
        if (LastModified && Date.now() - LastModified.getTime() < retentionMs) {
          const { Body } = await client.send(new GetObjectCommand({ Bucket, Key }));
          if (!Body) throw new Error('PDF preparation marker has no body');
          const item: Preparation = JSON.parse(await Body.transformToString());
          if (await advancePdfPreparation(item) === 'pending') {
            retryMs = Math.min(retryMs, 3000);
            continue;
          }
        }
        await client.send(new DeleteObjectCommand({ Bucket, Key }));
      } catch (error) {
        retryMs = Math.min(retryMs, error instanceof ComputeAdmissionLimitedError
          ? Math.max(3000, error.retryAfterMs) : 15_000);
      } finally {
        await lease.release();
      }
    }
  } catch {
    continuation = undefined;
    serverLogger.warn({ event: 'pdf.preparation.deferred' }, 'PDF preparation will resume on the next scheduler tick');
  } finally {
    running = false;
    if (!process.env.VERCEL && !timer && Number.isFinite(retryMs)) {
      timer = setTimeout(() => {
        timer = undefined;
        void drainPdfPreparations();
      }, retryMs);
      timer.unref();
    }
  }
}
