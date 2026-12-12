# VYRON

Every video. Your language. Extension Chrome/Edge (MV3): lấy phụ đề YouTube, dịch (mặc định tiếng Anh → tiếng Việt), đọc bản dịch và tự đồng bộ với video.

## Cài đặt

Cần Node 22.6+ và Chrome/Edge 111+.

```bash
npm install
npm test
npm run typecheck
npm run build      # tạo dist/
npm run dev        # build lại khi sửa code
```

Mở `chrome://extensions` (hoặc `edge://extensions`), bật Developer mode, chọn **Load unpacked** → `dist/`.
Sau mỗi lần build: bấm reload extension rồi F5 tab YouTube.

## Cấu trúc

```
src/shared.ts            Kiểu, message, cài đặt, hằng số (trần tốc độ), video ID, khóa cache
src/page-bridge.ts       MAIN world: lấy phụ đề, gọi Translator API
src/languages.ts         Mã, tên ngôn ngữ, khớp giọng
src/background.ts        Service worker + cache IndexedDB
src/content/main.ts      Điều phối, chống đua dữ liệu khi đổi video
src/content/page.ts      Bridge, cache, backend dịch, DOM YouTube, theo dõi phát
src/content/overlay.ts   Nhãn trạng thái trên player
src/core/transcript.ts   Đọc json3, chọn track, gộp câu
src/core/translation.ts  Hàng đợi dịch lookahead, cache
src/speech/driver.ts     Đồng bộ giọng đọc
src/speech/engine.ts     Web Speech, chọn giọng, hạ âm lượng
src/speech/text.ts       Làm sạch văn bản trước khi đọc
src/speech/lang-vi.ts    Đọc số, phiên âm từ tiếng Anh
src/speech/processors.ts Xử lý theo ngôn ngữ đích (hiện chỉ tiếng Việt)
src/speech/rules.ts      Từ điển cách đọc của người dùng
src/popup/               Popup (tab: Giọng đọc, Từ điển, Chẩn đoán, Nâng cao)
```

## Hoạt động

- **Phụ đề:** tải `baseUrl` (json3). Nếu thất bại thì dùng URL mà chính player đã gọi (VYRON tự bật CC tạm thời). Các mảnh được gộp thành câu.
- **Ngôn ngữ:** chọn trong popup. Video không có phụ đề đúng tiếng đã chọn thì dùng phụ đề thủ công khác hoặc track đầu tiên; chọn "Tự động" để theo tiếng người nói. Đọc số và phiên âm chỉ có cho tiếng Việt; tiếng khác đọc nguyên văn. Phụ đề trùng ngôn ngữ đích thì không dịch, không đọc.
- **Dịch:** Translator API của trình duyệt (Chrome 138+, Edge 148+ trên máy tính; bộ dịch khác cắm qua `withFallback`), dịch trước 30 đoạn, cache IndexedDB (tối đa 20.000 mục). Lần đầu phải bấm "Tải về" trên khung video.
- **Đọc:** tự đo tốc độ giọng; trần **1.5x** khi đọc thường, **1.7x** khi bắt kịp (chỉnh mức tối đa 1.1–1.7x trong popup). Video được hạ âm lượng khi đọc.
- **Giọng:** ưu tiên Hoài My, Nam Minh (Edge). Giọng qua mạng gửi văn bản dịch tới dịch vụ giọng nói của trình duyệt; tắt được trong popup.
- **Từ tiếng Anh xen trong câu:** luôn đọc bằng giọng đã chọn (Việt), từ thông dụng được phiên âm sẵn kiểu Việt.
- **Từ điển cách đọc:** popup → tab Từ điển. Mỗi dòng "từ gốc → đọc là" (ví dụ `hello` → `hé lô`) chỉ đổi tiếng đọc, không đổi chữ hiển thị; không phân biệt hoa thường, khớp nguyên từ, được ưu tiên trước phiên âm có sẵn. Thêm/sửa/xóa/tắt từng dòng, nhập/xuất JSON, nút ▶ nghe thử. Lưu trong `chrome.storage.local`.
- **Thanh âm thanh trong popup:** hiệu ứng mô phỏng chạy khi giọng đang đọc. Web Speech API không cho lấy sóng âm thật nên các thanh không phản ánh âm thanh thực.

## Quyền

Chỉ `storage` (lưu cài đặt) và content script trên `www.youtube.com`.

## Chưa kiểm chứng

Chưa chạy trên Chrome/Edge thật trong môi trường phát triển. Lấy phụ đề phụ thuộc API không chính thức của YouTube; Translator API có thể thiếu hoặc cần bật cờ trên Edge.

## Checklist thủ công

- [ ] Nạp `dist/` không lỗi; console trang và service worker sạch
- [ ] Video phụ đề thủ công và tự động đều lấy được phụ đề
- [ ] Tải gói ngôn ngữ bằng nút trên player; bản dịch xuất hiện
- [ ] Giọng đọc khớp video ở 1x, 1.5x, 2x; không đứt chữ
- [ ] Pause, tua, quảng cáo: không đọc câu cũ, âm lượng trả đúng
- [ ] Đổi ngôn ngữ đích giữa video (ja, es, zh-Hant): dịch lại, đúng giọng; cặp không hỗ trợ báo lỗi rõ
- [ ] Đổi ngôn ngữ phụ đề: tải đúng track
- [ ] Tab Chẩn đoán: số liệu cập nhật, sao chép báo cáo được
- [ ] Nhãn trên player: hiện cả khi toàn màn hình, nút "Tải về" bấm được
- [ ] Đổi video liên tục: không lẫn phụ đề/bản dịch video cũ
- [ ] Mở lại video: bản dịch lấy từ cache; nút xóa cache hoạt động
- [ ] Popup: đổi giọng, âm lượng, tốc độ có hiệu lực; giao diện đúng sáng/tối theo hệ thống
- [ ] Từ điển: thêm `hello` → `hé lô`, tải lại trang, nghe video có từ đó (đọc đúng, chữ hiển thị không đổi); tắt/xóa dòng có hiệu lực ngay; nhập/xuất JSON; nút ▶ nghe thử
