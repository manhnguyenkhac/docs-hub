# Đăng trang từ repo ứng dụng riêng

Dành cho ứng dụng có bước build và nằm trong repo GitHub riêng (T6.5). Sau khi cài đặt, mỗi lần push vào nhánh mặc định của repo đó, GitHub Actions build, chạy test rồi đăng bản build thành phiên bản mới của trang trên hub.

## Cách hoạt động

1. Workflow trong repo ứng dụng (chép từ [`tools/cli/app-repo/publish-page.yml`](../tools/cli/app-repo/publish-page.yml)) build và lưu thư mục kết quả thành artifact. Phần này chạy mã của ứng dụng nên không nhận secret nào.
2. Nó gọi [`publish-app.yml`](../.github/workflows/publish-app.yml) của repo docs-hub ở một bản phát hành cố định. Phần này nhận token của hub, không chạy mã của ứng dụng, chỉ đọc artifact và gọi lệnh `docs-hub push`.
3. Hub ghi phiên bản với nguồn "Build từ repo ứng dụng" và ghi chú "Build từ commit 1a2b3c4", là commit của repo ứng dụng. Hub tin mã commit được gửi tới, không kiểm tra được trong repo ứng dụng.

| Trường hợp | Kết quả |
| --- | --- |
| Bản build giống phiên bản hiện tại | Thành công, không tạo phiên bản |
| Hub chưa có trang với slug đó | Lỗi. Chủ sở hữu đăng lần đầu trên hub |
| `page.json` của bản build ghi khách hàng khác | Dừng, chưa ghi gì. Sửa khách hàng trên hub trước |
| `page.json` thêm tên vào `syncExclude` khi hub đang giữ dữ liệu của trang | Dừng, chưa ghi gì. Thêm tên đó trên hub trước |
| Bản build có file chứa khoá riêng hoặc chuỗi giống token | Dừng, chưa ghi gì, liệt kê các file. Xem [Khoá trong bản build](#khoá-trong-bản-build) |
| Nhánh mặc định đã có commit mới hơn commit đang chạy (ví dụ bấm "Re-run failed jobs" ở lần chạy cũ) | Không đăng, có cảnh báo trong lần chạy. Commit mới nhất có `[skip ci]` thì chạy tay workflow trên nhánh mặc định |
| Chạy từ nhánh khác, từ pull request, hoặc gọi `publish-app.yml` bằng tên nhánh | Lỗi ngay ở bước đầu |

Tiêu đề, loại, khách hàng và các thông tin khác của trang giữ nguyên như trên hub, trừ khi thư mục build có `page.json` cạnh `site/`.

## Cài đặt

Làm một lần cho mỗi ứng dụng.

1. **Bản phát hành của docs-hub.** Repo docs-hub cần có tag dạng `cli-vX.Y.Z` ở commit đã chứa `publish-app.yml`. Chưa có thì tạo tag `cli-v1.0.0` trên `main`. Lấy mã commit của tag bằng `git rev-parse "cli-v1.0.0^{commit}"`, dùng ở bước 5.
2. **Đăng trang lần đầu trên hub.** Build trên máy, đăng thư mục build bằng màn hình Đăng trang, đặt quyền xem. Ứng dụng tự xử lý đường dẫn (Angular, React Router…) thì bật **Ứng dụng một trang (SPA)**.
3. **Tạo token.** Trên hub, mục **Cài đặt**, tạo token chỉ có quyền **Đăng và sửa trang** (`pages:write`), tên theo repo ứng dụng. Mỗi repo một token để thu hồi riêng được. Token chỉ hiện một lần.
4. **Đặt secret và biến.** Trong repo ứng dụng, mở **Settings → Secrets and variables → Actions**:

   | Thẻ | Tên | Giá trị |
   | --- | --- | --- |
   | Secrets | `DOCS_HUB_TOKEN` | Token vừa tạo |
   | Variables | `DOCS_HUB_URL` | Địa chỉ hub, ví dụ `https://hub.example.com` |

5. **Thêm workflow.** Chép `tools/cli/app-repo/publish-page.yml` thành `.github/workflows/publish-page.yml` trong repo ứng dụng, sửa các dòng có chữ `SỬA`: nhánh mặc định, lệnh test, thư mục build, tài khoản có repo docs-hub, slug. Ở dòng `uses:` của job `publish`, thay dãy số 0 bằng mã commit ở bước 1 và để tên tag trong ghi chú cuối dòng. Dùng mã commit vì tag có thể bị dời sang mã khác, còn commit thì không.

Thư mục build phải có `index.html` ở gốc và tối đa 500 file, mỗi file tối đa 25 MiB. Angular thường build ra `dist/<tên>/browser`. File và thư mục có tên bắt đầu bằng dấu chấm (kể cả `.well-known`) không nằm trong artifact, trừ khi thêm `include-hidden-files: true` ở bước `upload-artifact`.

## Chạy thử

- **Trên GitHub:** tab **Actions → publish-page → Run workflow**, để nguyên ô "Chỉ chạy thử, không đăng". Bước "Publish" liệt kê file thêm, đổi, bỏ và kết thúc bằng "Chạy thử: chưa gửi gì lên hub." Bỏ chọn ô đó để đăng thật. Việc push workflow vào nhánh mặc định cũng chạy và đăng thật; muốn thử trước thì đặt secret sau khi push (lần chạy đầu báo thiếu token), rồi chạy tay.
- **Trên máy:** đặt hai biến môi trường như trong [README của CLI](../tools/cli/README.md), rồi từ repo docs-hub:

  ```bash
  npx --no -- docs-hub push ../ung-dung/dist --slug ten-trang --app-commit "$(git -C ../ung-dung rev-parse HEAD)" --dry-run
  ```

Lần chạy thử không dừng vì khoá hay token, chỉ nêu các file đó ở mục "Cần xem lại nội dung". Lần đăng thật sẽ dừng.

## Khoá trong bản build

Khi chạy tự động không ai đọc cảnh báo, nên lần đăng dừng nếu có file chứa khoá riêng hoặc chuỗi giống token. Khoá bí mật thì bỏ khỏi bản build và tạo khoá mới.

Khoá API web dạng `AIza…` có thể nằm trong bản build có chủ đích. Khi đó thêm `allow-secrets: true` vào phần `with:` của job `publish` (trên máy: `--allow-secrets`). Tuỳ chọn này bỏ việc dừng cho **mọi** khoá, kể cả khoá riêng lọt vào sau này, nên chỉ bật khi cần.

## Thu hồi và cập nhật

- **Ngừng đăng:** thu hồi token trong mục **Cài đặt** của hub. Lần chạy sau báo lỗi 401. Sau đó xoá secret `DOCS_HUB_TOKEN` và file workflow trong repo ứng dụng.
- **Nghi lộ token:** thu hồi ngay, rồi:
  - Coi như nội dung và lịch sử của **mọi** trang đã bị đọc, kể cả trang riêng tư. Đổi mọi mật khẩu, khoá từng ghi trong các trang đó.
  - Xem danh sách phiên bản của mọi trang, khôi phục bản đúng nếu có phiên bản lạ.
  - Kiểm tra khách hàng và quyền xem của từng trang. Token giao được trang cho khách khác, khi đó hub xoá dữ liệu ứng dụng đã lưu của trang. Dữ liệu này không khôi phục được từ hub, chỉ còn trên các thiết bị và trong bản sao lưu ở `docs-hub-backup` nếu có.
- **Đổi token:** tạo token mới, thay giá trị secret, chạy thử, rồi thu hồi token cũ.
- **Dùng bản docs-hub mới hơn:** đổi mã commit và tên tag ở dòng `uses:` của job `publish` trong repo ứng dụng.

## Giới hạn cần biết

- `pages:write` là quyền nhỏ nhất đăng được trang, nhưng áp dụng cho **mọi trang**: ai có token thì đọc và ghi được nội dung của tất cả các trang. Token không mở trang cho người khác xem, không đặt được mật khẩu, link chia sẻ và không tạo được token khác.
- **Ai push được một nhánh bất kỳ vào repo ứng dụng đều lấy được token:** họ chỉ cần thêm một workflow đọc secret ở nhánh của mình, và bước kiểm tra nhánh mặc định không ngăn được việc đó. Vì token mở được mọi trang, chỉ đặt nó vào repo mà bạn tin tất cả những người có quyền ghi.
- Thư viện độc hại trong ứng dụng không lấy được token, nhưng vẫn đưa được nội dung xấu vào bản build.
- Trang đang chia sẻ thì người xem thấy bản mới ngay sau khi deploy, không có bước duyệt.
- Nhật ký Actions của repo công khai ai cũng đọc được. Nó có slug, địa chỉ hub, mức quyền xem và tên file, không có tiêu đề hay khách hàng của trang. Đừng thêm `--json` vào lệnh: kết quả JSON có đủ thông tin trang.
