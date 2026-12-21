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

from core.config import AppConfig, DEFAULT_MODEL_LIMITS, DEFAULT_MODEL_RPD_LIMITS, FREE_GEMINI_MODELS, load_config, save_config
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
            usage_getter=lambda: self.db.get_rpd_today_by_model(self._active_account_id()),
            on_request_attempt=self._on_overlay_attempt,
        )
        self.floating_bar = FloatingDesktopBar(
            self.overlay,
            lambda: self.cfg,
            self._bring_hub_to_front,
            self._on_overlay_tokens,
            usage_getter=lambda: self.db.get_rpd_today_by_model(self._active_account_id()),
            on_request_attempt=self._on_overlay_attempt,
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

    def _active_account_id(self) -> str:
        return self.cfg.active_google_account_id or "default"

    def _build_ai_tab(self) -> QWidget:
        w = QWidget()
        lay = QVBoxLayout(w)
        lay.setContentsMargins(18, 18, 18, 18)
        lay.setSpacing(10)

        # Google Account switcher card (multiple AI Studio accounts with separate quota counters)
        acc_card = QFrame()
        acc_card.setStyleSheet("background: #1E293B; border: 1px solid #334155; border-radius: 10px; padding: 10px;")
        acc_lay = QHBoxLayout(acc_card)
        acc_lay.setSpacing(8)
        acc_lbl = QLabel("Tài khoản Google:")
        acc_lbl.setStyleSheet("font-weight: bold; color: #F8FAFC; border: none;")
        acc_lay.addWidget(acc_lbl)
        self.account_combo = QComboBox()
        self.account_combo.setMinimumWidth(260)
        self.account_combo.currentIndexChanged.connect(self._on_account_combo_changed)
        acc_lay.addWidget(self.account_combo, 1)

        add_acc_btn = QPushButton("+ Thêm")
        add_acc_btn.setStyleSheet("background: #2563EB; color: white; font-weight: bold; padding: 5px 10px; border-radius: 7px;")
        add_acc_btn.clicked.connect(lambda: self._open_account_dialog(None))
        acc_lay.addWidget(add_acc_btn)

        edit_acc_btn = QPushButton("Sửa")
        edit_acc_btn.clicked.connect(self._edit_active_account)
        acc_lay.addWidget(edit_acc_btn)

        del_acc_btn = QPushButton("Xóa")
        del_acc_btn.clicked.connect(self._delete_active_account)
        acc_lay.addWidget(del_acc_btn)
        lay.addWidget(acc_card)
        self._refresh_account_combo()

        top = QHBoxLayout()
        title = QLabel("Chọn AI dịch & Hạn mức token từng AI (giống Extension)")
        title.setStyleSheet("font-size: 16px; font-weight: bold; color: #F8FAFC;")
        top.addWidget(title)
        top.addStretch()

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

        models_map: dict[str, str] = {}
        for mid in FREE_GEMINI_MODELS:
            models_map[mid] = mid
        for d in self.cfg.discovered_models or []:
            mid = d.get("id", "")
            label = d.get("label") or mid
            if mid and mid not in models_map and is_usable_translation_model(mid, label):
                models_map[mid] = label

        preferred_order = list(self.cfg.model_order or self.cfg.enabled_models or FREE_GEMINI_MODELS)
        ordered_ids: list[str] = []
        for mid in [*preferred_order, *models_map.keys()]:
            if mid in models_map and mid not in ordered_ids:
                ordered_ids.append(mid)
        self.cfg.model_order = ordered_ids

        rpm_badges = {
            "gemma-4-31b-it": "30 RPM • 16K TPM • 14.4K RPD",
            "gemma-4-26b-a4b-it": "30 RPM • 16K TPM • 14.4K RPD",
            "gemini-3.5-flash-lite": "15 RPM • 250K TPM • Nhanh nhất",
            "gemini-3.1-flash-lite": "15 RPM • 250K TPM • Nhanh",
            "gemini-helium": "5 RPM • 250K TPM • 20 RPD",
            "gemini-4-hydrogen": "5 RPM • 250K TPM • 20 RPD",
            "gemini-3.8-flash": "5 RPM • 250K TPM • 20 RPD",
            "gemini-3.6-flash": "5 RPM • 250K TPM • 20 RPD",
            "gemini-3-flash": "5 RPM • 250K TPM • 20 RPD",
        }
        usage_by_model = self.db.get_usage_today_by_model(self._active_account_id())
        enabled = set(self.cfg.enabled_models or FREE_GEMINI_MODELS[:3])

        for idx, mid in enumerate(ordered_ids):
            label = models_map[mid]
            u = usage_by_model.get(mid, {})
            used = int(u.get("total", 0))
            prompt_t = int(u.get("prompt", 0))
            cand_t = int(u.get("candidates", 0))
            thought_t = int(u.get("thoughts", 0))
            reqs = int(u.get("requests", 0))
            rpm_60s = int(u.get("rpm", 0))
            tpm_60s = int(u.get("tpm", 0))

            default_rpm = 30 if mid.startswith("gemma-4-") else (15 if "flash-lite" in mid else 5)
            default_limit = DEFAULT_MODEL_LIMITS.get(mid, 16000 if mid.startswith("gemma-4-") else 250000)
            limit = max(1000, int((self.cfg.model_token_limits or {}).get(mid, default_limit)))
            default_rpd = DEFAULT_MODEL_RPD_LIMITS.get(
                mid, 14400 if mid.startswith("gemma-4-") else (500 if "flash-lite" in mid else 20)
            )
            rpd_limit = max(1, int((self.cfg.model_rpd_limits or {}).get(mid, default_rpd)))
            pct = min(100, int(round((reqs / rpd_limit) * 100)))
            is_reached = reqs >= rpd_limit
            is_warn = (not is_reached) and pct >= int(self.cfg.warn_threshold_percent or 80)

            card = QFrame()
            card.setStyleSheet("background: #1E293B; border: 1px solid #334155; border-radius: 10px; padding: 10px;")
            card_lay = QVBoxLayout(card)
            card_lay.setSpacing(6)

            head = QHBoxLayout()
            cb = QCheckBox(label)
            cb.setChecked(mid in enabled)
            cb.setStyleSheet("font-weight: bold; font-size: 13px; color: #F8FAFC; border: none;")
            head.addWidget(cb)

            rank_txt = f"#{idx + 1} Chính" if idx < 3 else f"#{idx + 1} Phụ"
            rank_bg = "#14532D" if idx < 3 else "#1E3A8A"
            rank_fg = "#86EFAC" if idx < 3 else "#93C5FD"
            rank_lbl = QLabel(rank_txt)
            rank_lbl.setStyleSheet(f"background: {rank_bg}; color: {rank_fg}; font-size: 10px; font-weight: bold; padding: 2px 7px; border-radius: 9px; border: none;")
            head.addWidget(rank_lbl)
            head.addStretch()

            up_btn = QPushButton("▲")
            up_btn.setFixedWidth(28)
            up_btn.setEnabled(idx > 0)
            up_btn.clicked.connect(lambda _=False, i=idx: self._move_model_order(i, -1))
            head.addWidget(up_btn)

            dn_btn = QPushButton("▼")
            dn_btn.setFixedWidth(28)
            dn_btn.setEnabled(idx < len(ordered_ids) - 1)
            dn_btn.clicked.connect(lambda _=False, i=idx: self._move_model_order(i, 1))
            head.addWidget(dn_btn)

            rpm_lbl = QLabel(rpm_badges.get(mid, "AI Studio"))
            rpm_lbl.setStyleSheet("background: #0F172A; color: #93C5FD; font-size: 11px; padding: 2px 8px; border-radius: 9px; border: none;")
            head.addWidget(rpm_lbl)
            card_lay.addLayout(head)

            lim_row = QHBoxLayout()
            lim_lbl = QLabel("TPM (phút):")
            lim_lbl.setStyleSheet("color: #94A3B8; font-size: 11px; border: none;")
            lim_row.addWidget(lim_lbl)
            sp = QSpinBox()
            sp.setRange(1000, 50_000_000)
            sp.setSingleStep(1000)
            sp.setValue(limit)
            sp.setFixedWidth(115)
            lim_row.addWidget(sp)

            rpd_lbl = QLabel("RPD (ngày):")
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

            detail_txt = (
                f"RPM: {rpm_60s}/{default_rpm}  |  TPM(60s): {tpm_60s:,}/{limit:,}  |  "
                f"Token hôm nay: {used:,} (In: {prompt_t:,} • Out: {cand_t:,} • Thought: {thought_t:,})"
            )
            detail_lbl = QLabel(detail_txt)
            detail_lbl.setStyleSheet("color: #94A3B8; font-size: 11px; border: none;")
            card_lay.addWidget(detail_lbl)

            status_txt = " ⛔ Đã hết RPD" if is_reached else (" ⚠ Sắp hết RPD" if is_warn else "")
            meta_row = QHBoxLayout()
            used_lbl = QLabel(f"RPD hôm nay (PT): {reqs:,} / {rpd_limit:,}{status_txt}")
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
            self.db.set_model_usage_override(
                self.cfg.provider,
                model_id,
                tok_sp.value(),
                req_sp.value(),
                account_id=self._active_account_id(),
            )
            self._rebuild_ai_rows()
            self._update_quota_badge()

    def _refresh_account_combo(self) -> None:
        if not hasattr(self, "account_combo"):
            return
        self.account_combo.blockSignals(True)
        self.account_combo.clear()
        accounts = self.cfg.google_accounts or []
        if not accounts:
            self.account_combo.addItem("Chưa có tài khoản Google nào", "")
        else:
            sel = 0
            for idx, acc in enumerate(accounts):
                lbl = acc.get("label") or "Tài khoản Google"
                em = acc.get("email") or ""
                text = f"{lbl} ({em})" if em else lbl
                self.account_combo.addItem(text, acc.get("id", ""))
                if acc.get("id") == self.cfg.active_google_account_id:
                    sel = idx
            self.account_combo.setCurrentIndex(sel)
        self.account_combo.blockSignals(False)

    def _on_account_combo_changed(self) -> None:
        acc_id = self.account_combo.currentData()
        if not acc_id:
            return
        acc = next((a for a in (self.cfg.google_accounts or []) if a.get("id") == acc_id), None)
        if not acc:
            return
        self.cfg.active_google_account_id = acc_id
        self.cfg.gemini_api_key = acc.get("api_key", "")
        save_config(self.cfg)
        self._rebuild_ai_rows()
        self._update_quota_badge()

    def _open_account_dialog(self, existing: dict | None = None) -> None:
        dlg = QDialog(self)
        dlg.setWindowTitle("Sửa tài khoản Google" if existing else "Thêm tài khoản Google (AI Studio)")
        form = QFormLayout(dlg)
        lbl_edit = QLineEdit(existing.get("label", "") if existing else "")
        lbl_edit.setPlaceholderText("Vd: Tài khoản chính, Nick phụ 2")
        email_edit = QLineEdit(existing.get("email", "") if existing else "")
        email_edit.setPlaceholderText("example@gmail.com")
        key_edit = QLineEdit(existing.get("api_key", "") if existing else "")
        key_edit.setEchoMode(QLineEdit.EchoMode.Password)
        key_edit.setPlaceholderText("AIza... (lấy tại aistudio.google.com/apikey)")
        form.addRow("Tên gợi nhớ:", lbl_edit)
        form.addRow("Email Google:", email_edit)
        form.addRow("Gemini API Key:", key_edit)

        btns = QDialogButtonBox(QDialogButtonBox.StandardButton.Ok | QDialogButtonBox.StandardButton.Cancel)
        btns.accepted.connect(dlg.accept)
        btns.rejected.connect(dlg.reject)
        form.addRow(btns)

        if dlg.exec() != QDialog.DialogCode.Accepted:
            return
        api_key = key_edit.text().strip()
        if not api_key:
            QMessageBox.warning(self, "Thiếu API Key", "Hãy nhập Gemini API Key cho tài khoản này!")
            return
        label = lbl_edit.text().strip() or email_edit.text().strip() or "Tài khoản Google"
        email = email_edit.text().strip()

        import time
        accounts = list(self.cfg.google_accounts or [])
        if existing:
            acc_id = existing["id"]
            for a in accounts:
                if a.get("id") == acc_id:
                    a["label"] = label
                    a["email"] = email
                    a["api_key"] = api_key
                    break
        else:
            acc_id = "default" if not accounts else f"acc_{int(time.time())}"
            accounts.append({"id": acc_id, "label": label, "email": email, "api_key": api_key})

        self.cfg.google_accounts = accounts
        self.cfg.active_google_account_id = acc_id
        self.cfg.gemini_api_key = api_key
        save_config(self.cfg)
        self._refresh_account_combo()
        self._rebuild_ai_rows()
        self._update_quota_badge()

    def _edit_active_account(self) -> None:
        acc_id = self.cfg.active_google_account_id
        acc = next((a for a in (self.cfg.google_accounts or []) if a.get("id") == acc_id), None)
        if not acc:
            self._open_account_dialog(None)
            return
        self._open_account_dialog(acc)

    def _delete_active_account(self) -> None:
        acc_id = self.cfg.active_google_account_id
        accounts = self.cfg.google_accounts or []
        if not accounts or not acc_id:
            return
        reply = QMessageBox.question(self, "Xác nhận xóa", "Xóa tài khoản Google đang chọn khỏi danh sách?")
        if reply != QMessageBox.StandardButton.Yes:
            return
        remaining = [a for a in accounts if a.get("id") != acc_id]
        self.cfg.google_accounts = remaining
        if remaining:
            self.cfg.active_google_account_id = remaining[0]["id"]
            self.cfg.gemini_api_key = remaining[0].get("api_key", "")
        else:
            self.cfg.active_google_account_id = ""
            self.cfg.gemini_api_key = ""
        save_config(self.cfg)
        self._refresh_account_combo()
        self._rebuild_ai_rows()
        self._update_quota_badge()

    def _move_model_order(self, idx: int, delta: int) -> None:
        order = list(self.cfg.model_order or [])
        target = idx + delta
        if 0 <= idx < len(order) and 0 <= target < len(order):
            order[idx], order[target] = order[target], order[idx]
            self.cfg.model_order = order
            self._rebuild_ai_rows()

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
        ordered = [mid for mid in (self.cfg.model_order or []) if mid in self._ai_checks]
        for mid in self._ai_checks:
            if mid not in ordered:
                ordered.append(mid)
        enabled = [mid for mid in ordered if self._ai_checks[mid].isChecked()]
        if not enabled:
            QMessageBox.warning(self, "Cảnh báo", "Hãy bật ít nhất 1 model AI!")
            return
        limits = {mid: sp.value() for mid, sp in self._ai_limits.items()}
        rpd_limits = {mid: sp.value() for mid, sp in self._ai_rpd_limits.items()}
        self.cfg.model_order = ordered
        self.cfg.enabled_models = enabled
        self.cfg.gemini_model = enabled[0]
        self.cfg.model_token_limits = limits
        self.cfg.model_rpd_limits = rpd_limits
        self.cfg.daily_free_limit = sum(limits.get(m, 250000) for m in enabled)
        save_config(self.cfg)
        self._rebuild_ai_rows()
        self._update_quota_badge()
        QMessageBox.information(self, "Đã lưu", f"Đã lưu {len(enabled)} model AI (chính: {enabled[0]}, tổng hạn mức: {self.cfg.daily_free_limit:,} token/ngày).")

    def _build_settings_tab(self) -> QWidget:
        w = QWidget()
        form = QFormLayout(w)
        form.setContentsMargins(20, 20, 20, 20)
        form.setSpacing(10)

        key_hint = QLabel("Tài khoản Google (API Key), model chính / phụ và hạn mức được quản lý ở tab 'AI & Hạn mức'.")
        key_hint.setWordWrap(True)
        key_hint.setStyleSheet("color: #93C5FD; font-size: 11px; padding: 6px 8px; background: #0F172A; border: 1px solid #334155; border-radius: 6px;")

        self.font_size_spin = QSpinBox()
        self.font_size_spin.setRange(10, 48)
        self.font_size_spin.setValue(self.cfg.default_font_size)

        form.addRow("Cấu hình AI:", key_hint)
        form.addRow("Cỡ chữ tiếng Việt:", self.font_size_spin)

        save_btn = QPushButton("Lưu cài đặt")
        save_btn.setStyleSheet("background-color: #2563EB; color: white; font-weight: bold; padding: 8px 18px; border-radius: 8px;")
        save_btn.clicked.connect(self._save_settings_tab)
        form.addRow(save_btn)
        return w

    def _save_settings_tab(self) -> None:
        self.cfg.default_font_size = self.font_size_spin.value()
        save_config(self.cfg)
        QMessageBox.information(self, "Đã lưu", "Đã lưu cài đặt thành công!")

    def _launch_overlay(self) -> None:
        if not self.cfg.gemini_api_key.strip():
            QMessageBox.warning(self, "Thiếu tài khoản Google", "Hãy vào tab 'AI & Hạn mức' bấm '+ Thêm' để thêm tài khoản Google & API Key AI Studio trước nhé!")
            self.tabs.setCurrentWidget(self.ai_tab)
            return
        self.floating_bar.show()
        self.floating_bar.raise_()
        self.floating_bar.activateWindow()

    def _bring_hub_to_front(self) -> None:
        self.showNormal()
        self.raise_()
        self.activateWindow()

    def _on_overlay_attempt(self, model: str) -> None:
        self.db.record_usage(
            self.cfg.provider,
            model or self.cfg.gemini_model,
            0,
            account_id=self._active_account_id(),
        )
        self._rebuild_ai_rows()
        self._update_quota_badge()

    def _on_overlay_tokens(self, tokens: int, model: str) -> None:
        self.db.record_usage(
            self.cfg.provider,
            model or self.cfg.gemini_model,
            tokens,
            account_id=self._active_account_id(),
            tokens_only=True,
        )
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
