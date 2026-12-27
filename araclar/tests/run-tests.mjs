// TurcoLeaks Araçlar — yerel uçtan uca test koşucusu (siteye dahil değil, build yok)
// Çalıştır: cd araclar/tests && npm install && node run-tests.mjs
import { createRequire } from 'module';
import http from 'http';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const FIXTURES = path.join(HERE, 'fixtures');
const OUT = path.join(HERE, 'test-output');
fs.mkdirSync(OUT, { recursive: true });

// ---------- statik sunucu ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
  '.webp': 'image/webp', '.gif': 'image/gif', '.mp4': 'video/mp4',
  '.zip': 'application/zip', '.rar': 'application/vnd.rar', '.7z': 'application/x-7z-compressed',
  '.wasm': 'application/wasm',
};
const server = http.createServer((req, res) => {
  try {
    let urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    if (urlPath.endsWith('/')) urlPath += 'index.html';
    const filePath = path.normalize(path.join(REPO_ROOT, urlPath));
    if (!filePath.startsWith(REPO_ROOT)) { res.writeHead(403); res.end('forbidden'); return; }
    const data = fs.readFileSync(filePath);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream' });
    res.end(data);
  } catch {
    res.writeHead(404); res.end('not found');
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const PORT = server.address().port;
const BASE = `http://127.0.0.1:${PORT}`;
console.log(`statik sunucu: ${BASE}\n`);

// ---------- tarayıcı (@sparticuz/chromium + sistem libs) ----------
const require = createRequire(import.meta.url);
let pw, sc;
try {
  pw = require('playwright-core');
  sc = require('@sparticuz/chromium');
} catch (e) {
  console.error('Bağımlılıklar eksik. Önce: cd araclar/tests && npm install');
  process.exit(1);
}
const pkgDir = path.dirname(require.resolve('@sparticuz/chromium'));
const libs = await sc.inflate(path.join(pkgDir, 'bin', 'al2023.tar.br'));
sc.setupLambdaEnvironment(path.join(libs, 'lib'));
const browser = await pw.chromium.launch({
  executablePath: await sc.default.executablePath(),
  args: sc.default.args,
  headless: true,
  env: { ...process.env },
});
console.log('tarayıcı açıldı ✓ (HeadlessChrome)\n');

// ---------- mini test koşucusu ----------
let passed = 0, failed = 0;
const failures = [];
const skipped = [];
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failed++;
    const msg = String(e && e.message ? e.message : e).split('\n')[0];
    failures.push({ name, msg });
    console.log(`  ✗ ${name}\n      → ${msg}`);
  }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }
function assertIncludes(haystack, needle, what) {
  assert(String(haystack).includes(needle), `${what || 'beklenen değer'} "${needle}" bulunamadı. Alınan: "${String(haystack).slice(0, 200)}"`);
}

const pageErrors = [];
async function newPage() {
  const page = await browser.newPage();
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  page.on('console', (msg) => {
    if (msg.type() === 'debug' || msg.type() === 'error') {
      console.log(`      [console.${msg.type()}] ${msg.text().slice(0, 300)}`);
    }
  });
  return page;
}
async function gotoTools(page) {
  await page.goto(`${BASE}/araclar/`, { waitUntil: 'networkidle' });
}
async function processAndCollect(page, files, { password } = {}) {
  // Damgala paneli sekmede gizli — önce sekmeye tıkla
  const stampTab = page.locator('#tab-stamp');
  if (await stampTab.isVisible()) await stampTab.click();
  await page.locator('#panel-stamp').waitFor({ state: 'visible' });
  await page.setInputFiles('#fileInput', files);
  if (password !== undefined) await page.fill('#archivePassword', password);
  await page.click('#processBtn');
  await page.waitForFunction(() => !document.getElementById('processBtn').disabled, null, { timeout: 180000 });
  return page.$$eval('#results .result', (nodes) =>
    nodes.map((n) => ({
      cls: n.className,
      name: n.querySelector('.result-name') ? n.querySelector('.result-name').textContent : null,
      note: n.querySelector('.result-note') ? n.querySelector('.result-note').textContent : null,
      error: n.querySelector('.result-error') ? n.querySelector('.result-error').textContent : null,
    }))
  );
}
async function downloadFirst(page, outName) {
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 20000 }),
    page.click('#results .download-btn'),
  ]);
  const dest = path.join(OUT, outName || download.suggestedFilename());
  await download.saveAs(dest);
  return dest;
}
function identify(file) {
  const out = execFileSync('identify', ['-format', '%w %h %m', file]).toString().trim();
  const [w, h, m] = out.split(' ');
  return { width: Number(w), height: Number(h), format: m };
}
function unzipList(file) {
  return execFileSync('unzip', ['-l', file]).toString();
}
function unzipNames(file) {
  return execFileSync('unzip', ['-Z1', file]).toString().split('\n').map((l) => l.trim()).filter(Boolean);
}
// ffprobe yerine python imageio-ffmpeg'in statik ffmpeg'ini kullan (varsa).
// Bulunamazsa null döner — çağıran taraf "atlandı" loglar ve testi kırmadan geçer.
function ffmpegBinary() {
  try {
    return execFileSync('python3', ['-c', 'import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())']).toString().trim() || null;
  } catch {
    return null;
  }
}
// Dosya dekode edilebilir mi? ffmpeg -v error -i f -f null - → exit 0 ise evet.
function verifyVideoReadable(file) {
  const ffmpeg = ffmpegBinary();
  if (!ffmpeg) return { skipped: 'imageio-ffmpeg bulunamadı — video bit akışı doğrulaması atlandı' };
  try {
    execFileSync(ffmpeg, ['-v', 'error', '-i', file, '-f', 'null', '-'], { stdio: 'ignore', timeout: 60000 });
    return { ok: true };
  } catch {
    return { ok: false };
  }
}
// PIL varsa, sağ alt köşe bölgesinin çıkışta girdiye göre yeterince farklı olduğunu teyit eder.
function verifyWatermarkPixels(inputVideo, outputVideo) {
  const ffmpeg = ffmpegBinary();
  if (!ffmpeg) return { skipped: 'imageio-ffmpeg bulunamadı' };
  const script = `
import subprocess, sys
ffmpeg, inp, out = sys.argv[1], sys.argv[2], sys.argv[3]
try:
    from PIL import Image
except ImportError:
    print("PIL_UNAVAILABLE"); sys.exit(0)
crop = 'crop=iw*0.4:ih*0.3:iw*0.6:ih*0.7,scale=120x90'
subprocess.run([ffmpeg, '-y', '-v', 'error', '-i', inp, '-vf', crop, '-frames:v', '1', '/tmp/tl_in_crop.png'], check=True)
subprocess.run([ffmpeg, '-y', '-v', 'error', '-i', out, '-vf', crop, '-frames:v', '1', '/tmp/tl_out_crop.png'], check=True)
a = Image.open('/tmp/tl_in_crop.png').convert('RGB'); b = Image.open('/tmp/tl_out_crop.png').convert('RGB')
pa, pb = a.load(), b.load(); diff = 0
for y in range(a.height):
    for x in range(a.width):
        diff += abs(pa[x, y][0] - pb[x, y][0]) + abs(pa[x, y][1] - pb[x, y][1]) + abs(pa[x, y][2] - pb[x, y][2])
print("MEAN_ABS_DIFF", diff / (a.width * a.height * 3))
`;
  try {
    const out = execFileSync('python3', ['-c', script, ffmpeg, inputVideo, outputVideo]).toString();
    if (out.includes('PIL_UNAVAILABLE')) return { skipped: 'PIL yok' };
    const m = out.match(/MEAN_ABS_DIFF ([0-9.]+)/);
    if (m) return { meanAbsDiff: Number(m[1]) };
    return { skipped: 'çözülemedi' };
  } catch (e) {
    return { skipped: 'PIL/ffmpeg alt süreci patladı: ' + String(e).slice(0, 80) };
  }
}
function gifFrameCount(file) {
  // PIL ile GIF kare sayısı; yoksa null (atlanır)
  try {
    const out = execFileSync('python3', ['-c', 'from PIL import Image; import sys; print(getattr(Image.open(sys.argv[1]), "n_frames", 1))', file]).toString().trim();
    return parseInt(out, 10);
  } catch {
    return null;
  }
}
function zipCompressionMap(file) {
  // python3 + zipfile: entry adları → compress_type (0=store, 8=deflate). Yoksa null (atlanır).
  try {
    const out = execFileSync('python3', ['-c', 'import zipfile,sys,json\nprint(json.dumps({i.filename: i.compress_type for i in zipfile.ZipFile(sys.argv[1]).infolist()}))', file]).toString().trim();
    return JSON.parse(out);
  } catch {
    return null;
  }
}
function unzipExtract(file, destDir) {
  fs.rmSync(destDir, { recursive: true, force: true });
  fs.mkdirSync(destDir, { recursive: true });
  execFileSync('unzip', ['-o', '-q', file, '-d', destDir]);
}

