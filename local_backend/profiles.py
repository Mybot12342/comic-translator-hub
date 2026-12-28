"""
Hardware Profile Presets for Comic Translator Hub Local AI.
Tuned for ultra-low idle RAM/VRAM (0 VRAM, ~70 MB RAM when idle) so users can keep
playing games (e.g. Wuthering Waves) and Alt+Tab to translate comics smoothly.
"""
from __future__ import annotations

import json
import os
from typing import Any, Dict, Optional

CONFIG_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "local_config.json")
VALID_PROFILES = ("weak", "medium", "strong")
DEFAULT_PROFILE = "medium"

PROFILES: Dict[str, Dict[str, Any]] = {
    "weak": {
        "id": "weak",
        "label": "Yếu (Gaming / CPU)",
        "short_label": "Yếu",
        "vram_text": "0 MB VRAM (100% CPU)",
        "ram_text": "~450–700 MB RAM",
        "idle_text": "~70 MB RAM • 0 VRAM (xả sau 45s)",
        "description": "Tốt nhất khi vừa chơi game (Wuthering Waves) hoặc máy không card rời. Không đụng GPU, không drop FPS, không tải model Nhật nặng.",
        "force_cpu": True,
        "intra_threads": 4,
        "inter_threads": 1,
        "conf_thresh": 0.32,
        "det_limit_side_len": 480,
        "ocr_workers": 2,
        "inpaint_radius": 2,
        "jpeg_quality": 85,
        "allow_manga_ocr_ja": False,
        "idle_unload_sec": 45,
        "low_mem_arena": True,
    },
    "medium": {
        "id": "medium",
        "label": "Trung (Cân bằng)",
        "short_label": "Trung",
        "vram_text": "~0.5–0.9 GB VRAM",
        "ram_text": "~0.8–1.1 GB RAM",
        "idle_text": "~70 MB RAM • 0 VRAM (xả sau 90s)",
        "description": "Cân bằng tốc độ & độ nét, ăn ít RAM hơn bản cũ. Tự dùng GPU nhẹ (fallback CPU), xả sạch VRAM sau 90s rảnh.",
        "force_cpu": False,
        "intra_threads": 4,
        "inter_threads": 1,
        "conf_thresh": 0.28,
        "det_limit_side_len": 640,
        "ocr_workers": 2,
        "inpaint_radius": 3,
        "jpeg_quality": 92,
        "allow_manga_ocr_ja": True,
        "idle_unload_sec": 90,
        "low_mem_arena": True,
    },
    "strong": {
        "id": "strong",
        "label": "Mạnh (Chi tiết cao)",
        "short_label": "Mạnh",
        "vram_text": "~1.0–1.8 GB VRAM",
        "ram_text": "~1.2–1.8 GB RAM",
        "idle_text": "~70 MB RAM • 0 VRAM (xả sau 180s)",
        "description": "Độ chính xác cao nhất cho Manga dày chữ nhỏ & Raw Nhật/Hàn (conf 0.22, det 960, 3 luồng OCR). Xả sạch VRAM sau 180s rảnh.",
        "force_cpu": False,
        "intra_threads": 0,
        "inter_threads": 1,
        "conf_thresh": 0.22,
        "det_limit_side_len": 960,
        "ocr_workers": 3,
        "inpaint_radius": 4,
        "jpeg_quality": 95,
        "allow_manga_ocr_ja": True,
        "idle_unload_sec": 180,
        "low_mem_arena": True,
    },
}


def normalize_profile(name: Optional[str]) -> str:
    key = str(name or "").strip().lower()
    aliases = {
        "yeu": "weak",
        "low": "weak",
        "cpu": "weak",
        "gaming": "weak",
        "trung": "medium",
        "mid": "medium",
        "balanced": "medium",
        "manh": "strong",
        "high": "strong",
        "max": "strong",
    }
    key = aliases.get(key, key)
    return key if key in PROFILES else DEFAULT_PROFILE


def get_profile_spec(name: Optional[str]) -> Dict[str, Any]:
    return dict(PROFILES[normalize_profile(name)])


def get_public_profiles() -> Dict[str, Dict[str, Any]]:
    public_keys = (
        "id",
        "label",
        "short_label",
        "vram_text",
        "ram_text",
        "idle_text",
        "description",
        "force_cpu",
        "idle_unload_sec",
    )
    return {
        pid: {k: spec[k] for k in public_keys}
        for pid, spec in PROFILES.items()
    }


def load_local_config() -> Dict[str, Any]:
    env_profile = os.environ.get("CTH_LOCAL_PROFILE", "").strip()
    if os.path.exists(CONFIG_PATH):
        try:
            with open(CONFIG_PATH, "r", encoding="utf-8-sig") as f:
                data = json.load(f)
            if isinstance(data, dict):
                return {"profile": normalize_profile(data.get("profile") or env_profile or DEFAULT_PROFILE)}
        except Exception:
            pass
    return {"profile": normalize_profile(env_profile or DEFAULT_PROFILE)}


def save_local_config(profile: str) -> Dict[str, Any]:
    norm = normalize_profile(profile)
    data = {"profile": norm}
    tmp_path = CONFIG_PATH + ".tmp"
    with open(tmp_path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    os.replace(tmp_path, CONFIG_PATH)
    return data
