// TurcoLeaks Araçlar — Dosya Damgala
// Her şey tarayıcıda yapılır; hiçbir dosya sunucuya yüklenmez.
// Saf mantık üstte export edilir (testler için), DOM bağlantısı altta.
//
// Videolar ffmpeg.wasm (vendored, ~35 MB, tek seferlik ~35 MB indirme) ile
// YENİDEN KODLANARAK damgalanır: H.264 + AAC, ses korunur, çıktı her zaman .mp4.

import { unzipSync, Zip, ZipPassThrough, ZipDeflate } from './vendor/fflate.js';
import { detectMedia, canvasOutExt, MEDIA_EXTS } from './media.js';

// ======= Sabitler (tek yerde) =======
export const WATERMARK_TEXT = '@TurcoLeaks';
// iPhone/iPad (ve yeni iPadOS: MacIntel + çoklu dokunma) tespiti
const IS_IOS = typeof navigator !== 'undefined' &&
  (/iPad|iPhone|iPod/.test(navigator.userAgent || '') ||
   (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1));
// 800 MB masaüstünde kabul; iOS sekmeleri sessizce (webContent kill) ölür → 200 MB ile sınırla
export const MAX_ARCHIVE_BYTES = IS_IOS ? 200 * 1024 * 1024 : 800 * 1024 * 1024;
export const DEVICE_LIMIT_NOTE = IS_IOS ? 'iPhone/iPad belleği' : 'tarayıcı belleği';
export const MAX_PIXELS = 16_000_000;               // iOS canvas sınırı (~16 MP)
export const FFMPEG_TIMEOUT_MS = 300_000;           // video damgalama 5 dakika sınırsız sürmemeli
const INCOMPRESSIBLE_EXTS = new Set([
  'jpg', 'jpeg', 'png', 'webp', 'gif', 'heic', 'heif', 'avif', 'bmp', 'tif', 'tiff', // sıkışık/çözülemeyen görseller
  'mp4', 'mov', 'mkv', 'avi', 'webm', 'm4v', 'mpg', 'mpeg', 'flv', 'wmv', 'asf', '3gp', '3gpp', // videolar
  'mts', 'm2ts', 'ts', 'tod', 'mod', 'm2v', 'vob', 'divx', 'mxf', 'f4v', 'rm', 'rmvb', 'ogv', 'dv', 'qt',
  'zip', 'rar', '7z', 'gz', 'bz2', 'xz', 'zst',                  // arşivler
  'mp3', 'flac', 'aac', 'ogg', 'opus', 'woff', 'woff2', 'pdf',   // diğer sıkışık formatlar
]);
// Tek kaynak: media.js (magic-byte tespiti uzantıya düşmeden önce gelir)
const IMAGE_EXTS = MEDIA_EXTS.IMAGE_EXTS;
const VIDEO_EXTS = MEDIA_EXTS.VIDEO_EXTS;
const MAX_GIF_BYTES = 50 * 1024 * 1024;          // 50 MB üstünde GIF sadece yeniden adlandırılır

// ======= Küçük yardımcılar =======
export function fileExtension(name) {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(String(name).trim());
  return m ? m[1].toLowerCase() : '';
}
export function normalizeImageOutExt(ext) {
  return ext === 'jpeg' ? 'jpg' : ext; // .jpeg -> .jpg
}
export function isImageExt(ext) { return IMAGE_EXTS.has(ext); }
export function isVideoExt(ext) { return VIDEO_EXTS.has(ext); }
export function isGifExt(ext) { return ext === 'gif'; }
export function isIncompressibleExt(ext) { return INCOMPRESSIBLE_EXTS.has(ext); }
export function outputBaseName(n) { return n === 1 ? 'TurcoLeaks' : `TurcoLeaks_${n}`; }
export function nextOutputName(counter, ext) {
  counter.n += 1;
  return ext ? `${outputBaseName(counter.n)}.${ext}` : outputBaseName(counter.n);
}
export function humanSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '?';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let size = bytes;
  let unit = 'B';
  for (const u of units) {
    if (size < 1024) break;
    size /= 1024;
    unit = u;
  }
  return `${size.toFixed(size >= 10 ? 0 : 1)} ${unit}`;
}
function cleanMsg(e) {
  const msg = (e && e.message ? e.message : String(e)).replace(/\s+/g, ' ').trim();
  return msg.length > 160 ? msg.slice(0, 160) + '…' : msg;
}
function mimeFromExt(ext) {
  switch (ext) {
    case 'jpg': case 'jpeg': return 'image/jpeg';
    case 'png': return 'image/png';
    case 'webp': return 'image/webp';
    case 'gif': return 'image/gif';
    case 'bmp': return 'image/bmp';
    case 'tif': case 'tiff': return 'image/tiff';
    case 'heic': return 'image/heic';
    case 'heif': return 'image/heif';
    case 'avif': return 'image/avif';
    case 'svg': return 'image/svg+xml';
    default: return 'application/octet-stream';
  }
}
async function blobToBytes(blob) {
  if (blob && typeof blob.arrayBuffer === 'function') {
    return new Uint8Array(await blob.arrayBuffer());
  }
  // Güvenli yol: eski Safari / garip ortamlarda FileReader'a düş
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result));
    reader.onerror = () => reject(new Error('Blob okunamadı'));
    reader.readAsArrayBuffer(blob);
  });
}

