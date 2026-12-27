"""
Fast Surgical Comic Text Cleaner (No LaMa download needed):
- Uses comictextdetector's exact pixel-level text-stroke mask (dilated slightly around glyphs only!).
- Inside uniform white speech bubbles: crisp pure-white fill strictly on text strokes (preserves bubble outline!).
- Over open art / faces / hair / gray screentones: OpenCV TELEA inpainting strictly on letter strokes
  so eyes, hair strands, and artwork right between letters stay intact!
"""
from __future__ import annotations

from typing import Any, Dict, List

import cv2
import numpy as np


def clean_page_image(
    img_bgr: np.ndarray,
    text_mask: np.ndarray,
    blocks: List[Dict[str, Any]],
    inpaint_radius: int = 3,
) -> np.ndarray:
    if not blocks:
        return img_bgr.copy()

    out = img_bgr.copy()
    h, w = out.shape[:2]

    # Build a combined mask restricted strictly to accepted text blocks (so SFX/ignored areas stay untouched!)
    inpaint_mask = np.zeros((h, w), dtype=np.uint8)
    kernel_small = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    kernel_med = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))

    for blk in blocks:
        pad = 4
        x1 = max(0, blk["x1"] - pad)
        y1 = max(0, blk["y1"] - pad)
        x2 = min(w, blk["x2"] + pad)
        y2 = min(h, blk["y2"] + pad)
        sub = text_mask[y1:y2, x1:x2]
        if np.count_nonzero(sub) == 0:
            continue

        bg_type = blk.get("bg_type", "solid_bubble")
        white_ratio = float(blk.get("white_ratio", 0.0))
        bg_luma = float(blk.get("bg_luma", 255.0))

        if bg_type == "solid_bubble" and white_ratio >= 0.65 and bg_luma >= 210:
            # Crisp white speech bubble: dilate letter strokes slightly and fill pure white (never crosses dark outline!)
            dil = cv2.dilate(sub, kernel_med, iterations=1)
            # Restrict fill inside the bubble's bright interior + original text pixels so black bubble outline stays sharp
            roi = out[y1:y2, x1:x2]
            roi_gray = cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY)
            # Erase all pixels marked as text stroke (sub > 0) AND dilated fringe pixels that aren't thick bubble border
            safe_fill = (sub > 0) | ((dil > 0) & (roi_gray >= 75))
            roi[safe_fill] = (255, 255, 255)
            out[y1:y2, x1:x2] = roi
        else:
            # Open text on artwork / face / dark bubble: add dilated letter strokes to TELEA inpaint mask
            dil = cv2.dilate(sub, kernel_small, iterations=1)
            inpaint_mask[y1:y2, x1:x2] = np.maximum(inpaint_mask[y1:y2, x1:x2], dil)

    if np.count_nonzero(inpaint_mask) > 0:
        out = cv2.inpaint(out, inpaint_mask, inpaintRadius=max(1, int(inpaint_radius)), flags=cv2.INPAINT_TELEA)

    return out
