"""
Multi-language Local OCR Engine for Comics (English, Japanese Raw, Korean Manhwa, Chinese Manhua).
100% ONNX-based (runs smoothly on DirectML RTX 3070 / CPU with zero PyTorch bloat!):
  - English & Chinese: RapidOCR PP-OCRv4 (built-in, instant startup)
  - Korean Manhwa: PP-OCR Korean ONNX rec (12.8MB, lazy-downloaded on first Korean request)
  - Japanese Raw: mayocream/manga-ocr-onnx (lazy-downloaded on first Japanese Raw request)
"""
from __future__ import annotations

import os
import re
import threading
import urllib.request
from typing import Dict, List, Optional, Tuple

import cv2
import numpy as np
import onnxruntime as ort
from rapidocr_onnxruntime import RapidOCR

from detector import MODEL_DIR, get_preferred_providers

EN_REC_URL = "https://huggingface.co/monkt/paddleocr-onnx/resolve/main/languages/english/rec.onnx"
EN_DICT_URL = "https://huggingface.co/monkt/paddleocr-onnx/resolve/main/languages/english/dict.txt"

KO_REC_URL = "https://huggingface.co/monkt/paddleocr-onnx/resolve/main/languages/korean/rec.onnx"
KO_DICT_URL = "https://huggingface.co/monkt/paddleocr-onnx/resolve/main/languages/korean/dict.txt"

JA_BASE_URL = "https://huggingface.co/mayocream/manga-ocr-onnx/resolve/main"
JA_FILES = [
    ("encoder_model.onnx", f"{JA_BASE_URL}/encoder_model.onnx"),
    ("decoder_model.onnx", f"{JA_BASE_URL}/decoder_model.onnx"),
    ("vocab.txt", f"{JA_BASE_URL}/vocab.txt"),
]

SFX_NOISE_RE = re.compile(
    r"^(?:[*~•·\-–—\s]*(?:z{2,}|crack|cracks|br{2,}|slam|ka-?slam|bam|tap|vrr+|pshu+|shh+|"
    r"rattling|plap|shake|thump|clack|click|beep|drip|swish|whoosh|thud|bonk|smack|snap|pop|"
    r"creak|rustle|ding|ring|buzz|hum+|sizzle|splash|boom|bang|pow|wham|clank|clang|shuffle|"
    r"step|stomp|knock|yawn|y+a{3,}[a-z]{0,4}|snore|gasp|gulp|sigh|huff|puff|pant|sniff|ba-?dump|doki|"
    r"fwip|fwoosh|shing|zoom|skid|screech|crunch|squish|plop|boing|boop)[!?.,…*~]*\s*)+$",
    re.IGNORECASE,
)


def _download_if_missing(url: str, dst: str, min_bytes: int = 1000) -> str:
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    if not os.path.exists(dst) or os.path.getsize(dst) < min_bytes:
        print(f"[CTH-Local][OCR] Downloading {os.path.basename(dst)}...")
        urllib.request.urlretrieve(url, dst)
    return dst


