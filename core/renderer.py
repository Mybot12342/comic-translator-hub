from __future__ import annotations

import os
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont


def find_vietnamese_font(preferred_path: str = "") -> str:
    """Return a font path that supports Vietnamese glyphs on Windows."""
    candidates = []
    if preferred_path:
        candidates.append(preferred_path)

    # Bundled Vietnamese comic font (Mali Bold from chrome_extension or PyInstaller bundle)
    app_root = Path(__file__).resolve().parent.parent
    candidates.extend(
        [
            str(app_root / "chrome_extension" / "assets" / "fonts" / "ComicDialogue.ttf"),
            str(app_root / "assets" / "fonts" / "ComicDialogue.ttf"),
            str(app_root / "assets" / "fonts" / "NotoSans-Bold.ttf"),
            str(app_root / "assets" / "fonts" / "NotoSans-Regular.ttf"),
        ]
    )

    win_fonts = Path(os.environ.get("WINDIR", r"C:\Windows")) / "Fonts"
    candidates.extend(
        [
            str(win_fonts / "segoeui.ttf"),
            str(win_fonts / "arial.ttf"),
            str(win_fonts / "tahoma.ttf"),
            str(win_fonts / "calibri.ttf"),
        ]
    )

    for c in candidates:
        if c and Path(c).exists():
            return c
    return ""


def _load_font(font_path: str, size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    resolved = find_vietnamese_font(font_path)
    if resolved:
        try:
            return ImageFont.truetype(resolved, size=size)
        except OSError:
            pass
    return ImageFont.load_default()


def _wrap_text(draw: ImageDraw.ImageDraw, text: str, font: ImageFont.ImageFont, max_width: int) -> list[str]:
    words = text.split()
    if not words:
        return []
    lines: list[str] = []
    current = words[0]
    for word in words[1:]:
        candidate = f"{current} {word}"
        bbox = draw.textbbox((0, 0), candidate, font=font)
        if (bbox[2] - bbox[0]) <= max_width:
            current = candidate
        else:
            lines.append(current)
            current = word
    lines.append(current)
    return lines


def _fit_text(
    draw: ImageDraw.ImageDraw,
    text: str,
    font_path: str,
    max_width: int,
    max_height: int,
    start_size: int = 22,
    min_size: int = 10,
) -> tuple[ImageFont.ImageFont, list[str], int]:
    size = max(min_size, start_size)
    best_font = _load_font(font_path, min_size)
    best_lines = [text]
    best_line_h = min_size + 4

    while size >= min_size:
        font = _load_font(font_path, size)
        lines: list[str] = []
        for para in text.splitlines():
            para = para.strip()
            if not para:
                lines.append("")
            else:
                lines.extend(_wrap_text(draw, para, font, max_width))

        line_h = int(size * 1.28)
        total_h = len(lines) * line_h
        max_line_w = 0
        for ln in lines:
            bbox = draw.textbbox((0, 0), ln, font=font)
            max_line_w = max(max_line_w, bbox[2] - bbox[0])

        best_font, best_lines, best_line_h = font, lines, line_h
        if total_h <= max_height and max_line_w <= max_width:
            return best_font, best_lines, best_line_h
        size -= 1

    return best_font, best_lines, best_line_h


def _clean_bubble_region(img_bgr: np.ndarray, x: int, y: int, w: int, h: int, bg_mode: str) -> None:
    ih, iw = img_bgr.shape[:2]
    x1 = max(0, x)
    y1 = max(0, y)
    x2 = min(iw, x + w)
    y2 = min(ih, y + h)
    if x2 <= x1 or y2 <= y1:
        return

    if bg_mode == "white":
        img_bgr[y1:y2, x1:x2] = (255, 255, 255)
        return

    if bg_mode == "inpaint":
        roi = img_bgr[y1:y2, x1:x2]
        gray = cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY)
        _, mask = cv2.threshold(gray, 200, 255, cv2.THRESH_BINARY_INV)
        kernel = np.ones((3, 3), np.uint8)
        mask = cv2.dilate(mask, kernel, iterations=2)
        img_bgr[y1:y2, x1:x2] = cv2.inpaint(roi, mask, 3, cv2.INPAINT_TELEA)
        return

    # "auto": estimate border median color; if bright/uniform fill solid, else light fill
    roi = img_bgr[y1:y2, x1:x2]
    border_pixels = np.concatenate([roi[0, :], roi[-1, :], roi[:, 0], roi[:, -1]], axis=0)
    median_color = np.median(border_pixels, axis=0).astype(np.uint8)
    img_bgr[y1:y2, x1:x2] = median_color


def render_translated_image(
    image_path: str,
    bubbles: list[dict[str, Any]],
    font_path: str = "",
    default_font_size: int = 20,
) -> Image.Image:
    """Return a PIL Image with translated Vietnamese text rendered inside each bubble."""
    pil_src = Image.open(image_path).convert("RGB")
    img_bgr = cv2.cvtColor(np.array(pil_src), cv2.COLOR_RGB2BGR)

    for b in bubbles:
        text_vi = str(b.get("text_vi", "")).strip()
        if not text_vi:
            continue
        x, y, w, h = int(b["x"]), int(b["y"]), int(b["w"]), int(b["h"])
        bg_mode = str(b.get("bg_mode", "auto"))
        _clean_bubble_region(img_bgr, x, y, w, h, bg_mode)

    img_rgb = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2RGB)
    out = Image.fromarray(img_rgb)
    draw = ImageDraw.Draw(out)

    for b in bubbles:
        text_vi = str(b.get("text_vi", "")).strip()
        if not text_vi:
            continue
        x, y, w, h = int(b["x"]), int(b["y"]), int(b["w"]), int(b["h"])
        pad = max(4, int(min(w, h) * 0.08))
        max_w = max(20, w - pad * 2)
        max_h = max(20, h - pad * 2)
        start_size = int(b.get("font_size") or default_font_size)

        font, lines, line_h = _fit_text(draw, text_vi, font_path, max_w, max_h, start_size=start_size)
        total_h = len(lines) * line_h
        cur_y = y + (h - total_h) / 2.0

        text_color = str(b.get("color", "#111111"))
        for ln in lines:
            bbox = draw.textbbox((0, 0), ln, font=font)
            tw = bbox[2] - bbox[0]
            tx = x + (w - tw) / 2.0
            draw.text((tx, cur_y), ln, fill=text_color, font=font)
            cur_y += line_h

    return out
