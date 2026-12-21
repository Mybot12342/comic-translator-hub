from __future__ import annotations

from PySide6.QtCore import QUrl
from PySide6.QtGui import QDesktopServices
from PySide6.QtWidgets import (
    QFrame,
    QHBoxLayout,
    QLabel,
    QMainWindow,
    QMessageBox,
    QPushButton,
    QStackedWidget,
    QVBoxLayout,
    QWidget,
)

from core.config import AppConfig, load_config, save_config
from core.database import Database
from core.updater import APP_VERSION, check_for_update
from core.usage_tracker import UsageTracker
from ui.editor_view import EditorView
from ui.hub_view import HubView
from ui.settings_dialog import SettingsDialog


class MainWindow(QMainWindow):
    def __init__(self) -> None:
        super().__init__()
        self.setWindowTitle("Comic Translator Hub — Dịch Truyện Theo Khung Ngữ Cảnh")
        self.resize(1280, 780)

        self.cfg: AppConfig = load_config()
        self.db = Database()
        self.tracker = UsageTracker(self.db)

        central = QWidget()
        self.setCentralWidget(central)
        root = QVBoxLayout(central)
        root.setContentsMargins(0, 0, 0, 0)
        root.setSpacing(0)

        # Top global status / quota bar
        top_bar = QFrame()
        top_bar.setStyleSheet("background-color: #0B1120; border-bottom: 1px solid #1E293B;")
        tb_lay = QHBoxLayout(top_bar)
        tb_lay.setContentsMargins(14, 8, 14, 8)

        brand = QLabel("COMIC TRANSLATOR HUB")
        brand.setStyleSheet("color: #60A5FA; font-weight: bold; font-size: 13px; letter-spacing: 1px;")
        tb_lay.addWidget(brand)
        tb_lay.addStretch()

        self.quota_label = QLabel("")
        self.quota_label.setStyleSheet("color: #94A3B8; font-size: 12px; padding: 3px 10px; border-radius: 6px;")
        tb_lay.addWidget(self.quota_label)

        update_btn = QPushButton(f"Kiểm tra cập nhật (v{APP_VERSION})")
        update_btn.setStyleSheet("background-color: #1E293B; color: #93C5FD; padding: 5px 10px; border-radius: 6px;")
        update_btn.clicked.connect(self._check_update)
        tb_lay.addWidget(update_btn)

        settings_btn = QPushButton("Cài đặt API")
        settings_btn.setStyleSheet("background-color: #1E293B; color: #E2E8F0; padding: 5px 12px; border-radius: 6px;")
        settings_btn.clicked.connect(self._open_settings)
        tb_lay.addWidget(settings_btn)
        root.addWidget(top_bar)

        # Stacked views
        self.stack = QStackedWidget()
        self.hub_view = HubView(self.db)
        self.editor_view = EditorView(self.db, lambda: self.cfg, self.tracker)

        self.hub_view.openSeriesRequested.connect(self._open_series)
        self.hub_view.openChapterRequested.connect(self._open_chapter)
        self.editor_view.backToHubRequested.connect(self._back_to_hub)
        self.editor_view.usageUpdated.connect(self._update_quota_badge)

        self.stack.addWidget(self.hub_view)
        self.stack.addWidget(self.editor_view)
        root.addWidget(self.stack, 1)

        self._apply_theme()
        self._update_quota_badge()

    def _apply_theme(self) -> None:
        self.setStyleSheet(
            """
            QMainWindow, QWidget {
                background-color: #0F172A;
                color: #E2E8F0;
                font-family: 'Segoe UI', Arial, sans-serif;
            }
            QPushButton {
                background-color: #334155;
                color: #F8FAFC;
                border: none;
                padding: 6px 10px;
                border-radius: 6px;
            }
            QPushButton:hover { background-color: #475569; }
            QPushButton:checked { background-color: #16A34A; }
            QLineEdit, QTextEdit, QComboBox, QSpinBox, QListWidget {
                background-color: #0F172A;
                color: #F8FAFC;
                border: 1px solid #334155;
                border-radius: 6px;
                padding: 4px;
            }
            """
        )

    def _update_quota_badge(self) -> None:
        status = self.tracker.get_status(self.cfg)
        if status.is_reached:
            self.quota_label.setText(f"⚠ Đã đạt giới hạn miễn phí: {status.used_today}/{status.daily_limit} lượt hôm nay")
            self.quota_label.setStyleSheet("background-color: #7F1D1D; color: #FECACA; font-weight: bold; padding: 3px 10px; border-radius: 6px;")
        elif status.is_warning:
            self.quota_label.setText(f"⚠ Sắp chạm giới hạn miễn phí: {status.used_today}/{status.daily_limit} lượt ({status.percent:.0f}%)")
            self.quota_label.setStyleSheet("background-color: #78350F; color: #FDE68A; font-weight: bold; padding: 3px 10px; border-radius: 6px;")
        else:
            self.quota_label.setText(f"Hôm nay: {status.used_today}/{status.daily_limit} lượt miễn phí")
            self.quota_label.setStyleSheet("color: #94A3B8; font-size: 12px; padding: 3px 10px;")

    def _open_series(self, series_id: int) -> None:
        self.editor_view.open_series(series_id)
        self.stack.setCurrentWidget(self.editor_view)

    def _open_chapter(self, series_id: int, chapter_id: int) -> None:
        self.editor_view.open_series(series_id, chapter_id)
        self.stack.setCurrentWidget(self.editor_view)

    def _back_to_hub(self) -> None:
        self.hub_view.refresh()
        self.stack.setCurrentWidget(self.hub_view)

    def _open_settings(self) -> None:
        dlg = SettingsDialog(self.cfg, self)
        if dlg.exec():
            self.cfg = dlg.to_config()
            save_config(self.cfg)
            self._update_quota_badge()

    def _check_update(self) -> None:
        info = check_for_update()
        if info["has_update"]:
            reply = QMessageBox.information(
                self,
                "Có bản cập nhật mới!",
                f"Đã có phiên bản mới: v{info['latest']} (bạn đang dùng v{info['current']}).\n\n"
                "Bấm OK để mở trang tải trực tiếp trên GitHub Releases.",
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
