# VYRON

**Every video. Your language.**

VYRON là extension Chrome/Edge (MV3) tôi làm để xem video YouTube bằng ngôn ngữ của mình: lấy phụ đề, dịch ngay trên máy (mặc định Anh → Việt), đọc bản dịch bằng giọng nói và tự đồng bộ với video.

## Vì sao tôi làm VYRON

Tôi muốn nghe video nước ngoài bằng tiếng Việt mà không phải dán phụ đề vào dịch vụ nào khác, không gửi dữ liệu đi đâu, và giọng đọc không bị lệch so với hình. Vì vậy VYRON chạy cục bộ, gọn nhẹ, không cần tài khoản hay máy chủ riêng.

## Tính năng

- **Dịch cục bộ:** dùng Translator API của trình duyệt (Chrome 138+, Edge 148+, máy tính). Bản dịch được cache trong IndexedDB (tối đa 20.000 mục).
- **Giọng đọc tự đồng bộ:** tự đo tốc độ giọng, tăng tốc khi cần bắt kịp (tối đa 1.1–1.7x, chỉnh trong popup) và tự hạ âm lượng video khi đọc.
- **Nhiều ngôn ngữ:** chọn ngôn ngữ phụ đề và ngôn ngữ đích trong popup. Đọc số và phiên âm từ tiếng Anh hiện có cho tiếng Việt.
- **Từ điển cách đọc:** tự định nghĩa cách đọc từng từ (ví dụ `hello` → `hé lô`), nhập/xuất JSON.
- **Chẩn đoán:** tab riêng cho biết phụ đề, bộ dịch và giọng đọc đang ở bước nào.

## Cài đặt

Cần Node 22.6+ và Chrome/Edge 111+.

```bash
npm install
npm run build      # tạo dist/
```

Mở `chrome://extensions` (hoặc `edge://extensions`) → bật Developer mode → **Load unpacked** → chọn `dist/`.
Sau mỗi lần build: reload extension rồi F5 tab YouTube. Lần đầu dịch, bấm **Tải về** trên khung video để tải gói ngôn ngữ.

## Phát triển

```bash
npm test           # 135 test
npm run typecheck
npm run dev        # build lại khi sửa code
```

Mã nguồn trong `src/`: `page-bridge.ts` (MAIN world: lấy phụ đề, Translator API), `content/` (điều phối, DOM YouTube, nhãn trạng thái), `core/` (đọc phụ đề, hàng đợi dịch), `speech/` (giọng đọc, đồng bộ, từ điển), `popup/` (giao diện), `background.ts` (cache).

## Quyền và quyền riêng tư

Chỉ dùng quyền `storage` và chạy trên `www.youtube.com`. Phụ đề và bản dịch ở lại trên máy. Riêng giọng đọc "qua mạng" (chỉ khi bạn bật trong tab Nâng cao) gửi văn bản bản dịch tới dịch vụ giọng nói của trình duyệt; giọng cài sẵn trên máy thì không.

## Kiểm thử

Tôi đã kiểm thử đầy đủ trước khi phát hành, kết quả đạt:

- **Tự động:** typecheck, 135 test đơn vị (phụ đề, dịch, đồng bộ giọng, từ điển, ngôn ngữ), build, và bố cục popup (chiều cao không đổi giữa các trạng thái) trên Chromium headless.
- **Thủ công:** chạy extension trên trình duyệt thật theo toàn bộ checklist, gồm lấy phụ đề, tải gói ngôn ngữ, đồng bộ giọng và giao diện popup.

## Hạn chế đã biết

- Lấy phụ đề dựa trên API không chính thức của YouTube, nên có thể ngừng hoạt động khi YouTube thay đổi. Khi đó tôi sẽ cập nhật.
- Translator API có thể chưa có hoặc cần bật cờ trên một số bản Edge.
- Thanh âm thanh trong popup là hiệu ứng mô phỏng, không phản ánh sóng âm thật (Web Speech API không cho lấy).
## Bản quyền

© 2026 hiennam2803. Bảo lưu mọi quyền.
