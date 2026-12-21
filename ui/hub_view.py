from __future__ import annotations

from pathlib import Path
from typing import Any

from PySide6.QtCore import Qt, Signal
from PySide6.QtGui import QPixmap
from PySide6.QtWidgets import (
    QComboBox,
    QDialog,
    QDialogButtonBox,
    QFormLayout,
    QFrame,
    QGridLayout,
    QHBoxLayout,
    QLabel,
    QLineEdit,
    QListWidget,
    QListWidgetItem,
    QMessageBox,
    QPushButton,
    QScrollArea,
    QSplitter,
    QVBoxLayout,
    QWidget,
)

from core.database import Database


class NewSeriesDialog(QDialog):
    def __init__(self, parent=None) -> None:
        super().__init__(parent)
        self.setWindowTitle("Tạo bộ truyện mới")
        self.resize(380, 220)

        layout = QFormLayout(self)
        self.title_edit = QLineEdit()
        self.title_edit.setPlaceholderText("Ví dụ: Doraemon, Solo Leveling...")

        self.genre_combo = QComboBox()
        self.genre_combo.addItems(["Học đường", "Hành động", "Hài hước", "Tiên hiệp / Kiếm hiệp", "Đô thị / Manhwa", "Lãng mạn", "Kinh dị"])

        self.order_combo = QComboBox()
        self.order_combo.addItem("Phải → Trái (Manga Nhật)", "RTL")
        self.order_combo.addItem("Trái → Phải (Manhwa / Manhua / Comic)", "LTR")

        self.lang_combo = QComboBox()
        self.lang_combo.addItems(["Tự động", "Tiếng Nhật", "Tiếng Hàn", "Tiếng Trung", "Tiếng Anh"])

        layout.addRow("Tên bộ truyện:", self.title_edit)
        layout.addRow("Thể loại:", self.genre_combo)
        layout.addRow("Thứ tự đọc:", self.order_combo)
        layout.addRow("Ngôn ngữ gốc:", self.lang_combo)

        buttons = QDialogButtonBox(QDialogButtonBox.StandardButton.Ok | QDialogButtonBox.StandardButton.Cancel)
        buttons.accepted.connect(self.accept)
        buttons.rejected.connect(self.reject)
        layout.addRow(buttons)

    def get_values(self) -> dict[str, str]:
        return {
            "title": self.title_edit.text().strip(),
            "genre": self.genre_combo.currentText(),
            "reading_order": self.order_combo.currentData(),
            "source_lang": self.lang_combo.currentText(),
        }


class SeriesCard(QFrame):
    openClicked = Signal(int)
    deleteClicked = Signal(int)

    def __init__(self, series: dict[str, Any], parent=None) -> None:
        super().__init__(parent)
        self.series_id = int(series["id"])
        self.setFrameShape(QFrame.Shape.StyledPanel)
        self.setStyleSheet(
            """
            SeriesCard {
                background-color: #1E293B;
                border: 1px solid #334155;
                border-radius: 10px;
            }
            SeriesCard:hover {
                border: 1px solid #3B82F6;
            }
            """
        )
        self.setFixedWidth(210)

        layout = QVBoxLayout(self)
        layout.setContentsMargins(10, 10, 10, 10)
        layout.setSpacing(6)

        cover = QLabel()
        cover.setFixedHeight(140)
        cover.setAlignment(Qt.AlignmentFlag.AlignCenter)
        cover.setStyleSheet("background-color: #0F172A; border-radius: 6px; color: #64748B;")
        cover_path = series.get("cover_path", "")
        if cover_path and Path(cover_path).exists():
            pm = QPixmap(cover_path).scaled(190, 140, Qt.AspectRatioMode.KeepAspectRatio, Qt.TransformationMode.SmoothTransformation)
            cover.setPixmap(pm)
        else:
            cover.setText("Chưa có ảnh bìa")
        layout.addWidget(cover)

        title = QLabel(series["title"])
        title.setWordWrap(True)
        title.setStyleSheet("color: #F8FAFC; font-weight: bold; font-size: 13px;")
        layout.addWidget(title)

        meta = QLabel(
            f"{series.get('genre', '')} • {series.get('reading_order', 'RTL')}\n"
            f"{series.get('chapter_count', 0)} chap • {series.get('translated_count', 0)}/{series.get('page_count', 0)} trang"
        )
        meta.setStyleSheet("color: #94A3B8; font-size: 11px;")
        layout.addWidget(meta)

        btn_row = QHBoxLayout()
        open_btn = QPushButton("Mở bộ truyện")
        open_btn.setStyleSheet("background-color: #2563EB; color: white; border-radius: 6px; padding: 5px 8px; font-weight: bold;")
        open_btn.clicked.connect(lambda: self.openClicked.emit(self.series_id))
        del_btn = QPushButton("Xóa")
        del_btn.setStyleSheet("background-color: #334155; color: #FCA5A5; border-radius: 6px; padding: 5px 8px;")
        del_btn.clicked.connect(lambda: self.deleteClicked.emit(self.series_id))
        btn_row.addWidget(open_btn, 1)
        btn_row.addWidget(del_btn)
        layout.addLayout(btn_row)


