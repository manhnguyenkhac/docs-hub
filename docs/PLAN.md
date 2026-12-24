# PLAN — docs-hub

> Cập nhật: 22/12/2026
>
> Quy ước:
> - Trạng thái: `- [ ]` chưa làm · `- [~]` đang làm · `- [x]` xong. Hook SessionStart đọc các dòng `- [~]`.
> - Khi bắt đầu một task: tạo issue GitHub, ghi số issue vào cuối dòng (`#12`), đổi sang `[~]`, gắn nhãn `status:doing`.
> - Mỗi task chỉ được đánh `[x]` khi tiêu chí **Xong khi** đã được kiểm chứng.
> - Task ghi **(bạn)** là việc chủ sở hữu tự làm; Claude hướng dẫn từng bước.

## M0 — Nền móng (phiên thiết lập)

- [x] **T0.1** Duyệt PRD, ARCHITECTURE, DECISIONS, PLAN.
      Xong khi: chủ sở hữu xác nhận.
- [x] **T0.2** Khung monorepo (`apps/hub`, `apps/gate`, `packages/db`, `packages/shared`) chạy được.
      Xong khi: `npm run lint`, `npm run typecheck`, `npm test`, `npm run build` đều xanh trên máy; có commit đầu tiên.
- [x] **T0.3** Cấu hình Claude Code: CLAUDE.md, AGENTS.md, rules, settings, hooks, subagents, skills, `.mcp.json`.
      Xong khi: mọi file JSON hợp lệ; từng hook pass khi chạy với JSON mẫu; sửa thử một file thì được format.
- [x] **T0.4** Tạo repo `docs-hub` (public) và push (cần bạn đồng ý). #1
      Xong khi: repo public trên GitHub; bật branch protection cho `main`, secret scanning + push protection, CodeQL, Dependabot; push thẳng vào `main` bị từ chối; một PR thử chạy CI xanh.

## M1 — Hạ tầng và cứu dữ liệu

- [x] **T1.1** (bạn) Tạo tài khoản Cloudflare gói Free, chọn subdomain `workers.dev`; không gắn thanh toán. #3
      Xong khi: `npx wrangler whoami` hiện đúng tài khoản.
- [x] **T1.2** Tạo repo private `docs-hub-content` theo cấu trúc trong ARCHITECTURE §3; chuyển `.private/INVENTORY.md` sang đó. #5
      Xong khi: repo có `pages/`, `INVENTORY.md`, schema `page.json`; thư mục `.private/` trên máy đã xoá.
- [x] **T1.3** Sao lưu bản đang chạy của P1–P8 vào `pages/<slug>/site/`, gồm cả manifest, service worker, icon (qua Vercel API hoặc tải trực tiếp). #7
      Xong khi: mỗi `site/` chạy bằng `npx serve` giống bản đang chạy (đối chiếu ảnh chụp màn hình); danh sách file khớp file tree của bản deploy.
- [x] **T1.4** Viết `page.json` cho 8 trang và script `validate` trong repo nội dung. #11
      Xong khi: `npm run validate` xanh cho 8/8 trang.
- [ ] **T1.5** (bạn) Quyết định tạm thời cho các runbook đang công khai có thông tin hạ tầng: giữ, gỡ, hoặc thay bằng trang thông báo.
      Xong khi: đã thực hiện theo quyết định và ghi vào `INVENTORY.md`.
- [ ] **T1.6** (bạn) Tạo GitHub App `docs-hub-bot` theo D-09, cài vào `docs-hub-content` và `docs-hub-backup`; tạo repo private `docs-hub-backup`.
      Xong khi: script kiểm tra tạo được token cài đặt và đọc được HEAD của `docs-hub-content`.
      Đăng nhập (D-47): khai 2 callback URL `https://docs-hub.<acct>.workers.dev/api/auth/callback/github` và `http://localhost:5173/api/auth/callback/github`; không cần quyền Email; giữ bật "Expire user authorization tokens"; điền `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `OWNER_GITHUB_ID`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` vào `.dev.vars`.
      Webhook (D-48): đặt "Where can this GitHub App be installed?" = Only on this account; bật webhook của App, URL `https://docs-hub.<acct>.workers.dev/api/github/webhook`, đăng ký sự kiện `push`, secret ≥ 32 ký tự (`openssl rand -hex 32`); điền `GITHUB_WEBHOOK_SECRET` và `GITHUB_CONTENT_REPO` (`owner/docs-hub-content`) vào `.dev.vars`.
- [~] **T1.7** Tạo D1 `docs-hub-db` (`--location apac`) và Pages project `<pages-project>` (production branch `main`, Functions fail closed). #59
      Xong khi: `wrangler d1 list` và `wrangler pages project list` hiện đúng; tên project ghi vào `INVENTORY.md`.
- [ ] **T1.8** (tuỳ chọn, bạn) Nộp đơn eu.org dùng DNS tạm miễn phí, email không phải Gmail.
      Xong khi: đã nộp; ghi ngày nộp vào `INVENTORY.md`.
