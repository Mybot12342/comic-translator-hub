"""
Neural Comic Text & Speech Bubble Detector using comictextdetector.pt.onnx
Runs on DirectML (RTX 3070 GPU on Windows) with automatic CPU fallback.
Outputs exact text-block bounding boxes + pixel-level text-stroke segmentation mask.
"""
from __future__ import annotations

import os
import urllib.request
from typing import Any, Dict, List, Tuple

import cv2
import numpy as np
import onnxruntime as ort

MODEL_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "models")
CTD_FILENAME = "comictextdetector.pt.onnx"
CTD_URL = "https://github.com/zyddnys/manga-image-translator/releases/download/beta-0.3/comictextdetector.pt.onnx"


def get_preferred_providers(force_cpu: bool = False) -> Tuple[List[str], str]:
    if force_cpu:
        return ["CPUExecutionProvider"], "CPU (Low-RAM)"
    avail = ort.get_available_providers()
    if "CUDAExecutionProvider" in avail:
        return ["CUDAExecutionProvider", "CPUExecutionProvider"], "CUDA GPU"
    if "DmlExecutionProvider" in avail:
        return ["DmlExecutionProvider", "CPUExecutionProvider"], "DirectML GPU (RTX)"
    return ["CPUExecutionProvider"], "CPU"


def ensure_ctd_model() -> str:
    os.makedirs(MODEL_DIR, exist_ok=True)
    path = os.path.join(MODEL_DIR, CTD_FILENAME)
    if not os.path.exists(path) or os.path.getsize(path) < 10_000_000:
        print(f"[CTH-Local] Downloading {CTD_FILENAME} (~90MB)...")
        urllib.request.urlretrieve(CTD_URL, path)
    return path


def _letterbox(img: np.ndarray, new_shape: int = 1024) -> Tuple[np.ndarray, float, int, int]:
    h, w = img.shape[:2]
    r = min(new_shape / h, new_shape / w)
    new_w, new_h = int(round(w * r)), int(round(h * r))
    resized = cv2.resize(img, (new_w, new_h), interpolation=cv2.INTER_AREA if r < 1 else cv2.INTER_LINEAR)
    pad_w = new_shape - new_w
    pad_h = new_shape - new_h
    padded = cv2.copyMakeBorder(resized, 0, pad_h, 0, pad_w, cv2.BORDER_CONSTANT, value=(0, 0, 0))
    return padded, r, new_w, new_h


def _nms_xyxy(boxes: np.ndarray, scores: np.ndarray, iou_thresh: float = 0.35) -> List[int]:
    if len(boxes) == 0:
        return []
    x1, y1, x2, y2 = boxes[:, 0], boxes[:, 1], boxes[:, 2], boxes[:, 3]
    areas = np.maximum(0.0, x2 - x1) * np.maximum(0.0, y2 - y1)
    order = scores.argsort()[::-1]
    keep: List[int] = []
    while order.size > 0:
        i = int(order[0])
        keep.append(i)
        if order.size == 1:
            break
        xx1 = np.maximum(x1[i], x1[order[1:]])
        yy1 = np.maximum(y1[i], y1[order[1:]])
        xx2 = np.minimum(x2[i], x2[order[1:]])
        yy2 = np.minimum(y2[i], y2[order[1:]])
        inter = np.maximum(0.0, xx2 - xx1) * np.maximum(0.0, yy2 - yy1)
        iou = inter / np.maximum(1e-6, areas[i] + areas[order[1:]] - inter)
        order = order[1:][iou <= iou_thresh]
    return keep


