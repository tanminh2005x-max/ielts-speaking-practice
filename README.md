---
title: IELTS Speaking Practice
emoji: 🎙️
colorFrom: red
colorTo: gray
sdk: docker
app_port: 8000
---

# IELTS Speaking Practice — PDF question bank & strict coaching

## Bộ đề PDF Q3/2026 và giao diện mới

- Đã đọc PDF người dùng cung cấp gồm **74 trang**, nhập **571 mục** vào `data/practice.db`: **216 Part 1**, **65 cue cards Part 2**, **290 Part 3**. Có 47 topic Part 1. Nguồn trang/tên file/SHA-256 và liên kết cue card → Part 3 được giữ lại.
- Danh sách luyện tập và Mock lấy câu hỏi từ bảng SQLite `questions`, thay bộ câu hỏi mẫu. Khởi động lần sau tự import idempotent từ `app/assets/questions_q3_2026.json`; không cần có ổ F: hay PDF gốc trong Docker. Lịch sử `attempts` giữ nguyên. Câu hỏi cũ chỉ dùng để tương thích bản ghi/lịch sử trước khi đổi bộ đề.
- Lỗi nguồn: card 64/65 trang 73–74 về luật nhưng ghép Part 3 du lịch. Dữ liệu nguồn được giữ, các cặp này không được chọn cho Mock. Card 31 chỉ có 3 cue points trong PDF, app không tự bịa thêm.
- Model phải cung cấp trích dẫn lỗi, cách sửa và giải thích; backend chỉ hiện correction có quote thật trong transcript. Bài đủ dẫn chứng nhận **Current Practice Band**; bài lạc đề bị chặn ở **3.0**, một phần liên quan ở **4.5**. Bài không rõ/quá ngắn vẫn N/A. Điểm ngôn ngữ riêng chỉ cấp khi qua relevance gate; Answer development là hướng dẫn cải thiện, không cộng vào điểm. Đây là chính sách luyện tập riêng, không phải công thức điểm Speaking chính thức. Xem [tiêu chí Speaking chính thức](https://ielts.org/take-a-test/test-types/ielts-academic-test/ielts-academic-format-speaking).
- Giao diện thay logo/tên Speakly bằng **IELTS Speaking Practice**, tông đỏ–trắng–charcoal, có nguồn PDF, khu vực lỗi/sửa và điểm bài luyện. Đây là sản phẩm luyện tập độc lập, không phải website IELTS chính thức.

Để tái trích xuất PDF cùng cấu trúc (không cần cho lần chạy bình thường):

```powershell
python -m pip install -r requirements-import.txt
python scripts/import_question_pdf.py "F:\BẢN 2 - QUÝ 3 _2026 - BỘ ĐỀ DỰ ĐOÁN IELTS SPEAKING.pdf"
```

Docker: `docker compose up --build -d`, rồi Ctrl+F5. Không xóa `data/practice.db`; câu hỏi và lịch sử nằm trong cùng database, ở hai bảng riêng.

### Cập nhật audio upload / Whisper

- **Xem lời đã nói:** bật `Show my words automatically when I finish` trước khi thu để đồng ý tự gửi bản ghi tới Groq Whisper sau khi dừng; hoặc bấm `Show what I said` sau khi thu. Transcript hiện trong ô chỉnh sửa trước Analyze và trong phần **What you said** trên kết quả. Nhận dạng giọng nói có thể sai; sửa transcript trước khi chấm. Khi đã có transcript, Analyze không gọi Whisper lần nữa.
- **Answer development:** thay ô Pronunciation bằng gợi ý phát triển đúng câu trả lời: thêm chi tiết, lý do hay ví dụ nào. Mở `Why this suggestion?` để xem lý do, trích dẫn thật từ transcript và khung câu mở đầu nếu có. Dùng cùng lời gọi Groq hiện tại, không cần key mới và không thêm điểm số thứ tư.

- Ghi WebM/Opus ở mức yêu cầu 32 kbps khi browser hỗ trợ; fallback Ogg/Opus → MP4 → WAV mono 16 kHz đã resample thật.
- **Part 2:** nút **Start speaking ghi âm 120 giây ngay lần bấm đầu**. Nút **Prepare for 1 minute (optional)** nằm riêng trong phần ghi chú; không bắt buộc chuẩn bị trước. Hết giờ tự dừng và giữ câu trả lời để Analyze, không cần bấm Finish. Nếu browser dừng trễ, backend chỉ dùng 120 giây đầu và không yêu cầu ghi lại.
- Retry transcription giữ audio và câu hỏi trong bộ nhớ browser; **không reload/đóng tab** nếu muốn retry. Khi đã lưu transcript, Retry AI feedback không gọi lại Whisper và không tạo thêm history.
- Timeout connect/read/write/pool: **10/120/120/10 giây**, deadline tổng **250 giây mỗi lời gọi Groq**, tối đa một retry lỗi mạng sau 0.5 giây. Có thể cấu hình bằng `GROQ_*_TIMEOUT` trong `.env.example`. Không retry tự động 429/API key sai/HTTP provider errors. Retry lỗi mạng có thể tiêu hao quota thêm nếu Groq đã nhận request đầu.
- **Windows `python run.py`:** dùng Python 3.10–3.13 64-bit, chạy `python -m pip install --only-binary=av -r requirements.txt`, rồi `python run.py`. PyAV wheel chứa thư viện codec FFmpeg; **không cần cài `ffmpeg.exe`, không cần GPU**. Nếu không có wheel cho Python/CPU của bạn, dùng Python 3.12/3.13 64-bit hoặc Docker thay vì tự build codec.
- **Docker:** chạy lại `docker compose up --build -d` để cài dependency mới. Volume SQLite giữ nguyên. Giữ cấu hình một worker hiện tại để chống request trùng trong lúc xử lý.
- Đã đo recording tổng hợp 120 giây trên Chrome: **11,520,044 → 494,086 bytes, giảm 95.7%**. Đây là phép đo tín hiệu tổng hợp, chưa xác nhận độ chính xác STT với giọng nói thật/Groq thật.

Chi tiết thay đổi, kiểm thử và giới hạn: [Audio validation](docs/audio-validation.md).

**Luyện IELTS Speaking trên trình duyệt bằng micro, Groq Whisper và GPT-OSS.** Chạy local với Docker Compose; có Part 1, Part 2, Part 3, Mock Practice, nhận xét ngôn ngữ và lịch sử luyện tập.

> [!IMPORTANT]
> Đây là ứng dụng **luyện tập không chính thức**, không liên kết với IELTS / British Council / IDP. Điểm "AI Language Estimate" chỉ là **ước lượng học tập từ transcript**, **không phải IELTS Speaking band**. App chấm ba tiêu chí ngôn ngữ và có thêm **Answer development** để gợi ý phát triển ý dựa trên transcript.

![Giao diện luyện Speaking](preview-desktop.png)

## 1. Cài đặt nhanh trên Windows (Docker, khuyên dùng)

### Cần chuẩn bị

- **[Docker Desktop](https://docs.docker.com/desktop/setup/install/windows-install/)** (đã cài và đang chạy; chọn Linux containers mặc định).
- **Chrome hoặc Edge** và một micro hoạt động tốt.
- Internet để tải image Docker và sử dụng Groq API.
- **Groq API key của riêng bạn** — cách lấy ngay bên dưới. Không cần cài Python hay pip trên Windows khi dùng Docker.

### Bước 1 — Tạo Groq API key miễn phí

> **Groq** ([console.groq.com](https://console.groq.com)) là dịch vụ API được dự án sử dụng; **khác với Grok của xAI**.

1. Mở **https://console.groq.com/** và đăng nhập hoặc tạo tài khoản.
2. Ở góc trên, chọn **Personal / Project** muốn sử dụng (có thể để **Default Project**).
3. Vào **[API Keys](https://console.groq.com/keys)** → **Create API Key**.
4. Điền **Display Name** (ví dụ `speakly-local`). Ở **Expiration**, có thể chọn thời hạn phù hợp; `No expiration` là tùy chọn nhưng cần giữ key cẩn thận.
5. Bấm **Submit**, sau đó **Copy** API key. Key thường bắt đầu bằng `gsk_`. Hãy lưu lại ngay vì không nhất thiết xem lại toàn bộ key được.
6. Mỗi người dùng nên **tạo key riêng**; không gửi key của mình qua chat, ảnh chụp, GitHub hoặc ZIP chia sẻ cho người khác.

Tài liệu chính thức: [Groq Quickstart](https://console.groq.com/docs/quickstart) · [API Keys](https://console.groq.com/keys).

### Bước 2 — Tạo file `.env` và điền key

**Nếu tải source từ GitHub hoặc bản ZIP chia sẻ:** mở PowerShell **trong thư mục có `compose.yaml`**, chạy:

```powershell
if (!(Test-Path .env)) { Copy-Item .env.example .env }
notepad .env
```

Nếu `.env` đã tồn tại (ví dụ bản ZIP đã có file trống), **chỉ mở bằng `notepad .env`**, không copy đè làm mất key cũ.

Trong `.env`, điền **key của chính bạn** sau dấu `=`:

```dotenv
GROQ_API_KEY=gsk_YOUR_OWN_KEY_HERE
LLM_PROVIDER=groq
GROQ_MODEL=openai/gpt-oss-20b
GROQ_STT_MODEL=whisper-large-v3-turbo
STT_PROVIDER=groq
WHISPER_MODEL=base.en
APP_DATA_DIR=./data
```

`gsk_YOUR_OWN_KEY_HERE` chỉ là ví dụ, **không phải key thật**. Lưu file bằng tên **`.env`**, không phải `.env.txt` (trên Windows nên bật **View → File name extensions**).

**Lưu ý:** `.env` chứa secret, đã nằm trong `.gitignore` và `.dockerignore`. **Tuyệt đối không commit hoặc nén `.env` đã điền key khi chia sẻ project.** Chỉ chia sẻ `.env.example` với key trống.

### Bước 3 — Khởi động ứng dụng

1. Mở **Docker Desktop**, đợi Docker Engine chạy.
2. Trong thư mục project, chạy:

```powershell
docker compose up --build -d --wait
```

3. Khi container sẵn sàng, mở **http://127.0.0.1:8000** trên Chrome hoặc Edge.

**Cách dễ hơn:** double-click `start_windows.bat`. Script sẽ kiểm tra Docker, tạo `.env` mẫu nếu chưa có, build image, khởi động và mở trình duyệt. **Nhớ điền key rồi khởi động lại** để dùng AI.

**Không cần chạy `pip install -r requirements.txt` trên máy Windows.** Trong Dockerfile, Docker **tự cài requirements** vào image khi build. Nếu sửa code hoặc thư viện, chạy lại lệnh có `--build`.

### Bước 4 — Kiểm tra ứng dụng

- Mở **http://127.0.0.1:8000/api/health**. Trả về `"ok": true` nghĩa là backend đang chạy, **chưa chứng minh Groq key hợp lệ**.
- Trong giao diện, vào luyện tập và thử một câu. Để kiểm tra **Groq thực sự hoạt động**, phải nhấn **Analyze my answer** với bản ghi âm hoặc transcript hợp lệ.
- Khi gặp lỗi, chạy `docker compose logs --tail=100 speakly` và đọc thông báo (không đưa API key vào log gửi người khác).

## 2. Hướng dẫn sử dụng Speakly

| Chế độ | Mục đích | Thời gian trong app |
|---|---|---|
| **Part 1** | Câu hỏi đời sống, học tập, sở thích | 45 giây/câu |
| **Part 2** | Chủ đề dài, có cue points | 1 phút chuẩn bị, tối đa 2 phút nói |
| **Part 3** | Câu hỏi phân tích, lập luận, so sánh | 60 giây/câu |
| **Mock test** | Chuỗi luyện tập Part 1 → 2 → 3 | Bản rút gọn 10 câu, không phải bài thi thật |

**Luồng luyện tập đề xuất:**

1. Chọn **Part** hoặc **Mock test**, chọn **Topic** hoặc để tất cả chủ đề.
2. Nhấn **Hear question** nếu muốn nghe câu hỏi. Nút này dùng giọng TTS của trình duyệt, **không gọi Groq API**.
3. Chọn đúng **Microphone**, bấm **Test mic** nếu cần. Thanh mức âm phải chuyển động khi bạn nói.
4. Nhấn **Start speaking**, cho phép quyền micro, nói tiếng Anh, rồi nhấn **Finish recording** hoặc chờ hết thời gian.
5. Ở **Review your answer**, bấm Play để tự nghe lại. Nếu muốn tự động chép lời, **để trống Your transcript**.
6. Bấm **Analyze my answer**. **Không cần tích checkbox**: khi transcript trống, thao tác này cho phép app gửi audio tới **Groq Whisper** để chép lời, sau đó gửi transcript tới **GPT-OSS** để nhận xét.
7. Xem trạng thái **ON TOPIC / OFF TOPIC / PARTIALLY RELEVANT** và phản hồi. Nếu đúng đề, có đủ dẫn chứng, app mới hiện điểm ước lượng. Nếu không đạt, nhấn **Retry the SAME question** để trả lời lại, không tự đổi sang đề mới.

**Nếu tự nhập transcript:** Groq không cần nghe audio; khi nhấn Analyze và AI đang bật, app gửi **văn bản** lên GPT-OSS để nhận xét. Không cần trả phí API để nghe lại bản ghi hoặc đổi câu hỏi có sẵn.

**Các chỉ số:** Words Spoken, Words/Min, Long Pauses và Fillers chỉ là thống kê hỗ trợ luyện tập. **Answer development** là nhận xét theo câu hỏi và lời đã nói, không phải tiêu chí điểm IELTS thứ tư; điểm luyện tập không phải band IELTS chính thức.

> **Lưu ý:** Trong v2.4, câu hỏi được khóa khi bắt đầu ghi âm hoặc chuẩn bị Part 2. Ứng dụng chặn đổi Topic trong lúc đang ghi âm/xem lại để tránh chấm nhầm transcript với một câu hỏi khác.

## 3. Strict grading — sai hẳn đề thì không có điểm

**V2.4 đánh giá độ bám câu hỏi gốc trước.** Groq phải trả về trạng thái cùng một **đoạn trích đúng nguyên văn** từ câu trả lời làm bằng chứng. Backend kiểm tra đoạn trích nằm trong transcript, sau đó mới xét có đủ nội dung để ước lượng điểm không. Đây là cơ chế chống điểm ảo, **không phải hệ thống hiểu ngữ nghĩa tuyệt đối**: AI vẫn có thể phân loại sai, nên người dùng hãy kiểm tra transcript nếu kết quả bất thường.

| Trạng thái | Kết quả thực tế |
|---|---|
| `on_topic` và đủ bằng chứng | Hiện điểm **AI Language Estimate** cho 3 tiêu chí ngôn ngữ; phát âm N/A. |
| `off_topic` | **OFF TOPIC — NOT SCORED**; không có band, không có bài viết mẫu tự bịa, bắt làm lại cùng câu hỏi. |
| `partially_relevant` | **NOT SCORED**; nêu ý chính còn thiếu, bắt trả lời lại. |
| `unclear` | **NOT SCORED**; kiểm tra lại transcript hoặc ghi âm mới. |
| `on_topic` nhưng nói quá ngắn / không đủ bằng chứng | **NOT SCORED**; thêm giải thích hoặc ví dụ liên quan. |

Ngưỡng bảo thủ của ứng dụng để **có đủ dữ liệu ước lượng**, *không phải quy định độ dài IELTS*: Part 1 tối thiểu **12 từ**, Part 2 **50 từ**, Part 3 **20 từ**. Trả lời rất ngắn vẫn có thể **đúng đề**, nhưng không cấp điểm khi thiếu dữ liệu. Việc chấm chỉ dùng transcript và các tín hiệu âm thanh thô; không tự bịa điểm Pronunciation hay điểm IELTS tổng thể.

Ví dụ kiểm tra: câu hỏi **“Do you think cooking is an important skill for young people?”** nhưng transcript chỉ nói **“I usually relax at home and listen to music ...”** → phải là **OFF TOPIC**, kể cả khi AI từng gợi ý band 5 hoặc 8.5. Backend tự xóa các band này trước khi lưu vào thống kê.

Lịch sử cũ: các lượt chấm **trước phiên bản strict** chưa có bằng chứng hợp lệ sẽ được đánh dấu **UNVERIFIED / NOT SCORED**, nhưng transcript vẫn được giữ. Nhấn **Retry AI feedback** trong History để đánh giá lại; thao tác này gọi **GPT-OSS một lần** và không gửi lại audio. Điểm lạc đề/không đạt **không tính vào trung bình và biểu đồ**; dashboard hiển thị số lượt off-topic riêng. Những lần retry có thể dùng quota Groq.

## 3. Groq tốn bao nhiêu request? Có miễn phí không?

Groq có **Free Tier với hạn mức**. Khi đạt giới hạn, dịch vụ có thể báo `HTTP 429`; không nên hiểu “miễn phí” là sử dụng vô hạn. Hạn mức cụ thể phụ thuộc model/project và có thể thay đổi. Kiểm tra **[Settings → Limits](https://console.groq.com/settings/limits)** và **[Dashboard → Usage](https://console.groq.com/dashboard/usage)** của tài khoản đang sử dụng.

| Hành động | Groq API calls thông thường |
|---|---:|
| Chọn câu hỏi, nghe câu hỏi, ghi âm, nghe lại, Test mic | **0** |
| Nhập sẵn transcript rồi nhấn Analyze | **1** (GPT-OSS) |
| Ghi âm, để trống transcript rồi nhấn Analyze | **2** (Whisper + GPT-OSS) |
| **Retry AI feedback** cho transcript đã lưu | **1** (GPT-OSS; không chạy lại Whisper) |

**Ví dụ hạn mức tham khảo tại thời điểm viết (30/10/2026):**

| Model | Requests/phút | Requests/ngày | Giới hạn khác |
|---|---:|---:|---|
| `openai/gpt-oss-20b` | 30 | 1.000 | 8.000 tokens/phút; 200.000 tokens/ngày |
| `whisper-large-v3-turbo` | 20 | 2.000 | 7.200 giây audio/giờ; 28.800 giây audio/ngày |

Đây là **trần hạn mức**, không phải số lượt còn lại. Request thành công vẫn sử dụng token/giây audio, và có thể chạm giới hạn **token trước giới hạn request**. Biểu đồ **Metrics → Last 30 minutes** không đại diện cho tổng sử dụng cả ngày. Xem bảng **Usage** và giới hạn của chính project để theo dõi.

Tài liệu: [Groq Rate Limits](https://console.groq.com/docs/rate-limits) · [Supported Models](https://console.groq.com/docs/models).

## 5. Lệnh Docker thường dùng

Chạy trong thư mục chứa `compose.yaml`:

```powershell
docker compose ps                         # Kiểm tra trạng thái
docker compose logs --tail=100 speakly    # Xem lỗi gần nhất
docker compose logs -f speakly            # Theo dõi log
docker compose down                       # Dừng ứng dụng
docker compose up -d --wait               # Khởi động lại (không build)
docker compose up --build -d --wait       # Build lại sau khi sửa code
docker compose up -d --force-recreate     # Nạp .env mới sau khi đổi API key
```

Có thể dùng `stop_windows.bat` để dừng, `start_windows.bat` để khởi động. **Đừng chạy Docker và Python local cùng lúc trên cổng 8000**.

### Lịch sử và nâng cấp phiên bản

Compose gắn thư mục Windows **`./data`** vào **`/data`** trong container; database nằm ở **`data/practice.db`**. Rebuild image hoặc `docker compose down` thông thường **không xóa lịch sử**. Khi đổi thư mục project hoặc chuyển máy:

1. Dừng app bằng `docker compose down`.
2. Sao lưu `data/practice.db` sang nơi an toàn.
3. Chép database vào thư mục `data/` của bản mới **trước khi khởi động**.

Không chia sẻ `data/practice.db` với người khác nếu nó chứa transcript và thông tin luyện nói riêng tư. Trên Linux, thư mục bind mount cần quyền ghi cho UID `10001` của container.

## 6. Không dùng Docker (tùy chọn)

Máy Windows có Python 3.12 và pip có thể chạy file `start_python_windows.bat`, hoặc dùng:

```powershell
py -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe run.py
```

Mở **http://127.0.0.1:8000**. Khi chạy local, chỉ nên cài thêm `requirements-local-stt.txt` nếu thực sự muốn dùng **Faster-Whisper offline**. Dockerfile mặc định **không cài model Whisper local**; cấu hình `STT_PROVIDER=groq` là lựa chọn đơn giản nhất.

## 7. Cấu hình nâng cao

`GROQ_API_KEY` được đọc trực tiếp từ file `.env` cạnh `run.py`; key cũ trong terminal bị bỏ qua. Ứng dụng không nạp nội dung `.env` vào môi trường tiến trình. Sau khi đổi key, dừng và chạy lại server. Docker Compose gắn file `.env` vào container ở chế độ chỉ đọc; `APP_DATA_DIR=/data` vẫn do Compose cấu hình.

Các biến trong `.env`:

| Biến | Mặc định | Chức năng |
|---|---|---|
| `GROQ_API_KEY` | Trống | Key riêng của mỗi người, chỉ dùng phía server |
| `LLM_PROVIDER` | `groq` | `groq` chấm văn bản hoặc `none` để tắt AI feedback |
| `GROQ_MODEL` | `openai/gpt-oss-20b` | Model chấm văn bản |
| `GROQ_STT_MODEL` | `whisper-large-v3-turbo` | Model nhận diện tiếng Anh |
| `STT_PROVIDER` | `groq` | `groq`, `auto`, `whisper`, `none` |
| `WHISPER_MODEL` | `base.en` | Model offline nếu có cài Faster-Whisper |
| `APP_DATA_DIR` | `./data` | Thư mục SQLite; Docker Compose override thành `/data` |

`STT_PROVIDER=auto` ưu tiên Whisper local **nếu có cài**, còn không thì dùng Groq. `STT_PROVIDER=whisper` chỉ hoạt động nếu đã cài Faster-Whisper; `none` yêu cầu nhập transcript thủ công. **Không có Groq key:** vẫn dùng được phần câu hỏi/thu âm và nhập transcript, nhưng không có cloud STT/AI feedback.

## 8. Sửa lỗi thường gặp

| Triệu chứng | Cách xử lý |
|---|---|
| **Docker is not running / Engine unavailable** | Mở Docker Desktop, đợi Engine hoạt động. Kiểm tra `docker info`. |
| **Port 8000 already in use** | Dừng server/container cũ; hoặc đổi cổng phía Windows trong `compose.yaml`. |
| **AI off / AI feedback unavailable** | Điền đúng `GROQ_API_KEY` trong `.env`, chạy `docker compose up -d --force-recreate`. |
| **Groq 401 / 403** | Key sai hoặc không đủ quyền. Tạo key mới tại Groq API Keys. |
| **Groq 429** | Chạm quota request/token/audio; xem Limits và Usage, chờ reset. |
| **Groq 400 / 404** | Kiểm tra model ID, JSON format và thông báo thực tế trong `docker compose logs --tail=100 speakly`. |
| **Không nghe lại được tiếng nói** | Chọn đúng micro, bấm **Test mic**, kiểm tra Windows Settings → System → Sound → Input và quyền microphone của trình duyệt. |
| **File ghi âm có thời lượng nhưng im lặng** | Có thể chọn sai input hoặc micro mute; phải ghi âm lại. Không gửi file im lặng lên Groq. |
| **Không có transcript** | Nói lại rõ hơn, để ô transcript trống và bấm Analyze; hoặc nhập transcript thủ công. |
| **Chấm xong không có AI feedback** | Xem lỗi Groq trong log. Nếu đã lưu transcript, dùng **Retry AI feedback** để không cần ghi âm lại. |
| **Không thấy thay đổi sau cập nhật** | Chạy `docker compose up --build -d --wait`, sau đó `Ctrl + F5` trong trình duyệt. |
| **OFF TOPIC / Không có band** | Đọc lại **Exact examiner question** và transcript; nói lại cùng câu. Nếu AI nhận nhầm, thử Retry AI feedback từ History hoặc sửa transcript STT trước khi ghi lại. |
| **Bài cũ từng có điểm nhưng nay N/A** | Kết quả cũ chưa có kiểm tra bám đề theo chuẩn v2.4, không bị xóa transcript; chọn Retry AI feedback để chấm lại. |

Nếu vẫn lỗi, khi nhờ hỗ trợ hãy gửi **mã lỗi, dòng log đã che thông tin riêng tư và phiên bản app**; **không gửi API key hoặc transcript riêng tư**.

## 9. Cấu trúc project

```text
Speakly/
├── .env.example               # Cấu hình mẫu, không có API key thật
├── .gitignore / .dockerignore # Không đưa secret và database vào Git/image
├── Dockerfile                 # Cài requirements trong container
├── compose.yaml               # Docker Compose, local port 8000, SQLite mount
├── app/
│   ├── main.py                # FastAPI, endpoints, phiên luyện tập
│   ├── coach.py               # Groq Whisper + AI feedback
│   ├── questions.py           # Bộ câu hỏi Part 1/2/3
│   ├── audio.py               # Kiểm tra container, giải mã/resample và metrics audio
│   ├── db.py                  # Lưu lịch sử SQLite
│   └── config.py              # Đọc .env
├── web/                       # UI, ghi âm, hiển thị feedback
├── tests/                     # Bài kiểm thử tự động
├── data/                      # SQLite local (không chia sẻ database)
├── start_windows.bat          # Khởi chạy Docker một lần nhấp
├── stop_windows.bat           # Dừng Docker
├── start_python_windows.bat   # Chạy Python trực tiếp
├── requirements.txt
├── requirements-local-stt.txt
├── run.py
├── LICENSE
└── README.md
```

API backend: `http://127.0.0.1:8000/docs` (Swagger) và `http://127.0.0.1:8000/api/health`.

Chạy **41 unit/integration tests** bằng Python đã cài dependencies (đều mock Groq, **không tốn quota API**):

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
```

## 10. Riêng tư và giới hạn

- API key chỉ nằm ở server `.env`, **không nên xuất hiện trong trình duyệt**. **Không gửi `.env` hoặc `data/practice.db` khi chia sẻ**.
- **Hear question**, **Test mic**, ghi âm và nghe lại **không gọi Groq**. Khi bấm **Analyze** với transcript trống, audio được chuyển tới server local và sau đó **Groq Whisper**; transcript được gửi tới **Groq GPT-OSS** nếu AI đang bật. Dữ liệu gửi Groq chịu chính sách dịch vụ của Groq.
- App lưu câu hỏi, transcript, metrics và feedback trong SQLite local; **không lưu file audio lâu dài** qua ứng dụng. Thử micro chỉ lưu trong bộ nhớ trình duyệt rồi bỏ.
- Chỉ mở **`127.0.0.1:8000`** trên máy cá nhân; **không triển khai public** khi chưa có xác thực, giới hạn request theo người dùng, HTTPS và bảo vệ dữ liệu.
- Bộ đề hiện tại **cố định**, không phải hệ thống tự sinh câu hỏi không giới hạn. Mock test là phiên luyện rút gọn chứ không phải giám khảo hội thoại thời gian thực.
- AI có thể hiểu sai transcript hoặc đánh giá sai mức độ bám đề, kể cả với prompt nghiêm khắc. Bộ lọc quote chỉ kiểm tra **quote có nằm trong lời nói**, không xác minh ý nghĩa của quote. Không có đánh giá phát âm theo IPA/phoneme; không được xem điểm là kết quả thi thật.
- Đã chạy **41/41 tests** cùng mock HTTP/UI tương tác trong Chromium không kết nối server. **Chưa chạy Docker Engine thật hoặc Groq live bằng API key** trong môi trường đóng gói; lần chạy thật cần kiểm tra trên máy người sử dụng.

## 11. Tài liệu tham khảo & giấy phép

- [Groq API Quickstart](https://console.groq.com/docs/quickstart)
- [Groq Speech-to-Text](https://console.groq.com/docs/speech-to-text)
- [Groq Rate Limits](https://console.groq.com/docs/rate-limits)
- [Groq Supported Models](https://console.groq.com/docs/models)
- [Docker Desktop for Windows](https://docs.docker.com/desktop/setup/install/windows-install/)

Mã nguồn được cung cấp theo tệp [LICENSE](LICENSE) đi kèm dự án. Speakly là ứng dụng thực hành độc lập, không phải sản phẩm IELTS chính thức.