- [ ] **T1.9** (bạn) Kiểm tra kho dữ liệu phía server của các trang có API đồng bộ (P3, P7, xem `INVENTORY.md`) và xuất dữ liệu ra file.
      Lưu ý: P3 vẫn đang được dùng hằng ngày; xuất một bản ngay và một bản khi ngừng dùng. Khi đã xuất xong và gỡ trang cũ: xoá kho hoặc đổi khoá truy cập kho.
      Xong khi: biết kho của từng trang còn hay mất; nếu còn, có file xuất dữ liệu lưu trong repo private; ghi kết quả vào `INVENTORY.md`.

## M2 — Hub: đăng nhập và danh mục

- [x] **T2.1** Schema D1 v1 (ARCHITECTURE §5) + bảng Better Auth; migration đầu tiên. #9
      Xong khi: `npm run db:migrate:local` tạo đủ bảng; test CRUD cho `pages`, `page_access`, `page_versions` xanh.
- [x] **T2.2** Better Auth + đăng nhập GitHub, chỉ `OWNER_GITHUB_ID`. #25
      Xong khi: test: user GitHub khác bị từ chối; owner có phiên; route `/api/*` cần phiên trả 401 khi chưa đăng nhập; token OAuth trong `account` không lưu dạng rõ (D-41).
      Đã kiểm (D-47): `worker/auth/auth.test.ts` (luồng OAuth với GitHub giả lập: chủ có phiên; người lạ bị từ chối, không ghi dòng nào; cột token NULL ở lần đầu và lần sau, không có token gốc nào trong D1; state, PKCE, Origin, rate limit), `worker/auth/middleware.test.ts` (`/api/*` trả 401 khi chưa đăng nhập, cookie bị sửa, phiên hết hạn, phiên không phải chủ, sau khi đăng xuất; 403 Origin; 404 cho endpoint Better Auth khác; 503 khi thiếu secret), `e2e/auth.spec.ts` (màn hình `/login` và đăng xuất trên Pixel 7 + iPhone 15; thông báo lỗi không làm nút dịch chuyển; sáng/tối theo hệ thống, D-24). Màn hình đã xem ở 390×844 và 1280 px, sáng và tối; chữ thông báo lỗi dùng màu chữ chính để đạt AA. Đăng nhập thật cần T1.6.
- [x] **T2.3** Client GitHub App trong Worker (JWT RS256, cache token cài đặt trong `kv_cache`). #12
      Xong khi: unit test ký và kiểm JWT; test tích hợp với GitHub API giả lập; CPU mỗi request < 10 ms khi đo bằng `wrangler dev`.
      Ghi chú: `wrangler dev` chỉ đo được CPU trung bình mỗi thao tác (tối đa 3,13 ms kể cả đọc token từ D1, D-44); CPU tối đa của từng request đo trên production ở T3.7.
- [x] **T2.4** Webhook `push` → cập nhật danh mục từ `page.json`. #27
      Xong khi: test với payload mẫu: thêm, sửa, xoá trang; chữ ký sai bị từ chối; gửi trùng `delivery_id` không xử lý lại; slug dùng lại sau khi xoá trang thành `private`, link và cookie cũ bị từ chối (D-41).
      Đã kiểm (D-48): `worker/routes/github-webhook.test.ts` (payload push mẫu đã ký: thêm, sửa, xoá trang; không có chữ ký, sai secret, chữ ký của body khác, kiểu SHA-1 → 401, không gọi GitHub, không ghi D1; gửi lại cùng delivery, hoặc cùng body với `delivery_id` mới → `duplicate`, không đọc GitHub; lần `failed` được chạy lại; body quá 512 KiB → 413), `worker/catalog/reconcile.test.ts` (chỉ đọc `page.json` của thư mục đổi tree; `page.json` hỏng giữ hàng cũ; xoá trang → `private`, xoá mật khẩu, `cred_version` tăng, link bị thu hồi, snapshot bị xoá; slug dùng lại vẫn `private` với `cred_version` mới; tạo lại thư mục cho khách khác trong cùng push → reset quyền; `page.json` sai không chặn trang khác; không còn thư mục trang nào → lỗi, không xoá cả danh mục; revert đưa trang trở lại; lỗi GitHub không ghi gì), `worker/catalog/content-repo.test.ts`, `worker/github/webhook.test.ts` (ví dụ chữ ký trong tài liệu GitHub). Cookie cũ bị từ chối nhờ `cred_version` tăng; gate kiểm ở T3.2. CPU local ≤ 8,6 ms (D-48); production ở T3.7.
