# HANDOVER — Comic Translator Hub (Chrome Extension MV3)

- **Repo root:** `d:\Project AI\comic_translator` (`https://github.com/Mybot12342/comic-translator-hub`)
- **Latest pushed tag:** `v3.0.8` (`7c905a1`) — các release/tag trước: `v3.0.7` (`0fdf046`), `v3.0.6` (`344f88c`)
- **Cập nhật lần cuối:** 2026-12-22T19:50+07:00
- **Lưu ý git:** Giữ `HANDOVER.md` ở trạng thái untracked (không commit lên GitHub). **Tuyệt đối không xóa tag/release cũ.**

---

## 1. Mục tiêu hiện tại & Kiến trúc tổng quan

- **Mục tiêu đợt này:** Đã hoàn tất **Tối ưu Fast Mode** nhằm giảm ~50% thời gian dịch chương (từ ~120–300s xuống ~60–150s) bằng cách đảo ưu tiên model sang Flash Lite (250K TPM), siết pacing/timeout, ngắt sớm JSON lỗi/rỗng, dùng output mảng tuple gọn, giãn `runSeriesConsolidation`, mở nhãn/pool đủ **4 luồng free**, và thêm tùy chọn ghép 2 trang (`2-up stitch`) cho `manga`/`comic` trang đơn.
- **Kiến trúc extension thuần MV3:**
  - `chrome_extension/content/scanner.js`: quét DOM & lazy-load trang truyện.
  - `chrome_extension/content/overlay_ui.js`: điều phối tải ảnh, cache 3 lớp (`chapterCache` → `pageCache` URL → `pageHashCache` dHash), ghép lô Manhwa dọc / tách 2 cột 4-koma / ghép 2 trang (`2-up stitch`), chạy tối đa 4 worker song song, gọi `bakeTranslatedImage` thay `img.src` trực tiếp.
  - `chrome_extension/content/renderer.js`: dò bóng thoại BFS + reverse-BFS lấp chữ + 2 lớp bóng hở/tia sáng (`detectSealedRayBubbleMask`, `detectOpenTextClusterBox`) + Voronoi/Lloyd cho bóng đôi + sắp chữ vừa lòng bóng.
  - `chrome_extension/background.js`: Service Worker điều phối `TRANSLATE_PAGE`, `SAVE_MANUAL_EDIT`, `CONSOLIDATE_SERIES_MEMORY`, `ADD_ERROR_LOG`, hạn mức 00:00 PT, tách biệt rate theo tài khoản Google, và chạy nền `runSeriesConsolidation`.
  - `chrome_extension/lib/translator.js`: prompt ngắn/Fast Mode, xoay vòng model (`buildModelChain`, `callGeminiWithRetryAndFallback`, `callGeminiSingle`), chưng cất trí nhớ không gửi ảnh (`callGeminiTextOnly`, `consolidateSeriesMemory`).
  - `chrome_extension/lib/storage.js`: lưu settings, quota theo ngày PT & tài khoản, `withStorageLock`, `seriesLibrary` + `bible` + `selectTopGlossary` (lưu 120 / chọn 30) + `recordManualCorrections` + `applySeriesConsolidation` + export/import bộ nhớ dịch.
  - `chrome_extension/sidepanel/hub.html` & `hub.js`: Sidepanel Hub quản lý tài khoản Google, model, quota RPM/TPM/RPD, bộ truyện 2 nhóm (`Manga` vs `Manhwa / Manhua`), lịch sử, error logs, cài đặt.

---

## 2. File đã sửa (uncommitted, sau `v3.0.8`)

