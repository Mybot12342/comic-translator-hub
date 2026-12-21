from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, as_completed
import json
from pathlib import Path
from typing import Any

from PySide6.QtCore import Qt, Signal
from PySide6.QtGui import QImage
from PySide6.QtWidgets import (
    QApplication,
    QComboBox,
    QFileDialog,
    QFrame,
    QHBoxLayout,
    QInputDialog,
    QLabel,
    QListWidget,
    QListWidgetItem,
    QMessageBox,
    QPushButton,
    QSpinBox,
    QSplitter,
    QTextEdit,
    QVBoxLayout,
    QWidget,
)

from core.config import AppConfig
from core.database import Database
from core.renderer import render_translated_image
from core.translator import (
    QuotaExceededError,
    TranslationError,
    auto_detect_and_translate_page,
    sort_bubbles_reading_order,
    translate_page_bubbles,
)
from core.usage_tracker import UsageTracker
from ui.canvas_view import ComicCanvasView


def _pil_to_qimage(pil_img) -> QImage:
    rgb = pil_img.convert("RGB")
    data = rgb.tobytes("raw", "RGB")
    qimg = QImage(data, rgb.width, rgb.height, rgb.width * 3, QImage.Format.Format_RGB888)
    return qimg.copy()


class EditorView(QWidget):
    backToHubRequested = Signal()
    usageUpdated = Signal()

    def __init__(self, db: Database, cfg_getter, tracker: UsageTracker, parent=None) -> None:
        super().__init__(parent)
        self.db = db
        self._get_cfg = cfg_getter
        self.tracker = tracker

        self.current_series: dict[str, Any] | None = None
        self.current_chapter_id: int | None = None
        self.current_page_id: int | None = None
        self.current_image_path: str = ""
        self.bubbles: list[dict[str, Any]] = []
        self.selected_bubble_id: str | None = None
        self.preview_mode = False

        self._build_ui()

    def _build_ui(self) -> None:
        root = QVBoxLayout(self)
        root.setContentsMargins(10, 10, 10, 10)
        root.setSpacing(8)

        # Top toolbar
        bar = QHBoxLayout()
        back_btn = QPushButton("← Hub")
        back_btn.clicked.connect(self.backToHubRequested.emit)
        bar.addWidget(back_btn)

        self.series_label = QLabel("Chưa chọn bộ truyện")
        self.series_label.setStyleSheet("font-weight: bold; font-size: 14px; color: #F8FAFC;")
        bar.addWidget(self.series_label)

        self.chapter_combo = QComboBox()
        self.chapter_combo.setMinimumWidth(140)
        self.chapter_combo.currentIndexChanged.connect(self._on_chapter_changed)
        bar.addWidget(self.chapter_combo)

        new_chap_btn = QPushButton("+ Chapter")
        new_chap_btn.clicked.connect(self._add_chapter)
        bar.addWidget(new_chap_btn)

        bar.addStretch()

        add_img_btn = QPushButton("+ Thêm ảnh")
        add_img_btn.clicked.connect(self._add_images_dialog)
        bar.addWidget(add_img_btn)

        self.sort_btn = QPushButton("Sắp xếp thứ tự")
        self.sort_btn.clicked.connect(self._sort_bubbles)
        bar.addWidget(self.sort_btn)

        self.translate_btn = QPushButton("Dịch trang này")
        self.translate_btn.setStyleSheet("background-color: #2563EB; color: white; font-weight: bold; padding: 6px 14px; border-radius: 6px;")
        self.translate_btn.clicked.connect(self._translate_current_page)
        bar.addWidget(self.translate_btn)

        self.translate_all_btn = QPushButton("⚡ Dịch cả chapter")
        self.translate_all_btn.setStyleSheet("background-color: #4F46E5; color: white; font-weight: bold; padding: 6px 12px; border-radius: 6px;")
        self.translate_all_btn.clicked.connect(self._translate_whole_chapter)
        bar.addWidget(self.translate_all_btn)

        self.preview_btn = QPushButton("Xem bản dịch")
        self.preview_btn.setCheckable(True)
        self.preview_btn.toggled.connect(self._toggle_preview)
        bar.addWidget(self.preview_btn)

        export_btn = QPushButton("Xuất ảnh")
        export_btn.clicked.connect(self._export_current_page)
        bar.addWidget(export_btn)

        root.addLayout(bar)

        # Main splitter
        splitter = QSplitter(Qt.Orientation.Horizontal)

        # Left: page list
        left = QFrame()
        left.setFixedWidth(180)
        left.setStyleSheet("background-color: #1E293B; border-radius: 8px;")
        left_lay = QVBoxLayout(left)
        left_lay.addWidget(QLabel("Danh sách trang"))
        self.page_list = QListWidget()
        self.page_list.currentRowChanged.connect(self._on_page_selected)
        left_lay.addWidget(self.page_list)
        hint_lbl = QLabel("Kéo thả ảnh PNG/JPG vào khung giữa để thêm nhanh.")
        hint_lbl.setWordWrap(True)
        hint_lbl.setStyleSheet("color: #94A3B8; font-size: 11px;")
        left_lay.addWidget(hint_lbl)
        splitter.addWidget(left)

        # Center: canvas
        self.canvas = ComicCanvasView()
        self.canvas.bubblesChanged.connect(self._on_bubbles_changed)
        self.canvas.bubbleSelected.connect(self._on_canvas_bubble_selected)
        self.canvas.filesDropped.connect(self._add_image_paths)
        splitter.addWidget(self.canvas)

        # Right: bubble editor
        right = QFrame()
        right.setFixedWidth(310)
        right.setStyleSheet("background-color: #1E293B; border-radius: 8px;")
        right_lay = QVBoxLayout(right)
        right_lay.addWidget(QLabel("Các khung thoại (kéo chuột trên ảnh để tạo)"))

        self.bubble_list = QListWidget()
        self.bubble_list.setMaximumHeight(170)
        self.bubble_list.itemClicked.connect(self._on_bubble_list_clicked)
        right_lay.addWidget(self.bubble_list)

        right_lay.addWidget(QLabel("Chữ gốc:"))
        self.orig_edit = QTextEdit()
        self.orig_edit.setMaximumHeight(70)
        self.orig_edit.textChanged.connect(self._on_text_edited)
        right_lay.addWidget(self.orig_edit)

        right_lay.addWidget(QLabel("Bản dịch tiếng Việt:"))
        self.vi_edit = QTextEdit()
        self.vi_edit.setMaximumHeight(95)
        self.vi_edit.textChanged.connect(self._on_text_edited)
        right_lay.addWidget(self.vi_edit)

        opts = QHBoxLayout()
        opts.addWidget(QLabel("Cỡ chữ:"))
        self.font_spin = QSpinBox()
        self.font_spin.setRange(10, 60)
        self.font_spin.setValue(20)
        self.font_spin.valueChanged.connect(self._on_style_changed)
        opts.addWidget(self.font_spin)

        opts.addWidget(QLabel("Nền:"))
        self.bg_combo = QComboBox()
        self.bg_combo.addItem("Tự động", "auto")
        self.bg_combo.addItem("Trắng", "white")
        self.bg_combo.addItem("Inpaint", "inpaint")
        self.bg_combo.currentIndexChanged.connect(self._on_style_changed)
        opts.addWidget(self.bg_combo)
        right_lay.addLayout(opts)

        del_bubble_btn = QPushButton("Xóa khung đang chọn (Delete)")
        del_bubble_btn.clicked.connect(self.canvas.delete_selected_bubble)
        right_lay.addWidget(del_bubble_btn)

        right_lay.addWidget(QLabel("Tóm tắt ngữ cảnh trang:"))
        self.context_edit = QTextEdit()
        self.context_edit.setMaximumHeight(65)
        self.context_edit.setPlaceholderText("AI tự cập nhật sau khi dịch để trang sau giữ đúng xưng hô...")
        right_lay.addWidget(self.context_edit)

        splitter.addWidget(right)
        splitter.setStretchFactor(1, 1)
        root.addWidget(splitter, 1)

    def open_series(self, series_id: int, chapter_id: int | None = None) -> None:
        self.current_series = self.db.get_series(series_id)
        if not self.current_series:
            return
        self.series_label.setText(self.current_series["title"])
        chapters = self.db.list_chapters(series_id)
        if not chapters:
            cid = self.db.create_chapter(series_id, "Chapter 1")
            chapters = self.db.list_chapters(series_id)
            chapter_id = cid

        self.chapter_combo.blockSignals(True)
        self.chapter_combo.clear()
        selected_idx = 0
        for idx, ch in enumerate(chapters):
            self.chapter_combo.addItem(ch["title"], ch["id"])
            if chapter_id and int(ch["id"]) == int(chapter_id):
                selected_idx = idx
        self.chapter_combo.setCurrentIndex(selected_idx)
        self.chapter_combo.blockSignals(False)

        self.current_chapter_id = int(self.chapter_combo.currentData())
        self._load_pages()
        self.db.log_history(series_id, self.current_chapter_id, "Mở để dịch")

    def _on_chapter_changed(self) -> None:
        data = self.chapter_combo.currentData()
        if data is None:
            return
        self.current_chapter_id = int(data)
        self._load_pages()

    def _add_chapter(self) -> None:
        if not self.current_series:
            return
        text, ok = QInputDialog.getText(self, "Tạo Chapter mới", "Tên chapter:")
        if ok and text.strip():
            cid = self.db.create_chapter(int(self.current_series["id"]), text.strip())
            self.open_series(int(self.current_series["id"]), cid)

    def _load_pages(self) -> None:
        self.page_list.clear()
        self.current_page_id = None
        self.current_image_path = ""
        self.bubbles = []
        if not self.current_chapter_id:
            return
        pages = self.db.list_pages(self.current_chapter_id)
        for p in pages:
            mark = "✓ " if p.get("translated") else ""
            name = Path(p["image_path"]).name
            item = QListWidgetItem(f"{mark}Trang {p['page_order']} - {name}")
            item.setData(Qt.ItemDataRole.UserRole, p["id"])
            self.page_list.addItem(item)
        if pages:
            self.page_list.setCurrentRow(0)

    def _add_images_dialog(self) -> None:
        files, _ = QFileDialog.getOpenFileNames(
            self, "Chọn ảnh trang truyện", "", "Images (*.png *.jpg *.jpeg *.webp)"
        )
        if files:
            self._add_image_paths(files)

    def _add_image_paths(self, paths: list[str]) -> None:
        if not self.current_chapter_id:
            return
        for p in paths:
            self.db.add_page(self.current_chapter_id, p)
        self._load_pages()
        if self.page_list.count() > 0:
            self.page_list.setCurrentRow(self.page_list.count() - 1)

    def _on_page_selected(self, row: int) -> None:
        if row < 0:
            return
        item = self.page_list.item(row)
        page_id = int(item.data(Qt.ItemDataRole.UserRole))
        page = self.db.get_page(page_id)
        if not page:
            return
        self.current_page_id = page_id
        self.current_image_path = page["image_path"]
        try:
            self.bubbles = json.loads(page.get("bubbles_json") or "[]")
        except json.JSONDecodeError:
            self.bubbles = []
        self.context_edit.setPlainText(page.get("context_summary", ""))
        self.preview_btn.setChecked(False)
        self.canvas.load_image(self.current_image_path, self.bubbles)
        self._refresh_bubble_list()

    def _refresh_bubble_list(self) -> None:
        self.bubble_list.clear()
        for b in self.bubbles:
            snippet = (b.get("text_vi") or b.get("text_orig") or "(Trống)").replace("\n", " ")[:32]
            item = QListWidgetItem(f"#{b.get('order', '?')}  {snippet}")
            item.setData(Qt.ItemDataRole.UserRole, b["id"])
            self.bubble_list.addItem(item)

    def _on_bubbles_changed(self) -> None:
        self._save_current_page()
        self._refresh_bubble_list()
        if self.preview_mode:
            self._update_preview_image()

    def _on_canvas_bubble_selected(self, bubble_id: str) -> None:
        self.selected_bubble_id = bubble_id
        b = next((x for x in self.bubbles if x["id"] == bubble_id), None)
        if not b:
            return
        self.orig_edit.blockSignals(True)
        self.vi_edit.blockSignals(True)
        self.font_spin.blockSignals(True)
        self.bg_combo.blockSignals(True)

        self.orig_edit.setPlainText(str(b.get("text_orig", "")))
        self.vi_edit.setPlainText(str(b.get("text_vi", "")))
        self.font_spin.setValue(int(b.get("font_size", 20)))
        bg_idx = self.bg_combo.findData(b.get("bg_mode", "auto"))
        if bg_idx >= 0:
            self.bg_combo.setCurrentIndex(bg_idx)

        self.orig_edit.blockSignals(False)
        self.vi_edit.blockSignals(False)
        self.font_spin.blockSignals(False)
        self.bg_combo.blockSignals(False)

    def _on_bubble_list_clicked(self, item: QListWidgetItem) -> None:
        bid = str(item.data(Qt.ItemDataRole.UserRole))
        self.canvas.select_bubble(bid)
        self._on_canvas_bubble_selected(bid)

    def _on_text_edited(self) -> None:
        if not self.selected_bubble_id:
            return
        b = next((x for x in self.bubbles if x["id"] == self.selected_bubble_id), None)
        if not b:
            return
        b["text_orig"] = self.orig_edit.toPlainText()
        b["text_vi"] = self.vi_edit.toPlainText()
        self._save_current_page()
        self._refresh_bubble_list()
        if self.preview_mode:
            self._update_preview_image()

    def _on_style_changed(self) -> None:
        if not self.selected_bubble_id:
            return
        b = next((x for x in self.bubbles if x["id"] == self.selected_bubble_id), None)
        if not b:
            return
        b["font_size"] = self.font_spin.value()
        b["bg_mode"] = self.bg_combo.currentData()
        self._save_current_page()
        if self.preview_mode:
            self._update_preview_image()

    def _save_current_page(self, context_summary: str | None = None, translated: bool | None = None) -> None:
        if self.current_page_id:
            self.db.save_page_bubbles(self.current_page_id, self.bubbles, context_summary=context_summary, translated=translated)

    def _sort_bubbles(self) -> None:
        if not self.current_series:
            return
        order = self.current_series.get("reading_order", "RTL")
        self.bubbles[:] = sort_bubbles_reading_order(self.bubbles, order)
        self.canvas.refresh_bubbles()
        self._refresh_bubble_list()
        self._save_current_page()

    def _get_prev_page_context(self) -> str:
        if not self.current_chapter_id or not self.current_page_id:
            return ""
        pages = self.db.list_pages(self.current_chapter_id)
        prev_ctx = ""
        for p in pages:
            if int(p["id"]) == self.current_page_id:
                break
            if p.get("context_summary"):
                prev_ctx = p["context_summary"]
        return prev_ctx

    def _translate_current_page(self) -> None:
        if not self.current_series or not self.current_page_id or not self.current_image_path:
            QMessageBox.information(self, "Thông báo", "Hãy tải ảnh truyện lên và chọn một trang trước.")
            return

        cfg: AppConfig = self._get_cfg()
        try:
            glossary = json.loads(self.current_series.get("glossary_json") or "[]")
        except json.JSONDecodeError:
            glossary = []

        self.translate_btn.setEnabled(False)
        self.translate_btn.setText("Đang quét & dịch...")
        try:
            account_id = cfg.active_google_account_id or "default"
            def _on_attempt(model_id: str) -> None:
                self.db.record_usage(cfg.provider, model_id, 0, account_id=account_id)
                self.usageUpdated.emit()

            translated_bubbles, new_summary, tokens, used_model = translate_page_bubbles(
                cfg=cfg,
                image_path=self.current_image_path,
                bubbles=self.bubbles,
                genre=self.current_series.get("genre", cfg.default_genre),
                reading_order=self.current_series.get("reading_order", cfg.default_reading_order),
                source_lang=self.current_series.get("source_lang", "Tự động"),
                glossary=glossary,
                prev_context=self._get_prev_page_context(),
                model_usage_today=self.db.get_rpd_today_by_model(account_id),
                on_attempt=_on_attempt,
            )
            self.bubbles[:] = translated_bubbles
            self.context_edit.setPlainText(new_summary)
            self.db.record_usage(cfg.provider, used_model, tokens, account_id=account_id, tokens_only=True)
            self._save_current_page(context_summary=new_summary, translated=True)
            self.db.log_history(int(self.current_series["id"]), self.current_chapter_id, "Dịch 1 trang")
            self.canvas.refresh_bubbles()
            self._refresh_bubble_list()
            self.usageUpdated.emit()
            if self.preview_btn.isChecked():
                self._update_preview_image()
            else:
                self.preview_btn.setChecked(True)
        except QuotaExceededError as exc:
            QMessageBox.warning(self, "Chạm giới hạn API", str(exc))
        except TranslationError as exc:
            QMessageBox.critical(self, "Lỗi dịch", str(exc))
        finally:
            self.translate_btn.setEnabled(True)
            self.translate_btn.setText("Dịch trang này")

    def _translate_whole_chapter(self) -> None:
        if not self.current_series or not self.current_chapter_id:
            return
        pages = self.db.list_pages(self.current_chapter_id)
        pending = [p for p in pages if not p.get("translated")]
        if not pending:
            QMessageBox.information(self, "Đã dịch hết", "Tất cả trang trong chapter này đều đã được dịch (cache sẵn)!")
            return

        cfg: AppConfig = self._get_cfg()
        genre = self.current_series.get("genre", cfg.default_genre)
        order = self.current_series.get("reading_order", cfg.default_reading_order)

        self.translate_all_btn.setEnabled(False)
        self.translate_btn.setEnabled(False)
        done = 0
        total_tokens = 0
        errors = 0

        account_id = cfg.active_google_account_id or "default"
        model_usage_today = self.db.get_rpd_today_by_model(account_id)

        def _on_chapter_attempt(model_id: str) -> None:
            self.db.record_usage(cfg.provider, model_id, 0, account_id=account_id)

        try:
            workers = min(4, max(1, len(cfg.enabled_models or []) + 1), len(pending))
            with ThreadPoolExecutor(max_workers=workers) as pool:
                fut_map = {
                    pool.submit(
                        auto_detect_and_translate_page,
                        cfg,
                        p["image_path"],
                        genre,
                        order,
                        "",
                        model_usage_today,
                        _on_chapter_attempt,
                    ): p
                    for p in pending
                }
                for fut in as_completed(fut_map):
                    p = fut_map[fut]
                    try:
                        bubbles, summary, tokens, model = fut.result()
                        self.db.save_page_bubbles(int(p["id"]), bubbles, context_summary=summary, translated=True)
                        self.db.record_usage(cfg.provider, model, tokens, account_id=account_id, tokens_only=True)
                        total_tokens += tokens
                        done += 1
                    except Exception:
                        errors += 1
                    self.usageUpdated.emit()
                    self.translate_all_btn.setText(f"Đang dịch {done}/{len(pending)}...")
                    QApplication.processEvents()

            self.db.log_history(int(self.current_series["id"]), self.current_chapter_id, f"Dịch cả chapter ({done} trang)")
            self._load_pages()
            self.usageUpdated.emit()
            QMessageBox.information(
                self,
                "Hoàn tất",
                f"Đã dịch song song xong {done}/{len(pending)} trang!\n"
                f"Tổng token tiêu thụ: {total_tokens:,} token"
                + (f"\nTrang lỗi bỏ qua: {errors}" if errors else ""),
            )
        finally:
            self.translate_all_btn.setEnabled(True)
            self.translate_btn.setEnabled(True)
            self.translate_all_btn.setText("⚡ Dịch cả chapter")

    def _toggle_preview(self, checked: bool) -> None:
        self.preview_mode = checked
        self.canvas.set_bubbles_visible(not checked)
        if checked:
            self._update_preview_image()
        elif self.current_image_path:
            self.canvas.set_preview_pixmap(None, self.current_image_path)

    def _update_preview_image(self) -> None:
        if not self.current_image_path:
            return
        cfg: AppConfig = self._get_cfg()
        pil_img = render_translated_image(
            self.current_image_path,
            self.bubbles,
            font_path=cfg.font_path,
            default_font_size=cfg.default_font_size,
        )
        self.canvas.set_preview_pixmap(_pil_to_qimage(pil_img), self.current_image_path)

    def _export_current_page(self) -> None:
        if not self.current_image_path:
            return
        default_name = f"{Path(self.current_image_path).stem}_vi.png"
        out_path, _ = QFileDialog.getSaveFileName(self, "Lưu ảnh đã dịch", default_name, "PNG (*.png);;JPEG (*.jpg)")
        if not out_path:
            return
        cfg: AppConfig = self._get_cfg()
        pil_img = render_translated_image(
            self.current_image_path,
            self.bubbles,
            font_path=cfg.font_path,
            default_font_size=cfg.default_font_size,
        )
        pil_img.save(out_path)
        QMessageBox.information(self, "Hoàn tất", f"Đã xuất ảnh:\n{out_path}")
