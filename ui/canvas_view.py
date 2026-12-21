from __future__ import annotations

import uuid
from typing import Any

from PySide6.QtCore import QPointF, QRectF, Qt, Signal
from PySide6.QtGui import QBrush, QColor, QFont, QImage, QPainter, QPen, QPixmap, QWheelEvent
from PySide6.QtWidgets import (
    QGraphicsItem,
    QGraphicsPixmapItem,
    QGraphicsRectItem,
    QGraphicsScene,
    QGraphicsView,
)


class BubbleRectItem(QGraphicsRectItem):
    """Draggable & resizable rectangle representing a speech bubble."""

    HANDLE_SIZE = 10.0

    def __init__(self, bubble_data: dict[str, Any], on_changed, on_selected) -> None:
        super().__init__(0, 0, float(bubble_data["w"]), float(bubble_data["h"]))
        self.bubble_data = bubble_data
        self._on_changed = on_changed
        self._on_selected = on_selected
        self._resizing = False
        self._resize_origin = QPointF()
        self._orig_rect = QRectF()

        self.setPos(float(bubble_data["x"]), float(bubble_data["y"]))
        self.setFlags(
            QGraphicsItem.GraphicsItemFlag.ItemIsMovable
            | QGraphicsItem.GraphicsItemFlag.ItemIsSelectable
            | QGraphicsItem.GraphicsItemFlag.ItemSendsGeometryChanges
        )
        self.setAcceptHoverEvents(True)
        self.setZValue(10)

    def _in_resize_handle(self, pos: QPointF) -> bool:
        r = self.rect()
        return (
            pos.x() >= r.right() - self.HANDLE_SIZE * 1.4
            and pos.y() >= r.bottom() - self.HANDLE_SIZE * 1.4
        )

    def hoverMoveEvent(self, event) -> None:
        if self._in_resize_handle(event.pos()):
            self.setCursor(Qt.CursorShape.SizeFDiagCursor)
        else:
            self.setCursor(Qt.CursorShape.OpenHandCursor)
        super().hoverMoveEvent(event)

    def mousePressEvent(self, event) -> None:
        if event.button() == Qt.MouseButton.LeftButton:
            self._on_selected(self.bubble_data["id"])
            if self._in_resize_handle(event.pos()):
                self._resizing = True
                self._resize_origin = event.scenePos()
                self._orig_rect = self.rect()
                event.accept()
                return
        super().mousePressEvent(event)

    def mouseMoveEvent(self, event) -> None:
        if self._resizing:
            delta = event.scenePos() - self._resize_origin
            new_w = max(30.0, self._orig_rect.width() + delta.x())
            new_h = max(24.0, self._orig_rect.height() + delta.y())
            self.setRect(0, 0, new_w, new_h)
            self._sync_data()
            event.accept()
            return
        super().mouseMoveEvent(event)

    def mouseReleaseEvent(self, event) -> None:
        if self._resizing:
            self._resizing = False
            self._sync_data()
            self._on_changed()
            event.accept()
            return
        super().mouseReleaseEvent(event)
        self._sync_data()
        self._on_changed()

    def _sync_data(self) -> None:
        p = self.pos()
        r = self.rect()
        self.bubble_data["x"] = int(round(p.x()))
        self.bubble_data["y"] = int(round(p.y()))
        self.bubble_data["w"] = int(round(r.width()))
        self.bubble_data["h"] = int(round(r.height()))

    def paint(self, painter: QPainter, option, widget=None) -> None:
        r = self.rect()
        selected = self.isSelected()
        has_vi = bool(str(self.bubble_data.get("text_vi", "")).strip())

        if selected:
            pen = QPen(QColor("#2563EB"), 3)
            fill = QColor(37, 99, 235, 38)
        elif has_vi:
            pen = QPen(QColor("#16A34A"), 2)
            fill = QColor(22, 163, 74, 28)
        else:
            pen = QPen(QColor("#F97316"), 2, Qt.PenStyle.DashLine)
            fill = QColor(249, 115, 22, 28)

        painter.setPen(pen)
        painter.setBrush(QBrush(fill))
        painter.drawRect(r)

        # Order badge
        order = self.bubble_data.get("order", "?")
        badge_rect = QRectF(r.left() + 2, r.top() + 2, 26, 20)
        painter.setPen(Qt.PenStyle.NoPen)
        painter.setBrush(QColor("#1E293B"))
        painter.drawRoundedRect(badge_rect, 4, 4)
        painter.setPen(QColor("#FFFFFF"))
        font = QFont()
        font.setBold(True)
        font.setPointSize(9)
        painter.setFont(font)
        painter.drawText(badge_rect, Qt.AlignmentFlag.AlignCenter, f"#{order}")

        # Bottom-right resize handle
        h = self.HANDLE_SIZE
        handle_rect = QRectF(r.right() - h, r.bottom() - h, h, h)
        painter.setBrush(QColor("#2563EB" if selected else "#64748B"))
        painter.drawRect(handle_rect)


