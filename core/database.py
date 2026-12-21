from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from core.config import get_app_data_dir


def _now_iso() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def get_pt_reset_info() -> tuple[str, str]:
    """Return (current_pt_day_YYYY-MM-DD, approximate_local_reset_time_HH:MM)."""
    try:
        from zoneinfo import ZoneInfo

        pt_now = datetime.now(ZoneInfo("America/Los_Angeles"))
        offset = pt_now.utcoffset() or timedelta(hours=-8)
        reset_hour = "14:00" if offset == timedelta(hours=-7) else "15:00"
        return pt_now.strftime("%Y-%m-%d"), reset_hour
    except Exception:
        pt_now = datetime.now(timezone(timedelta(hours=-8)))
        return pt_now.strftime("%Y-%m-%d"), "15:00"


def ai_studio_day_key() -> str:
    return get_pt_reset_info()[0]


class Database:
    def __init__(self, db_path: Path | None = None) -> None:
        self.db_path = db_path or (get_app_data_dir() / "library.db")
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_schema()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), timeout=10.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        return conn

    def _init_schema(self) -> None:
        with self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS series (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    title TEXT NOT NULL,
                    genre TEXT DEFAULT 'Học đường',
                    reading_order TEXT DEFAULT 'RTL',
                    source_lang TEXT DEFAULT 'Tự động',
                    glossary_json TEXT DEFAULT '[]',
                    cover_path TEXT DEFAULT '',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS chapters (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    series_id INTEGER NOT NULL,
                    title TEXT NOT NULL,
                    chapter_order INTEGER DEFAULT 0,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    FOREIGN KEY (series_id) REFERENCES series(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS pages (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    chapter_id INTEGER NOT NULL,
                    page_order INTEGER DEFAULT 0,
                    image_path TEXT NOT NULL,
                    bubbles_json TEXT DEFAULT '[]',
                    context_summary TEXT DEFAULT '',
                    translated INTEGER DEFAULT 0,
                    updated_at TEXT NOT NULL,
                    FOREIGN KEY (chapter_id) REFERENCES chapters(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS history (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    series_id INTEGER NOT NULL,
                    chapter_id INTEGER,
                    action TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (series_id) REFERENCES series(id) ON DELETE CASCADE,
                    FOREIGN KEY (chapter_id) REFERENCES chapters(id) ON DELETE SET NULL
                );

                CREATE TABLE IF NOT EXISTS usage_logs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    provider TEXT NOT NULL,
                    model TEXT NOT NULL,
                    tokens INTEGER DEFAULT 0,
                    day TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
                """
            )
            # Safe migration for existing databases without detailed token columns
            cols = [r["name"] for r in conn.execute("PRAGMA table_info(usage_logs)").fetchall()]
            for col_name, col_def in (
                ("tokens", "INTEGER DEFAULT 0"),
                ("prompt_tokens", "INTEGER DEFAULT 0"),
                ("candidates_tokens", "INTEGER DEFAULT 0"),
                ("thoughts_tokens", "INTEGER DEFAULT 0"),
                ("is_manual", "INTEGER DEFAULT 0"),
                ("manual_requests", "INTEGER DEFAULT 0"),
                ("account_id", "TEXT DEFAULT 'default'"),
                ("tokens_only", "INTEGER DEFAULT 0"),
            ):
                if col_name not in cols:
                    conn.execute(f"ALTER TABLE usage_logs ADD COLUMN {col_name} {col_def}")

    # --- Series ---
    def create_series(
        self,
        title: str,
        genre: str = "Học đường",
        reading_order: str = "RTL",
        source_lang: str = "Tự động",
        glossary: list[dict[str, str]] | None = None,
    ) -> int:
        now = _now_iso()
        with self._connect() as conn:
            cur = conn.execute(
                """
                INSERT INTO series (title, genre, reading_order, source_lang, glossary_json, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (title.strip(), genre, reading_order, source_lang, json.dumps(glossary or [], ensure_ascii=False), now, now),
            )
            series_id = int(cur.lastrowid)
        self.log_history(series_id, None, "Tạo bộ truyện mới")
        return series_id

    def list_series(self) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT s.*,
                       (SELECT COUNT(*) FROM chapters c WHERE c.series_id = s.id) AS chapter_count,
                       (SELECT COUNT(*) FROM pages p JOIN chapters c ON p.chapter_id = c.id WHERE c.series_id = s.id) AS page_count,
                       (SELECT COUNT(*) FROM pages p JOIN chapters c ON p.chapter_id = c.id WHERE c.series_id = s.id AND p.translated = 1) AS translated_count
                FROM series s
                ORDER BY s.updated_at DESC
                """
            ).fetchall()
            return [dict(r) for r in rows]

    def get_series(self, series_id: int) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM series WHERE id = ?", (series_id,)).fetchone()
            return dict(row) if row else None

    def update_series(self, series_id: int, **fields: Any) -> None:
        allowed = {"title", "genre", "reading_order", "source_lang", "glossary_json", "cover_path"}
        updates = {k: v for k, v in fields.items() if k in allowed}
        if not updates:
            return
        updates["updated_at"] = _now_iso()
        cols = ", ".join(f"{k} = ?" for k in updates)
        vals = list(updates.values()) + [series_id]
        with self._connect() as conn:
            conn.execute(f"UPDATE series SET {cols} WHERE id = ?", vals)

    def delete_series(self, series_id: int) -> None:
        with self._connect() as conn:
            conn.execute("DELETE FROM series WHERE id = ?", (series_id,))

    # --- Chapters ---
    def create_chapter(self, series_id: int, title: str) -> int:
        now = _now_iso()
        with self._connect() as conn:
            row = conn.execute(
                "SELECT COALESCE(MAX(chapter_order), 0) + 1 AS next_order FROM chapters WHERE series_id = ?",
                (series_id,),
            ).fetchone()
            next_order = int(row["next_order"])
            cur = conn.execute(
                """
                INSERT INTO chapters (series_id, title, chapter_order, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (series_id, title.strip(), next_order, now, now),
            )
            chapter_id = int(cur.lastrowid)
            conn.execute("UPDATE series SET updated_at = ? WHERE id = ?", (now, series_id))
        self.log_history(series_id, chapter_id, f"Tạo {title.strip()}")
        return chapter_id

    def list_chapters(self, series_id: int) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT c.*,
                       (SELECT COUNT(*) FROM pages p WHERE p.chapter_id = c.id) AS page_count,
                       (SELECT COUNT(*) FROM pages p WHERE p.chapter_id = c.id AND p.translated = 1) AS translated_count
                FROM chapters c
                WHERE c.series_id = ?
                ORDER BY c.chapter_order ASC, c.id ASC
                """,
                (series_id,),
            ).fetchall()
            return [dict(r) for r in rows]

    def get_chapter(self, chapter_id: int) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM chapters WHERE id = ?", (chapter_id,)).fetchone()
            return dict(row) if row else None

    # --- Pages ---
    def add_page(self, chapter_id: int, image_path: str) -> int:
        now = _now_iso()
        with self._connect() as conn:
            row = conn.execute(
                "SELECT COALESCE(MAX(page_order), 0) + 1 AS next_order FROM pages WHERE chapter_id = ?",
                (chapter_id,),
            ).fetchone()
            next_order = int(row["next_order"])
            cur = conn.execute(
                """
                INSERT INTO pages (chapter_id, page_order, image_path, bubbles_json, context_summary, translated, updated_at)
                VALUES (?, ?, ?, '[]', '', 0, ?)
                """,
                (chapter_id, next_order, image_path, now),
            )
            page_id = int(cur.lastrowid)
            chap = conn.execute("SELECT series_id FROM chapters WHERE id = ?", (chapter_id,)).fetchone()
            if chap:
                series_id = int(chap["series_id"])
                series = conn.execute("SELECT cover_path FROM series WHERE id = ?", (series_id,)).fetchone()
                if series and not series["cover_path"]:
                    conn.execute("UPDATE series SET cover_path = ?, updated_at = ? WHERE id = ?", (image_path, now, series_id))
                else:
                    conn.execute("UPDATE series SET updated_at = ? WHERE id = ?", (now, series_id))
            conn.execute("UPDATE chapters SET updated_at = ? WHERE id = ?", (now, chapter_id))
        return page_id

    def list_pages(self, chapter_id: int) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM pages WHERE chapter_id = ? ORDER BY page_order ASC, id ASC",
                (chapter_id,),
            ).fetchall()
            return [dict(r) for r in rows]

    def get_page(self, page_id: int) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM pages WHERE id = ?", (page_id,)).fetchone()
            return dict(row) if row else None

    def save_page_bubbles(
        self,
        page_id: int,
        bubbles: list[dict[str, Any]],
        context_summary: str | None = None,
        translated: bool | None = None,
    ) -> None:
        now = _now_iso()
        with self._connect() as conn:
            if context_summary is None and translated is None:
                conn.execute(
                    "UPDATE pages SET bubbles_json = ?, updated_at = ? WHERE id = ?",
                    (json.dumps(bubbles, ensure_ascii=False), now, page_id),
                )
            else:
                page = conn.execute("SELECT context_summary, translated FROM pages WHERE id = ?", (page_id,)).fetchone()
                if not page:
                    return
                new_ctx = page["context_summary"] if context_summary is None else context_summary
                new_tr = int(page["translated"]) if translated is None else (1 if translated else 0)
                conn.execute(
                    "UPDATE pages SET bubbles_json = ?, context_summary = ?, translated = ?, updated_at = ? WHERE id = ?",
                    (json.dumps(bubbles, ensure_ascii=False), new_ctx, new_tr, now, page_id),
                )

    def delete_page(self, page_id: int) -> None:
        with self._connect() as conn:
            conn.execute("DELETE FROM pages WHERE id = ?", (page_id,))

    # --- History ---
    def log_history(self, series_id: int, chapter_id: int | None, action: str) -> None:
        with self._connect() as conn:
            conn.execute(
                "INSERT INTO history (series_id, chapter_id, action, created_at) VALUES (?, ?, ?, ?)",
                (series_id, chapter_id, action, _now_iso()),
            )

    def list_history(self, limit: int = 30) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT h.*, s.title AS series_title, c.title AS chapter_title
                FROM history h
                JOIN series s ON h.series_id = s.id
                LEFT JOIN chapters c ON h.chapter_id = c.id
                ORDER BY h.id DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
            return [dict(r) for r in rows]

    # --- Usage (aligned with Google AI Studio 00:00 PT reset, per Google account) ---
    def record_usage(
        self,
        provider: str,
        model: str,
        tokens: int = 0,
        prompt_tokens: int = 0,
        candidates_tokens: int = 0,
        thoughts_tokens: int = 0,
        is_manual: int = 0,
        manual_requests: int = 0,
        account_id: str = "default",
        tokens_only: bool = False,
    ) -> None:
        now = datetime.now()
        pt_day = ai_studio_day_key()
        acc = account_id or "default"
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO usage_logs
                    (provider, model, tokens, prompt_tokens, candidates_tokens, thoughts_tokens, is_manual, manual_requests, account_id, tokens_only, day, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    provider,
                    model,
                    max(0, int(tokens)),
                    max(0, int(prompt_tokens)),
                    max(0, int(candidates_tokens)),
                    max(0, int(thoughts_tokens)),
                    1 if is_manual else 0,
                    max(0, int(manual_requests)),
                    acc,
                    1 if tokens_only else 0,
                    pt_day,
                    now.strftime("%Y-%m-%d %H:%M:%S"),
                ),
            )

    def count_usage_today(self, account_id: str = "default") -> int:
        day = ai_studio_day_key()
        acc = account_id or "default"
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT COALESCE(SUM(CASE WHEN is_manual = 1 THEN manual_requests WHEN COALESCE(tokens_only, 0) = 1 THEN 0 ELSE 1 END), 0) AS total
                FROM usage_logs
                WHERE day = ? AND COALESCE(account_id, 'default') = ?
                """,
                (day, acc),
            ).fetchone()
            return int(row["total"]) if row else 0

    def get_tokens_today_by_model(self, account_id: str = "default") -> dict[str, int]:
        day = ai_studio_day_key()
        acc = account_id or "default"
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT model, COALESCE(SUM(tokens), 0) AS total FROM usage_logs WHERE day = ? AND COALESCE(account_id, 'default') = ? GROUP BY model",
                (day, acc),
            ).fetchall()
            return {str(r["model"]): int(r["total"]) for r in rows}

    def get_rpd_today_by_model(self, account_id: str = "default") -> dict[str, int]:
        day = ai_studio_day_key()
        acc = account_id or "default"
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT model, COALESCE(SUM(CASE WHEN is_manual = 1 THEN manual_requests WHEN COALESCE(tokens_only, 0) = 1 THEN 0 ELSE 1 END), 0) AS reqs
                FROM usage_logs
                WHERE day = ? AND COALESCE(account_id, 'default') = ?
                GROUP BY model
                """,
                (day, acc),
            ).fetchall()
            return {str(r["model"]): int(r["reqs"]) for r in rows}

    def get_usage_today_by_model(self, account_id: str = "default") -> dict[str, dict[str, Any]]:
        day = ai_studio_day_key()
        acc = account_id or "default"
        cutoff_60s = (datetime.now() - timedelta(seconds=60)).strftime("%Y-%m-%d %H:%M:%S")
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT
                    model,
                    COALESCE(SUM(tokens), 0) AS total,
                    COALESCE(SUM(prompt_tokens), 0) AS prompt,
                    COALESCE(SUM(candidates_tokens), 0) AS candidates,
                    COALESCE(SUM(thoughts_tokens), 0) AS thoughts,
                    COALESCE(SUM(CASE WHEN is_manual = 1 THEN manual_requests WHEN COALESCE(tokens_only, 0) = 1 THEN 0 ELSE 1 END), 0) AS requests,
                    COALESCE(SUM(CASE WHEN is_manual = 0 AND COALESCE(tokens_only, 0) = 0 AND created_at >= ? THEN 1 ELSE 0 END), 0) AS rpm_60s,
                    COALESCE(SUM(CASE WHEN is_manual = 0 AND created_at >= ? THEN tokens ELSE 0 END), 0) AS tpm_60s,
                    MAX(is_manual) AS has_manual
                FROM usage_logs
                WHERE day = ? AND COALESCE(account_id, 'default') = ?
                GROUP BY model
                """,
                (cutoff_60s, cutoff_60s, day, acc),
            ).fetchall()
            return {
                str(r["model"]): {
                    "total": int(r["total"]),
                    "prompt": int(r["prompt"]),
                    "candidates": int(r["candidates"]),
                    "thoughts": int(r["thoughts"]),
                    "requests": int(r["requests"]),
                    "rpm": int(r["rpm_60s"]),
                    "tpm": int(r["tpm_60s"]),
                    "is_manual": bool(r["has_manual"]),
                }
                for r in rows
            }

    def set_model_usage_override(
        self,
        provider: str,
        model: str,
        total_tokens: int,
        requests: int,
        account_id: str = "default",
    ) -> None:
        day = ai_studio_day_key()
        acc = account_id or "default"
        with self._connect() as conn:
            conn.execute(
                "DELETE FROM usage_logs WHERE day = ? AND model = ? AND COALESCE(account_id, 'default') = ?",
                (day, model, acc),
            )
            if total_tokens > 0 or requests > 0:
                conn.execute(
                    """
                    INSERT INTO usage_logs
                        (provider, model, tokens, prompt_tokens, candidates_tokens, thoughts_tokens, is_manual, manual_requests, account_id, day, created_at)
                    VALUES (?, ?, ?, 0, 0, 0, 1, ?, ?, ?, ?)
                    """,
                    (provider, model, max(0, int(total_tokens)), max(0, int(requests)), acc, day, _now_iso()),
                )
