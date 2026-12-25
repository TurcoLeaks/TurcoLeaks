"""data.json + statik HTML üretir.

Girdi : trending/data/.tmp/repos.json (fetch_trending.py + summarize.py çıktısı)
Çıktı : trending/data/latest.json
        trending/data/archive/YYYY-MM-DD.json
        trending/index.html

Kullanım:
    python scripts/build_site.py                                   # gerçek veri
    python scripts/build_site.py --input trending/data/sample.json --out /tmp/site
"""

from __future__ import annotations

import argparse
import html
import json
import logging
import sys
from datetime import date, datetime, timezone
from pathlib import Path
from string import Template
from typing import Any

import classify
import config

log = logging.getLogger("build")

# Yaygın diller için nokta renkleri (GitHub linguist renklerinden seçki)
LANG_COLORS = {
    "Python": "#3572A5",
    "JavaScript": "#f1e05a",
    "TypeScript": "#3178c6",
    "Rust": "#dea584",
    "Go": "#00ADD8",
    "C": "#555555",
    "C++": "#f34b7d",
    "C#": "#178600",
    "Java": "#b07219",
    "Kotlin": "#A97BFF",
    "Swift": "#F05138",
    "Ruby": "#701516",
    "PHP": "#4F5D95",
    "Shell": "#89e051",
    "HTML": "#e34c26",
    "CSS": "#563d7c",
    "Vue": "#41b883",
    "Svelte": "#ff3e00",
    "Zig": "#ec915c",
    "Lua": "#000080",
    "Dart": "#00B4AB",
    "Jupyter Notebook": "#DA5B0B",
}
DEFAULT_LANG_COLOR = "#8b949e"

MAX_FEATURES_INLINE = 3


TEMPLATE = Template(
    """<!doctype html>
<html lang="tr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark light">
<meta name="description" content="$subtitle">
<title>$title — Türkçe özetli GitHub trendleri</title>
<link rel="stylesheet" href="style.css">
</head>
<body>
$banner
<header class="site-head">
  <div class="wrap">
    <p class="eyebrow">Günlük otomatik tarama</p>
    <h1>$title <span>TR</span></h1>
    <p class="sub">$subtitle</p>
    <ul class="facts">
      <li><strong>$repo_count</strong> repo</li>
      <li><strong>$total_stars</strong> toplam yıldız</li>
      <li><strong>$category_count</strong> kategori</li>
      <li><strong>$generated_at</strong> güncelleme</li>
      <li>$summary_note</li>
    </ul>
  </div>
</header>
<main class="wrap">
  <section class="controls" aria-label="Arama ve filtreler">
    <label class="sr-only" for="q">Repo ara</label>
    <input id="q" type="search" placeholder="Repo adı, kategori, kurulum komutu veya özellik ara…" autocomplete="off" spellcheck="false">
    <div id="cats" class="chips" role="group" aria-label="Kategori filtresi"></div>
    <div class="filterbar">
      <label class="switch">
        <input type="checkbox" id="rising">
        <span>Bugün yıldız kazananlar</span>
      </label>
      <p class="count" id="count" aria-live="polite">$repo_count repo gösteriliyor</p>
    </div>
  </section>

  <section class="list" id="list">
$cards
  </section>
  <p class="empty" id="empty" hidden>Bu filtreye uyan repo bulunamadı.</p>

  <section class="repeats">
    <h2>Haftanın tekrar edenleri</h2>
    <p class="hint">Son $archive_window günün arşivinde birden fazla kez listelenen repolar.</p>
    $repeats
  </section>

  <footer class="site-foot">
    <p>Kaynak: GitHub REST API · Sorgu: <code>$query</code></p>
    <p>Kurulum komutları, özellik listeleri ve "kimin işine yarar" etiketleri README'den ve
    repo metadatasından <strong>otomatik</strong> çıkarılır; çalıştırmadan önce repoyu kendin kontrol et.</p>
    <p>Yıldız artışı ve tekrar listesi günlük arşivle karşılaştırılarak türetilir; resmî GitHub metriği değildir.</p>
    <p><a href="data/latest.json">data/latest.json</a> · arşiv: <a href="data/archive/">data/archive/</a></p>
  </footer>
</main>
<script src="app.js"></script>
</body>
</html>
"""
)


