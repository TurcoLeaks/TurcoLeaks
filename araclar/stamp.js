// TurcoLeaks Araçlar — Dosya Damgala
// Her şey tarayıcıda yapılır; hiçbir dosya sunucuya yüklenmez.
// Saf mantık üstte export edilir (testler için), DOM bağlantısı altta.

import { unzipSync, Zip, ZipPassThrough, ZipDeflate } from './vendor/fflate.js';

// ======= Sabitler (tek yerde) =======
export const WATERMARK_TEXT = '@TurcoLeaks';
// true yaparsan arşiv İÇİNDEKİ dosyalar da TurcoLeaks_1.jpg gibi adlandırılır.
export const RENAME_INSIDE = false;
export const MAX_ARCHIVE_BYTES = 800 * 1024 * 1024; // 800 MB — tarayıcı belleği sınırı
export const MAX_PIXELS = 16_000_000;               // iOS canvas sınırı (~16 MP)
const INCOMPRESSIBLE_EXTS = new Set([
  'jpg', 'jpeg', 'png', 'webp', 'gif', 'heic', 'heif',          // zaten sıkışık görseller
  'mp4', 'mov', 'mkv', 'avi', 'webm', 'm4v', 'mpg', 'mpeg', 'flv', 'wmv', '3gp', // videolar
  'zip', 'rar', '7z', 'gz', 'bz2', 'xz', 'zst',                  // arşivler
  'mp3', 'flac', 'aac', 'ogg', 'opus', 'woff', 'woff2', 'pdf',   // diğer sıkışık formatlar
]);
const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp']);
const VIDEO_EXTS = new Set(['mp4', 'mov', 'mkv', 'avi', 'webm', 'm4v', 'mpg', 'mpeg', 'flv', 'wmv', '3gp', 'mts']);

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

// Ortak: arşiv içeriğindeki (path → Blob/bytes) listesini damgalar ve ZIP'ler
async function stampArchiveEntries(rawEntries /* [{path, data? , blob?}] */, settings, counter) {
  const out = [];
  let stamped = 0, failed = 0, skipped = 0;
  let innerCounter = 0;
  for (const raw of rawEntries) {
    const path = sanitizeArchivePath(raw.path);
    if (!path) { skipped++; continue; } // zip-slip çöpü
    const data = raw.data ? raw.data : await blobToBytes(raw.blob);
    const ext = fileExtension(path);
    if (isImageExt(ext)) {
      try {
        const outExt = normalizeImageOutExt(ext);
        const src = new Blob([data], { type: mimeFromExt(ext) });
        const stampedResult = await watermarkImageBlob(src, { ...settings, _outExt: outExt });
        const stampedBytes = await blobToBytes(stampedResult.blob); // watermarkImageBlob {blob,...} döndürür
        const outPath = RENAME_INSIDE
          ? `TurcoLeaks_${++innerCounter}.${outExt}`
          : path;
        out.push({ path: outPath, data: stampedBytes });
        stamped++;
      } catch {
        out.push({ path, data }); // görsel işlenemedi → orijinali koy
        failed++;
      }
    } else {
      out.push({ path, data });
    }
  }
  return { out, stamped, failed, skipped };
}
function archiveNote(prefix, stamped, failed, skipped) {
  const parts = [`${prefix} → ZIP`, `${stamped} görsel damgalandı`];
  if (failed) parts.push(`${failed} görsel işlenemedi (orijinali konuldu)`);
  if (skipped) parts.push(`${skipped} geçersiz yol atlandı`);
  parts.push('diğer dosyalar ve klasör yapısı korundu');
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
  const { out, stamped, failed, skipped } = await stampArchiveEntries(rawEntries, settings, counter);
  if (out.length === 0) throw new Error('ZIP içinde güvenli dosya yolu kalmadı (hepsi zip-slip çöpüymüş).');
  const blob = await buildZipBlob(out);
  const name = nextOutputName(counter, 'zip');
  return { ok: true, name, blob, note: archiveNote('ZIP', stamped, failed, skipped) };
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
  const { out, stamped, failed, skipped } = await stampArchiveEntries(rawEntries, settings, counter);
  if (out.length === 0) {
    throw new Error('Arşiv içinde güvenli dosya yolu kalmadı.');
  }
  const blob = await buildZipBlob(out); // RAR üretilemez → çıktı ZIP
  const name = nextOutputName(counter, 'zip');
  return { ok: true, name, blob, note: archiveNote(label, stamped, failed, skipped) + ' · RAR/7Z çıktısı ZIP olur (RAR üretilemez)' };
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
      return renameOnly(file, counter, 'GIF animasyonu canvas\'ta korunamıyor (tek kareye düşer); sadece yeniden adlandırıldı');
    }

    if (ext === 'zip') {
      if (file.size > MAX_ARCHIVE_BYTES) {
        throw new Error(`ZIP 800 MB sınırını aşıyor (${humanSize(file.size)}) — tarayıcı belleği kaldırmaz.`);
      }
      return await processZipFile(file, settings, counter);
    }

    if (ext === 'rar' || ext === '7z') {
      if (file.size > MAX_ARCHIVE_BYTES) {
        throw new Error(`${ext.toUpperCase()} 800 MB sınırını aşıyor (${humanSize(file.size)}) — tarayıcı belleği kaldırmaz.`);
      }
      return await processLibarchiveFile(file, settings, counter);
    }

    if ((file.type && file.type.startsWith('video/')) || isVideoExt(ext)) {
      return renameOnly(file, counter, 'Video filigranı henüz yok (kapsam dışı); sadece yeniden adlandırıldı');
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
      setSelectionInfo('JPG, PNG, WebP, ZIP, RAR, 7Z ve diğerleri', false);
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
    const settings = readSettings();
    const counter = { n: 0 };  // çıktı numarası: TurcoLeaks, TurcoLeaks_2, …
    const results = [];
    for (const file of selected) {
      results.push(await processFile(file, settings, counter)); // biri patlarsa diğerleri devam eder
    }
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
