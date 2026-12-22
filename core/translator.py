from __future__ import annotations

import base64
import io
import json
import re
import time
from pathlib import Path
from typing import Any

import requests
from PIL import Image

from core.config import AppConfig, DEFAULT_MODEL_RPD_LIMITS, FREE_GEMINI_MODELS


class QuotaExceededError(RuntimeError):
    """Raised when the provider reports a free-tier rate/quota limit."""


class TranslationError(RuntimeError):
    """Raised on general API or parsing failures."""


COMIC_TYPE_HINTS = {
    "manga": "Manga Nhật (xưng hô tự nhiên kiểu Nhật: cậu/tớ, anh/em, đàn anh)",
    "manhwa": "Manhwa Hàn (văn phong hiện đại/thợ săn/học đường Hàn: anh/em, tiền bối, hệ thống)",
    "manhua": "Manhua Trung (văn phong Trung/tu tiên/đô thị: ta/ngươi, huynh/đệ, sư huynh)",
    "comic": "Comic Âu Mỹ (văn phong thoại tự nhiên, ngắn gọn, hiện đại)",
}

_MODEL_THINKING_MODE: dict[str, str] = {}
_MODEL_COOLDOWN_UNTIL: dict[tuple[str, str], float] = {}


def sort_bubbles_reading_order(bubbles: list[dict[str, Any]], reading_order: str = "RTL") -> list[dict[str, Any]]:
    if not bubbles:
        return []

    def cy(b: dict[str, Any]) -> float:
        return float(b["y"]) + float(b["h"]) / 2.0

    def cx(b: dict[str, Any]) -> float:
        return float(b["x"]) + float(b["w"]) / 2.0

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


EXCLUDED_MODEL_RE = re.compile(
    r"(embedding|imagen|veo|lyria|tts|transcribe|live|aqa|nano[- ]?banana|image|genie|decision|robotics|computer[- ]?use|audio|gemma[- ]?[123]|antigravity|deep[- ]?research|latest|gemini[- ]?2\.5|gemini[- ]?2\.0|gemini[- ]?1\.5|\bpro\b|argon|carbon|neon|omni|gemini[- ]?3\.7|gemini[- ]?3\.5[- ]?flash(?!-lite)|gemini[- ]?4[- ]?helium)",
    re.I,
)


def is_usable_translation_model(model_id: str, label: str = "") -> bool:
    if not model_id:
        return False
    if model_id in FREE_GEMINI_MODELS:
        return True
    return not EXCLUDED_MODEL_RE.search(f"{model_id} {label}")


def discover_gemini_models(api_key: str) -> list[dict[str, str]]:
    key = api_key.strip()
    if not key:
        raise TranslationError("Chưa nhập Gemini API Key.")
    resp = requests.get(
        f"https://generativelanguage.googleapis.com/v1beta/models?pageSize=100&key={key}",
        timeout=30,
    )
    if not resp.ok:
        raise TranslationError(f"Không quét được danh sách model ({resp.status_code}).")
    data = resp.json()
    out: list[dict[str, str]] = []
    seen: set[str] = set()
    for m in data.get("models", []):
        methods = m.get("supportedGenerationMethods") or []
        if "generateContent" not in methods:
            continue
        mid = str(m.get("name", "")).replace("models/", "")
        label = str(m.get("displayName") or mid)
        if not mid or mid in seen or not is_usable_translation_model(mid, label):
            continue
        seen.add(mid)
        out.append({"id": mid, "label": label})
    return out


def _compress_image_to_base64(
    image_path: str | None = None,
    pil_image: Image.Image | None = None,
    max_width: int = 584,
    quality: int = 58,
    max_height: int | None = 824,
) -> tuple[str, str, int, int]:
    im = pil_image.convert("RGB") if pil_image is not None else Image.open(image_path).convert("RGB")
    orig_w, orig_h = im.size
    is_double = orig_w > orig_h * 1.15
    cap_w = max(max_width, 840) if is_double else max_width
    cap_h = 768 if is_double else max_height
    scale = min(1.0, cap_w / max(1, orig_w))
    if cap_h:
        scale = min(scale, cap_h / max(1, orig_h))
    if scale < 1.0:
        im = im.resize((max(1, int(orig_w * scale)), max(1, int(orig_h * scale))), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, format="JPEG", quality=quality)
    return "image/jpeg", base64.b64encode(buf.getvalue()).decode("ascii"), orig_w, orig_h


