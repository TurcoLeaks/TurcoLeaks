"""Merkezi yapılandırma.

Tüm ayarlanabilir değerler burada toplanır; scriptler bu modülü import eder.
Sırlar (token, API anahtarı) kod içinde tutulmaz: ortam değişkenlerinden
(GitHub Actions secrets) okunur.
"""

from __future__ import annotations

import os
from pathlib import Path

# ---------------------------------------------------------------------------
# Yollar
# ---------------------------------------------------------------------------
ROOT_DIR = Path(__file__).resolve().parent.parent
TRENDING_DIR = ROOT_DIR / "trending"
DATA_DIR = TRENDING_DIR / "data"
ARCHIVE_DIR = DATA_DIR / "archive"
TMP_DIR = DATA_DIR / ".tmp"
CACHE_DIR = DATA_DIR / ".cache"

LATEST_JSON = DATA_DIR / "latest.json"
REPOS_WORK_FILE = TMP_DIR / "repos.json"
SUMMARY_CACHE = CACHE_DIR / "summaries.json"
SAMPLE_DATA = DATA_DIR / "sample.json"

# ---------------------------------------------------------------------------
# GitHub Search API ayarları
# ---------------------------------------------------------------------------
GITHUB_API = "https://api.github.com"
MAX_REPOS = 25            # sayfaya girecek repo sayısı
PER_PAGE = 60             # tek istekte istenen sonuç (Search API üst sınırı 100)
CANDIDATE_FACTOR = 2      # filtreleme kaybını telafi için fazladan aday çekilir
DAYS_WINDOW = 7           # "created:>{bugün - N gün}"
MIN_STARS = 50            # gürültüyü azaltan yıldız eşiği
LANGUAGE_FILTER = ""      # örn. "python"; boşsa tüm diller
README_MAX_CHARS = 3000   # README'den LLM'e gönderilecek azami karakter

# --- Kalite / içerik filtresi ---
# Ad, açıklama veya topic'lerde bu kelimeler geçen repolar listeye alınmaz.
# Amaç: yetişkin içerik, kumar, korsan yazılım ve zararlı yazılım repolarını eleme.
BLOCKED_KEYWORDS = (
    "nsfw", "porn", "porno", "xxx", "18+", "uncensored", "onlyfans", "nude",
    "nudity", "hentai", "erotic", "escort", "casino", "betting", "gambling",
    "keygen", "crack", "warez", "nulled", "cheat", "stealer", "keylogger",
    "ransomware", "botnet", "ddos", "fake followers", "spyware", "phishing",
    # DRM kırma / konsol kırma / yapay zekâ koruma atlatma repoları da elenir
    "jailbreak", "fairplay", "piracy", "drm bypass", "pojia", "破甲",
)
# Elle küratörlük: tam adıyla hariç tutulacak repolar (kelime filtresi yetmezse)
BLOCKED_REPOS = frozenset(
    {
        "soci-art/3uFPSync-iOS",   # DRM/FairPlay atlatma aracı
        "Reukix/Reloc2",           # SSL bypass / MITM aracı
    }
)
REQUIRE_DESCRIPTION = True   # açıklaması olmayan repolar kart üzerinde boş görünür
SKIP_FORKS = True            # fork'lar "trend" sayılmaz
SKIP_ARCHIVED = True         # arşivlenmiş repolar güncel değil
HTTP_TIMEOUT = 20         # saniye
RETRY_ATTEMPTS = 3        # ağ hatalarında toplam deneme
RETRY_BASE_DELAY = 1.0    # üstel bekleme tabanı (1s → 2s → 4s)
MAX_RATE_LIMIT_WAIT = 70  # 403/429 durumunda azami bekleme (saniye)
USER_AGENT = "TurcoLeaks-Trending/1.0 (+https://github.com/TurcoLeaks/TurcoLeaks)"

# ---------------------------------------------------------------------------
# LLM (opsiyonel — anahtar yoksa özet adımı atlanır)
# ---------------------------------------------------------------------------
LLM_API_KEY_ENV = "LLM_API_KEY"
LLM_PROVIDER = os.getenv("LLM_PROVIDER", "openai")
LLM_MODEL = os.getenv("LLM_MODEL", "")          # boşsa sağlayıcının varsayılanı
LLM_TIMEOUT = 60
LLM_TEMPERATURE = 0.2
LLM_MAX_TOKENS = 400

# Sağlayıcıdan bağımsız yapı: her sağlayıcı bir "stil" (istek biçimi) tanımlar.
# Yeni sağlayıcı eklemek için buraya bir kayıt eklemek yeterli.
LLM_PROVIDERS: dict[str, dict[str, str]] = {
    "openai": {
        "style": "openai",
        "base_url": "https://api.openai.com/v1",
        "model": "gpt-4o-mini",
    },
    "gemini": {
        "style": "gemini",
        "base_url": "https://generativelanguage.googleapis.com/v1beta",
        "model": "gemini-2.0-flash",
    },
    # OpenAI uyumlu herhangi bir sunucu (OpenRouter, yerel vLLM, Ollama vb.)
    "custom": {
        "style": "openai",
        "base_url": os.getenv("LLM_BASE_URL", ""),
        "model": "gpt-4o-mini",
    },
}


def resolve_llm() -> dict:
    """Ortam değişkenlerine göre etkin LLM ayarını döndürür.

    `enabled` False ise summarize.py hiçbir istek atmaz.
    """
    provider = (LLM_PROVIDER or "openai").strip().lower()
    provider_cfg = LLM_PROVIDERS.get(provider, LLM_PROVIDERS["custom"])
    api_key = os.getenv(LLM_API_KEY_ENV, "").strip()
    return {
        "enabled": bool(api_key),
        "provider": provider,
        "style": provider_cfg["style"],
        "base_url": provider_cfg["base_url"].rstrip("/"),
        "model": LLM_MODEL or provider_cfg["model"],
        "api_key": api_key,
        "timeout": LLM_TIMEOUT,
        "temperature": LLM_TEMPERATURE,
        "max_tokens": LLM_MAX_TOKENS,
    }


# ---------------------------------------------------------------------------
# Site ayarları
# ---------------------------------------------------------------------------
SITE_TITLE = "GitHub Trend"
SITE_SUBTITLE = "Son 7 günde öne çıkan açık kaynak repolar — Türkçe özetleriyle"
REPEAT_LIMIT = 6           # "haftanın tekrarları" bölümünde gösterilecek repo sayısı
ARCHIVE_WINDOW_DAYS = 7    # tekrar hesabında taranacak arşiv günü
CRON_SCHEDULE = "0 6 * * *"  # her gün 06:00 UTC (.github/workflows/daily.yml ile aynı olmalı)