// ======= ffmpeg.wasm (video damgalama) =======
// Sözde-singleton: ilk çağrıda WASM yüklenir ve sonraki videolar için bellekte tutulur.
// Yükleme başarısız olursa sıfırlanır ki hata kalıcı olmasın.
let ffmpegSingleton = null;
let fontBytesPromise = null;
let progressUpdater = null; // UI butonuna yüzde yansıtır; initStamp tarafından ayarlanır
export function setProgressUpdater(fn) {
  progressUpdater = fn;
}

async function getFontBytes() {
  if (!fontBytesPromise) {
    fontBytesPromise = fetch(new URL('./vendor/ffmpeg/DejaVuSans-Bold.ttf', import.meta.url))
      .then((r) => {
        if (!r.ok) throw new Error(`Yazı tipi yüklenemedi (HTTP ${r.status})`);
        return r.arrayBuffer();
      })
      .then((b) => new Uint8Array(b));
    fontBytesPromise.catch(() => { fontBytesPromise = null; }); // sonraki deneme yeniden fetch etsin
  }
  return fontBytesPromise;
}

async function loadFFmpeg() {
  if (!ffmpegSingleton) {
    ffmpegSingleton = (async () => {
      const base = new URL('./vendor/ffmpeg/', import.meta.url);
      const { FFmpeg } = await import('./vendor/ffmpeg/index.js');
      const ffmpeg = new FFmpeg();
      // Hata ayıklama için: window.__FFMPEG_DEBUG__ = true yapılırsa ffmpeg günlüğü konsola akar.
      ffmpeg.on('log', ({ message }) => {
        if (typeof window !== 'undefined' && window.__FFMPEG_DEBUG__) console.log('[ffmpeg]', message);
      });
      ffmpeg.on('progress', ({ progress }) => {
        if (progressUpdater) {
          const pct = Math.min(99, Math.max(0, Math.round(Number(progress) * 100)));
          if (Number.isFinite(pct)) progressUpdater(pct);
        }
      });
      await ffmpeg.load({
        // Module-worker fallback'i (worker.js) dynamic import ile içeri alır;
        // wasm yolunu coreURL'den türeteceğini biliyoruz, yine de açıkça veriyoruz.
        coreURL: new URL('core/ffmpeg-core.js', base).href,
        wasmURL: new URL('core/ffmpeg-core.wasm', base).href,
      });
      return ffmpeg;
    })();
    ffmpegSingleton.catch(() => { ffmpegSingleton = null; });
  }
  return ffmpegSingleton;
}

// drawtext filtre zinciri. Tüm koordinatlar ifade (w,h) — video boyutu ne olursa olsun.
function drawtextFilter(settings) {
  const opacity = (clampNumber(settings.opacityPct, 10, 100, 70) / 100).toFixed(2);
  const m = 'h*0.03'; // kenar boşluğu
  const one = (x, y, sizeExpr) =>
    `drawtext=fontfile=font.ttf:text=${WATERMARK_TEXT}:fontsize=${sizeExpr}:` +
    `fontcolor=white@${opacity}:bordercolor=black@${opacity}:borderw=3:x=${x}:y=${y}`;
  switch (settings.position) {
    case 'top-left':    return one(m, m, 'h*0.055');
    case 'top-right':   return one(`w-tw-${m}`, m, 'h*0.055');
    case 'bottom-left': return one(m, `h-th-${m}`, 'h*0.055');
    case 'center':      return one('w/2-tw/2', 'h/2-th/2', 'h*0.065');
    case 'tile': { // döşeme-çapraz yerine ızgara; videoda çapraz kolay değil — açıkça böyle
      const parts = [];
      for (const fx of [0.16, 0.5, 0.84]) {
        for (const fy of [0.18, 0.5, 0.82]) {
          parts.push(one(`w*${fx}-tw/2`, `h*${fy}-th/2`, 'h*0.04'));
        }
      }
      return parts.join(',');
    }
    case 'bottom-right':
    default:            return one(`w-tw-${m}`, `h-th-${m}`, 'h*0.055');
  }
}

