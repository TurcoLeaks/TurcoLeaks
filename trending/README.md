# GitHub Trend — Türkçe

GitHub'da son 7 günde öne çıkan repoları **her gün otomatik** toplayıp, her biri için
kısa bir **Türkçe açıklama** üreten ve bunu **tamamen statik** bir sayfa olarak
GitHub Pages'te yayınlayan proje.

- Yayın adresi: `https://turcoleaks.github.io/TurcoLeaks/trending/`
- Sayfa kaynağı: `main` dalı / **kök dizin** (mevcut Pages ayarına dokunulmadı)
- Tüm çıktılar `trending/` klasörü altında izole çalışır; kökteki mevcut dosyalar değişmez.

---

## 1. Nasıl çalışıyor?

```
fetch_trending.py  →  trending/data/.tmp/repos.json   (repo + README + metadata + README'den çıkarılan alanlar)
summarize.py       →  aynı dosya + summary_tr         (opsiyonel, LLM)
build_site.py      →  trending/index.html
                      trending/data/latest.json
                      trending/data/archive/YYYY-MM-DD.json
```

Üç adım birbirinden bağımsız çalıştırılabilir; her biri kendi girdisini dosyadan okur.
Bu yüzden yerelde tek tek denemek kolaydır.

### Veri kaynağı: neden resmî Search API?

`github.com/trending` sayfasını kazımak (scraping) yerine **GitHub REST Search API**
kullanıldı:

1. **Kararlılık:** Trending sayfası HTML'i haber vermeden değişebilir; API sürümlenmiş
   (`X-GitHub-Api-Version: 2022-11-28`).
2. **Kurallar:** API, GitHub Kullanım Şartları'nın öngördüğü resmî yoldur; HTML kazıma
   ise hız sınırı ve engelleme riski taşır.
3. **Alan zenginliği:** `topics`, `license`, `stargazers_count` gibi alanlar tek yanıtta
   gelir; HTML'den ayıklamak gerekmez.
4. **Öngörülebilir limit:** Kimlik doğrulamalı Search API dakikada 30 istek verir;
   günde 25 repo için bu fazlasıyla yeterli.

Sorgu şablonu (`scripts/config.py` içinde parametrik):

```
created:>{bugün - 7 gün} stars:>50  (+ isteğe bağlı language:python)
sort=stars&order=desc&per_page=30 → ilk 25 repo
```

> **Not:** Bu sorgu "son 7 günde oluşturulmuş ve yıldız kazanmış" repoları getirir; GitHub'ın
> kişiselleştirilmiş trending listesiyle birebir aynı değildir. Gerçek günlük yıldız artışı
> ve "tekrar eden repolar" bilgisi, günler içinde biriken arşivden **türetilir**.

---

## 2. Dosya yapısı

```
.github/workflows/daily.yml     # günlük cron + manuel tetikleme
scripts/config.py               # tüm ayarlar (tek yer)
scripts/fetch_trending.py       # GitHub'dan repo listesi + README + metadata
scripts/readme_parse.py         # README'den kurulum komutu / özellik / gereksinim çıkarır
scripts/classify.py             # repo → Türkçe kategori + "kimin işine yarar"
scripts/summarize.py            # LLM ile Türkçe özet (opsiyonel, sağlayıcıdan bağımsız)
scripts/build_site.py           # data.json + HTML üretimi
trending/index.html             # üretilen sayfa (build çıktısı)
trending/style.css              # elle yazılmış stiller (koyu/açık tema)
trending/app.js                 # arama + dil filtresi (framework yok)
trending/data/latest.json       # son çalışmanın verisi
trending/data/archive/*.json    # günlük arşiv
trending/data/sample.json       # test için örnek veri (uydurma repolar)
trending/data/.cache/           # LLM özet önbelleği (commit edilir)
trending/data/.tmp/             # ara dosyalar (git'e girmez)
requirements.txt
```

Sayfa içindeki tüm bağlantılar **görelidir** (`style.css`, `data/latest.json`), böylece
alt dizinde (`/TurcoLeaks/trending/`) sorunsuz çalışır.

---

## 3. Kartlarda hangi bilgi var, nereden geliyor?

Her kart "ne işe yarar" sorusunu LLM olmadan da yanıtlayacak şekilde doldurulur:

