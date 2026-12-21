from __future__ import annotations

import requests

APP_VERSION = "2.9.10"
RELEASES_LATEST_API = "https://api.github.com/repos/Mybot12342/comic-translator-hub/releases/latest"
RELEASES_PAGE_URL = "https://github.com/Mybot12342/comic-translator-hub/releases/latest"


def _parse_ver(v: str) -> tuple[int, ...]:
    clean = str(v or "").strip().lstrip("vV")
    parts: list[int] = []
    for p in clean.split("."):
        try:
            parts.append(int(p))
        except ValueError:
            parts.append(0)
    return tuple(parts)


def check_for_update() -> dict:
    """Check GitHub Releases for a newer version of Comic Translator Hub."""
    try:
        resp = requests.get(
            RELEASES_LATEST_API,
            headers={"Accept": "application/vnd.github+json"},
            timeout=10,
        )
        if not resp.ok:
            return {"has_update": False, "current": APP_VERSION, "latest": APP_VERSION, "url": RELEASES_PAGE_URL}
        data = resp.json()
        latest_tag = str(data.get("tag_name", "")).lstrip("vV").strip()
        has_update = bool(latest_tag) and _parse_ver(latest_tag) > _parse_ver(APP_VERSION)
        return {
            "has_update": has_update,
            "current": APP_VERSION,
            "latest": latest_tag or APP_VERSION,
            "url": data.get("html_url") or RELEASES_PAGE_URL,
        }
    except requests.RequestException:
        return {"has_update": False, "current": APP_VERSION, "latest": APP_VERSION, "url": RELEASES_PAGE_URL}