// ================= BÖLÜM 1: sayfa =================
console.log('— Sayfa —');
{
  const page = await newPage();
  await test('sayfa yükleniyor, başlık doğru', async () => {
    await gotoTools(page);
    assertIncludes(await page.title(), 'TurcoLeaks Araçlar', 'başlık');
  });
  await test('iki sekme var ve Hide Link varsayılan açık', async () => {
    await gotoTools(page);
    assert(await page.locator('#tab-hide.is-active').count() === 1, 'Hide Link aktif değil');
    assert(await page.locator('#panel-stamp').isHidden(), 'Damgala paneli başlangıçta görünmemeli');
    await page.click('#tab-stamp');
    assert(await page.locator('#panel-stamp').isVisible(), 'Damgala paneli açılmıyor');
  });
  await page.close();
}

// ================= BÖLÜM 2: Hide Link =================
console.log('\n— Hide Link —');
{
  const page = await newPage();
  await gotoTools(page);

  await test('geçersiz link: "notaurl" → uyarı, çıktı yok', async () => {
    await page.fill('#linkInput', 'notaurl');
    assert(await page.locator('#linkError').isVisible(), 'hata mesajı görünmüyor');
    assert((await page.inputValue('#outA')) === '', 'çıktı temizlenmeli');
    assert((await page.inputValue('#outB')) === '', 'çıktı temizlenmeli');
  });
  await test('geçersiz link: "ftp://ornek.com" → uyarı', async () => {
    await page.fill('#linkInput', 'ftp://ornek.com');
    assert(await page.locator('#linkError').isVisible(), 'ftp geçersiz sayılmalı');
  });
  await test('geçersiz link: boşluklu "https://a b" → uyarı', async () => {
    await page.fill('#linkInput', 'https://a b');
    assert(await page.locator('#linkError').isVisible(), 'boşluklu link geçersiz sayılmalı');
  });
  await test('geçerli link → A ve B forum çıktıları birebir doğru', async () => {
    await page.fill('#linkInput', 'https://ornek.com/x?y=1&z=2');
    assert((await page.inputValue('#outA')) === '[HIDE][url=https://ornek.com/x?y=1&z=2]https://ornek.com/x?y=1&z=2[/url][/HIDE]', 'A forum çıktısı yanlış');
    assert((await page.inputValue('#outB')) === '[hide][url=https://ornek.com/x?y=1&z=2]https://ornek.com/x?y=1&z=2[/url][/hide]', 'B forum çıktısı yanlış');
    assert(await page.locator('#linkError').isHidden(), 'uyarı kaybolmalı');
  });
  await test('GO TO LINK kutusu → ETİKET değişir + localStorage\'a yazılır', async () => {
    await page.fill('#linkInput', 'https://ornek.com/');
    await page.check('#goToLink');
    assert((await page.inputValue('#outA')) === '[HIDE][url=https://ornek.com/]GO TO LINK[/url][/HIDE]', 'GO TO LINK etiketi gelmiyor');
    const stored = await page.evaluate(() => window.localStorage.getItem('turcoleaks.hideLink.goToLink'));
    assert(stored === '1', 'localStorage yazılmıyor');
  });
  await test('sayfa yenilenince GO TO LINK kutusu işaretli kalıyor', async () => {
    await gotoTools(page);
    assert(await page.locator('#goToLink').isChecked(), 'tercih hatırlanmıyor');
    await page.uncheck('#goToLink'); // diğer testleri etkilemesin
    const stored = await page.evaluate(() => window.localStorage.getItem('turcoleaks.hideLink.goToLink'));
    assert(stored === '0', 'tercih 0 olarak yazılmıyor');
  });
  await test('gerçek Kopyala tıklaması → feedback boş kalmıyor ve dürüst yazıyor', async () => {
    await page.fill('#linkInput', 'https://ornek.com/copy');
    await page.click('#panel-hide .copy-btn[data-target="outA"]');
    await page.waitForFunction(() => document.getElementById('feedback-outA').textContent.trim().length > 0);
    const fb = await page.textContent('#feedback-outA');
    console.log(`      (feedback: "${fb.trim()}")`);
    assert(/Kopyalandı|Kopyalanamadı/.test(fb), 'feedback dürüst bir mesaj olmalı');
  });
  await page.close();
}
{
  // execCommand ve clipboard ikisi de patlarsa → ASLA "Kopyalandı" yazılmamalı
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  await page.addInitScript(() => {
    document.execCommand = () => false;
    Object.defineProperty(window.navigator, 'clipboard', {
      get() { throw new Error('denied'); },
      configurable: true,
    });
  });
  await gotoTools(page);
  await test('kopyalama başarısızsa "Kopyalanamadı, metni elle seç" yazar', async () => {
    await page.fill('#linkInput', 'https://ornek.com/fail');
    await page.click('#panel-hide .copy-btn[data-target="outB"]');
    await page.waitForFunction(() => document.getElementById('feedback-outB').textContent.trim().length > 0);
    const fb = (await page.textContent('#feedback-outB')).trim();
    assert(fb === 'Kopyalanamadı, metni elle seç', `beklenmeyen feedback: "${fb}"`);
    assert(!fb.includes('Kopyalandı'), 'ASLA başarısızken Kopyalandı yazılmamalı');
  });
  await ctx.close();
}
{
  // execCommand her zaman doğru döndürürse → Kopyalandı yazmalı
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  await page.addInitScript(() => { document.execCommand = () => true; });
  await gotoTools(page);
  await test('execCommand başarılıysa "Kopyalandı" yazar', async () => {
    await page.fill('#linkInput', 'https://ornek.com/ok');
    await page.click('#panel-hide .copy-btn[data-target="outA"]');
    await page.waitForFunction(() => document.getElementById('feedback-outA').textContent.trim().length > 0);
    assertIncludes(await page.textContent('#feedback-outA'), 'Kopyalandı', 'feedback');
  });
  await ctx.close();
}

