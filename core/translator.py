from __future__ import annotations

import base64
import json
import re
from pathlib import Path
from typing import Any

import requests

from core.config import AppConfig


class QuotaExceededError(RuntimeError):
    """Raised when the provider reports a free-tier rate/quota limit."""


class TranslationError(RuntimeError):
    """Raised on general API or parsing failures."""


def sort_bubbles_reading_order(bubbles: list[dict[str, Any]], reading_order: str = "RTL") -> list[dict[str, Any]]:
    """Sort bubbles into reading order (row-banded top-to-bottom, then RTL or LTR)."""
    if not bubbles:
        return []

    def cy(b: dict[str, Any]) -> float:
        return float(b["y"]) + float(b["h"]) / 2.0

    def cx(b: dict[str, Any]) -> float:
        return float(b["x"]) + float(b["w"]) / 2.0

    # Group into approximate horizontal bands so slight vertical offsets don't swap reading order
    heights = [float(b["h"]) for b in bubbles if float(b["h"]) > 0]
    row_threshold = (sum(heights) / len(heights) * 0.65) if heights else 60.0

    sorted_by_y = sorted(bubbles, key=cy)
    rows: list[list[dict[str, Any]]] = []
    for b in sorted_by_y:
        placed = False
        for row in rows:
            avg_y = sum(cy(item) for item in row) / len(row)
            if abs(cy(b) - avg_y) <= row_threshold:
                row.append(b)
                placed = True
                break
        if not placed:
            rows.append([b])

    ordered: list[dict[str, Any]] = []
    reverse_x = reading_order.upper() == "RTL"
    for row in rows:
        row.sort(key=cx, reverse=reverse_x)
        ordered.extend(row)

    for idx, b in enumerate(ordered, start=1):
        b["order"] = idx
    return ordered


def _encode_image_base64(image_path: str) -> tuple[str, str]:
    path = Path(image_path)
    ext = path.suffix.lower()
    mime = {
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".webp": "image/webp",
    }.get(ext, "image/png")
    data = base64.b64encode(path.read_bytes()).decode("ascii")
    return mime, data


def _extract_json_object(raw_text: str) -> dict[str, Any]:
    text = raw_text.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text)
        text = re.sub(r"\s*```$", "", text)
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        match = re.search(r"\{.*\}", text, re.DOTALL)
        if match:
            return json.loads(match.group(0))
        raise TranslationError(f"Không đọc được kết quả JSON từ AI:\n{raw_text[:400]}")


def _build_prompt(
    bubbles: list[dict[str, Any]],
    genre: str,
    reading_order: str,
    source_lang: str,
    glossary: list[dict[str, str]],
    prev_context: str,
) -> str:
    glossary_lines = []
    for g in glossary:
        src = g.get("source", "").strip()
        dst = g.get("target", "").strip()
        note = g.get("note", "").strip()
        if src and dst:
            glossary_lines.append(f"- {src} => {dst}" + (f" ({note})" if note else ""))
    glossary_block = "\n".join(glossary_lines) if glossary_lines else "(Chưa có)"

    bubble_desc = []
    for b in bubbles:
        bubble_desc.append(
            {
                "id": b["id"],
                "order": b["order"],
                "bbox_px": [int(b["x"]), int(b["y"]), int(b["w"]), int(b["h"])],
                "existing_orig_text": b.get("text_orig", ""),
            }
        )

    order_text = "Phải sang Trái (Manga Nhật)" if reading_order.upper() == "RTL" else "Trái sang Phải (Manhwa/Manhua/Comic)"
    return (
        "Bạn là dịch giả truyện tranh chuyên nghiệp sang tiếng Việt.\n"
        f"- Thể loại / văn phong: {genre}\n"
        f"- Ngôn ngữ gốc: {source_lang}\n"
        f"- Thứ tự đọc: {order_text}\n"
        f"- Ngữ cảnh trang trước: {prev_context or '(Trang đầu / chưa có)'}\n"
        f"- Bảng thuật ngữ & xưng hô bắt buộc:\n{glossary_block}\n\n"
        "Hãy xem ảnh trang truyện và đọc chữ bên trong từng khung thoại theo tọa độ pixel `bbox_px = [x, y, w, h]` dưới đây "
        "(nếu `existing_orig_text` đã có sẵn thì có thể tham khảo nhưng vẫn ưu tiên chữ nhìn thấy trong ảnh).\n"
        "Yêu cầu dịch:\n"
        "1. Dịch TẤT CẢ các khung trong một mạch ngữ cảnh thống nhất (biết ai đang nói, biểu cảm, quan hệ nhân vật).\n"
        "2. Câu dịch tiếng Việt phải tự nhiên, ngắn gọn vừa khung thoại, đúng xưng hô.\n"
        "3. Trả về DUY NHẤT một JSON hợp lệ theo mẫu:\n"
        '{\n'
        '  "items": [{"id": "...", "text_orig": "...", "text_vi": "..."}],\n'
        '  "context_summary": "tóm tắt 1-2 câu diễn biến & xưng hô của trang này để dùng cho trang sau"\n'
        '}\n\n'
        f"Danh sách khung:\n{json.dumps(bubble_desc, ensure_ascii=False, indent=2)}"
    )


