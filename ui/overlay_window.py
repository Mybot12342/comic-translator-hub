from __future__ import annotations

import io
from typing import Callable

from PIL import Image
from PySide6.QtCore import QBuffer, QIODevice, QPoint, QRect, Qt, QThread, Signal
from PySide6.QtGui import QColor, QGuiApplication, QPainter, QPen
from PySide6.QtWidgets import QHBoxLayout, QLabel, QPushButton, QVBoxLayout, QWidget

from core.config import AppConfig
from core.translator import translate_full_screen_image, translate_single_overlay_image


def _pixmap_to_pil(pixmap) -> Image.Image:
    qbuf = QBuffer()
    qbuf.open(QIODevice.OpenModeFlag.WriteOnly)
    pixmap.save(qbuf, "PNG")
    data = bytes(qbuf.data())
    return Image.open(io.BytesIO(data)).convert("RGB")


class _TranslateWorker(QThread):
    finishedOk = Signal(str, int, str)
    failed = Signal(str)
    requestAttempt = Signal(str)

    def __init__(self, cfg: AppConfig, pil_img: Image.Image, model_usage_today: dict[str, int] | None = None) -> None:
        super().__init__()
        self._cfg = cfg
        self._pil_img = pil_img
        self._model_usage_today = model_usage_today

    def run(self) -> None:
        try:
            text_vi, tokens, model = translate_single_overlay_image(
                self._cfg,
                self._pil_img,
                model_usage_today=self._model_usage_today,
                on_attempt=self.requestAttempt.emit,
            )
            self.finishedOk.emit(text_vi, tokens, model)
        except Exception as exc:
            self.failed.emit(str(exc))


class FloatingOverlayBubble(QWidget):
    """Frameless always-on-top Vietnamese translation bubble placed directly over the screen."""

    def __init__(self, rect: QRect, parent=None) -> None:
        super().__init__(parent)
        self.setWindowFlags(
            Qt.WindowType.FramelessWindowHint
            | Qt.WindowType.WindowStaysOnTopHint
            | Qt.WindowType.Tool
        )
        self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground, False)
        self.setStyleSheet(
            """
            FloatingOverlayBubble {
                background-color: #FFFFFF;
                border: 2px solid #2563EB;
                border-radius: 10px;
            }
            """
        )
        self.setGeometry(
            rect.x(),
            rect.y(),
            max(140, rect.width()),
            max(64, rect.height()),
        )
        self._drag_offset: QPoint | None = None

        lay = QVBoxLayout(self)
        lay.setContentsMargins(8, 4, 8, 6)
        lay.setSpacing(2)

        top = QHBoxLayout()
        self.meta_lbl = QLabel("Đang dịch...")
        self.meta_lbl.setStyleSheet("color: #64748B; font-size: 9px; border: none;")
        top.addWidget(self.meta_lbl)
        top.addStretch()

        close_btn = QPushButton("×")
        close_btn.setFixedSize(18, 18)
        close_btn.setStyleSheet(
            "background: #EF4444; color: white; border: none; border-radius: 9px; font-weight: bold; font-size: 11px;"
        )
        close_btn.clicked.connect(self.close)
        top.addWidget(close_btn)
        lay.addLayout(top)

        self.text_lbl = QLabel("Đang dịch khung thoại...")
        self.text_lbl.setWordWrap(True)
        self.text_lbl.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.text_lbl.setStyleSheet(
            "color: #0A0A0A; font-weight: bold; font-size: 13px; border: none; background: transparent;"
        )
        lay.addWidget(self.text_lbl, 1)

    def set_result(self, text_vi: str, tokens: int, model: str) -> None:
        self.text_lbl.setText(text_vi.upper() if text_vi else "(Không thấy chữ)")
        self.meta_lbl.setText(f"{model.replace('gemini-', '')} • {tokens} token")
        self.adjustSize()

    def set_error(self, message: str) -> None:
        self.text_lbl.setText(f"Lỗi: {message[:120]}")
        self.text_lbl.setStyleSheet("color: #DC2626; font-weight: bold; font-size: 11px; border: none;")
        self.meta_lbl.setText("Lỗi dịch")

    def mousePressEvent(self, event) -> None:
        if event.button() == Qt.MouseButton.LeftButton:
            self._drag_offset = event.globalPosition().toPoint() - self.frameGeometry().topLeft()
            event.accept()

    def mouseMoveEvent(self, event) -> None:
        if self._drag_offset is not None:
            self.move(event.globalPosition().toPoint() - self._drag_offset)
            event.accept()

    def mouseReleaseEvent(self, event) -> None:
        self._drag_offset = None