| Alan | Kaynak | Üretim biçimi |
| --- | --- | --- |
| Repo adı, yıldız, fork, dil, lisans, açıklama | Search API | doğrudan |
| Katkıcı sayısı | `/contributors?per_page=1` | `Link` başlığındaki son sayfa |
| Commit sayısı | `/commits?per_page=1` | aynı yöntem |
| Açık issue, izleyici, depo boyutu, varsayılan dal | `/repos/{owner}/{repo}` | doğrudan |
| Son sürüm etiketi | `/releases/latest` | yoksa alan gizlenir |
| Son güncelleme | `pushed_at` | "3 saat önce" biçiminde |
| **Kurulum / hızlı başlangıç komutu** | README kod blokları | `pip install`, `npm i`, `cargo install`, `docker run`, `git clone` gibi 58 desen; en anlamlı blok seçilir |
| **Öne çıkan özellikler** | README madde listeleri | "Features/Highlights" başlığı varsa oradan, yoksa ilk anlamlı liste; lisans/hukuk metinleri elenir |
| **Gereksinimler** | README metni | "Python 3.11+", "Node 22+", "Docker" gibi ifadeler |
| **README özeti** | README ilk paragrafı | rozet/görsel/HTML temizlenir, 320 karakter |
| **Kategori + "kimin işine yarar"** | ad + açıklama + topic | 14 kategorilik Türkçe kural tablosu (`classify.py`) |
| Yıldız artışı, tekrar listesi | günlük arşiv | türetilmiş |

Bunların hepsi **LLM'siz** çalışır. `LLM_API_KEY` eklenirse üstüne 2-3 cümlelik Türkçe özet
de eklenir ve orijinal açıklama ayrı satırda gösterilir.

> Not: Kurulum komutları ve özellikler README'den **sezgisel** olarak çıkarılır; yanlış
> veya eksik olabilir. Sayfa altbilgisi bunu kullanıcıya açıkça söyler.

---

## 4. Yerelde çalıştırma

```bash
# 1) Bağımlılıklar
python -m pip install -r requirements.txt

# 2) Gerçek veriyle tam akış (GITHUB_TOKEN önerilir)
export GITHUB_TOKEN=$(gh auth token)     # veya kendi PAT'iniz
python scripts/fetch_trending.py
python scripts/summarize.py              # LLM_API_KEY yoksa özet adımını atlar
python scripts/build_site.py

# 3) Örnek veriyle hızlı test (ağ gerekmez)
python scripts/build_site.py \
  --input trending/data/sample.json \
  --out /tmp/site --sample

# 4) Sonucu tarayıcıda gör
python -m http.server 8000 --directory trending   # http://localhost:8000
```

Tek tek denemek için faydalı bayraklar:

| Script | Bayrak | Ne yapar |
| --- | --- | --- |
| `fetch_trending.py` | `--dry-run` | Sorguyu yazdırır, istek atmaz |
| | `--max-repos 5` | Hızlı deneme için repo sayısını azaltır |
| | `--output /tmp/x.json` | Çıktı yolunu değiştirir |
| `summarize.py` | `--limit 3` | Sadece ilk N repo için özet üretir |
| | `--force` | Önbelleği yok sayar |
| | `--dry-run` | Prompt'u yazdırır, istek atmaz |
| `build_site.py` | `--sample` | Veriyi "örnek" işaretler, arşive yazmaz |
| | `--no-archive` | Arşiv dosyası yazmaz |
| | `--date 2026-12-25` | Tarihi sabitler (geçmiş senaryoları test etmek için) |

---

## 5. Ayarlar

Her şey `scripts/config.py` içinde:

| Ayar | Varsayılan | Açıklama |
| --- | --- | --- |
| `MAX_REPOS` | `25` | Sayfaya girecek repo sayısı |
| `DAYS_WINDOW` | `7` | Arama penceresi (gün) |
| `MIN_STARS` | `50` | Yıldız eşiği (gürültü filtresi) |
| `LANGUAGE_FILTER` | `""` | Örn. `"python"`; boşsa tüm diller |
| `README_MAX_CHARS` | `3000` | README'den hem LLM'e hem ayrıştırıcıya giden azami karakter |
| `CANDIDATE_FACTOR` | `2` | Filtre kaybını telafi için fazladan aday |
| `BLOCKED_KEYWORDS` | 30+ kelime | Yetişkin içerik, kumar, korsan/zararlı yazılım, DRM kırma filtreleri |
| `BLOCKED_REPOS` | 2 kayıt | Elle hariç tutulan repolar (kelime filtresi yetmediğinde) |
| `REQUIRE_DESCRIPTION` | `True` | Açıklamasız repolar listeye alınmaz |
| `SKIP_FORKS` / `SKIP_ARCHIVED` | `True` | Fork ve arşivlenmiş repolar elenir |
| `RETRY_ATTEMPTS` / `RETRY_BASE_DELAY` | `3` / `1.0` | Üstel beklemeli tekrar deneme |
| `REPEAT_LIMIT` | `6` | "Haftanın tekrarları" listesi boyutu |
| `LLM_PROVIDER` / `LLM_MODEL` | `openai` / sağlayıcı varsayılanı | Özet motoru |
| `CRON_SCHEDULE` | `0 6 * * *` | Workflow ile aynı tutulmalı |