class HubView(QWidget):
    openSeriesRequested = Signal(int)
    openChapterRequested = Signal(int, int)  # series_id, chapter_id

    def __init__(self, db: Database, parent=None) -> None:
        super().__init__(parent)
        self.db = db

        root = QVBoxLayout(self)
        root.setContentsMargins(16, 16, 16, 16)
        root.setSpacing(12)

        header = QHBoxLayout()
        title = QLabel("Thư Viện Bộ Truyện")
        title.setStyleSheet("font-size: 20px; font-weight: bold; color: #F8FAFC;")
        header.addWidget(title)
        header.addStretch()

        new_btn = QPushButton("+ Tạo bộ truyện mới")
        new_btn.setStyleSheet("background-color: #2563EB; color: white; padding: 8px 16px; border-radius: 8px; font-weight: bold;")
        new_btn.clicked.connect(self._create_series)
        header.addWidget(new_btn)
        root.addLayout(header)

        splitter = QSplitter(Qt.Orientation.Horizontal)

        # Left: Series grid
        scroll = QScrollArea()
        scroll.setWidgetResizable(True)
        scroll.setStyleSheet("QScrollArea { border: none; background-color: transparent; }")
        self.grid_container = QWidget()
        self.grid = QGridLayout(self.grid_container)
        self.grid.setAlignment(Qt.AlignmentFlag.AlignTop | Qt.AlignmentFlag.AlignLeft)
        self.grid.setSpacing(14)
        scroll.setWidget(self.grid_container)
        splitter.addWidget(scroll)

        # Right: Translation History
        hist_panel = QFrame()
        hist_panel.setFixedWidth(300)
        hist_panel.setStyleSheet("background-color: #1E293B; border-radius: 10px; border: 1px solid #334155;")
        hist_layout = QVBoxLayout(hist_panel)
        hist_layout.setContentsMargins(12, 12, 12, 12)

        hist_title = QLabel("Lịch sử đã dịch gần đây")
        hist_title.setStyleSheet("font-size: 14px; font-weight: bold; color: #F8FAFC; border: none;")
        hist_layout.addWidget(hist_title)

        self.hist_list = QListWidget()
        self.hist_list.setStyleSheet(
            """
            QListWidget { background: #0F172A; border: none; border-radius: 6px; color: #E2E8F0; }
            QListWidget::item { padding: 8px; border-bottom: 1px solid #1E293B; }
            QListWidget::item:selected { background: #2563EB; }
            """
        )
        self.hist_list.itemDoubleClicked.connect(self._on_history_double_click)
        hist_layout.addWidget(self.hist_list)

        hint = QLabel("Mẹo: Nhấp đúp vào một mục lịch sử để mở tiếp bộ truyện.")
        hint.setWordWrap(True)
        hint.setStyleSheet("color: #94A3B8; font-size: 11px; border: none;")
        hist_layout.addWidget(hint)

        splitter.addWidget(hist_panel)
        splitter.setStretchFactor(0, 1)
        root.addWidget(splitter, 1)

        self.refresh()

    def refresh(self) -> None:
        while self.grid.count():
            item = self.grid.takeAt(0)
            w = item.widget()
            if w:
                w.deleteLater()

        series_list = self.db.list_series()
        if not series_list:
            empty = QLabel("Chưa có bộ truyện nào.\nBấm '+ Tạo bộ truyện mới' để bắt đầu dịch!")
            empty.setStyleSheet("color: #94A3B8; font-size: 14px; padding: 30px;")
            self.grid.addWidget(empty, 0, 0)
        else:
            cols = 3
            for idx, s in enumerate(series_list):
                card = SeriesCard(s)
                card.openClicked.connect(self.openSeriesRequested.emit)
                card.deleteClicked.connect(self._delete_series)
                self.grid.addWidget(card, idx // cols, idx % cols)

        self.hist_list.clear()
        for h in self.db.list_history(limit=30):
            chap = f" • {h['chapter_title']}" if h.get("chapter_title") else ""
            text = f"{h['series_title']}{chap}\n{h['action']} ({h['created_at']})"
            item = QListWidgetItem(text)
            item.setData(Qt.ItemDataRole.UserRole, (h["series_id"], h.get("chapter_id")))
            self.hist_list.addItem(item)

    def _create_series(self) -> None:
        dlg = NewSeriesDialog(self)
        if dlg.exec() == QDialog.DialogCode.Accepted:
            vals = dlg.get_values()
            if not vals["title"]:
                QMessageBox.warning(self, "Thiếu tên", "Vui lòng nhập tên bộ truyện.")
                return
            series_id = self.db.create_series(**vals)
            self.db.create_chapter(series_id, "Chapter 1")
            self.refresh()
            self.openSeriesRequested.emit(series_id)

    def _delete_series(self, series_id: int) -> None:
        reply = QMessageBox.question(
            self,
            "Xóa bộ truyện",
            "Bạn chắc chắn muốn xóa bộ truyện này khỏi thư viện (không xóa file ảnh gốc trên máy)?",
        )
        if reply == QMessageBox.StandardButton.Yes:
            self.db.delete_series(series_id)
            self.refresh()

    def _on_history_double_click(self, item: QListWidgetItem) -> None:
        series_id, chapter_id = item.data(Qt.ItemDataRole.UserRole)
        if chapter_id:
            self.openChapterRequested.emit(int(series_id), int(chapter_id))
        else:
            self.openSeriesRequested.emit(int(series_id))