class ComicCanvasView(QGraphicsView):
    bubblesChanged = Signal()
    bubbleSelected = Signal(str)
    filesDropped = Signal(list)

    def __init__(self, parent=None) -> None:
        super().__init__(parent)
        self._scene = QGraphicsScene(self)
        self.setScene(self._scene)
        self.setRenderHint(QPainter.RenderHint.Antialiasing)
        self.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform)
        self.setDragMode(QGraphicsView.DragMode.NoDrag)
        self.setAcceptDrops(True)
        self.setBackgroundBrush(QBrush(QColor("#0F172A")))

        self._pixmap_item: QGraphicsPixmapItem | None = None
        self._bubble_items: list[BubbleRectItem] = []
        self._bubbles: list[dict[str, Any]] = []
        self._draw_mode: bool = True
        self._drawing = False
        self._draw_start = QPointF()
        self._temp_rect: QGraphicsRectItem | None = None

    def set_draw_mode(self, enabled: bool) -> None:
        self._draw_mode = enabled
        self.setCursor(Qt.CursorShape.CrossCursor if enabled else Qt.CursorShape.ArrowCursor)

    def load_image(self, image_path: str, bubbles: list[dict[str, Any]]) -> None:
        self._scene.clear()
        self._bubble_items.clear()
        self._bubbles = bubbles

        pixmap = QPixmap(image_path)
        self._pixmap_item = self._scene.addPixmap(pixmap)
        self._pixmap_item.setZValue(0)
        self._scene.setSceneRect(QRectF(pixmap.rect()))
        self._rebuild_bubbles()
        self.fitInView(self._scene.sceneRect(), Qt.AspectRatioMode.KeepAspectRatio)

    def set_preview_pixmap(self, qimage: QImage | None, original_path: str) -> None:
        if not self._pixmap_item:
            return
        if qimage is not None:
            self._pixmap_item.setPixmap(QPixmap.fromImage(qimage))
        else:
            self._pixmap_item.setPixmap(QPixmap(original_path))

    def set_bubbles_visible(self, visible: bool) -> None:
        for item in self._bubble_items:
            item.setVisible(visible)

    def _rebuild_bubbles(self) -> None:
        for item in self._bubble_items:
            self._scene.removeItem(item)
        self._bubble_items.clear()
        for b in self._bubbles:
            rect_item = BubbleRectItem(b, self.bubblesChanged.emit, self.bubbleSelected.emit)
            self._scene.addItem(rect_item)
            self._bubble_items.append(rect_item)

    def refresh_bubbles(self) -> None:
        self._rebuild_bubbles()

    def select_bubble(self, bubble_id: str) -> None:
        for item in self._bubble_items:
            item.setSelected(item.bubble_data["id"] == bubble_id)

    def delete_selected_bubble(self) -> bool:
        selected = [it for it in self._bubble_items if it.isSelected()]
        if not selected:
            return False
        ids = {it.bubble_data["id"] for it in selected}
        self._bubbles[:] = [b for b in self._bubbles if b["id"] not in ids]
        self._rebuild_bubbles()
        self.bubblesChanged.emit()
        return True

    def wheelEvent(self, event: QWheelEvent) -> None:
        factor = 1.15 if event.angleDelta().y() > 0 else 1 / 1.15
        self.scale(factor, factor)

    def mousePressEvent(self, event) -> None:
        if event.button() == Qt.MouseButton.LeftButton and self._draw_mode and self._pixmap_item:
            scene_pos = self.mapToScene(event.pos())
            hit_bubble = any(
                it.isVisible() and it.sceneBoundingRect().contains(scene_pos)
                for it in self._bubble_items
            )
            if not hit_bubble:
                self._drawing = True
                self._draw_start = scene_pos
                self._temp_rect = QGraphicsRectItem(QRectF(scene_pos, scene_pos))
                self._temp_rect.setPen(QPen(QColor("#38BDF8"), 2, Qt.PenStyle.DashLine))
                self._temp_rect.setBrush(QBrush(QColor(56, 189, 248, 35)))
                self._temp_rect.setZValue(20)
                self._scene.addItem(self._temp_rect)
                event.accept()
                return
        super().mousePressEvent(event)

    def mouseMoveEvent(self, event) -> None:
        if self._drawing and self._temp_rect:
            cur = self.mapToScene(event.pos())
            self._temp_rect.setRect(QRectF(self._draw_start, cur).normalized())
            event.accept()
            return
        super().mouseMoveEvent(event)

    def mouseReleaseEvent(self, event) -> None:
        if self._drawing and self._temp_rect:
            rect = self._temp_rect.rect().normalized()
            self._scene.removeItem(self._temp_rect)
            self._temp_rect = None
            self._drawing = False
            if rect.width() >= 24 and rect.height() >= 20:
                new_bubble = {
                    "id": uuid.uuid4().hex[:8],
                    "order": len(self._bubbles) + 1,
                    "x": int(round(rect.x())),
                    "y": int(round(rect.y())),
                    "w": int(round(rect.width())),
                    "h": int(round(rect.height())),
                    "text_orig": "",
                    "text_vi": "",
                    "bg_mode": "auto",
                    "font_size": 20,
                    "color": "#111111",
                }
                self._bubbles.append(new_bubble)
                self._rebuild_bubbles()
                self.select_bubble(new_bubble["id"])
                self.bubbleSelected.emit(new_bubble["id"])
                self.bubblesChanged.emit()
            event.accept()
            return
        super().mouseReleaseEvent(event)

    def keyPressEvent(self, event) -> None:
        if event.key() in (Qt.Key.Key_Delete, Qt.Key.Key_Backspace):
            if self.delete_selected_bubble():
                event.accept()
                return
        super().keyPressEvent(event)

    def dragEnterEvent(self, event) -> None:
        if event.mimeData().hasUrls():
            event.acceptProposedAction()
        else:
            super().dragEnterEvent(event)

    def dragMoveEvent(self, event) -> None:
        if event.mimeData().hasUrls():
            event.acceptProposedAction()
        else:
            super().dragMoveEvent(event)

    def dropEvent(self, event) -> None:
        if event.mimeData().hasUrls():
            paths = [u.toLocalFile() for u in event.mimeData().urls() if u.isLocalFile()]
            img_paths = [p for p in paths if p.lower().endswith((".png", ".jpg", ".jpeg", ".webp"))]
            if img_paths:
                self.filesDropped.emit(sorted(img_paths))
            event.acceptProposedAction()
        else:
            super().dropEvent(event)