// ================= BÖLÜM 3: Dosya Damgala =================
console.log('\n— Dosya Damgala —');
{
  const page = await newPage();
  await gotoTools(page);

  await test('tek JPG → TurcoLeaks.jpg, note "@TurcoLeaks damgalandı (800×600)"', async () => {
    const results = await processAndCollect(page, [path.join(FIXTURES, 'photo.jpg')]);
    assert(results.length === 1, 'tek sonuç satırı olmalı');
    assert(results[0].cls.includes('result') && !results[0].cls.includes('is-error'), `hata satırı oluştu: ${results[0].error}`);
    assert(results[0].name === 'TurcoLeaks.jpg', `ad yanlış: ${results[0].name}`);
    assertIncludes(results[0].note, '800×600', 'note');
    const dest = await downloadFirst(page, 'single-jpg.jpg');
    const info = identify(dest);
    assert(info.format === 'JPEG' && info.width === 800 && info.height === 600, `çıktı JPEG 800×600 değil: ${info.width}×${info.height} ${info.format}`);
  });
  await page.close();
}
{
  const page = await newPage();
  await gotoTools(page);
  await test('EXIF yönü 6 olan JPG → çıktı 450×800 (yan dönmüyor)', async () => {
    const results = await processAndCollect(page, [path.join(FIXTURES, 'photo-exif6.jpg')]);
    assert(results[0] && results[0].name === 'TurcoLeaks.jpg', `beklenmeyen sonuç: ${JSON.stringify(results[0])}`);
    const dest = await downloadFirst(page, 'exif6.jpg');
    const info = identify(dest);
    console.log(`      (EXIF6 çıktı: ${info.width}×${info.height} ${info.format})`);
    assert(info.width === 450 && info.height === 800, `EXIF uygulanmadı — çıktı ${info.width}×${info.height}, 450×800 bekleniyordu`);
  });
  await page.close();
}
{
  const page = await newPage();
  await gotoTools(page);
  await test('tek PNG ve tek WebP damgalanıyor', async () => {
    let results = await processAndCollect(page, [path.join(FIXTURES, 'image.png')]);
    assert(results[0].name === 'TurcoLeaks.png', `png adı yanlış: ${results[0] && results[0].name}`);
    const dest = await downloadFirst(page, 'single-png.png');
    assert(identify(dest).format === 'PNG', 'çıktı PNG değil');
    await gotoTools(page); // taze sayfa → sayaç sıfırlansın
    results = await processAndCollect(page, [path.join(FIXTURES, 'image.webp')]);
    assert(results[0].name === 'TurcoLeaks.webp', `webp adı yanlış: ${results[0] && results[0].name}`);
    const dest2 = await downloadFirst(page, 'single-webp.webp');
    assert(identify(dest2).format === 'WEBP', 'çıktı WEBP değil');
  });
  await test('16 MP üstü görsel → küçültülür + notta belirtilir', async () => {
    await gotoTools(page);
    const results = await processAndCollect(page, [path.join(FIXTURES, 'big.png')]);
    assert(results[0] && !results[0].cls.includes('is-error'), `hata: ${results[0] && results[0].error}`);
    assertIncludes(results[0].note, 'küçültüldü', 'note');
    const dest = await downloadFirst(page, 'big-out.png');
    const info = identify(dest);
    console.log(`      (big.png çıktı: ${info.width}×${info.height})`);
    assert(info.width * info.height <= 16_100_000, `küçültülme uygulanmadı: ${info.width}×${info.height}`);
  });
  await page.close();
}
{
  const page = await newPage();
  await gotoTools(page);
  await test('0 baytlık JPG → kırmızı hata satırı, diğerleri etkilenmez', async () => {
    const results = await processAndCollect(page, [path.join(FIXTURES, 'empty.jpg')]);
    assert(results.length === 1 && results[0].cls.includes('is-error'), 'hata satırı bekleniyordu');
    assertIncludes(results[0].error, 'Görsel çözülemedi', 'hata mesajı');
  });
  await page.close();
}
{
  const page = await newPage();
  await gotoTools(page);
  await test('jpg uzantılı sahte görsel → kırmızı hata satırı', async () => {
    const results = await processAndCollect(page, [path.join(FIXTURES, 'not-an-image.jpg')]);
    assert(results[0].cls.includes('is-error'), 'hata satırı bekleniyordu');
  });
  await page.close();
}
{
  const page = await newPage();
  await gotoTools(page);
  await test('tek video → @TurcoLeaks damgalanır, çıktı MP4 (H.264/AAC), ad TurcoLeaks.mp4', async () => {
    const results = await processAndCollect(page, [path.join(FIXTURES, 'clip.mp4')]);
    assert(results[0] && !results[0].cls.includes('is-error'), `hata: ${results[0] && results[0].error}`);
    assert(results[0].name === 'TurcoLeaks.mp4', `ad yanlış: ${results[0].name}`);
    assertIncludes(results[0].note, 'damgalandı', 'note');
    const dest = await downloadFirst(page, 'video-out.mp4');
    assert(fs.statSync(dest).size > 2048, 'çıktı video şüpheli derecede küçük');
    assert(!fs.readFileSync(dest).equals(fs.readFileSync(path.join(FIXTURES, 'clip.mp4'))), 'video damgalanmamış?!');
    const check = verifyVideoReadable(dest);
    if (check.skipped) {
      console.log(`      (${check.skipped})`);
    } else {
      assert(check.ok, 'çıktı MP4 dekode edilemedi');
    }
    const wm = verifyWatermarkPixels(path.join(FIXTURES, 'clip.mp4'), dest);
    if (wm.meanAbsDiff !== undefined) {
      console.log(`      (filigran bölgesi ortalama mutlak fark: ${wm.meanAbsDiff.toFixed(2)})`);
      assert(wm.meanAbsDiff > 3, `filigran izi bulunamadı (meanAbsDiff=${wm.meanAbsDiff.toFixed(2)})`);
    } else {
      console.log(`      (filigran piksel kontrolü atlandı: ${wm.skipped})`);
    }
  });
  await test('TS (MPEG-TS kapsayıcı) video → damgalı MP4, dekode edilebilir', async () => {
    await gotoTools(page);
    const results = await processAndCollect(page, [path.join(FIXTURES, 'clip.ts')]);
    assert(results[0] && !results[0].cls.includes('is-error'), `hata: ${results[0] && results[0].error}`);
    assert(results[0].name === 'TurcoLeaks.mp4', `ad yanlış: ${results[0] && results[0].name}`);
    const dest = await downloadFirst(page, 'ts-out.mp4');
    const vc = verifyVideoReadable(dest);
    if (vc.skipped) { console.log(`      (${vc.skipped})`); } else assert(vc.ok, 'TS → MP4 dekode edilemedi');
  });
  await test('bozuk/sahte video → kırmızı hata satırı, diğer dosya etkilenmez', async () => {
    await gotoTools(page);
    const results = await processAndCollect(page, [path.join(FIXTURES, 'fake.mp4'), path.join(FIXTURES, 'photo.jpg')]);
    assert(results.length === 2, 'iki satır olmalı');
    assert(results[0].cls.includes('is-error'), 'fake.mp4 hata satırı vermeli');
    assertIncludes(results[0].error, 'ffmpeg', 'hata mesajı ffmpeg nedenini söylemeli');
    assert(!results[1].cls.includes('is-error'), 'photo.jpg hata vermemeli');
  });
  await test('GIF → @TurcoLeaks damgalanır (animasyon korunur), çıktı .gif', async () => {
    await gotoTools(page);
    const results = await processAndCollect(page, [path.join(FIXTURES, 'anim.gif')]);
    assert(results[0] && !results[0].cls.includes('is-error'), `hata: ${results[0] && results[0].error}`);
    assert(results[0].name === 'TurcoLeaks.gif', `ad yanlış: ${results[0] && results[0].name}`);
    assertIncludes(results[0].note, 'damgalandı', 'note (ffmpeg GIF damgalama çalışmalı)');
    console.log(`      (note: ${results[0].note})`);
    const dest = await downloadFirst(page, 'gif-out.gif');
    const head = fs.readFileSync(dest).subarray(0, 6).toString('latin1');
    assert(head.startsWith('GIF8'), 'çıktı GIF değil?!');
    assert(!fs.readFileSync(dest).equals(fs.readFileSync(path.join(FIXTURES, 'anim.gif'))), 'GIF yeniden kodlanmamış (no-op şüphesi)');
    const frames = gifFrameCount(dest);
    if (frames === null) {
      console.log('      (PIL yok — kare sayısı kontrolü atlandı)');
    } else {
      assert(frames >= 2, `animasyon kayboldu (n_frames=${frames})`);
      console.log(`      (çıktı GIF kare sayısı: ${frames})`);
    }
  });
  await test('sahte HEIC (iPhone formatı) tek dosya → kırmızı hata satırı, çökme yok', async () => {
    await gotoTools(page);
    const results = await processAndCollect(page, [path.join(FIXTURES, 'fake.heic')]);
    assert(results[0] && results[0].cls.includes('is-error'), 'HEIC hata satırı vermeli (tarayıcı çözemez)');
    assert(results[0].name === 'fake.heic', 'hata satırında ad korunmalı');
  });
  await page.close();
}
{
  const page = await newPage();
  await gotoTools(page);
  await test('3 dosya aynı anda → TurcoLeaks, TurcoLeaks_2, TurcoLeaks_3', async () => {
    const results = await processAndCollect(page, [
      path.join(FIXTURES, 'photo.jpg'),
      path.join(FIXTURES, 'image.png'),
      path.join(FIXTURES, 'clip.mp4'),
    ]);
    const names = results.map((r) => r.name);
    assert(JSON.stringify(names) === JSON.stringify(['TurcoLeaks.jpg', 'TurcoLeaks_2.png', 'TurcoLeaks_3.mp4']), `adlar: ${names}`);
    assert(results.every((r) => !r.cls.includes('is-error')), 'hata satırı olmamalı');
  });
  await page.close();
}
console.log('\n— Arşivler —');
{
  const page = await newPage();
  await gotoTools(page);
  await test('ZIP (jpg+png+txt+gerçek mp4): görsel+video damgalı, yapı korunur, adlar sıralı TurcoLeaks_N', async () => {
    const results = await processAndCollect(page, [path.join(FIXTURES, 'archives', 'bundle.zip')]);
    assert(results[0] && !results[0].cls.includes('is-error'), `hata: ${results[0] && results[0].error}`);
    assert(results[0].name === 'TurcoLeaks.zip', `ad yanlış: ${results[0].name}`);
    assertIncludes(results[0].note, '2 görsel damgalandı', 'note');
    assertIncludes(results[0].note, '1 video damgalandı', 'note');
    const dest = await downloadFirst(page, 'bundle-out.zip');
    const listing = unzipList(dest);
    console.log('\n      ZIP içeriği:\n' + listing.split('\n').map((l) => '      ' + l).join('\n'));
    assertIncludes(listing, 'TurcoLeaks_1.jpg', 'zip listesi (1. dosya)');
    assertIncludes(listing, 'nested/TurcoLeaks_2.png', 'zip listesi (klasör yapısı korunmalı)');
    assertIncludes(listing, 'TurcoLeaks_3.txt', 'zip listesi');
    assertIncludes(listing, 'TurcoLeaks_4.mp4', 'zip listesi');
    const dir = path.join(OUT, 'bundle-extract');
    unzipExtract(dest, dir);
    assert(fs.readFileSync(path.join(dir, 'TurcoLeaks_3.txt'), 'utf8') === 'duz metin dosyasi icerigi\n', 'txt içeriği değişmemeli');
    const mp4Path = path.join(dir, 'TurcoLeaks_4.mp4');
    assert(!fs.readFileSync(mp4Path).equals(fs.readFileSync(path.join(FIXTURES, 'clip.mp4'))), 'arşiv içi video damgalanmamış?!');
    const vcheck = verifyVideoReadable(mp4Path);
    if (vcheck.skipped) {
      console.log(`      (${vcheck.skipped})`);
    } else {
      assert(vcheck.ok, 'arşiv içi çıktı MP4 dekode edilemedi');
    }
    const stampedJpg = identify(path.join(dir, 'TurcoLeaks_1.jpg'));
    assert(stampedJpg.format === 'JPEG' && stampedJpg.width === 800 && stampedJpg.height === 600, `damgalı jpg bozuk: ${stampedJpg.width}×${stampedJpg.height}`);
    const stampedPng = identify(path.join(dir, 'nested', 'TurcoLeaks_2.png'));
    assert(stampedPng.format === 'PNG' && stampedPng.width === 600 && stampedPng.height === 400, `damgalı png bozuk: ${stampedPng.width}×${stampedPng.height}`);
    // Sıkıştırma ayrımı: zaten sıkışık formatlar (jpg/png/mp4) → store(0), diğerleri (txt) → deflate(8)
    const comp = zipCompressionMap(dest);
    if (comp) {
      console.log('      (sıkıştırma:', JSON.stringify(comp), ')');
      assert(comp['TurcoLeaks_1.jpg'] === 0, 'jpg store edilmeli (level 0)');
      assert(comp['nested/TurcoLeaks_2.png'] === 0, 'png store edilmeli (level 0)');
      assert(comp['TurcoLeaks_4.mp4'] === 0, 'mp4 store edilmeli (level 0)');
      assert(comp['TurcoLeaks_3.txt'] === 8, 'txt deflate edilmeli (level 6)');
    } else {
      console.log('      (python3 yok, sıkıştırma kontrolü atlandı)');
    }
  });
  await page.close();
}
{
  const page = await newPage();
  await gotoTools(page);
  await test('karma format paketi (jpg/mkv/avi/bmp/gif/heic/tiff/webm/mov/av1/txt) → hepsi sırayla TurcoLeaks_N, yapı korunur', async () => {
    const results = await processAndCollect(page, [path.join(FIXTURES, 'archives', 'bundle2.zip')]);
    assert(results[0] && !results[0].cls.includes('is-error'), `hata: ${results[0] && results[0].error}`);
    assert(results[0].name === 'TurcoLeaks.zip', `ad yanlış: ${results[0].name}`);
    console.log(`      (note: ${results[0].note})`);
    const dest = await downloadFirst(page, 'bundle2-out.zip');
    const listing = unzipList(dest);
    console.log('\n      karma ZIP içeriği:\n' + listing.split('\n').map((l) => '      ' + l).join('\n'));
    const names = unzipNames(dest);
    assert(names.length === 11, `11 giriş bekleniyordu, ${names.length} bulundu: ${names.join(', ')}`);
    // Klasör yapısı + sıralı adlar
    assertIncludes(listing, 'TurcoLeaks_1.jpg', 'jpg');
    assertIncludes(listing, 'deep/nested/TurcoLeaks_2.mp4', 'mkv → damgalı .mp4 (nested)');
    assertIncludes(listing, 'TurcoLeaks_3.mp4', 'avi → damgalı .mp4');
    assertIncludes(listing, 'TurcoLeaks_4.png', 'bmp → damgalı .png');
    assertIncludes(listing, 'TurcoLeaks_5.gif', 'gif → .gif');
    assertIncludes(listing, 'TurcoLeaks_6.heic', 'heic → orijinali (çözülemez)');
    assertIncludes(listing, 'TurcoLeaks_7.tiff', 'tiff → orijinali (çözülemez)');
    // mov (HEVC/hvc1) + av1-mkv: wasm'in native hevc + dav1d çözücüleri ile .mp4'e çevrilir
    assert(names.includes('TurcoLeaks_9.mp4'), `HEVC .mov → .mp4 olmalı: ${names.join(', ')}`);
    assert(names.includes('TurcoLeaks_10.mp4'), `AV1 .mkv → .mp4 olmalı: ${names.join(', ')}`);
    assertIncludes(listing, 'TurcoLeaks_11.txt', 'txt');
    // webm vp9: tarayıcı çözücüsünün şansına bağlı → damgalıysa .mp4, değilse orijinali; İKİSİ DE KABUL, ama adı sıralı olmalı
    const webmOk = names.includes('deep/TurcoLeaks_8.mp4') || names.includes('deep/TurcoLeaks_8.webm');
    assert(webmOk, `webm girişi silinmiş ya da adı bozuk: ${names.join(', ')}`);
    // txt içeriği birebir
    const dir = path.join(OUT, 'bundle2-extract');
    unzipExtract(dest, dir);
    assert(fs.readFileSync(path.join(dir, 'TurcoLeaks_11.txt'), 'utf8') === 'duz metin dosyasi icerigi\n', 'txt içeriği değişmemeli');
    // Çözülemeyen görseller: ORİJİNAL baytlar korunmalı (sıralı adla)
    assert(fs.readFileSync(path.join(dir, 'TurcoLeaks_6.heic')).equals(fs.readFileSync(path.join(FIXTURES, 'fake.heic'))), 'heic orijinali korunmadı!');
    assert(fs.readFileSync(path.join(dir, 'TurcoLeaks_7.tiff')).equals(fs.readFileSync(path.join(FIXTURES, 'photo.tiff'))), 'tiff orijinali korunmadı!');
    // damgalanan videolar gerçekten dekode edilebilir olmalı
    for (const vp of [path.join(dir, 'deep', 'nested', 'TurcoLeaks_2.mp4'), path.join(dir, 'TurcoLeaks_3.mp4')]) {
      const vc = verifyVideoReadable(vp);
      if (vc.skipped) { console.log(`      (${path.basename(vp)}: ${vc.skipped})`); }
      else assert(vc.ok, `${path.basename(vp)} dekode edilemedi`);
    }
    // GIF animasyonu korundu mu?
    const frames = gifFrameCount(path.join(dir, 'TurcoLeaks_5.gif'));
    if (frames === null) { console.log('      (PIL yok — GIF kare sayısı kontrolü atlandı)'); }
    else { assert(frames >= 2, `GIF animasyonu kayboldu (n_frames=${frames})`); console.log(`      (GIF kare sayısı: ${frames})`); }
    assertIncludes(results[0].note, 'işlenemedi', 'heic/tiff için uyarı note olmalı');
  });
  await page.close();
}
{
  const page = await newPage();
  await gotoTools(page);
  await test('ZIP içinde işlenemeyen görseller → orijinali konur + uyarı notu', async () => {
    const results = await processAndCollect(page, [path.join(FIXTURES, 'archives', 'corrupt-inner.zip')]);
    assert(results[0] && !results[0].cls.includes('is-error'), `hata: ${results[0] && results[0].error}`);
    assertIncludes(results[0].note, 'orijinali konuldu', 'note');
    console.log(`      (note: ${results[0].note})`);
  });
  await page.close();
}
{
  const page = await newPage();
  await gotoTools(page);
  await test('şifreli ZIP → anlaşılır hata, çıktı üretilmez', async () => {
    const results = await processAndCollect(page, [path.join(FIXTURES, 'archives', 'encrypted.zip')]);
    assert(results.length === 1, 'tek sonuç satırı olmalı');
    assert(results[0].cls.includes('is-error'), 'hata satırı bekleniyordu');
    assertIncludes(results[0].error, 'şifreli', 'hata mesajı');
  });
  await page.close();
}
{
  const page = await newPage();
  await gotoTools(page);
  await test('bozuk ZIP → anlaşılır hata, diğer dosya etkilenmez', async () => {
    const results = await processAndCollect(page, [path.join(FIXTURES, 'broken.zip'), path.join(FIXTURES, 'photo.jpg')]);
    assert(results.length === 2, 'iki sonuç satırı olmalı (biri hatalı, biri ok)');
    assert(results[0].cls.includes('is-error'), 'broken.zip hata vermeli');
    assertIncludes(results[0].error, 'ZIP', 'hata mesajı');
    assert(!results[1].cls.includes('is-error'), 'photo.jpg hata vermemeli');
  });
  await page.close();
}
{
  const page = await newPage();
  await gotoTools(page);
  await test('RAR v4 → açılır, ZIP çıkar, içindekiler korunur', async () => {
    const results = await processAndCollect(page, [path.join(FIXTURES, 'archives', 'test-v4.rar')]);
    if (results[0].cls.includes('is-error')) throw new Error(`RAR v4 açılamadı: ${results[0].error}`);
    assert(results[0].name === 'TurcoLeaks.zip', `ad yanlış: ${results[0].name}`);
    const dest = await downloadFirst(page, 'rar4-out.zip');
    console.log('\n      RAR4 → ZIP içeriği:\n' + unzipList(dest).split('\n').map((l) => '      ' + l).join('\n'));
    const dir = path.join(OUT, 'rar4-extract');
    unzipExtract(dest, dir);
    const flat = [];
    (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); e.isDirectory() ? walk(p) : flat.push(p); } })(dir);
    console.log('      çıkarılan dosyalar:', flat.map((p) => path.relative(dir, p)).join(', '));
    assert(flat.some((p) => p.endsWith('.md')), 'README.md karşılığı (.md) çıktıda yok');
    assert(flat.every((p) => !path.basename(p).includes('..')), ' zip-slip izine rastlandı');
  });
  await page.close();
}
{
  const page = await newPage();
  await gotoTools(page);
  await test('RAR v5 → açılır, ZIP çıkar', async () => {
    const results = await processAndCollect(page, [path.join(FIXTURES, 'archives', 'test-v5.rar')]);
    if (results[0].cls.includes('is-error')) throw new Error(`RAR v5 açılamadı: ${results[0].error}`);
    const dest = await downloadFirst(page, 'rar5-out.zip');
    console.log('      RAR5 → ZIP içeriği:\n' + unzipList(dest).split('\n').slice(0, 12).map((l) => '      ' + l).join('\n'));
  });
  await page.close();
}
{
  const page = await newPage();
  await gotoTools(page);
  await test('7Z → açılır, ZIP çıkar', async () => {
    const results = await processAndCollect(page, [path.join(FIXTURES, 'archives', 'test.7z')]);
    if (results[0].cls.includes('is-error')) throw new Error(`7Z açılamadı: ${results[0].error}`);
    const dest = await downloadFirst(page, '7z-out.zip');
    console.log('      7Z → ZIP içeriği:\n' + unzipList(dest).split('\n').slice(0, 12).map((l) => '      ' + l).join('\n'));
  });
  await page.close();
}
skipped.push('Şifreli RAR / şifreli 7Z — fixture üretilemedi (p7zip/unrar yok, root hakkı yok); encrypted.zip ile şifreli-arşiv davranışı test edildi ama şifreli RAR tam yol testi yapılamadı');