def _extract_balanced_json(text: str) -> str:
    start = text.find("{")
    if start == -1:
        return ""
    depth = 0
    in_str = False
    esc = False
    for i in range(start, len(text)):
        ch = text[i]
        if esc:
            esc = False
            continue
        if ch == "\\":
            esc = True
            continue
        if ch == '"':
            in_str = not in_str
            continue
        if in_str:
            continue
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return text[start : i + 1]
    return text[start:]


def _extract_json_object(raw_text: str) -> dict[str, Any]:
    text = raw_text.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text)
        text = re.sub(r"\s*```$", "", text)
    for candidate in (text, _extract_balanced_json(text)):
        if not candidate:
            continue
        try:
            return json.loads(candidate)
        except json.JSONDecodeError:
            repaired = re.sub(r",\s*([}\]])", r"\1", candidate).replace("\u201c", "'").replace("\u201d", "'")
            try:
                return json.loads(repaired)
            except json.JSONDecodeError:
                pass
    raise TranslationError(f"Không đọc được kết quả JSON từ AI:\n{raw_text[:300]}")


_NO_MEDIA_RES_MODELS: set[str] = set()


def _call_gemini_single(
    api_key: str,
    model: str,
    prompt: str,
    mime: str,
    img_b64: str,
    single_bubble: bool = False,
    on_attempt=None,
    retried_caps: set[str] | None = None,
) -> tuple[str, int]:
    tried = retried_caps or set()
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    is_gemma = model.lower().startswith("gemma-")
    think_mode = _MODEL_THINKING_MODE.get(model, "level_minimal")
    use_media_res = (not is_gemma) and (model not in _NO_MEDIA_RES_MODELS)
    gen_cfg: dict[str, Any] = {
        "temperature": 0.2,
        "responseMimeType": "application/json",
        "maxOutputTokens": 450 if single_bubble else (3072 if is_gemma else 2400),
    }
    if think_mode == "level_minimal":
        gen_cfg["thinkingConfig"] = {"thinkingLevel": "MINIMAL"}
    elif think_mode == "budget_zero" and not is_gemma:
        gen_cfg["thinkingConfig"] = {"thinkingBudget": 0}
    if use_media_res:
        gen_cfg["mediaResolution"] = "MEDIA_RESOLUTION_LOW" if single_bubble else "MEDIA_RESOLUTION_MEDIUM"

    payload = {
        "contents": [
            {
                "parts": [
                    {"text": prompt},
                    {"inline_data": {"mime_type": mime, "data": img_b64}},
                ]
            }
        ],
        "generationConfig": gen_cfg,
    }
    if not tried and callable(on_attempt):
        try:
            on_attempt(model)
        except Exception:
            pass
    timeout_sec = 16 if single_bubble else (38 if is_gemma else 25)
    try:
        resp = requests.post(url, params={"key": api_key}, json=payload, timeout=timeout_sec)
    except requests.Timeout as exc:
        raise TranslationError(f"Model {model} phản hồi quá chậm (503 timeout).") from exc
    except requests.RequestException as exc:
        raise TranslationError(f"Lỗi kết nối Gemini API: {exc}") from exc

    if resp.status_code == 400:
        body_low = resp.text.lower()
        if "api_key_invalid" in body_low or "api key not valid" in body_low or "location is not supported" in body_low:
            raise TranslationError(f"Gemini API từ chối cấu hình/key (400): {resp.text[:220]}")
        if use_media_res and "mediaRes" not in tried and ("mediaresolution" in body_low or "media_resolution" in body_low):
            _NO_MEDIA_RES_MODELS.add(model)
            return _call_gemini_single(api_key, model, prompt, mime, img_b64, single_bubble, on_attempt=on_attempt, retried_caps={*tried, "mediaRes"})
        if think_mode == "level_minimal" and "thinkMin" not in tried and ("thinkinglevel" in body_low or "thinking_level" in body_low or "thinkingconfig" in body_low):
            _MODEL_THINKING_MODE[model] = "none" if is_gemma else "budget_zero"
            return _call_gemini_single(api_key, model, prompt, mime, img_b64, single_bubble, on_attempt=on_attempt, retried_caps={*tried, "thinkMin"})
        if think_mode == "budget_zero" and "thinkZero" not in tried and ("thinkingbudget" in body_low or "thinking_budget" in body_low or "thinkingconfig" in body_low):
            _MODEL_THINKING_MODE[model] = "none"
            return _call_gemini_single(api_key, model, prompt, mime, img_b64, single_bubble, on_attempt=on_attempt, retried_caps={*tried, "thinkZero"})

    if not resp.ok and (resp.status_code == 429 or "RESOURCE_EXHAUSTED" in resp.text):
        raise QuotaExceededError(f"Model {model} chạm giới hạn miễn phí (429).")
    if not resp.ok and (resp.status_code in (404, 500, 503) or "UNAVAILABLE" in resp.text):
        raise TranslationError(f"Model {model} tạm không khả dụng ({resp.status_code}).")
    if not resp.ok:
        raise TranslationError(f"Gemini API lỗi ({resp.status_code}): {resp.text[:250]}")

    data = resp.json()
    try:
        parts = data["candidates"][0]["content"]["parts"]
        non_thought = [p.get("text", "") for p in parts if isinstance(p, dict) and not p.get("thought") and p.get("text")]
        out_text = "\n".join(non_thought).strip()
    except (KeyError, IndexError) as exc:
        raise TranslationError(f"Phản hồi Gemini không hợp lệ: {data}") from exc
    if not out_text:
        raise TranslationError(f"Model {model} không trả về nội dung văn bản (finishReason={data.get('candidates', [{}])[0].get('finishReason', '')}).")

    usage = data.get("usageMetadata") or {}
    tokens = int(usage.get("totalTokenCount") or (int(usage.get("promptTokenCount") or 0) + int(usage.get("candidatesTokenCount") or 0)) or 750)
    return out_text, tokens


