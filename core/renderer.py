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


def _clean_bubble_region(
    img_bgr: np.ndarray,
    x: int,
    y: int,
    w: int,
    h: int,
    bg_mode: str,
    bg_type: str = "solid_bubble",
) -> dict[str, Any]:
    """Erase original text inside a bubble while preserving ink outlines and artwork.
    Returns metadata {"is_dark": bool, "use_stroke": bool, "fit_box": (x, y, w, h)}.
    """
    ih, iw = img_bgr.shape[:2]
    x1 = max(0, x)
    y1 = max(0, y)
    x2 = min(iw, x + w)
    y2 = min(ih, y + h)
    meta: dict[str, Any] = {"is_dark": False, "use_stroke": False, "fit_box": (x1, y1, max(1, x2 - x1), max(1, y2 - y1))}
    if x2 <= x1 or y2 <= y1:
        return meta

    roi = img_bgr[y1:y2, x1:x2]
    gray = cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY)

    # Check if this is a dark/black speech bubble (e.g. dark circle with white text)
    cy_l, cx_l = gray.shape[0] // 2, gray.shape[1] // 2
    inner = gray[max(0, cy_l - gray.shape[0] // 4):min(gray.shape[0], cy_l + gray.shape[0] // 4 + 1),
                 max(0, cx_l - gray.shape[1] // 4):min(gray.shape[1], cx_l + gray.shape[1] // 4 + 1)]
    dark_ratio = float(np.mean(inner < 75)) if inner.size else 0.0
    box_area_ratio = (w * h) / max(1.0, float(iw * ih))
    # Giant stylized title logos (>18% of page area) should use floating stroked text, not dark-bubble flood-fill
    if dark_ratio >= 0.45 and box_area_ratio < 0.18:
        meta["is_dark"] = True
        # Flood-fill dark region inside expanded window so we keep the circular/organic bubble shape
        pad_x = max(8, int(w * 0.12))
        pad_y = max(8, int(h * 0.12))
        ex1, ey1 = max(0, x1 - pad_x), max(0, y1 - pad_y)
        ex2, ey2 = min(iw, x2 + pad_x), min(ih, y2 + pad_y)
        eroi = img_bgr[ey1:ey2, ex1:ex2]
        egray = cv2.cvtColor(eroi, cv2.COLOR_BGR2GRAY)
        dark_mask = (egray < 95).astype(np.uint8) * 255
        # Close holes (white Japanese text inside dark bubble)
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (15, 15))
        closed = cv2.morphologyEx(dark_mask, cv2.MORPH_CLOSE, kernel)
        # Keep only the component overlapping the center
        num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(closed, connectivity=8)
        seed_y = min(max(0, (y1 + y2) // 2 - ey1), closed.shape[0] - 1)
        seed_x = min(max(0, (x1 + x2) // 2 - ex1), closed.shape[1] - 1)
        lbl = int(labels[seed_y, seed_x])
        if lbl > 0:
            comp = (labels == lbl).astype(np.uint8) * 255
            # Erode slightly so the bubble's outer edge stays crisp
            comp = cv2.erode(comp, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)), iterations=1)
            eroi[comp > 0] = (24, 24, 24)
            ys, xs = np.where(comp > 0)
            if ys.size and xs.size:
                fx1, fx2 = int(xs.min()) + ex1, int(xs.max()) + ex1
                fy1, fy2 = int(ys.min()) + ey1, int(ys.max()) + ey1
                meta["fit_box"] = (fx1, fy1, max(20, fx2 - fx1), max(20, fy2 - fy1))
        else:
            img_bgr[y1:y2, x1:x2] = (24, 24, 24)
        return meta

    if bg_mode == "inpaint" or bg_type == "action_overlay":
        meta["use_stroke"] = True
        if box_area_ratio < 0.18:
            _, mask = cv2.threshold(gray, 165, 255, cv2.THRESH_BINARY_INV)
            kernel = np.ones((3, 3), np.uint8)
            mask = cv2.dilate(mask, kernel, iterations=2)
            img_bgr[y1:y2, x1:x2] = cv2.inpaint(roi, mask, 3, cv2.INPAINT_TELEA)
        return meta

    if bg_mode == "white":
        img_bgr[y1:y2, x1:x2] = (255, 255, 255)
        return meta

    # "auto" for white/light speech bubbles: connected-component interior mask so ink borders & art stay intact!
    pad_x = max(12, int(w * 0.16))
    pad_y = max(12, int(h * 0.16))
    ex1, ey1 = max(0, x1 - pad_x), max(0, y1 - pad_y)
    ex2, ey2 = min(iw, x2 + pad_x), min(ih, y2 + pad_y)
    eroi = img_bgr[ey1:ey2, ex1:ex2]
    egray = cv2.cvtColor(eroi, cv2.COLOR_BGR2GRAY)

    # White background pixels inside the bubble
    white_bin = (egray > 215).astype(np.uint8) * 255
    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(white_bin, connectivity=4)

    # Pick the largest white component whose pixels overlap the inner 60% of the requested box
    ix1 = max(0, (x1 - ex1) + int(w * 0.2))
    ix2 = min(white_bin.shape[1], (x2 - ex1) - int(w * 0.2))
    iy1 = max(0, (y1 - ey1) + int(h * 0.2))
    iy2 = min(white_bin.shape[0], (y2 - ey1) - int(h * 0.2))
    center_labels = labels[iy1:max(iy1 + 1, iy2), ix1:max(ix1 + 1, ix2)]
    uniq, counts = np.unique(center_labels[center_labels > 0], return_counts=True)

    cleaned = False
    if uniq.size > 0:
        best_lbl = int(uniq[np.argmax(counts)])
        comp = (labels == best_lbl).astype(np.uint8) * 255
        # Guard against leaking into open page background: check how much of the expanded perimeter it touches
        eh, ew = comp.shape
        perim_touch = (
            float(np.mean(comp[0, :] > 0))
            + float(np.mean(comp[-1, :] > 0))
            + float(np.mean(comp[:, 0] > 0))
            + float(np.mean(comp[:, -1] > 0))
        ) / 4.0
        if perim_touch < 0.45:
            # Fill interior holes (the black Japanese text strokes inside this white bubble!)
            contours, _ = cv2.findContours(comp, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            filled = np.zeros_like(comp)
            cv2.drawContours(filled, contours, -1, 255, thickness=cv2.FILLED)
            # Slightly erode by 2px so we NEVER eat the black bubble outline
            safe_mask = cv2.erode(filled, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)), iterations=1)
            eroi[safe_mask > 0] = (255, 255, 255)
            ys, xs = np.where(safe_mask > 0)
            if ys.size and xs.size:
                fx1, fx2 = int(xs.min()) + ex1, int(xs.max()) + ex1
                fy1, fy2 = int(ys.min()) + ey1, int(ys.max()) + ey1
                meta["fit_box"] = (fx1, fy1, max(20, fx2 - fx1), max(20, fy2 - fy1))
            cleaned = True

    if not cleaned:
        # Fallback: soft ellipse fill inside the box so corners don't cut into artwork
        mask = np.zeros((y2 - y1, x2 - x1), dtype=np.uint8)
        cv2.ellipse(
            mask,
            ((x2 - x1) // 2, (y2 - y1) // 2),
            (max(4, (x2 - x1) // 2 - 2), max(4, (y2 - y1) // 2 - 2)),
            0,
            0,
            360,
            255,
            -1,
        )
        roi[mask > 0] = (255, 255, 255)
    return meta


def render_translated_image(
    image_path: str,
    bubbles: list[dict[str, Any]],
    font_path: str = "",
    default_font_size: int = 20,
) -> Image.Image:
    """Return a PIL Image with translated Vietnamese text rendered inside each bubble."""
    pil_src = Image.open(image_path).convert("RGB")
    img_bgr = cv2.cvtColor(np.array(pil_src), cv2.COLOR_RGB2BGR)

    metas: list[dict[str, Any] | None] = []
    for b in bubbles:
        text_vi = str(b.get("text_vi", "")).strip()
        if not text_vi:
            metas.append(None)
            continue
        x, y, w, h = int(b["x"]), int(b["y"]), int(b["w"]), int(b["h"])
        bg_mode = str(b.get("bg_mode", "auto"))
        bg_type = str(b.get("bg_type", "solid_bubble"))
        metas.append(_clean_bubble_region(img_bgr, x, y, w, h, bg_mode, bg_type=bg_type))

    img_rgb = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2RGB)
    out = Image.fromarray(img_rgb)
    draw = ImageDraw.Draw(out)

    for b, meta in zip(bubbles, metas):
        text_vi = str(b.get("text_vi", "")).strip()
        if not text_vi or meta is None:
            continue
        x, y, w, h = meta["fit_box"]
        pad = max(6, int(min(w, h) * 0.12))
        max_w = max(20, w - pad * 2)
        max_h = max(20, h - pad * 2)
        start_size = int(b.get("font_size") or default_font_size)

        font, lines, line_h = _fit_text(draw, text_vi, font_path, max_w, max_h, start_size=start_size)
        total_h = len(lines) * line_h
        cur_y = y + (h - total_h) / 2.0

        text_color = str(b.get("color") or "").strip()
        if not text_color:
            text_color = "#FFFFFF" if meta["is_dark"] else "#111111"
        stroke_w = 3 if meta["use_stroke"] else 0
        stroke_fill = "#111111" if meta["is_dark"] else "#FFFFFF"
        for ln in lines:
            bbox = draw.textbbox((0, 0), ln, font=font)
            tw = bbox[2] - bbox[0]
            tx = x + (w - tw) / 2.0
            if stroke_w:
                draw.text((tx, cur_y), ln, fill=text_color, font=font, stroke_width=stroke_w, stroke_fill=stroke_fill)
            else:
                draw.text((tx, cur_y), ln, fill=text_color, font=font)
            cur_y += line_h

    return out
