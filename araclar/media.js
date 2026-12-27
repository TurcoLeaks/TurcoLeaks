// TurcoLeaks Araçlar — Medya tespiti (saf modül: tarayıcı/DOM bağımlılığı YOK).
// Neden var: Telefonlar/kameralar `.heic`, `.mts`, `.mkv`, `.vob` gibi uzantılarla
// dosyalar verir; sırf uzantıya güvenmek yerine önce baytlara (magic bytes / ftyp markası /
// EBML) bakarız, tanımazsak uzantı listesine düşeriz.
//
// Çıktı: { kind: 'image'|'gif'|'video'|'other', ext: <küçük harf uzantı> }
//   kind='image'  → canvas ile çözülüp filigranlanır (çözülemezse çağıran orijinali korur)
//   kind='gif'    → ffmpeg.wasm ile çözülüp filigranlanır (animasyon korunur)
//   kind='video'  → ffmpeg.wasm ile yeniden kodlanarak filigranlanır (.mp4 çıkar)
//   kind='other'  → içeriğe dokunulmaz; sadece TurcoLeaks_N adı verilir (audio/pdf/txt…)
const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'bmp', 'tif', 'tiff', 'heic', 'heif', 'avif', 'svg']);
const GIF_EXTS = new Set(['gif']);
const VIDEO_EXTS = new Set([
  'mp4', 'mov', 'mkv', 'avi', 'webm', 'm4v', 'mpg', 'mpeg', 'flv', 'wmv', 'asf',
  '3gp', '3gpp', 'mts', 'm2ts', 'ts', 'tod', 'mod', 'm2v', 'vob', 'divx', 'mxf',
  'f4v', 'rm', 'rmvb', 'ogv', 'dv', 'qt',
]);

export function extOf(name) {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(String(name || '').trim());
  return m ? m[1].toLowerCase() : '';
}

function fourCC(b, off) {
  return String.fromCharCode(b[off], b[off + 1], b[off + 2], b[off + 3]);
}

// ftyp tabanlı kapsayıcılardan (mp4/mov/3gp/heic/avif…) marka döner; değilse null.
function ftypBrand(b) {
  if (!b || b.length < 12) return null;
  if (fourCC(b, 4) !== 'ftyp') return null;
  return fourCC(b, 8).trim().toLowerCase();
}

const IMAGE_FTYP = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'mif1', 'msf1', 'heif', 'avif', 'avis']);
const AUDIO_FTYP = new Set(['m4a', 'm4p', 'm4b', 'f4a', 'f4b', 'enca', 'xhe1']);

function sniffAscii(b, max) {
  let s = '';
  const n = Math.min(b.length, max || 512);
  for (let i = 0; i < n; i++) s += String.fromCharCode(b[i]);
  return s;
}

// Baytlardan kesin tür; tanınmazsa 'unknown'.
export function sniffKind(bytes) {
  const b = bytes;
  if (!b || b.length < 8) return 'unknown';

  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image-jpg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image-png';
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'gif'; // GIF8
  if (b[0] === 0x42 && b[1] === 0x4d) return 'image-bmp';                            // 'BM'
  if ((b[0] === 0x49 && b[1] === 0x49 && b[2] === 0x2a && b[3] === 0x00) ||           // II*\0
      (b[0] === 0x4d && b[1] === 0x4d && b[2] === 0x00 && b[3] === 0x2a)) return 'image-tiff';

  if (fourCC(b, 0) === 'RIFF') {
    const four = fourCC(b, 8);
    if (four === 'WEBP') return 'image-webp';
    if (four === 'AVI ') return 'video-avi';
    if (four === 'WAVE') return 'other-wav';
    return 'unknown';
  }
  // ASF / WMV / WMA (16 baytlık GUID)
  if (b.length >= 16 && b[0] === 0x30 && b[1] === 0x26 && b[2] === 0xb2 && b[3] === 0x75 &&
      b[4] === 0x8e && b[5] === 0x66 && b[6] === 0xcf && b[7] === 0x11 &&
      b[8] === 0xa6 && b[9] === 0xd9 && b[10] === 0x00 && b[11] === 0xaa &&
      b[12] === 0x00 && b[13] === 0x62 && b[14] === 0xce && b[15] === 0x6c) {
    return 'video-asf';
  }
  if (fourCC(b, 0) === 'FLV') return 'video-flv';
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'video-ebml'; // webm / mkv
  if (fourCC(b, 0) === 'OggS') return 'other-ogg';   // ogg (audio) da ogv (video) da olabilir → dokunma
  if (fourCC(b, 0) === 'ID3') return 'other-mp3';
  if (b[0] === 0x00 && b[1] === 0x00 && b[2] === 0x01 && b[3] === 0xba) return 'video-mpg';  // MPEG PS
  if (b[0] === 0x47 && (b.length < 188 || b[188] === 0x47)) return 'video-ts';                // MPEG-TS sync

  const brand = ftypBrand(b);
  if (brand) {
    if (IMAGE_FTYP.has(brand)) return brand === 'avif' || brand === 'avis' ? 'image-avif' : 'image-heic';
    if (AUDIO_FTYP.has(brand)) return 'other-m4a';
    return 'video-mp4'; // isom/iso*/mp4*/qt/3gp*/M4V/dash… video varsayımı; çözülemezse not düşer
  }

  // SVG (uzantısız gelse bile): XML bildirimi / <svg etiketi
  if (/(?:^|\s)<svg[\s>]/.test(sniffAscii(b, 512))) return 'image-svg';

  return 'unknown';
}