def translate_page_bubbles(
    cfg: AppConfig,
    image_path: str,
    bubbles: list[dict[str, Any]],
    genre: str = "Học đường",
    reading_order: str = "RTL",
    source_lang: str = "Tự động",
    glossary: list[dict[str, str]] | None = None,
    prev_context: str = "",
) -> tuple[list[dict[str, Any]], str]:
    if not bubbles:
        return [], prev_context

    ordered = sort_bubbles_reading_order([dict(b) for b in bubbles], reading_order)
    prompt = _build_prompt(ordered, genre, reading_order, source_lang, glossary or [], prev_context)
    mime, img_b64 = _encode_image_base64(image_path)

    if cfg.provider == "gemini":
        raw = _call_gemini(cfg, prompt, mime, img_b64)
    else:
        raw = _call_openai_compatible(cfg, prompt, mime, img_b64)

    parsed = _extract_json_object(raw)
    items_by_id = {str(item.get("id")): item for item in parsed.get("items", []) if isinstance(item, dict)}

    for b in ordered:
        item = items_by_id.get(str(b["id"]))
        if item:
            if item.get("text_orig"):
                b["text_orig"] = str(item["text_orig"]).strip()
            if item.get("text_vi"):
                b["text_vi"] = str(item["text_vi"]).strip()

    new_summary = str(parsed.get("context_summary", prev_context)).strip()
    return ordered, new_summary


def _call_gemini(cfg: AppConfig, prompt: str, mime: str, img_b64: str) -> str:
    if not cfg.gemini_api_key.strip():
        raise TranslationError("Chưa nhập Gemini API Key. Hãy mở Cài đặt để dán API Key miễn phí từ Google AI Studio.")

    url = f"https://generativelanguage.googleapis.com/v1beta/models/{cfg.gemini_model}:generateContent"
    payload = {
        "contents": [
            {
                "parts": [
                    {"text": prompt},
                    {"inline_data": {"mime_type": mime, "data": img_b64}},
                ]
            }
        ],
        "generationConfig": {
            "temperature": 0.3,
            "responseMimeType": "application/json",
        },
    }
    try:
        resp = requests.post(url, params={"key": cfg.gemini_api_key.strip()}, json=payload, timeout=90)
    except requests.RequestException as exc:
        raise TranslationError(f"Lỗi kết nối Gemini API: {exc}") from exc

    if resp.status_code == 429 or "RESOURCE_EXHAUSTED" in resp.text:
        raise QuotaExceededError(
            "Đã chạm giới hạn miễn phí của Gemini API (lỗi 429 / RESOURCE_EXHAUSTED). "
            "Hãy nghỉ vài phút hoặc chờ sang ngày mai. Không nên bật thanh toán nếu bạn chỉ muốn dùng miễn phí."
        )
    if not resp.ok:
        raise TranslationError(f"Gemini API lỗi ({resp.status_code}): {resp.text[:300]}")

    data = resp.json()
    try:
        return data["candidates"][0]["content"]["parts"][0]["text"]
    except (KeyError, IndexError) as exc:
        raise TranslationError(f"Phản hồi Gemini không hợp lệ: {data}") from exc


def _call_openai_compatible(cfg: AppConfig, prompt: str, mime: str, img_b64: str) -> str:
    if not cfg.openai_api_key.strip():
        raise TranslationError("Chưa nhập OpenAI API Key trong Cài đặt.")

    base = cfg.openai_base_url.rstrip("/")
    url = f"{base}/chat/completions"
    payload = {
        "model": cfg.openai_model,
        "temperature": 0.3,
        "messages": [
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": prompt},
                    {"type": "image_url", "image_url": {"url": f"data:{mime};base64,{img_b64}"}},
                ],
            }
        ],
    }
    headers = {"Authorization": f"Bearer {cfg.openai_api_key.strip()}", "Content-Type": "application/json"}
    try:
        resp = requests.post(url, headers=headers, json=payload, timeout=90)
    except requests.RequestException as exc:
        raise TranslationError(f"Lỗi kết nối API: {exc}") from exc

    if resp.status_code == 429:
        raise QuotaExceededError("Đã chạm giới hạn lượt gọi API (lỗi 429). Vui lòng thử lại sau.")
    if not resp.ok:
        raise TranslationError(f"API lỗi ({resp.status_code}): {resp.text[:300]}")

    data = resp.json()
    try:
        return data["choices"][0]["message"]["content"]
    except (KeyError, IndexError) as exc:
        raise TranslationError(f"Phản hồi API không hợp lệ: {data}") from exc