class MangaOcrOnnx:
    """Pure-ONNX Japanese Manga OCR (handles vertical & horizontal Japanese manga text + furigana)."""

    def __init__(self, force_cpu: bool = False) -> None:
        self.dir = os.path.join(MODEL_DIR, "manga_ocr_onnx")
        enc_path = _download_if_missing(JA_FILES[0][1], os.path.join(self.dir, JA_FILES[0][0]), 10_000_000)
        dec_path = _download_if_missing(JA_FILES[1][1], os.path.join(self.dir, JA_FILES[1][0]), 10_000_000)
        vocab_path = _download_if_missing(JA_FILES[2][1], os.path.join(self.dir, JA_FILES[2][0]), 1000)

        with open(vocab_path, "r", encoding="utf-8") as f:
            self.vocab = [line.rstrip("\r\n") for line in f]
        self.token_to_id = {tok: idx for idx, tok in enumerate(self.vocab)}
        self.cls_id = self.token_to_id.get("[CLS]", 2)
        self.sep_id = self.token_to_id.get("[SEP]", 3)

        providers, _ = get_preferred_providers(force_cpu=force_cpu)
        sess_opts = ort.SessionOptions()
        sess_opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        sess_opts.enable_cpu_mem_arena = False
        sess_opts.enable_mem_pattern = False
        self._lock = threading.Lock()
        self.encoder = ort.InferenceSession(enc_path, sess_options=sess_opts, providers=providers)
        self.decoder = ort.InferenceSession(dec_path, sess_options=sess_opts, providers=providers)
        self.enc_in = self.encoder.get_inputs()[0].name
        self.dec_ins = [i.name for i in self.decoder.get_inputs()]

    def recognize(self, crop_bgr: np.ndarray, max_len: int = 96) -> str:
        gray = cv2.cvtColor(crop_bgr, cv2.COLOR_BGR2GRAY)
        rgb = cv2.cvtColor(gray, cv2.COLOR_GRAY2RGB)
        resized = cv2.resize(rgb, (224, 224), interpolation=cv2.INTER_LINEAR)
        x = (resized.astype(np.float32) / 255.0 - 0.5) / 0.5
        x = np.transpose(x, (2, 0, 1))[None, ...]

        with self._lock:
            enc_hidden = self.encoder.run(None, {self.enc_in: x})[0]
            token_ids = [self.cls_id]
            for _ in range(max_len):
                inp_ids = np.array([token_ids], dtype=np.int64)
                feed: Dict[str, np.ndarray] = {}
                for name in self.dec_ins:
                    if "input_ids" in name:
                        feed[name] = inp_ids
                    elif "encoder_hidden" in name:
                        feed[name] = enc_hidden
                logits = self.decoder.run(None, feed)[0]
                next_id = int(np.argmax(logits[0, -1]))
                if next_id == self.sep_id:
                    break
                token_ids.append(next_id)
                if len(token_ids) >= 24 and len(token_ids) % 8 == 0:
                    if len(set(token_ids[-24:])) <= 4:
                        break

        pieces = []
        for tid in token_ids[1:]:
            if 0 <= tid < len(self.vocab):
                tok = self.vocab[tid]
                if tok in ("[PAD]", "[UNK]", "[CLS]", "[SEP]"):
                    continue
                pieces.append(tok[2:] if tok.startswith("##") else tok)
        out = "".join(pieces).strip()
        # Trim runaway greedy repetition loops (e.g. giant promo boxes on cover pages)
        m_rep = re.search(r"(.{3,20}?)\1{3,}", out)
        if m_rep:
            out = out[: m_rep.start()].strip()
        return out