Ortam değişkenleri:

| Değişken | Zorunlu | Açıklama |
| --- | --- | --- |
| `GITHUB_TOKEN` | Hayır (önerilir) | Rate limit için. Actions içinde otomatik gelir. |
| `LLM_API_KEY` | Hayır | Yoksa Türkçe özet adımı atlanır, script hata vermez. |
| `LLM_PROVIDER` | Hayır | `openai` (varsayılan), `gemini`, `custom` |
| `LLM_MODEL` | Hayır | Örn. `gpt-4o-mini`, `gemini-2.0-flash` |
| `LLM_BASE_URL` | Hayır | `custom` sağlayıcı için OpenAI uyumlu adres |

---

## 6. Türkçe özetleri açmak (opsiyonel)

İlk sürüm **anahtarsız** çalışır: özet yoksa kart, GitHub'daki orijinal açıklamayı
gösterir ve üst bilgide "Türkçe özet kapalı (LLM anahtarı yok)" yazar.

Anahtar eklemek için: **Settings → Secrets and variables → Actions**

- Secret: `LLM_API_KEY`
- (İsteğe bağlı) Variables: `LLM_PROVIDER`, `LLM_MODEL`

Sağlayıcı örnekleri:

| Sağlayıcı | `LLM_PROVIDER` | `LLM_MODEL` örneği |
| --- | --- | --- |
| OpenAI | `openai` | `gpt-4o-mini` |
| Google Gemini (ücretsiz kota var) | `gemini` | `gemini-2.0-flash` |
| OpenRouter / yerel vLLM / Ollama | `custom` + `LLM_BASE_URL` | modele göre |

Kod sağlayıcıdan bağımsızdır: istek biçimi `config.LLM_PROVIDERS` içindeki `style`
alanıyla (`openai` veya `gemini`) seçilir. Yeni sağlayıcı eklemek için tek bir sözlük
kaydı yeterlidir.

Üretilen özetler `trending/data/.cache/summaries.json` içinde tutulur ve **commit edilir**;
aynı repo (aynı son push tarihiyle) tekrar listelendiğinde LLM'e ikinci kez para
ödenmez.

---

## 7. GitHub Actions

`.github/workflows/daily.yml`

- **Tetikleme:** `schedule` (her gün 06:00 UTC) + `workflow_dispatch` (elle).
- **İzinler:** `contents: write` (commit), `pages: write` + `id-token: write` (yayın).
- **Yayın:** Site **GitHub Actions artefaktı** olarak yayınlanır
  (`configure-pages` → `upload-pages-artifact` → `deploy-pages`). Depo kökü artefakt
  olarak yüklenir, `.nojekyll` sayesinde Jekyll işleme girmez.
  *Neden legacy değil:* `main` / kök dizinden yapılan legacy build, proje eklendikten
  sonra "Page build failed" ile düşüyordu (hata detayı vermiyor). Actions yayını hem
  loglanabilir hem de GitHub'ın önerdiği güncel yol.
- **Eşzamanlılık:** `concurrency: daily-trending` + `cancel-in-progress: false` →
  üst üste çalışma olmaz, sıradaki çalışma iptal edilmez.
- **Commit:** yalnızca `git add trending/`. Değişiklik yoksa
  `git diff --cached --quiet` ile commit atlanır.
- `summarize.py` adımı `continue-on-error: true`: LLM tarafındaki bir sorun site
  güncellemesini engellemez.

> ⚠️ `schedule` yalnızca **varsayılan dalda** (main) çalışır. Workflow dosyası merge
> edilmeden cron devreye girmez.

### İki workflow'un iş bölümü