1. **`chrome_extension/lib/translator.js`**
   - `buildModelChain(settings, preferredModel, exhaustedModels, fastMode)`: thêm `scoreFast(m)` ưu tiên `gemini-3.5-flash-lite` / `gemini-3.1-flash-lite` trước Gemma 4, phạt `1e12` với Gemma 4 tụt về `_modelThinkingMode === "none"`, và chọn slot có `nextReadyAt` sớm nhất. Không cho `preferred` Gemma chậm chen lên trước Flash Lite ở Fast Mode.
   - `getModelMinGapMs(model, fastMode)`: ở Fast Mode giảm còn Gemma 4 `3800ms`, Flash Lite `2800ms`, khác `11500ms` (giữ `getModelRpmCap` `10/13/4`).
   - `callGeminiSingle`: timeout `singleBubble ? 14000 : fastMode ? (isGemma ? 18000 : 13000) : (isGemma ? 38000 : 25000)`; gắn `reasonCode = "empty" | "safety" | "bad_json"`; log `console.warn` khi HTTP 200 nhưng JSON lỗi (đã ghi nhận token thực tế).
   - `callGeminiWithRetryAndFallback`: đếm `badJsonTries` (ngắt sớm Pass 1 & bỏ Pass 2 nếu `fastMode && badJsonTries >= 2`); Pass 2 dùng `maxPass2Wait = fastMode ? 8000 : 22000`, `maxPass2Tries = fastMode ? 1 : 2`; trả kèm & gắn vào error: `attemptDurationMs`, `triedModels`, `finalModel`, `failureNotes`.
   - `buildAutoScanPrompt`, `normalizeBubbles`, `extractBubblesFallback`: Fast Mode bỏ `yonkomaRule` trên manga thường; chuyển output sang tuple gọn `[y1,x1,y2,x2,"thoại"]` (tùy chọn `"s","g"` khi khác mặc định); vẫn tương thích ngược object cũ `{"r","s","g","t"}` / `{"box_2d","text_vi"}`; bổ sung regex cứu hộ tuple khi JSON bị cắt cụt.
   - `translateComicImage`: log & trả về `attemptDurationMs`, `triedModels`, `finalModel`, `failureNotes`.
2. **`chrome_extension/lib/storage.js`**
   - Thêm `fastMode2UpStitch: false` vào `DEFAULT_SETTINGS`.
   - Mở rộng `addErrorLog` lưu thêm `attemptDurationMs` và `triedModels`.
3. **`chrome_extension/background.js`**
   - `TRANSLATE_PAGE`: giãn ngưỡng `consolidateThreshold = effectiveFastMode ? 40 : 10`; trong Fast Mode tự chuyển lưu lượng khỏi Flash Lite khi `rpdPercent >= 85` nếu Gemma 4 còn RPD ngày; trả thêm `finalModel`, `attemptDurationMs`, `triedModels`.
   - `runSeriesConsolidation`: khi `auto: true`, chỉ chạy nếu có model đã bật thực sự rảnh (`rpmUsed === 0 || tpmPercent < 40`), nếu không thì bỏ qua (giữ nguyên `pagesSinceConsolidation`).
   - `ADD_ERROR_LOG`: chuyển tiếp `attemptDurationMs`, `triedModels`.
4. **`chrome_extension/content/overlay_ui.js`**
   - `createPipelineState(totalPages, workerCount)` & cập nhật động `stepTrans.label = "Dịch nội dung (${concurrency} luồng free)"` (hiện đủ 4 luồng khi 4 model cao quota khỏe).
   - Giảm stagger khởi động worker ở Fast Mode (`150ms` thay vì `350ms`).
   - Thêm `build2UpMangaQueue`, `stitch2UpPairForAI` (`≤ 768×640`, đúng thứ tự RTL/LTR, 1 Vision tile), `split2UpBubblesToPages` và nhánh `bundle.is2Up` trong worker loop. Chỉ bật khi `state.runFastMode === true && state.settings.fastMode2UpStitch === true && (cType === "manga" || cType === "comic") && toTranslate.length >= 2` (tự tắt với `manhwa`, `manhua`, `4koma`, trang đôi ngang).
   - `logPageError` gửi kèm `attemptDurationMs`, `triedModels` khi trang lỗi/trống.
5. **`chrome_extension/sidepanel/hub.html` & `hub.js`**
   - Thêm checkbox `#set-fast-2up` trong tab Cài đặt (gắn với `settings.fastMode2UpStitch`).
   - `renderErrorLogs` hiển thị thêm thời lượng `(xs)` và `[triedModels]` khi có.
6. **`chrome_extension/content/renderer.js`** *(có sẵn thay đổi working tree `+270/-78` từ trước lượt Fast Mode; không bị sửa trong lượt tối ưu Fast Mode)*. `scanner.js` sạch, không có diff.

---

## 3. Đã hoàn thành & Đã kiểm tra ổn