class MultiLangComicOCR:
    def __init__(self, det_limit_side_len: int = 640, force_cpu: bool = False) -> None:
        self.det_limit_side_len = max(320, int(det_limit_side_len))
        self.force_cpu = bool(force_cpu)
        # Strictly lazy-load every OCR engine so only the needed language model occupies RAM/VRAM!
        self.rapid_default: Optional[RapidOCR] = None
        self.rapid_english: Optional[RapidOCR] = None
        self.rapid_korean: Optional[RapidOCR] = None
        self.manga_ocr_ja: Optional[MangaOcrOnnx] = None

    def _get_default_ocr(self) -> RapidOCR:
        if self.rapid_default is None:
            self.rapid_default = RapidOCR(use_cls=False, det_limit_side_len=self.det_limit_side_len)
        return self.rapid_default

    def _get_english_ocr(self) -> RapidOCR:
        if self.rapid_english is None:
            en_dir = os.path.join(MODEL_DIR, "english_ocr")
            rec_path = _download_if_missing(EN_REC_URL, os.path.join(en_dir, "rec.onnx"), 500_000)
            dict_path = _download_if_missing(EN_DICT_URL, os.path.join(en_dir, "dict.txt"), 100)
            self.rapid_english = RapidOCR(
                use_cls=False,
                det_limit_side_len=self.det_limit_side_len,
                rec_model_path=rec_path,
                rec_keys_path=dict_path,
            )
        return self.rapid_english

    def _get_korean_ocr(self) -> RapidOCR:
        if self.rapid_korean is None:
            ko_dir = os.path.join(MODEL_DIR, "korean_ocr")
            rec_path = _download_if_missing(KO_REC_URL, os.path.join(ko_dir, "rec.onnx"), 1_000_000)
            dict_path = _download_if_missing(KO_DICT_URL, os.path.join(ko_dir, "dict.txt"), 1000)
            self.rapid_korean = RapidOCR(
                use_cls=False,
                det_limit_side_len=self.det_limit_side_len,
                rec_model_path=rec_path,
                rec_keys_path=dict_path,
            )
        return self.rapid_korean

    def _get_japanese_ocr(self) -> MangaOcrOnnx:
        if self.manga_ocr_ja is None:
            self.manga_ocr_ja = MangaOcrOnnx(force_cpu=self.force_cpu)
        return self.manga_ocr_ja

    @staticmethod
    def _clean_joined_text(lines: List[Tuple[List[List[float]], str, float]]) -> str:
        if not lines:
            return ""
        # Group into horizontal visual rows using true vertical overlap (>= 50% of shorter box height)
        items = []
        for box, txt, conf in lines:
            t = str(txt or "").strip()
            if not t or float(conf or 0) < 0.42:
                continue
            xs = [p[0] for p in box]
            ys = [p[1] for p in box]
            items.append((min(ys), max(ys), min(xs), max(xs), t))
        if not items:
            return ""

        items.sort(key=lambda it: ((it[0] + it[1]) / 2.0, it[2]))
        rows: List[List[Tuple[float, float, float, float, str]]] = []
        for it in items:
            placed = False
            for row in rows:
                r_y1 = min(x[0] for x in row)
                r_y2 = max(x[1] for x in row)
                ov = min(it[1], r_y2) - max(it[0], r_y1)
                min_h = max(1.0, min(it[1] - it[0], r_y2 - r_y1))
                if ov / min_h >= 0.48:
                    row.append(it)
                    placed = True
                    break
            if not placed:
                rows.append([it])

        rows.sort(key=lambda row: min(x[0] for x in row))
        parts: List[str] = []
        for row in rows:
            row.sort(key=lambda x: x[2])
            parts.append(" ".join(x[4] for x in row))

        # Rejoin hyphenated line-wraps cleanly: "CHAMPI-" + "ONSHIP" -> "CHAMPIONSHIP"
        joined = parts[0]
        for nxt in parts[1:]:
            if re.search(r"[A-Za-z]-$", joined) and re.match(r"^[A-Za-z]", nxt):
                joined = joined[:-1] + nxt
            else:
                joined = f"{joined} {nxt}"
        return re.sub(r"\s+", " ", joined).strip()

    @staticmethod
    def _is_cjk_jp(text: str) -> bool:
        return bool(re.search(r"[\u3040-\u30ff]", text))

    @staticmethod
    def _has_cjk(text: str) -> bool:
        return bool(re.search(r"[\u3040-\u30ff\u4e00-\u9fff]", text))

    @staticmethod
    def _is_clean_english(text: str) -> bool:
        s = str(text or "").strip()
        if not s or re.search(r"[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]", s):
            return False
        words = re.findall(r"[A-Za-z]{2,}", s)
        if not words:
            return False
        non_space = re.sub(r"\s+", "", s)
        alpha_ratio = sum(ch.isalpha() for ch in non_space) / max(1, len(non_space))
        return alpha_ratio >= 0.55 and (len(words) >= 2 or len(words[0]) >= 3)

    def recognize_block(
        self,
        img_bgr: np.ndarray,
        block: Dict,
        source_lang: str = "auto",
        comic_type: str = "manga",
        allow_manga_ocr_ja: bool = True,
    ) -> str:
        h, w = img_bgr.shape[:2]
        pad = 8
        x1 = max(0, block["x1"] - pad)
        y1 = max(0, block["y1"] - pad)
        x2 = min(w, block["x2"] + pad)
        y2 = min(h, block["y2"] + pad)
        crop = img_bgr[y1:y2, x1:x2]
        if crop.size == 0 or crop.shape[0] < 8 or crop.shape[1] < 8:
            return ""
        # Add clean border padding so RapidOCR DBNet never clips edge letters like "OH MY" or "Ah, right."
        border_val = (255, 255, 255) if float(block.get("bg_luma", 255)) >= 180 else (20, 20, 20)
        crop_padded = cv2.copyMakeBorder(crop, 12, 12, 12, 12, cv2.BORDER_CONSTANT, value=border_val)

        lang_norm = str(source_lang or "auto").lower()
        ctype = str(comic_type or "manga").lower()
        is_auto = "tự động" in lang_norm or lang_norm == "auto"
        is_manga = ctype in ("manga", "4koma")

        # 1. Explicit Japanese Raw mode
        if any(k in lang_norm for k in ("nhật", "nhat", "ja", "jp")):
            if allow_manga_ocr_ja:
                try:
                    return self._get_japanese_ocr().recognize(crop)
                except Exception as exc:
                    print(f"[CTH-Local][OCR] manga-ocr fallback: {exc}")
            res, _ = self._get_default_ocr()(crop_padded)
            return self._clean_joined_text(res or [])

        # 2. Explicit Korean Manhwa mode
        if any(k in lang_norm for k in ("hàn", "han", "ko", "kr")):
            try:
                res, _ = self._get_korean_ocr()(crop_padded)
                txt = self._clean_joined_text(res or [])
                if txt:
                    return txt
            except Exception as exc:
                print(f"[CTH-Local][OCR] korean-ocr fallback: {exc}")

        # 3. Explicit Chinese Manhua mode
        if any(k in lang_norm for k in ("trung", "zh", "cn")):
            res, _ = self._get_default_ocr()(crop_padded)
            return self._clean_joined_text(res or [])

        # 4. Auto mode on Japanese-style vertical manga blocks -> go straight to MangaOcrOnnx!
        # Prevents Chinese/English OCR from mangling JP laughs (ハハハ), kanji-only (絶賛盗掘中), or short kana (いいや).
        if is_auto and is_manga and allow_manga_ocr_ja and block.get("is_vertical"):
            try:
                ja_txt = self._get_japanese_ocr().recognize(crop)
                if ja_txt:
                    return ja_txt
            except Exception as exc:
                print(f"[CTH-Local][OCR] vertical manga-ocr fallback: {exc}")

        # 5. Non-vertical on non-manga (e.g. Manhwa/Comic) or explicit English -> try English OCR lazily first
        if not is_manga and not block.get("is_vertical"):
            try:
                res_en, _ = self._get_english_ocr()(crop_padded)
                txt_en = self._clean_joined_text(res_en or [])
                if self._is_clean_english(txt_en):
                    return txt_en
            except Exception as exc:
                print(f"[CTH-Local][OCR] english-ocr fallback: {exc}")

        # 6. Default RapidOCR (bilingual Chinese/Kanji + English)
        res, _ = self._get_default_ocr()(crop_padded)
        txt = self._clean_joined_text(res or [])

        # Pure punctuation/symbols like "!?" or "..." — return right away
        if txt and re.fullmatch(r"[\s.…!?؟¡¿,\-~—–·•★☆♪♫♡♥*0-9]+", txt):
            return txt

        # 7. Auto-language upgrade when source_lang == "Tự động"
        if is_auto:
            if is_manga and allow_manga_ocr_ja:
                # If RapidOCR clearly read clean English (e.g. translated MangaDex chapter), refine with English OCR
                if self._is_clean_english(txt):
                    try:
                        res_en, _ = self._get_english_ocr()(crop_padded)
                        txt_en = self._clean_joined_text(res_en or [])
                        if self._is_clean_english(txt_en):
                            return txt_en
                    except Exception:
                        pass
                    return txt
                # Otherwise (CJK/kana/kanji/empty/garbled square JP bubble) -> route to MangaOcrOnnx!
                if self._is_cjk_jp(txt) or self._has_cjk(txt) or not txt or len(txt) <= 12:
                    try:
                        ja_txt = self._get_japanese_ocr().recognize(crop)
                        if ja_txt:
                            return ja_txt
                    except Exception:
                        pass
            elif ctype == "manhwa" and not self._is_clean_english(txt):
                try:
                    ko_res, _ = self._get_korean_ocr()(crop_padded)
                    ko_txt = self._clean_joined_text(ko_res or [])
                    if ko_txt and re.search(r"[\uac00-\ud7af]", ko_txt):
                        return ko_txt
                except Exception:
                    pass

        return txt

    @staticmethod
    def is_noise_or_sfx(text: str) -> bool:
        s = str(text or "").strip()
        if not s:
            return True
        if re.fullmatch(r"[\s.…!?؟¡¿,\-~—–·•★☆♪♫♡♥*<>()\[\]{}0-9]+", s):
            return True
        if len(s) <= 22 and SFX_NOISE_RE.match(s):
            return True
        return False
