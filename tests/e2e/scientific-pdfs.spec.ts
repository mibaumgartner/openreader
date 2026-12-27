import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import type { DocumentResource } from '@/types/document-api';
import type { PdfReaderPayload, ReaderBootstrapResult } from '@/types/reader-bootstrap';
import { enterAnonymousLibrary } from './support/onboarding';
import { uploadLibraryFiles } from './support/upload';
import { chooseReaderMenu } from './support/reader';

const fixtures = process.env.OPENREADER_PAPER_FIXTURES_DIR;
const papers = [
  {
    title: 'RT-Super (the uploaded paper)',
    file: '2609.35637v1.pdf',
    pages: 12,
    firstPage: /RT-Super/i,
    documentId: '4ba51ac5e1f495999933ab6810d2176c165bd151d139d9e008be0c9ed0778c0a',
  },
  { title: 'nnDetection', file: 'nnDetection.pdf', pages: 13, firstPage: /nnDetection/i },
  { title: 'VoxTell', file: 'VoxTell.pdf', pages: 42, firstPage: /VoxTell/i },
];

for (const paper of papers) {
  test(`uploads and opens ${paper.title} with a complete English reading plan`, async ({ page }) => {
    test.skip(!fixtures, 'Set OPENREADER_PAPER_FIXTURES_DIR to run the scientific PDF regressions.');
    test.setTimeout(300_000);

    await enterAnonymousLibrary(page);
    await uploadLibraryFiles(page, resolve(fixtures!, paper.file));

    const book = page.getByRole('link', { name: paper.file, exact: true });
    const documentId = (await book.getAttribute('href'))?.match(/\/pdf\/([a-f0-9]{64})$/)?.[1];
    expect(documentId).toBeTruthy();
    // The library has no preparation indicator. Observe status without opening
    // the reader or requesting a plan. The exact uploaded file has no PDF language metadata.
    await expect.poll(async () => {
      const response = await page.request.get(`/api/v1/documents/${documentId}`);
      if (!response.ok()) return { status: response.status() };
      const document: DocumentResource = await response.json();
      return { status: document.status, language: document.language, opened: document.recentlyOpenedAt != null };
    }, { timeout: 90_000 }).toEqual({ status: 'ready', language: expect.stringMatching(/^en(?:-|$)/i), opened: false });

    const ready = page.waitForResponse(async response => {
      if (!response.ok() || !/^\/api\/documents\/[a-f0-9]{64}\/reader-bootstrap$/.test(new URL(response.url()).pathname)) return false;
      const body: ReaderBootstrapResult = await response.json();
      return body.status === 'ready';
    }, { timeout: 270_000 });
    const [response] = await Promise.all([ready, book.click()]);
    const { payload }: { payload: PdfReaderPayload } = await response.json();
    await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible({ timeout: 60_000 });

    expect(payload.readerType).toBe('pdf');
    if ('documentId' in paper) expect(payload.documentId).toBe(paper.documentId);
    expect(payload.playback.request.planning?.language).toMatch(/^en(?:-|$)/i);
    expect(payload.parsedDocument.pages.map(item => item.pageNumber)).toEqual(
      Array.from({ length: paper.pages }, (_, index) => index + 1),
    );
    expect(payload.parsedDocument.pages[0].blocks.map(block => block.text).join(' ')).toMatch(paper.firstPage);
    expect(payload.plan.planId).toBeTruthy();
    expect(payload.plan.segments.length).toBeGreaterThan(paper.pages);
    expect(payload.plan.segments.some(segment => segment.locator?.readerType === 'pdf' && (segment.locator.page ?? 0) > 1)).toBe(true);

    const pager = page.getByRole('group', { name: 'Reading position', exact: true });
    await expect(pager.getByRole('button', { name: `1 / ${paper.pages}`, exact: true })).toBeVisible();
    await pager.getByRole('button', { name: 'Next page', exact: true }).click();
    await expect(pager.getByRole('button', { name: `2 / ${paper.pages}`, exact: true })).toBeVisible();

    await chooseReaderMenu(page, 'Reader settings');
    await expect(page.getByRole('dialog', { name: 'Document settings', exact: true })
      .getByText('Detected: English', { exact: true })).toBeVisible();
  });
}