def _call_gemini_pool(
    cfg: AppConfig,
    prompt: str,
    mime: str,
    img_b64: str,
    single_bubble: bool = False,
    model_usage_today: dict[str, int] | None = None,
    on_attempt=None,
) -> tuple[str, int, str]:
    api_key = cfg.gemini_api_key.strip()
    if not api_key:
        raise TranslationError("Chưa nhập Gemini API Key trong tab Cài đặt.")

    ordered_enabled = []
    enabled_set = set(cfg.enabled_models or FREE_GEMINI_MODELS)
    for m in (cfg.model_order or cfg.enabled_models or FREE_GEMINI_MODELS):
        if m and m in enabled_set and m not in ordered_enabled:
            ordered_enabled.append(m)
    for m in (cfg.enabled_models or []):
        if m and m not in ordered_enabled:
            ordered_enabled.append(m)
    base_chain = list(dict.fromkeys([*ordered_enabled, cfg.gemini_model, *FREE_GEMINI_MODELS]))
    rpd_limits = {**DEFAULT_MODEL_RPD_LIMITS, **(cfg.model_rpd_limits or {})}
    usage = model_usage_today or {}

    def _default_rpd(m: str) -> int:
        return 14400 if m.startswith("gemma-4-") else (500 if "flash-lite" in m else 20)

    # Prioritize models strictly below 90% of their daily RPD limit (matches Google AI Studio!)
    under_90 = [
        m for m in base_chain if m and (usage.get(m, 0) / max(1, rpd_limits.get(m, _default_rpd(m)))) < 0.90
    ]
    between_90_100 = [
        m
        for m in base_chain
        if m and m not in under_90 and (usage.get(m, 0) / max(1, rpd_limits.get(m, _default_rpd(m)))) < 1.0
    ]
    chain = under_90 + between_90_100 if (under_90 or between_90_100) else base_chain

    last_err: Exception | None = None
    now = time.time()

    key_tag = api_key[-12:] if len(api_key) > 12 else api_key
    for model in chain:
        if not model:
            continue
        ck = (key_tag, model)
        if _MODEL_COOLDOWN_UNTIL.get(ck, 0) > now:
            continue
        try:
            text, tokens = _call_gemini_single(api_key, model, prompt, mime, img_b64, single_bubble, on_attempt=on_attempt)
            return text, tokens, model
        except QuotaExceededError as exc:
            last_err = exc
            _MODEL_COOLDOWN_UNTIL[ck] = time.time() + 65
        except TranslationError as exc:
            last_err = exc
            if "404" in str(exc):
                _MODEL_COOLDOWN_UNTIL[ck] = time.time() + 3600
            elif "503" in str(exc) or "500" in str(exc):
                _MODEL_COOLDOWN_UNTIL[ck] = time.time() + 25
            else:
                raise

    raise last_err or QuotaExceededError("Tất cả model miễn phí đang tạm nghỉ/hết lượt. Hãy thử lại sau 1 phút.")


