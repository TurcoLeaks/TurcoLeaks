# TurcoLeaks Araçlar

Tarayıcıda çalışan, tamamen ücretsiz iki araç — linkini foruma göre hazır **hide etiketi** üretir, görsellerini ve arşivindeki görselleri **@TurcoLeaks** filigranıyla damgalar.

**Canlı adres:** `https://turcoleaks.github.io/TurcoLeaks/araclar/`

Framework yok, build adımı yok, sunucu yok, API anahtarı yok. Saf HTML/CSS/JS (ES module). Dosyalar hiçbir sunucuya yüklenmez — damgalama işleminin tamamı tarayıcıda yapılır.

## Dosyalar

```
araclar/
├── index.html          # İki sekme: Hide Link, Dosya Damgala
├── style.css           # Koyu tema (+prefers-color-scheme ile açık tema), mobil uyumlu
├── hide.js             # Hide Link aracının mantığı (ES module)
├── stamp.js            # Dosya Damgala mantığı (ES module)
├── vendor/             # 3. parti kütüphaneler — npm'den alındı, CDN YOK
│   ├── fflate.js           # fflate 0.8.4 — esm/browser.js (ZIP açma/kurma) + LICENSE
│   ├── libarchive.js       # libarchive.js 2.0.2 — dist/libarchive.js (ES module) + LICENSE
│   ├── worker-bundle.js    # libarchive.js 2.0.2 — dist/worker-bundle.js (Web Worker)
│   └── libarchive.wasm     # libarchive.js 2.0.2 — dist/libarchive.wasm (WASM, ~1 MB)
└── tests/              # Yerel uçtan uca testler (siteye dahil değil, node_modules gitignore'lu)
    ├── fixtures/           # Örnek dosyalar + libarchivejs'ten alınan test arşivleri
    ├── run-tests.mjs       # Playwright-core + @sparticuz/chromium ile koşturulur
    └── package.json
```

## Vendor sürümleri (npm'den alınma tarihi: 2026-12-27)

