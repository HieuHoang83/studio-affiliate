# Nghiên cứu: tự chọn nhạc nền + tự dựng cảnh cho Studio

Ngày: 2026-11-26. Chỉ nghiên cứu, không sửa code. Số sao / ngày cập nhật lấy từ GitHub API hôm nay. Mục nào ghi **(chưa xác minh)** là chưa đọc được trang gốc.

## 1. Nguồn nhạc

| Nguồn | API? | Cần key? | Giấy phép dùng thương mại (video social) | Tìm theo mood / genre / bpm | Truy cập từ VN | Rủi ro strike |
|---|---|---|---|---|---|---|
| [Pixabay Music](https://pixabay.com/music/search/api/) | **Không có** trong API chính thức. [Tài liệu API](https://pixabay.com/api/docs/) chỉ có ảnh và video (mục `music` chỉ là category ảnh). | Key (chỉ ảnh/video) | [FAQ](https://pixabay.com/service/faq/): nhạc dùng được cho thương mại. Không cần ghi nguồn. | Web có lọc mood/genre. Không gọi bằng API. | Chưa xác minh | Thấp-vừa: một số track bị đăng ký Content ID (ContentID) nhầm. Giữ link + ngày tải. |
| [Freesound](https://freesound.org/docs/api/overview.html) | Có (APIv2) | Có (token). Tải bản gốc cần OAuth2; bản preview mp3/ogg thì không. | Mỗi file một giấy phép: CC0, CC-BY, CC-BY-NC. **Phải lọc CC0** (hoặc CC-BY và ghi credit). | Tìm theo tag, lọc theo `bpm`, pitch (đặc tính tự tính, có thể sai). Không có mood. | Chưa xác minh | Thấp nếu CC0. Phần lớn là SFX/loop, ít bài nhạc nền đủ dài. |
| [Jamendo API](https://developer.jamendo.com/v3.0/docs) | Có (v3) | Có (client_id) | [Help Center](https://help-licensing.jamendo.com/hc/en-us/articles/20699346005661-Jamendo-API): API **chỉ miễn phí cho dùng phi thương mại**; thương mại phải liên hệ Jamendo. Bản CC của nghệ sĩ có BY (ghi credit), có bài NC. Có mua [Jamendo Licensing](https://licensing.jamendo.com/) cho từng bài. | Có tag/genre. Chi tiết bpm/mood: chưa xác minh. Có cờ `audiodownload_allowed`. | Chưa xác minh | **Cao nếu dùng API miễn phí cho video kiếm tiền.** Không khuyên dùng khi chưa trả phí. |
| Free Music Archive | Không còn API công khai ([Wikipedia](https://en.wikipedia.org/wiki/Free_Music_Archive): 2018 từng báo đóng, nay do Tribe of Noise). Tình trạng API hiện tại: chưa xác minh. | - | Mỗi bài một CC khác nhau (có NC, ND). | - | - | Trung bình: dễ lẫn bài NC. Bỏ qua. |
| YouTube Audio Library | **Không có API chính thức.** Chỉ trong YouTube Studio ([hỗ trợ](https://support.google.com/youtube/answer/3376882?hl=en-GB)). Có repo không chính thức ([ThibaultJanBeyer](https://github.com/ThibaultJanBeyer/YouTube-Free-Audio-Library-API)). | - | An toàn cho YouTube. **Không rõ cho TikTok/Facebook**; một số bài cần ghi credit. | Web: lọc mood/genre/độ dài. | Chưa xác minh | Vừa: dùng API không chính thức vi phạm tinh thần ToS. Chỉ tải tay. |
| [Incompetech](https://incompetech.com/music/royalty-free/licenses/) (Kevin MacLeod) | Không có API. Có trang tìm kiếm. | Không | CC-BY: miễn phí, **bắt buộc ghi credit**, [FAQ](https://incompetech.com/music/royalty-free/faq.html) nói được kiếm tiền. Mua license thì khỏi credit. | Web: lọc mood/genre/tempo. | Chưa xác minh | **Cao**: nhạc rất phổ biến, hay dính Content ID dù đúng giấy phép. Phải ghi credit trong caption. |

Tóm tắt rủi ro: TikTok/Facebook quét Content ID. Giấy phép đúng vẫn có thể bị gắn cờ. Luôn lưu: link bài, giấy phép, ngày tải, ảnh chụp trang giấy phép (file `.json` cạnh video).

**Kết luận nguồn:** không có API nhạc nền thương mại miễn phí rõ ràng nào dùng được thẳng. Cách an toàn nhất:
1. **Thư viện nhạc tự quản (local)**: người dùng tải tay 50-100 bài từ Pixabay Music / YouTube Audio Library / Incompetech, đặt vào `studio\data\music\`, file `library.json` ghi mood, bpm, giấy phép, link. Tự đo bpm bằng librosa. Rủi ro pháp lý thấp nhất, chạy offline.
2. Freesound (lọc CC0) làm nguồn phụ cho loop ngắn (video 4-15 giây rất hợp loop).
3. Bài trả phí (Epidemic, Artlist, Jamendo Licensing): để sau nếu cần quy mô.

## 2. Công cụ / repo

Sao và ngày: GitHub API ngày 2026-11-26.

| Công cụ | Dùng cho | Sao | Cập nhật | Ngôn ngữ | Giấy phép | Chạy Windows local | Hợp Node/ffmpeg | Công sức |
|---|---|---|---|---|---|---|---|---|
| [PySceneDetect](https://github.com/Breakthrough/PySceneDetect) | Phát hiện cắt cảnh | 5658 | 2026-11-25 | Python | BSD-3 | Có (pip, cần opencv) | Gọi CLI từ Node | Thấp |
| Bộ lọc `select=gt(scene,x)` của ffmpeg | Phát hiện cắt cảnh | (có sẵn) | - | C | theo bản ffmpeg | Có, đã có `bin\ffmpeg` | Rất hợp | **Thấp nhất** |
| [xfade-easing](https://github.com/scriptituk/xfade-easing) | Chuyển cảnh nâng cao (easing, GLSL) | 128 | 2026-11-24 | C / shell | MIT | Có thể (dùng bản sinh biểu thức) - chưa thử | Sinh biểu thức cho filter ffmpeg | Vừa |
| Filter `xfade` / `zoompan` / `sidechaincompress` của ffmpeg | Crossfade, wipe, zoom, ducking | (có sẵn) | - | C | theo ffmpeg | Có | Rất hợp | Thấp |
| [librosa](https://github.com/librosa/librosa) | Bpm + vị trí beat | 9167 | 2026-11-25 | Python | ISC | Có (pip, cần numpy/scipy) | CLI nhỏ trong venv | Thấp |
| [madmom](https://github.com/CPJKU/madmom) | Beat chính xác hơn | 1745 | 2026-03-20 | Python | NOASSERTION (giấy phép model hạn chế) | Khó (build C ext) | Kém | Cao. Bỏ. |
| [auto-editor](https://github.com/WyattBlue/auto-editor) | Cắt đoạn im lặng/chuyển động | 6145 | 2026-11-25 | Nim | Unlicense | Có (binary) | CLI | Thấp, nhưng ít hợp clip 4-15 s |
| [MoviePy](https://github.com/Zulko/moviepy) | Dựng bằng Python | 15210 | 2026-08-26 | Python | MIT | Có | Chậm, thừa vì đã có ffmpeg | Vừa. Bỏ. |
| [Remotion](https://github.com/remotion-dev/remotion) | Dựng bằng React (chữ, zoom) | 75785 | 2026-11-25 | TypeScript | NOASSERTION (giấy phép riêng, **có thể cần trả phí cho công ty**) | Có | Node, nhưng nặng | Cao. Chưa cần. |
| [Editly](https://github.com/mifi/editly) | Dựng clip kiểu khai báo (JSON) | 5656 | 2025-05-12 | TypeScript | MIT | Có | Node + ffmpeg | Vừa. Hơn 1 năm không cập nhật. |
| [Demucs](https://github.com/adefossez/demucs) | Tách giọng (đã dùng) | 3606 | 2026-10-26 | Python | MIT | Có (đã cài) | Đã tích hợp | 0 |

### Repo "skill" cho agent (tham khảo ý tưởng, không cài)

| Repo | Sao | Cập nhật | Giấy phép | Ghi chú |
|---|---|---|---|---|
| [kajisho5/ffmpeg-skill](https://github.com/kajisho5/ffmpeg-skill) | 11229 | 2026-11-25 | MIT | 42 công cụ ffmpeg, chạy local, có loudness, reframe. Đọc để lấy lệnh mẫu. |
| [browser-use/video-use](https://github.com/browser-use/video-use) | 31595 | 2026-10-08 | MIT | Agent sửa video. Chưa đọc code. |
| [remotion-dev/skills](https://github.com/remotion-dev/skills) | 8022 | 2026-11-24 | (không ghi) | Skill chính thức của Remotion. |
| [ZiadAbdelkarim/beat-synced-edit](https://github.com/ZiadAbdelkarim/beat-synced-edit) | 15 | 2026-08-08 | MIT | Python + ffmpeg: beat, năng lượng, cảnh -> cắt. Mẫu tốt cho beat sync. Ít sao: chưa kiểm chất lượng. |
| [mfahsold/montage-ai](https://github.com/mfahsold/montage-ai) | 70 | 2026-03-09 | NOASSERTION | Cắt theo beat, xuất OTIO. Giấy phép không rõ. |
| [OpenMontage](https://github.com/OpenMontageInc/OpenMontage) | 83429 | 2026-11-16 | AGPL-3.0 | Quá lớn, AGPL: không nên chép code. |
| [aacamara/ai-video-editor](https://github.com/aacamara/ai-video-editor) | 7 | 2026-02-27 | MIT | Có xfade + trộn âm. Quá ít sao. |

Không xác minh được: repo tên đúng `*-skills` nào nổi bật hơn các repo trên. Kết quả tìm GitHub theo từ khóa, không phải danh sách đầy đủ.

## 3. Ghép vào Studio

| Việc | Cách | Ghi chú |
|---|---|---|
| Chọn nhạc theo mood | `library.json` có `mood[]`, `bpm`, `duration`. Mood sản phẩm lấy từ `product.json` (hoặc hỏi ChatGPT 1 dòng: mood + bpm mong muốn). Chấm điểm: trùng mood, bpm gần, bài chưa dùng gần đây. | Không cần API |
| Trộn + ducking | ffmpeg: `[voice]asplit[v1][v2]; [music][v1]sidechaincompress=threshold=0.05:ratio=8:attack=20:release=300[duck]; [duck][v2]amix` rồi `loudnorm`. Nhạc cắt đúng độ dài video, fade-out 0,5 s. | `post.js` đã tách `no_vocals`: nhạc mới thay hoặc cộng với nhạc gốc. |
| Phát hiện cắt cảnh | `ffmpeg -vf "select='gt(scene,0.3)',showinfo"` đọc `pts_time`. | Không cần Python. PySceneDetect chỉ khi ffmpeg sai nhiều. |
| Chuyển cảnh | `xfade` (fade, wipeleft, slideleft, zoomin), 0,25-0,4 s. Whip = `slideleft` + blur nhẹ. | Mỗi chuyển cảnh làm ngắn tổng thời lượng: cộng bù. |
| Zoom nhẹ | `zoompan` hoặc `scale+crop` với biểu thức theo thời gian (1.0 -> 1.08). Punch-in: tăng nhanh tại điểm cắt. | Vị trí sản phẩm: đoán giữa khung; muốn chính xác cần detect (để sau). |
| Cắt theo beat | `librosa.beat.beat_track` ra danh sách giây. Dời điểm cắt về beat gần nhất (trong ±0,3 s). | "Nếu dễ": clip chỉ 4-15 s nên 1-3 điểm cắt. Làm sau cùng. |

## 4. Đề xuất một bộ công cụ

**ffmpeg (có sẵn) + librosa (venv có sẵn) + thư viện nhạc local tự quản.** Không thêm repo nào. Không dùng Remotion, MoviePy, madmom.

Lý do: ffmpeg đã làm được phát hiện cảnh, xfade, zoom, ducking. Librosa (ISC, cập nhật hôm qua) chỉ cần cho bpm/beat. Nhạc local tránh rủi ro giấy phép API.

## 5. Kế hoạch dựng (2 file)

### A. `core\music.js`

| Bước | Việc | Cần |
|---|---|---|
| 1 | `loadLibrary()` đọc `data\music\library.json` | - |
| 2 | `analyzeTrack(file)`: gọi `py\analyze.py` (librosa) -> bpm, độ dài; ghi vào library | venv + `pip install librosa` (hỏi người dùng trước khi cài) |
| 3 | `pickTrack({mood, bpm, duration})` chấm điểm, tránh lặp bài | - |
| 4 | `recordLicense(job, track)` ghi `music-license.json` cạnh video: nguồn, link, giấy phép, credit cần ghi | - |
| 5 | `mixMusic({video, voice, track, out})` sidechain ducking + loudnorm + fade | ffmpeg |
| 6 (tùy chọn) | `fetchFreesound(query)` lấy preview CC0 | **Freesound API key** (miễn phí) |

### B. `core\edit.js`

| Bước | Việc | Cần |
|---|---|---|
| 1 | `detectScenes(video)` bằng ffmpeg `scene` | - |
| 2 | `applyTransitions(clips, style)` xfade | - |
| 3 | `applyZoom(clip, {punch})` zoompan | - |
| 4 | `snapToBeats(cuts, beats)` | `py\analyze.py` từ music.js |
| 5 | Tùy chọn trong job: `edit: off / light / full` | - |

### Cái người dùng phải cung cấp

| Thứ | Để làm gì | Bắt buộc? |
|---|---|---|
| 50-100 bài nhạc tải tay từ Pixabay / YouTube Audio Library / Incompetech, kèm link + giấy phép | Thư viện nhạc | **Có** |
| Đồng ý cài `librosa` vào venv | bpm, beat | Có (cho beat sync) |
| Freesound API key (miễn phí) | Loop CC0 phụ | Không |
| Jamendo client_id + gói thương mại | Chỉ khi muốn API nhạc tự động có giấy phép rõ | Không, tốn phí |

## 6. Chưa kiểm tra

- Truy cập từ Việt Nam của từng nguồn nhạc.
- Chi tiết bpm/mood trong Jamendo API.
- Giấy phép Remotion cho công ty (đọc trang giá nếu muốn dùng).
- Chất lượng thật của beat-synced-edit và video-use (chỉ đọc mô tả, chưa chạy).
- Chưa chạy thử bất kỳ lệnh ffmpeg nào trong đây: biểu thức filter ở mục 3 là mẫu, cần thử.
