# Comic Translator Hub (v2.5.1 — Chrome Extension + Windows App)

Bộ công cụ dịch truyện tranh (**Manga, Manhwa, Manhua, Comic** — Nhật, Hàn, Trung, Anh, Tây Ban Nha, Indonesia...) sang tiếng Việt **đúng ngữ cảnh**, hoàn toàn **miễn phí 100%** qua GitHub Releases.

[![Download Latest Release](https://img.shields.io/github/v/release/Mybot12342/comic-translator-hub?label=T%E1%BA%A3i%20b%E1%BA%A3n%20m%E1%BB%9Bi%20nh%E1%BA%A5t&color=2563eb&style=for-the-badge)](https://github.com/Mybot12342/comic-translator-hub/releases/latest)

---

## Tải về ngay (Miễn phí — Không cần cài Python)
👉 **Link tải trực tiếp:** [https://github.com/Mybot12342/comic-translator-hub/releases/latest](https://github.com/Mybot12342/comic-translator-hub/releases/latest)

Trên trang Releases luôn có sẵn 2 file (bản cũ được tự động dọn sạch để tối ưu dung lượng):
1. **`ComicTranslator-ChromeExtension.zip`** *(Khuyên dùng — chạy trực tiếp trên trình duyệt Chrome / Edge / Brave)*
2. **`ComicTranslatorHub-Windows.zip`** *(Bản phần mềm desktop Windows `.exe` độc lập)*

---

## Tính năng nổi bật của bản Chrome Extension (v2.5.1)
- **2 chế độ dịch linh hoạt**:
  1. **`⚡ 1. Dịch toàn truyện`**: Quét song song **5 luồng tải ảnh** + **3 luồng AI miễn phí** kèm **bảng tiến độ 6 bước xử lý** trực quan.
  2. **`⌖ 2. Dịch từng khung`**: Khoanh chuột chọn riêng 1 khung thoại bất kỳ để dịch nhanh (bấm `Esc` để tắt).
- **Hỗ trợ đủ 4 kiểu đọc & 4 loại truyện**:
  - **Single Page / Double Page / Wide Strip / Long Strip** (tự cắt lát dọc cho Manhwa/Webtoon siêu dài, vượt lỗi `403` Webtoon & `blob:` MangaDex).
  - Chọn nhanh **Manga (Nhật) / Manhwa (Hàn) / Manhua (Trung) / Comic (Âu Mỹ)** + **8 nhóm thể loại** để giữ đúng xưng hô.
- **Tự quét & xoay vòng toàn bộ model miễn phí trên Google AI Studio**:
  - Tab **`AI & Hạn mức`** riêng biệt: bấm **`🔄 Quét tất cả model AI Studio`** để nạp mọi model miễn phí có sẵn, bật/tắt & đặt **hạn mức token riêng cho từng AI** (tự chuyển model khi gặp `429 / 503` hoặc hết token).
  - Nút mở nhanh bảng quota thật trên Google AI Studio (`aistudio.google.com/rate-limit`).
- **Tối ưu sâu lượng token & dự đoán trước khi dịch**:
  - Dùng `thinkingLevel: "minimal"`, nén ảnh gửi AI (`768px` / `≤384px` cho 1 khung), bỏ qua dải trống Webtoon & trang màu Ko-fi/credit trong Manga trắng đen.
  - Hiện hộp thoại **dự đoán số token** trước khi dịch.
  - **Cache theo từng chap** (mở lại không tốn token, hoạt động cả trên MangaDex).
- **Font truyện tranh tiếng Việt sắc nét (HiDPI) & gọn trong khung**:
  - 3 bộ font tiếng Việt nhúng sẵn (**Thoại in hoa `Mali Bold`**, **Hành động viền trắng**, **Chiêu thức serif nghiêng**), tự ngắt dòng cân đối và khóa gọn bên trong ô thoại không đè mất viền khung.
  - Bỏ qua SFX (`clank`, `keng`, `boom`...), watermark và trang credit.
- **Quản lý Thư viện, Lịch sử, Nhật ký lỗi (Log) & Tự kiểm tra cập nhật mới** ngay trong Side Panel Hub.

---

## Hướng dẫn cài Chrome Extension trong 30 giây
1. Tải **`ComicTranslator-ChromeExtension.zip`** tại [Releases](https://github.com/Mybot12342/comic-translator-hub/releases/latest) và giải nén ra một thư mục.
2. Mở Chrome (hoặc Edge / Brave), gõ vào thanh địa chỉ: `chrome://extensions`
3. Bật **Chế độ dành cho nhà phát triển (Developer mode)** góc trên bên phải.
4. Bấm **Tải tiện ích đã giải nén (Load unpacked)** → chọn thư mục vừa giải nén.
5. Bấm vào icon Extension mở **Hub**:
   - Tab **Cài đặt**: dán **Gemini API Key miễn phí** (tạo tại [Google AI Studio](https://aistudio.google.com/apikey)) → bấm **Lưu cài đặt**.
   - Tab **AI & Hạn mức**: bấm **`🔄 Quét tất cả model AI Studio`** → **`✓ Bật tất cả model`** → **Lưu**.
6. Mở trang đọc truyện bất kỳ và bấm **`⚡ 1. Dịch toàn truyện`** hoặc **`⌖ 2. Dịch từng khung`**! *(Phím `Alt+T` bật/tắt so sánh Gốc ↔ Dịch).*