| Paket | Sürüm | Alınan dosyalar |
|---|---|---|
| [fflate](https://www.npmjs.com/package/fflate) | **0.8.4** | `esm/browser.js` → `vendor/fflate.js` |
| [libarchive.js](https://www.npmjs.com/package/libarchive.js) | **2.0.2** | `dist/libarchive.js`, `dist/worker-bundle.js`, `dist/libarchive.wasm` → `vendor/` |

Her ikisinin de `LICENSE` dosyası `vendor/` altında durur. `libarchive.js`'in `dist/libarchive.js`'i aynı dizindeki `worker-bundle.js`'i "same-mode module worker" olarak yükler; worker da `libarchive.wasm`'i `import.meta.url` üzerinden aynı klasörden ister — yani **üç dosya aynı klasörde olmalı**, CDN'ye düşmez, tek origin şartı sağlanır. `Archive.init({ workerUrl: new URL('./vendor/worker-bundle.js', import.meta.url) })` ile açıkça da belirtilir.

Arşiv okuma API'si (v2.0.2 kaynağından doğrulandı): `Archive.open(file)` → `archive.hasEncryptedData()` (true / false / null "belirlenemedi") → `archive.usePassword(şifre)` → `archive.getFilesArray()` / `archive.extractFiles()`; `extractFiles()` sonrası worker otomatik sonlandırılır; `archive.close()` hatalarda worker'ı temizler.

RAR v4/v5, 7z, tar, zip destekler. **RAR yazmak libarchive'da yoktur** — bu yüzden RAR/7Z dosyalarının çıktısı her zaman düz `TurcoLeaks.zip` olur; arayüzde bu ayrıca yazar.

## Araç 1: Hide Link

- Tek girdi: link. Doğrulama: `/^https?:\/\/\S+$/i` — geçersizse kırmızı uyarı, çıktı üretilmez.
- İki çıktı aynı anda:
  - **A Forum:** `[HIDE][url=LINK]ETİKET[/url][/HIDE]`
  - **B Forum:** `[hide][url=LINK]ETİKET[/url][/hide]`
- ETİKET varsayılan olarak linkin kendisidir; "ETİKET yerine GO TO LINK yaz" kutusu işaretlenirse `GO TO LINK` yazar ve bu tercih `localStorage`'da (`turcoleaks.hideLink.goToLink`) saklanır.
- Forum tanımları kodun başındaki tek `FORUMS` nesnesinde durur — yeni forum eklemek tek satır: `{ label, open, close }`.
- Kopyala butonu Safari/iOS sırası: tıklama anında senkron `el.focus()` + `el.select()` + `el.setSelectionRange()` + `document.execCommand('copy')` dener; olmazsa ve `isSecureContext` ise `navigator.clipboard.writeText`; o da olmazsa dürüstçe **"Kopyalanamadı, metni elle seç"** yazar. Başarısızken asla "Kopyalandı" yazmaz. `navigator.clipboard` erişiminin bile hata fırlatabileceği unutulmaz (try/catch).

## Araç 2: Dosya Damgala

- Filigran metni: **`@TurcoLeaks`** — `stamp.js` başındaki `WATERMARK_TEXT` sabitinde. Konum (sağ/sol alt-üst, orta, döşeme-çapraz), boyut (%1–30, varsayılan 5, görselin **kısa kenarının** yüzdesi) ve opaklık (%10–100, varsayılan 70) ayarlanabilir. Beyaz dolgu + siyah kontur (1/7 font boyu kalınlık) okunabilirlik içindir.
- **Görseller** (jpg/jpeg/png/webp): `createImageBitmap(blob, { imageOrientation: 'from-image' })` ile EXIF yönü uygulanır — `from-image` desteklenmeyen eski tarayıcılarda `createImageBitmap(blob)`'a düşer (EXIF yine genelde uygulanır). Fotoğraflar yan dönmez (test edildi: EXIF orientation=6 → çıktı 450×800).
  - Piksel sayısı 16 milyonu aşarsa en-boy oranını koruyarak küçültülür ve sonuç satırında "16 MP sınırı için küçültüldü" notu gösterilir (iOS canvas sınırı).
  - `canvas.toBlob` null dönerse anlamlı hata verir ("iOS canvas sınırı ya da format desteği").
  - Çıktı adı `TurcoLeaks.ext` (jpeg → `.jpg`); birden fazla dosyada `TurcoLeaks_2.ext`, `TurcoLeaks_3.ext`…
- **ZIP:** fflate ile açılır → içindeki görseller damgalanır → kalan her şey (videolar dahil) birebir geri konur → yapı ve dosya adları **aynen korunur**. Çıktı `TurcoLeaks.zip`.
  - Arşiv içindeki dosya adları ve klasör yapısı korunur. `stamp.js` başındaki **`RENAME_INSIDE = false`** sabiti `true` yapılırsa içerideki görseller de `TurcoLeaks_1.jpg`, `TurcoLeaks_2.jpg`… diye adlandırılır.
  - zip-slip önlemi: `..`, mutlak yollar, `C:` sürücü harfleri ve ters eğik çizgiler `sanitizeArchivePath()` ile temizlenir.
  - **Şifreli ZIP'ler** fflate tarafından çözülemez; EOCD taranarak (central directory'deki general purpose flag bit-0) önceden tespit edilir ve "Bu ZIP şifreli — fflate şifre çözemez…" hatası gösterilir. Sessizce bozuk çıktı üretilmez. ZIP64/belirlenemeyen durumlarda fflate'in hatası yakalanıp aynı mesajla sunulur.
  - Bir görsel arşivde işlenemezse onun **orijinali** konur ve sonuç notunda "N görsel işlenemedi" yazar.
- **RAR ve 7Z:** libarchive.js (WASM) ile açılır; aynı işlem uygulanır; çıktı düz **`TurcoLeaks.zip`** olur (RAR üretmek mümkün değil — arayüzde de yazar). Şifreli arşivlerde "Arşiv şifre" alanını doldur; `hasEncryptedData() === true` ve şifre boşsa "Arşiv şifreli, şifreyi gir." hatası verir. Yanlış şifre / desteklenmeyen biçim çıkarsa "Arşiv açılamadı…" hatası gösterilir.
- **Video ve diğer dosyalar** (tek başına): içeriğe dokunulmaz, sadece `TurcoLeaks.ext` olarak yeniden adlandırılıp indirilebilir yapılır. **Video filigranı bu sürümde kapsam dışı** — arayüzde "Video filigranı henüz yok" yazar, tek satır işlenir.
- **Animasyonlu GIF:** sadece yeniden adlandırılır (canvas tek kareye düşürür; arayüzde yazar).
- Arşiv boyutu **800 MB** üstündeyse işleme alınmaz (tarayıcı belleği).
- Sıkıştırma: zaten sıkışık formatlar (jpg/png/webp/gif/heic, tüm videolar, zip/rar/7z/gz/bz2/xz/zst, mp3/flac/aac/ogg/woff/pdf…) **store (level 0)**, diğerleri **deflate-6** — çıktı ZIP'indeki `compress_type` ile test edildi.
- Object URL'ler her yeni işlemde `revokeObjectURL` ile boşaltılır.
- Sonuç satırlarındaki tüm kullanıcı girdileri `textContent` ile yazılır; `innerHTML` hiçbir yerde kullanılmaz.
- Bir dosyada hata olursa diğerleri işlenmeye devam eder; hata satırı kırmızı görünür.

## Testler

```bash
cd araclar/tests
npm install
node run-tests.mjs
```

`run-tests.mjs` kendi içinde statik bir sunucu açar, gerçek bir Chromium (`@sparticuz/chromium` + `playwright-core`, ikisi de npm'den — `tests/package.json`'da) başlatır ve uçtan uca koşar; sonra kapatır. Sistemde Chromium gerekmez. **Toplam: 30 test, 29'u geçiyor, 1'i atlanıyor** (şifreli RAR/7z — fixture üretilemedi: p7zip/unrar yok, root hakkı yok).

Kapsananlar: sayfa yükleme & sekmeler, Hide Link çıktıları (A/B formatı, GO TO LINK, localStorage tercihi, 3 kopyalama yolu: gerçek tıklama / `execCommand` başarısı / ikisi de patlarsa dürüst hata), tek JPG/PNG/WebP damgalama, EXIF yönü 6, 16 MP küçültme, 0 baytlık dosya, sahte görsel, video/GIF yeniden adlandırma, 3 dosyada sıra sayacı, bundle.zip (damgalama + yapı/ad korunuşu + satır değişmezliği + sıkıştırma haritası), bozuk görselli arşiv, şifreli ZIP, bozuk ZIP, RAR v4/v5, 7z, sayaç sıfırlama, boş seçim uyarısı, sayfa yenileme.

**Test edilemeyenler / sınırlar:**
- **Gerçek Safari ve iOS Safari yok** (geliştirme ortamında yok) — `document.execCommand('copy')` yolu iOS 10–16'da çalışır; `createImageBitmap({ imageOrientation: 'from-image' })` Safari 15+ içinde iyi; ama bunlar **gerçek cihazda doğrulanmalı**.
- Şifreli RAR / şifreli 7z tam yol testi yapılamadı (fixture üretilemedi); şifreli arşiv davranışı `encrypted.zip` (şifre: `nika`, libarchivejs test paketinden) ile test edildi, RAR/7z şifreli yolu kodda `usePassword` akışıyla duruyor ama koşturulmadı.
- `createImageBitmap` decode yolu headless Chromium/SwiftShader'da doğrulandı; gerçek GPU/Canvas2D performansı büyük JPEG'lerde değişebilir.
- Video filigranı bilinçli olarak bu sürümde yok (ffmpeg WASM veya sunucu gerekir).
- 800 MB üzeri arşivler işlenmez — bu bir tarayıcı limiti.
- PWA/"Ana Ekrana Ekle" bu araçta yok (manifest eklenebilir, istenirse eklenir).

Test çıktıları `araclar/tests/test-output/` altına yazılır (gitignore'lu).

## Lisans notu

Fixture olarak `araclar/tests/fixtures/archives/` altında libarchivejs projesinden (MIT) alınan küçük test arşivleri bulunur: `test.7z`, `test-v4.rar`, `test-v5.rar`, `test-libarchive.zip`, `encrypted.zip` (şifre: `nika`). Kaynak: <https://github.com/nika-begiashvili/libarchivejs>. `vendor/` altındaki fflate ve libarchive.js kendi lisansları (MIT) ile gelir.
