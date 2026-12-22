# docs-hub MCP server

Cho trợ lý AI (Claude Code, Cursor…) tìm, đọc, đăng và khôi phục trang trên hub. Server chạy trên máy, nói MCP qua stdio và dùng chung phần kiểm tra, đăng trang với [CLI](../cli/README.md).

## Cài đặt

1. `npm ci` trong repo này, rồi trong mục **Cài đặt** của hub tạo một token `pages:write` **riêng cho trợ lý**.
2. Mở terminal, đặt `DOCS_HUB_URL` và `DOCS_HUB_TOKEN` cho phiên đó như [hướng dẫn của CLI](../cli/README.md#cài-đặt), rồi mở trợ lý từ chính terminal ấy (`claude`, `cursor .`). Ứng dụng đang chạy sẵn không thấy biến mới: thoát hẳn rồi mở lại.
3. Khai báo server với trợ lý. Thay đường dẫn bằng nơi đặt repo; giữ nguyên dấu nháy đơn để file cấu hình chỉ chứa tên biến, không chứa token.

Claude Code:

```bash
claude mcp add --scope user --env 'DOCS_HUB_URL=${DOCS_HUB_URL}' --env 'DOCS_HUB_TOKEN=${DOCS_HUB_TOKEN}' --transport stdio docs-hub -- node C:/duong-dan/docs-hub/tools/mcp/bin/docs-hub-mcp.js
```

Cursor, trong `~/.cursor/mcp.json` (mọi dự án) hoặc `.cursor/mcp.json` (một dự án):

```json
{
  "mcpServers": {
    "docs-hub": {
      "type": "stdio",
      "command": "node",
      "args": ["C:/duong-dan/docs-hub/tools/mcp/bin/docs-hub-mcp.js"],
      "env": {
        "DOCS_HUB_URL": "${env:DOCS_HUB_URL}",
        "DOCS_HUB_TOKEN": "${env:DOCS_HUB_TOKEN}"
      }
    }
  }
}
```

## Công cụ

| Công cụ           | Việc                                                                                      |
| ----------------- | ----------------------------------------------------------------------------------------- |
| `list_pages`      | Liệt kê trang, lọc theo dự án, loại, trạng thái                                           |
| `search_pages`    | Tìm trang theo từ, có dấu hoặc không dấu                                                  |
| `get_page`        | Thông tin, phiên bản, danh sách file; đọc được một file văn bản theo từng phần            |
| `check_publish`   | Kiểm tra và so sánh trước khi đăng: thư mục thật, danh sách file, quyền xem; không gửi gì  |
| `publish_page`    | Đăng trang mới hoặc phiên bản mới, từ một thư mục trên máy hoặc file văn bản ghi trực tiếp |
| `restore_version` | Đưa một phiên bản cũ trở lại thành phiên bản mới nhất, kiểm tra như khi đăng               |

## An toàn

- `publish_page` và `restore_version` ghi lên **hub thật**: để trợ lý hỏi trước mỗi lần gọi, đừng cho phép sẵn hai công cụ này. Bốn công cụ còn lại chỉ đọc.
- Trước khi đồng ý, xem kết quả `check_publish`: đúng `slug`, đúng thư mục thật, đúng danh sách file, và các cảnh báo về nội dung. Bốn tham số dưới đây nghĩa là bạn đã đồng ý với một hậu quả. Giá trị của chúng ghi đúng điều bạn đồng ý, nên đọc được ngay trong hộp thoại duyệt; thiếu, thừa hoặc không khớp với trang lúc đó thì `publish_page` và `restore_version` không làm gì và nói giá trị đúng. Tham số truyền vào khi không có gì cần hỏi cũng bị từ chối:

  | Tham số              | Giá trị                                                                                               | Cần khi                                                                                                                                                                                                                                                                                                                |
  | -------------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `sharedPage`         | Mức hiện tại: `"password"`, `"link"`, `"public"`; `"unknown"` khi chưa rõ                             | Trang không ở mức Riêng tư. Mức này được đọc lại ngay trước khi ghi                                                                                                                                                                                                                                                    |
  | `allowRemovingFiles` | Số file sẽ mất; `"unknown"` khi trang có quá nhiều file nên không so được                             | `files` thiếu file của bản hiện tại; thư mục hoặc bản cũ làm mất một trang HTML hay hơn nửa số file (thường là chọn nhầm thư mục con)                                                                                                                                                                                  |
  | `allowSecrets`       | Đúng các file bị nêu, không thiếu không thừa                                                          | File có vẻ chứa khoá riêng hoặc token, hoặc chưa kiểm tra được (file nén, Office, PDF…). Địa chỉ IP nội bộ chỉ cảnh báo                                                                                                                                                                                                |
  | `changeCustomer`     | `{"from": khách hiện tại, "to": khách mới, "as": "rename" hoặc "transfer"}`; `null` là không có khách | Khách hàng của trang đổi, kể cả thêm hoặc xoá. `rename`: chỉ sửa tên, quyền xem, mật khẩu, link và dữ liệu đã lưu giữ nguyên. `transfer`: giao cho khách khác, trang về Riêng tư, mất mật khẩu, mọi link chia sẻ và **dữ liệu ứng dụng đã lưu trên hub**; không hoàn tác được. Trợ lý phải hỏi bạn, không được tự chọn |

- Câu trả lời `changeCustomer` chỉ có giá trị cho hai tên trong đó. Lúc ghi mà hub thấy tên khác thì không ghi gì và trợ lý phải hỏi lại bạn với hai tên của hub. Kết quả của `publish_page` và `restore_version` nói điều hub đã làm (`accessReset`); `"pending"` nghĩa là khách cũ có thể vẫn mở được trang cho tới khi hub xử lý xong: mở trang trên hub và đặt về Riêng tư ngay.
- `check_publish` không gửi gì, nhưng nó đọc được mọi thư mục mà tài khoản của bạn đọc được và trả về tên file cùng cảnh báo: trợ lý có thể dùng nó để dò một thư mục. Nội dung file không được trả về, trừ tiêu đề và khách hàng ghi trong `page.json` và địa chỉ IP nội bộ.
- `publish_page` còn từ chối: slug không khớp `mode`; đường dẫn mạng, đi qua symlink, junction hoặc ổ đĩa ánh xạ; và mọi thứ [CLI từ chối](../cli/README.md#cách-push-hoạt-động).
- Token trong biến môi trường thì mọi chương trình mở từ đó đều đọc được, **kể cả shell của trợ lý**: trợ lý có thể gọi thẳng hub mà không qua các công cụ ở trên. Vì vậy đặt biến theo từng phiên thay vì cho cả tài khoản, dùng token riêng cho trợ lý và thu hồi khi không cần nữa.
- Nếu trợ lý cần gọi CLI, dùng `npx --no -- docs-hub …` hoặc `node …/tools/cli/bin/docs-hub.js …`: thiếu `--no`, `npx` có thể tải và chạy một gói trùng tên trên npm với token trong môi trường.
- Tiêu đề, tên file và nội dung trang được đánh dấu là dữ liệu không tin cậy, nhưng trợ lý vẫn có thể bị chữ trong đó dẫn dắt. `get_page` bỏ các ký tự ẩn (tag Unicode, đổi chiều chữ) khỏi nội dung file và báo số lượng đã bỏ.
- Huỷ, mất mạng hoặc hub lỗi đúng lúc `publish_page` hay `restore_version` đang ghi vẫn có thể để lại phiên bản mới. Xem lại bằng `get_page`.

Server hỗ trợ MCP `2026-07-28`, `2025-11-25` và `2025-06-18`. stdout chỉ có message của giao thức, log ở stderr.
