# Studio — video affiliate từ Excel

App riêng, chỉ cần thư mục này. Excel → (Shopee + nhân vật + video mẫu) → ChatGPT viết prompt → Veo3 render → Google Drive.

## Chạy

```
cd studio
npm install
npm start
```

## Thư mục

| Thư mục | Chứa |
|---|---|
| `main.js`, `preload.js` | Electron |
| `ui/` | Màn hình (bảng job + popup + cài đặt) |
| `core/` | config, DB SQLite, đọc Excel, tài khoản, IPC |
| `lib/` | ChatGPT web, Veo3, Google Drive |
| `rules/` | Rule viết prompt: `with-model.md` (có nhân vật), `product-only.md` (chỉ sản phẩm) |
| `bin/` | ffmpeg, ffprobe, yt-dlp |
| `data/` | DB, phiên đăng nhập, file từng job (không đưa lên git) |

## Excel

Cột: `STT` · `Link Shopee` · `Link nhân vật` · `Link video mẫu` · `Thời lượng` · `Ghi chú`. Mẫu: `mau_jobs.xlsx`.

- Có `Link nhân vật` → kiểu **Có người**, không có → **Chỉ SP**.
- `Thời lượng` 4–15 giây (số nguyên). Trống → mặc định. Ngoài khoảng → job không chạy.
