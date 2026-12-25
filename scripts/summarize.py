"""Repo bilgilerinden Türkçe özet üretir (opsiyonel LLM adımı).

Sağlayıcıdan bağımsızdır: `config.LLM_PROVIDER` + `LLM_MODEL` ile seçilir,
istek biçimi "stil" (openai / gemini) üzerinden kurulur.

`LLM_API_KEY` tanımlı değilse hiçbir istek atılmaz, script hata vermeden
0 koduyla çıkar ve site GitHub'daki açıklamalarla yetinir.

Kullanım:
    python scripts/summarize.py
    python scripts/summarize.py --limit 3 --force
"""

from __future__ import annotations

import argparse
import json
import logging
import sys
from pathlib import Path
from typing import Any

import requests

import config

log = logging.getLogger("summarize")

SYSTEM_PROMPT = (
    "Sen Türkçe yazan bir teknik editörsün. GitHub repolarını, teknik bilgisi orta "
    "seviyedeki Türkçe okuyucuya tanıtıyorsun. Abartısız, net ve doğru yazarsın."
)

USER_TEMPLATE = """Repo: {full_name}
GitHub açıklaması: {description}
Ana dil: {language}
Topic'ler: {topics}
Yıldız: {stars}

README (kısaltılmış):
{readme}

Görev: Bu reponun ne işe yaradığını 2-3 cümleyle Türkçe anlat.
Kurallar:
- Yalnızca yukarıdaki bilgiye dayan, olmayan özellik uydurma.
- "Bu repo" ya da "Bu proje" diye başla; reklam tonu kullanma.
- Hangi teknolojiyle yazıldığını ve kimlerin işine yarayacağını belirt.
- En fazla 400 karakter, düz metin, madde işareti veya başlık kullanma.
"""


# ---------------------------------------------------------------------------
# Yardımcılar
# ---------------------------------------------------------------------------
def build_prompt(repo: dict[str, Any]) -> str:
    """Tek bir repo için kullanıcı mesajını üretir."""
    topics = ", ".join(repo.get("topics") or []) or "yok"
    readme = (repo.get("readme") or "").strip() or "(README alınamadı)"
    return USER_TEMPLATE.format(
        full_name=repo.get("full_name", ""),
        description=repo.get("description") or "(açıklama yok)",
        language=repo.get("language") or "belirtilmemiş",
        topics=topics,
        stars=repo.get("stars", 0),
        readme=readme[: config.README_MAX_CHARS],
    )


def load_json(path: Path, default: Any) -> Any:
    """JSON dosyasını güvenli biçimde okur; yoksa/bozuksa varsayılanı döner."""
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def save_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def cache_key(repo: dict[str, Any]) -> str:
    """Önbellek anahtarı: repo + son push tarihi (değişirse yeniden özetlenir)."""
    return f"{repo.get('full_name', '')}@{repo.get('pushed_at', '')}"


# ---------------------------------------------------------------------------
# LLM çağrıları (stil bazlı)
# ---------------------------------------------------------------------------
def call_openai_style(llm: dict[str, Any], prompt: str) -> str:
    """OpenAI uyumlu /chat/completions uç noktasını kullanır."""
    response = requests.post(
        f"{llm['base_url']}/chat/completions",
        headers={
            "Authorization": f"Bearer {llm['api_key']}",
            "Content-Type": "application/json",
            "User-Agent": config.USER_AGENT,
        },
        json={
            "model": llm["model"],
            "messages": [
                {"role": "system", "content": SYSTEM_PROMPT},
                {"role": "user", "content": prompt},
            ],
            "temperature": llm["temperature"],
            "max_tokens": llm["max_tokens"],
        },
        timeout=llm["timeout"],
    )
    response.raise_for_status()
    data = response.json()
    return (data["choices"][0]["message"]["content"] or "").strip()


def call_gemini_style(llm: dict[str, Any], prompt: str) -> str:
    """Google Gemini generateContent uç noktasını kullanır."""
    response = requests.post(
        f"{llm['base_url']}/models/{llm['model']}:generateContent",
        params={"key": llm["api_key"]},
        headers={"Content-Type": "application/json", "User-Agent": config.USER_AGENT},
        json={
            "systemInstruction": {"parts": [{"text": SYSTEM_PROMPT}]},
            "contents": [{"role": "user", "parts": [{"text": prompt}]}],
            "generationConfig": {
                "temperature": llm["temperature"],
                "maxOutputTokens": llm["max_tokens"],
            },
        },
        timeout=llm["timeout"],
    )
    response.raise_for_status()
    data = response.json()
    return (data["candidates"][0]["content"]["parts"][0]["text"] or "").strip()


