# docs-hub CLI

Đăng trang lên hub từ dòng lệnh, xem danh sách trang và phiên bản, khôi phục phiên bản cũ. Không có thư viện ngoài `zod`.

## Cài đặt

1. Trong repo này: `npm ci` (Node ≥ 22.22).
2. Trong hub, mục **Cài đặt**, tạo token có quyền `pages:write`. Token chỉ hiện một lần.
3. Đặt hai biến môi trường cho phiên terminal hiện tại. Token nhập qua dấu nhắc nên không hiện ra và không nằm trong lịch sử lệnh.

   PowerShell:

   ```powershell
   $env:DOCS_HUB_URL = 'https://hub.example.com'
   $env:DOCS_HUB_TOKEN = [Net.NetworkCredential]::new('', (Read-Host 'Token' -AsSecureString)).Password
   ```

   Bash:

   ```bash
   export DOCS_HUB_URL=https://hub.example.com
   read -rs DOCS_HUB_TOKEN && export DOCS_HUB_TOKEN
   ```

`DOCS_HUB_URL` phải là `https://` (riêng `localhost` dùng được `http://`).

## Dùng

Trong repo này, sau `npm ci`:

```bash
npx --no -- docs-hub push ./dist --slug demo --dry-run                                             # chỉ kiểm tra, liệt kê file
npx --no -- docs-hub push ./dist --slug demo --title "Trang thử" --type note --project "Dự án A"   # trang mới
npx --no -- docs-hub push ./dist --slug demo --note "Sửa mục 3"                                    # phiên bản mới
npx --no -- docs-hub list --search "cai dat"
npx --no -- docs-hub versions demo
npx --no -- docs-hub restore demo <commit>
npx --no -- docs-hub push ./dist --slug demo --customer "Khách B" --customer-change rename           # sửa tên khách
```

Từ thư mục khác, gọi thẳng file:

```bash
node C:/duong-dan/docs-hub/tools/cli/bin/docs-hub.js push ./dist --slug demo
```

`npx --no -- docs-hub --help` liệt kê mọi tuỳ chọn. Thêm `--json` để dùng trong script. Kết quả ở stdout; danh sách file và quyền xem của trang in ra stderr trước khi đăng hay khôi phục. Mã thoát: `0` thành công, `1` bị từ chối hoặc lỗi, `2` dùng sai lệnh.

## An toàn