// video Bytes → damgalı MP4 (H.264/AAC). Hata fırlatır; çağıran yakalar.
async function watermarkVideoBytes(inputBytes, inputExt, settings) {
  const ffmpeg = await loadFFmpeg();
  const fontBytes = await getFontBytes();
  const ext = String(inputExt || 'mp4').toLowerCase().replace(/[^a-z0-9]/g, '') || 'mp4';
  const inName = `input.${ext}`;
  const outName = 'output.mp4';

  // writeFile aktarım (transfer) yapar → verilen Uint8Array boşalır; kopyalayarak veriyoruz.
  await ffmpeg.writeFile('font.ttf', new Uint8Array(fontBytes));
  await ffmpeg.writeFile(inName, new Uint8Array(inputBytes));
  try {
    const filter = drawtextFilter(settings);
    const code = await ffmpeg.exec([
      '-i', inName,
      '-vf', filter,
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '25', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '128k',
      '-movflags', '+faststart',
      outName,
    ], FFMPEG_TIMEOUT_MS);
    if (code !== 0) throw new Error(`ffmpeg çekirdeği hata kodu döndürdü (${code})`);
    const data = await ffmpeg.readFile(outName); // binary → Uint8Array
    if (!data || data.length < 1024) {
      throw new Error('ffmpeg boş çıktı üretti (bozuk ya da desteklenmeyen video?)');
    }
    return new Blob([data], { type: 'video/mp4' });
  } finally {
    for (const name of ['font.ttf', inName, outName]) {
      try { await ffmpeg.deleteFile(name); } catch { /* zaten yok */ }
    }
  }
}

// Tek video dosyası (File) → damgalı MP4
async function watermarkVideo(file, settings) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  return watermarkVideoBytes(bytes, fileExtension(file.name) || 'mp4', settings);
}


// Animasyonlu GIF → ffmpeg.wasm ile kare kare filigranlanır (animasyon KORUNUR).
// Tek geçişte split → palettegen → paletteuse. Hata fırlatır; çağıran fallback uygular.
async function watermarkGifBytes(inputBytes, settings) {
  const ffmpeg = await loadFFmpeg();
  const fontBytes = await getFontBytes();
  await ffmpeg.writeFile('font.ttf', new Uint8Array(fontBytes));
  await ffmpeg.writeFile('input.gif', new Uint8Array(inputBytes));
  const filter = drawtextFilter(settings);
  const graph = `[0:v]${filter},split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3[out]`;
  try {
    const code = await ffmpeg.exec(['-y', '-i', 'input.gif', '-filter_complex', graph, '-map', '[out]', '-loop', '0', 'output.gif'], FFMPEG_TIMEOUT_MS);
    if (code !== 0) throw new Error(`ffmpeg çekirdeği hata kodu döndürdü (${code})`);
    const data = await ffmpeg.readFile('output.gif');
    if (!data || data.length < 64) throw new Error('ffmpeg boş çıktı üretti (bozuk ya da desteklenmeyen GIF?)');
    return new Blob([data], { type: 'image/gif' });
  } finally {
    for (const name of ['font.ttf', 'input.gif', 'output.gif']) {
      try { await ffmpeg.deleteFile(name); } catch { /* zaten yok */ }
    }
  }
}

// ======= Arşiv güvenliği =======

// zip-slip önlemi: "..", mutlak yollar, sürücü harfleri ve ters eğik çizgiler temizlenir.
export function sanitizeArchivePath(path) {
  const normalized = String(path).replace(/\\/g, '/');
  const parts = normalized.split('/');
  const out = [];
  for (const raw of parts) {
    const seg = raw.trim();
    if (!seg || seg === '.') continue;
    if (seg === '..') continue;                 // zip-slip: üst klasöre kaçma
    if (/^[A-Za-z]:$/.test(seg)) continue;      // "C:" gibi sürücü harfi
    out.push(seg);
  }
  return out.join('/');
}