class ComicTextDetector:
    def __init__(
        self,
        force_cpu: bool = False,
        intra_threads: int = 0,
        inter_threads: int = 1,
        low_mem_arena: bool = True,
    ) -> None:
        self.model_path = ensure_ctd_model()
        self.force_cpu = bool(force_cpu)
        providers, self.device_label = get_preferred_providers(force_cpu=self.force_cpu)
        sess_opts = ort.SessionOptions()
        sess_opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        if low_mem_arena:
            sess_opts.enable_cpu_mem_arena = False
            sess_opts.enable_mem_pattern = False
        if intra_threads and int(intra_threads) > 0:
            sess_opts.intra_op_num_threads = int(intra_threads)
        if inter_threads and int(inter_threads) > 0:
            sess_opts.inter_op_num_threads = int(inter_threads)
        self.session = ort.InferenceSession(self.model_path, sess_options=sess_opts, providers=providers)
        self.input_name = self.session.get_inputs()[0].name
        self.input_size = 1024

    def detect(
        self,
        img_bgr: np.ndarray,
        conf_thresh: float = 0.28,
        nms_thresh: float = 0.35,
        reading_order: str = "RTL",
    ) -> Tuple[List[Dict[str, Any]], np.ndarray]:
        """
        Returns:
          blocks: list of detected text-block dicts sorted in reading order
          text_mask: uint8 (H, W) binary mask (0 or 255) of exact text strokes on the original image
        """
        orig_h, orig_w = img_bgr.shape[:2]
        img_rgb = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2RGB)
        padded, ratio, new_w, new_h = _letterbox(img_rgb, self.input_size)

        blob = padded.astype(np.float32) / 255.0
        blob = np.transpose(blob, (2, 0, 1))[None, ...]  # [1, 3, 1024, 1024]

        blks_out, seg_out, _det_out = self.session.run(None, {self.input_name: blob})

        # 1. Extract pixel-level text-stroke mask resized back to original (H, W)
        seg_map = seg_out[0, 0, :new_h, :new_w]
        seg_prob = cv2.resize(seg_map, (orig_w, orig_h), interpolation=cv2.INTER_LINEAR)
        text_mask = (seg_prob > 0.32).astype(np.uint8) * 255

        # 2. Decode YOLO text-block detections: [cx, cy, w, h, obj_conf, cls0, cls1]
        preds = blks_out[0]
        obj_conf = preds[:, 4]
        valid_idx = obj_conf >= conf_thresh
        preds = preds[valid_idx]

        blocks: List[Dict[str, Any]] = []
        if len(preds) > 0:
            cls_scores = preds[:, 5:] * preds[:, 4:5]
            cls_ids = np.argmax(cls_scores, axis=1)
            scores = cls_scores[np.arange(len(preds)), cls_ids]
            keep_mask = scores >= conf_thresh
            preds = preds[keep_mask]
            cls_ids = cls_ids[keep_mask]
            scores = scores[keep_mask]

        if len(preds) > 0:
            cx = preds[:, 0] / ratio
            cy = preds[:, 1] / ratio
            bw = preds[:, 2] / ratio
            bh = preds[:, 3] / ratio
            x1 = np.clip(cx - bw / 2.0, 0, orig_w - 1)
            y1 = np.clip(cy - bh / 2.0, 0, orig_h - 1)
            x2 = np.clip(cx + bw / 2.0, 1, orig_w)
            y2 = np.clip(cy + bh / 2.0, 1, orig_h)
            xyxy = np.stack([x1, y1, x2, y2], axis=1)

            keep = _nms_xyxy(xyxy, scores, iou_thresh=nms_thresh)
            gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY)

            for idx in keep:
                bx1, by1, bx2, by2 = [int(round(v)) for v in xyxy[idx]]
                w = bx2 - bx1
                h = by2 - by1
                if w < 14 or h < 14:
                    continue
                # Verify there are actual predicted text-stroke pixels inside this block (prevents blank false positives!)
                sub_mask = text_mask[by1:by2, bx1:bx2]
                mask_px = int(np.count_nonzero(sub_mask))
                if mask_px < 18:
                    continue

                # Classify background type using BOTH interior non-text pixels AND an outer halo ring
                # (prevents white-outlined open text over faces/eyes from being misclassified as solid_bubble!)
                sub_gray = gray[by1:by2, bx1:bx2]
                bg_pixels = sub_gray[sub_mask == 0]
                if bg_pixels.size < 16:
                    bg_pixels = sub_gray.ravel()
                bg_luma = float(np.median(bg_pixels))
                white_ratio = float(np.mean(bg_pixels >= 215))
                dark_ratio = float(np.mean(bg_pixels <= 85))
                bg_std = float(np.std(bg_pixels))

                ring_pad = 10
                rx1 = max(0, bx1 - ring_pad)
                ry1 = max(0, by1 - ring_pad)
                rx2 = min(orig_w, bx2 + ring_pad)
                ry2 = min(orig_h, by2 + ring_pad)
                ring_gray = gray[ry1:ry2, rx1:rx2]
                ring_mask = np.ones_like(ring_gray, dtype=bool)
                ring_mask[(by1 - ry1):(by2 - ry1), (bx1 - rx1):(bx2 - rx1)] = False
                ring_pixels = ring_gray[ring_mask]
                ring_white = float(np.mean(ring_pixels >= 215)) if ring_pixels.size > 0 else white_ratio

                if white_ratio >= 0.80 and ring_white >= 0.58 and bg_luma >= 220 and bg_std <= 42:
                    bg_type = "solid_bubble"
                elif dark_ratio >= 0.75 and bg_std <= 34:
                    bg_type = "solid_bubble"
                else:
                    bg_type = "action_overlay"

                blocks.append(
                    {
                        "x1": bx1,
                        "y1": by1,
                        "x2": bx2,
                        "y2": by2,
                        "w": w,
                        "h": h,
                        "cx": (bx1 + bx2) / 2.0,
                        "cy": (by1 + by2) / 2.0,
                        "conf": float(scores[idx]),
                        "is_vertical": bool(int(cls_ids[idx]) == 1 and h > w * 1.15),
                        "mask_px": mask_px,
                        "bg_type": bg_type,
                        "bg_luma": round(bg_luma, 1),
                        "white_ratio": round(white_ratio, 3),
                    }
                )

        # Remove duplicate blocks heavily contained inside a larger block
        blocks = self._dedupe_contained_blocks(blocks)

        # Sort in manga RTL or LTR reading order
        is_rtl = str(reading_order or "RTL").upper() == "RTL"
        band_h = max(80.0, orig_h * 0.14)
        blocks.sort(key=lambda b: (int(b["cy"] // band_h), -b["cx"] if is_rtl else b["cx"]))

        return blocks, text_mask

    @staticmethod
    def _dedupe_contained_blocks(blocks: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        if len(blocks) <= 1:
            return blocks
        # Prefer higher-confidence or larger boxes when one box is >= 80% inside another
        ordered = sorted(blocks, key=lambda b: (b["w"] * b["h"], b["conf"]), reverse=True)
        kept: List[Dict[str, Any]] = []
        for cand in ordered:
            c_area = max(1, cand["w"] * cand["h"])
            contained = False
            for k in kept:
                ix1 = max(cand["x1"], k["x1"])
                iy1 = max(cand["y1"], k["y1"])
                ix2 = min(cand["x2"], k["x2"])
                iy2 = min(cand["y2"], k["y2"])
                inter = max(0, ix2 - ix1) * max(0, iy2 - iy1)
                if inter / c_area >= 0.78:
                    contained = True
                    break
            if not contained:
                kept.append(cand)
        return kept