- [x] **T2.5** Cron đối soát 15 phút. #33
      Xong khi: test: bỏ một webhook, sau một lượt cron danh mục vẫn đúng.
      Lưu ý: `kv_cache` không tự xoá bản hết hạn (D-44); nếu cron thêm khoá theo từng trang hay từng lượt chạy thì cron phải dọn các bản đã hết hạn.
      Ghi chú (D-48): cron gọi `reconcileCatalog` (`worker/catalog/reconcile.ts`), không viết lại; cũng làm nốt các trang vượt giới hạn 10 trang mỗi lượt và push bị từ chối vì quá 512 KiB; dọn `webhook_deliveries` cũ (ví dụ > 30 ngày).
      Đã kiểm (D-51): `worker/cron/index.test.ts` (sửa, xoá, thêm trang mà không có webhook → một lượt cron → danh mục đúng; 12 trang xong trong 2 lượt; GitHub lỗi vẫn dọn D1 và lượt báo lỗi). Chưa kiểm: lịch chạy thật trên Cloudflare (T2.9).
- [x] **T2.6** API danh mục `GET /api/pages` (lọc theo dự án, loại, trạng thái) dùng chung kiểu với client. #29
      Xong khi: test API xanh; typecheck phía client xanh.
      Đã kiểm: `worker/routes/pages.test.ts` (cần phiên chủ sở hữu → 401; đủ trường, mới cập nhật trước, `private` khi chưa có quyền, trạng thái deploy của phiên bản hiện tại; lọc theo dự án, loại, trạng thái và kết hợp; tham số lạ (kể cả `customer`) bị bỏ qua; giá trị sai → 400; không trả mật khẩu, salt, `cred_version`; trạng thái deploy `pending`/`failed`; `no-store`); `npm run typecheck` xanh với `pagesQuery` trong `src/lib/api.ts` dùng kiểu `CatalogResponse` của `packages/shared`. Review: `code-reviewer` APPROVE; `security-auditor` LOW (đã bỏ lọc theo khách hàng, thêm test không lộ mật khẩu).
- [x] **T2.7** Màn hình danh mục: tìm kiếm `viFold`, bộ lọc trên URL, thẻ trang, cảnh báo trang cũ (`verifiedAt` > 90 ngày). #31
      Xong khi: e2e trên khung iPhone: gõ "cai dat" thấy trang có tiêu đề "Cài đặt…"; từ mở hub tới mở trang ≤ 10 s.
      Ghi chú (T2.6): dùng `pagesQuery` (cả danh mục, không bộ lọc) và lọc trên máy; bộ lọc trên URL của SPA kiểm bằng zod với `.catch(undefined)` từng trường để bookmark cũ không làm hỏng danh sách; hiện tiêu đề, mô tả, thẻ, khách hàng dạng text (không `dangerouslySetInnerHTML`); link trang chỉ dựng từ `slug`; nhãn loại/trạng thái có giá trị dự phòng.
      Đã kiểm (D-49): `e2e/catalog.spec.ts` trên Pixel 7 + iPhone 15 (gõ "cai dat" thấy "Cài đặt máy chủ", bấm thẻ tới `/go/cai-dat` dưới 10 s; tìm có/không dấu, đảo thứ tự từ; bộ lọc và câu tìm giữ qua reload; bookmark có giá trị sai vẫn mở danh sách; nhãn mức truy cập, nháp, deploy lỗi, cảnh báo cần kiểm lại; text của `page.json` hiện dạng text, không chạy HTML; danh mục rỗng; lỗi tải có nút Thử lại; mất mạng có thông báo riêng; hết phiên → `/login`; quay lại từ trang vẫn giữ câu tìm; tiêu đề dài không khoảng trắng vẫn xuống dòng; điều khiển ≥ 44 px, không cuộn ngang). Review: `code-reviewer` APPROVE; `ui-reviewer` ở 390×844 và 1280 px, sáng/tối (đã sửa tràn ngang, vòng focus, `h3`, mất mạng, vùng an toàn), `packages/shared` (`matchesSearch`, `isStale`, `parseCatalogSearch`). Mở trang thật từ danh mục: `e2e/fullstack.spec.ts` (T3.3); `e2e/catalog.spec.ts` giả lập `/go/<slug>`.
- [x] **T2.8** PWA cho hub: manifest, icon, service worker app shell, lưu danh mục để xem khi mất mạng. #34
      Xong khi: e2e kiểm manifest và service worker; ở chế độ offline vẫn thấy danh mục đã lưu.
      Ghi chú (D-47): trước khi có service worker, thêm header chống nhúng khung cho SPA (`X-Frame-Options: DENY`, `frame-ancestors 'none'`); service worker không cache `/api/*` (đã có `Cache-Control: no-store`). Danh mục offline (T2.6): chỉ lưu phản hồi 200 của đúng `/api/pages` (không query string), xoá khi đăng xuất hoặc gặp 401, không lưu `/api/auth/*` hay phản hồi có `Set-Cookie`; ghi thành quyết định mới thay ghi chú "không cache `/api/*`" của D-47.
      Đã kiểm (D-52): `e2e/pwa.spec.ts` trên bản build production (manifest, icon, header; mở lại khi mất mạng thấy danh mục đã lưu; đăng xuất, 401 xoá bản lưu; không cache `/api/*` khác hay `/go/*`; bản deploy mới thay bản cũ). Chưa kiểm: cài lên màn hình chính trên điện thoại thật, Safari iOS.