// Şifreli ZIP tespiti: End Of Central Directory'yi tara, her entry'nin
// general purpose bit flag bit-0'ına bak. ZIP64/garip dosyada null (bilinmiyor) döner.
export function isZipEncrypted(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const len = bytes.length;
  if (len < 22) return null;
  const EOCD_SIG = 0x06054b50;
  const searchFrom = Math.max(0, len - (65535 + 22));
  let eocd = -1;
  for (let i = len - 22; i >= searchFrom; i--) {
    if (view.getUint32(i, true) === EOCD_SIG) { eocd = i; break; }
  }
  if (eocd === -1) return null;
  const entryCount = view.getUint16(eocd + 10, true);
  const cdSize = view.getUint32(eocd + 12, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  const diskNo = view.getUint16(eocd + 4, true);
  if (diskNo !== 0 || cdOffset === 0xffffffff || cdSize === 0xffffffff) return null; // ZIP64 — bilinmiyor
  let offset = cdOffset;
  const CD_SIG = 0x02014b50;
  for (let i = 0; i < entryCount; i++) {
    if (offset + 46 > len || view.getUint32(offset, true) !== CD_SIG) return null;
    const flags = view.getUint16(offset + 8, true);
    if (flags & 0x1) return true;
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return false;
}

// libarchive'tan dönen iç içe objeyi (klasör → dosya) düz listeye çevirir.
// v Blob/File ise dosya, düz nesne ise klasördür.
export function flattenExtractedFiles(obj, prefix = '') {
  const out = [];
  for (const [key, value] of Object.entries(obj || {})) {
    if (value instanceof Blob) {
      out.push({ path: prefix + key, blob: value });
    } else if (value && typeof value === 'object') {
      out.push(...flattenExtractedFiles(value, `${prefix}${key}/`));
    }
  }
  return out;
}

// ======= Filigran çizimi =======
function drawWatermark(ctx, width, height, settings, text = WATERMARK_TEXT) {
  const sizePct = clampNumber(settings.sizePct, 1, 30, 5);
  const opacityPct = clampNumber(settings.opacityPct, 10, 100, 70);
  const fontSize = Math.max(11, Math.round(Math.min(width, height) * (sizePct / 100)));
  const pad = Math.round(fontSize * 0.7);

  ctx.save();
  ctx.font = `700 ${fontSize}px system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.globalAlpha = opacityPct / 100;
  ctx.lineWidth = Math.max(2, fontSize / 7);
  ctx.strokeStyle = '#000000';
  ctx.fillStyle = '#ffffff';

  const draw = (x, y, align) => {
    ctx.textAlign = align;
    ctx.strokeText(text, x, y);
    ctx.fillText(text, x, y);
  };

  switch (settings.position) {
    case 'top-left':     draw(pad, pad + fontSize / 2, 'left'); break;
    case 'top-right':    draw(width - pad, pad + fontSize / 2, 'right'); break;
    case 'bottom-left':  draw(pad, height - pad - fontSize / 2, 'left'); break;
    case 'center':       draw(width / 2, height / 2, 'center'); break;
    case 'tile': {
      // Döşeme-çapraz: -30° döndürülmüş ızgara
      const tw = ctx.measureText(text).width;
      const stepX = tw + fontSize * 2.6;
      const stepY = fontSize * 3.4;
      ctx.translate(width / 2, height / 2);
      ctx.rotate(-Math.PI / 6);
      const range = Math.hypot(width, height) / 2 + stepX;
      for (let y = -range; y <= range; y += stepY) {
        for (let x = -range; x <= range; x += stepX) {
          draw(x, y, 'center');
        }
      }
      break;
    }
    case 'bottom-right':
    default:             draw(width - pad, height - pad - fontSize / 2, 'right'); break;
  }
  ctx.restore();
}
function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

// createImageBitmap ile EXIF yönünü uygula ('from-image'); olmazsa varsayılana düş.
async function loadBitmap(blob) {
  if (typeof createImageBitmap !== 'function') {
    throw new Error('Bu tarayıcı createImageBitmap desteklemiyor.');
  }
  try {
    return await createImageBitmap(blob, { imageOrientation: 'from-image' });
  } catch {
    return await createImageBitmap(blob); // eski davranış — EXIF'i yine genelde uygular
  }
}

// Görseli damgalar. Dönen nesne: { blob, width, height, resized }
export async function watermarkImageBlob(blob, settings) {
  let bitmap;
  try {
    bitmap = await loadBitmap(blob);
  } catch (e) {
    throw new Error(`Görsel çözülemedi (dosya bozuk, 0 bayt ya da desteklenmeyen format): ${cleanMsg(e)}`);
  }
  let { width, height } = bitmap;
  let resized = false;
  const px = width * height;
  if (px > MAX_PIXELS) {
    const scale = Math.sqrt(MAX_PIXELS / px);
    width = Math.max(1, Math.floor(width * scale));
    height = Math.max(1, Math.floor(height * scale));
    resized = true;
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    if (bitmap.close) bitmap.close();
    throw new Error('Canvas 2D bağlamı alınamadı.');
  }
  ctx.drawImage(bitmap, 0, 0, width, height);
  drawWatermark(ctx, width, height, settings);
  if (bitmap.close) bitmap.close();

  const outExt = settings._outExt || 'jpg'; // çağıran koyar
  const mime = mimeFromExt(outExt);
  const outBlob = await new Promise((resolve) => {
    if (outExt === 'png') canvas.toBlob(resolve, mime);
    else canvas.toBlob(resolve, mime, 0.92); // jpeg / webp kalite
  });
  if (!outBlob) {
    throw new Error('Görsel çıktısı üretilemedi (toBlob null döndü) — iOS canvas sınırı ya da format desteği olabilir.');
  }
  return { blob: outBlob, width, height, resized };
}

// ======= ZIP kurma (fflate, seviye 0/6 ayrımıyla) =======
export async function buildZipBlob(entries) {
  // entries: [{ path, data: Uint8Array }] — path'ler sanitize edilmiş olmalı
  const chunks = [];
  let zipError = null;
  const zip = new Zip((err, chunk, final) => {
    if (err) { zipError = err; return; }
    if (chunk && chunk.length) chunks.push(chunk.slice()); // kopya
    // final=true chunk'ını da biz biriktiriyoruz; EOC D aynen gelir
  });
  for (const { path, data } of entries) {
    const ext = fileExtension(path);
    const entry = isIncompressibleExt(ext)
      ? new ZipPassThrough(path)               // zaten sıkışık → store
      : new ZipDeflate(path, { level: 6 });    // diğerleri → deflate-6
    zip.add(entry);
    entry.push(data, true);
  }
  zip.end();
  if (zipError) throw new Error(`ZIP oluşturulamadı: ${cleanMsg(zipError)}`);
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) { out.set(c, offset); offset += c.length; }
  return new Blob([out], { type: 'application/zip' });
}

// Ortak: arşiv içeriğindeki (path → Blob/bytes) listesini damgalar, sıralı adlandırır ve ZIP'ler.
// Adlandırma: her dosya TurcoLeaks_1.ext, TurcoLeaks_2.ext… — klasör yapısı (alt klasör adları) korunur.
// Dizin placeholder'ları (sona "/" koyan 0 baytlık kayıtlar) atlanır; klasörler dolaylı korunur.
// Bir görsel/video işlenemezse orijinali (baytları aynen) konur ve sayaca işlenir.
async function stampArchiveEntries(rawEntries /* [{path, data? , blob?}] */, settings) {
  const out = [];
  let stampedImages = 0, stampedVideos = 0, stampedGifs = 0,
      failedImages = 0, failedVideos = 0, failedGifs = 0,
      skipped = 0, renamed = 0;
  let innerCounter = 0;
  const nextInnerName = (ext) => {
    innerCounter += 1;
    return ext ? `TurcoLeaks_${innerCounter}.${ext}` : `TurcoLeaks_${innerCounter}`;
  };
  for (const raw of rawEntries) {
    const rawPath = String(raw.path);
    if (/\/$/.test(rawPath)) continue; // dizin placeholder'ı — klasör yapısı dosya yollarından korunur
    const path = sanitizeArchivePath(rawPath);
    if (!path) { skipped++; continue; } // zip-slip çöpü
    const data = raw.data ? raw.data : await blobToBytes(raw.blob);
    const ext = fileExtension(path);
    const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '';
    // Önce baytlara bak (magic bytes / ftyp / EBML) — uzantıya KULLANICININ dürüstlüğüne güvenmiyoruz.
    const media = detectMedia(data, ext);

    if (media.kind === 'image') {
      const outExt = canvasOutExt(media.ext); // jpg/png/webp → kendisi; bmp/heic/tiff/avif/svg → png (çözülebilirse)
      try {
        const src = new Blob([data], { type: mimeFromExt(media.ext) });
        const stampedResult = await watermarkImageBlob(src, { ...settings, _outExt: outExt });
        out.push({ path: dir + nextInnerName(outExt), data: await blobToBytes(stampedResult.blob) });
        stampedImages++; renamed++;
      } catch {
        // Çözülemedi (HEIC/TIFF/SVG ya da bozuk) → ORİJİNAL baytlar, SIRALI adla konur
        out.push({ path: dir + nextInnerName(media.ext || 'bin'), data });
        failedImages++; renamed++;
      }
    } else if (media.kind === 'gif') {
      if (data.length > MAX_GIF_BYTES) {
        out.push({ path: dir + nextInnerName('gif'), data });
        failedGifs++; renamed++;
      } else {
        try {
          const stampedBlob = await watermarkGifBytes(data, settings);
          out.push({ path: dir + nextInnerName('gif'), data: await blobToBytes(stampedBlob) });
          stampedGifs++; renamed++;
        } catch {
          out.push({ path: dir + nextInnerName('gif'), data });
          failedGifs++; renamed++;
        }
      }
    } else if (media.kind === 'video') {
      try {
        const stampedBlob = await watermarkVideoBytes(data, media.ext, settings);
        out.push({ path: dir + nextInnerName('mp4'), data: await blobToBytes(stampedBlob) });
        stampedVideos++; renamed++;
      } catch {
        // Codec çözülemedi (wmv1/hevc/…) → orijinal baytlar + sıralı ad
        out.push({ path: dir + nextInnerName(media.ext || 'bin'), data });
        failedVideos++; renamed++;
      }
    } else {
      // Ses/pdf/txt/bilinmeyen/uzantısız → içeriğe DOKUNMA, sıralı ad ver
      out.push({ path: dir + nextInnerName(ext), data });
      renamed++;
    }
  }
  return { out, stampedImages, stampedVideos, stampedGifs, failedImages, failedVideos, failedGifs, skipped, renamed };
}
function archiveNote(prefix, stats) {
  const parts = [`${prefix} → ZIP`];
  if (stats.stampedImages) parts.push(`${stats.stampedImages} görsel damgalandı`);
  if (stats.stampedVideos) parts.push(`${stats.stampedVideos} video damgalandı`);
  if (stats.stampedGifs) parts.push(`${stats.stampedGifs} GIF damgalandı`);
  if (stats.failedImages) parts.push(`${stats.failedImages} görsel işlenemedi (orijinali konuldu)`);
  if (stats.failedVideos) parts.push(`${stats.failedVideos} video işlenemedi (orijinali konuldu)`);
  if (stats.failedGifs) parts.push(`${stats.failedGifs} GIF işlenemedi (orijinali konuldu)`);
  if (stats.skipped) parts.push(`${stats.skipped} geçersiz yol atlandı`);
  parts.push('adlar sırayla TurcoLeaks_N.ext, klasör yapısı korundu');
  return parts.join(' · ');
}

// ======= ZIP =======
async function processZipFile(file, settings, counter) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const enc = isZipEncrypted(bytes);
  if (enc === true) {
    throw new Error('Bu ZIP şifreli — fflate şifre çözemez. Şifreyi kendi cihazında kaldırıp tekrar dene.');
  }
  let unzipped;
  try {
    unzipped = unzipSync(bytes);
  } catch (e) {
    throw new Error(`ZIP açılamadı (bozuk ya da desteklenmeyen biçim): ${cleanMsg(e)}`);
  }
  const rawEntries = Object.entries(unzipped).map(([name, data]) => ({ path: name, data }));
  if (rawEntries.length === 0) throw new Error('ZIP boş — içinde dosya yok.');
  const stats = await stampArchiveEntries(rawEntries, settings);
  if (stats.out.length === 0) throw new Error('ZIP içinde güvenli dosya yolu kalmadı (hepsi zip-slip çöpüymüş).');
  const blob = await buildZipBlob(stats.out);
  const name = nextOutputName(counter, 'zip');
  return { ok: true, name, blob, note: archiveNote('ZIP', stats) };
}

// ======= RAR / 7Z (libarchive.js wasm) =======
async function processLibarchiveFile(file, settings, counter) {
  const ext = fileExtension(file.name);
  const label = ext === 'rar' ? 'RAR' : '7Z';
  let Archive;
  try {
    ({ Archive } = await import('./vendor/libarchive.js'));
  } catch (e) {
    throw new Error(`libarchive modülü yüklenemedi: ${cleanMsg(e)}`);
  }
  // worker-bundle.js ile libarchive.wasm aynı klasörde — göreli yol import.meta.url'den çözülür
  Archive.init({ workerUrl: new URL('./vendor/worker-bundle.js', import.meta.url).href });

  const archive = await Archive.open(file);
  let encrypted = null;
  try {
    encrypted = await archive.hasEncryptedData();
  } catch {
    encrypted = null; // belirlenemedi — çıkarmayı dene, hata olursa yakalarız
  }
  const password = String(settings.password || '').trim();
  if (encrypted === true && !password) {
    try { await archive.close(); } catch { /* worker boşalt */ }
    throw new Error('Arşiv şifreli, şifreyi gir.');
  }
  if (password) {
    try { await archive.usePassword(password); } catch { /* yoksay — çıkarmayı dene */ }
  }
  let extracted;
  try {
    extracted = await archive.extractFiles();
  } catch (e) {
    try { await archive.close(); } catch { /* worker boşalt */ }
    throw new Error(`Arşiv açılamadı (şifre yanlış olabilir ya da format desteklenmiyor): ${cleanMsg(e)}`);
  }
  const rawEntries = flattenExtractedFiles(extracted).map(({ path, blob }) => ({ path, blob }));
  if (rawEntries.length === 0) {
    throw new Error('Arşivde okunabilir dosya bulunamadı (şifre yanlış olabilir).');
  }
  const stats = await stampArchiveEntries(rawEntries, settings);
  if (stats.out.length === 0) {
    throw new Error('Arşiv içinde güvenli dosya yolu kalmadı.');
  }
  const blob = await buildZipBlob(stats.out); // RAR üretilemez → çıktı ZIP
  const name = nextOutputName(counter, 'zip');
  return { ok: true, name, blob, note: archiveNote(label, stats) + ' · RAR/7Z çıktısı ZIP olur (RAR üretilemez)' };
}

// ======= Tek başına dosya (görsel dışı) — sadece yeniden adlandır =======
function renameOnly(file, counter, note) {
  const ext = fileExtension(file.name) || 'bin';
  const name = nextOutputName(counter, ext);
  return { ok: true, name, blob: file, note: `${file.name} → ${note}` };
}

// ======= Ana giriş: tek dosyayı işle, ASLA fırlatma =======
export async function processFile(file, settings, counter) {
  try {
    const ext = fileExtension(file.name);

    if (isImageExt(ext)) {
      const outExt = normalizeImageOutExt(ext);
      const { blob, width, height, resized } = await watermarkImageBlob(file, { ...settings, _outExt: outExt });
      const name = nextOutputName(counter, outExt);
      const note = `${file.name} → @TurcoLeaks damgalandı (${width}×${height})${resized ? ' · 16 MP sınırı için küçültüldü' : ''}`;
      return { ok: true, name, blob, note };
    }

    if (isGifExt(ext)) {
      if (file.size > MAX_GIF_BYTES) {
        return renameOnly(file, counter, 'GIF 50 MB sınırını aşıyor — damgalanmadan yeniden adlandırıldı');
      }
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const blob = await watermarkGifBytes(bytes, settings); // ffmpeg: tüm karelere filigran
        const name = nextOutputName(counter, 'gif');
        return { ok: true, name, blob, note: `${file.name} → @TurcoLeaks GIF'e damgalandı (animasyon korunarak, çıktı .gif)` };
      } catch (e) {
        return renameOnly(file, counter, `GIF damgalanamadı (${cleanMsg(e)}); sadece yeniden adlandırıldı`);
      }
    }

    if (ext === 'zip') {
      if (file.size > MAX_ARCHIVE_BYTES) {
        throw new Error(`ZIP sınırı aşıldı (${humanSize(file.size)}) — ${DEVICE_LIMIT_NOTE} kaldırmaz. Daha küçük parçalara böl.`);
      }
      return await processZipFile(file, settings, counter);
    }

    if (ext === 'rar' || ext === '7z') {
      if (file.size > MAX_ARCHIVE_BYTES) {
        throw new Error(`${ext.toUpperCase()} sınırı aşıldı (${humanSize(file.size)}) — ${DEVICE_LIMIT_NOTE} kaldırmaz. Daha küçük parçalara böl.`);
      }
      return await processLibarchiveFile(file, settings, counter);
    }

    if ((file.type && file.type.startsWith('video/')) || isVideoExt(ext)) {
      if (file.size > MAX_ARCHIVE_BYTES) {
        throw new Error(`Video sınırı aşıldı (${humanSize(file.size)}) — ${DEVICE_LIMIT_NOTE} kaldırmaz. Kısa videoyu dene ya da masaüstünde yap.`);
      }
      const blob = await watermarkVideo(file, settings); // hata fırlatırsa aşağıdaki catch hata satırına çevirir
      const name = nextOutputName(counter, 'mp4');
      return { ok: true, name, blob, note: `${file.name} → @TurcoLeaks damgalandı (H.264/AAC, çıktı MP4)` };
    }

    return renameOnly(file, counter, 'İçeriğine dokunulmadı; sadece yeniden adlandırıldı');
  } catch (error) {
    return { ok: false, name: file.name, blob: null, error: cleanMsg(error) };
  }
}

