"""
Comic Translator Hub — Local AI Backend Server (FastAPI + ONNX Low-RAM/VRAM)
Listens on http://127.0.0.1:8765 for the Chrome Extension.

Features:
- 3 hardware profiles: weak (CPU/Gaming, 0 VRAM), medium (Balanced), strong (High detail)
- Zero eager warmup (~70 MB RAM & 0 VRAM while idle so games like Wuthering Waves run smoothly)
- Auto-idle model unload + gc.collect() to return 100% RAM/VRAM after inactivity
"""
from __future__ import annotations

import base64
from concurrent.futures import ThreadPoolExecutor
import gc
import threading
import time
from typing import Any, Dict, List, Optional

import cv2
import numpy as np
import uvicorn
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from detector import ComicTextDetector, get_preferred_providers
from inpainter import clean_page_image
from ocr_engine import MultiLangComicOCR
from profiles import (
    PROFILES,
    get_profile_spec,
    get_public_profiles,
    load_local_config,
    normalize_profile,
    save_local_config,
)

app = FastAPI(title="Comic Translator Local AI", version="2.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

_model_lock = threading.Lock()
_infer_lock = threading.Lock()
_active_profile: str = load_local_config()["profile"]
_loaded_profile: Optional[str] = None
_detector: Optional[ComicTextDetector] = None
_ocr: Optional[MultiLangComicOCR] = None
_last_used_at: float = 0.0
_inflight: int = 0
_reaper_started: bool = False


def unload_models(reason: str = "idle", require_idle: bool = False) -> bool:
    global _detector, _ocr, _loaded_profile
    with _model_lock:
        if require_idle and _inflight > 0:
            return False
        if _detector is None and _ocr is None:
            return False
        _detector = None
        _ocr = None
        _loaded_profile = None
    gc.collect()
    print(f"[CTH-Local] Unloaded models ({reason}) — RAM/VRAM freed.")
    return True


def _ensure_models_for_profile(profile_name: str) -> tuple[ComicTextDetector, MultiLangComicOCR, Dict[str, Any]]:
    global _detector, _ocr, _loaded_profile
    prof = normalize_profile(profile_name)
    spec = get_profile_spec(prof)
    with _model_lock:
        if _loaded_profile != prof or _detector is None or _ocr is None:
            if _detector is not None or _ocr is not None:
                _detector = None
                _ocr = None
                _loaded_profile = None
                gc.collect()
            t0 = time.perf_counter()
            _detector = ComicTextDetector(
                force_cpu=bool(spec["force_cpu"]),
                intra_threads=int(spec["intra_threads"]),
                inter_threads=int(spec["inter_threads"]),
                low_mem_arena=bool(spec["low_mem_arena"]),
            )
            _ocr = MultiLangComicOCR(
                det_limit_side_len=int(spec["det_limit_side_len"]),
                force_cpu=bool(spec["force_cpu"]),
            )
            _loaded_profile = prof
            print(
                f"[CTH-Local] Loaded profile '{prof}' ({_detector.device_label}, det={spec['det_limit_side_len']}, "
                f"conf={spec['conf_thresh']}) in {(time.perf_counter() - t0):.2f}s"
            )
        return _detector, _ocr, spec


def _idle_reaper_loop() -> None:
    while True:
        time.sleep(10)
        if _inflight > 0:
            continue
        if _detector is None and _ocr is None:
            continue
        prof = _loaded_profile or _active_profile
        spec = get_profile_spec(prof)
        idle_limit = float(spec.get("idle_unload_sec", 90))
        if _last_used_at > 0 and (time.monotonic() - _last_used_at) >= idle_limit:
            unload_models(reason=f"idle {int(idle_limit)}s", require_idle=True)


class AnalyzePageRequest(BaseModel):
    image_base64: str
    comic_type: str = "manga"
    source_lang: str = "Tự động"
    reading_order: str = "RTL"
    clean_image: bool = True
    filter_sfx: bool = True
    profile: Optional[str] = None


class SetProfileRequest(BaseModel):
    profile: str


def _decode_data_url_or_b64(raw: str) -> np.ndarray:
    s = str(raw or "").strip()
    if "," in s and s.startswith("data:"):
        s = s.split(",", 1)[1]
    buf = base64.b64decode(s)
    arr = np.frombuffer(buf, dtype=np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError("Failed to decode image")
    return img


def _encode_jpeg_data_url(img_bgr: np.ndarray, quality: int = 92) -> str:
    ok, enc = cv2.imencode(".jpg", img_bgr, [int(cv2.IMWRITE_JPEG_QUALITY), int(quality)])
    if not ok:
        raise ValueError("Failed to encode cleaned JPEG")
    b64 = base64.b64encode(enc.tobytes()).decode("ascii")
    return f"data:image/jpeg;base64,{b64}"


@app.on_event("startup")
def on_startup() -> None:
    global _reaper_started
    spec = get_profile_spec(_active_profile)
    _, dev_label = get_preferred_providers(force_cpu=bool(spec["force_cpu"]))
    if not _reaper_started:
        _reaper_started = True
        t = threading.Thread(target=_idle_reaper_loop, daemon=True)
        t.start()
    print(
        f"[CTH-Local] Ready (Low-RAM lazy mode) | profile={_active_profile} ({spec['label']}) | "
        f"device={dev_label} | idle=~70MB RAM / 0 VRAM | unload={spec['idle_unload_sec']}s | http://127.0.0.1:8765"
    )


@app.get("/health")
def health() -> Dict[str, Any]:
    # Never trigger model loading on /health so gaming idle RAM stays ~70 MB & 0 VRAM
    spec = get_profile_spec(_active_profile)
    public_spec = get_public_profiles()[_active_profile]
    if _detector is not None:
        device_label = _detector.device_label
    else:
        _, device_label = get_preferred_providers(force_cpu=bool(spec["force_cpu"]))
    return {
        "ok": True,
        "status": "ready",
        "device": device_label,
        "models_loaded": _detector is not None,
        "active_profile": _active_profile,
        "profile_spec": public_spec,
        "profiles": get_public_profiles(),
        "detector": "comictextdetector.pt.onnx",
        "languages": ["en", "ja", "ko", "zh"],
    }


@app.post("/set_profile")
def set_profile(req: SetProfileRequest) -> Dict[str, Any]:
    global _active_profile
    raw = str(req.profile or "").strip().lower()
    if raw not in PROFILES:
        raise HTTPException(status_code=400, detail=f"Invalid profile '{raw}'. Use weak, medium, or strong.")
    _active_profile = normalize_profile(raw)
    save_local_config(_active_profile)
    if _loaded_profile is not None and _loaded_profile != _active_profile:
        unload_models(reason=f"profile switch -> {_active_profile}")
    return {
        "ok": True,
        "active_profile": _active_profile,
        "profile_spec": get_public_profiles()[_active_profile],
    }


@app.post("/unload")
def unload() -> Dict[str, Any]:
    freed = unload_models(reason="manual")
    return {"ok": True, "unloaded": True, "was_loaded": freed}


@app.post("/analyze_page")
def analyze_page(req: AnalyzePageRequest) -> Dict[str, Any]:
    global _inflight, _last_used_at
    t0 = time.perf_counter()
    try:
        img_bgr = _decode_data_url_or_b64(req.image_base64)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid image: {exc}") from exc

    prof = normalize_profile(req.profile or _active_profile)
    orig_h, orig_w = img_bgr.shape[:2]

    with _model_lock:
        _inflight += 1
    try:
      with _infer_lock:
        det, ocr, spec = _ensure_models_for_profile(prof)

        t_det0 = time.perf_counter()
        raw_blocks, text_mask = det.detect(
            img_bgr,
            conf_thresh=float(spec["conf_thresh"]),
            reading_order=req.reading_order,
        )
        t_det_ms = round((time.perf_counter() - t_det0) * 1000, 1)

        t_ocr0 = time.perf_counter()
        allow_ja = bool(spec.get("allow_manga_ocr_ja", True))

        def _ocr_one(blk: Dict[str, Any]) -> str:
            return ocr.recognize_block(
                img_bgr,
                blk,
                source_lang=req.source_lang,
                comic_type=req.comic_type,
                allow_manga_ocr_ja=allow_ja,
            )

        # DirectML/CUDA ONNX sessions are NOT thread-safe under concurrent run() calls!
        # Force sequential OCR on GPU to prevent native crashes (exit code 1, no traceback).
        ocr_workers = 1 if not det.force_cpu else max(1, int(spec.get("ocr_workers", 2)))
        if len(raw_blocks) > 1 and ocr_workers > 1:
            with ThreadPoolExecutor(max_workers=min(ocr_workers, len(raw_blocks))) as pool:
                texts = list(pool.map(_ocr_one, raw_blocks))
        else:
            texts = [_ocr_one(b) for b in raw_blocks]

        kept_blocks: List[Dict[str, Any]] = []
        for blk, txt in zip(raw_blocks, texts):
            if not txt:
                continue
            if req.filter_sfx and ocr.is_noise_or_sfx(txt):
                continue
            blk["text_orig"] = txt
            kept_blocks.append(blk)
        t_ocr_ms = round((time.perf_counter() - t_ocr0) * 1000, 1)

        t_inp0 = time.perf_counter()
        cleaned_data_url = ""
        if req.clean_image and kept_blocks:
            cleaned_bgr = clean_page_image(
                img_bgr,
                text_mask,
                kept_blocks,
                inpaint_radius=int(spec.get("inpaint_radius", 3)),
            )
            cleaned_data_url = _encode_jpeg_data_url(
                cleaned_bgr,
                quality=int(spec.get("jpeg_quality", 92)),
            )
        t_inp_ms = round((time.perf_counter() - t_inp0) * 1000, 1)
        device_label = det.device_label
    finally:
        with _model_lock:
            _inflight = max(0, _inflight - 1)
            _last_used_at = time.monotonic()

    out_blocks = []
    for i, blk in enumerate(kept_blocks, start=1):
        y1 = max(0, min(1000, int(round((blk["y1"] / max(1, orig_h)) * 1000))))
        x1 = max(0, min(1000, int(round((blk["x1"] / max(1, orig_w)) * 1000))))
        y2 = max(0, min(1000, int(round((blk["y2"] / max(1, orig_h)) * 1000))))
        x2 = max(0, min(1000, int(round((blk["x2"] / max(1, orig_w)) * 1000))))
        out_blocks.append(
            {
                "id": f"loc_{i}",
                "order": i,
                "box_2d": [y1, x1, y2, x2],
                "text_orig": blk["text_orig"],
                "bg_type": blk["bg_type"],
                "bg_luma": blk["bg_luma"],
                "is_vertical": blk["is_vertical"],
                "conf": round(blk["conf"], 3),
            }
        )

    total_ms = round((time.perf_counter() - t0) * 1000, 1)
    return {
        "ok": True,
        "profile": prof,
        "imgW": orig_w,
        "imgH": orig_h,
        "device": device_label,
        "blocks": out_blocks,
        "cleaned_image_data_url": cleaned_data_url,
        "timings_ms": {
            "detect": t_det_ms,
            "ocr": t_ocr_ms,
            "inpaint": t_inp_ms,
            "total": total_ms,
        },
    }


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=8765, log_level="info")