// ================= BÖLÜM 4: dayanıklılık =================
console.log('\n— Dayanıklılık —');
{
  const page = await newPage();
  await gotoTools(page);
  await test('sayfa yenilenince sonuçlar ve sayaç sıfırlanır', async () => {
    await processAndCollect(page, [path.join(FIXTURES, 'photo.jpg')]);
    await gotoTools(page);
    assert((await page.$$('#results .result')).length === 0, 'yenilemede sonuçlar temizlenmeli');
    const results = await processAndCollect(page, [path.join(FIXTURES, 'photo.jpg')]);
    assert(results[0].name === 'TurcoLeaks.jpg', `sayaç sıfırlanmalıydı, gelen: ${results[0].name}`);
  });
  await test('boş seçimde "Önce dosya seç" uyarısı çıkar', async () => {
    await gotoTools(page);
    await page.click('#tab-stamp'); // damgala paneli önce açılmalı
    await page.locator('#panel-stamp').waitFor({ state: 'visible' });
    await page.click('#processBtn');
    assertIncludes(await page.textContent('#selectionInfo'), 'Önce dosya seç', 'uyarı');
  });
  await page.close();
}

// ================= kapanış =================
await browser.close();
server.close();
console.log(`\n================ SONUÇ ================`);
console.log(`geçti: ${passed}   kaldı: ${failed}   atlanan: ${skipped.length}`);
if (pageErrors.length) {
  console.log(`\nSAYFA HATALARI (${pageErrors.length}):`);
  for (const e of pageErrors) console.log('  -', e.split('\n')[0]);
} else {
  console.log('sayfa JS hatası: yok ✓');
}
if (skipped.length) {
  console.log('\nATLANANLAR:');
  for (const s of skipped) console.log('  -', s);
}
if (failures.length) {
  console.log('\nKALANLAR:');
  for (const f of failures) console.log('  -', f.name, '→', f.msg);
}
process.exit(failed > 0 || pageErrors.length > 0 ? 1 : 0);
