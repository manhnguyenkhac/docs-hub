# PRD — docs-hub

> Phiên bản 1.0 · 04/12/2026 · Trạng thái: chờ duyệt
> Repo này công khai: tài liệu không ghi tên khách hàng, địa chỉ trang cũ, IP hay dữ liệu cá nhân. Danh sách chi tiết các trang nằm trong repo private `docs-hub-content`.

## 1. Vấn đề

Chủ sở hữu tạo nhiều trang HTML bằng AI (Claude.ai, ChatGPT/Gemini, Claude Code/Cursor/Codex), gồm ba loại: tài liệu dự án khách hàng (runbook, hướng dẫn cài đặt/deploy), tài liệu và cẩm nang cá nhân, ứng dụng nhỏ có dữ liệu. Mỗi trang đang là một project Vercel riêng với một địa chỉ riêng (8 trang, gọi là P1–P8).

| Vấn đề                    | Biểu hiện                                                                                                                              |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Phân tán, khó tìm         | 8 địa chỉ riêng, 3 địa chỉ có hậu tố khó nhớ; không có nơi liệt kê hay tìm kiếm chung                                                  |
| Không phân loại           | Tài liệu khách hàng, tài liệu cá nhân và ứng dụng nằm lẫn trong một danh sách phẳng                                                    |
| Số lượng tăng nhanh       | 5/8 trang cập nhật trong tháng 11/2026; mỗi trang mới là thêm một project và một địa chỉ                                               |
| Không kiểm soát phiên bản | 6/8 trang không gắn Git; không biết bản đang chạy khác bản trước ở đâu, khó quay lại                                                   |
| Lộ thông tin nội bộ       | Runbook chứa thông tin hạ tầng nội bộ (IP, cổng, thư mục cài đặt, bước đổi mật khẩu) nhưng mở cho bất kỳ ai có link                    |
| Dữ liệu chưa được quản lý | 5 trang lưu dữ liệu trong trình duyệt (localStorage, IndexedDB): không sao lưu, không dùng được trên thiết bị khác, đổi địa chỉ là mất |
| Thiếu thông tin mô tả     | Không có quy ước về dự án, loại trang, ngày cập nhật, phiên bản hệ thống áp dụng                                                       |

**Nguyên nhân gốc:** mỗi trang được coi là một sản phẩm độc lập; tạo trang bằng AI rất nhanh nhưng không có quy trình chung từ lúc tạo, đưa lên tới theo dõi; khi đưa lên không phân biệt tài liệu nội bộ, tài liệu cá nhân và ứng dụng có dữ liệu.

## 2. Người dùng

| Người dùng                                    | Nhu cầu                                                                                                   | Cách truy cập                                  |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Chủ sở hữu (quản trị viên duy nhất)           | Tạo, cập nhật, tìm và mở trang hằng ngày; trên máy tính và điện thoại; ở văn phòng và tại site khách hàng | Đăng nhập hub bằng GitHub                      |
| Đội vận hành/IT bên khách hàng (cần xác nhận) | Đọc runbook khi cài đặt, vận hành                                                                         | Link trang + mật khẩu hoặc link chia sẻ có hạn |
| Đồng nghiệp trong dự án (cần xác nhận)        | Đọc tài liệu được chia sẻ                                                                                 | Như trên                                       |

Không có tài khoản cho người dùng khác ngoài chủ sở hữu.

## 3. User stories

Chủ sở hữu:

- US1. Mở hub trên điện thoại, gõ vài chữ (có hoặc không dấu) và mở đúng trang trong ≤ 10 giây.
- US2. Lọc trang theo dự án/khách hàng, loại trang, trạng thái (đang dùng, lưu trữ, nháp).
- US3. Đưa một trang mới lên bằng cách tải file `.html`, cả thư mục, file `.zip` hoặc dán mã HTML từ khung chat AI, điền thông tin mô tả bắt buộc, trong ≤ 5 phút.
- US4. Cập nhật trang bằng cách tải bản mới, hoặc sửa trong repo nội dung trên máy rồi `git push`; hai đường đều cho cùng một kết quả.
- US5. Xem danh sách phiên bản của một trang, so sánh hai phiên bản, khôi phục một phiên bản cũ.
- US6. Đặt mức truy cập cho từng trang: riêng tư, cần mật khẩu, link chia sẻ có hạn, công khai; đổi mật khẩu hoặc thu hồi link bất cứ lúc nào.
- US7. Dùng ứng dụng có dữ liệu trên nhiều thiết bị; dữ liệu được sao lưu tự động và khôi phục được.
- US8. Thấy ngay trang nào đã cũ (lâu chưa xác minh lại với hệ thống thật).
- US9. Đăng trang từ máy tính bằng một lệnh CLI; về sau để trợ lý AI đăng trang qua MCP.

Người xem (khách, đồng nghiệp):

- US10. Mở link, nhập mật khẩu (hoặc dùng link chia sẻ) và đọc trang với đầy đủ tính năng sẵn có (mục lục, In/PDF, nút sao chép, theo dõi tiến độ).
- US11. Không xem được trang mà mình không được phép, kể cả khi đoán được địa chỉ.

## 4. Tính năng MVP

