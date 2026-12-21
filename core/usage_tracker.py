from __future__ import annotations

from dataclasses import dataclass

from core.config import AppConfig
from core.database import Database


@dataclass
class QuotaStatus:
    used_today: int
    daily_limit: int
    warn_percent: int

    @property
    def percent(self) -> float:
        if self.daily_limit <= 0:
            return 0.0
        return min(100.0, (self.used_today / self.daily_limit) * 100.0)

    @property
    def is_warning(self) -> bool:
        return self.daily_limit > 0 and self.used_today >= int(self.daily_limit * self.warn_percent / 100) and not self.is_reached

    @property
    def is_reached(self) -> bool:
        return self.daily_limit > 0 and self.used_today >= self.daily_limit


class UsageTracker:
    def __init__(self, db: Database) -> None:
        self.db = db

    def get_status(self, cfg: AppConfig) -> QuotaStatus:
        used = self.db.count_usage_today()
        return QuotaStatus(
            used_today=used,
            daily_limit=max(1, int(cfg.daily_free_limit)),
            warn_percent=max(1, min(99, int(cfg.warn_threshold_percent))),
        )

    def record(self, cfg: AppConfig) -> QuotaStatus:
        model = cfg.gemini_model if cfg.provider == "gemini" else cfg.openai_model
        self.db.record_usage(cfg.provider, model)
        return self.get_status(cfg)
