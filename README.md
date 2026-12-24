# Comic Translator Hub (v3.0.11 — Chrome Extension + Windows Desktop)

Công cụ dịch truyện tranh (**Manga, Manga 4-koma, Manhwa, Manhua, Comic**) sang tiếng Việt **đúng ngữ cảnh**, hoàn toàn **miễn phí 100%** qua GitHub Releases.

[![Download Latest Release](https://img.shields.io/github/v/release/Mybot12342/comic-translator-hub?label=T%E1%BA%A3i%20b%E1%BA%A3n%20m%E1%BB%9Bi%20nh%E1%BA%A5t&color=2563eb&style=for-the-badge)](https://github.com/Mybot12342/comic-translator-hub/releases/latest)

---

## Tải về ngay (Miễn phí — Không cần cài Python)
👉 **Link tải trực tiếp:** [https://github.com/Mybot12342/comic-translator-hub/releases/latest](https://github.com/Mybot12342/comic-translator-hub/releases/latest)

Mỗi bản phát hành có gắn rõ đuôi phiên bản:
1. **`ComicTranslator-ChromeExtension-v3.0.11.zip`** — Tiện ích Chrome / Edge / Brave (đọc trực tiếp trên web)
2. **`ComicTranslatorHub-Windows-v3.0.11.zip`** — App Windows `.exe` độc lập (kèm **thanh dịch nổi trên màn hình/web** + tải ảnh truyện lên)

---

## 9 Model AI miễn phí tích hợp sẵn (tự xoay vòng khi bận / hết lượt)

| Nhóm | Model | RPM | TPM | RPD (ngày) |
| --- | --- | --- | --- | --- |
| **Chính (cao quota)** | **Gemma 4 26B A4B** (`gemma-4-26b-a4b-it`) | 30 | 16K | 14.400 |
| **Chính (cao quota)** | **Gemma 4 31B** (`gemma-4-31b-it`) | 30 | 16K | 14.400 |
| **Chính (rất nhanh)** | **Gemini 3.5 Flash Lite** (`gemini-3.5-flash-lite`) | 15 | 250K | 500 |
| **Chính (rất nhanh)** | **Gemini 3.1 Flash Lite** (`gemini-3.1-flash-lite`) | 15 | 250K | 500 |
| **Dự phòng cuối** | **Gemini Helium** (`gemini-helium`) | 5 | 250K | 20 |
| **Dự phòng cuối** | **Gemini 4 Hydrogen** (`gemini-4-hydrogen`) | 5 | 250K | 20 |
| **Dự phòng cuối** | **Gemini 3.8 Flash** (`gemini-3.8-flash`) | 5 | 250K | 20 |
| **Dự phòng cuối** | **Gemini 3.6 Flash** (`gemini-3.6-flash`) | 5 | 250K | 20 |
| **Dự phòng cuối** | **Gemini 3 Flash** (`gemini-3-flash`) | 5 | 250K | 20 |

*(Mỗi người dùng tự tạo 1 API Key miễn phí riêng tại [Google AI Studio](https://aistudio.google.com/apikey) nên không bị dùng chung lượt dịch. Extension tự bảo vệ 5 model 20-RPD, chỉ chuyển sang khi 4 model cao quota đã hết RPD trong ngày.)*

---

## Tính năng chính (v3.0.11)
- **Skill dịch chuyên biệt theo loại truyện:**
  - **`MANGA_TRANSLATION_SKILL`** (cho `Manga` & `Manga 4-koma`): thích ứng văn phong theo thể loại (Shonen, Fantasy/Isekai, Hài hước, Shoujo, Seinen, Sci-fi), đọc sắc thái viền bóng thoại & biểu cảm, quy tắc đọc 4-koma.
  - **`MANHWA_TRANSLATION_SKILL`** (cho `Manhwa` / Webtoon màu): quy trình đọc 2 bước (bóng thoại trước → môi trường sau), nhận diện màu/viền bóng thoại (gồm cả **Lãng mạn / Tình cảm — Romance / Drama**, Hệ thống, Murim, Rofan), phân biệt kính ngữ Hàn.
- **Tối ưu tốc độ & token:** chạy tối đa **4 luồng song song**, ép ảnh **1 Vision tile** (`258 tok`), ghép lô dọc thông minh cho Manhwa, **tách 2 cột tự động cho 4-koma**, tự động sửa các bóng AI lỡ chép nguyên tiếng Anh bằng lượt text-only siêu nhẹ.
- **Xóa chữ & sắp chữ chuẩn hình dạng:** dò trọn lòng bóng bằng BFS + 2 lớp bóng hở/tia sáng + phân biệt khung vuông (`narration_box`) vs bóng elip (`solid_bubble`), chống đè/trùng nội dung và giữ nguyên kích thước ảnh gốc (baked image, 0 trôi khi cuộn).
- **Trí nhớ tự học (Self-Learning Memory):** Series Bible + từ điển tự xếp hạng (`pinned` bảo vệ không ghi đè) + học từ các lần sửa tay + chưng cất trí nhớ nền không gửi ảnh.
- **Cache 3 lớp (`0 token` khi đọc lại):** theo chap, theo URL, và theo vân tay ảnh `dHash`.

---

## Hướng dẫn cài Chrome Extension trong 30 giây
1. Tải **`ComicTranslator-ChromeExtension-v3.0.11.zip`** tại [Releases](https://github.com/Mybot12342/comic-translator-hub/releases/latest) và giải nén.
2. Mở Chrome (hoặc Edge / Brave) → gõ **`chrome://extensions`**.
3. Bật **Chế độ dành cho nhà phát triển (Developer mode)** ở góc trên bên phải.
4. Bấm **Tải tiện ích đã giải nén (Load unpacked)** → chọn thư mục vừa giải nén.
5. Bấm icon Extension để mở **Hub** → tab **AI & Hạn mức** → dán **Gemini API Key miễn phí** và lưu lại.

---

## Hướng dẫn sử dụng các tính năng trong Extension

### 1. Quản lý tài khoản Google & Hạn mức (tab *AI & Hạn mức*)
- **Nhiều tài khoản Google:** thêm nhiều API Key (ví dụ: *Cá nhân*, *Phụ*) và chuyển đổi nhanh bất cứ lúc nào. Lịch sử quota & cooldown được **tách riêng hoàn toàn theo từng API Key**.
- **Theo dõi 3 thanh chuẩn Google AI Studio:** **RPM (60 giây)** • **TPM (60 giây)** • **RPD (ngày, tự reset lúc 00:00 PT ≈ 15:00 giờ VN)**.
- **Đồng bộ RPD thực tế:** mở sẵn tab `aistudio.google.com/rate-limit`, chờ bảng hiện ra rồi bấm nút đồng bộ trong Hub để khớp đúng số lượt đã dùng trên AI Studio.
- **Bật/tắt & sắp xếp thứ tự model:** giữ bật 4 model cao quota (`Gemma 4 26B`, `Gemma 4 31B`, `Gemini 3.5 Flash Lite`, `Gemini 3.1 Flash Lite`) để chạy tối đa **4 luồng song song**.

### 2. Chọn loại truyện, thể loại & quản lý Bộ truyện (tab *Bộ truyện*)
- Phân làm **2 nhóm rõ ràng:** **`1. Manga (Nhật)`** (gồm cả `4-koma`) và **`2. Manhwa / Manhua`**.
- **Chọn tối đa 5 thể loại** cùng lúc (chip tag) — đồng bộ cả trong Hub lẫn hộp thoại trước khi dịch.
- **Tách đúng luồng xử lý:**
  - Chọn **`Manga 4-koma (Yonkoma)`**: extension tự tìm rãnh trắng giữa trang để tách **cột phải (1→4)** rồi mới dịch **cột trái (1→4)**, không gộp nhầm bóng dù web đọc đang ở chế độ cuộn dọc `Long Strip`.
  - Chọn **`Manhwa` / `Manhua`**: tự động nén & ghép các lát dọc thành lô để giảm mạnh số lượt RPD & token, đồng thời giữ `MEDIA_RESOLUTION_MEDIUM` để không sót chữ.
- **Hồ sơ bộ truyện (Series Bible):** chỉnh sửa nhanh nhân vật chính, bối cảnh hoặc bật/tắt ép chế độ Dịch Nhanh cho riêng từng bộ.

### 3. Dịch truyện trực tiếp trên web (Thanh nút nổi góc dưới)
- **`⚡ 1. Dịch toàn truyện`:** quét ảnh lazy-load, hiện ước lượng **token + RPD** trước khi chạy, dịch song song tối đa **4 luồng free** với bảng tiến độ 6 bước, dịch xong cả chương mới ghép thành phẩm để không bị nhảy trang/trôi khung.
- **`⌖ 2. Dịch từng khung`:** rê/khoanh chuột lên riêng 1 bóng thoại muốn dịch lại (bấm `Esc` để tắt).
- **Phím tắt `Alt + T`:** lật nhanh qua lại giữa **ảnh gốc ↔ bản dịch tiếng Việt** (0 token, tức thì).
- **Tự sửa lời dịch & dạy AI:** chỉnh tay câu dịch của bất kỳ bóng thoại nào — extension tự lưu vào cache và ghi nhận cặp lỗi `"Trước → Sau"` vào bộ nhớ tự học của bộ truyện để lần sau tránh lặp lại.

### 4. Chế độ Dịch Nhanh (*Fast Mode*) & Ghép 2 trang (`2-up stitch`)
- **Tự động mở sau 10 chap học ngữ cảnh** (hoặc bật thủ công trong hồ sơ bộ truyện):
  - Đảo ưu tiên sang **`Gemini 3.5 Flash Lite` + `Gemini 3.1 Flash Lite`** (250K TPM, chọn slot rảnh sớm nhất), giảm nhịp chờ & timeout, dùng định dạng JSON tuple gọn để giảm mạnh thời gian dịch (tự chuyển về Gemma 4 nếu Flash Lite đạt `≥ 85%` RPD).
  - Ngắt sớm khi gặp trang lỗi JSON/rỗng và giãn chu kỳ chưng cất trí nhớ nền từ `10` → `40` trang.
- **Ghép 2 trang cạnh nhau (`2-up stitch`):** mở **Hub → Cài đặt** → bật **`Fast Mode: ghép 2 trang manga/comic cạnh nhau...`** (mặc định tắt). Tính năng này ghép 2 trang dọc vừa khít 1 Vision tile đúng thứ tự đọc RTL/LTR và **tự động tắt** với `manhwa`, `manhua`, `4-koma` và trang đôi ngang.

### 5. Trí nhớ tự học & Bộ đệm tái sử dụng `0 token`
- **Cache 3 lớp:** `chapterCache` (theo URL chap) → `pageCache` (theo URL ảnh) → `pageHashCache` (vân tay ảnh `dHash`, tự nhận lại ảnh trùng dù đổi server/tên file).
- **Bảng từ điển thông minh:** tự xếp hạng theo `pinned` → `hits` → `lastSeenAt` (lưu tối đa `120` mục, chọn `30` mục tốt nhất đưa vào prompt). Các mục đánh dấu **`pinned`** tuyệt đối không bị AI ghi đè khi học thêm hoặc nhập file.
- **Chưng cất trí nhớ nền:** tự chạy nền không làm chậm trang đang đọc (chỉ chạy khi có model rảnh) để gộp gọn `worldSummary`, `pronounRules` và `styleExamples`.
- **Xuất / Nhập bộ nhớ dịch (JSON):** sao lưu & chuyển toàn bộ cache `dHash`, hồ sơ bộ truyện và bảng từ điển sang máy khác an toàn (**không bao gồm API Key**).
- **Muốn dịch lại 1 chap đã cache:** mở **Hub → Lịch sử → Xóa bản dịch chap** → quay lại trang bấm **Dịch**.

### 6. Font chữ & Nhật ký lỗi (*Cài đặt* / *Log*)
- **3 font tiếng Việt đồng bộ sẵn:** `Thoại thường`, `Hành động`, `Chiêu thức` (có xem trước ngay trong tab Cài đặt, chỉnh được cỡ chữ `70%–140%`).
- **Font riêng:** tải lên file `.ttf / .otf / .woff2` và chọn áp cho Thoại / Hành động / Chiêu thức / Tất cả.
- **Nhật ký lỗi (Log):** hiển thị rõ trang lỗi/trống, lý do, **thời gian xử lý (giây)** và **danh sách model đã thử** để dễ chẩn đoán.
- **Tùy chọn lọc trang màu:** trong *Cài đặt*, bật bỏ qua trang màu (Ko-fi / credit) chỉ áp dụng cho Manga/4-koma trắng đen (không ảnh hưởng Manhwa màu).