# ---------------------------------------------------------------------------
# Biçimlendirme yardımcıları
# ---------------------------------------------------------------------------
def esc(value: Any) -> str:
    """HTML kaçışı."""
    return html.escape(str(value or ""), quote=True)


def fmt_int(value: Any) -> str:
    """12345 → 12.345 (Türkçe ayraç)."""
    try:
        return f"{int(value):,}".replace(",", ".")
    except (TypeError, ValueError):
        return "0"


def human_size(kb: Any) -> str:
    """Kilobaytı okunur boyuta çevirir (1.4 MB gibi)."""
    try:
        size = float(kb or 0)
    except (TypeError, ValueError):
        return ""
    if size <= 0:
        return ""
    if size < 1024:
        return f"{int(size)} KB"
    megabytes = size / 1024
    if megabytes < 1024:
        return f"{megabytes:.1f} MB".replace(".", ",")
    return f"{megabytes / 1024:.1f} GB".replace(".", ",")


def relative_time(iso_timestamp: str, now: datetime) -> str:
    """ISO zaman damgasını '3 saat önce' biçimine çevirir."""
    if not iso_timestamp:
        return ""
    try:
        moment = datetime.fromisoformat(iso_timestamp.replace("Z", "+00:00"))
    except ValueError:
        return ""
    delta_seconds = (now - moment).total_seconds()
    if delta_seconds < 0:
        return "az önce"
    if delta_seconds < 3600:
        minutes = max(1, int(delta_seconds // 60))
        return f"{minutes} dk önce"
    if delta_seconds < 86400:
        return f"{int(delta_seconds // 3600)} saat önce"
    days = int(delta_seconds // 86400)
    if days < 7:
        return f"{days} gün önce"
    if days < 30:
        return f"{days // 7} hafta önce"
    if days < 365:
        return f"{days // 30} ay önce"
    return f"{days // 365} yıl önce"


# ---------------------------------------------------------------------------
# Veri hazırlığı
# ---------------------------------------------------------------------------
def load_payload(path: Path) -> dict[str, Any]:
    with path.open(encoding="utf-8") as handle:
        return json.load(handle)


def sort_by_stars(repos: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return sorted(repos, key=lambda repo: repo.get("stars", 0), reverse=True)


def read_archive(archive_dir: Path, today: date, window_days: int) -> list[dict[str, Any]]:
    """Bugünden önceki en fazla `window_days` günlük arşivi okur (yeniden eskiye)."""
    if not archive_dir.is_dir():
        return []
    entries: list[dict[str, Any]] = []
    for file_path in sorted(archive_dir.glob("*.json"), reverse=True):
        try:
            entry_date = date.fromisoformat(file_path.stem)
        except ValueError:
            continue
        if entry_date >= today or (today - entry_date).days > window_days:
            continue
        try:
            entries.append(json.loads(file_path.read_text(encoding="utf-8")))
        except (OSError, ValueError) as exc:
            log.warning("Arşiv okunamadı (%s): %s", file_path.name, exc)
    return entries


def apply_star_deltas(repos: list[dict[str, Any]], archives: list[dict[str, Any]]) -> None:
    """Önceki arşive göre yıldız artışını hesaplar (türetilmiş veri)."""
    if not archives:
        return
    previous = {repo.get("full_name"): repo.get("stars", 0)
                for repo in (archives[0].get("repos") or [])}
    for repo in repos:
        old = previous.get(repo.get("full_name"))
        repo["stars_delta"] = max(0, repo.get("stars", 0) - old) if old is not None else None


def collect_repeats(archives: list[dict[str, Any]], limit: int) -> list[dict[str, Any]]:
    """Arşivlerde birden fazla gün görünen repoları döndürür."""
    seen: dict[str, dict[str, Any]] = {}
    days = len(archives)
    for entry in archives:
        for repo in entry.get("repos") or []:
            name = repo.get("full_name")
            if not name:
                continue
            record = seen.setdefault(
                name,
                {
                    "full_name": name,
                    "html_url": repo.get("html_url", ""),
                    "language": repo.get("language", ""),
                    "stars": repo.get("stars", 0),
                    "days_seen": 0,
                },
            )
            record["days_seen"] += 1
            record["stars"] = max(record["stars"], repo.get("stars", 0))
    repeats = [record for record in seen.values() if record["days_seen"] >= 2]
    repeats.sort(key=lambda item: (item["days_seen"], item["stars"]), reverse=True)
    for record in repeats:
        record["of_days"] = days
    return repeats[:limit]


# ---------------------------------------------------------------------------
# HTML parçaları
# ---------------------------------------------------------------------------
def render_stats_row(repo: dict[str, Any], now: datetime) -> str:
    """Yıldız dışındaki sayısal künye: katkıcı, commit, issue, boyut, lisans."""
    chips: list[str] = []

    if repo.get("contributors"):
        chips.append(f'<span title="Katkıcı sayısı">👥 {fmt_int(repo["contributors"])} katkıcı</span>')
    if repo.get("commits"):
        chips.append(f'<span title="Commit sayısı">⎇ {fmt_int(repo["commits"])} commit</span>')
    if repo.get("forks"):
        chips.append(f'<span title="Fork sayısı">⑂ {fmt_int(repo["forks"])} fork</span>')
    if repo.get("open_issues") is not None:
        chips.append(f'<span title="Açık issue + PR">◻ {fmt_int(repo["open_issues"])} açık issue</span>')
    size = human_size(repo.get("size_kb"))
    if size:
        chips.append(f'<span title="Depo boyutu">⛁ {size}</span>')
    license_name = repo.get("license") or ""
    if license_name and license_name not in ("NOASSERTION", "NONE"):
        chips.append(f'<span title="Lisans">⚖ {esc(license_name)}</span>')
    updated = relative_time(repo.get("pushed_at", ""), now)
    if updated:
        chips.append(f'<span title="Son push">⟳ {esc(updated)}</span>')

    if not chips:
        return ""
    return '<p class="kv">' + "".join(chips) + "</p>"


def render_install(repo: dict[str, Any]) -> str:
    """README'den çıkarılan kurulum komutu + kopyala düğmesi."""
    command = (repo.get("install") or "").strip()
    if not command:
        return ""
    return (
        '<div class="install">'
        '<div class="install-head"><span>Kurulum / hızlı başlangıç</span>'
        f'<button type="button" class="copy" data-copy="{esc(command)}">Kopyala</button></div>'
        f"<pre><code>{esc(command)}</code></pre>"
        "</div>"
    )


def render_features(features: list[str], inline_limit: int) -> tuple[str, list[str]]:
    """Satır içi gösterilecek maddeler + detay bölümüne kalanlar."""
    items = [item for item in features if item]
    inline, rest = items[:inline_limit], items[inline_limit:]
    if not inline:
        return "", []
    rows = "".join(f"<li>{esc(item)}</li>" for item in inline)
    return f'<ul class="features">{rows}</ul>', rest


def render_links(repo: dict[str, Any]) -> str:
    """Detay bölümündeki bağlantı listesi."""
    links: list[tuple[str, str]] = [(repo.get("html_url") or "", "GitHub deposu")]
    if repo.get("homepage"):
        links.append((repo["homepage"], "Proje sitesi / demo"))
    release = repo.get("release") or {}
    if release.get("url") and release.get("tag"):
        links.append((release["url"], f'Son sürüm {release["tag"]}'))
    if repo.get("html_url"):
        links.append((f'{repo["html_url"]}/issues', "Açık issue'lar"))
    rows = "".join(
        f'<li><a href="{esc(url)}" target="_blank" rel="noopener noreferrer">{esc(label)} ↗</a></li>'
        for url, label in links
        if url
    )
    return f'<ul class="links">{rows}</ul>' if rows else ""


def render_details(repo: dict[str, Any], extra_features: list[str], category: dict[str, str]) -> str:
    """Katlanabilir 'Detaylar' bölümü: README özeti, kalan özellikler, bağlantılar."""
    blocks: list[str] = []

    if extra_features:
        rows = "".join(f"<li>{esc(item)}</li>" for item in extra_features)
        blocks.append(f'<ul class="features extra">{rows}</ul>')
    if repo.get("blurb"):
        blocks.append(f'<p class="blurb"><span>README’den:</span> {esc(repo["blurb"])}</p>')
    requirements = repo.get("requirements") or []
    if requirements:
        chips = "".join(f"<li>{esc(item)}</li>" for item in requirements)
        blocks.append(f'<p class="reqs"><span>Gereksinimler:</span></p><ul class="req-chips">{chips}</ul>')
    links = render_links(repo)
    if links:
        blocks.append(links)

    return (
        '<details class="more">'
        f'<summary><span aria-hidden="true">＋</span> Detaylar, gereksinimler ve bağlantılar</summary>'
        f'<div class="more-body">{"".join(blocks)}</div>'
        "</details>"
    )


def render_card(repo: dict[str, Any], rank: int, now: datetime) -> str:
    full_name = repo.get("full_name", "")
    owner, _, short_name = full_name.partition("/")
    name_html = (
        f"{esc(owner)}/<strong>{esc(short_name)}</strong>" if short_name else f"<strong>{esc(full_name)}</strong>"
    )

    category = classify.categorize(repo)
    language = repo.get("language") or ""
    color = LANG_COLORS.get(language, DEFAULT_LANG_COLOR)

    meta_parts = [f'<span class="cat">{category["emoji"]} {esc(category["label"])}</span>']
    if language:
        meta_parts.append(f'<span class="lang"><i style="background:{color}"></i>{esc(language)}</span>')
    meta_parts.append(f'<span class="stars">★ {fmt_int(repo.get("stars"))}</span>')
    delta = repo.get("stars_delta")
    if delta:
        meta_parts.append(f'<span class="delta">+{fmt_int(delta)} bugün</span>')

    # Türkçe özet varsa ana metin o olur, yoksa GitHub açıklaması
    summary = (repo.get("summary_tr") or "").strip()
    description = (repo.get("description") or "").strip()
    from_llm = bool(summary) and repo.get("summary_source") == "llm"
    main_text = summary or description or "Bu repo için açıklama girilmemiş."
    original_html = (
        f'<p class="orig"><span>Orijinal açıklama:</span> {esc(description)}</p>'
        if from_llm and description
        else ""
    )

    features_html, extra_features = render_features(repo.get("features") or [], MAX_FEATURES_INLINE)
    topics = repo.get("topics") or []
    topics_html = (
        '<ul class="topics">' + "".join(f"<li>{esc(topic)}</li>" for topic in topics[:8]) + "</ul>"
        if topics
        else ""
    )

    parts: list[str] = [
        full_name,
        language,
        category["label"],
        category["audience"],
        main_text,
    ]
    if description and description != main_text:
        parts.append(description)
    parts += [
        repo.get("install") or "",
        " ".join(repo.get("features") or []),
        repo.get("blurb") or "",
        " ".join(topics),
    ]
    search_blob = " ".join(part for part in parts if part).lower()

    return f"""    <article class="card" data-cat="{esc(category['key'])}" data-cat-label="{esc(category['label'])}" data-lang="{esc(language or 'Diğer')}" data-delta="{int(delta or 0)}" data-search="{esc(search_blob)}">
      <div class="card-head">
        <span class="rank">{rank:02d}</span>
        <div class="titles">
          <a class="repo" href="{esc(repo.get('html_url'))}" target="_blank" rel="noopener noreferrer">{name_html}</a>
          <p class="meta">{' '.join(meta_parts)}</p>
        </div>
      </div>
      <p class="summary{' muted' if not from_llm else ''}">{esc(main_text)}</p>
      {original_html}
      <p class="audience"><span aria-hidden="true">🎯</span> Kimin işine yarar: {esc(category["audience"])}</p>
      {render_stats_row(repo, now)}
      {render_install(repo)}
      {features_html}
      {render_details(repo, extra_features, category)}
      {topics_html}
    </article>"""


def render_repeats(repeats: list[dict[str, Any]]) -> str:
    if not repeats:
        return (
            '<p class="empty">Arşiv henüz yetersiz. Birkaç günlük veri birikince '
            "burada tekrar eden repolar listelenecek.</p>"
        )
    items = []
    for record in repeats:
        badge = f'{record["days_seen"]}/{record["of_days"]} gün'
        items.append(
            f'<li><a href="{esc(record["html_url"])}" target="_blank" rel="noopener noreferrer">'
            f'{esc(record["full_name"])}</a> <span class="badge">{esc(badge)}</span></li>'
        )
    return '<ol class="repeat-list">' + "".join(items) + "</ol>"


# ---------------------------------------------------------------------------
# Site kurulumu
# ---------------------------------------------------------------------------
def build_site(
    payload: dict[str, Any],
    out_dir: Path,
    today: date,
    write_archive: bool,
    force_sample: bool = False,
) -> dict[str, Any]:
    """HTML + JSON çıktılarını üretir ve özet bir rapor döndürür."""
    repos = sort_by_stars(payload.get("repos") or [])
    if not repos:
        raise ValueError("Girdi dosyasında repo yok.")

    data_dir = out_dir / "data"
    archive_dir = data_dir / "archive"
    archives = read_archive(archive_dir, today, config.ARCHIVE_WINDOW_DAYS)
    apply_star_deltas(repos, archives)
    repeats = collect_repeats(archives, config.REPEAT_LIMIT)

    is_sample = force_sample or bool(payload.get("sample"))
    languages: dict[str, int] = {}
    categories: dict[str, int] = {}
    for repo in repos:
        languages[repo.get("language") or "Diğer"] = languages.get(repo.get("language") or "Diğer", 0) + 1
        label = classify.categorize(repo)["label"]
        categories[label] = categories.get(label, 0) + 1

    total_stars = sum(int(repo.get("stars") or 0) for repo in repos)
    llm_info = payload.get("llm") or {"enabled": False}
    summarised = sum(1 for repo in repos if repo.get("summary_source") == "llm")
    summary_note = (
        f'<strong>{summarised}</strong> Türkçe özet'
        if llm_info.get("enabled")
        else "Türkçe özet kapalı (LLM anahtarı yok)"
    )

    generated_at = payload.get("generated_at") or datetime.now(timezone.utc).isoformat()
    try:
        now = datetime.fromisoformat(generated_at.replace("Z", "+00:00"))
    except ValueError:
        now = datetime.now(timezone.utc)
    generated_display = now.strftime("%d.%m.%Y %H:%M UTC")

    banner = ""
    if is_sample:
        banner = (
            '<div class="banner">Örnek veri: bu sayfa gerçek tarama yapılmadan üretildi. '
            "Workflow ilk kez çalıştığında gerçek repolarla değişecek.</div>"
        )

    query = (payload.get("query") or {}).get("q", "—")

    cards = "\n".join(render_card(repo, index, now) for index, repo in enumerate(repos, start=1))
    page = TEMPLATE.substitute(
        title=esc(config.SITE_TITLE),
        subtitle=esc(config.SITE_SUBTITLE),
        banner=banner,
        repo_count=len(repos),
        total_stars=fmt_int(total_stars),
        category_count=len(categories),
        generated_at=esc(generated_display),
        summary_note=summary_note,
        archive_window=config.ARCHIVE_WINDOW_DAYS,
        query=esc(query),
        cards=cards,
        repeats=render_repeats(repeats),
    )

    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "index.html").write_text(page, encoding="utf-8")
    for asset in ("style.css", "app.js"):
        if not (out_dir / asset).is_file():
            log.warning("%s bulunamadı, sayfa stilsiz görünecek (sadece test çıktısıysa normal).", asset)

    latest = {
        "generated_at": generated_at,
        "date": today.isoformat(),
        "sample": is_sample,
        "query": payload.get("query") or {},
        "llm": llm_info,
        "stats": {
            "repo_count": len(repos),
            "total_stars": total_stars,
            "languages": languages,
            "categories": categories,
        },
        "repos": [
            {key: value for key, value in repo.items() if key != "readme"}
            for repo in repos
        ],
        "repeats": repeats,
    }
    data_dir.mkdir(parents=True, exist_ok=True)
    (data_dir / "latest.json").write_text(
        json.dumps(latest, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    if write_archive and not is_sample:
        archive_dir.mkdir(parents=True, exist_ok=True)
        archive_payload = {
            "date": today.isoformat(),
            "generated_at": generated_at,
            "repos": [
                {
                    "full_name": repo.get("full_name"),
                    "html_url": repo.get("html_url"),
                    "language": repo.get("language"),
                    "stars": repo.get("stars"),
                }
                for repo in repos
            ],
        }
        (archive_dir / f"{today.isoformat()}.json").write_text(
            json.dumps(archive_payload, ensure_ascii=False, indent=2), encoding="utf-8"
        )

    return {
        "repos": len(repos),
        "repeats": len(repeats),
        "categories": categories,
        "sample": is_sample,
        "archive_written": bool(write_archive and not is_sample),
        "out_dir": str(out_dir),
    }


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Statik trend sitesini üretir.")
    parser.add_argument("--input", default=str(config.REPOS_WORK_FILE))
    parser.add_argument("--out", default=str(config.TRENDING_DIR))
    parser.add_argument("--date", default="", help="YYYY-MM-DD (varsayılan: bugün / veri tarihi)")
    parser.add_argument("--sample", action="store_true", help="Veriyi örnek olarak işaretle, arşive yazma.")
    parser.add_argument("--no-archive", action="store_true", help="Arşiv dosyası yazma.")
    return parser.parse_args(argv)


def resolve_date(raw: str, payload: dict[str, Any]) -> date:
    if raw:
        return date.fromisoformat(raw)
    payload_date = payload.get("date")
    if payload_date:
        try:
            return date.fromisoformat(payload_date)
        except ValueError:
            pass
    return datetime.now(timezone.utc).date()


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    args = parse_args(argv)

    input_path = Path(args.input)
    if not input_path.is_file():
        log.error("Girdi bulunamadı: %s (önce fetch_trending.py çalıştırın)", input_path)
        return 1

    payload = load_payload(input_path)
    today = resolve_date(args.date, payload)
    try:
        report = build_site(
            payload,
            Path(args.out),
            today,
            write_archive=not args.no_archive,
            force_sample=args.sample,
        )
    except ValueError as exc:
        log.error("%s", exc)
        return 1

    log.info(
        "Site üretildi → %s (%s repo, %s tekrar, kategoriler: %s, arşiv: %s)",
        report["out_dir"],
        report["repos"],
        report["repeats"],
        ", ".join(f"{k}={v}" for k, v in sorted(report["categories"].items())),
        "yazıldı" if report["archive_written"] else "atlandı",
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
