from __future__ import annotations

from PySide6.QtWidgets import (
    QComboBox,
    QDialog,
    QDialogButtonBox,
    QFileDialog,
    QFormLayout,
    QHBoxLayout,
    QLabel,
    QLineEdit,
    QPushButton,
    QSpinBox,
)

from core.config import AppConfig


class SettingsDialog(QDialog):
    def __init__(self, cfg: AppConfig, parent=None) -> None:
        super().__init__(parent)
        self.setWindowTitle("Cài đặt dịch & Giới hạn miễn phí")
        self.resize(480, 380)
        self._cfg = cfg

        layout = QFormLayout(self)

        self.provider_combo = QComboBox()
        self.provider_combo.addItem("Google Gemini (Khuyên dùng - Có gói miễn phí)", "gemini")
        self.provider_combo.addItem("OpenAI / API tương thích", "openai")
        idx = self.provider_combo.findData(cfg.provider)
        if idx >= 0:
            self.provider_combo.setCurrentIndex(idx)

        self.gemini_key = QLineEdit(cfg.gemini_api_key)
        self.gemini_key.setEchoMode(QLineEdit.EchoMode.Password)
        self.gemini_key.setPlaceholderText("Dán API Key miễn phí từ Google AI Studio")

        self.gemini_model = QLineEdit(cfg.gemini_model)

        self.openai_key = QLineEdit(cfg.openai_api_key)
        self.openai_key.setEchoMode(QLineEdit.EchoMode.Password)
        self.openai_base = QLineEdit(cfg.openai_base_url)
        self.openai_model = QLineEdit(cfg.openai_model)

        self.daily_limit = QSpinBox()
        self.daily_limit.setRange(1, 5000)
        self.daily_limit.setValue(cfg.daily_free_limit)

        self.warn_pct = QSpinBox()
        self.warn_pct.setRange(10, 99)
        self.warn_pct.setSuffix("%")
        self.warn_pct.setValue(cfg.warn_threshold_percent)

        font_row = QHBoxLayout()
        self.font_edit = QLineEdit(cfg.font_path)
        self.font_edit.setPlaceholderText("Để trống sẽ tự chọn font tiếng Việt hệ thống")
        pick_btn = QPushButton("Chọn...")
        pick_btn.clicked.connect(self._pick_font)
        font_row.addWidget(self.font_edit, 1)
        font_row.addWidget(pick_btn)

        self.font_size = QSpinBox()
        self.font_size.setRange(10, 60)
        self.font_size.setValue(cfg.default_font_size)

        layout.addRow("Nhà cung cấp AI:", self.provider_combo)
        layout.addRow("Gemini API Key:", self.gemini_key)
        layout.addRow("Gemini Model:", self.gemini_model)
        layout.addRow("OpenAI API Key:", self.openai_key)
        layout.addRow("OpenAI Base URL:", self.openai_base)
        layout.addRow("OpenAI Model:", self.openai_model)
        layout.addRow("Giới hạn miễn phí / ngày:", self.daily_limit)
        layout.addRow("Nhắc sớm khi đạt:", self.warn_pct)
        layout.addRow("Font chữ tiếng Việt (.ttf):", font_row)
        layout.addRow("Cỡ chữ mặc định:", self.font_size)

        note = QLabel("Lưu ý: API Key chỉ lưu trên máy bạn (%APPDATA%\\ComicTranslatorHub).")
        note.setStyleSheet("color: #94A3B8; font-size: 11px;")
        layout.addRow(note)

        buttons = QDialogButtonBox(QDialogButtonBox.StandardButton.Save | QDialogButtonBox.StandardButton.Cancel)
        buttons.accepted.connect(self.accept)
        buttons.rejected.connect(self.reject)
        layout.addRow(buttons)

    def _pick_font(self) -> None:
        path, _ = QFileDialog.getOpenFileName(self, "Chọn font chữ", "", "Font (*.ttf *.otf)")
        if path:
            self.font_edit.setText(path)

    def to_config(self) -> AppConfig:
        return AppConfig(
            provider=self.provider_combo.currentData(),
            gemini_api_key=self.gemini_key.text().strip(),
            gemini_model=self.gemini_model.text().strip() or "gemini-3.5-flash-lite",
            openai_api_key=self.openai_key.text().strip(),
            openai_base_url=self.openai_base.text().strip() or "https://api.openai.com/v1",
            openai_model=self.openai_model.text().strip() or "gpt-4o-mini",
            daily_free_limit=self.daily_limit.value(),
            warn_threshold_percent=self.warn_pct.value(),
            default_reading_order=self._cfg.default_reading_order,
            font_path=self.font_edit.text().strip(),
            default_font_size=self.font_size.value(),
        )