| Workflow | Tetikleme | İş |
| --- | --- | --- |
| `daily.yml` | cron + manuel | Veriyi çeker, siteyi üretir, `trending/` commit eder **ve yayınlar** |
| `pages.yml` | `main`e push + manuel | Sadece yayınlar (elle veya normal push sonrası) |

Kritik ayrıntı: `GITHUB_TOKEN` ile atılan push'lar **başka workflow'ları tetiklemez**
(GitHub sonsuz döngüyü engeller). Bu yüzden `daily.yml` yayını kendi içinde yapar;
`pages.yml` yalnızca insan push'ları ve elle tetikleme için vardır.

---

## 8. GitHub Pages ayarı

Sayfa **GitHub Actions** ile yayınlanır (tek seferlik ayar):

1. **Settings → Pages**
2. **Source:** `GitHub Actions` (Branch değil)
3. `pages.yml` veya `daily.yml` çalıştığında site yayınlanır.

Komut satırından aynı ayar:

```bash
gh api -X PUT repos/{sahip}/{repo}/pages -f build_type=workflow
```

Adresler:

- Ana sayfa: `https://turcoleaks.github.io/TurcoLeaks/`
- Trend sitesi: `https://turcoleaks.github.io/TurcoLeaks/trending/`

Yayın artefaktı depo köküdür; bu yüzden mevcut ana sayfa ve `tracekit/` de aynı adreste
çalışmaya devam eder. Site `.nojekyll` içerdiği için Jekyll işleme girmez.

---

## 9. Hata yönetimi ve sınırlar

- **Ağ hataları:** 3 deneme, üstel bekleme (1s → 2s → 4s).
- **Rate limit (403/429):** `Retry-After` veya `X-RateLimit-Reset`e göre beklenir
  (azami 70 sn), sonra tekrar denenir.
- **Tek repo hatası:** README alınamazsa ilgili repo boş README ile devam eder; tüm
  çalışma durmaz.
- **Boş sonuç:** Hiç repo dönmezse `fetch_trending.py` 1 koduyla çıkar ve mevcut veri
  korunur (site boşalmaz).
- **Anonim mod:** `GITHUB_TOKEN` yoksa uyarı verilir; Search API dakikada 10 istek
  sınırına düşer, bu yüzden 10'dan fazla repo için token önerilir.
- **İstek bütçesi:** repo başına 1 README + 4 metadata çağrısı ≈ 5 istek. 25 repo için
  ~125 istek; kimlik doğrulamalı çekirdek limit (saatte 5.000) fazlasıyla yeterli.
- **Sezgisel çıkarım:** kurulum komutu, özellik listesi ve kategori kural tabanlıdır;
  README dili/şablonu değişince boş veya yanıltıcı olabilir. Kurulum komutu bulunamazsa
  ilgili alan gizlenir (kart bozulmaz).
- **İçerik filtresi:** Ad, açıklama ve topic'lerde `BLOCKED_KEYWORDS` listesindeki
  kelimeler geçen repolar (yetişkin içerik, kumar, korsan yazılım, keylogger, DRM
  kırma, "jailbreak"/prompt-bypass repoları) listeye alınmaz. Liste `config.py` içinde
  tek yerde durur ve düzenlenebilir.
- **Filtrenin sınırı:** Kelime filtresi kusursuz değildir; farklı dilde yazılmış ya da
  kelimeyi hiç kullanmayan bir repo gözden kaçabilir. Bu yüzden `BLOCKED_REPOS` ile
  tam ad üzerinden elle eleme yapılabilir ve sayfa "listeleme = onay" anlamına gelmez.
- **Yıldız şişirme:** `created:>7 gün` sorgusu, yıldızı yapay olarak şişirilmiş genç
  repoları da getirebilir. Daha sıkı bir eşik için `MIN_STARS` yükseltilebilir.
- **Türetilmiş metrikler:** "bugün kazanılan yıldız" ve "tekrar eden repolar" resmî
  GitHub verisi değil, günlük arşiv farkından hesaplanır. Arşiv yoksa bu alanlar boş
  kalır — ilk günlerde normaldir.

---

## 10. Test verisi

`trending/data/sample.json` tamamen **uydurma** repolardan oluşan bir fixture'dır
(`"sample": true`). `build_site.py --sample` ile kullanıldığında sayfada "örnek veri"
uyarı bandı çıkar ve arşive yazılmaz. İlk gerçek workflow çalışması bu bandı kaldırır.