def translate_full_screen_image(
    cfg: AppConfig,
    pil_image: Image.Image,
    model_usage_today: dict[str, int] | None = None,
    on_attempt=None,
) -> tuple[list[dict[str, Any]], int, str]:
    """Auto-detect & translate all comic speech bubbles on a captured Windows screen."""
    mime, img_b64, orig_w, orig_h = _compress_image_to_base64(pil_image=pil_image, max_width=960, quality=74)
    order = cfg.default_reading_order or "RTL"
    type_hint = COMIC_TYPE_HINTS.get(cfg.comic_type, COMIC_TYPE_HINTS["manga"])
    prompt = (
        f"Dịch TOÀN BỘ lời thoại truyện tranh trên màn hình sang TIẾNG VIỆT ({type_hint}; thể loại: {cfg.default_genre}; đọc {order}).\n"
        "Chỉ dịch bong bóng thoại & khung thuyết minh truyện (bỏ qua giao diện trình duyệt, SFX, watermark).\n"
        "box_2d = [ymin,xmin,ymax,xmax] thang 0..1000 ôm sát khối chữ.\n"
        'Trả DUY NHẤT JSON: {"bubbles":[{"id":"1","box_2d":[y1,x1,y2,x2],"text_vi":"..."}]}'
    )
    raw, tokens, model = _call_gemini_pool(
        cfg, prompt, mime, img_b64, single_bubble=False, model_usage_today=model_usage_today, on_attempt=on_attempt
    )
    parsed = _extract_json_object(raw)
    out: list[dict[str, Any]] = []
    for idx, b in enumerate(parsed.get("bubbles") or [], start=1):
        box = b.get("box_2d")
        txt = str(b.get("text_vi") or "").strip()
        if not txt or not isinstance(box, list) or len(box) != 4:
            continue
        ymin, xmin, ymax, xmax = [max(0, min(1000, float(n))) for n in box]
        if ymax < ymin:
            ymin, ymax = ymax, ymin
        if xmax < xmin:
            xmin, xmax = xmax, xmin
        out.append(
            {
                "x": int(round((xmin / 1000.0) * orig_w)),
                "y": int(round((ymin / 1000.0) * orig_h)),
                "w": max(80, int(round(((xmax - xmin) / 1000.0) * orig_w))),
                "h": max(40, int(round(((ymax - ymin) / 1000.0) * orig_h))),
                "text_vi": txt,
            }
        )
    return out, tokens, model


def translate_single_overlay_image(
    cfg: AppConfig,
    pil_image: Image.Image,
    model_usage_today: dict[str, int] | None = None,
    on_attempt=None,
) -> tuple[str, int, str]:
    """Translate a single screen-captured speech bubble image for the Windows Overlay mode."""
    mime, img_b64, _, _ = _compress_image_to_base64(pil_image=pil_image, max_width=384, quality=75)
    prompt = (
        f"Dịch thoại {cfg.comic_type} ({cfg.default_genre}) sang tiếng Việt tự nhiên, không chép tiếng gốc. "
        'Trả JSON: {"text_vi":"..."}'
    )
    raw, tokens, model = _call_gemini_pool(
        cfg, prompt, mime, img_b64, single_bubble=True, model_usage_today=model_usage_today, on_attempt=on_attempt
    )
    parsed = _extract_json_object(raw)
    text_vi = str(parsed.get("text_vi") or "").strip()
    return text_vi, tokens, model