// ======= DOM bağlantısı =======
let currentObjectUrls = [];
function revokeObjectUrls() {
  for (const url of currentObjectUrls) {
    try { URL.revokeObjectURL(url); } catch { /* yoksay */ }
  }
  currentObjectUrls = [];
}
function $(id) {
  return document.getElementById(id);
}
function readSettings() {
  return {
    position: $('position') ? $('position').value : 'bottom-right',
    sizePct: $('sizePct') ? $('sizePct').value : 5,
    opacityPct: $('opacityPct') ? $('opacityPct').value : 70,
    password: $('archivePassword') ? $('archivePassword').value : '',
  };
}
function setSelectionInfo(text, isWarn) {
  const el = $('selectionInfo');
  if (!el) return;
  el.textContent = text;
  el.style.color = isWarn ? 'var(--err)' : '';
}
function renderResults(container, results) {
  container.textContent = ''; // innerHTML yerine temizle
  results.forEach((result, idx) => {
    const row = document.createElement('div');
    row.className = result.ok ? 'result' : 'result is-error';

    const info = document.createElement('div');
    info.className = 'result-info';

    const name = document.createElement('div');
    name.className = 'result-name';
    name.textContent = result.name; // kullanıcı girdisi: textContent
    info.appendChild(name);

    const note = document.createElement('div');
    note.className = 'result-note';
    note.textContent = result.ok ? result.note : `${result.name} işlenemedi`;
    info.appendChild(note);

    if (!result.ok) {
      const err = document.createElement('div');
      err.className = 'result-error';
      err.textContent = `⚠️ ${result.error}`;
      info.appendChild(err);
    }
    row.appendChild(info);

    if (result.ok) {
      const url = URL.createObjectURL(result.blob);
      currentObjectUrls.push(url);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn download-btn';
      btn.textContent = 'İndir';
      btn.dataset.url = url;
      btn.dataset.name = result.name;
      row.appendChild(btn);
    }
    container.appendChild(row);
    void idx;
  });
}

