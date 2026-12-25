"""Repo → Türkçe kategori ve "kimin işine yarar" eşlemesi (LLM gerekmez).

Kural tabanlıdır: ad, açıklama ve topic'lerdeki anahtar kelimelere bakar.
Sıra önemlidir — ilk eşleşen kategori kazanır (özelden genele).
"""

from __future__ import annotations

import re
from typing import Any

CATEGORIES: tuple[dict[str, Any], ...] = (
    {
        "key": "ai",
        "label": "Yapay zekâ",
        "emoji": "🧠",
        "audience": "LLM/ajan/ML ile uğraşan geliştiriciler",
        "keywords": (
            "llm", "gpt", "ai ", " ai", "agent", "mcp", "rag", "embedding", "diffusion",
            "machine learning", "deep learning", "neural", "transformer", "inference",
            "stable diffusion", "ollama", "openai", "anthropic", "gemini", "model",
        ),
    },
    {
        "key": "security",
        "label": "Güvenlik",
        "emoji": "🛡️",
        "audience": "Güvenlik ekipleri ve sızma testi yapanlar",
        "keywords": (
            "security", "pentest", "penetration", "cve", "vulnerability", "malware",
            "osint", "forensic", "cryptography", "encrypt", "auth", "oauth", "secrets",
        ),
    },
    {
        "key": "data",
        "label": "Veri & analitik",
        "emoji": "📊",
        "audience": "Veri analistleri ve veri mühendisleri",
        "keywords": (
            "dataframe", "analytics", "etl", "pipeline", "spreadsheet", "csv", "parquet",
            "visualization", "chart", "dashboard", "pandas", "duckdb", "sql", "statistics",
        ),
    },
    {
        "key": "devops",
        "label": "DevOps & altyapı",
        "emoji": "⚙️",
        "audience": "Sunucu/altyapı yöneten ekipler",
        "keywords": (
            "kubernetes", "k8s", "docker", "terraform", "ci/cd", "devops", "self-hosted",
            "monitoring", "observability", "grafana", "prometheus", "deployment", "server",
            "homelab", "openwrt", "nginx", "proxy",
        ),
    },
    {
        "key": "database",
        "label": "Veritabanı",
        "emoji": "🗄️",
        "audience": "Veri katmanı tasarlayan geliştiriciler",
        "keywords": (
            "database", "sqlite", "postgres", "key-value", "kv-store", "lsm", "storage engine",
            "orm", "redis", "mongodb", "query engine", "vector database",
        ),
    },
    {
        "key": "mobile",
        "label": "Mobil",
        "emoji": "📱",
        "audience": "iOS/Android uygulama geliştirenler",
        "keywords": ("ios", "android", "swiftui", "uikit", "flutter", "react native", "kotlin", "mobile"),
    },
    {
        "key": "desktop",
        "label": "Masaüstü uygulaması",
        "emoji": "🖥️",
        "audience": "Bilgisayarında uygulama gibi kullanmak isteyenler",
        "keywords": ("windows", "macos", "desktop app", "gui", "system tray", "electron", "tauri"),
    },
    {
        "key": "game",
        "label": "Oyun",
        "emoji": "🎮",
        "audience": "Oyun geliştirenler ve oyuncular",
        "keywords": ("game engine", "gamedev", "unity", "godot", "shader", "game", "fps"),
    },
    {
        "key": "web",
        "label": "Web & frontend",
        "emoji": "🌐",
        "audience": "Web geliştiricileri ve tasarımcılar",
        "keywords": (
            "react", "next.js", "vue", "svelte", "frontend", "css", "tailwind", "htmx",
            "web framework", "static site", "browser", "ui", "ui kit", "ui interaction",
            "design system", "design guide", "designer", "motion", "interaction",
            "component", "astro",
        ),
    },
    {
        "key": "cli",
        "label": "CLI & terminal",
        "emoji": "⌨️",
        "audience": "Terminalde çalışanlar",
        "keywords": (
            "cli", "command line", "terminal", "tui", "shell", "bash", "zsh", "neovim",
            "vim", "dotfiles", "prompt", "fetch",
        ),
    },
    {
        "key": "editor",
        "label": "Editör & araçlar",
        "emoji": "🧰",
        "audience": "Günlük geliştirme iş akışını hızlandırmak isteyenler",
        "keywords": (
            "vscode", "extension", "plugin", "linter", "formatter", "codegen", "git",
            "workflow", "productivity", "text editor", "ide",
        ),
    },
    {
        "key": "media",
        "label": "Medya & içerik",
        "emoji": "🎬",
        "audience": "Görsel/video/ses işleyenler",
        "keywords": (
            "video", "audio", "image", "photo", "ffmpeg", "codec", "streaming", "music",
            "player", "render", "3d", "animation", "font",
        ),
    },
    {
        "key": "network",
        "label": "Ağ & sistem",
        "emoji": "🛰️",
        "audience": "Ağ/sistem yöneticileri",
        "keywords": (
            "network", "tcp", "udp", "dns", "vpn", "wireguard", "proxy", "packet", "webrtc",
            "bluetooth", "wifi", "kernel", "driver", "embedded", "esp32", "iot", "lte",
        ),
    },
    {
        "key": "docs",
        "label": "Dokümantasyon & öğrenme",
        "emoji": "📚",
        "audience": "Öğrenenler ve dokümantasyon yazanlar",
        "keywords": (
            "awesome", "tutorial", "course", "guide", "docs", "documentation", "book",
            "cheatsheet", "learning", "examples", "knowledge base",
        ),
    },
)

FALLBACK = {
    "key": "other",
    "label": "Diğer",
    "emoji": "📦",
    "audience": "Genel geliştiriciler",
}


def _haystack(repo: dict[str, Any]) -> str:
    parts = [
        repo.get("full_name") or "",
        repo.get("description") or "",
        " ".join(repo.get("topics") or []),
        repo.get("language") or "",
    ]
    return " " + " ".join(parts).lower() + " "


def categorize(repo: dict[str, Any]) -> dict[str, str]:
    """Repo için kategori etiketi ve hedef kitle cümlesi döndürür."""
    haystack = _haystack(repo)
    for category in CATEGORIES:
        for keyword in category["keywords"]:
            if re.search(r"(?<![\w-])" + re.escape(keyword.strip()) + r"(?![\w-])", haystack):
                return {
                    "key": category["key"],
                    "label": category["label"],
                    "emoji": category["emoji"],
                    "audience": category["audience"],
                }
    return dict(FALLBACK)
