"""README markdown'ından yapısal bilgi çıkarır (LLM gerekmez).

Amaç: kartlarda "ne işe yarar / nasıl kurulur / öne çıkanlar" alanlarını
hiçbir ücretli API olmadan doldurabilmek.
"""

from __future__ import annotations

import re
from typing import Any, Iterable

FENCE = re.compile(r"^\s*```([\w+#-]*)\s*$")
BADGE_HINT = re.compile(
    r"(shields\.io|badge|badgen\.net|codecov|travis-ci|circleci|/actions/workflows|"
    r"img\.shields|github\.com/.*/workflows/.*/badge)",
    re.IGNORECASE,
)
IMAGE_MD = re.compile(r"!\[[^\]]*\]\([^)]*\)")
LINK_MD = re.compile(r"\[([^\]]+)\]\([^)]*\)")
HTML_TAG = re.compile(r"<[^>]+>")
HEADING = re.compile(r"^\s{0,3}#{1,6}\s")
FENCE_LINE = re.compile(r"^\s*```")
BULLET = re.compile(r"^\s{0,3}[-*+]\s+(.*)$")
NUMBERED = re.compile(r"^\s{0,3}\d+[.)]\s+(.*)$")
EMPHASIS = re.compile(r"[*_`~]{1,3}")
TABLE_ROW = re.compile(r"^\s*\|")
BADGE_ONLY = re.compile(r"^\s*(\[!\[|<img|<a )")

INSTALL_PATTERNS = (
    # paket yöneticileri (en güvenilir sinyaller)
    ("pip install", 0), ("python -m pip install", 0), ("pipx install", 0),
    ("uv add", 0), ("uv tool install", 0), ("uvx ", 0),
    ("npm install", 0), ("npm i ", 0), ("npm create", 1), ("npx ", 1),
    ("pnpm add", 0), ("pnpm create", 1), ("pnpm dlx", 1),
    ("yarn add", 0), ("yarn create", 1), ("bun add", 0), ("bunx ", 1),
    ("deno run", 1),
    ("cargo install", 0), ("cargo run", 1), ("cargo build", 2),
    ("go install", 0), ("go run", 2), ("go build", 2),
    ("brew install", 0), ("brew tap", 1),
    ("winget install", 0), ("scoop install", 0), ("choco install", 0),
    ("flatpak install", 0), ("snap install", 0),
    ("apt install", 0), ("apt-get install", 0), ("pacman -s", 0),
    ("composer require", 0), ("gem install", 0), ("dotnet add", 0), ("dotnet run", 2),
    # konteyner ve derleme
    ("docker run", 1), ("docker compose up", 1), ("docker build", 2),
    ("make install", 1), ("cmake ", 2), ("zig build", 2), ("swift build", 2),
    ("xcodebuild", 2), ("./gradlew", 2), ("gradle ", 2), ("mvn ", 2),
    ("pod install", 1), ("flutter run", 2),
    # git / betik tabanlı kurulum
    ("git clone", 3), ("make ", 3), ("curl -fssl", 2), ("curl -ssl", 2),
    ("wget ", 3), ("bash install", 2), ("./install.sh", 2),
)

LEGAL_HINT = re.compile(
    r"(licen[sc]e|warranty|liabilit|copyright|terms|patent|sanction|trademark|commercial use)",
    re.IGNORECASE,
)

FEATURE_HEADINGS = re.compile(
    r"(features?|highlights?|what'?s (new|inside)|capabilities|özellikler|"
    r"why (this|use)|key points|core features)",
    re.IGNORECASE,
)

REQUIREMENT_PATTERNS = (
    (re.compile(r"python\s*(?:>=\s*)?3\.(\d{1,2})\s*\+?", re.IGNORECASE), "Python 3.{0}+"),
    (re.compile(r"node(?:\.js)?\s*(?:>=\s*)?v?(\d{1,2})\s*\+?", re.IGNORECASE), "Node {0}+"),
    (re.compile(r"\bgo\s*1\.(\d{2})\s*\+?", re.IGNORECASE), "Go 1.{0}+"),
    (re.compile(r"\brust(?:c)?\s*(?:>=\s*)?1\.(\d{2})\s*\+?", re.IGNORECASE), "Rust 1.{0}+"),
    (re.compile(r"java\s*(?:>=\s*)?(\d{1,2})\s*\+?", re.IGNORECASE), "Java {0}+"),
)


# ---------------------------------------------------------------------------
# Temizlik
# ---------------------------------------------------------------------------
def strip_markup(text: str) -> str:
    """Markdown/HTML kalıntılarını sade metne indirger."""
    text = IMAGE_MD.sub("", text)
    text = HTML_TAG.sub("", text)
    text = LINK_MD.sub(r"\1", text)
    text = EMPHASIS.sub("", text)
    return re.sub(r"\s+", " ", text).strip(" -–—|")


def is_noise(line: str) -> bool:
    """Başlık, rozet, tablo, görsel gibi içerik satırlarını ayıklar."""
    stripped = line.strip()
    if not stripped:
        return True
    if HEADING.match(line) or TABLE_ROW.match(line) or FENCE_LINE.match(line):
        return True
    if BADGE_HINT.search(stripped) or BADGE_ONLY.match(stripped):
        return True
    if stripped.startswith(("![", "[![", "<img", "<a ", "<p", "<div", "<br")):
        return True
    return False


