// media.js saf mantık birim testleri — tarayıcı GEREKMEZ, chromium yok.
// Çalıştırma: node tests/media-test.mjs  (kök dizinde) ya da cd tests && node media-test.mjs
import assert from 'node:assert/strict';
import { detectMedia, sniffKind, canvasOutExt } from '../media.js';

const enc = new TextEncoder();
const B = (arr) => new Uint8Array(arr);
const str = (s) => enc.encode(s);

const cases = [
  // [açıklama, bytes, ext, beklenen kind, beklenen ext]
  ['jpeg magic', B([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]), 'jpg', 'image', 'jpg'],
  ['jpeg uzantısız ama magic var → image', B([0xff, 0xd8, 0xff, 0xe1, 0, 0, 0, 0]), '', 'image', 'jpg'],
  ['png magic', B([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'png', 'image', 'png'],
  ['gif magic (GIF89a)', str('GIF89a' + '....'), 'gif', 'gif', 'gif'],
  ['webp RIFF', B([...str('RIFF'), 0, 0, 0, 0, ...str('WEBP'), 0]), 'webp', 'image', 'webp'],
  ['bmp magic', str('BMxxxxxx'), 'bmp', 'image', 'bmp'],
  ['tiff II', B([0x49, 0x49, 0x2a, 0x00, 0, 0, 0, 0]), 'tiff', 'image', 'tiff'],
  ['tiff MM', B([0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 0]), 'tif', 'image', 'tiff'],
  ['heic ftyp heic', B([0, 0, 0, 0x18, ...str('ftypheic'), 0, 0, 0, 0]), 'heic', 'image', 'heic'],
  ['heif mif1 markası → image-heic', B([0, 0, 0, 0x18, ...str('ftypmif1'), 0, 0, 0, 0]), 'heif', 'image', 'heic'],
  ['avif ftyp avif', B([0, 0, 0, 0x18, ...str('ftypavif'), 0, 0, 0, 0]), 'avif', 'image', 'avif'],
  ['mp4 isom markası → video', B([0, 0, 0, 0x18, ...str('ftypisom'), 0, 0, 0, 0]), 'mp4', 'video', 'mp4'],
  ['mov qt markası → video', B([0, 0, 0, 0x14, ...str('ftypqt  '), 0, 0, 0, 0]), 'mov', 'video', 'mov'],
  ['m4a markası → audio/other (filigran YOK)', B([0, 0, 0, 0x18, ...str('ftypM4A '), 0, 0, 0, 0]), 'm4a', 'other', 'm4a'],
  ['webm EBML', B([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0]), 'webm', 'video', 'webm'],
  ['mkv EBML + .mkv uzantısı', B([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0]), 'mkv', 'video', 'mkv'],
  ['avi RIFF AVI ', B([...str('RIFF'), 0, 0, 0, 0, ...str('AVI '), 0]), 'avi', 'video', 'avi'],
  ['asf GUID (wmv)', B([0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11, 0xa6, 0xd9, 0x00, 0xaa, 0x00, 0x62, 0xce, 0x6c]), 'wmv', 'video', 'wmv'],
  ['flv', str('FLV\x01\x05\x00\x00\x00'), 'flv', 'video', 'flv'],
  ['mpeg-ps (00 00 01 BA)', B([0, 0, 1, 0xba, 0x44, 2, 0, 0]), 'mpg', 'video', 'mpg'],
  ['mpeg-ts sync 0x47', B([0x47, 0x40, 0x11, 0x10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x47, 0]), 'ts', 'video', 'ts'],
  ['ogg → other (audio varsay, dokunma)', str('OggS\x00\x02xxxx'), 'ogg', 'other', 'ogg'],
  ['wav RIFF WAVE → other / .wav', B([...str('RIFF'), 0, 0, 0, 0, ...str('WAVE'), 0]), 'wav', 'other', 'wav'],
  ['boş baytlar + .mp4 uzantısı → video (uzantı yedeği)', B([]), 'mp4', 'video', 'mp4'],
  ['boş baytlar + uzantısız → other', B([]), '', 'other', ''],
  ['bilinmeyen baytlar + .mkv → video (uzantı yedeği)', B([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]), 'mkv', 'video', 'mkv'],
  ['bilinmeyen baytlar + BÜYÜK harf .MP4 → video', B([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]), 'MP4', 'video', 'mp4'],
  ['atasözü pdf → other', str('%PDF-1.7 '), 'pdf', 'other', 'pdf'],
];

let pass = 0, fail = 0;
for (const [name, bytes, ext, kind, out] of cases) {
  const m = detectMedia(bytes, ext);
  const ok = m.kind === kind && m.ext === out;
  if (ok) { pass++; console.log('  ✓', name); }
  else { fail++; console.log('  ✗', name, '→ beklenen', kind + '/' + out, 'alan', JSON.stringify(m)); }
}

// sniffKind doğrudan
assert.equal(sniffKind(str('GIF89a\x01\x00')), 'gif');
assert.equal(sniffKind(B([0])), 'unknown');
assert.equal(sniffKind(str('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), 'image-svg');

// canvas çıktı uzantısı
assert.equal(canvasOutExt('jpg'), 'jpg');
assert.equal(canvasOutExt('jpeg'), 'jpg');
assert.equal(canvasOutExt('webp'), 'webp');
assert.equal(canvasOutExt('png'), 'png');
assert.equal(canvasOutExt('bmp'), 'png');
assert.equal(canvasOutExt('heic'), 'png');
assert.equal(canvasOutExt(''), 'png');

console.log(`\nmedia-test: geçti ${pass} / ${cases.length}   başarısız: ${fail}`);
process.exit(fail === 0 ? 0 : 1);
