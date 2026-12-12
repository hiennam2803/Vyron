
# VYRON

**Every video. Your language.** Extension Chrome/Edge (MV3): lấy phụ đề YouTube, dịch ngay trên máy (mặc định Anh → Việt), đọc bản dịch bằng giọng nói và tự đồng bộ với video.

## Tính năng

- **Dịch cục bộ:** dùng Translator API của trình duyệt (Chrome 138+, Edge 148+, máy tính). Không gửi phụ đề tới server của VYRON; bản dịch được cache trong IndexedDB (tối đa 20.000 mục).
- **Giọng đọc tự đồng bộ:** tự đo tốc độ giọng, tăng tốc khi cần bắt kịp (tối đa 1.1–1.7x, chỉnh trong popup), tự hạ âm lượng video khi đọc.
- **Nhiều ngôn ngữ:** chọn ngôn ngữ phụ đề và ngôn ngữ đích trong popup. Đọc số và phiên âm từ tiếng Anh hiện chỉ có cho tiếng Việt.
- **Từ điển cách đọc:** tự định nghĩa cách đọc từng từ (ví dụ `hello` → `hé lô`), nhập/xuất JSON.
- **Chẩn đoán:** tab riêng cho biết từng bước (phụ đề, dịch, giọng) đang ở trạng thái nào.

## Cài đặt

Cần Node 22.6+ và Chrome/Edge 111+.

```bash
npm install
npm run build      # tạo dist/
```

Mở `chrome://extensions` (hoặc `edge://extensions`) → bật Developer mode → **Load unpacked** → chọn `dist/`.
Sau mỗi lần build: reload extension rồi F5 tab YouTube. Lần đầu dịch cần bấm **Tải về** trên khung video để tải gói ngôn ngữ.

## Phát triển

```bash
npm test           # 135 test
npm run typecheck
npm run dev        # build lại khi sửa code
```

Mã nguồn nằm trong `src/`: `page-bridge.ts` (MAIN world: lấy phụ đề, Translator API), `content/` (điều phối, DOM YouTube, nhãn trạng thái), `core/` (đọc phụ đề, hàng đợi dịch), `speech/` (giọng đọc, đồng bộ, từ điển), `popup/` (giao diện), `background.ts` (cache).

## Quyền và quyền riêng tư

Chỉ cần quyền `storage` và chạy trên `www.youtube.com`. Giọng đọc "qua mạng" (nếu bạn cho phép trong tab Nâng cao) gửi văn bản bản dịch tới dịch vụ giọng nói của trình duyệt; giọng cài sẵn trên máy thì không.

## Kiểm thử

- Đã kiểm tra tự động: typecheck, 135 test đơn vị (phụ đề, dịch, đồng bộ giọng, từ điển, ngôn ngữ), build, và bố cục popup (chiều cao ổn định giữa các trạng thái) trên Chromium headless.
- Cần kiểm tra thủ công trên Chrome/Edge thật trước khi phát hành: lấy phụ đề, tải gói ngôn ngữ, đồng bộ giọng khi tua/quảng cáo, giao diện sáng/tối.

## Hạn chế đã biết

- Lấy phụ đề dựa trên API không chính thức của YouTube nên có thể ngừng hoạt động khi YouTube thay đổi.
- Translator API có thể chưa có hoặc cần bật cờ trên một số bản Edge.
- Thanh âm thanh trong popup là hiệu ứng mô phỏng, không phản ánh sóng âm thật (Web Speech API không cho lấy).
