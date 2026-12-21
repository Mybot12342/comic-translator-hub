from __future__ import annotations

from pathlib import Path

from PySide6.QtCore import Qt, QUrl
from PySide6.QtGui import QDesktopServices
from PySide6.QtWidgets import (
    QCheckBox,
    QComboBox,
    QDialog,
    QDialogButtonBox,
    QFileDialog,
    QFormLayout,
    QFrame,
    QHBoxLayout,
    QLabel,
    QLineEdit,
    QMainWindow,
    QMessageBox,
    QProgressBar,
    QPushButton,
    QScrollArea,
    QSpinBox,
    QStackedWidget,
    QTabWidget,
    QVBoxLayout,
    QWidget,
)

from core.config import AppConfig, DEFAULT_MODEL_RPD_LIMITS, FREE_GEMINI_MODELS, load_config, save_config
from core.database import Database, get_pt_reset_info
from core.translator import TranslationError, discover_gemini_models, is_usable_translation_model
from core.updater import APP_VERSION, check_for_update
from core.usage_tracker import UsageTracker
from ui.editor_view import EditorView
from ui.hub_view import HubView
from ui.overlay_window import FloatingDesktopBar, ScreenOverlaySelector


class MainWindow(QMainWindow):
    def __init__(self) -> None:
        super().__init__()
        self.setWindowTitle(f"Comic Translator Hub v{APP_VERSION} — Desktop Overlay & Dịch Truyện")
        self.resize(1280, 800)

        self.cfg: AppConfig = load_config()
        self.db = Database()
        self.tracker = UsageTracker(self.db)
        self.overlay = ScreenOverlaySelector(
            lambda: self.cfg,
            self._on_overlay_tokens,
            usage_getter=self.db.get_tokens_today_by_model,
        )
        self.floating_bar = FloatingDesktopBar(
            self.overlay,
            lambda: self.cfg,
            self._bring_hub_to_front,
            self._on_overlay_tokens,
            usage_getter=self.db.get_tokens_today_by_model,
        )

        central = QWidget()
        self.setCentralWidget(central)
        root = QVBoxLayout(central)
        root.setContentsMargins(0, 0, 0, 0)
        root.setSpacing(0)

        # Top global bar matching Chrome Extension Hub
        top_bar = QFrame()
        top_bar.setStyleSheet("background-color: #0B1120; border-bottom: 1px solid #1E293B;")
        tb_lay = QHBoxLayout(top_bar)
        tb_lay.setContentsMargins(14, 10, 14, 10)
        tb_lay.setSpacing(8)

        brand = QLabel(f"COMIC TRANSLATOR HUB  v{APP_VERSION}")
        brand.setStyleSheet("color: #60A5FA; font-weight: bold; font-size: 14px; letter-spacing: 0.8px;")
        tb_lay.addWidget(brand)
        tb_lay.addStretch()

        self.overlay_btn = QPushButton("⌖ Thanh dịch nổi (Web/Màn hình)")
        self.overlay_btn.setStyleSheet(
            "background-color: #2563EB; color: white; font-weight: bold; padding: 6px 14px; border-radius: 8px;"
        )
        self.overlay_btn.clicked.connect(self._launch_overlay)
        tb_lay.addWidget(self.overlay_btn)

        clear_ovl_btn = QPushButton("Đóng các khung Overlay")
        clear_ovl_btn.clicked.connect(self.overlay.clear_all_bubbles)
        tb_lay.addWidget(clear_ovl_btn)

        upload_btn = QPushButton("+ Tải truyện lên")
        upload_btn.setStyleSheet(
            "background-color: #16A34A; color: white; font-weight: bold; padding: 6px 12px; border-radius: 8px;"
        )
        upload_btn.clicked.connect(self._quick_upload_comic)
        tb_lay.addWidget(upload_btn)

        update_btn = QPushButton("Kiểm tra cập nhật")
        update_btn.setStyleSheet("background-color: #1E293B; color: #93C5FD; padding: 6px 10px; border-radius: 8px;")
        update_btn.clicked.connect(self._check_update)
        tb_lay.addWidget(update_btn)

        self.quota_label = QLabel("")
        tb_lay.addWidget(self.quota_label)

        root.addWidget(top_bar)

        # Main stack: Tabbed Hub (matching Extension) <-> Chapter Editor
        self.stack = QStackedWidget()
        self.tabs = QTabWidget()
        self.tabs.setStyleSheet(
            """
            QTabWidget::pane { border: none; background: #0B1120; }
            QTabBar::tab {
                background: #0F172A; color: #94A3B8; padding: 10px 20px;
                font-weight: bold; border-bottom: 2px solid transparent;
            }
            QTabBar::tab:selected { color: #F8FAFC; border-bottom: 2px solid #3B82F6; }
            """
        )

        self.hub_view = HubView(self.db)
        self.hub_view.openSeriesRequested.connect(self._open_series)
        self.hub_view.openChapterRequested.connect(self._open_chapter)

        self.ai_tab = self._build_ai_tab()
        self.settings_tab = self._build_settings_tab()

        self.tabs.addTab(self.hub_view, "Bộ truyện & Lịch sử")
        self.tabs.addTab(self.ai_tab, "AI & Hạn mức")
        self.tabs.addTab(self.settings_tab, "Cài đặt & Font")

        self.editor_view = EditorView(self.db, lambda: self.cfg, self.tracker)
        self.editor_view.backToHubRequested.connect(self._back_to_hub)
        self.editor_view.usageUpdated.connect(self._update_quota_badge)

        self.stack.addWidget(self.tabs)
        self.stack.addWidget(self.editor_view)
        root.addWidget(self.stack, 1)

        self._apply_theme()
        self._update_quota_badge()

    def _build_ai_tab(self) -> QWidget:
        w = QWidget()
        lay = QVBoxLayout(w)
        lay.setContentsMargins(18, 18, 18, 18)
        lay.setSpacing(10)

        top = QHBoxLayout()
        title = QLabel("Chọn AI dịch & Hạn mức token từng AI (giống Extension)")
        title.setStyleSheet("font-size: 16px; font-weight: bold; color: #F8FAFC;")
        top.addWidget(title)
        top.addStretch()

        scan_btn = QPushButton("🔄 Quét tất cả model AI Studio")
        scan_btn.setStyleSheet("background-color: #2563EB; color: white; font-weight: bold; padding: 7px 12px; border-radius: 8px;")
        scan_btn.clicked.connect(self._discover_models)
        top.addWidget(scan_btn)

        enable_all_btn = QPushButton("✓ Bật tất cả model")
        enable_all_btn.clicked.connect(self._enable_all_models)
        top.addWidget(enable_all_btn)

        studio_btn = QPushButton("🔗 Xem token & quota thật trên AI Studio")
        studio_btn.clicked.connect(lambda: QDesktopServices.openUrl(QUrl("https://aistudio.google.com/rate-limit")))
        top.addWidget(studio_btn)
        lay.addLayout(top)

        pt_day, reset_hour = get_pt_reset_info()
        self.ai_reset_banner = QLabel(
            f"Chu kỳ ngày Google AI Studio: <b>{pt_day} (PT)</b> • tự reset lúc <b>{reset_hour} giờ VN</b>. "
            "Gemini API không mở endpoint xem số dư tài khoản — app đếm chính xác từ <b>usageMetadata</b> & RPD. "
            "Nếu dùng chung API key ngoài app, bấm <b>Đồng bộ tay</b> trên từng model."
        )
        self.ai_reset_banner.setWordWrap(True)
        self.ai_reset_banner.setStyleSheet(
            "background: #0F172A; border: 1px solid #334155; border-radius: 8px; padding: 8px 10px; color: #CBD5E1; font-size: 11px;"
        )
        lay.addWidget(self.ai_reset_banner)

        self.ai_scroll = QScrollArea()
        self.ai_scroll.setWidgetResizable(True)
        self.ai_scroll.setStyleSheet("QScrollArea { border: none; background: transparent; }")
        self.ai_list_widget = QWidget()
        self.ai_list_layout = QVBoxLayout(self.ai_list_widget)
        self.ai_list_layout.setAlignment(Qt.AlignmentFlag.AlignTop)
        self.ai_scroll.setWidget(self.ai_list_widget)
        lay.addWidget(self.ai_scroll, 1)

        self._ai_checks: dict[str, QCheckBox] = {}
        self._ai_limits: dict[str, QSpinBox] = {}
        self._ai_rpd_limits: dict[str, QSpinBox] = {}
        self._rebuild_ai_rows()

        save_ai_btn = QPushButton("Lưu lựa chọn AI & Hạn mức")
        save_ai_btn.setStyleSheet("background-color: #2563EB; color: white; font-weight: bold; padding: 9px 16px; border-radius: 8px;")
        save_ai_btn.clicked.connect(self._save_ai_tab)
        lay.addWidget(save_ai_btn)
        return w

    def _rebuild_ai_rows(self) -> None:
        while self.ai_list_layout.count():
            it = self.ai_list_layout.takeAt(0)
            if it.widget():
                it.widget().deleteLater()
        self._ai_checks.clear()
        self._ai_limits.clear()
        self._ai_rpd_limits.clear()

        pt_day, reset_hour = get_pt_reset_info()
        if hasattr(self, "ai_reset_banner"):
            self.ai_reset_banner.setText(
                f"Chu kỳ ngày Google AI Studio: <b>{pt_day} (PT)</b> • tự reset lúc <b>{reset_hour} giờ VN</b>. "
                "Đếm từ <b>usageMetadata</b> & RPD. Nếu dùng chung API key ngoài app, bấm <b>Đồng bộ tay</b> trên từng model."
            )

        models: list[tuple[str, str]] = []
        seen: set[str] = set()
        for mid in FREE_GEMINI_MODELS:
            seen.add(mid)
            models.append((mid, mid))
        for d in self.cfg.discovered_models or []:
            mid = d.get("id", "")
            label = d.get("label") or mid
            if mid and mid not in seen and is_usable_translation_model(mid, label):
                seen.add(mid)
                models.append((mid, label))

        rpm_badges = {
            "gemini-3.5-flash-lite": "15 RPM • 250K TPM • Nhanh nhất",
            "gemini-3.1-flash-lite": "15 RPM • 250K TPM • Nhanh",
            "gemini-helium": "5 RPM • 250K TPM • 20 RPD",
            "gemini-4-hydrogen": "5 RPM • 250K TPM • 20 RPD",
            "gemini-3.8-flash": "5 RPM • 250K TPM • 20 RPD",
            "gemini-3.6-flash": "5 RPM • 250K TPM • 20 RPD",
            "gemini-3-flash": "5 RPM • 250K TPM • 20 RPD",
        }
        usage_by_model = self.db.get_usage_today_by_model()
        enabled = set(self.cfg.enabled_models or FREE_GEMINI_MODELS[:3])

        for mid, label in models:
            u = usage_by_model.get(mid, {})
            used = int(u.get("total", 0))
            prompt_t = int(u.get("prompt", 0))
            cand_t = int(u.get("candidates", 0))
            thought_t = int(u.get("thoughts", 0))
            reqs = int(u.get("requests", 0))
            is_manual = bool(u.get("is_manual", False))

            limit = max(1000, int((self.cfg.model_token_limits or {}).get(mid, 250000)))
            default_rpd = DEFAULT_MODEL_RPD_LIMITS.get(mid, 500 if "flash-lite" in mid else 20)
            rpd_limit = max(1, int((self.cfg.model_rpd_limits or {}).get(mid, default_rpd)))
            pct = min(100, int(round((used / limit) * 100)))
            is_reached = used >= limit or reqs >= rpd_limit
            is_warn = (not is_reached) and (
                pct >= int(self.cfg.warn_threshold_percent or 80)
                or reqs >= int(rpd_limit * int(self.cfg.warn_threshold_percent or 80) / 100)
            )

            card = QFrame()
            card.setStyleSheet("background: #1E293B; border: 1px solid #334155; border-radius: 10px; padding: 10px;")
            card_lay = QVBoxLayout(card)
            card_lay.setSpacing(6)

            head = QHBoxLayout()
            cb = QCheckBox(label)
            cb.setChecked(mid in enabled)
            cb.setStyleSheet("font-weight: bold; font-size: 13px; color: #F8FAFC; border: none;")
            head.addWidget(cb, 1)

            rpm_lbl = QLabel(rpm_badges.get(mid, "AI Studio"))
            rpm_lbl.setStyleSheet("background: #0F172A; color: #93C5FD; font-size: 11px; padding: 2px 8px; border-radius: 9px; border: none;")
            head.addWidget(rpm_lbl)
            card_lay.addLayout(head)

            lim_row = QHBoxLayout()
            lim_lbl = QLabel("Token/ngày:")
            lim_lbl.setStyleSheet("color: #94A3B8; font-size: 11px; border: none;")
            lim_row.addWidget(lim_lbl)
            sp = QSpinBox()
            sp.setRange(1000, 50_000_000)
            sp.setSingleStep(50000)
            sp.setValue(limit)
            sp.setFixedWidth(115)
            lim_row.addWidget(sp)

            rpd_lbl = QLabel("RPD:")
            rpd_lbl.setStyleSheet("color: #94A3B8; font-size: 11px; border: none;")
            lim_row.addWidget(rpd_lbl)
            rpd_sp = QSpinBox()
            rpd_sp.setRange(1, 100_000)
            rpd_sp.setSingleStep(5)
            rpd_sp.setValue(rpd_limit)
            rpd_sp.setFixedWidth(72)
            lim_row.addWidget(rpd_sp)

            lim_row.addStretch()
            sync_btn = QPushButton("Đồng bộ tay")
            sync_btn.setStyleSheet("background: #0F172A; color: #93C5FD; border: 1px solid #3B82F6; padding: 3px 9px; font-size: 11px; border-radius: 6px;")
            sync_btn.clicked.connect(lambda _=False, m=mid, t=used, r=reqs: self._open_sync_dialog(m, t, r))
            lim_row.addWidget(sync_btn)
            card_lay.addLayout(lim_row)

            if is_manual:
                detail_txt = f"RPD: {reqs}/{rpd_limit} • đã đồng bộ tay từ AI Studio"
            else:
                detail_txt = f"In: {prompt_t:,} • Out: {cand_t:,} • Thought: {thought_t:,}  |  RPD: {reqs}/{rpd_limit}"
            detail_lbl = QLabel(detail_txt)
            detail_lbl.setStyleSheet("color: #94A3B8; font-size: 11px; border: none;")
            card_lay.addWidget(detail_lbl)

            status_txt = " ⛔ Đã hết" if is_reached else (" ⚠ Sắp hết" if is_warn else "")
            meta_row = QHBoxLayout()
            used_lbl = QLabel(f"Total: {used:,} / {limit:,}{status_txt}")
            used_lbl.setStyleSheet("color: #CBD5E1; font-size: 11px; border: none;")
            pct_lbl = QLabel(f"{pct}%")
            pct_lbl.setStyleSheet("color: #CBD5E1; font-size: 11px; border: none;")
            meta_row.addWidget(used_lbl)
            meta_row.addStretch()
            meta_row.addWidget(pct_lbl)
            card_lay.addLayout(meta_row)

            bar = QProgressBar()
            bar.setRange(0, 100)
            bar.setValue(pct)
            bar.setTextVisible(False)
            bar.setFixedHeight(7)
            bar_color = "#EF4444" if is_reached else ("#F59E0B" if is_warn else "#3B82F6")
            bar.setStyleSheet(
                f"QProgressBar {{ background: #0F172A; border-radius: 3px; border: none; }}"
                f"QProgressBar::chunk {{ background: {bar_color}; border-radius: 3px; }}"
            )
            card_lay.addWidget(bar)

            self._ai_checks[mid] = cb
            self._ai_limits[mid] = sp
            self._ai_rpd_limits[mid] = rpd_sp
            self.ai_list_layout.addWidget(card)

    def _open_sync_dialog(self, model_id: str, current_tokens: int, current_reqs: int) -> None:
        dlg = QDialog(self)
        dlg.setWindowTitle(f"Đồng bộ tay — {model_id}")
        form = QFormLayout(dlg)
        info = QLabel("Nhập số đã dùng hiển thị trên aistudio.google.com/rate-limit:")
        info.setWordWrap(True)
        form.addRow(info)

        tok_sp = QSpinBox()
        tok_sp.setRange(0, 50_000_000)
        tok_sp.setSingleStep(1000)
        tok_sp.setValue(int(current_tokens))
        req_sp = QSpinBox()
        req_sp.setRange(0, 100_000)
        req_sp.setValue(int(current_reqs))
        form.addRow("Token đã dùng hôm nay (PT):", tok_sp)
        form.addRow("Số lượt RPD đã dùng:", req_sp)

        btns = QDialogButtonBox(QDialogButtonBox.StandardButton.Ok | QDialogButtonBox.StandardButton.Cancel)
        btns.accepted.connect(dlg.accept)
        btns.rejected.connect(dlg.reject)
        form.addRow(btns)

        if dlg.exec() == QDialog.DialogCode.Accepted:
            self.db.set_model_usage_override(self.cfg.provider, model_id, tok_sp.value(), req_sp.value())
            self._rebuild_ai_rows()
            self._update_quota_badge()

    def _enable_all_models(self) -> None:
        for cb in self._ai_checks.values():
            cb.setChecked(True)

    def _discover_models(self) -> None:
        try:
            models = discover_gemini_models(self.cfg.gemini_api_key)
            self.cfg.discovered_models = models
            save_config(self.cfg)
            self._rebuild_ai_rows()
            QMessageBox.information(self, "Hoàn tất", f"Đã quét được {len(models)} model hỗ trợ dịch truyện trong Google AI Studio!")
        except TranslationError as exc:
            QMessageBox.warning(self, "Lỗi quét model", str(exc))

    def _save_ai_tab(self) -> None:
        enabled = [mid for mid, cb in self._ai_checks.items() if cb.isChecked()]
        if not enabled:
            QMessageBox.warning(self, "Cảnh báo", "Hãy bật ít nhất 1 model AI!")
            return
        limits = {mid: sp.value() for mid, sp in self._ai_limits.items()}
        rpd_limits = {mid: sp.value() for mid, sp in self._ai_rpd_limits.items()}
        self.cfg.enabled_models = enabled
        self.cfg.gemini_model = enabled[0]
        self.cfg.model_token_limits = limits
        self.cfg.model_rpd_limits = rpd_limits
        self.cfg.daily_free_limit = sum(limits.get(m, 250000) for m in enabled)
        save_config(self.cfg)
        self._rebuild_ai_rows()
        self._update_quota_badge()
        QMessageBox.information(self, "Đã lưu", f"Đã lưu {len(enabled)} model AI (tổng hạn mức: {self.cfg.daily_free_limit:,} token/ngày).")

    def _build_settings_tab(self) -> QWidget:
        w = QWidget()
        form = QFormLayout(w)
        form.setContentsMargins(20, 20, 20, 20)
        form.setSpacing(10)

        self.key_edit = QLineEdit(self.cfg.gemini_api_key)
        self.key_edit.setEchoMode(QLineEdit.EchoMode.Password)
        self.key_edit.setPlaceholderText("Dán Gemini API Key miễn phí từ Google AI Studio")

        self.comic_type_combo = QComboBox()
        for code, lbl in [("manga", "Manga (Nhật)"), ("manhwa", "Manhwa (Hàn)"), ("manhua", "Manhua (Trung)"), ("comic", "Comic (Âu Mỹ)")]:
            self.comic_type_combo.addItem(lbl, code)
        idx = self.comic_type_combo.findData(self.cfg.comic_type)
        if idx >= 0:
            self.comic_type_combo.setCurrentIndex(idx)

        self.genre_combo = QComboBox()
        self.genre_combo.addItems([
            "Hành động / Fantasy",
            "Học đường / Đời thường",
            "Tiên hiệp / Tu tiên",
            "Đô thị / Hệ thống / Thợ săn",
            "Hài hước",
            "Lãng mạn / Ngôn tình",
            "Kinh dị / Trinh thám",
            "Isekai / Chuyển sinh",
        ])
        self.genre_combo.setCurrentText(self.cfg.default_genre)

        self.order_combo = QComboBox()
        self.order_combo.addItem("Phải → Trái (Manga)", "RTL")
        self.order_combo.addItem("Trái → Phải (Manhwa/Manhua/Comic)", "LTR")
        oidx = self.order_combo.findData(self.cfg.default_reading_order)
        if oidx >= 0:
            self.order_combo.setCurrentIndex(oidx)

        self.font_size_spin = QSpinBox()
        self.font_size_spin.setRange(10, 48)
        self.font_size_spin.setValue(self.cfg.default_font_size)

        form.addRow("Gemini API Key (miễn phí):", self.key_edit)
        form.addRow("Loại truyện mặc định:", self.comic_type_combo)
        form.addRow("Thể loại mặc định:", self.genre_combo)
        form.addRow("Thứ tự đọc:", self.order_combo)
        form.addRow("Cỡ chữ tiếng Việt:", self.font_size_spin)

        save_btn = QPushButton("Lưu cài đặt")
        save_btn.setStyleSheet("background-color: #2563EB; color: white; font-weight: bold; padding: 8px 18px; border-radius: 8px;")
        save_btn.clicked.connect(self._save_settings_tab)
        form.addRow(save_btn)
        return w

    def _save_settings_tab(self) -> None:
        self.cfg.gemini_api_key = self.key_edit.text().strip()
        self.cfg.comic_type = self.comic_type_combo.currentData()
        self.cfg.default_genre = self.genre_combo.currentText()
        self.cfg.default_reading_order = self.order_combo.currentData()
        self.cfg.default_font_size = self.font_size_spin.value()
        save_config(self.cfg)
        QMessageBox.information(self, "Đã lưu", "Đã lưu cài đặt thành công!")

    def _launch_overlay(self) -> None:
        if not self.cfg.gemini_api_key.strip():
            QMessageBox.warning(self, "Thiếu API Key", "Hãy vào tab 'Cài đặt & Font' dán Gemini API Key miễn phí trước nhé!")
            self.tabs.setCurrentWidget(self.settings_tab)
            return
        self.floating_bar.show()
        self.floating_bar.raise_()
        self.floating_bar.activateWindow()

    def _bring_hub_to_front(self) -> None:
        self.showNormal()
        self.raise_()
        self.activateWindow()

    def _on_overlay_tokens(self, tokens: int, model: str) -> None:
        self.db.record_usage(self.cfg.provider, model or self.cfg.gemini_model, tokens)
        self._rebuild_ai_rows()
        self._update_quota_badge()

    def _quick_upload_comic(self) -> None:
        files, _ = QFileDialog.getOpenFileNames(
            self,
            "Tải ảnh truyện lên để dịch",
            "",
            "Ảnh truyện (*.png *.jpg *.jpeg *.webp)",
        )
        if not files:
            return
        folder_name = Path(files[0]).parent.name or "Bộ truyện mới"
        series_id = self.db.create_series(
            title=folder_name,
            genre=self.cfg.default_genre,
            reading_order=self.cfg.default_reading_order,
        )
        chap_id = self.db.create_chapter(series_id, "Chapter 1")
        for f in sorted(files):
            self.db.add_page(chap_id, f)
        self.hub_view.refresh()
        self._open_chapter(series_id, chap_id)

    def _apply_theme(self) -> None:
        self.setStyleSheet(
            """
            QMainWindow, QWidget {
                background-color: #0B1120;
                color: #E2E8F0;
                font-family: 'Segoe UI', Arial, sans-serif;
            }
            QPushButton {
                background-color: #1E293B;
                color: #F8FAFC;
                border: 1px solid #334155;
                padding: 6px 10px;
                border-radius: 7px;
            }
            QPushButton:hover { background-color: #334155; }
            QPushButton:checked { background-color: #16A34A; }
            QLineEdit, QTextEdit, QComboBox, QSpinBox, QListWidget {
                background-color: #0F172A;
                color: #F8FAFC;
                border: 1px solid #334155;
                border-radius: 6px;
                padding: 5px;
            }
            """
        )

    def _update_quota_badge(self) -> None:
        status = self.tracker.get_status(self.cfg)
        self.quota_label.setText(f"Hôm nay: {status.used_today} lượt")
        self.quota_label.setStyleSheet("color: #94A3B8; font-size: 12px; padding: 3px 8px;")

    def _open_series(self, series_id: int) -> None:
        self.editor_view.open_series(series_id)
        self.stack.setCurrentWidget(self.editor_view)

    def _open_chapter(self, series_id: int, chapter_id: int) -> None:
        self.editor_view.open_series(series_id, chapter_id)
        self.stack.setCurrentWidget(self.editor_view)

    def _back_to_hub(self) -> None:
        self.hub_view.refresh()
        self.stack.setCurrentWidget(self.tabs)

    def _check_update(self) -> None:
        info = check_for_update()
        if info["has_update"]:
            reply = QMessageBox.information(
                self,
                "Có bản cập nhật mới!",
                f"Đã có phiên bản mới: v{info['latest']} (bạn đang dùng v{info['current']}).\n\n"
                "Bấm OK để mở trang tải trên GitHub Releases.",
                QMessageBox.StandardButton.Ok | QMessageBox.StandardButton.Cancel,
            )
            if reply == QMessageBox.StandardButton.Ok:
                QDesktopServices.openUrl(QUrl(info["url"]))
        else:
            QMessageBox.information(
                self,
                "Đã là bản mới nhất",
                f"Bạn đang dùng phiên bản mới nhất (v{info['current']}).",
            )
