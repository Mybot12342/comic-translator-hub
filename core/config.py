from __future__ import annotations

import json
import os
from dataclasses import asdict, dataclass
from pathlib import Path


def get_app_data_dir() -> Path:
    base = os.environ.get("APPDATA") or str(Path.home())
    app_dir = Path(base) / "ComicTranslatorHub"
    app_dir.mkdir(parents=True, exist_ok=True)
    return app_dir


@dataclass
class AppConfig:
    gemini_api_key: str = ""
    gemini_model: str = "gemini-3.5-flash-lite"
    provider: str = "gemini"  # "gemini" | "openai"
    openai_api_key: str = ""
    openai_base_url: str = "https://api.openai.com/v1"
    openai_model: str = "gpt-4o-mini"
    daily_free_limit: int = 100
    warn_threshold_percent: int = 80
    default_reading_order: str = "RTL"  # "RTL" (Manga) | "LTR" (Manhwa/Comic)
    font_path: str = ""
    default_font_size: int = 20


CONFIG_PATH = get_app_data_dir() / "config.json"


def load_config() -> AppConfig:
    if CONFIG_PATH.exists():
        try:
            data = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
            valid_fields = {k: v for k, v in data.items() if k in AppConfig.__dataclass_fields__}
            return AppConfig(**valid_fields)
        except (OSError, json.JSONDecodeError, TypeError):
            pass
    return AppConfig()


def save_config(cfg: AppConfig) -> None:
    CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
    CONFIG_PATH.write_text(json.dumps(asdict(cfg), ensure_ascii=False, indent=2), encoding="utf-8")