| Mã  | Tính năng                                                                                                                      | Nhu cầu    |
| --- | ------------------------------------------------------------------------------------------------------------------------------ | ---------- |
| F1  | Danh mục mobile-first: liệt kê, tìm kiếm tiếng Việt có/không dấu, lọc theo dự án/khách hàng/loại/trạng thái, cảnh báo trang cũ | N1, N2, N7 |
| F2  | Hub là PWA: cài lên màn hình chính, mở nhanh, xem được danh mục đã lưu khi mất mạng                                            | N1         |
| F3  | Đăng trang: tải file/thư mục/.zip, dán HTML; kiểm tra trước khi đăng; thông tin mô tả bắt buộc                                 | N3, N7     |
| F4  | Lịch sử phiên bản trên GitHub: danh sách, so sánh, khôi phục                                                                   | N4         |
| F5  | Phân quyền từng trang: riêng tư / mật khẩu / link có hạn / công khai; mỗi trang ở một địa chỉ gốc riêng                        | N5, N8     |
| F6  | Đồng bộ và sao lưu dữ liệu ứng dụng (localStorage + IndexedDB) mà không sửa ứng dụng                                           | N6         |
| F7  | Đồng bộ hai chiều với GitHub: đăng trên hub hoặc `git push` từ máy                                                             | N3, N4     |
| F8  | CLI đăng trang và token API                                                                                                    | N3         |
| F9  | Chuyển 8 trang hiện có vào hub, kèm lịch sử deploy còn lưu trên Vercel và dữ liệu ứng dụng                                     | N8, N6     |
| F10 | MCP server cho trợ lý AI (làm sau cùng)                                                                                        | N3         |

## 5. Ngoài phạm vi

- Nội dung bên trong từng tài liệu và tính năng nghiệp vụ của từng ứng dụng.
- Soạn thảo trang trực tiếp trên hub (WYSIWYG).
- Tài khoản cho người dùng khác; phân quyền theo nhóm.
- Tên miền riêng (chỉ thêm khi có domain miễn phí được duyệt).
- Mã hoá đầu-cuối nội dung trang; lưu trữ dữ liệu tại Việt Nam.
- Xem trang khi mất mạng bên trong hub (từng trang vẫn giữ service worker riêng của nó).
- Gửi email, thông báo cho người xem.

## 6. Ràng buộc

- Chi phí 0đ; không có thẻ thanh toán hay PayPal để gắn vào bất kỳ dịch vụ nào.
- Một người quản lý, ít thời gian bảo trì: ít thành phần, không tự vận hành server.
- Trang tiếp tục được tạo bằng AI dưới dạng HTML; có ứng dụng cần build (Angular).
- Tài liệu dự án có thể chịu quy định bảo mật của khách hàng (cần xác nhận).

## 7. Tiêu chí hoàn thành MVP

| #   | Tiêu chí                                                     | Cách kiểm chứng                                                                                                     |
| --- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| C1  | Mở bất kỳ trang nào trong ≤ 10 giây mà không cần nhớ địa chỉ | Test e2e trên khung iPhone: từ mở hub (đã đăng nhập) tới trang hiển thị ≤ 10 s                                      |
| C2  | Đưa một trang mới vào hub trong ≤ 5 phút                     | Đo thủ công trên điện thoại: từ mở form tới trang chạy trên địa chỉ mới                                             |
| C3  | Người không được phép không xem được tài liệu nội bộ         | Ma trận test truy cập (4 mức × có/không cookie × URL bản deploy cũ) xanh; thử bằng trình duyệt ẩn danh              |
| C4  | Không mất dữ liệu nào của các ứng dụng hiện có               | Checklist P1–P8: dữ liệu trên địa chỉ mới khớp dữ liệu trên địa chỉ cũ, xác nhận trên từng thiết bị đang có dữ liệu |
| C5  | Mọi trang có đủ thông tin mô tả bắt buộc                     | Workflow deploy từ chối `page.json` không hợp lệ; 8/8 trang hợp lệ                                                  |
| C6  | Xem lại được các phiên bản trước của bất kỳ tài liệu nào     | Mỗi trang có ≥ 1 phiên bản; so sánh và khôi phục chạy được trên điện thoại                                          |
| C7  | Tổng chi phí 0đ                                              | Không dịch vụ nào yêu cầu phương thức thanh toán                                                                    |

## 8. Rủi ro

| Rủi ro                                                      | Ảnh hưởng                                                | Giảm thiểu                                                                          |
| ----------------------------------------------------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Vượt hạn mức free (Workers 100.000 request/ngày, 10 ms CPU) | Trang báo lỗi tới 7h sáng hôm sau                        | Fail closed; việc nặng làm trên trình duyệt hoặc lúc deploy; đo CPU trên production |
| Vercel xoá bản deploy cũ hơn 30 ngày                        | Mất lịch sử và mã nguồn gốc của 6 trang không gắn Git    | Sao lưu ngay ở milestone đầu                                                        |
| Dữ liệu ứng dụng chỉ nằm trong một trình duyệt              | Mất dữ liệu khi đổi địa chỉ hoặc xoá dữ liệu trình duyệt | Trang trợ giúp chuyển dữ liệu; đồng bộ và sao lưu tự động                           |
| Cloudflare thay đổi chính sách Pages                        | Phải chuyển cách phục vụ trang                           | Nội dung gốc ở GitHub; tầng phục vụ tách riêng (`apps/gate`)                        |
| Lộ thông tin trong repo mã công khai                        | Lộ thông tin khách hàng                                  | Quy tắc trong CLAUDE.md, review bảo mật, GitHub secret scanning + push protection   |