def auto_detect_and_translate_page(
    cfg: AppConfig,
    image_path: str,
    genre: str = "",
    reading_order: str = "",
    prev_context: str = "",
    model_usage_today: dict[str, int] | None = None,
    on_attempt=None,
) -> tuple[list[dict[str, Any]], str, int, str]:
    """Auto-detect all speech bubbles + translate into Vietnamese (MINIMAL thinking + 768px-tile JPEG)."""
    mime, img_b64, orig_w, orig_h = _compress_image_to_base64(image_path=image_path, max_width=584, quality=58, max_height=824)
    order = reading_order or cfg.default_reading_order or "RTL"
    order_label = "R→L" if order.upper() == "RTL" else "L→R"
    type_hint = COMIC_TYPE_HINTS.get(cfg.comic_type, COMIC_TYPE_HINTS["manga"])
    prompt = (
        f"Dịch thoại {cfg.comic_type} ({genre or cfg.default_genre}, đọc {order_label}) sang TIẾNG VIỆT sát nghĩa, tự nhiên ({type_hint}; cấm giữ chữ gốc).\n"
        f"Bối cảnh:{prev_context[:75] or 'đầu'}.\n"
        "Bỏ SFX (boom,clank,ドン,んっ,두근...), watermark, credit/Ko-fi.\n"
        f"r=[y1,x1,y2,x2] (0..1000) ôm sát chữ trong bong bóng; khung nối 2 nhánh (Z/L/2 bầu dính nhau) BẮT BUỘC tách 2 phần tử riêng theo chiều đọc {order_label}.\n"
        'Chữ suy nghĩ nổi trên nền tối/xám (không viền kín) BẮT BUỘC dùng "g":"o".\n'
        'JSON duy nhất: {"b":[{"r":[y1,x1,y2,x2],"g":"s","t":"..."}],"c":"tên+xưng hô ≤10 từ"}'
    )
    raw, tokens, model = _call_gemini_pool(
        cfg, prompt, mime, img_b64, single_bubble=False, model_usage_today=model_usage_today, on_attempt=on_attempt
    )
    parsed = _extract_json_object(raw)

    bubbles: list[dict[str, Any]] = []
    raw_items = parsed.get("b") or parsed.get("bubbles") or []
    for idx, b in enumerate(raw_items, start=1):
        box = b.get("r") or b.get("box_2d")
        text_vi = str(b.get("t") or b.get("text_vi") or "").strip()
        if not text_vi or not isinstance(box, list) or len(box) != 4:
            continue
        ymin, xmin, ymax, xmax = [max(0, min(1000, float(n))) for n in box]
        if ymax < ymin:
            ymin, ymax = ymax, ymin
        if xmax < xmin:
            xmin, xmax = xmax, xmin
        x = int(round((xmin / 1000.0) * orig_w))
        y = int(round((ymin / 1000.0) * orig_h))
        w = max(24, int(round(((xmax - xmin) / 1000.0) * orig_w)))
        h = max(20, int(round(((ymax - ymin) / 1000.0) * orig_h)))
        bg_code = b.get("g") or b.get("bg_type")
        bubbles.append(
            {
                "id": str(b.get("id") or f"b{idx}"),
                "order": idx,
                "x": x,
                "y": y,
                "w": w,
                "h": h,
                "text_orig": "",
                "text_vi": text_vi,
                "bg_mode": "white" if bg_code in ("s", "solid_bubble") else "auto",
                "font_size": cfg.default_font_size,
                "color": "#0A0A0A",
            }
        )

    summary = str(parsed.get("c") or parsed.get("context_summary") or prev_context).strip()
    return bubbles, summary, tokens, model


def translate_page_bubbles(
    cfg: AppConfig,
    image_path: str,
    bubbles: list[dict[str, Any]],
    genre: str = "Hành động / Fantasy",
    reading_order: str = "RTL",
    source_lang: str = "Tự động",
    glossary: list[dict[str, str]] | None = None,
    prev_context: str = "",
    model_usage_today: dict[str, int] | None = None,
    on_attempt=None,
) -> tuple[list[dict[str, Any]], str, int, str]:
    """Translate manually drawn bubbles or auto-detect if none drawn."""
    if not bubbles:
        detected, summary, tokens, used_model = auto_detect_and_translate_page(
            cfg,
            image_path,
            genre,
            reading_order,
            prev_context,
            model_usage_today=model_usage_today,
            on_attempt=on_attempt,
        )
        return detected, summary, tokens, used_model

    ordered = sort_bubbles_reading_order([dict(b) for b in bubbles], reading_order)
    mime, img_b64, _, _ = _compress_image_to_base64(image_path=image_path, max_width=768, quality=72)
    bubble_desc = [{"id": b["id"], "order": b["order"], "bbox_px": [int(b["x"]), int(b["y"]), int(b["w"]), int(b["h"])]} for b in ordered]
    prompt = (
        f"Dịch các khung thoại trong ảnh sang TIẾNG VIỆT tự nhiên ({cfg.comic_type}, {genre}, đọc {reading_order}).\n"
        f"Ngữ cảnh trước: {prev_context[:140] or 'Trang đầu'}.\n"
        'Trả DUY NHẤT JSON: {"items":[{"id":"...","text_vi":"..."}],"context_summary":"1 câu ngắn"}\n'
        f"Khung: {json.dumps(bubble_desc, ensure_ascii=False)}"
    )
    raw, tokens, used_model = _call_gemini_pool(
        cfg, prompt, mime, img_b64, single_bubble=False, model_usage_today=model_usage_today, on_attempt=on_attempt
    )
    parsed = _extract_json_object(raw)
    items_by_id = {str(it.get("id")): it for it in parsed.get("items") or [] if isinstance(it, dict)}
    for b in ordered:
        it = items_by_id.get(str(b["id"]))
        if it and it.get("text_vi"):
            b["text_vi"] = str(it["text_vi"]).strip()
    return ordered, str(parsed.get("context_summary") or prev_context).strip(), tokens, used_model
