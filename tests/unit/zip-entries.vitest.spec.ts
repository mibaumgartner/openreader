import { deflateRawSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import { ZipEntries } from '@/lib/server/documents/zip-entries';

function buildZip(entries: Array<{ name: string; content: Buffer; method?: 0 | 8 }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const method = entry.method ?? 0;
    const data = method === 8 ? deflateRawSync(entry.content) : entry.content;
    const nameBytes = Buffer.from(entry.name, 'utf8');

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(entry.content.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    localParts.push(local, nameBytes, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(entry.content.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBytes);

    offset += local.length + nameBytes.length + data.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

describe('ZipEntries', () => {
  test('reads stored and deflated entries within the byte limit', () => {
    const archive = buildZip([
      { name: 'META-INF/container.xml', content: Buffer.from('<container/>'), method: 0 },
      { name: 'OEBPS/content.opf', content: Buffer.from('<package>hello</package>'), method: 8 },
    ]);

    const zip = ZipEntries.open(archive);
    expect(zip).not.toBeNull();
    expect(zip!.readText('META-INF/container.xml', 1024)).toBe('<container/>');
    expect(zip!.readText('oebps/content.opf', 1024)).toBe('<package>hello</package>');
    expect(zip!.readText('OEBPS/content.opf', 4)).toBeNull();
  });

  test('rejects ZIP64 entry-count, compressed-size, and offset sentinels', () => {
    const base = buildZip([{ name: 'a.txt', content: Buffer.from('ok') }]);
    const eocdOffset = base.length - 22;

    const zip64Count = Buffer.from(base);
    zip64Count.writeUInt16LE(0xffff, eocdOffset + 10);
    expect(ZipEntries.open(zip64Count)).toBeNull();

    const dirOffset = base.readUInt32LE(eocdOffset + 16);
    const zip64Size = Buffer.from(base);
    zip64Size.writeUInt32LE(0xffffffff, dirOffset + 20);
    expect(ZipEntries.open(zip64Size)).toBeNull();

    const zip64LocalOffset = Buffer.from(base);
    zip64LocalOffset.writeUInt32LE(0xffffffff, dirOffset + 42);
    expect(ZipEntries.open(zip64LocalOffset)).toBeNull();
  });

  test('rejects central directory entries whose declared lengths exceed buffer bounds', () => {
    const base = buildZip([{ name: 'a.txt', content: Buffer.from('ok') }]);
    const eocdOffset = base.length - 22;
    const dirOffset = base.readUInt32LE(eocdOffset + 16);

    const overflowName = Buffer.from(base);
    overflowName.writeUInt16LE(5000, dirOffset + 28);
    expect(ZipEntries.open(overflowName)).toBeNull();
  });
});