def split_readme(markdown: str) -> tuple[str, list[tuple[str, str]]]:
    """Metni (prose, [ (dil, kod bloğu), ... ]) olarak ayırır."""
    prose_lines: list[str] = []
    blocks: list[tuple[str, str]] = []
    current_lang: str | None = None
    current_block: list[str] = []

    for line in markdown.splitlines():
        fence = FENCE.match(line)
        if fence:
            if current_lang is None:
                current_lang = fence.group(1).lower()
                current_block = []
            else:
                blocks.append((current_lang, "\n".join(current_block).strip()))
                current_lang = None
            continue
        if current_lang is None:
            prose_lines.append(line)
        else:
            current_block.append(line)

    if current_lang is not None:  # kapanmamış blok
        blocks.append((current_lang, "\n".join(current_block).strip()))
    return "\n".join(prose_lines), blocks


# ---------------------------------------------------------------------------
# Alanlar
# ---------------------------------------------------------------------------
def first_paragraph(markdown: str, max_chars: int = 320) -> str:
    """README'nin ilk anlamlı paragrafını döndürür."""
    prose, _ = split_readme(markdown)
    paragraph: list[str] = []

    for line in prose.splitlines():
        if is_noise(line):
            if paragraph:
                break
            continue
        cleaned = strip_markup(line.lstrip("#>-*+ ").strip())
        if len(cleaned) < 25:
            if paragraph:
                break
            continue
        paragraph.append(cleaned)
        if len(" ".join(paragraph)) > max_chars:
            break

    text = " ".join(paragraph).strip()
    if len(text) > max_chars:
        text = text[: max_chars - 1].rstrip() + "…"
    return text


def _clean_command(line: str) -> str:
    """Komut satırından satır içi yorumları ve fazla boşlukları temizler."""
    line = re.sub(r"\s+#\s.*$", "", line.strip())
    return re.sub(r"\s{2,}", " ", line).strip()


def find_install_command(markdown: str) -> str:
    """Kurulum/hızlı başlangıç komutunu (en fazla 3 satır) bulur."""
    _, blocks = split_readme(markdown)
    best: tuple[int, int, str] | None = None  # (öncelik, sıra, metin)

    for index, (lang, content) in enumerate(blocks):
        if not content:
            continue
        lines = [line.rstrip() for line in content.splitlines()]
        for line_index, line in enumerate(lines):
            lowered = line.lower()
            if not lowered or lowered.startswith("#"):
                continue
            for pattern, priority in INSTALL_PATTERNS:
                if pattern in lowered:
                    snippet = [_clean_command(line)]
                    for extra in lines[line_index + 1 : line_index + 3]:
                        if not extra.strip() or extra.strip().startswith("#"):
                            break
                        snippet.append(_clean_command(extra))
                    candidate = "\n".join(part for part in snippet if part)
                    candidate = re.sub(r"^\$\s*", "", candidate)
                    if lang in ("bash", "sh", "shell", "console", "zsh", "shell-session"):
                        priority -= 1
                    if best is None or (priority, index) < (best[0], best[1]):
                        best = (priority, index, candidate)
                    break
    return best[2][:220] if best else ""


def find_features(markdown: str, limit: int = 5) -> list[str]:
    """Başlık altındaki madde işaretlerinden özellik listesi çıkarır."""
    prose, _ = split_readme(markdown)
    lines = prose.splitlines()

    # 1) "Features/Highlights" benzeri bir başlık ara
    for index, line in enumerate(lines):
        if HEADING.match(line) and FEATURE_HEADINGS.search(line):
            items = _collect_bullets(lines[index + 1 :], limit)
            if items:
                return items

    # 2) Belge bir lisans/metin dokümanıysa özellik listesi çıkarmayalım
    first_heading = next((line for line in lines if HEADING.match(line)), "")
    if LEGAL_HINT.search(first_heading):
        return []

    # 3) Yedek: belgedeki ilk anlamlı madde listesi
    return _collect_bullets(lines, limit)


def _collect_bullets(lines: Iterable[str], limit: int) -> list[str]:
    items: list[str] = []
    for line in lines:
        if HEADING.match(line) and items:
            break
        match = BULLET.match(line) or NUMBERED.match(line)
        if not match:
            if items and not line.strip():
                break
            continue
        cleaned = strip_markup(match.group(1))
        if len(cleaned) < 12 or len(cleaned) > 160:
            continue
        if BADGE_HINT.search(cleaned) or LEGAL_HINT.search(cleaned):
            continue
        items.append(cleaned)
        if len(items) >= limit:
            break
    return items


def detect_requirements(markdown: str) -> list[str]:
    """README'deki sürüm ifadelerinden kısa gereksinim etiketleri üretir."""
    found: list[str] = []
    for pattern, template in REQUIREMENT_PATTERNS:
        match = pattern.search(markdown)
        if match:
            found.append(template.format(match.group(1)))
    lowered = markdown.lower()
    if re.search(r"\bdocker\b", lowered):
        found.append("Docker")
    if re.search(r"\bkubernetes|k8s\b", lowered):
        found.append("Kubernetes")
    # tekrarları koruyarak sırala
    unique: list[str] = []
    for item in found:
        if item not in unique:
            unique.append(item)
    return unique[:4]


def parse_readme(markdown: str) -> dict[str, Any]:
    """README'den kart için kullanılacak tüm alanları çıkarır."""
    if not markdown:
        return {"blurb": "", "install": "", "features": [], "requirements": []}
    return {
        "blurb": first_paragraph(markdown),
        "install": find_install_command(markdown),
        "features": find_features(markdown),
        "requirements": detect_requirements(markdown),
    }
