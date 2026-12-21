# Comic Translator Hub

Ứng dụng desktop Windows giúp dịch truyện tranh (Manga, Manhwa, Manhua, Comic) sang tiếng Việt theo từng khung thoại **đúng ngữ cảnh**, đóng gói sẵn file `.exe` để ai cũng tải về chạy ngay mà không cần cài Python.

## Tính năng chính
- **Hub quản lý theo từng Bộ truyện**: chia theo Bộ truyện → Chapter → Trang.
- **Lịch sử đã dịch**: ghi nhớ các bộ/chapter đã dịch gần đây, nhấp đúp để tiếp tục ngay.
- **Kéo thả đơn giản**: kéo thả ảnh vào khung giữa, kéo chuột vẽ khung thoại, kéo di chuyển & đổi kích thước 4 góc khung.
- **Dịch đúng ngữ cảnh tiếng Việt**: AI (Google Gemini Vision) đọc cả trang và các khung theo thứ tự đọc (RTL/LTR), giữ đúng xưng hô và cập nhật tóm tắt ngữ cảnh cho trang sau.
- **Nhắc nhở giới hạn miễn phí**: đếm lượt dịch trong ngày, cảnh báo sớm ở 80% và tạm dừng hỏi xác nhận ở 100% để tránh vô tình chuyển sang gói trả phí.

## Tải về & Sử dụng (Không cần cài đặt)
1. Vào mục **Releases** trên GitHub của dự án: `https://github.com/<ten-cua-ban>/<ten-repo>/releases/latest`
2. Tải `ComicTranslatorHub-Windows.zip`, giải nén và chạy `ComicTranslatorHub.exe`.
3. Bấm **Cài đặt API**, dán **Gemini API Key miễn phí** (tạo tại Google AI Studio) → Lưu.
4. Tạo bộ truyện mới → Thêm ảnh (hoặc kéo thả ảnh) → Kéo chuột vẽ khung thoại → Bấm **Dịch trang này**.

## Tự động tạo link tải trên GitHub
Đẩy mã nguồn lên repo GitHub, sau đó gắn tag phiên bản:
```bash
git tag v1.0.0
git push origin v1.0.0
```
GitHub Actions (`.github/workflows/build-release.yml`) sẽ tự động đóng gói `ComicTranslatorHub.exe` thành `ComicTranslatorHub-Windows.zip` và đăng lên mục **Releases**.

## Chạy từ mã nguồn (dành cho dev)
```powershell
pip install -r requirements.txt
python app.py
```
