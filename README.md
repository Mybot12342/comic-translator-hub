# Comic Translator Hub (Chrome Extension v2.0 + Windows App)

Bộ công cụ dịch truyện tranh (Manga, Manhwa, Manhua, Comic — Nhật, Hàn, Trung, Anh, Tây Ban Nha...) sang tiếng Việt **đúng ngữ cảnh**, hoàn toàn miễn phí qua GitHub Releases.

## 1. Bản Chrome Extension v2.0 (Khuyên dùng — Quét Toàn Chap Trực Tiếp Trên Web)
- **Quét toàn bộ chapter chỉ với 1 nút bấm**: Tự phát hiện toàn bộ trang truyện (bỏ qua quảng cáo, tự xử lý lazy-load & lỗi CORS), tự nhận diện khung thoại & chữ nổi ngoài khung.
- **Đồng bộ 3 bộ font tiếng Việt nhúng sẵn** hòa quyện tự nhiên vào khung truyện:
  - **Chiêu thức / Kỹ năng**: Font serif sắc cạnh nghiêng kiểu fantasy (*Philosopher Bold Italic*).
  - **Hành động / Hét / Chữ nổi trên đường tốc độ**: Font đậm nghiêng viết hoa (*Barlow Condensed ExtraBold Italic*) kèm **viền trắng dày bo tròn**.
  - **Thoại thường**: Font truyện tranh viết tay (*Patrick Hand*), xóa nền mềm theo đúng màu bên trong bong bóng thoại.
- **Giữ mạch ngữ cảnh xuyên suốt cả chap** + tự lưu bảng tên nhân vật/xưng hô theo từng bộ truyện.
- **Hub Bộ truyện & Lịch sử** ngay trong Side Panel + bộ nhớ đệm (mở lại chap cũ không tốn lượt API).
- **Bảo vệ gói miễn phí**: Tự đếm lượt dịch trong ngày, cảnh báo ở **80%** và tạm dừng hỏi xác nhận ở **100%** để tránh vô tình trả phí.

### Cách cài Chrome Extension miễn phí (30 giây)
1. Tải `ComicTranslator-ChromeExtension.zip` tại [GitHub Releases](https://github.com/Mybot12342/comic-translator-hub/releases/latest) và giải nén ra một thư mục (ví dụ `C:\ComicTranslatorExtension`).
2. Mở Google Chrome (hoặc Edge / Brave), gõ vào thanh địa chỉ: `chrome://extensions`
3. Bật **Chế độ dành cho nhà phát triển (Developer mode)** ở góc trên bên phải.
4. Bấm **Tải tiện ích đã giải nén (Load unpacked)** → chọn thư mục vừa giải nén.
5. Bấm vào biểu tượng Extension để mở **Hub**, vào tab **Cài đặt & Font** dán **Gemini API Key miễn phí** (tạo tại Google AI Studio) → bấm **Lưu cài đặt**.
6. Mở bất kỳ trang đọc truyện nào và bấm **⚡ Quét toàn chap**! *(Phím tắt `Alt+T` để bật/tắt so sánh Gốc ↔ Dịch).*

---

## 2. Bản Desktop Windows (.exe — Kéo Thả Khung Dịch Ngoại Tuyến)
1. Tải `ComicTranslatorHub-Windows.zip` tại [GitHub Releases](https://github.com/Mybot12342/comic-translator-hub/releases/latest).
2. Giải nén và chạy `ComicTranslatorHub.exe` (không cần cài Python).
3. Dán Gemini API Key trong **Cài đặt API**, tạo Bộ truyện, kéo thả ảnh & vẽ khung dịch.

---

## Tự động phát hành phiên bản mới lên GitHub
```powershell
git add .
git commit -m "Release v2.0.0 Chrome Extension"
git push origin main
git tag v2.0.0
git push origin v2.0.0
```
GitHub Actions sẽ tự đóng gói cả `ComicTranslator-ChromeExtension.zip` và `ComicTranslatorHub-Windows.zip` lên mục **Releases**.