class ScreenOverlaySelector(QWidget):
    """Full-screen translucent crosshair selector to drag & translate any bubble on Windows."""

    def __init__(
        self,
        cfg_getter: Callable[[], AppConfig],
        on_tokens_used: Callable[[int, str], None] | None = None,
        usage_getter: Callable[[], dict[str, int]] | None = None,
        on_request_attempt: Callable[[str], None] | None = None,
    ) -> None:
        super().__init__()
        self._get_cfg = cfg_getter
        self._on_tokens_used = on_tokens_used
        self._get_usage = usage_getter
        self._on_request_attempt = on_request_attempt
        self._origin: QPoint | None = None
        self._current: QPoint | None = None
        self._bubbles: list[FloatingOverlayBubble] = []
        self._workers: list[_TranslateWorker] = []

        self.setWindowFlags(
            Qt.WindowType.FramelessWindowHint
            | Qt.WindowType.WindowStaysOnTopHint
            | Qt.WindowType.Tool
        )
        self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground, True)
        self.setCursor(Qt.CursorShape.CrossCursor)

        screen = QGuiApplication.primaryScreen()
        if screen:
            self.setGeometry(screen.geometry())

    def clear_all_bubbles(self) -> None:
        for b in list(self._bubbles):
            b.close()
        self._bubbles.clear()

    def paintEvent(self, event) -> None:
        painter = QPainter(self)
        painter.fillRect(self.rect(), QColor(15, 23, 42, 42))

        # Top helper banner
        banner = QRect(self.width() // 2 - 240, 18, 480, 34)
        painter.setPen(Qt.PenStyle.NoPen)
        painter.setBrush(QColor(15, 23, 42, 225))
        painter.drawRoundedRect(banner, 10, 10)
        painter.setPen(QColor("#F8FAFC"))
        painter.drawText(
            banner,
            Qt.AlignmentFlag.AlignCenter,
            "⌖ OVERLAY DỊCH MÀN HÌNH: Kéo chuột khoanh khung thoại • Nhấn ESC để thoát",
        )

        if self._origin and self._current:
            rect = QRect(self._origin, self._current).normalized()
            painter.setPen(QPen(QColor("#38BDF8"), 2, Qt.PenStyle.DashLine))
            painter.setBrush(QColor(56, 189, 248, 45))
            painter.drawRect(rect)

    def mousePressEvent(self, event) -> None:
        if event.button() == Qt.MouseButton.LeftButton:
            self._origin = event.position().toPoint()
            self._current = self._origin
            self.update()

    def mouseMoveEvent(self, event) -> None:
        if self._origin is not None:
            self._current = event.position().toPoint()
            self.update()

    def mouseReleaseEvent(self, event) -> None:
        if event.button() != Qt.MouseButton.LeftButton or self._origin is None:
            return
        rect = QRect(self._origin, event.position().toPoint()).normalized()
        self._origin = None
        self._current = None
        self.update()

        if rect.width() < 20 or rect.height() < 16:
            return

        # Hide selector momentarily so we grab clean screen pixels underneath
        self.hide()
        QGuiApplication.processEvents()
        screen = QGuiApplication.primaryScreen()
        if not screen:
            return
        global_rect = QRect(self.mapToGlobal(rect.topLeft()), rect.size())
        grabbed = screen.grabWindow(0, global_rect.x(), global_rect.y(), global_rect.width(), global_rect.height())
        pil_img = _pixmap_to_pil(grabbed)

        bubble = FloatingOverlayBubble(global_rect)
        bubble.show()
        self._bubbles.append(bubble)

        usage_today = self._get_usage() if self._get_usage else None
        worker = _TranslateWorker(self._get_cfg(), pil_img, model_usage_today=usage_today)
        if self._on_request_attempt:
            worker.requestAttempt.connect(self._on_request_attempt)
        worker.finishedOk.connect(lambda txt, tok, mod, b=bubble: self._handle_done(b, txt, tok, mod))
        worker.failed.connect(lambda err, b=bubble: b.set_error(err))
        self._workers.append(worker)
        worker.start()

    def _handle_done(self, bubble: FloatingOverlayBubble, text_vi: str, tokens: int, model: str) -> None:
        bubble.set_result(text_vi, tokens, model)
        if self._on_tokens_used:
            self._on_tokens_used(tokens, model)

    def keyPressEvent(self, event) -> None:
        if event.key() == Qt.Key.Key_Escape:
            self.hide()
            event.accept()


class _FullScreenWorker(QThread):
    finishedOk = Signal(list, int, str)
    failed = Signal(str)
    requestAttempt = Signal(str)

    def __init__(self, cfg: AppConfig, pil_img: Image.Image, model_usage_today: dict[str, int] | None = None) -> None:
        super().__init__()
        self._cfg = cfg
        self._pil_img = pil_img
        self._model_usage_today = model_usage_today

    def run(self) -> None:
        try:
            bubbles, tokens, model = translate_full_screen_image(
                self._cfg,
                self._pil_img,
                model_usage_today=self._model_usage_today,
                on_attempt=self.requestAttempt.emit,
            )
            self.finishedOk.emit(bubbles, tokens, model)
        except Exception as exc:
            self.failed.emit(str(exc))


class FloatingDesktopBar(QWidget):
    """Extension-style always-on-top draggable toolbar for translating web/screen comics on Windows."""

    def __init__(
        self,
        selector: ScreenOverlaySelector,
        cfg_getter: Callable[[], AppConfig],
        on_open_hub: Callable[[], None],
        on_tokens_used: Callable[[int, str], None] | None = None,
        usage_getter: Callable[[], dict[str, int]] | None = None,
        on_request_attempt: Callable[[str], None] | None = None,
    ) -> None:
        super().__init__()
        self._selector = selector
        self._get_cfg = cfg_getter
        self._on_open_hub = on_open_hub
        self._on_tokens_used = on_tokens_used
        self._get_usage = usage_getter
        self._on_request_attempt = on_request_attempt
        self._drag_offset: QPoint | None = None
        self._bubbles_visible = True
        self._workers: list[_FullScreenWorker] = []

        self.setWindowFlags(
            Qt.WindowType.FramelessWindowHint
            | Qt.WindowType.WindowStaysOnTopHint
            | Qt.WindowType.Tool
        )
        self.setStyleSheet(
            """
            FloatingDesktopBar {
                background-color: #0F172A;
                border: 1px solid #334155;
                border-radius: 14px;
            }
            QPushButton {
                background-color: #1E293B;
                color: #F8FAFC;
                border: none;
                border-radius: 8px;
                padding: 6px 11px;
                font-weight: bold;
                font-size: 12px;
            }
            QPushButton:hover { background-color: #334155; }
            """
        )

        lay = QHBoxLayout(self)
        lay.setContentsMargins(10, 7, 10, 7)
        lay.setSpacing(6)

        self.full_btn = QPushButton("⚡ Dịch màn hình")
        self.full_btn.setStyleSheet("background-color: #2563EB; color: white;")
        self.full_btn.clicked.connect(self._translate_full_screen)
        lay.addWidget(self.full_btn)

        self.region_btn = QPushButton("⌖ Từng khung")
        self.region_btn.clicked.connect(self._open_region_selector)
        lay.addWidget(self.region_btn)

        self.toggle_btn = QPushButton("Dịch")
        self.toggle_btn.setStyleSheet("background-color: #16A34A; color: white;")
        self.toggle_btn.clicked.connect(self._toggle_bubbles)
        lay.addWidget(self.toggle_btn)

        clear_btn = QPushButton("Xóa khung")
        clear_btn.clicked.connect(self._selector.clear_all_bubbles)
        lay.addWidget(clear_btn)

        hub_btn = QPushButton("Hub")
        hub_btn.clicked.connect(self._on_open_hub)
        lay.addWidget(hub_btn)

        close_btn = QPushButton("✕")
        close_btn.setFixedWidth(28)
        close_btn.setStyleSheet("background-color: #1E293B; color: #FCA5A5;")
        close_btn.clicked.connect(self.hide)
        lay.addWidget(close_btn)

        self.adjustSize()
        screen = QGuiApplication.primaryScreen()
        if screen:
            geo = screen.availableGeometry()
            self.move(geo.right() - self.width() - 24, geo.bottom() - self.height() - 24)

    def _open_region_selector(self) -> None:
        self._selector.showFullScreen()
        self._selector.raise_()
        self._selector.activateWindow()

    def _toggle_bubbles(self) -> None:
        self._bubbles_visible = not self._bubbles_visible
        for b in self._selector._bubbles:
            b.setVisible(self._bubbles_visible)
        self.toggle_btn.setText("Dịch" if self._bubbles_visible else "Gốc")
        self.toggle_btn.setStyleSheet(
            "background-color: #16A34A; color: white;" if self._bubbles_visible else "background-color: #334155; color: #E2E8F0;"
        )

    def _translate_full_screen(self) -> None:
        screen = QGuiApplication.primaryScreen()
        if not screen:
            return
        self._selector.clear_all_bubbles()
        self.hide()
        QGuiApplication.processEvents()
        geo = screen.geometry()
        grabbed = screen.grabWindow(0, geo.x(), geo.y(), geo.width(), geo.height())
        pil_img = _pixmap_to_pil(grabbed)
        self.show()

        self.full_btn.setEnabled(False)
        self.full_btn.setText("Đang dịch...")
        usage_today = self._get_usage() if self._get_usage else None
        worker = _FullScreenWorker(self._get_cfg(), pil_img, model_usage_today=usage_today)
        if self._on_request_attempt:
            worker.requestAttempt.connect(self._on_request_attempt)
        worker.finishedOk.connect(self._on_full_done)
        worker.failed.connect(self._on_full_err)
        self._workers.append(worker)
        worker.start()

    def _on_full_done(self, bubbles: list, tokens: int, model: str) -> None:
        self.full_btn.setEnabled(True)
        self.full_btn.setText("⚡ Dịch màn hình")
        for b in bubbles:
            rect = QRect(int(b["x"]), int(b["y"]), int(b["w"]), int(b["h"]))
            ov = FloatingOverlayBubble(rect)
            ov.set_result(str(b.get("text_vi", "")), tokens, model)
            ov.show()
            self._selector._bubbles.append(ov)
        if self._on_tokens_used:
            self._on_tokens_used(tokens, model)

    def _on_full_err(self, err: str) -> None:
        self.full_btn.setEnabled(True)
        self.full_btn.setText("⚡ Dịch màn hình")
        rect = QRect(self.x(), max(20, self.y() - 90), 320, 75)
        ov = FloatingOverlayBubble(rect)
        ov.set_error(err)
        ov.show()
        self._selector._bubbles.append(ov)

    def mousePressEvent(self, event) -> None:
        if event.button() == Qt.MouseButton.LeftButton:
            self._drag_offset = event.globalPosition().toPoint() - self.frameGeometry().topLeft()
            event.accept()

    def mouseMoveEvent(self, event) -> None:
        if self._drag_offset is not None:
            self.move(event.globalPosition().toPoint() - self._drag_offset)
            event.accept()

    def mouseReleaseEvent(self, event) -> None:
        self._drag_offset = None