function initStamp() {
  const dropZone = $('dropZone');
  const input = $('fileInput');
  const processBtn = $('processBtn');
  const resultsBox = $('results');
  const selectionInfo = $('selectionInfo');
  if (!dropZone || !input || !processBtn || !resultsBox) return; // panel yok (test ortamı)

  let selected = [];

  const refreshSelection = () => {
    if (selected.length === 0) {
      setSelectionInfo('JPG, PNG, WebP, BMP, GIF, video (MP4/MOV/MKV/TS…), ZIP, RAR, 7Z ve diğerleri', false);
      return;
    }
    // Seçim anında uyar (iOS Safari sekmesi büyük videoyla kapanabiliyor)
    const over = selected.filter((f) => (f.size || 0) > MAX_ARCHIVE_BYTES);
    if (over.length) {
      const names = over.slice(0, 2).map((f) => f.name).join(', ') + (over.length > 2 ? ` +${over.length - 2} dosya` : '');
      setSelectionInfo(`⚠️ ${names} — ${humanSize(MAX_ARCHIVE_BYTES)} sınırını aşıyor; iPhone'da işlem sırasında sekme düşebilir. Küçük dosya seç ya da masaüstü kullan.`, true);
      return;
    }
    const total = selected.reduce((sum, f) => sum + (f.size || 0), 0);
    setSelectionInfo(`${selected.length} dosya seçildi · toplam ${humanSize(total)}`, false);
  };
  const setFiles = (files) => {
    selected = Array.from(files || []);
    refreshSelection();
  };

  dropZone.addEventListener('click', () => input.click());
  dropZone.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      input.click();
    }
  });
  input.addEventListener('change', () => setFiles(input.files));
  ['dragenter', 'dragover'].forEach((type) => {
    dropZone.addEventListener(type, (event) => {
      event.preventDefault();
      dropZone.classList.add('is-drag');
    });
  });
  ['dragleave', 'drop'].forEach((type) => {
    dropZone.addEventListener(type, (event) => {
      event.preventDefault();
      dropZone.classList.remove('is-drag');
    });
  });
  dropZone.addEventListener('drop', (event) => {
    if (event.dataTransfer && event.dataTransfer.files) setFiles(event.dataTransfer.files);
  });

  processBtn.addEventListener('click', async () => {
    if (selected.length === 0) {
      setSelectionInfo('⚠️ Önce dosya seç', true);
      return;
    }
    revokeObjectUrls();        // önceki sonuçların URL'lerini boşalt
    resultsBox.textContent = '';
    processBtn.disabled = true;
    processBtn.textContent = 'İşleniyor…';
    setProgressUpdater((pct) => { processBtn.textContent = `İşleniyor… %${pct}`; });
    const settings = readSettings();
    const counter = { n: 0 };  // çıktı numarası: TurcoLeaks, TurcoLeaks_2, …
    const results = [];
    for (const file of selected) {
      results.push(await processFile(file, settings, counter)); // biri patlarsa diğerleri devam eder
    }
    setProgressUpdater(null);
    renderResults(resultsBox, results);
    const okCount = results.filter((r) => r.ok).length;
    processBtn.disabled = false;
    processBtn.textContent = '💧 Damgala ve hazırla';
    if (selectionInfo) {
      selectionInfo.textContent = `Bitti: ${okCount}/${results.length} dosya hazır`;
      selectionInfo.style.color = okCount === results.length ? 'var(--ok)' : 'var(--err)';
    }
  });

  resultsBox.addEventListener('click', (event) => {
    const btn = event.target.closest ? event.target.closest('.download-btn') : null;
    if (!btn) return;
    const a = document.createElement('a');
    a.href = btn.dataset.url;
    a.download = btn.dataset.name || 'TurcoLeaks';
    document.body.appendChild(a);
    a.click();
    a.remove();
  });
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initStamp);
  } else {
    initStamp();
  }
}