const KIND_TO = {
  'image-jpg': { kind: 'image', ext: 'jpg' },
  'image-png': { kind: 'image', ext: 'png' },
  'image-webp': { kind: 'image', ext: 'webp' },
  'image-bmp': { kind: 'image', ext: 'bmp' },
  'image-tiff': { kind: 'image', ext: 'tiff' },
  'image-heic': { kind: 'image', ext: 'heic' },
  'image-avif': { kind: 'image', ext: 'avif' },
  'image-svg': { kind: 'image', ext: 'svg' },
  gif: { kind: 'gif', ext: 'gif' },
  'video-avi': { kind: 'video', ext: 'avi' },
  'video-asf': { kind: 'video', ext: 'wmv' },
  'video-flv': { kind: 'video', ext: 'flv' },
  'video-ebml': { kind: 'video', ext: 'mkv' }, // webm ya da mkv — uzantı veriyorsa onu kullanırız
  'video-mpg': { kind: 'video', ext: 'mpg' },
  'video-ts': { kind: 'video', ext: 'ts' },
  'video-mp4': { kind: 'video', ext: 'mp4' },
  'other-wav': { kind: 'other', ext: 'wav' },
  'other-m4a': { kind: 'other', ext: 'm4a' },
  'other-ogg': { kind: 'other', ext: 'ogg' },
  'other-mp3': { kind: 'other', ext: 'mp3' },
};

// Ana girdi. bytes: Uint8Array (kısa/empty olabilir) ya da null; ext: dosyadan gelen uzantı.
export function detectMedia(bytes, ext) {
  const e = String(ext || '').toLowerCase();
  const sniff = sniffKind(bytes);
  if (sniff !== 'unknown') {
    const hit = KIND_TO[sniff];
    if (hit.kind === 'video') {
      // input.ext sadece ffmpeg'e ipucu — içerikle uyuşuyorsa koru, değilse tespit edileni kullan
      return { kind: 'video', ext: VIDEO_EXTS.has(e) ? e : hit.ext };
    }
    return hit;
  }
  // Baytlardan sonuç yok → uzantıya düş
  if (IMAGE_EXTS.has(e)) return { kind: 'image', ext: e };
  if (GIF_EXTS.has(e)) return { kind: 'gif', ext: 'gif' };
  if (VIDEO_EXTS.has(e)) return { kind: 'video', ext: e };
  return { kind: 'other', ext: e };
}

// canvas.toBlob ile üretilebilen çıktı uzantısı (jpeg/png/webp). Gerisi PNG'ye çevrilir.
export function canvasOutExt(srcExt) {
  const e = String(srcExt || '').toLowerCase();
  if (e === 'jpg' || e === 'jpeg') return 'jpg';
  if (e === 'webp') return 'webp';
  if (e === 'png') return 'png';
  return 'png';
}

// Uzantı seti dışa açılıyor (README/testler için)
export const MEDIA_EXTS = { IMAGE_EXTS, GIF_EXTS, VIDEO_EXTS };
