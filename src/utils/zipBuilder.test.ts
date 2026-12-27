import test from 'node:test';
import assert from 'node:assert/strict';
import { buildZipArchive, crc32 } from './zipBuilder';

test('crc32 matches standard test vector', () => {
  const bytes = new TextEncoder().encode('123456789');
  assert.equal(crc32(bytes), 0xcbf43926);
});

test('buildZipArchive emits valid PKZIP signatures and entry count', () => {
  const archive = buildZipArchive([
    { path: 'dex-agent/Cargo.toml', content: '[package]\nname = "dex-agent"\n' },
    { path: 'dex-agent/src/main.rs', content: 'fn main() {}\n' },
  ]);

  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  // Local file header signature: PK\x03\x04
  assert.equal(view.getUint32(0, true), 0x04034b50);
  // End of Central Directory signature at tail - 22 bytes: PK\x05\x06
  const eocdOffset = archive.byteLength - 22;
  assert.equal(view.getUint32(eocdOffset, true), 0x06054b50);
  // Total entries in EOCD
  assert.equal(view.getUint16(eocdOffset + 10, true), 2);
});
