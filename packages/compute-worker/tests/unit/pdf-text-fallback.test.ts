import { readFile } from 'node:fs/promises';
import { expect, test, vi } from 'vitest';
import { mergeSourceParagraphs } from '../../src/inference/pdf/document-layout';
import { parsePdf } from '../../src/inference/pdf/parse';
import { alignAudioWithText } from '../../src/inference/whisper/align';
import { prepareKokoro } from '../../src/inference/kokoro/engine';

vi.mock('../../src/inference/platform', () => ({ supportsNativeInference: false }));
vi.mock('../../src/inference/pdf/model', () => ({}));
vi.mock('../../src/inference/pdf/layout-model', () => ({}));
vi.mock('../../src/inference/pdf/render', () => ({}));

test('unsupported platforms read real PDF text without loading native models or rasterizing pages', async () => {
  const bytes = Uint8Array.from(await readFile(new URL('../fixtures/pdf-inline-reading-order.pdf', import.meta.url)));
  const doc = await parsePdf({ documentId: 'native-free', pdfBytes: bytes.buffer });
  expect(doc.parserVersion).toContain('source-paragraphs');
  expect(doc.pages[0]?.blocks.map(block => block.text).join(' ')).toContain('A quantum money scheme');
  expect(await alignAudioWithText(new ArrayBuffer(0), 'Test')).toEqual([]);
  await expect(prepareKokoro()).rejects.toThrow('Built-in Kokoro is unavailable');
});

test('paragraphs preserve column order, join hyphenated lines and retain precise bounds', () => {
  const run = (text: string, x: number, y: number) => ({ text, x, y, width: 100, height: 10 });
  const result = mergeSourceParagraphs([
    run('Multi-', 10, 10), run('modal input.', 10, 22),
    run('Second column.', 140, 10), run('Next paragraph.', 140, 47),
  ]);
  expect(result.map(block => block.text)).toEqual(['Multimodal input.', 'Second column.', 'Next paragraph.']);
  expect(result[0]?.region.bbox).toEqual([10, 10, 110, 32]);
  expect(mergeSourceParagraphs([])).toEqual([]);
});