- [ ] **T2.9** Deploy hub lên production lần đầu (cần bạn đồng ý).
      Xong khi: đăng nhập được trên điện thoại tại `docs-hub.<acct>.workers.dev`.

## M3 — Gate: phục vụ trang và phân quyền

- [x] **T3.1** `prepare-site`: copy `site/`, chèn `sync.js` khi `sync: true`, ghi `/__hub/page.json`, tạo `404.html` khi `spa: false`, chặn `__hub/` trong `site/`. #10
      Xong khi: unit test với HTML có và không có `<head>`, có BOM, file lớn.
      Đã kiểm: `html.test.ts` (có/không `<head>`, BOM, UTF-16, 20 MiB), `prepare-site.test.ts` (404, `spa`, `__hub/`, file lớn đầu cuối); `sync-protocol.test.ts` giữ `SYNC_SCRIPT_PATH === '/' + SYNC_SCRIPT_FILE`; trang 404 đã kiểm ở 390×844 và 1280×800, sáng/tối.
      Việc ghi `data-sync-exclude` từ `page.json` tách thành T5.6.
- [x] **T3.2** Middleware 4 mức truy cập + cookie `__Host-dh` + header bảo mật + `access_log`. #35
      Xong khi: ma trận test (4 mức × có/không cookie × cookie sai slug × URL bản deploy cũ) xanh; không có hàng `page_access` thì từ chối (coi là `private`, `cred_version` 1; D-48); cookie mang `cred_version` cũ sau khi trang bị xoá rồi dùng lại slug bị từ chối; `access_log` không chứa query, `ip_hash` là HMAC (D-41); test `_headers` của trang không làm mất header bảo mật, không thay CSP của trang, không lọt `Set-Cookie`/`Access-Control-Allow-*` ở trang không công khai.
      Đã kiểm (D-61): `apps/gate/src/server/gate.test.ts` (ma trận trong workerd với D1 và trang do `prepareSite` tạo; bỏ từng phép kiểm slug, hạn, chữ ký thì ma trận đều đỏ), `client-ip.test.ts`, `e2e/gate.spec.ts` qua `wrangler pages dev`. URL bản deploy cũ mới được thử bằng tên host khác, chưa thử với bản deploy thật (T3.6).
- [x] **T3.3** Vé chủ sở hữu: `hub/go/<slug>` → `/__hub/grant`. #36
      Xong khi: e2e: owner mở trang `private` thành công; dùng lại vé hoặc vé quá 60 s bị từ chối.
      Ghi chú (D-47): `/go/*` không nằm dưới `requireOwner` của `/api/*`; route phải tự kiểm phiên chủ sở hữu, kèm test người chưa đăng nhập không nhận được vé.
      Đã kiểm: `apps/hub/worker/gate-flow.test.ts` (hub thật và gate thật trên cùng một D1: từ trang sang hub rồi về đúng đường dẫn; vé dùng lại hoặc quá 60 s bị từ chối; chưa đăng nhập không có vé), `routes/go.test.ts`, `grant.test.ts`, `e2e/gate.spec.ts`.
- [x] **T3.4** Mật khẩu trang: sinh, đặt, đổi (tăng `cred_version`), form nhập, giới hạn thử. #37
      Xong khi: test: lần sai thứ 6 trong 15 phút bị chặn; đổi mật khẩu thì cookie cũ không còn hiệu lực.
      Đã kiểm: `gate-flow.test.ts` (mật khẩu đặt ở hub mở được trang; lần thứ 6 bị chặn kể cả khi đúng; đổi mật khẩu thì mật khẩu cũ và cookie cũ bị từ chối), `login.test.ts`, `routes/access.test.ts`, `e2e/access.spec.ts`, `e2e/gate.spec.ts`. CPU của một lần nhập mật khẩu đo ở T3.7 trước khi dùng cho trang thật.
- [x] **T3.5** Link chia sẻ có hạn: tạo, liệt kê, thu hồi. #38
      Xong khi: e2e: link hết hạn hoặc đã thu hồi bị từ chối; token không xuất hiện trong DB.
      Đã kiểm: `gate-flow.test.ts` (link tạo ở hub mở được trang tới khi thu hồi hoặc hết hạn), `share-link.test.ts`, `routes/access.test.ts` (D1 chỉ có SHA-256), `e2e/access.spec.ts`, `e2e/gate.spec.ts`.
- [~] **T3.6** Workflow `deploy-pages` trong repo nội dung + `POST /api/deploys`. #39
      Xong khi: push sửa một trang → bản mới chạy ≤ 3 phút và hub hiện trạng thái `live`; `page.json` sai làm workflow dừng.
      Lưu ý: `sync.js` build bằng `npm run build -w @docs-hub/gate` ra `apps/gate/dist/client/sync.js` (D-45) rồi truyền cho prepare-site.
      Đã làm: `POST /api/deploys` (`routes/deploys.test.ts`, D-57); workflow nằm ở draft PR của repo nội dung. Còn lại: T1.5, T1.7 và một lần push thật.
