"""GitHub Search API'sinden son N günün öne çıkan repolarını çeker.

Kullanım:
    python scripts/fetch_trending.py                 # varsayılan ayarlar
    python scripts/fetch_trending.py --max-repos 5   # hızlı deneme
    python scripts/fetch_trending.py --output /tmp/x.json

Çıktı: trending/data/.tmp/repos.json (repo listesi + sorgu meta bilgisi)
"""

from __future__ import annotations

import argparse
import base64
import json
import logging
import os
import re
import sys
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import requests

import config
import readme_parse

log = logging.getLogger("fetch")


class GitHubError(RuntimeError):
    """GitHub API'den kurtarılamayan bir hata döndüğünde fırlatılır."""


# ---------------------------------------------------------------------------
# Sorgu kurulumu
# ---------------------------------------------------------------------------
def build_query(today: date, days: int, min_stars: int, language: str) -> str:
    """Search API için sorgu metnini üretir."""
    since = today - timedelta(days=days)
    query = f"created:>{since.isoformat()} stars:>{min_stars}"
    if language:
        query += f" language:{language}"
    return query


def create_session(token: str | None) -> requests.Session:
    """Ortak başlıklarla bir requests oturumu oluşturur."""
    session = requests.Session()
    session.headers.update(
        {
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": config.USER_AGENT,
        }
    )
    if token:
        session.headers["Authorization"] = f"Bearer {token}"
    return session


# ---------------------------------------------------------------------------
# Ağ katmanı: retry + rate limit
# ---------------------------------------------------------------------------
def _rate_limit_wait(response: requests.Response) -> float:
    """403/429 yanıtı için beklenecek süreyi hesaplar."""
    retry_after = response.headers.get("Retry-After")
    if retry_after and retry_after.isdigit():
        return min(float(retry_after), config.MAX_RATE_LIMIT_WAIT)
    reset = response.headers.get("X-RateLimit-Reset")
    if reset and reset.isdigit():
        delta = float(reset) - time.time()
        return max(1.0, min(delta, config.MAX_RATE_LIMIT_WAIT))
    # Search API ikincil limitleri için makul bir bekleme
    return min(10.0, config.MAX_RATE_LIMIT_WAIT)


def github_get_response(
    session: requests.Session,
    url: str,
    params: dict[str, Any] | None = None,
) -> requests.Response:
    """GET isteği atar; ağ hatalarında üstel beklemeyle yeniden dener.

    Sayfalama başlıklarına (Link) ihtiyaç duyan sayaçlar için yanıtın
    kendisini döndürür.
    """
    last_error = ""
    for attempt in range(1, config.RETRY_ATTEMPTS + 1):
        try:
            response = session.get(url, params=params, timeout=config.HTTP_TIMEOUT)
        except requests.RequestException as exc:
            last_error = str(exc)
            wait = config.RETRY_BASE_DELAY * (2 ** (attempt - 1))
            log.warning("Ağ hatası (%s/%s): %s — %.0fs sonra tekrar",
                        attempt, config.RETRY_ATTEMPTS, last_error, wait)
            time.sleep(wait)
            continue

        if response.status_code == 200:
            return response

        if response.status_code in (403, 429) and attempt < config.RETRY_ATTEMPTS:
            wait = _rate_limit_wait(response)
            log.warning("Rate limit (%s). %.0f saniye bekleniyor.", response.status_code, wait)
            time.sleep(wait)
            last_error = f"HTTP {response.status_code}"
            continue

        if 500 <= response.status_code < 600 and attempt < config.RETRY_ATTEMPTS:
            wait = config.RETRY_BASE_DELAY * (2 ** (attempt - 1))
            log.warning("Sunucu hatası %s — %.0fs sonra tekrar", response.status_code, wait)
            time.sleep(wait)
            last_error = f"HTTP {response.status_code}"
            continue

        raise GitHubError(f"{url} → HTTP {response.status_code}: {response.text[:200]}")

    raise GitHubError(f"{url} → {config.RETRY_ATTEMPTS} denemede başarısız: {last_error}")