- Toàn bộ tính năng `v3.0.6` → `v3.0.8` đã commit & push trên `origin main` (dHash reuse cache, 2 nhóm bộ truyện + 10-chap Bible, dedupe SPA chapter, baked zero-drift images, Manhwa compacted bundling, multi-genre chips, 1-tile 4-worker overhaul, 4-koma 2-column splitter, 2-layer open/radiating bubble eraser, self-learning translation memory với `pinned` glossary, `recordManualCorrections`, `callGeminiTextOnly`).
- Toàn bộ patch tối ưu Fast Mode mới nhất đã áp dụng và qua kiểm tra:
  - Python template-literal/regex-aware JS syntax checker: **OK** cả 5 file (`translator.js` 1.517, `storage.js` 1.966, `background.js` 1.016, `overlay_ui.js` 3.699, `hub.js` 1.339 dòng).
  - Cross-check ID `hub.js` ↔ `hub.html`: **68/68 khớp, `missing=[]`**.
  - Unit test mô phỏng: `scoreFast` ranking **PASS**, tuple regex salvage **PASS**, `split2UpBubblesToPages` (RTL & LTR) **PASS**, **12/12** invariant **PASS**.

---

## 4. Chưa xong / Bước tiếp theo cần làm ngay

1. **Test thực tế trên Chrome** (Reload extension ở `chrome://extensions`):
   - Dịch thử 1 chương đã vào Fast Mode (hoặc ép Fast Mode) để đo thời gian thực tế, kiểm tra nhãn `4 luồng free`, định dạng tuple từ Flash Lite/Gemma 4, và kiểm tra log `attemptDurationMs` / `triedModels` nếu có trang trống.
   - Bật thử checkbox `#set-fast-2up` trong **Hub → Cài đặt** với 1 chương `manga` trang đơn RTL và xác nhận tọa độ ghép/tách 2 trang chuẩn xác, không ảnh hưởng `manhwa`/`4koma`.
2. **Kiểm tra lại diff sẵn có ở `chrome_extension/content/renderer.js`** (`git diff chrome_extension/content/renderer.js`) để quyết định giữ hay gộp chung khi release.
3. **Khi người dùng duyệt và yêu cầu đẩy lên GitHub:**
   - Bump `3.0.8` → `3.0.9` ở `chrome_extension/manifest.json`, `chrome_extension/sidepanel/hub.html`, `core/updater.py`, `README.md`.
   - Chạy `python -m compileall -q "d:\Project AI\comic_translator"`.
   - Commit chỉ các file tracked (không add `HANDOVER.md`), tag `v3.0.9`, push `origin main v3.0.9`.

---

## 5. Lưu ý kỹ thuật & Invariants không được làm hỏng

- **Môi trường:** Windows, PowerShell 5.1 (dùng `;` và `$LASTEXITCODE`, không dùng `&&`/`||`, dùng `@' ... '@ | python -` thay vì heredoc bash). Git: `C:\Program Files\Git\cmd\git.exe`. **Máy chưa cài `node`** nên dùng Python JS syntax checker thay `node --check`.
- **Quota & retry:** Không phá vỡ retry `400/429/503`, `CAPS_CACHE_VERSION = 3`, `onRequestAttempt` vs `onRawUsage` (`requests: 0` để tránh đếm đúp RPD), reset ngày `00:00 PT`, cô lập rate theo API key (`modelRateKey`).
- **Bảo vệ model phụ:** Không kéo các model 20-RPD (Helium/Hydrogen/3.x Flash) vào parallel worker khi model cao quota (Gemma 4 / Flash Lite) còn RPD.
- **Tự học & `pinned`:** Không bao giờ ghi đè `target`/`note` của mục glossary có `pinned: true` trong `mergeGlossaryEntries` hay `importTranslationMemory`. Giữ `callGeminiSingle` tách biệt với `callGeminiTextOnly` (không gửi ảnh).
- **Tương thích ngược:** Giữ `normalizeBubbles` hỗ trợ song song tuple `[y1,x1,y2,x2,"...",s?,g?]` và object cũ `{"r","s","g","t"}` / `{"box_2d","text_vi"}`.
- **Phạm vi extension thuần:** Không cài ONNX/PyTorch/LaMa, không đổi quyền `<all_urls>`, giữ message contract giữa `content/`, `background.js`, `sidepanel/hub.js`.
- **Ngôn ngữ trả lời:** Luôn trả lời ngắn gọn bằng tiếng Việt kèm link markdown `file:///` (dấu `/`).