- [ ] **T3.7** Đo CPU trên production (middleware, đăng nhập mật khẩu, webhook) bằng `wrangler tail`.
      Lưu ý: đo cả callback đăng nhập GitHub của hub (11–19 ms trên máy local, D-47) và `GET /api/me`; nếu callback thường gặp lỗi 1102 thì đề xuất cách xử lý.
      Lưu ý: đo cả thao tác đăng (60 và 500 file), webhook có nhiều trang đổi cùng lúc và sửa thông tin của trang có 500 file. Trên máy local ngày 22/12/2026, khi máy đang chạy chậm hơn bình thường, trung vị của chúng là 10–12 ms JS mỗi thao tác; lượt đo ít nhiễu nhất cùng ngày là 7–11 ms. Vậy các thao tác này sát giới hạn và chỉ số đo trên production mới kết luận được.
      Lưu ý: kiểm luôn cache của asset server (D-72): mở một file của trang thử, đăng bản không có file đó, file phải trả 404.
      Xong khi: số đo ghi vào DECISIONS; p99 < 10 ms (nếu không, đề xuất điều chỉnh).
- [x] **T3.8** Review bảo mật M2–M3 bằng subagent `security-auditor`.
      Xong khi: không còn phát hiện mức cao hoặc nghiêm trọng.
      Đã kiểm (D-72): không có phát hiện cao hay nghiêm trọng; ba phát hiện mức vừa đã sửa kèm test (`grant.test.ts` và `gate-flow.test.ts`: vé lấy trước khi đăng xuất mọi thiết bị; `gate.test.ts`: file của lần deploy trước, một hàng log mỗi 10 phút; `cron/purge`). Còn lại cho T3.7: xem file đã bỏ khỏi trang có trả 404 trên production không.

## M4 — Đăng nhanh và phiên bản

- [~] **T4.1** Màn hình Đăng trang: chọn file/thư mục/.zip, dán HTML, kiểm tra, form thông tin mô tả. #40
      Xong khi: e2e trên khung iPhone đăng trang mới; đo thủ công trên điện thoại thật từ mở form tới trang chạy ≤ 5 phút.
      Đã kiểm phần e2e (D-60): `e2e/publish.spec.ts` trên iPhone 15 và Pixel 7 (dán HTML, một file, nhiều file, thư mục, zip). Còn lại: đo trên điện thoại thật sau T2.9.
- [x] **T4.2** Chuyển tiếp blob qua hub + tạo commit bằng một tree; xử lý `main` vừa đổi. #41
      Xong khi: test commit 60 file trong một lần đăng mà mỗi request Worker < 50 subrequest; test xung đột HEAD.
      Đã kiểm (D-53): `routes/publish.test.ts` (60 file qua `publishPage` thật: mỗi blob 1 lần gọi GitHub, commit 7 lần; `main` đổi giữa chừng; slug vừa bị dùng; mất câu trả lời của GitHub sau khi đã ghi).
- [x] **T4.3** Danh sách phiên bản của trang (nguồn, thời gian, trạng thái deploy). #42
      Xong khi: e2e hiện đủ phiên bản của trang mẫu có 3 commit.
      Đã kiểm: `e2e/versions.spec.ts`, `routes/content.test.ts`.
- [x] **T4.4** So sánh hai phiên bản (bỏ data URI, định dạng HTML, diff2html). #43
      Xong khi: so sánh file 3,5 MB trên khung iPhone hiển thị trong < 3 s.
      Đã kiểm (D-54): `e2e/versions.spec.ts` nhóm `large files` (file > 3,5 MB, hơn 5.000 dòng) chặn < 3 s trên khung iPhone 15, không tính thời gian tải qua mạng di động. Khi trang chậm 4 lần, test chỉ chặn < 10 s và Web Worker không bị làm chậm theo, nên chưa kết luận được cho điện thoại yếu (số đo ở D-54).
- [~] **T4.5** Khôi phục phiên bản bằng tree SHA cũ. #44
      Xong khi: e2e: khôi phục → bản cũ chạy lại, lịch sử có commit `restore`.
      Đã kiểm: commit khôi phục có đúng tree cũ (`routes/content.test.ts`), giao diện và trạng thái deploy (`e2e/versions.spec.ts`). Còn lại: bản cũ chạy lại sau một lần deploy thật (T3.6).
- [~] **T4.6** Sửa thông tin mô tả, lưu trữ trang, gỡ trang (từ D-55 gỡ là một mức truy cập, không deploy bản nào). #45
      Xong khi: trang gỡ trả 410 cho mọi người, kể cả qua URL bản deploy cũ.
      Đã kiểm: `gate-flow.test.ts` (gỡ ở hub → 410 với mọi người, kể cả chủ sở hữu; đặt trở lại), `gate.test.ts` (mọi loại cookie, mọi đường dẫn, host của bản deploy cũ), `e2e/meta.spec.ts`, `e2e/access.spec.ts`. Còn lại: mở URL bản deploy cũ thật sau T3.6.