def github_get(
    session: requests.Session,
    url: str,
    params: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """JSON döndüren sarmalayıcı."""
    return github_get_response(session, url, params).json()


def count_from_pagination(response: requests.Response) -> int | None:
    """Link başlığındaki rel="last" sayfasından toplam kayıt sayısını çıkarır."""
    link = response.headers.get("Link") or ""
    if not link:
        try:
            data = response.json()
        except ValueError:
            return None
        return len(data) if isinstance(data, list) else None

    last_page = None
    for part in link.split(","):
        if 'rel="last"' in part:
            match = re.search(r"[?&]page=(\d+)", part)
            if match:
                last_page = int(match.group(1))
    if last_page is None:
        return None

    per_page = 1
    match = re.search(r"[?&]per_page=(\d+)", response.url)
    if match:
        per_page = int(match.group(1))
    return (last_page - 1) * per_page + 1


# ---------------------------------------------------------------------------
# Veri toplama
# ---------------------------------------------------------------------------
def search_repos(session: requests.Session, query: str, per_page: int) -> list[dict[str, Any]]:
    """Search API'den repo listesini çeker."""
    data = github_get(
        session,
        f"{config.GITHUB_API}/search/repositories",
        params={"q": query, "sort": "stars", "order": "desc", "per_page": per_page},
    )
    items = data.get("items") or []
    log.info("Search API: %s sonuç bulundu (toplam %s).", len(items), data.get("total_count"))
    return items


def decode_readme(payload: dict[str, Any]) -> str:
    """README içeriğini base64'ten çözüp ilk N karaktere indirger."""
    content = payload.get("content") or ""
    encoding = payload.get("encoding") or "base64"
    try:
        if encoding == "base64":
            raw = base64.b64decode(content.replace("\n", ""))
            text = raw.decode("utf-8", errors="replace")
        else:
            text = content
    except (ValueError, TypeError) as exc:
        log.debug("README çözülemedi: %s", exc)
        return ""
    return text[: config.README_MAX_CHARS]


def fetch_readme(session: requests.Session, full_name: str) -> str:
    """Tek bir repo için README metnini getirir; hata durumunda boş döner."""
    try:
        payload = github_get(session, f"{config.GITHUB_API}/repos/{full_name}/readme")
    except GitHubError as exc:
        log.info("README alınamadı (%s): %s", full_name, exc)
        return ""
    return decode_readme(payload)


def fetch_repo_meta(session: requests.Session, full_name: str) -> dict[str, Any]:
    """Repo detayı: izleyici, boyut, varsayılan dal, açık issue sayısı."""
    return github_get(session, f"{config.GITHUB_API}/repos/{full_name}")


def fetch_latest_release(session: requests.Session, full_name: str) -> dict[str, Any] | None:
    """Son sürüm bilgisi; sürüm yoksa None."""
    try:
        return github_get(session, f"{config.GITHUB_API}/repos/{full_name}/releases/latest")
    except GitHubError:
        return None


def fetch_commit_count(session: requests.Session, full_name: str, branch: str) -> int | None:
    """Commit sayısını sayfalama başlığından hesaplar."""
    try:
        response = github_get_response(
            session,
            f"{config.GITHUB_API}/repos/{full_name}/commits",
            params={"per_page": 1, "sha": branch or "HEAD"},
        )
    except GitHubError:
        return None
    return count_from_pagination(response)


def fetch_contributor_count(session: requests.Session, full_name: str) -> int | None:
    """Katkıcı sayısını sayfalama başlığından hesaplar."""
    try:
        response = github_get_response(
            session,
            f"{config.GITHUB_API}/repos/{full_name}/contributors",
            params={"per_page": 1, "anon": 1},
        )
    except GitHubError:
        return None
    return count_from_pagination(response)


def enrich_repo(session: requests.Session, item: dict[str, Any]) -> dict[str, Any]:
    """Kart için ek verileri toplar. Her çağrı kendi hatasını yutar."""
    full_name = item.get("full_name", "")
    branch = item.get("default_branch") or ""

    meta: dict[str, Any] = {}
    try:
        meta = fetch_repo_meta(session, full_name)
    except GitHubError as exc:
        log.info("Repo detayı alınamadı (%s): %s", full_name, exc)

    release = fetch_latest_release(session, full_name)
    branch = branch or meta.get("default_branch", "")

    contributors = fetch_contributor_count(session, full_name)
    commits = fetch_commit_count(session, full_name, branch)

    return {
        "watchers": meta.get("subscribers_count") or item.get("watchers_count") or 0,
        "open_issues": meta.get("open_issues_count", item.get("open_issues_count") or 0),
        "size_kb": meta.get("size", item.get("size") or 0),
        "default_branch": branch,
        "topics": meta.get("topics") or item.get("topics") or [],
        "license": ((meta.get("license") or {}).get("spdx_id")
                    or (item.get("license") or {}).get("spdx_id") or ""),
        "homepage": meta.get("homepage") or item.get("homepage") or "",
        "contributors": contributors,
        "commits": commits,
        "release": {
            "tag": release.get("tag_name"),
            "url": release.get("html_url"),
            "published_at": release.get("published_at"),
        } if release else None,
    }


def normalize_repo(item: dict[str, Any], readme: str, extra: dict[str, Any] | None = None) -> dict[str, Any]:
    """API yanıtını sitede kullanacağımız sade şemaya dönüştürür."""
    license_info = item.get("license") or {}
    owner = (item.get("owner") or {}).get("login", "")
    extra = extra or {}
    readme_fields = readme_parse.parse_readme(readme)
    return {
        "full_name": item.get("full_name", ""),
        "name": item.get("name", ""),
        "owner": owner,
        "html_url": item.get("html_url", ""),
        "description": (item.get("description") or "").strip(),
        "language": item.get("language") or "",
        "stars": int(item.get("stargazers_count") or 0),
        "forks": int(item.get("forks_count") or 0),
        "topics": extra.get("topics") or item.get("topics") or [],
        "license": extra.get("license") or license_info.get("spdx_id") or "",
        "created_at": item.get("created_at") or "",
        "pushed_at": item.get("pushed_at") or "",
        "homepage": extra.get("homepage") or item.get("homepage") or "",
        # --- zenginleştirilmiş alanlar ---
        "watchers": int(extra.get("watchers") or 0),
        "open_issues": int(extra.get("open_issues") or 0),
        "size_kb": int(extra.get("size_kb") or 0),
        "contributors": extra.get("contributors"),
        "commits": extra.get("commits"),
        "release": extra.get("release"),
        # --- README'den çıkarılanlar (LLM'siz) ---
        "blurb": readme_fields.get("blurb", ""),
        "install": readme_fields.get("install", ""),
        "features": readme_fields.get("features", []),
        "requirements": readme_fields.get("requirements", []),
        "readme": readme,
        "summary_tr": "",
        "summary_source": "pending",
    }


BLOCKED_PATTERN = re.compile(
    r"\b(" + "|".join(re.escape(word) for word in config.BLOCKED_KEYWORDS) + r")\b",
    re.IGNORECASE,
)


def skip_reason(item: dict[str, Any]) -> str | None:
    """Repo listeye alınmayacaksa sebebini, alınacaksa None döndürür."""
    if config.SKIP_FORKS and item.get("fork"):
        return "fork"
    if config.SKIP_ARCHIVED and item.get("archived"):
        return "arşivlenmiş"
    if (item.get("full_name") or "") in config.BLOCKED_REPOS:
        return "elle engellendi"
    description = (item.get("description") or "").strip()
    if config.REQUIRE_DESCRIPTION and not description:
        return "açıklama yok"

    haystack = " ".join(
        [
            item.get("full_name") or "",
            description,
            " ".join(item.get("topics") or []),
        ]
    )
    match = BLOCKED_PATTERN.search(haystack)
    if match:
        return f"engelli kelime: {match.group(0)}"
    return None


def collect(
    session: requests.Session,
    query: str,
    max_repos: int,
    per_page: int,
) -> list[dict[str, Any]]:
    """Arama + filtre + README çekme adımlarını yürütür.

    Tek repo hatası tüm işi durdurmaz. Filtreleme kaybını telafi etmek için
    `max_repos * CANDIDATE_FACTOR` aday çekilir.
    """
    candidate_limit = max(max_repos, per_page, max_repos * config.CANDIDATE_FACTOR)
    candidates = search_repos(session, query, candidate_limit)

    selected: list[dict[str, Any]] = []
    for item in candidates:
        if len(selected) >= max_repos:
            break
        reason = skip_reason(item)
        if reason:
            log.info("Atlandı (%s): %s", reason, item.get("full_name"))
            continue
        selected.append(item)

    repos: list[dict[str, Any]] = []
    for index, item in enumerate(selected, start=1):
        full_name = item.get("full_name", "?")
        try:
            readme = fetch_readme(session, full_name)
            extra = enrich_repo(session, item)
            repos.append(normalize_repo(item, readme, extra))
            log.info("[%s/%s] %s", index, len(selected), full_name)
        except Exception as exc:  # noqa: BLE001 — tek repo tüm işi bozmasın
            log.error("[%s/%s] %s işlenemedi: %s", index, len(selected), full_name, exc)
    return repos


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------
def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Trend repoları GitHub Search API'sinden çeker.")
    parser.add_argument("--max-repos", type=int, default=config.MAX_REPOS)
    parser.add_argument("--days", type=int, default=config.DAYS_WINDOW)
    parser.add_argument("--min-stars", type=int, default=config.MIN_STARS)
    parser.add_argument("--language", default=config.LANGUAGE_FILTER)
    parser.add_argument("--output", default=str(config.REPOS_WORK_FILE))
    parser.add_argument("--dry-run", action="store_true", help="Sadece sorguyu yazdır, istek atma.")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    args = parse_args(argv)

    today = datetime.now(timezone.utc).date()
    query = build_query(today, args.days, args.min_stars, args.language)
    log.info("Sorgu: %s", query)

    if args.dry_run:
        print(query)
        return 0

    token = os.getenv("GITHUB_TOKEN", "").strip()
    if not token:
        log.warning(
            "GITHUB_TOKEN tanımlı değil: anonim istek atılacak. "
            "Search API dakikada 10 istekle sınırlı, 403 alabilirsiniz."
        )
    if not token and args.max_repos > 10:
        log.warning("Anonim modda repo sayısını --max-repos 10 ile sınırlamanız önerilir.")

    session = create_session(token)
    try:
        repos = collect(session, query, args.max_repos, config.PER_PAGE)
    except GitHubError as exc:
        log.error("Veri çekilemedi: %s", exc)
        return 1

    if not repos:
        log.error("Hiç repo dönmedi; mevcut veri korunuyor.")
        return 1

    payload = {
        "generated_at": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "date": today.isoformat(),
        "query": {
            "q": query,
            "window_days": args.days,
            "min_stars": args.min_stars,
            "language": args.language,
            "max_repos": args.max_repos,
        },
        "repos": repos,
    }

    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    log.info("%s repo yazıldı → %s", len(repos), output)
    return 0


if __name__ == "__main__":
    sys.exit(main())