- **Đừng bỏ `--no`.** Khi không thấy lệnh trong `node_modules` (ngoài repo, hoặc trong repo mà chưa `npm ci`), `npx` tìm gói trùng tên trên npm, không phải của dự án này. Trong script, CI hay shell của trợ lý AI, nó tải về và chạy luôn, không hỏi, và gói đó đọc được token trong môi trường. Với `--no`, `npx` báo lỗi rồi dừng. Dấu `--` đứng sau để `npx` không hiểu nhầm tên lệnh là giá trị của `--no`.
- Biến môi trường đặt cho cả tài khoản (`setx`, `~/.bashrc`…) thì mọi chương trình đều đọc được, kể cả shell của trợ lý AI. Hãy đặt theo từng phiên như trên, trong terminal không chạy trợ lý. Trợ lý dùng một token riêng (xem [MCP server](../mcp/README.md#an-toàn)) để thu hồi được từng cái.
- CLI chỉ đọc token từ biến môi trường, từ chối token gõ trên dòng lệnh, không in token ra và không đi theo chuyển hướng.
- Xem dòng "Quyền xem" trước khi đăng hay khôi phục: trang không ở mức Riêng tư thì người khác thấy nội dung mới ngay sau khi deploy. Trong lúc gửi file mà trang chuyển sang một mức chia sẻ khác mức đã in ra thì lệnh dừng trước khi ghi phiên bản.
- Đọc mục "Cần xem lại nội dung": CLI tìm khoá riêng, token có tiền tố quen thuộc (kể cả token của hub) và địa chỉ IP nội bộ, nhưng chỉ cảnh báo, không chặn. File nén, Office, PDF và file không đọc được như văn bản được báo là chưa kiểm tra. File mang đuôi ảnh, phông chữ, âm thanh hay video chỉ được quét khi phần đầu của nó là văn bản (ví dụ một khoá bị đổi tên thành `.png`); ảnh thật thì không báo gì. Không có cảnh báo không có nghĩa là không có bí mật.
- Dừng lệnh (Ctrl+C), mất mạng hoặc hub lỗi đúng lúc đang ghi (mã `commit_unknown`) vẫn có thể để lại phiên bản mới. Chạy `versions <slug>` để biết chắc.

## Cách `push` hoạt động

- Thư mục là chính các file của trang, hoặc thư mục có `page.json` cạnh `site/` như `pages/<slug>/` trong repo nội dung (khi đó chỉ `site/` được đăng).
- Nội dung thư mục thay toàn bộ phiên bản cũ; file đã có trên hub không phải gửi lại, file không còn trong thư mục sẽ bị bỏ. Không có gì đổi thì không tạo phiên bản.
- Trang đã có giữ nguyên thông tin mô tả. `page.json` (nếu có) thay toàn bộ thông tin, tham số như `--title` thay từng mục. Riêng khách hàng: `page.json` không ghi `customer` thì giữ khách hàng hiện tại và báo lại; muốn xoá, dùng `--customer ""`.
- Khách hàng đổi (kể cả thêm hoặc xoá) thì phải nói đó là trường hợp nào, nếu không lệnh dừng trước khi gửi và nêu cả hai tên. Như hub, CLI so với `page.json` của phiên bản mới nhất (với danh mục của hub chỉ khi `page.json` đó hỏng):
  - `--customer-change rename`: chỉ sửa tên của cùng một khách. Quyền xem, mật khẩu, link chia sẻ và dữ liệu ứng dụng đã lưu giữ nguyên.
  - `--customer-change transfer`: giao trang cho khách khác. Hub đưa trang về Riêng tư (trang đã gỡ thì vẫn ở mức Đã gỡ), xoá mật khẩu, thu hồi mọi link chia sẻ và xoá dữ liệu ứng dụng đã lưu của trang. Không hoàn tác được, kể cả bằng `restore`.
- Câu trả lời được gửi kèm hai tên đã hỏi. Lúc ghi mà hub thấy tên khác (ví dụ vừa có một `git push`) thì lệnh dừng, không ghi gì và nêu hai tên của hub; chạy lại để chọn cho hai tên đó.
- Kết quả nói điều hub đã làm, không phải điều đã chọn: một lần sửa tên trên bản đã giao trang cho người khác, hay một trang mới trên slug của trang cũ, cũng được đặt lại. Hub chưa đặt lại kịp (`accessReset: "pending"` với `--json`) thì khách cũ có thể vẫn mở được trang cho tới khi hub xử lý xong: mở trang trên hub và đặt về Riêng tư ngay.
- Bị từ chối trước khi gửi: thư mục có `.git` ở gốc (đó là cả dự án, không phải trang), symlink và junction, file bí mật (`.env`, khoá SSH, `*.pem`, `*.key`, `*.ppk`, `*.pfx`, `*.p12`…), tên bắt đầu bằng dấu chấm (trừ `.well-known` và `.nojekyll`), tên dành riêng, file quá 25 MiB, quá 500 file.
- `.git` ở thư mục con, `.DS_Store`, `Thumbs.db`, `desktop.ini`, `__MACOSX` được bỏ qua và có thông báo.
- File đổi nội dung giữa lúc kiểm tra và lúc gửi thì lệnh dừng: thứ được gửi đúng là thứ đã kiểm tra.

## Đăng từ repo ứng dụng

`push --app-commit <commit>` dành cho bản build mà một repo ứng dụng tự đăng, với `<commit>` là mã đủ 40 ký tự của commit đã build:

- Hub ghi nguồn của phiên bản là repo ứng dụng, kèm mã ngắn của commit trong ghi chú.
- Chỉ cập nhật trang đã có. Lần đầu, chủ sở hữu đăng trang trên hub.
- Dừng khi có file chứa khoá riêng hoặc chuỗi giống token, vì không ai đọc cảnh báo của một lần chạy tự động. `--allow-secrets` cho đăng, ví dụ khi đó là khoá API web vốn công khai. `push` không có `--app-commit` vẫn chỉ cảnh báo.
- Thông báo không nêu tiêu đề và khách hàng của trang, vì nhật ký GitHub Actions của repo công khai ai cũng đọc được. Kết quả `--json` vẫn có đủ thông tin trang.

Workflow mẫu và cách cài đặt: [docs/APP-REPO.md](../../docs/APP-REPO.md).

## Cách `restore` hoạt động

- File và `page.json` của bản cũ trở thành phiên bản mới nhất; bản hiện tại vẫn nằm trong lịch sử. File mà bản cũ không có sẽ bị bỏ khỏi trang.
- Trước khi khôi phục, CLI in các file thêm, đổi, bỏ, thông tin đổi, quyền xem và cảnh báo nội dung của những file mà bản hiện tại không có. Bản khác hơn 500 file phải khôi phục trên hub.
- Bản cũ có khách hàng khác bản hiện tại thì cần `--customer-change rename` hoặc `transfer`, như khi `push`.
- CLI so với phiên bản mới nhất trong repo nội dung, kể cả khi danh mục của hub chưa có trang (vừa `git push`, hoặc `page.json` hiện tại hỏng); khi đó quyền xem là "chưa rõ". Ngay trước khi ghi, CLI đọc lại phiên bản mới nhất: có bản mới hơn bản đã so thì dừng (`page_changed`) và không khôi phục gì.