def call_llm(llm: dict[str, Any], prompt: str) -> str:
    """Stile göre doğru çağrıyı seçer."""
    if llm["style"] == "gemini":
        return call_gemini_style(llm, prompt)
    return call_openai_style(llm, prompt)


# ---------------------------------------------------------------------------
# Ana iş
# ---------------------------------------------------------------------------
def summarize_repos(repos: list[dict[str, Any]], llm: dict[str, Any], force: bool) -> dict[str, int]:
    """Her repo için özet üretir; hatalar tek tek loglanır."""
    cache = load_json(config.SUMMARY_CACHE, {}) if not force else {}
    stats = {"summarized": 0, "cached": 0, "failed": 0, "skipped": 0}

    for repo in repos:
        key = cache_key(repo)
        if key in cache:
            repo["summary_tr"] = cache[key]
            repo["summary_source"] = "llm"
            stats["cached"] += 1
            continue

        try:
            summary = call_llm(llm, build_prompt(repo))
        except Exception as exc:  # noqa: BLE001 — tek repo hatası işi durdurmaz
            log.warning("Özet üretilemedi (%s): %s", repo.get("full_name"), exc)
            repo["summary_source"] = "error"
            stats["failed"] += 1
            continue

        if not summary:
            log.warning("Boş özet döndü: %s", repo.get("full_name"))
            repo["summary_source"] = "error"
            stats["failed"] += 1
            continue

        repo["summary_tr"] = summary[:600]
        repo["summary_source"] = "llm"
        cache[key] = repo["summary_tr"]
        stats["summarized"] += 1
        save_json(config.SUMMARY_CACHE, cache)

    if stats["summarized"]:
        save_json(config.SUMMARY_CACHE, cache)
    return stats


def apply_fallback(repos: list[dict[str, Any]]) -> None:
    """LLM yoksa GitHub açıklaması + topic'lerle devam edilir."""
    for repo in repos:
        if not repo.get("summary_tr"):
            repo["summary_tr"] = ""
            repo["summary_source"] = "github"


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Repolar için Türkçe özet üretir (opsiyonel).")
    parser.add_argument("--input", default=str(config.REPOS_WORK_FILE))
    parser.add_argument("--limit", type=int, default=0, help="Sadece ilk N repo için özet üret.")
    parser.add_argument("--force", action="store_true", help="Önbelleği yok say.")
    parser.add_argument("--dry-run", action="store_true", help="Prompt'u yazdır, istek atma.")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    args = parse_args(argv)

    input_path = Path(args.input)
    payload = load_json(input_path, None)
    if not isinstance(payload, dict) or not payload.get("repos"):
        log.error("Girdi bulunamadı ya da boş: %s", input_path)
        return 1

    repos: list[dict[str, Any]] = payload["repos"]
    if args.limit:
        repos_to_process = repos[: args.limit]
    else:
        repos_to_process = repos

    llm = config.resolve_llm()
    log.info("Sağlayıcı: %s · model: %s · anahtar: %s",
             llm["provider"], llm["model"], "var" if llm["enabled"] else "yok")

    if args.dry_run:
        print(build_prompt(repos_to_process[0]))
        return 0

    if not llm["enabled"]:
        log.warning(
            "LLM_API_KEY tanımlı değil — Türkçe özet adımı atlanıyor. "
            "Site GitHub açıklamalarını gösterecek."
        )
        apply_fallback(repos)
        payload["llm"] = {
            "enabled": False,
            "provider": llm["provider"],
            "model": llm["model"],
            "summarized": 0,
        }
        save_json(input_path, payload)
        return 0

    stats = summarize_repos(repos_to_process, llm, args.force)
    apply_fallback(repos)
    payload["llm"] = {
        "enabled": True,
        "provider": llm["provider"],
        "model": llm["model"],
        "summarized": stats["summarized"],
        "cached": stats["cached"],
        "failed": stats["failed"],
    }
    save_json(input_path, payload)
    log.info("Özet: %s yeni, %s önbellekten, %s hata",
             stats["summarized"], stats["cached"], stats["failed"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