- [~] **T4.7** Token API (tạo, hiện một lần, thu hồi) + CLI `docs-hub push`. #46
      Xong khi: `npx --no -- docs-hub push ./dir --slug demo` từ máy tạo phiên bản mới; token đã thu hồi bị từ chối. (Lệnh đổi theo D-62: `npx docs-hub` có thể tải nhầm gói trên npm.)
      Đã kiểm với hub giả (D-58, D-69): `tools/cli/src/bin.test.ts` (tiến trình thật tạo phiên bản mới; token bị từ chối thì không gửi gì), `main.test.ts`, `restore.test.ts`, `routes/tokens.test.ts` và `e2e/settings.spec.ts` (tạo, hiện một lần, thu hồi), `e2e/fullstack.spec.ts` (token đăng được trang tới khi bị thu hồi). Còn lại: hub production và GitHub thật (T2.9).
- [~] **T4.8** Màn hình nhật ký truy cập: ai đã mở trang, ai bị từ chối. #61
      Xong khi: trên khung iPhone, chủ xem được nhật ký của một trang và của mọi trang, lọc được lượt bị từ chối; API không vượt 10 ms CPU.
      Đã kiểm (D-78): `e2e/access-log.spec.ts` (API giả), `routes/access-log.test.ts` (D1 trong workerd: lọc, phân trang, token bị từ chối, không lộ `ip_hash`, số hàng phải đọc), `gate-flow.test.ts` (gate thật ghi, hub thật đọc). Còn lại: đo CPU khi máy rảnh (`measure:cpu -- access-log`) và trên production (T3.7).

## M5 — Dữ liệu ứng dụng

- [x] **T5.1** `sync.js`: ghi nhận localStorage và IndexedDB, tạo snapshot, đẩy khi ẩn trang. #13
      Xong khi: test trên trình duyệt với app mẫu dùng cả hai loại lưu trữ; dữ liệu Blob và Date giữ đúng kiểu.
      Đã kiểm (D-45): `e2e/sync-client.spec.ts` (app mẫu dùng cả localStorage và IndexedDB; Blob, Date, typed array, Map, Set giữ đúng kiểu khi giải mã ở trình duyệt khác; đẩy khi ẩn và khi rời trang), `codec.test.ts`, `capture.test.ts`, `collect.test.ts`. E2e này chạy với gate giả `e2e/sync/server.ts`; gate thật ở T5.2.
- [x] **T5.2** Endpoint gate lưu snapshot dạng chunk, giữ 30 bản. #47
      Xong khi: test snapshot 5 MB ghi và đọc lại đúng checksum; bản thứ 31 đẩy bản cũ nhất ra (cùng chunk của nó); `upload_id` của trang khác bị từ chối (D-41).
      Lưu ý: theo đúng hợp đồng `apps/gate/src/sync-protocol.ts` và ARCHITECTURE §4.6 (D-45); từ chối request thiếu `X-Docs-Hub-Sync` hoặc `Sec-Fetch-Site` khác `same-origin`; chỉ kiểm SHA-256 từng chunk, bỏ trùng theo `checksum`; dùng `upload_id`/`completed_at` của schema v1 cho lượt upload dở dang (D-41); chốt ngân sách dung lượng D1 (30 × 20 MB > 500 MB) trước khi bắt đầu; thay test double `e2e/sync/server.ts` bằng gate thật; `OPTIONS` không trả header `Access-Control-*`, chỉ nhận phiên chủ sở hữu; kiểm `deviceId` là UUID; chốt hạn mức byte mỗi trang để sync không làm đầy D1 của gate, và mã hoá chunk (AES-GCM) hay ghi DECISIONS chấp nhận dữ liệu rõ.
      Đã kiểm (D-65): `apps/gate/src/server/sync.test.ts` (5 MB ghi rồi đọc lại đúng từng byte), `sync-upload.test.ts` (bản thứ 31 đẩy bản cũ nhất cùng loại ra, kèm chunk của nó; thứ tự ưu tiên ở D-73; `upload_id` của trang khác bị từ chối; ngân sách, trần mỗi ngày, các lượt chạy cùng lúc), `e2e/gate.spec.ts` (`sync.js` thật đẩy lên gate thật, trên khung Pixel 7). Gate giả `e2e/sync/server.ts` vẫn được giữ cho `sync-client`, `sync-restore` và `sync-double`, vì chúng cần gây lỗi theo ý muốn.
