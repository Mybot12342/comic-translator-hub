# Comic Translator Hub (v3.0.9 — Chrome Extension + Windows Desktop)

Công cụ dịch truyện tranh (**Manga, Manhwa, Manhua, Comic**) sang tiếng Việt **đúng ngữ cảnh**, hoàn toàn **miễn phí 100%** qua GitHub Releases.

[![Download Latest Release](https://img.shields.io/github/v/release/Mybot12342/comic-translator-hub?label=T%E1%BA%A3i%20b%E1%BA%A3n%20m%E1%BB%9Bi%20nh%E1%BA%A5t&color=2563eb&style=for-the-badge)](https://github.com/Mybot12342/comic-translator-hub/releases/latest)

---

## Tải về ngay (Miễn phí — Không cần cài Python)
👉 **Link tải trực tiếp:** [https://github.com/Mybot12342/comic-translator-hub/releases/latest](https://github.com/Mybot12342/comic-translator-hub/releases/latest)

Mỗi bản phát hành có gắn rõ đuôi phiên bản:
1. **`ComicTranslator-ChromeExtension-v3.0.9.zip`** — Tiện ích Chrome / Edge / Brave (đọc trực tiếp trên web)
2. **`ComicTranslatorHub-Windows-v3.0.9.zip`** — App Windows `.exe` độc lập (kèm **thanh dịch nổi trên màn hình/web** + tải ảnh truyện lên)

---

## Hướng dẫn cài & sử dụng Google Chrome Extension
1. Tải **`ComicTranslator-ChromeExtension-v3.0.9.zip`** tại [Releases](https://github.com/Mybot12342/comic-translator-hub/releases/latest) và giải nén.
2. Mở Google Chrome (hoặc Edge / Brave) → gõ **`chrome://extensions`**.
3. Bật **Chế độ dành cho nhà phát triển (Developer mode)** góc trên bên phải.
4. Bấm **Tải tiện ích đã giải nén (Load unpacked)** → chọn thư mục vừa giải nén.
5. Bấm vào icon Extension để mở **Hub** → tab **Cài đặt** → dán **Gemini API Key miễn phí** (tạo tại [Google AI Studio](https://aistudio.google.com/apikey)) → bấm **Lưu cài đặt**.
6. Mở trang đọc truyện bất kỳ và bấm:
   - **`⚡ 1. Dịch toàn truyện`** để dịch cả chương tự động.
   - **`⌖ 2. Dịch từng khung`** để khoanh chuột dịch riêng 1 bóng thoại (`Esc` để thoát).
   - Phím **`Alt+T`** để bật/tắt so sánh ảnh **Gốc ↔ Dịch**.

---

## Tính năng chính (v3.0.9)
- **2 chế độ dịch**: **`⚡ 1. Dịch toàn truyện`** (song song đa luồng + bảng tiến độ 6 bước) và **`⌖ 2. Dịch từng khung`** (khoanh chuột dịch riêng 1 khung thoại, bấm `Esc` để tắt).
- **Hỗ trợ đủ 4 kiểu đọc & 4 loại truyện**: Single Page / Double Page / Wide Strip / Long Strip • Manga / Manhwa / Manhua / Comic + 8 thể loại.
- **Tối ưu sâu token**: `thinkingLevel: "minimal"`, nén ảnh tạm trong RAM (`640px JPEG`, 0 MB ổ cứng), bỏ qua dải trống Webtoon & trang màu credit/Ko-fi trong Manga trắng đen, tự đổi model khi vượt `90%` token.
- **Font truyện tranh tiếng Việt sắc nét (HiDPI)**: `Mali Bold` in hoa gọn trong khung thoại, giữ nguyên viền bong bóng, bỏ qua SFX (`clank`, `keng`, `boom`...).
- **Cache theo từng chap** (mở lại `0 token`, hoạt động cả trên MangaDex) + **Quản lý Thư viện / Lịch sử / Nhật ký lỗi (Log)**.
- **App Desktop đồng bộ giao diện** kèm icon riêng và **thanh dịch nổi luôn nằm trên cùng** màn hình.

---

## 7 Model AI miễn phí tích hợp sẵn (tự xoay vòng khi hết lượt / `≥ 90%` token)
| Model | RPM | TPM |
| --- | --- | --- |
| **Gemini 3.5 Flash Lite** | 15 | 250K |
| **Gemini 3.1 Flash Lite** | 15 | 250K |
| **Gemini Helium** | 5 | 250K |
| **Gemini 4 Hydrogen** | 5 | 250K |
| **Gemini 3.8 Flash** | 5 | 250K |
| **Gemini 3.6 Flash** | 5 | 250K |
| **Gemini 3 Flash** | 5 | 250K |

*(Mỗi người dùng tự tạo 1 API Key miễn phí riêng tại [Google AI Studio](https://aistudio.google.com/apikey) nên không bị dùng chung lượt dịch.)*
