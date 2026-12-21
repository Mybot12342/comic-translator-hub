from __future__ import annotations

import json
import os
from dataclasses import asdict, dataclass, field
from pathlib import Path


FREE_GEMINI_MODELS = [
    "gemma-4-31b-it",
    "gemma-4-26b-a4b-it",
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
    "gemini-helium",
    "gemini-4-hydrogen",
    "gemini-3.8-flash",
    "gemini-3.6-flash",
    "gemini-3-flash",
]

DEFAULT_MODEL_LIMITS = {
    m: (16000 if m.startswith("gemma-4-") else 250000) for m in FREE_GEMINI_MODELS
}
DEFAULT_MODEL_RPD_LIMITS = {
    m: (14400 if m.startswith("gemma-4-") else (500 if "flash-lite" in m else 20))
    for m in FREE_GEMINI_MODELS
}


def get_app_data_dir() -> Path:
    base = os.environ.get("APPDATA") or str(Path.home())
    app_dir = Path(base) / "ComicTranslatorHub"
    app_dir.mkdir(parents=True, exist_ok=True)
    return app_dir


@dataclass
class AppConfig:
    gemini_api_key: str = ""
    google_accounts: list[dict[str, str]] = field(default_factory=list)
    active_google_account_id: str = ""
    gemini_model: str = "gemma-4-31b-it"
    enabled_models: list[str] = field(default_factory=lambda: list(FREE_GEMINI_MODELS))
    model_order: list[str] = field(default_factory=lambda: list(FREE_GEMINI_MODELS))
    model_token_limits: dict[str, int] = field(default_factory=lambda: dict(DEFAULT_MODEL_LIMITS))
    model_rpd_limits: dict[str, int] = field(default_factory=lambda: dict(DEFAULT_MODEL_RPD_LIMITS))
    discovered_models: list[dict[str, str]] = field(default_factory=list)
    provider: str = "gemini"  # "gemini" | "openai"
    openai_api_key: str = ""
    openai_base_url: str = "https://api.openai.com/v1"
    openai_model: str = "gpt-4o-mini"
    daily_free_limit: int = 1750000  # 7 models x 250K token limit
    warn_threshold_percent: int = 80
    comic_type: str = "manga"  # "manga" | "manhwa" | "manhua" | "comic"
    default_genre: str = "Hành động / Fantasy"
    default_reading_order: str = "RTL"  # "RTL" | "LTR"
    font_path: str = ""
    default_font_size: int = 20


CONFIG_PATH = get_app_data_dir() / "config.json"


def load_config() -> AppConfig:
    if CONFIG_PATH.exists():
        try:
            data = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
            valid_fields = {k: v for k, v in data.items() if k in AppConfig.__dataclass_fields__}
            cfg = AppConfig(**valid_fields)
            if not cfg.enabled_models:
                cfg.enabled_models = ["gemini-3.5-flash-lite", "gemini-helium", "gemini-4-hydrogen"]
            if not isinstance(cfg.google_accounts, list):
                cfg.google_accounts = []
            if not cfg.google_accounts and cfg.gemini_api_key:
                cfg.google_accounts = [
                    {"id": "default", "label": "Tài khoản chính", "email": "", "api_key": cfg.gemini_api_key}
                ]
                cfg.active_google_account_id = "default"
            elif cfg.google_accounts and not cfg.active_google_account_id:
                cfg.active_google_account_id = cfg.google_accounts[0].get("id", "default")
                cfg.gemini_api_key = cfg.google_accounts[0].get("api_key", cfg.gemini_api_key)
            return cfg
        except (OSError, json.JSONDecodeError, TypeError):
            pass
    return AppConfig()


def save_config(cfg: AppConfig) -> None:
    CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
    CONFIG_PATH.write_text(json.dumps(asdict(cfg), ensure_ascii=False, indent=2), encoding="utf-8")