- [x] **T5.3** Khôi phục trên thiết bị khác và xử lý xung đột. #48
      Xong khi: e2e hai trình duyệt: dữ liệu nhập ở máy A hiện ở máy B; sửa đồng thời thì bản mới hơn thắng, có thông báo, bản thua còn trong lịch sử.
      Đã kiểm (D-73): `e2e/gate.spec.ts` "two devices" (hai trình duyệt, gate thật, D1 local) và `e2e/sync-restore.spec.ts` (xung đột, thông báo, khôi phục bị gián đoạn, đồng hồ lệch, trang bị đặt lại, khoá/DB bị loại trừ); bản thua còn tải được: `sync-upload.test.ts` (D1 trong workerd); mô hình nhiều máy `devices.test.ts`. Chưa thử trên điện thoại thật và với bản gần 20 MB (T5.5, T6.3); đồng bộ vẫn tắt ở mọi trang cho tới T5.6.
- [~] **T5.4** Cron sao lưu snapshot sang `docs-hub-backup` + nút tải bản sao lưu. #49
      Xong khi: snapshot đổi thì có commit trong `docs-hub-backup` trong ≤ 24 giờ; tải được file zip từ hub.
      Đã kiểm (D-66, D-68): `worker/backup/run.test.ts` (repo giả: commit sau khi snapshot đổi, hai bản 20 MB liên tiếp xong dưới 24 giờ), `worker/cron/index.test.ts`, `routes/backup.test.ts`, `e2e/backup.spec.ts` (tải zip, zip thiếu trang). Còn lại: `docs-hub-backup` thật (T1.6) và CPU trên production (T3.7).
- [~] **T5.5** Đo giới hạn với app có IndexedDB lớn (P7). #67
      Xong khi: số đo kích thước snapshot và CPU ghi vào DECISIONS.
      Đã kiểm (D-82): cỡ snapshot, thời gian và lần khựng dài nhất với 25 tới 135 ảnh bịa; trang báo cho chủ khi dữ liệu quá 20 MB (`e2e/sync-client.spec.ts`, `loop.test.ts`). Còn lại: CPU của gate trên production (T3.7) và điện thoại thật.
- [~] **T5.6** `prepare-site` ghi thuộc tính `data-sync-exclude` vào thẻ `sync.js` từ một trường mới của `page.json`, `syncExclude` (D-74, chủ duyệt 22/12/2026; ARCHITECTURE §4.6 "Loại trừ"). Đổi danh sách loại trừ thì xoá snapshot cũ của trang, vì chúng còn chứa phần vừa loại trừ. Phải xong trước khi bật `sync: true` cho bất kỳ trang nào. #57
      Xong khi: unit test `page.json` có và không có trường mới, giá trị được escape trong thuộc tính; e2e `sync.js` bỏ qua đúng khoá/DB được khai báo.
      Đã kiểm (D-74): `prepare-site` có và không có trường, escape trong thuộc tính; `sync-exclude.test.ts` (shared, hub), `exclusions.test.ts`, CLI và MCP; gate với D1 trong workerd (`sync.test.ts`, `sync-upload.test.ts`); mô hình nhiều máy `devices.test.ts`; e2e `meta`, `versions`, `snapshots`, `sync-client`, `sync-restore`, `sync-double`. Còn lại: schema và hướng dẫn trong `docs-hub-content`, `docs/SETUP.md` "Cập nhật về sau" bước 8 trên gate thật. Chỉ P1, P5, P7 có thể cần khai: P3 thành trang chỉ đọc, P8 không cần đồng bộ.
- [~] **T5.7** Bật, tắt đồng bộ và khai dữ liệu không gửi lên hub ngay trong hub (F6, D-80). #65
      Xong khi: e2e hai khung điện thoại: bật và tắt đồng bộ của một trang, thêm và bỏ tên, hai câu trả lời khi hub đang giữ bản dữ liệu; tắt được đồng bộ cả khi trang có lỗi file. Trên hub thật: khai một tên ở trang thử, deploy xong thì dữ liệu mang tên đó không có trong bản mới.
      Đã kiểm: `e2e/sync-fields.spec.ts`, `content.test.ts`, `meta-form.test.ts`, `site-errors.test.ts`. Còn lại: cả chuỗi hub → deploy → gate thật.
- [~] **T5.8** Nạp lại dữ liệu của một trang từ bản sao lưu (US7, D-81). #64
      Xong khi: tải ZIP từ hub, hub mất mọi bản của trang, nạp ZIP thì thiết bị mới nhận lại đúng dữ liệu; tên đã loại trừ không quay về; dữ liệu của khách hàng cũ phải xác nhận mới nạp được. CPU mỗi mảnh dưới 10 ms trên production.
      Đã kiểm: `routes/snapshots-import.test.ts` (D1 trong workerd), `e2e/backup-import.spec.ts` (hub, gate và `sync.js` thật trên máy). Còn lại: CPU trên production (T3.7) và file ZIP tải từ repo `docs-hub-backup` thật.

## M6 — Chuyển 8 trang

- [~] **T6.1** Nhập lịch sử deploy còn lưu trên Vercel thành commit theo ngày thật. #22
      Lưu ý: lịch sử chỉ còn trên Vercel ở P1 (12 bản cũ, 24/11–07/12/2026, kiểm lại ngày 10/12) và P3 (4 bản cũ, ngày 18/11/2026); P7, P8 có lịch sử trong Git, các trang khác chỉ có một bản. Bản cũ hơn 30 ngày có thể bị xoá dần → lấy trước 18/12/2026.
      Cách làm (D-46): `npm run vercel-history -w @docs-hub/migrate -- --page ../docs-hub-content/pages/<slug>` trên một nhánh của repo nội dung, merge bằng merge commit (không squash). Hub đọc nguồn và ngày deploy thẳng từ trailer của commit, không nạp `page_versions` (D-75).
      Xong khi: danh sách phiên bản mà GitHub trả về cho P1 và P3 trên `main` có đủ các bản cũ (12 và 1); trang không còn bản cũ trên Vercel có commit sao lưu bản đang chạy.
      Đã kiểm trên nhánh của PR #8 repo nội dung: API của GitHub trả về đủ 12 và 1 bản (trên `main` trước đó: 0 và 0). Còn lại: kiểm lại trên `main` sau khi merge.
- [~] **T6.2** Chuyển dữ liệu của app sang địa chỉ mới bằng file: đoạn mã chỉ đọc ở địa chỉ cũ, mục **Dữ liệu** ở trang mới (D-76). #63
      Công cụ và hướng dẫn cho P1, P5 ở PR #9 của repo nội dung; P3 có hướng dẫn xuất riêng, P7 có sẵn xuất và nhập. Còn lại: hub và gate production, rồi chủ chuyển dữ liệu thật.
      Lưu ý: P3 và P7 lưu dữ liệu cả qua API phía server (không chỉ trong trình duyệt); dùng kết quả T1.9.
      Xong khi: với mỗi app có dữ liệu, bạn xác nhận dữ liệu trên địa chỉ mới khớp trên từng thiết bị đang có dữ liệu.
- [ ] **T6.3** Kiểm tra tính năng từng trang trên địa chỉ mới: mục lục, In/PDF, nút sao chép, theo dõi tiến độ, service worker.
      Đã diễn tập trên máy dev (22/12/2026, gate thật, D1 local, Chromium): P2, P4, P5, P6 chạy đúng; P1 và P7 cần sửa service worker và manifest; P3 và P8 còn gọi API của địa chỉ cũ nên cần bạn chọn cách xử lý. Báo cáo nằm trong repo nội dung. Chưa kiểm: Cloudflare thật, iPhone.
      Xong khi: checklist P1–P8 trong `INVENTORY.md` đều ✓.
- [ ] **T6.4** Đặt mức truy cập cho từng trang.
      Xong khi: thử bằng trình duyệt ẩn danh: không mở được trang nội bộ; link chia sẻ cho khách hoạt động.
- [~] **T6.5** Repo app riêng (P7, P8): workflow build rồi đăng trang lên hub bằng token API (D-77, hướng dẫn `docs/APP-REPO.md`). #62
      Xong khi: push vào repo app thì trang cập nhật trên địa chỉ mới.
      Đã kiểm trên máy: `tools/cli/src/app-repo.test.ts` (luật an toàn của workflow; script của workflow chạy với hub giả và một ứng dụng nhỏ; commit cũ không đăng đè), `main.test.ts`, `routes/publish.test.ts`, `catalog/reconcile.test.ts`. Đã kiểm trên GitHub (22/12/2026, một nhánh tạm): gọi bằng mã commit thì bước đầu nhận đúng phiên bản, và từ chối đăng từ nhánh không phải mặc định. Còn lại: tag `cli-v1.0.0`, một lượt đăng trọn vẹn với hub thật (T2.9), rồi P7 và P8.
- [ ] **T6.6** Thay 8 địa chỉ cũ bằng trang chuyển hướng (cần bạn đồng ý).
      Xong khi: 8 địa chỉ cũ chuyển hướng tới địa chỉ mới; ghi vào `INVENTORY.md`.

## M7 — MCP cho trợ lý AI

- [~] **T7.1** MCP server stdio `tools/mcp`: `list_pages`, `search_pages`, `get_page`, `check_publish`, `publish_page`, `restore_version`, dùng token API. #50
      Xong khi: Claude Code gọi `publish_page` tạo được phiên bản mới của trang thử.
      Đã kiểm với hub giả (D-58, D-69): `tools/mcp/src/server.test.ts` chạy server thật qua stdio với cả hai kiểu giao thức (đăng, từ chối khi cờ sai, khôi phục), `protocol.test.ts`. Còn lại: gọi từ Claude Code vào hub thật (T2.9).

## Sau MVP

- Domain riêng (eu.org được duyệt hoặc domain khác), nếu kiểm chứng gắn được vào Pages branch.
- Passkey cho chủ sở hữu.
- Tự động cập nhật `gate-ref` khi phát hành gate mới.
