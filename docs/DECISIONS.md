# DECISIONS — docs-hub

> Chốt qua phỏng vấn ngày 03/12/2026. Phiên bản thư viện tra trên npm và docs chính thức cùng ngày.
> Thêm quyết định mới ở cuối file; khi đổi một quyết định, đánh dấu cái cũ là **Thay thế bởi D-xx**, không xoá.

## Sản phẩm

### D-01 · Loại sản phẩm: web app + PWA

- **Bối cảnh:** chủ sở hữu dùng nhiều trên điện thoại, cần mở trang trong ≤ 10 giây.
- **Lựa chọn:** web app responsive, cài được như PWA; giao diện tiếng Việt.
- **Lý do:** một codebase, không cần lên store, có biểu tượng trên màn hình chính.
- **Đã loại:** web app thường (phải mở qua bookmark); site tĩnh từ Git không có trang quản trị (khó thao tác trên điện thoại, khó làm đăng nhanh và đồng bộ dữ liệu); thêm app native (gấp đôi công sức).

### D-02 · Quy mô: công cụ cá nhân dùng thật

- **Bối cảnh:** một quản trị viên; khách và đồng nghiệp chỉ đọc một số trang.
- **Lựa chọn:** một tài khoản chủ sở hữu; người khác truy cập bằng mật khẩu hoặc link chia sẻ, không có tài khoản.
- **Lý do:** đúng nhu cầu, giảm hẳn độ phức tạp về auth và dữ liệu.
- **Đã loại:** MVP thử nghiệm; SaaS nhiều người dùng; dự án học tập.

### D-03 · Ưu tiên và ràng buộc chi phí

- **Bối cảnh:** một người bảo trì, ít thời gian; không có thẻ thanh toán hay PayPal.
- **Lựa chọn:** ưu tiên số 1 là dễ bảo trì; mọi dịch vụ phải dùng được ở mức 0đ mà không cần gắn phương thức thanh toán.
- **Lý do:** kiểm toán chi phí 03/12/2026 xác nhận khi không gắn thẻ, vượt hạn mức chỉ bị chặn, không bị tính tiền.
- **Đã loại:** ưu tiên ra mắt nhanh; ưu tiên chi phí thấp nhất bằng cách tự vận hành.

### D-04 · Phạm vi MVP

- **Lựa chọn:** F1–F10 trong PRD: danh mục và tìm kiếm, PWA, đăng trang, lịch sử phiên bản, phân quyền, đồng bộ dữ liệu app, đồng bộ hai chiều GitHub, CLI, chuyển 8 trang; MCP làm sau cùng.
- **Lý do:** mỗi nhóm gắn với một tiêu chí thành công.
- **Đã loại:** cắt đồng bộ dữ liệu khỏi MVP (vi phạm tiêu chí "không mất dữ liệu").

### D-05 · Cách đăng trang

- **Bối cảnh:** trang được tạo bằng Claude.ai, ChatGPT/Gemini (copy hoặc tải file) và Claude Code/Cursor/Codex (file trên máy).
- **Lựa chọn:** tải file/thư mục/.zip, dán HTML, `git push` vào repo nội dung, CLI; MCP sau cùng.
- **Lý do:** khớp mọi cách tạo trang hiện có; điện thoại dùng dán/tải, máy tính dùng push/CLI.

## Kiến trúc lõi

### D-06 · Mỗi trang một địa chỉ gốc riêng

- **Bối cảnh:** quét kỹ thuật 03/12/2026: 3 trang có service worker riêng, 5 trang lưu dữ liệu trong trình duyệt, một app Angular dùng `base href="/"`.
- **Lựa chọn:** mỗi trang có một origin riêng, phục vụ tại `/`.
- **Lý do:** service worker, localStorage, IndexedDB không đụng nhau và không đụng hub; trang chạy y như trên Vercel (N8).
- **Đã loại:** phục vụ theo đường dẫn `/p/<slug>/` (service worker tranh phạm vi, dữ liệu trộn lẫn, phải build lại Angular); iframe sandbox (mất localStorage).

### D-07 · GitHub là nguồn sự thật

- **Lựa chọn:** mã hub ở `docs-hub`; nội dung mọi trang ở `docs-hub-content` (`pages/<slug>/page.json` + `site/`); app cần build giữ repo riêng và commit bản build vào repo nội dung; sao lưu dữ liệu ở `docs-hub-backup`.
- **Lý do:** có sẵn lịch sử, diff, khôi phục; hub hỏng vẫn còn đủ dữ liệu; làm việc được bằng Claude Code trên máy.
- **Đã loại:** mỗi trang một repo (nhiều repo, tạo trang mới chậm); một monorepo gồm cả mã app (nặng dần); chỉ lưu phiên bản trong storage của hub.

### D-08 · Đồng bộ hai chiều qua một đường deploy

- **Lựa chọn:** hub commit qua API, người dùng push từ máy; cả hai cùng kích hoạt workflow `deploy-pages` và webhook về hub; cron 15 phút đối soát HEAD.
- **Lý do:** một nguồn sự thật, hai cửa vào, không có đường tắt bỏ qua Git.
- **Đã loại:** hub là gốc, GitHub chỉ là bản sao (sửa trên GitHub không vào hub); chỉ đi qua Git (không đăng được bằng điện thoại).

### D-09 · Một GitHub App `docs-hub-bot`

- **Lựa chọn:** một App cho commit, webhook và đăng nhập OAuth; quyền Contents RW, Metadata R, Actions R; cài vào `docs-hub-content`, `docs-hub-backup`.
- **Lý do:** token cài đặt ngắn hạn tự cấp, quyền tối thiểu đúng repo, không phải thay token định kỳ.
- **Đã loại:** fine-grained PAT (sống lâu, hết hạn phải thay tay, webhook cấu hình riêng).

### D-10 · Nhập lịch sử từ Vercel

- **Lựa chọn:** thử lấy file của các bản deploy còn lưu qua Vercel REST API (`/v6/deployments/{id}/files`), tạo commit theo ngày thật.
- **Lý do:** có lịch sử phiên bản ngay từ đầu.
- **Lưu ý:** gói Hobby chỉ giữ bản deploy dưới 30 ngày và 3 bản production gần nhất, nên phải sao lưu sớm (T1.3).

## Hạ tầng

### D-11 · Hosting: Cloudflare gói Free

- **Lựa chọn:** Workers + Pages + D1 trên một tài khoản Cloudflare chỉ dùng cho docs-hub.
- **Lý do:** 0đ; không cấm dùng cho công việc với khách; file tĩnh miễn phí không giới hạn.
- **Đã loại:** Vercel Hobby (chỉ cho dùng cá nhân/phi thương mại, Blob 1 GB và 2.000 thao tác/tháng, nội dung mặc định được dùng huấn luyện AI); VPS tự host (tự vá, tự sao lưu); Supabase Free (tự dừng sau 7 ngày, không sao lưu).
- **Không dùng:** R2, Zero Trust/Access, Workers Paid (đều cần thẻ).

### D-12 · Trang ở Cloudflare Pages (branch alias), hub ở workers.dev — **thay thế phương án 2 domain eu.org**

- **Bối cảnh:** không có domain; eu.org duyệt thủ công, nhiều báo cáo 2025–2026 chờ từ 18 tháng tới 3 năm; Workers Custom Domains không hỗ trợ wildcard.
- **Lựa chọn:** mỗi trang là một branch của một Pages project: `<slug>.<pages-project>.pages.dev`; hub ở `docs-hub.<acct>.workers.dev`.
- **Lý do:** chạy được ngay, 0đ; `pages.dev` và `workers.dev` là hai mục riêng trong Public Suffix List, nên hub và trang là hai site khác nhau; Pages phục vụ file tĩnh miễn phí; middleware Pages Functions chạy trước cả file tĩnh.
- **Đánh đổi:** Cloudflare khuyên dự án mới dùng Workers (Pages vẫn được hỗ trợ, docs không cấm dùng branch cho production); URL dài; mỗi lần đăng mất ~1–2 phút deploy; bản deploy cũ tự xoá sau 30 ngày.
- **Đã loại:** chờ eu.org; `.id.vn` (chỉ cho người 18–23 tuổi, chưa xác nhận trỏ được nameserver về Cloudflare); domain miễn phí DigitalPlat (đuôi hay bị lạm dụng, chi phí chưa rõ); mỗi trang một Worker trên workers.dev (tối đa ~95 trang, cùng site với hub); mua domain (tốn tiền).
- **Sau này:** có thể nộp eu.org song song; gắn domain riêng cần kiểm chứng lại lúc đó.

### D-13 · Không dùng KV; file trang là file tĩnh của Pages

- **Lựa chọn:** file được phục vụ từ bản deploy Pages; snapshot dữ liệu app lưu trong D1 (chunk ≤ 1,9 MB).
- **Lý do:** KV gói Free chỉ cho 1.000 lần ghi/ngày, không đủ cho đồng bộ; file tĩnh của Pages không tốn CPU Worker.
- **Đã loại:** KV + GitHub dự phòng (phương án trước khi đổi sang Pages); phục vụ thẳng từ GitHub API (chậm, phụ thuộc GitHub lúc xem).

### D-14 · Giới hạn 10 ms CPU

- **Lựa chọn:** giải nén zip, định dạng HTML, diff làm trên trình duyệt; chèn script lúc deploy; Worker chỉ chuyển tiếp luồng; cron chia việc nhỏ.
- **Lý do:** gói Free giới hạn 10 ms CPU mỗi request; Workers Paid cần thẻ.

### D-15 · Repo mã công khai

- **Bối cảnh:** GitHub Free không có branch protection, required checks, environments, secret scanning, CodeQL cho repo private; phút Actions của repo private dùng chung 12 USD/tháng với 24 repo khác.
- **Lựa chọn:** `docs-hub` public; `docs-hub-content`, `docs-hub-backup`, repo app vẫn private.
- **Lý do:** mở các tính năng bảo vệ trên mà không tốn tiền; CI không giới hạn phút.
- **Hệ quả:** docs và mã không chứa tên khách, địa chỉ trang cũ, IP, dữ liệu cá nhân; danh sách trang thật nằm ở `docs-hub-content/INVENTORY.md`.
- **Đã loại:** repo private (luật "không push main" chỉ thực thi được phía Claude Code; PR CI đỏ vẫn merge được).

## Công nghệ

### D-16 · Framework: Hono + React SPA trên Workers

- **Lựa chọn:** Hono 4.13.23 (API) + React 19.3.1 SPA build bằng Vite 8.4.1, phục vụ qua Workers Static Assets; `@cloudflare/vite-plugin` 1.70.2, Wrangler 4.170.0.
- **Lý do:** mẫu chính thức của Cloudflare, một Worker, không SSR; ít khái niệm nhất.
- **Đã loại:** React Router v8 SSR (xung đột phiên bản với Wrangler); TanStack Start (mới ổn định 10/2026); Next.js (chỉ chạy trên Workers qua adapter beta); Vite plugin v2 và CLI `cf` (còn RC).

### D-17 · Phía client

- **Lựa chọn:** TanStack Router 1.170 (+ router-plugin), TanStack Query 5.108, Hono RPC client, zod 4.6.
- **Lý do:** bộ lọc lưu trên URL có kiểu chặt; cache và mutation sẵn có; kiểu dữ liệu dùng chung với API.

### D-18 · Database: D1 + Drizzle

- **Lựa chọn:** D1 `docs-hub-db` (location hint `apac`, không đổi được sau khi tạo); drizzle-orm 0.45.4 + drizzle-kit 0.31.11 ghim chính xác; migration SQL tạo bằng `drizzle-kit generate`, áp bằng `wrangler d1 migrations apply`.
- **Lý do:** có sẵn trong gói Free (5 GB); Drizzle nhẹ (~75 KB); migration là file SQL dễ review.
- **Đã loại:** Drizzle 1.0 (còn RC, rc.5 và rc.6 vẫn có thay đổi phá vỡ); Prisma (~3,5 MB bundle, Prisma 8 chưa hỗ trợ D1); Neon (thêm nhà cung cấp, quota CU-giờ); SQL thuần.
- **Không làm:** chạy `drizzle-kit migrate` lên cùng DB (hai bảng lịch sử migration khác nhau).

### D-19 · Đăng nhập: Better Auth + GitHub

- **Bối cảnh:** không dùng được Cloudflare Access (cần thẻ).
- **Lựa chọn:** better-auth 1.7.29, provider GitHub dùng client ID/secret của GitHub App; chỉ chấp nhận `OWNER_GITHUB_ID`; phiên lưu trong D1; khởi tạo ở module scope; bật `nodejs_compat`.
- **Lý do:** thư viện đang được bảo trì tích cực; không phải tự viết OAuth/phiên; không băm mật khẩu nên không vượt CPU.
- **Đã loại:** Hono OAuth + phiên tự viết; passkey là chính; Arctic và @oslojs/crypto (ngừng hỗ trợ từ 07/2026); Auth.js; Clerk.

### D-20 · Phân quyền trang

- **Lựa chọn:** 4 mức `private | password | link | public`, mặc định `private`, lưu trong D1 (không vào Git). Middleware gate kiểm tra trước mọi file; cookie `__Host-dh` ký HMAC theo từng origin; vé từ hub sống 60 s, dùng một lần; mật khẩu do hub sinh (~60 bit), băm PBKDF2-SHA256 + pepper; giới hạn thử; link chia sẻ chỉ lưu hash; fail closed.
- **Lý do:** đúng nhu cầu "phân quyền hoặc nhập đúng mật khẩu"; mật khẩu ngẫu nhiên mạnh cho phép số vòng băm thấp vừa 10 ms CPU.
- **Đã loại:** mã hoá đầu-cuối kiểu StatiCrypt (link chứa khoá vĩnh viễn, không thu hồi được); lưu trong nước (cần tự host).

### D-21 · Đồng bộ dữ liệu ứng dụng

- **Lựa chọn:** script `/__hub/sync.js` chèn lúc deploy (khi `sync: true`); ghi nhận localStorage + IndexedDB; snapshot đẩy về gate; khôi phục bằng cách ghi đè rồi tải lại trang một lần; xung đột thì bản mới nhất thắng, bản thua giữ trong lịch sử, có thông báo; chỉ đồng bộ cho phiên chủ sở hữu.
- **Lý do:** không phải sửa ứng dụng (N8); hoạt động cả với IndexedDB (bất đồng bộ).
- **Đã loại:** chỉ sao lưu thủ công; sửa từng app gọi API của hub; chèn snapshot vào HTML lúc phục vụ (tốn CPU, không hợp IndexedDB).

### D-22 · Sao lưu

- **Lựa chọn:** D1 Time Travel 7 ngày; 30 snapshot gần nhất mỗi trang; cron của hub commit snapshot mới vào `docs-hub-backup` qua GitHub App; xuất thủ công từ hub hoặc CLI.
- **Lý do:** điều khoản GitHub Actions coi việc dùng Actions để sao lưu là vùng xám; cron Worker không tốn phút Actions.

### D-23 · Tìm kiếm, so sánh, giải nén

- **Lựa chọn:** MiniSearch 7.2.0 (thay thế bởi D-49: chỉ dùng `viFold`) với `viFold` (NFD, bỏ dấu, đ→d, chữ thường) trên trình duyệt; diff 9.0.0 + diff2html 3.5.0 (theo dòng); fflate 0.8.3 trên trình duyệt.
- **Lý do:** vài trăm mục chỉ cần tìm phía client; diff nhẹ (~20 KB) chạy tốt trên điện thoại; tránh giới hạn CPU.
- **Đã loại:** Orama (tokenizer làm vỡ từ tiếng Việt); Monaco diff (không hỗ trợ mobile, > 1 MB); giải nén trong Worker.

### D-24 · UI

- **Lựa chọn:** Tailwind CSS 4.3.5 + shadcn/ui (CLI 4.23.1, nền Base UI 1.9.0, style **Maia**, màu nền neutral); font Be Vietnam Pro (@fontsource 5.3.0); icon lucide-react; sáng/tối theo hệ thống.
- **Lý do:** component nằm trong code nên sửa được; style Maia thoáng, hợp cảm ứng; font hiển thị tốt tiếng Việt.
- **Lưu ý:** style và màu nền không đổi được sau khi `shadcn init`; khởi tạo với `-b base`. Tailwind 4 cần Safari 16.4+/Chrome 111+.
- **Đã loại:** Tailwind thuần; Mantine.

### D-25 · PWA

- **Lựa chọn:** vite-plugin-pwa 2.0.0, chế độ `injectManifest` với `sw.ts` tự viết; chỉ cho hub.
- **Lý do:** plugin đang ở chế độ chỉ bảo trì; giữ logic service worker trong code của mình để dễ đổi plugin.

## Chất lượng

### D-26 · Test

- **Lựa chọn:** Vitest 5.1.2 + @cloudflare/vitest-plugin 1.10.2 (chạy trong workerd với D1 local) cho unit/integration; @playwright/test 1.65.2 cho e2e với khung iPhone và Pixel.
- **Không dùng:** @cloudflare/vitest-pool-workers (đã ngừng, chỉ hỗ trợ Vitest ≤ 4.1).
- **Đã loại:** chỉ Vitest; thêm so ảnh chụp màn hình.

### D-27 · Môi trường

- **Lựa chọn:** local (Miniflare) + production. Không có staging.
- **Lý do:** staging cần thêm một bộ Pages/D1 và cấu hình gấp đôi; CI + e2e local đủ cho một người.

### D-28 · CI/CD

- **Lựa chọn:** GitHub Actions. Repo mã: CI mỗi PR; `main` được bảo vệ (bắt buộc PR, CI xanh, cấm force push); merge vào `main` thì deploy hub (environment `production`; ghi bookmark Time Travel trước khi migrate). Repo nội dung: `deploy-pages` trên `ubuntu-slim`.
- **Lý do:** chủ sở hữu bấm merge chính là duyệt deploy; Claude không bao giờ tự merge hay deploy.
- **Đã loại:** deploy thủ công; thêm staging.

### D-29 · Quy ước Git và theo dõi task

- **Lựa chọn:** trunk-based; nhánh `feat|fix|chore/<issue>-<tên>`; Conventional Commits tiếng Anh; PR squash có `Closes #n`; mỗi task trong PLAN có một issue GitHub; trạng thái bằng nhãn `status:todo`, `status:doing`, `status:review`, `status:blocked`.
- **Đã loại:** thêm GitHub Project board; chỉ theo dõi trong PLAN.md.

### D-30 · Mặc định kỹ thuật

| Hạng mục          | Lựa chọn                                                                                               | Lý do                                                                                                            |
| ----------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| Ngôn ngữ          | TypeScript 7.0.2, `strict` + `noUncheckedIndexedAccess` + `verbatimModuleSyntax`; không dùng `baseUrl` | Mặc định mới của Vite, nhanh hơn 8–12 lần; nếu công cụ nào chưa tương thích thì lùi về `@typescript/typescript6` |
| Lint/format       | Biome 2.6.9                                                                                            | Một công cụ, không phụ thuộc phiên bản TS                                                                        |
| Package manager   | npm 10 workspaces                                                                                      | Có sẵn trên máy                                                                                                  |
| Node              | Khuyên nâng lên 24 LTS; `engines` ≥ 22.22                                                              | Node 22 hết hỗ trợ 30/04/2027; Node 24 tương thích các dự án Angular hiện có                                     |
| Git hooks         | lefthook 2.2.4 (Biome cho file staged, kiểm tra commit message)                                        | Một binary, chạy tốt trên Windows                                                                                |
| Cập nhật thư viện | Dependabot hằng tuần, gom nhóm                                                                         | Better Auth và Wrangler ra bản vá thường xuyên                                                                   |
| Giám sát          | Workers Logs (gói Free, giữ 7 ngày)                                                                    | Đủ cho một người dùng                                                                                            |

## Cách làm việc với AI

### D-31 · Ngôn ngữ

- **Lựa chọn:** docs tiếng Việt; AGENTS.md, CLAUDE.md, rules, skills, subagent, commit tiếng Anh; Claude trả lời chủ sở hữu bằng tiếng Việt; UI tiếng Việt.

### D-32 · Dùng chung với Cursor/Codex

- **Lựa chọn:** AGENTS.md chứa quy ước chung; CLAUDE.md bắt đầu bằng `@AGENTS.md` rồi thêm phần riêng cho Claude.
- **Lý do:** theo docs Claude Code: khi có CLAUDE.md thì AGENTS.md không tự được đọc; import không gây đọc trùng. Trên Windows không dùng symlink.

### D-33 · Mức tự chủ của Claude

- **Tự làm:** commit khi verify xanh; migration trên DB local; push nhánh feature và mở PR nháp; tạo issue và cập nhật nhãn trạng thái.
- **Luôn hỏi:** push vào `main`, deploy, migration DB thật, xoá dữ liệu, đổi secret, cài package mới.

### D-34 · MCP

- **Lựa chọn:** Context7 (free 1.000 lượt/tháng); Playwright MCP 0.0.86 (local); Cloudflare API MCP `https://mcp.cloudflare.com/mcp` (OAuth, đã có công cụ tra docs); GitHub dùng `gh` CLI.
- **Đã loại:** Cloudflare Docs MCP riêng (trùng chức năng); GitHub MCP (tốn ngữ cảnh hơn `gh`).

### D-35 · Không dùng tính năng cần usage credits

- **Bối cảnh:** Claude Code chạy trên gói Claude trả phí sẵn có; usage credits cần thẻ.
- **Lựa chọn:** không cấu hình Fable, model `[1m]`, fast mode; subagent dùng `sonnet`, `haiku` hoặc `inherit`. Hết hạn mức thì chờ reset.

### D-36 · Hooks, subagents, skills

- **Hooks:** format file vừa sửa; chặn lệnh nguy hiểm + bảo vệ file (match cả Bash và PowerShell); Stop chạy lint + typecheck khi có thay đổi (kiểm tra `stop_hook_active`); SessionStart in nhánh, file đang đổi, task đang làm; thông báo Windows. Script viết bằng Node.
- **Subagents:** code-reviewer (có bộ nhớ), security-auditor, ui-reviewer, debugger, planner.
- **Skills:** `verify` (cố ý thay `/verify` có sẵn), `new-feature`, `fix-bug`, `db-migration`.

## Khung dự án (04/12/2026)

### D-37 · Chi tiết khi dựng khung

- **Khởi tạo:** hub tạo bằng `create-cloudflare@2.75.3 --framework=react --platform=workers` (create-vite 9.4: Vite 8.4.1, React 19.3.1, TypeScript 7.0.2) + `@cloudflare/vite-plugin` 1.72.0 + Wrangler 4.171.0 (bản ổn định mới nhất lúc cài, mới hơn số liệu nghiên cứu). Giữ bố cục của template: `apps/hub/src` (SPA) và `apps/hub/worker` (Hono).
- **shadcn:** `shadcn init -t vite -b base -p maia` → `components.json` style `base-maia`, màu nền `neutral`. Preset tự thêm font Figtree và icon hugeicons; đã gỡ để giữ Be Vietnam Pro và lucide (D-24). Giữ package `cn` (của shadcn, thay clsx + tailwind-merge) và `shadcn` (cung cấp `shadcn/tailwind.css`).
- **Biome:** dùng `linter.rules.preset = "recommended"`. Lệnh `biome migrate` của 2.6.9 đổi nhầm thành `"none"` (tắt hết luật), đã sửa tay. Biome **không** format Markdown (`!**/*.md`): formatter Markdown của 2.6.9 phá frontmatter YAML của rules/skills/agents (chèn dòng trống, bỏ thụt lề).
- **File sinh tự động:** `worker-configuration.d.ts` không commit, sinh bằng `wrangler types` trong `npm run typecheck`; `routeTree.gen.ts` được commit để typecheck không phụ thuộc bước build.
- **npm audit:** ép `ws` ≥ 8.23.1 qua `overrides` (lỗ hổng mức cao trong miniflare). Chấp nhận 8 lỗ hổng mức trung bình chỉ nằm trong công cụ dev/build (esbuild cũ trong drizzle-kit 0.31; glob/minimatch trong workbox của vite-plugin-pwa) vì bản sửa là hạ cấp phá vỡ; Dependabot theo dõi.
- **e2e:** Playwright chạy Chromium với khung Pixel 7 và iPhone 15 (giả lập trên Chromium); WebKit thêm vào CI sau nếu cần độ chính xác Safari.
- **Git hooks:** lefthook (`pre-commit`: Biome trên file staged; `commit-msg`: `scripts/check-commit-msg.mjs`), cài tự động qua script `prepare`.

### D-38 · Cấu hình Claude Code

- **Shell:** tắt PowerShell tool cho dự án (`CLAUDE_CODE_USE_POWERSHELL_TOOL=0` trong `.claude/settings.json`) để mọi lệnh chạy qua Git Bash, giống CI và README; permission rule và hook chỉ cần một loại cú pháp. Hook guard vẫn bắt cả `Bash|PowerShell` phòng khi bật lại.
- **Hook:** viết bằng Node (`.claude/hooks/*.mjs`), gọi ở exec form `"command": "node", "args": ["${CLAUDE_PROJECT_DIR}/…"]` (không qua shell, không lỗi quoting trên Windows); chuẩn hoá đường dẫn `\` → `/`. Stop hook bỏ qua khi `stop_hook_active` và nhớ kết quả theo dấu vân tay nội dung file (`.claude/.cache/`).
- **Permissions:** rule ask/deny được xét trước allow, nên không đặt ask rộng cho `git push`; chỉ ask khi push liên quan `main`. Guard hook là lớp chính xác (chặn `rm -rf` trừ thư mục sinh tự động, force push, `reset --hard`, đọc `.env`/`.dev.vars`, sửa lockfile, `.git/`; hỏi trước khi deploy hoặc thao tác `--remote`).
- **Subagent:** memory `local` (`.claude/agent-memory-local/`, gitignore) vì repo công khai. Agent chỉ đọc (code-reviewer, security-auditor, ui-reviewer, planner) dùng hook `agent-readonly.mjs`: lệnh shell trong danh sách đọc/kiểm tra, chỉ ghi vào memory của chính mình. Model: code-reviewer và ui-reviewer `sonnet`, còn lại `inherit`.
- **MCP:** `@playwright/mcp` ghim 0.0.86 với `--isolated`; nâng phiên bản thủ công. Context7 đọc `${CONTEXT7_API_KEY}` từ biến môi trường của người dùng (Claude Code không đọc `.env`).
- **Cá nhân:** `CLAUDE.local.md` và `.claude/settings.local.json` (`"language": "Vietnamese"`) không commit.

### D-39 · Repo GitHub và CI (T0.4, 04/12/2026)

- **Repo:** `docs-hub` public; chỉ cho squash merge, tự xoá nhánh sau merge. Ruleset `protect-main` cho nhánh mặc định: cấm xoá, cấm force push, lịch sử tuyến tính, bắt buộc PR (0 người duyệt, vì tác giả không tự duyệt được PR của mình; chủ sở hữu merge là duyệt), bắt buộc 2 check `verify` và `e2e`. Đã thử push thẳng vào `main`: bị GitHub từ chối.
- **Bảo mật:** secret scanning + push protection, Dependabot alerts + security updates, CodeQL default setup.
- **CI:** Action ghim theo commit SHA (Dependabot cập nhật); `permissions: contents: read`; lượt chạy PR cũ bị huỷ khi có push mới, lượt chạy trên `main` không bị huỷ; trace Playwright chỉ lưu khi lỗi, giữ 3 ngày. CI chạy Node 24 (bản khuyên dùng); mốc dưới `engines` ≥ 22.22 chỉ được kiểm trên máy chủ sở hữu, chấp nhận vì công cụ đều hỗ trợ cả hai.
- **Hook có test:** `.claude/hooks/hooks.test.mjs` (project Vitest `claude-hooks`) chạy hook như Claude Code (JSON qua stdin) để mọi thay đổi luật chặn được kiểm trong CI.

### D-40 · Sao lưu bản đang chạy của 8 trang (T1.3, 07/12/2026)

- **Bối cảnh:** bắt đầu khi chưa có `VERCEL_TOKEN`; phần đối chiếu qua Vercel API làm sau, cùng ngày. Vercel Hobby luôn giữ bản deploy đang gắn domain production; chỉ lịch sử cũ hơn 30 ngày bị xoá dần (đính chính so với PRD bản đầu).
- **Lựa chọn:** tải trực tiếp bản đang chạy bằng `tools/migrate` (không thêm thư viện; Node chạy thẳng TypeScript): theo mọi tham chiếu cùng nguồn trong HTML, CSS, JS, manifest, service worker và `ngsw.json`; ghi `snapshot.json` (mã băm từng file). Kiểm tra bằng server tĩnh cục bộ + so chữ hiển thị, request lỗi và ảnh chụp trên khung iPhone/desktop.
- **Đối chiếu Vercel API (`vercel-check`):** bản tải lên bằng CLI hoặc kéo thả có file tree qua API, và `uid` của mỗi file là SHA-1 nội dung → so được từng byte với `site/`. File được phục vụ nhưng không trang nào liên kết tới thì tải bổ sung bằng `snapshot --extra`; file không được phục vụ (cấu hình build, mã nguồn function) lưu vào `pages/<slug>/vercel/`; kết quả ghi `deployment.json`. Bản deploy từ Git không có file tree qua API: `vercel-check` chỉ ghi repo, commit và cấu hình build; việc đối chiếu làm thủ công một lần, bằng mã băm git blob của repo tại commit đang chạy, cộng bảng băm `ngsw.json` và build log với app Angular.
- **Lý do:** bản đang chạy là thứ người dùng nhận; SHA-1 trong file tree xác nhận từng byte độc lập với cách công cụ lần theo liên kết, nên tìm ra cả file không trang nào liên kết tới.
- **An toàn:** công cụ từ chối ghi vào repo `docs-hub` (public) và mọi bản checkout của nó ở mọi nhánh (kể cả nhánh chưa có công cụ này, như `main`), dù đường dẫn viết kiểu nào (tên ngắn 8.3, `\\?\`, UNC, liên kết); `.gitignore` chặn thêm `/pages/`. `snapshot` chỉ theo chuyển hướng trong cùng nguồn, từng bước một, và không bao giờ theo vào `/api` (file đó được ghi là thiếu, kèm lý do). Khi `compare` mở trang (cả bản đang chạy lẫn bản sao lưu), trang chỉ được gửi request GET/HEAD ngoài `/api`, kiểm tra ở cả từng bước chuyển hướng; mọi request khác tới bất kỳ nguồn nào, mọi request tới `/api`, WebSocket và worker (Playwright không chặn được request chạy bên trong worker) đều bị chặn và liệt kê trong báo cáo, để việc mở trang không ghi đè được dữ liệu phía server (P7 tự đồng bộ khi mở). Chặn theo phương thức vì chỉ chặn `/api` cùng nguồn là chưa đủ: rewrite, alias khác, chuyển hướng và lời gọi từ nguồn khác đều tới được cùng kho, và khi đã có route thì Playwright tự trả lời preflight CORS thay server. `vercel-check` chỉ gửi token tới api.vercel.com, không theo chuyển hướng, không in token hay tên file. Token Vercel đọc được cả biến môi trường của dự án (gồm khoá kho Redis): đặt hạn ngắn, thu hồi sau T6.1.
- **Slug:** giữ tên dự án Vercel cũ (bỏ hậu tố); trang P4 đổi tên vì slug là tên máy chủ công khai, không được chứa tên khách.
- **Repo nội dung:** thư mục `pages/*/site/` và `pages/*/vercel/` đánh dấu `-text` trong `.gitattributes` để lưu nguyên byte (git từng đổi CRLF→LF làm lệch mã băm service worker/SRI). Bản sao lưu giữ mọi file của bản deploy, kể cả bản HTML trùng nội dung dưới tên khác; việc lọc file làm khi đăng lên địa chỉ mới (T6.3).
- **Phát hiện:** hai trang (P3, P7) có API phía server trên Vercel ghi dữ liệu vào kho Redis bên ngoài; bản tĩnh không chép được phần này → task T1.9 (xuất dữ liệu) trước khi gỡ trang cũ. Lịch sử chỉ còn trên Vercel ở P1 và P3 (deploy bằng CLI) → ghi hạn vào T6.1.
- **Đã loại:** đợi token (chậm, trong khi bản tĩnh đã đủ để kiểm tra); dùng thư viện HTML parser (thêm phụ thuộc cho công cụ dùng một lần); tải mọi file qua API thay vì từ trang đang chạy (byte trang đang chạy trả về mới là thứ người dùng nhận; API chỉ dùng cho file không được phục vụ).

## Hub: dữ liệu (09/12/2026)

### D-41 · Quy ước schema D1 v1 (T2.1, 09/12/2026)

- **Bối cảnh:** T2.1 tạo 16 bảng của ARCHITECTURE §5 và migration đầu tiên. D1 luôn bật kiểm tra khoá ngoại; khi drizzle-kit dựng lại một bảng (đổi cột), `PRAGMA foreign_keys=OFF` không có tác dụng trong migration D1, nên xoá bảng cha sẽ kích hoạt `ON DELETE CASCADE`. Snapshot dữ liệu app được tải lên thành nhiều chunk qua nhiều request (T5.1), và khi xung đột thì bản có `createdAt` (giờ máy khách) mới hơn thắng.
- **Lựa chọn:**
  - Cột SQL `snake_case`, khoá Drizzle `camelCase` (Better Auth đọc tên khoá); package `@docs-hub/db` xuất bảng, enum, `createDb` và các toán tử truy vấn (`and`, `eq`, `gt`, `or`, `isNull`…), import tương đối có đuôi `.ts`.
  - Thời điểm lưu INTEGER mili giây (`timestamp_ms`), mặc định `cast(unixepoch('subsecond') * 1000 as integer)` như Better Auth sinh cho SQLite; `verified_at` giữ dạng `YYYY-MM-DD`.
  - Giá trị liệt kê chỉ khai báo trong TypeScript (`as const`) và kiểm bằng zod ở biên, không có CHECK trong SQL; `deploy_status` là `pending` | `live` | `failed`.
  - Không khoá ngoại giữa các bảng nghiệp vụ (nối bằng `slug`); chỉ giữ khoá ngoại `session`/`account` → `user` của Better Auth. Unique: `page_versions(slug, commit_sha)`, `share_links.token_hash`, `api_tokens.token_hash`, `sync_snapshots(slug, upload_id)` cùng các chỉ mục của Better Auth.
  - Chỉ mục cho các truy vấn đã biết, thêm ngay trong 0000 để khỏi dựng lại bảng: `access_log(at)` (xoá sau 180 ngày), `access_log(slug, at)`, `sync_snapshots(slug, completed_at)` (bản mới nhất, giữ 30 bản), `share_links(slug)`.
  - `page_versions.id` và `sync_snapshots.id` dùng AUTOINCREMENT: id đã xoá không bao giờ được cấp lại, nên `pages.current_version_id`, `base_version` hay chunk sót lại không trỏ nhầm sang hàng mới. Các `id` khác là rowid thường.
  - `kv_cache.expires_at` cho phép NULL = không hết hạn (con trỏ cron); đọc bằng `expires_at IS NULL OR expires_at > now`.
  - `sync_snapshots` có sẵn `upload_id`, `received_at`, `completed_at` và lưu `created_at` của máy khách; id dạng số. Bản chưa có `completed_at` không được coi là bản mới nhất. Thêm ngay trong migration 0000 để T5.2 không cần migration thứ hai.
  - Binding `DB`, `database_name` `docs-hub-db`, `database_id` tạm toàn số 0 cho tới T1.7; `npm run db:migrate:local` áp migration vào Miniflare, test Worker tự áp migration vào D1 riêng (thư mục helper chung `apps/hub/worker/test/`).
- **Quy tắc cho các task sau** (vì không có khoá ngoại, ràng buộc nằm ở mã):
  - **Xoá trang (T2.4):** trong cùng một `db.batch`, đặt `page_access` về `private` và tăng `cred_version` (giữ hàng, không xoá, để `cred_version` chỉ tăng), đặt `revoked_at` cho mọi `share_links` của slug, xoá `sync_snapshots` cùng `sync_chunks` của slug. Nhờ vậy trang mới dùng lại slug cũ không thừa hưởng quyền, link hay cookie cũ. Test: slug dùng lại sau khi xoá → `private`, link và cookie cũ bị từ chối.
  - **Gate (T3.2):** không có hàng `page_access` nghĩa là `private` (fail closed). `access_log.path` chỉ lưu pathname, không lưu query (`?k=` chứa token chia sẻ); `ip_hash` là HMAC-SHA256 với khoá bí mật, không phải SHA-256 trần (IPv4 dò ngược được).
  - **Đăng nhập (T2.2):** Better Auth mặc định lưu token OAuth GitHub dạng rõ trong `account`, mà D1 dùng chung với gate (không có `BETTER_AUTH_SECRET`). Bật `account.encryptOAuthTokens` hoặc không lưu token (hub commit bằng token cài đặt App, đăng nhập chỉ cần GitHub user id), kèm test token trong DB không phải giá trị gốc.
  - **Snapshot (T5.2):** mọi truy vấn theo `upload_id` phải lọc thêm `slug` lấy từ cookie; xoá snapshot thì xoá chunk của nó trong cùng `db.batch`.
- **Lý do:** xoá một dòng danh mục hay dựng lại bảng không được làm mất snapshot, lịch sử phiên bản hay nhật ký truy cập; thêm giá trị liệt kê mới không cần dựng lại bảng; số nguyên mili giây so sánh nhanh và khớp `Date` của Better Auth. Nếu sau này dựng lại bảng `user`, phiên và tài khoản liên kết bị xoá: chỉ cần đăng nhập lại, không mất nội dung.
- **Đã loại:** khoá ngoại + CASCADE giữa bảng nghiệp vụ (xoá trang sẽ xoá snapshot và nhật ký); CHECK constraint (mỗi giá trị mới phải dựng lại bảng); thời điểm dạng chuỗi ISO; `casing: 'snake_case'` của Drizzle (mọi client phải nhớ bật); `expires_at` NOT NULL với hạn rất xa cho con trỏ cron; để cột theo dõi tải lên cho một migration sau ở T5.2.

### D-42 · prepare-site: luật cho `site/` và cách chèn `sync.js` (T3.1)

- **Bối cảnh:** đọc mã nguồn wrangler 4.171.0: nếu thư mục deploy có `_worker.js` thì nó thay toàn bộ `functions/` của gate; `_routes.json` của trang được dùng thay bản tự sinh, nên có thể loại đường dẫn khỏi middleware; Pages áp `_redirects` trước khi tìm file, nên một luật có thể che `/__hub/page.json`; thư mục `functions/` ở gốc bị bỏ qua lặng lẽ khi tải lên; bộ duyệt file của wrangler đi theo symlink (có thể tải file ngoài `site/`); Pages chỉ trả `/index.html` cho đường dẫn lạ khi không có `404.html` nào trên đường dẫn. Chèn script vào HTML làm sai bảng mã băm trong `ngsw.json` của service worker Angular. Wrangler chỉ đọc `functions/` ở thư mục đang đứng.
- **Lựa chọn:**
  - `prepare-site` (`apps/gate/src/build`, TypeScript chạy thẳng bằng Node ≥ 22.18, mỗi lần một trang) kiểm tra hết trước khi ghi: `page.json` bằng `PageMetaSchema` (bỏ BOM UTF-8 ở đầu, bộ kiểm tra của repo nội dung làm giống vậy), slug, commit SHA 40 ký tự, thư mục đầu ra trống và không chồng lên `site/`.
  - Luật `site/`: ở gốc cấm `__hub`, `_worker.js`, `_routes.json`, `_redirects`, `functions` (không phân biệt hoa thường, vẫn cho `_headers`); cấm symlink/junction và file đặc biệt; cấm file bí mật thường gặp ở mọi cấp (biến môi trường `.env*`, `.npmrc`, `.netrc`, `.pgpass`, `.git-credentials`, `.dev.vars`, khoá SSH `id_rsa`…, vì wrangler tải cả dotfile lên); tên có `\`, ký tự điều khiển hoặc kết thúc bằng dấu chấm/khoảng trắng; `entry` phải tồn tại (đúng hoa thường); `spa: true` cần `entry` = `index.html` và không có `404.html` ở gốc; `sync: true` bị từ chối khi `site/` có `ngsw.json` ở bất kỳ cấp nào. Danh sách tên dành riêng ở `packages/shared/src/site.ts` để bộ kiểm tra của repo nội dung (T1.4) làm theo.
  - `sync: true` mà không có `--sync-script` (bản build của T5.1, `apps/gate/dist/client/sync.js`) thì dừng với lỗi rõ ràng (fail closed), không bao giờ deploy thiếu script.
  - Chèn `<script src="/__hub/sync.js"></script>` theo byte, ngay sau `<head …>`; không có `<head>` thì sau BOM, doctype, chú thích, `<?…>` và `<html …>`. Không giải mã, mọi byte khác giữ nguyên (D-40), chèn hai lần cho kết quả như một lần, từ chối file UTF-16/UTF-32.
  - Đầu ra: copy nguyên `site/`, `/__hub/page.json` = `{ slug, commit }`, `/__hub/sync.js` khi `sync: true`, `404.html` tiếng Việt khi `spa: false` và trang chưa có. Workflow chạy `wrangler pages deploy` trong `apps/gate`.
- **Lý do:** mọi thứ có thể vượt qua hoặc làm rối gate bị chặn ngay lúc build (D-20); kiểm tra ở một chỗ dùng chung cho cả hub và `git push` (D-07/D-08); sửa HTML một lần lúc deploy, không tốn CPU lúc phục vụ (D-14); không thêm thư viện.
- **Đã loại:** thư viện phân tích HTML (thêm dependency, có thể đổi byte); HTMLRewriter lúc phục vụ (D-14, CPU); copy `functions/` vào thư mục deploy (import theo tên package hỏng khi ra ngoài monorepo); cho phép `_redirects`; vẫn deploy trang `sync: true` khi chưa có `sync.js` (dữ liệu âm thầm không được đồng bộ); cấm `_headers` (trang cần nó cho cache file tĩnh, gate đặt đè header của mình ở T3.2).

## Dữ liệu trang (09/12/2026)

### D-43 · Kiểm tra `page.json` trong repo nội dung (T1.4, 09/12/2026)

- **Bối cảnh:** repo nội dung cần một lệnh kiểm tra `pages/<slug>/` trước khi commit. `PageMetaSchema` (zod) nằm ở repo `docs-hub`; JSON Schema xuất ra từ đó không mang được `.trim()` và `.refine()`. Lúc deploy (T3.6) workflow vẫn phải `npm ci` trong `docs-hub` (zod qua `@docs-hub/shared`, wrangler, vite cho `sync.js`) và `prepare-site` kiểm tra lại `page.json` bằng `PageMetaSchema`.
- **Lựa chọn:**
  - Script Node không thư viện phụ thuộc trong repo nội dung (`scripts/validate-pages.mjs`, `npm run validate`), test bằng `node:test` (`npm test`). Đây là ngoại lệ của D-26, chỉ áp dụng cho repo nội dung; mã `docs-hub` vẫn dùng Vitest.
  - Phần cấu trúc đọc từ `schema/page.schema.json`; script chỉ hiểu đúng các từ khoá zod đang xuất và dừng với lỗi rõ ràng khi gặp từ khoá khác, nên không bỏ sót quy tắc trong im lặng.
  - Chép tay, giữ ít nhất có thể: slug (`SLUG_PATTERN`, `RESERVED_SLUGS`), các đoạn của `entry`, khoảng trắng đầu/cuối (báo lỗi, chặt hơn zod), và quy tắc `site/` mà `prepare-site` (T3.1) sẽ chặn: tên dành riêng ở gốc với mọi kiểu chữ (`__hub`, `_worker.js`, `_routes.json`, `_redirects`, `functions`), từ chối symlink (lstat), `spa: true` cần `entry` = `index.html` và không có `404.html` ở gốc, `sync: true` bị từ chối khi `site/` có `ngsw.json`, BOM UTF-8 ở đầu được bỏ qua như `prepare-site` sẽ làm. Giới hạn trừ phần `prepare-site` thêm vào: tối đa 19.997 file (hub thêm tối đa 3 file), file HTML khi `sync: true` nhỏ hơn 25 MiB 39 byte.
  - `sync: false` cho cả 8 trang lúc này; dự định bật cho P1, P3, P5, P7 sau T5.2/T5.3 (ghi trong `INVENTORY.md` của repo nội dung). Thay đổi ở repo nội dung đi qua draft PR do chủ sở hữu merge.
- **Lý do:** lợi ích duy nhất là kiểm tra ngay trên máy mà không cần `npm install` (deploy không bớt được bước cài nào). Lần kiểm tra quyết định vẫn là zod trong `prepare-site`; ở những điểm đã chép, script chặt bằng hoặc hơn nó, để trang qua `validate` không bị `prepare-site` chặn vì các quy tắc đó.
- **Phát hiện:** ứng dụng có service worker Angular (P8) ghi mã băm của `index.html` trong `ngsw.json`; chèn `sync.js` sẽ làm hỏng service worker, nên P8 giữ `sync: false`; `validate` chặn `sync: true` khi có `ngsw.json` và `prepare-site` (T3.1) sẽ chặn như vậy.
- **Đồng bộ:** đổi `PageMetaSchema` thì xuất lại schema sang repo nội dung (`npm run schema:export`) rồi chạy `npm test` và `npm run validate` ở đó; đổi slug hay quy tắc `site/` thì sửa cả `scripts/validate-pages.mjs`. Khi T3.1 merge: đối chiếu `prepare-site` chặn đủ từng quy tắc `site/` nêu trên (tên dành riêng, symlink, `spa`/`404.html`, `ngsw.json`, `sync: true` không có `sync.js`), rồi xuất lại schema (mô tả `spa` mới) và chạy `npm test`, `npm run validate` ở repo nội dung.
- **Đã loại:** ajv (thêm thư viện, vẫn không có `.trim()`/`.refine()`); chép `page-meta.ts` và cài zod trong repo nội dung (phải cài, hai bản dễ lệch); gọi `page-meta.ts` từ bản clone `docs-hub` bên cạnh (kết quả phụ thuộc nhánh đang checkout và `node_modules`).

## M2 — Hub

### D-44 · Client GitHub App trong Worker (T2.3)

- **Bối cảnh:** hub cần token cài đặt GitHub App (D-09) để đọc/ghi repo nội dung, trong giới hạn 10 ms CPU mỗi request, không thêm thư viện, không dùng Workers KV (D-13). Token cài đặt sống 1 giờ và có quyền Contents RW trên repo nội dung và repo sao lưu.
- **Lựa chọn:**
  - **JWT:** ký RS256 bằng WebCrypto, không thư viện. Khoá riêng phải là **PKCS#8**; GitHub tải về khoá PKCS#1, đổi bằng `openssl pkcs8 -topk8 -nocrypt -in <tải về>.pem -out <app>.pkcs8.pem` (khoá PKCS#1 bị từ chối kèm đúng lệnh này). Claims: `iat` = bây giờ − 60 s, `exp` = bây giờ + 540 s (tổng 600 s, mức tối đa của GitHub), `iss` = App ID (GitHub chấp nhận App ID hoặc client ID).
  - **Lấy token theo ba tầng:** bộ nhớ isolate → `kv_cache` → tạo mới (`POST /app/installations/{id}/access_tokens`, chờ 201). Khoá `github:installation-token:<appId>:<installationId>`; giá trị `{token, expiresAt}`; làm mới trước hạn của GitHub 5 phút (`expires_at` trong `kv_cache` = hạn GitHub − 5 phút). Khoá RSA và khoá mã hoá được import một lần mỗi isolate (`getGitHubApp`).
  - **Mã hoá token trong `kv_cache`:** AES-256-GCM, IV 12 byte ngẫu nhiên mỗi lần, dạng `v1.<iv>.<ciphertext>` (base64url), additional data = khoá cache. Khoá AES suy ra bằng HKDF-SHA-256 (WebCrypto) từ secret có sẵn `GITHUB_APP_PRIVATE_KEY` (byte DER của khoá), salt cố định, `info` = `github-installation-token`. Đọc được D1 thôi thì không lộ token; giá trị hỏng, bị sửa hoặc mã hoá bằng khoá khác bị coi là không có và tạo token mới. Đổi khoá App thì cache cũ tự mất hiệu lực.
  - **`request(path, init)`:** chỉ gửi tới `https://api.github.com` (từ chối URL tuyệt đối, `//host`, dấu `\`, đường dẫn không bắt đầu bằng `/`, và đoạn chấm `.`, `..`, `%2e` ở mọi dạng hoa/thường, trước khi gọi mạng); người gọi phải `encodeURIComponent` từng đoạn đường dẫn lấy từ dữ liệu người dùng. Luôn đặt `authorization`, `user-agent: docs-hub`, `x-github-api-version: 2026-03-10`, thêm `accept: application/vnd.github+json` khi người gọi không đặt. Luôn gửi `redirect: 'manual'`: không đi theo chuyển hướng khi đang gắn token; 3xx trả về cho người gọi, người gọi tải `Location` khác origin (ví dụ tải archive) không kèm token. Gặp 401 thì xoá token ở cả hai tầng, tạo token mới trực tiếp (không đọc lại cache, phòng khi xoá cache lỗi) và thử lại đúng một lần nếu body phát lại được (không thử lại với `ReadableStream`).
  - **Phạm vi token:** token tạo ra không thu hẹp `repositories`/`permissions`, nên mang toàn bộ phạm vi của bản cài đặt App (mọi repo được chọn, kể cả repo ứng dụng ở ARCHITECTURE §4.2). Chấp nhận vì token không rời Worker và được mã hoá trong D1. Khi một route chỉ cần một repo hoặc chỉ đọc, thêm tham số phạm vi khi tạo token và đưa phạm vi vào khoá cache.
  - **Không single-flight:** Workers cấm chờ promise I/O của request khác; hai request cùng tạo token lúc lạnh là vô hại (5.000 request/giờ).
  - **Lỗi cache không chặn:** D1 lỗi khi đọc/ghi/xoá cache thì vẫn tạo và trả token (ghi cảnh báo không chứa secret).
  - **Secret mới:** `GITHUB_APP_INSTALLATION_ID`. Secret đọc từ `env` qua zod (`parseGitHubAppEnv`), thông báo lỗi chỉ nêu tên biến, không nêu giá trị; không thêm `secrets.required` vào `wrangler.jsonc` (D-37).
  - **`KvCache`:** interface `get / put(key, value, expiresAt: number | null) / delete`, `null` = không hết hạn (con trỏ cron). Bộ test hợp đồng dùng chung cho bản bộ nhớ và bản D1. Adapter D1 làm sau khi T2.1 (bảng `kv_cache`) vào `main`.
  - **Đo CPU:** observability local của wrangler 4.171 ghi `cpu_time_ms = 0`, nên `npm run measure:cpu -w @docs-hub/hub` chạy Worker đo riêng (`wrangler.measure.jsonc`, không bao giờ deploy) dưới `wrangler dev` và lấy mẫu bằng V8 profiler qua inspector. Khi isolate rảnh, bộ lấy mẫu thưa hơn yêu cầu rất nhiều (khoảng 15 ms trên Windows), nên một request đơn lẻ không đo được; mỗi request lặp một kịch bản 100 lần, chạy 3 lần, báo CPU trung bình mỗi thao tác (khoảng lấy mẫu thực tế khi bận ≈ 0,7 ms). GitHub giả lập chạy cùng tiến trình nên CPU của nó (xác minh RSA, định tuyến) cũng được tính, tức là số đo nghiêng về phía an toàn.
- **Kết quả đo (09/12/2026, máy dev local, Windows 11, Node 26.14, wrangler 4.171.0, workerd 1.20261201.1; ms CPU JS mỗi thao tác, lớn nhất trong 3 lần):**

  | Kịch bản                                    | ms   |
  | ------------------------------------------- | ---- |
  | `jwt-cold` (import khoá + ký)               | 1,72 |
  | `jwt-warm` (ký)                             | 1,46 |
  | `token-cold` (import + ký + tạo + mã hoá)   | 2,01 |
  | `token-kv-hit` (giải mã từ cache)           | 0,12 |
  | `token-memory-hit`                          | 0,00 |
  | `request-warm`                              | 0,15 |
  | `request-401-retry` (401 → tạo lại → gửi lại) | 2,45 |

  Đường nặng nhất (tạo token) dưới 2,5 ms, còn xa giới hạn 10 ms. Số CPU tối đa của từng request thật đo trên production ở T3.7.
- **Lý do:** không thêm phụ thuộc; ký chỉ xảy ra khi cache trượt (≈ 24–50 lần/ngày); mã hoá tốn < 0,2 ms và khoá suy từ chính khoá App nên ai có khoá đó vốn đã tạo được token, không mở thêm bề mặt tấn công.
- **Đã loại:** `jose` hoặc thư viện JWT khác (thêm phụ thuộc); lưu token dạng rõ trong D1 (lộ token khi lộ bản đọc D1); secret mã hoá riêng (thêm một secret phải xoay vòng); Workers KV (D-13); đo bằng observability local (luôn ra 0); đo từng request đơn lẻ (độ phân giải lấy mẫu không đủ).
- **Bổ sung (10/12/2026, bước cuối T2.3):** adapter D1 `createD1KvCache` (`apps/hub/worker/lib/kv-cache-d1.ts`) dùng Drizzle, mỗi lời gọi là một câu lệnh theo khoá chính; `get` chỉ ẩn bản đã hết hạn, không xoá (đọc không bao giờ tốn một lần ghi), `put` ghi đè bằng upsert. Chạy cùng bộ test hợp đồng trên D1 local, cộng test token mã hoá trong `kv_cache` được một client mới (isolate khác) dùng lại mà không ký JWT, không gọi GitHub. Đo lại cùng máy và phiên bản: kịch bản mới `token-d1-hit` (isolate mới đọc token từ D1 local) tối đa 2,62 ms CPU JS mỗi thao tác; lần đo này lớn nhất là `request-401-retry` 3,13 ms, vẫn dưới 10 ms.

### D-45 · `sync.js` phía trang (T5.1, 09/12/2026)

- **Bối cảnh:** D-21 cần một script chèn vào trang để ghi nhận localStorage + IndexedDB và đẩy snapshot về gate, nhưng chưa chốt cách build, định dạng dữ liệu, giao thức upload và nhịp đẩy. Mỗi request gate chỉ có 10 ms CPU (D-14), chunk D1 ≤ 1,9 MB (D-13), và trình duyệt chỉ cho 64 KiB body `keepalive` mỗi tài liệu.
- **Lựa chọn:**
  - Build: mã TypeScript ở `apps/gate/src/client/`, Vite 8 (thêm `vite` làm devDependency của `@docs-hub/gate`) build thành một IIFE `apps/gate/dist/client/sync.js`, không tạo biến toàn cục; hợp đồng chung đặt ở `apps/gate/src/sync-protocol.ts`.
  - Định dạng: codec tagged JSON (khoá `$t`) giữ đúng kiểu Blob, File, Date, typed array, Map, Set, bigint…; payload v1 sắp xếp ổn định để checksum chỉ đổi khi dữ liệu đổi.
  - Upload theo chunk do trình duyệt cắt (≤ 1,9 MB, đúng ranh giới UTF-8), mỗi chunk một request; header `X-Docs-Hub-Sync: 1` và `X-Docs-Hub-Sync-Meta` (JSON); id snapshot là số nguyên; mỗi chunk có SHA-256 riêng để gate kiểm trong từng request, không bao giờ băm cả payload; checksum cả payload chỉ để bỏ trùng và để máy kiểm khi khôi phục; trả 202 / 201 / 200 (trùng).
  - Upload trả 401/403/404/405/410 → tắt đồng bộ (gỡ bản vá, không thử lại); lỗi upload khác (400, 409, 413, 429, 5xx, lỗi mạng) thử lại ở lần kích hoạt sau. `/__hub/sync/state` chặt hơn: chỉ thử lại khi lỗi mạng hoặc 5xx, mọi trả lời khác (kể cả 408/429) tắt đồng bộ đến hết phiên trang, lần mở sau hỏi lại.
  - Không bao giờ đưa vào snapshot: nơi các SDK đăng nhập phổ biến giữ token (`SYNC_DEFAULT_EXCLUDE`: Firebase, Supabase, Auth0, Okta, Cognito, MSAL, oidc-client) và danh sách glob riêng của trang trong thuộc tính `data-sync-exclude` của thẻ script (sai dạng → không chạy). Trang chỉ thêm được, không bỏ được mẫu mặc định. `deviceId` phải là UUID chữ thường.
  - Nhịp: snapshot 2 s sau lần ghi cuối; kiểm 10 s một lần; khi trang hiện đẩy tối đa 1 lần/60 s; đẩy ngay khi ẩn trang hoặc rời trang (snapshot chuẩn bị sẵn, request đầu gửi đồng bộ); `keepalive` chỉ cho snapshot một chunk ≤ 60 KB, bản lớn hơn gửi lại ở lần mở sau.
  - Siêu dữ liệu thiết bị trong IndexedDB `__docs_hub_sync`; chỉ chạy ở tài liệu cấp cao nhất; máy chưa từng đồng bộ (hoặc chưa thấy bản mới nhất của thiết bị khác) không đẩy cho tới khi có khôi phục ở T5.3 (`needs-restore`).
  - Không dùng zod trong `sync.js` (ngoại lệ của quy tắc zod trong AGENTS.md): phản hồi của gate và dữ liệu snapshot được kiểm bằng hàm viết tay chặt; gate (T5.2) vẫn dùng zod.
- **Lý do:** gate chỉ chuyển tiếp từng chunk và kiểm SHA-256 của chunk đó nên nằm trong 10 ms CPU; snapshot chuẩn bị sẵn giúp dữ liệu kịp rời máy khi người dùng chuyển app trên điện thoại; zod v4 thử `new Function` (bị CSP chặt báo vi phạm) và làm script chặn tải ở mọi trang lớn gấp đôi; id số khớp bảng `sync_snapshots` (T2.1).
- **Còn mở (chốt trước khi bật `sync: true` cho trang nào):** trường `page.json` để prepare-site ghi `data-sync-exclude` (cần chủ duyệt, T3.1/T5.2); mã hoá chunk trong D1 hay chấp nhận dữ liệu rõ; hạn mức dung lượng để sync không làm đầy D1 của gate (T5.2).
- **Đã loại:** `sendBeacon` (không gửi được header riêng, cùng giới hạn 64 KiB); một body 20 MB để gate tự cắt (vượt CPU); gate băm lại cả payload ở chunk cuối (không giữ được trạng thái băm giữa các request, quá 10 ms); zod hoặc zod/mini trong script trang; lưu siêu dữ liệu trong localStorage (lẫn vào khoá của app, hỏng app `JSON.parse` mọi khoá); đọc từng bản ghi bằng cursor (chậm); Proxy bọc localStorage (dễ vỡ); `navigator.locks` khi đẩy lúc ẩn trang (callback bất đồng bộ, request không kịp gửi; trùng lặp giữa các tab đã được gate bỏ qua theo checksum).







### D-46 · Nhập lịch sử Vercel vào repo nội dung (T6.1, 10/12/2026)

- **Bối cảnh:** D-10 chọn lấy file các bản deploy cũ qua Vercel API và tạo commit theo ngày thật. Ngày 10/12 Vercel còn giữ 12 bản production cũ của P1 (24/11–07/12) và 4 bản của P3 (18/11, gồm 3 lần redeploy); P2, P4, P5, P6 chỉ còn bản đang chạy; P7, P8 deploy từ Git. Repo nội dung đã có commit sao lưu bản đang chạy (T1.3) và các commit sau đó.
- **Lựa chọn:**
  - Lệnh `vercel-history` trong `tools/migrate` (dùng chung phần gọi API của `vercel-check`): liệt kê bản production `READY` cũ hơn bản đang chạy, tải file tree từng bản, kiểm SHA-1 từng file theo `uid` (file dùng chung chỉ tải một lần); tải xong hết mới ghi, nên lỗi mạng không để lại gì trong repo.
  - Mỗi bản một commit trên một nhánh của repo nội dung (lệnh từ chối chạy trên `main` hoặc khi có thay đổi chưa commit), nối **sau** HEAD: chỉ thay `site/` và `vercel/` của trang (`deployment.json`, `snapshot.json`, `page.json` giữ nguyên); ngày author và committer = ngày deploy; trailer `Vercel-Deployment`, `Deployed-At`, `Vercel-Source`. Bản trùng nội dung bản trước (redeploy) không tạo commit. Commit cuối (không có trailer, vì không phải một bản deploy) trả `site/` và `vercel/` về đúng bản đang chạy, và lệnh kiểm lại thư mục trang khớp với lúc bắt đầu.
  - Lưu nguyên byte: lệnh từ chối chạy nếu `.gitattributes` không đánh dấu `site/` và `vercel/` là `-text`, và gọi git với `core.autocrlf=false`. Không ghi `.gitignore`, `.gitattributes`, `.gitmodules` lấy từ bản deploy (chúng đổi cách `git add` ghi nhận); giá trị `source` từ API chỉ nhận một từ đơn giản. Git chạy không có `VERCEL_TOKEN` trong biến môi trường (hook của repo không thấy token); lỗi git chỉ nêu lệnh và mã thoát. Lỗi giữa chừng không tự hoàn tác: thông báo nêu đúng commit để `git reset --hard` về.
  - Chạy lại thì bỏ qua các bản đã có trailer trong lịch sử của trang. Bản Vercel tự build từ mã nguồn bị bỏ qua (file được phục vụ không có trong file tree).
  - Chủ sở hữu merge PR của repo nội dung bằng **merge commit** (không squash) để giữ từng commit. Hub nạp `page_versions` nguồn `import` từ các trailer khi có D1 production. (Câu này: Thay thế bởi D-75.)
- **Lý do:** không viết lại lịch sử `main` và không force-push (D-33); thứ tự hiển thị phiên bản trên hub theo `Deployed-At` nên vẫn đúng dù `git log` thô có ngày cũ nằm sau; SHA-1 theo `uid` xác nhận từng byte như ở T1.3.
- **Đã loại:** viết lại `main` để các bản cũ nằm trước commit sao lưu (cần force-push, đổi SHA của mọi commit đã merge); lưu bản cũ thành thư mục riêng (`history/<ngày>/`) thay vì commit (mất diff và khôi phục theo tree của F4); nhập lịch sử Git của P7, P8 (đã có trong repo riêng, làm ở T6.5).

### D-47 · Đăng nhập chủ sở hữu (T2.2, 10/12/2026)

- **Bối cảnh:** D-19 chọn Better Auth 1.7.29 với GitHub, dùng client ID/secret của GitHub App và chỉ nhận `OWNER_GITHUB_ID`. D-41 yêu cầu token OAuth trong `account` không nằm dạng rõ vì D1 dùng chung với gate. Provider GitHub mặc định của Better Auth gọi thêm `GET /user/emails` và từ chối đăng nhập khi không đọc được email, trong khi GitHub App (D-09) không có quyền "Email addresses". Mỗi request chỉ có 10 ms CPU (D-14).
- **Lựa chọn:**
  - Chốt chủ sở hữu bằng `user.validateUserInfo`. Better Auth gọi nó với hồ sơ GitHub gốc trước khi tạo user, trước khi liên kết account và ở mỗi lần đăng nhập lại. Chỉ OAuth `github` có `id` (số) bằng `OWNER_GITHUB_ID` được qua. Người khác nhận lỗi `not_owner`: không ghi gì vào D1, trình duyệt về `/login?error=not_owner`.
  - `getUserInfo` riêng, chỉ gọi `GET /user`; mỗi lần đăng nhập đúng 2 request tới GitHub (đổi code lấy token có PKCE, đọc user). `user.email` = `github-<id>@docs-hub.invalid` (tên miền dành riêng, RFC 2606): không lưu email thật mà khoá unique của Better Auth vẫn thoả. Middleware so email này với `OWNER_GITHUB_ID` ở mỗi request, nên đổi `OWNER_GITHUB_ID` thì phiên cũ mất hiệu lực ngay.
  - Không lưu token OAuth. `databaseHooks.account.create/update.before` đặt `access_token`, `refresh_token`, `id_token` = NULL. `updateAccountOnSignIn: false`: đăng nhập lại không ghi `account`. `encryptOAuthTokens` vẫn bật làm lớp thứ hai. Hub commit bằng token cài đặt App (D-44), không bao giờ hành động thay chủ sở hữu.
  - Mọi `/api/*` cần phiên chủ sở hữu, trừ `GET`/`HEAD /api/health` và `/api/auth/*`. Middleware đăng ký trước mọi route, nên route mới mặc định được bảo vệ. Request thay đổi dữ liệu phải có `Origin` đúng origin hub. Lỗi trả `{ error: { code, message } }`: 401 `unauthorized`, 403 `forbidden_origin`, 503 `auth_not_configured`. Thiếu secret thì hub vẫn chạy và `/api/health` vẫn 200. `GET /api/me` chỉ trả tên và ảnh.
  - Mọi phản hồi `/api/*` có `Cache-Control: no-store` và `X-Content-Type-Options: nosniff`, để service worker sau này (T2.8) hay trình duyệt dùng chung không giữ dữ liệu sau khi đăng xuất. Lỗi bất ngờ trả 500 `internal_error`; log chỉ ghi tên lỗi. Logger của Better Auth chỉ ghi câu thông báo: logger mặc định in cả object lỗi, mà lỗi truy vấn D1 của Drizzle chứa tham số (token phiên, IP, user agent).
  - Chỉ 3 endpoint được chuyển tới Better Auth: `POST /api/auth/sign-in/social`, `GET /api/auth/callback/github`, `POST /api/auth/sign-out`. Mọi endpoint khác (đăng ký email, liên kết tài khoản, lấy token, sửa hay xoá user…) trả 404. Liên kết tài khoản tắt. Đăng nhập bằng ID token tắt (`disableIdTokenSignIn`): chỉ có luồng chuyển hướng có state và PKCE, không nhận token do trình duyệt gửi lên. `callbackURL`/`errorCallbackURL`/`newUserCallbackURL` trỏ ra ngoài origin hub bị từ chối (403).
  - Phiên 7 ngày, gia hạn mỗi ngày khi còn dùng; middleware chuyển tiếp cookie mới. Không dùng cookie cache: đăng xuất và thu hồi có hiệu lực ngay, đổi lại mỗi request có bảo vệ tốn 2 truy vấn D1. Cookie `__Secure-better-auth.session_token`, `HttpOnly; Secure; SameSite=Lax`.
  - State OAuth và PKCE verifier nằm trong cookie `oauth_state` mã hoá (`storeStateStrategy: 'cookie'`, 10 phút, `HttpOnly; Secure; SameSite=Lax`) thay vì một dòng `verification`. Callback bớt 3 câu lệnh D1, và người lạ gọi `sign-in/social` không ghi được gì vào D1. State trong URL phải khớp với state trong cookie (chống CSRF đăng nhập). Cookie không biết mình đã được dùng chưa: chống phát lại callback dựa vào việc GitHub chỉ nhận mỗi code một lần, và khi GitHub từ chối code thì hub về `/login` mà không tạo phiên.
  - Rate limit trong bộ nhớ isolate: bắt đầu đăng nhập 3 lần/10 s mỗi IP, IPv6 gom theo /64, IP lấy từ `cf-connecting-ip`. Kiểm Origin và CSRF của Better Auth bật cả trong test (mặc định Better Auth tắt chúng khi phát hiện đang chạy test).
  - Mỗi isolate một instance Better Auth, tạo ở request đầu từ `c.env` rồi giữ ở module scope, dựng lại khi secret hoặc binding D1 đổi (giống `getGitHubApp`, D-44). Cách này giữ ý "khởi tạo ở module scope" của D-19 mà không đọc secret lúc nạp module.
  - Secret mới `BETTER_AUTH_URL` (origin hub; https, riêng localhost được dùng http), đặt bằng `wrangler secret` để tên subdomain tài khoản không vào repo công khai. Với `nodejs_compat`, Better Auth tự đọc một số biến môi trường, có thể vượt qua cấu hình này: `BETTER_AUTH_SECRETS` thay secret ký, `BETTER_AUTH_TRUSTED_ORIGINS` nới origin và callback URL, `BETTER_AUTH_TELEMETRY` bật telemetry. Khi có một trong các biến đó, hub không bật đăng nhập (503). GitHub App khai hai callback: `https://docs-hub.<acct>.workers.dev/api/auth/callback/github` và `http://localhost:5173/api/auth/callback/github`. App không cần quyền Email, và giữ bật "Expire user authorization tokens".
  - SPA: trang `/login` có nút "Đăng nhập bằng GitHub" và thông báo tiếng Việt theo `?error=`; `/` chuyển về `/login` khi API trả 401 hoặc 503; có nút "Đăng xuất". Test Worker dùng GitHub giả lập (`worker/test/fake-github-oauth.ts`, chặn mọi URL khác) và secret giả trong `vitest.config.ts`. E2E giả lập API bằng `page.route`.
- **CPU (local, `npm run measure:cpu`, wrangler 4.171 trên Windows; trung vị mỗi thao tác qua 5 lần chạy):**
  - Số đo dao động mạnh giữa các lần chạy, có lần gấp đôi; lần đo nào có `jwt-cold` lệch xa mức khoảng 1,1 ms thì bỏ.
  - Request có bảo vệ (`GET /api/me`): 2,1–2,7 ms. Đọc phiên: 2,1–2,8 ms. Instance mới (tạo Better Auth rồi đọc phiên): 2,9–3,4 ms. Bắt đầu đăng nhập: khoảng 1,1 ms.
  - Callback GitHub (3 câu lệnh D1, gồm cả phần việc của GitHub giả lập): 11–19 ms, vượt 10 ms trên máy local. Lưu state trong D1 thay vì cookie không rẻ hơn ở cùng điều kiện máy (callback 18,8 ms, bắt đầu 9,9 ms).
  - Không có điểm nóng nào giảm được mà không vá thư viện: thời gian rải đều qua lớp binding D1, việc Better Auth tạo `Error` cho mỗi redirect, Drizzle và mã hoá state.
  - Tài liệu Cloudflare cho phép Worker thỉnh thoảng vượt giới hạn, và ghi rằng xác thực thường tốn 10–20 ms. Đăng nhập chỉ diễn ra khoảng một lần mỗi tuần.
  - T3.7 đo callback trên production. Nếu thường gặp lỗi 1102, cân nhắc tự viết riêng callback (cần một quyết định mới thay một phần D-19).
- **Theo dõi:**
  - `validateUserInfo` là API mới của 1.7 (mã nguồn có TODO đổi tên). Nếu một bản nâng cấp bỏ nó, test "người lạ bị từ chối" sẽ đỏ, và middleware vẫn trả 401 cho phiên không phải chủ.
  - Mất hàng `account` mà còn hàng `user` thì đăng nhập báo `account_not_linked`. Cách sửa: xoá hàng `user` (xoá theo cascade), rồi đăng nhập lại.
  - (Thay thế bởi D-55) Thu hồi phiên khẩn cấp (mất máy, lộ cookie): chưa có nút "đăng xuất mọi nơi". Đổi `BETTER_AUTH_SECRET` làm mọi cookie mất hiệu lực ngay, hoặc xoá các dòng `session` (cần chủ sở hữu đồng ý). Đăng xuất vẫn xoá cookie trên trình duyệt kể cả khi D1 lỗi, nên dòng phiên có thể còn tới khi hết hạn.
  - `/go/*` đi qua Worker (`run_worker_first`) nhưng không nằm dưới `requireOwner`: T3.3 phải tự kiểm phiên chủ sở hữu, kèm test người chưa đăng nhập không nhận được vé.
  - Header chống nhúng khung (`X-Frame-Options: DENY`, `frame-ancestors 'none'`) cho SPA: thêm trước T2.8. Hiện cookie `SameSite=Lax` không được gửi trong khung khác site.
- **Lý do:** đúng D-19 và D-41, không thêm thư viện, không cần migration. Danh sách cho phép (endpoint, route công khai) không để lọt endpoint mới khi nâng cấp Better Auth. Bỏ email thật và token nghĩa là D1 bị lộ cũng không lộ gì dùng được.
- **Đã loại:**
  - Dùng lại `seal.ts` (AES-GCM, khoá suy từ private key của App): Better Auth tự mã hoá và giải mã token, không thay được thuật toán.
  - Lưu token mã hoá để dùng sau: hub không cần hành động thay chủ sở hữu.
  - OAuth App riêng: D-19 dùng GitHub App.
  - `getUserInfo` mặc định: cần thêm quyền Email.
  - Cookie cache: thu hồi phiên chậm tới 5 phút.
  - Cột `github_id`: cần migration và `additionalFields`.
  - `disabledPaths`: danh sách chặn dễ sót endpoint mới.
  - State OAuth trong `verification` (mặc định của Better Auth): mỗi lần bắt đầu đăng nhập, kể cả do người lạ gọi, đều ghi D1, mà CPU không rẻ hơn.
  - Khởi tạo khi nạp module bằng `env` của `cloudflare:workers`: luật hub đọc secret từ `c.env`, và không cần thiết.
  - Cookie tiền tố `__Host-` thay `__Secure-`: phải tự đặt lại prefix và `secure` cho Better Auth, và kiểm lại chạy local bằng http. Rủi ro còn lại chỉ là một host khác dưới `<acct>.workers.dev` đặt cookie làm chủ sở hữu bị đăng xuất, mà ARCHITECTURE §6 đã cấm Worker khác trên subdomain này.

### D-48 · Webhook `push` và đối soát danh mục (T2.4, 10/12/2026)

- **Bối cảnh:** ARCHITECTURE §4.4: webhook `push` cập nhật danh mục từ `page.json`, chống xử lý lặp theo `X-GitHub-Delivery`; cron 15 phút (T2.5) bù phần thiếu vì GitHub không tự gửi lại webhook lỗi. GitHub có thể gửi trùng, gửi trễ hoặc sai thứ tự. D-41 quy định cách xoá trang. Mỗi request có 10 ms CPU và 50 subrequest (D-14).
- **Lựa chọn:**
  - Route `POST /api/github/webhook` không cần phiên: chỉ POST trên đúng đường dẫn này nằm trong `isPublicApiPath`. Xác thực bằng chữ ký `X-Hub-Signature-256` (HMAC-SHA256 với `GITHUB_WEBHOOK_SECRET`, tối thiểu 32 ký tự), so bằng `crypto.subtle.verify` (thời gian không đổi). Sai chữ ký → 401, không đọc GitHub, không ghi D1. Body tối đa 512 KiB (413).
  - Push chỉ là tín hiệu (chủ sở hữu chọn): hub không giải mã, không parse payload, luôn đối soát với HEAD `main` của repo nội dung. Push lớn, webhook đến trễ, gửi trùng, sai thứ tự hay bị mất đều không để danh mục nằm ở commit cũ quá một lượt. Push sang nhánh khác hoặc repo sao lưu tốn 1 lần gọi GitHub và không đổi gì. `ping` → 200; sự kiện khác → 202.
  - Chống lặp: ghi `webhook_deliveries` với trạng thái `done` ngay khi nhận, trong một câu lệnh (`INSERT … ON CONFLICT … WHERE status = 'failed' RETURNING`). Khoá là chữ ký của body (hex), không phải header `X-GitHub-Delivery`: header đó không được ký, nên một delivery bị lộ có thể bị gửi lại vô hạn với id mới. GitHub gửi lại (Redeliver) đúng body cũ nên cùng khoá; `X-GitHub-Delivery` chỉ dùng trong log. Gửi trùng → 200 `{ duplicate: true }`. Chỉ lần đã `failed` mới chạy lại. Worker chết giữa chừng để lại `done`, nhưng con trỏ HEAD chưa tiến nên push sau hoặc cron làm nốt.
  - App phải đặt "Where can this GitHub App be installed?" = **Only on this account** (T1.6): webhook của mọi bản cài đặt đều ký bằng cùng secret, nên "chữ ký đúng = chủ sở hữu" chỉ đúng khi không ai khác cài được App. Header cài đặt không được ký nên không kiểm được bằng code.
  - Đối soát `reconcileCatalog` (`worker/catalog/reconcile.ts`, cron T2.5 dùng lại):
    1. `GET /repos/{repo}/branches/main` lấy SHA và message.
    2. Trong một batch D1, đọc con trỏ `kv_cache` `catalog:content-head` và tree SHA của mỗi hàng `pages` (qua `current_version_id`). Trùng HEAD thì dừng.
    3. `GET /repos/{repo}/contents/pages?ref=<sha>` lấy tree SHA từng thư mục `pages/<slug>/`.
    4. Chỉ tải `page.json` của thư mục có tree SHA khác (dạng raw, tối đa 64 KiB, bỏ BOM), tối đa 10 trang mỗi lượt, rồi kiểm bằng `PageMetaSchema`. Thư mục có `page.json` sai được nhớ trong `kv_cache` `catalog:invalid-trees` (`{ slug: treeSha }`, đọc cùng batch ở bước 2) và bị bỏ qua cho tới khi thư mục đổi, nên trang sai xếp trước không chặn được trang khác hay con trỏ.
  - Ghi trong một batch D1 với số câu lệnh cố định: danh sách trang là một tham số JSON, đọc bằng `json_each`.
    - Thêm `page_versions` (`push`, `pending`, commit HEAD, tree SHA, message tối đa 1.000 ký tự). Phiên bản hub đã ghi cho cùng commit (T4.2) giữ nguồn và trạng thái deploy.
    - Upsert `pages` với `search_text` = `viFold(tiêu đề, mô tả, dự án, khách hàng, áp dụng cho, thẻ, slug)` và `current_version_id` = phiên bản đó, tức phiên bản mà hàng danh mục được dựng từ đó. Trạng thái deploy nằm trên phiên bản (T3.6 cập nhật).
    - Con trỏ chỉ tiến khi không còn trang chờ.
  - Xoá trang (thư mục biến mất; chủ sở hữu chọn làm đúng D-41), trong cùng batch:
    - xoá hàng `pages`;
    - `page_access` về `private`, xoá mật khẩu, tăng `cred_version`. Chưa có hàng thì tạo hàng với `cred_version` 2, vì không có hàng nghĩa là `private` với `cred_version` 1;
    - thu hồi `share_links`;
    - xoá `sync_snapshots` và `sync_chunks`;
    - giữ `page_versions` và `access_log`.
  - Trang có `customer` khác hàng cũ (xoá rồi tạo lại thư mục cho khách khác trước khi lượt nào thấy việc xoá: cùng một push, delivery lỗi, push từ git trên máy) cũng được reset quyền như khi xoá (`page_access`, `share_links`, snapshot), nhưng hàng `pages` được cập nhật. Kết quả trả về liệt kê ở `reassigned`.
  - Danh sách `pages/` không còn thư mục trang nào (chỉ còn file lẻ) trong khi danh mục còn trang: lỗi, không xoá cả danh mục. Xoá từng trang vẫn được.
  - `page.json` thiếu hoặc sai: giữ nguyên hàng cũ (trang mới thì không thêm), log cảnh báo chỉ nêu slug và 7 ký tự đầu của commit. Không có thư mục `pages/` (404) hoặc danh sách từ 1.000 mục trở lên (có thể bị cắt) là lỗi, không bao giờ được hiểu là "không còn trang".
  - Lỗi GitHub → 502 `github_error`, delivery `failed`. App hoặc repo chưa cấu hình → 503. Log chỉ nêu endpoint dạng mẫu và mã trạng thái.
  - Biến mới `GITHUB_CONTENT_REPO` (`owner/tên`), đặt cùng chỗ với secret để tên tài khoản không vào `wrangler.jsonc` công khai. `viFold` (D-23) nằm trong `packages/shared` để T2.7 dùng lại.
- **CPU (local, `npm run measure:cpu`, gồm cả phần việc của GitHub giả lập):**
  - Bản đầu dùng query builder Drizzle, mỗi trang 2 câu lệnh, có parse payload: không đổi gì 8,5 ms; body 1 MiB 16 ms; 8 trang 24 ms; 20 trang 51 ms. Điểm nóng là dựng câu lệnh Drizzle cộng lớp binding D1 (khoảng 0,3 ms mỗi câu lệnh), `TextDecoder` (4 ms/MiB) và HMAC (khoảng 3 ms/MiB). Một `db.batch()` chỉ tính là một truy vấn trong giới hạn 50 truy vấn mỗi lần gọi.
  - Bản hiện tại dùng SQL thuần qua binding D1, số câu lệnh cố định, không đọc payload, gộp các lần đọc D1. Kết quả: không đổi gì 4,6 ms; body sát 512 KiB 7,6 ms; 1 trang 7,3 ms; 10 trang 8,6 ms. 20 trang đo được 9,3 ms nên giới hạn là 10.
  - Phần cố định chủ yếu nằm ở lớp binding D1 của workerd (khoảng 0,7 ms mỗi lần gọi). Số đo trên production làm ở T3.7.
- **Theo dõi:**
  - Xoá rồi tạo lại cùng slug giữa hai lượt đối soát cho **cùng** khách hàng (hoặc cùng không có khách hàng) vẫn được coi là sửa trang, nên trang mới giữ quyền cũ. Cửa sổ này mở cả khi delivery của push xoá bị lỗi (GitHub không tự gửi lại), body > 512 KiB, hoặc push từ git trên máy. Cách chắc chắn: một `id` bất biến trong `page.json` (cần migration, chủ sở hữu duyệt); tạm thời hub chưa có chỗ xem delivery lỗi (T2.5 + màn hình trạng thái).
  - Đổi `customer` của một trang (kể cả thêm lần đầu) reset quyền của nó: chủ sở hữu đặt lại quyền sau đó.
  - Không xoá được trang cuối cùng bằng đối soát: khi `pages/` biến mất GitHub trả 404, hoặc chỉ còn file lẻ, và hub coi đó là lỗi.
  - Ai push được vào repo nội dung (kể cả workflow giữ private key của App) xoá được snapshot dữ liệu app bằng một push (D-41, chủ sở hữu chọn xoá ngay); khôi phục chỉ bằng D1 Time Travel cho cả database.
  - Hai lượt đối soát chạy cùng lúc có thể khiến kết quả của HEAD cũ ghi sau HEAD mới. Lượt kế tiếp (push hoặc cron) sửa lại.
  - `webhook_deliveries` thêm một dòng mỗi push; T2.5 dọn các dòng cũ.
  - Push đổi hơn 10 trang, hoặc body lớn hơn 512 KiB: phần còn lại chờ push sau hoặc cron T2.5.
  - Drizzle 0.45 không đưa được `db.run(sql)` có tham số vào `db.batch()` (lỗi `stmt` undefined), nên phần ghi dùng `db.$client.prepare().bind()`.
- **Lý do:** webhook và cron dùng chung một đường xử lý. Đạt tiêu chí T2.4 và đúng D-41, mọi trường hợp đo được dưới 10 ms, không thêm thư viện, không cần migration.
- **Đã loại:**
  - Đọc danh sách file trong payload: bị cắt khi push lớn; webhook sai thứ tự ghi đè bản mới bằng bản cũ; cron phải viết đường riêng.
  - Compare API giữa con trỏ và HEAD: bản diff có thể rất lớn.
  - Xử lý trong `waitUntil`: vẫn tính CPU, khó test, và lỗi không hiện trong nhật ký giao webhook của GitHub.
  - Trạng thái `processing` có hạn chờ: con trỏ HEAD đã bảo đảm không mất việc.
  - Query builder Drizzle cho batch ghi: tốn CPU.
  - Giữ snapshot 30 ngày sau khi xoá trang: chủ sở hữu chọn làm đúng D-41.

### D-49 · Tìm kiếm danh mục bằng `viFold`, không dùng MiniSearch (T2.7, 10/12/2026)

- **Bối cảnh:** D-23 chọn MiniSearch 7.2.0 kèm `viFold` để tìm trên trình duyệt. Danh mục chỉ vài chục tới vài trăm trang; API `GET /api/pages` (T2.6) đã trả `searchText` gấp dấu sẵn cho mỗi trang.
- **Lựa chọn (chủ sở hữu chọn):**
  - Tìm bằng `matchesSearch` (`packages/shared/src/vi-fold.ts`): gấp dấu câu tìm bằng `viFold`, tách theo khoảng trắng, mỗi từ phải nằm trong `searchText`. "cai dat", "Cài đặt", "dat cai" đều ra "Cài đặt máy chủ".
  - SPA tải cả danh mục một lần, lọc theo loại, trạng thái, dự án và câu tìm ngay trên máy; thứ tự giữ như API (mới cập nhật trước).
  - Bộ lọc và câu tìm nằm trên URL (`/?q=…&type=…&status=…&project=…`), kiểm bằng zod `CatalogSearchSchema`: giá trị sai bị bỏ riêng từng trường (`.catch`), nên bookmark cũ vẫn mở được danh sách. Ô tìm cập nhật danh sách ngay, URL theo sau 300 ms (không điều hướng theo từng phím khi gõ tiếng Việt).
  - Cảnh báo trang cũ khi `verifiedAt` cách hôm nay hơn 90 ngày tròn (`isStale`); trang không có ngày thì không cảnh báo.
  - Thẻ trang mở trang qua `/go/<slug>` của hub (vé chủ sở hữu, T3.3), chỉ dựng từ slug.
- **Lý do:** không cần thư viện, không xếp hạng hay tìm mờ mà vẫn đủ nhanh cho vài trăm trang; MiniSearch không được dùng nên không vào bundle.
- **Theo dõi:** `minisearch` vẫn nằm trong `apps/hub/package.json` từ T0.2 nhưng không dùng; gỡ cần chủ sở hữu đồng ý. Khi cần tìm mờ hoặc xếp hạng thì dùng lại MiniSearch trên `searchText`.
- **Đã loại:** MiniSearch ngay từ đầu (thêm độ phức tạp, chưa cần); lọc phía server (tên khách hàng vào URL và log, T2.6).
- Thay thế phần MiniSearch của D-23; phần diff, diff2html, fflate của D-23 giữ nguyên.

### D-50 · Gom M2–M4 vào một nhánh, một pull request (13/12/2026)

- **Bối cảnh:** 18 task của M2–M4 và T7.1 đụng chung nhiều file (`worker/index.ts`, `lib/api.ts`, đối soát, schema dùng chung). Mỗi task một PR nghĩa là PR sau luôn phải chờ chủ sở hữu merge PR trước, hoặc gặp xung đột sau mỗi lần squash merge (đã xảy ra ở T2.7).
- **Lựa chọn:** một commit nền chứa hợp đồng dùng chung và khung màn hình, các phần làm song song ở nhánh con, gộp lại thành một nhánh và **một PR** đóng nhiều issue. Chỉ áp dụng cho đợt này; task lẻ sau đó vẫn một PR mỗi task.
- Hợp đồng nằm ở `packages/shared/src/`:
  - `gate.ts` (xuất riêng ở `@docs-hub/shared/gate`, không kéo theo zod): vé, mật khẩu, token, chuỗi đường dẫn giữa hub và gate. Vé là JWT HS256 tự viết bằng WebCrypto: chỉ một thuật toán, `alg` cố định, `aud` = slug, sống 60 s, `jti` ngẫu nhiên.
  - `access.ts`, `tokens.ts`, `deploys.ts`, `versions.ts`, `publish.ts`: schema zod của từng API.
  - `site-check.ts`, `publish-client.ts`: luật `site/` và cách gửi một lần đăng, dùng chung cho SPA, CLI và MCP.
- **Lý do:** chủ sở hữu merge một lần; hub, gate, SPA và CLI không thể lệch hợp đồng vì cùng import một file.
- **Đã loại:** chuỗi PR chồng nhau (squash merge làm PR sau xung đột); thư viện JWT (thêm phụ thuộc cho khoảng 60 dòng mã).

### D-51 · Cron 15 phút (T2.5, 13/12/2026)

- **Trạng thái:** lịch chạy và danh sách bước được thay thế bởi D-68 (hai lịch, `CRON_STEPS`). Thời hạn giữ hàng `denied` ở D-64, việc dọn lượt đồng bộ dở dang ở D-65.
- **Bối cảnh:** GitHub không gửi lại webhook lỗi; D1 có các bảng chỉ tăng (`webhook_deliveries`, `used_grants`, `rate_limits`, `access_log`, `kv_cache`).
- **Lựa chọn:**
  - `triggers.crons: ["*/15 * * * *"]`. Worker xuất `{ fetch, scheduled }`; `scheduled` gọi `runCron` (`worker/cron/index.ts`), chạy lần lượt danh sách `STEPS`. Bước lỗi không chặn bước sau; cuối lượt ném lỗi nêu tên bước hỏng để Cloudflare đánh dấu lượt đó.
  - Bước đối soát dùng nguyên `reconcileCatalog` của webhook (D-48). GitHub App chưa cấu hình thì bỏ qua, log mức `warn`.
  - Bước dọn xoá trong một batch, mỗi bảng tối đa 500 hàng mỗi lượt: `webhook_deliveries` > 30 ngày, `kv_cache` hết hạn (NULL được giữ), `used_grants` hết hạn > 1 giờ (phòng đồng hồ lệch), `rate_limits` > 1 ngày, `access_log` > 180 ngày.
  - Log: lỗi GitHub ghi endpoint và mã trạng thái; lỗi khác chỉ ghi tên, vì thông báo lỗi D1 có thể chứa tham số.
- **Không đổi phiên bản `pending` lâu thành `failed`** (khác ghi chú cũ ở ARCHITECTURE §4.4): `pending` chỉ có nghĩa là hub chưa nhận được báo cáo; trang có thể vẫn đang chạy. Ghi `failed` là khẳng định điều hub không biết.
- **Đã loại:** hỏi API Actions để tìm phiên bản kẹt (thêm lần gọi GitHub và CPU mỗi lượt, trong khi workflow tự báo).
- **Theo dõi:** lượt đủ 10 trang chưa chứng minh được là dưới 10 ms (đo lúc máy quá tải); đo lại ở T3.7.

### D-52 · PWA của hub (T2.8, 13/12/2026)

- **Bối cảnh:** hub phải mở được và xem được danh mục khi mất mạng; D-47 yêu cầu service worker không cache `/api/*`.
- **Lựa chọn:**
  - Service worker (`src/sw.ts`, `vite-plugin-pwa` chế độ `injectManifest`) chỉ giữ app shell, không bao giờ trả lời hay lưu `/api/*` và `/go/*`. Điều hướng luôn ưu tiên mạng, shell đã lưu chỉ dùng khi mất mạng, nên không kẹt bản cũ.
  - Danh mục offline do SPA lưu (`src/lib/saved-catalog.ts`, Cache Storage): chỉ body của `GET /api/pages` trả 200, không kèm header nào của phản hồi (có thể có cookie gia hạn phiên). Xoá khi đăng xuất (kể cả đăng xuất lỗi) và khi bất kỳ lời gọi API nào trả 401.
  - TanStack Query dùng `networkMode: 'always'`: mất mạng thì thay đổi lỗi ngay, không treo rồi tự gửi muộn (một lần đổi quyền gửi muộn là nguy hiểm).
  - `public/_headers`: `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy: same-origin` và CSP `script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'` cho file tĩnh. Màn hình so sánh chèn HTML dựng từ nội dung trang (D-54), nên script lạ phải bị chặn kể cả khi phần escape có lỗi.
  - Cài shell là tất cả hoặc không; kiểm `Content-Type` vì Cloudflare trả `index.html` với mã 200 cho file không tồn tại.
- **Đã loại:** service worker giữ danh mục (nó không biết lúc nào đăng xuất); shell ưu tiên cache (nhanh hơn một lượt mạng nhưng có thể kẹt bản cũ); import thẳng workbox (chỉ là phụ thuộc gián tiếp).
- **Theo dõi:**
  - Máy mất mạng vẫn xem được bản lưu dù phiên đã hết hạn trên máy chủ; bản lưu bị xoá ở lần có mạng kế tiếp.
  - Muốn gỡ service worker phải phát hành một `/sw.js` tự huỷ, không chỉ xoá file.
  - Chưa thử trên điện thoại thật và Safari.

### D-53 · Ghi nội dung từ hub (T4.2 và API của T4.3–T4.6, 13/12/2026)

- **Bối cảnh:** đăng trang, sửa `page.json` và khôi phục đều phải thành commit trên `main` của repo nội dung, trong 10 ms CPU và 50 subrequest, trong khi máy khác có thể push cùng lúc.
- **Lựa chọn:**
  - **Một đường ghi duy nhất** `commitPage` (`worker/content/commit-page.ts`): đọc HEAD → kiểm điều kiện trên HEAD đó → tạo tree → tạo commit → đẩy `main` không `force`. `main` vừa đổi thì làm lại trên HEAD mới, tối đa 3 vòng, sau đó 409 `head_moved`. `main` từ chối mà HEAD không đổi (luật bảo vệ nhánh) là 409 `commit_refused`: chưa có gì được ghi và thử lại vô ích.
  - Điều kiện `baseTree` so tree của riêng thư mục trang, nên push vào trang khác không làm hỏng lượt đăng. `site/` được thay nguyên cây. Nội dung không đổi thì không tạo commit rỗng.
  - Blob đi thẳng qua Worker (`FixedLengthStream`), mỗi file một request, ≤ 25 MiB; tải về luôn là `application/octet-stream` + `attachment` + `nosniff`, nên không chạy được trong origin của hub.
  - Mất câu trả lời của GitHub đúng lúc đẩy `main` (lỗi mạng, 5xx): hub đọc lại `main`, thấy commit của mình thì coi là xong, để người đăng không thử lại và gặp "địa chỉ đã được dùng".
  - Đối soát đọc danh mục **trước** khi đọc HEAD: trang hub vừa đăng xen giữa hai lần đọc không bị coi là trang đã xoá.
  - Danh mục được ghi ngay sau khi `main` đổi (`recordHubCommit`); ghi hỏng chỉ log, vì commit đã có thật và webhook, cron sẽ ghi bù. Con trỏ `catalog:content-head` bị xoá để lượt đối soát kế tiếp so lại toàn bộ.
  - Commit của hub có trailer `Docs-Hub-Source: hub`; đối soát đọc trailer để ghi `source`. Lời nhắn bị ép về một dòng và `[skip ci]` được đổi thành `(skip ci)` (nếu không Actions bỏ qua deploy).
  - Đổi `customer`, hoặc tạo trang mới trên slug còn hàng cũ, đặt quyền về `private` ngay lúc ghi (cùng luật với D-41, D-48). Riêng việc đổi `customer`: từ D-67 hub hỏi trước.
  - Danh sách phiên bản lấy từ lịch sử commit trên GitHub, D1 chỉ bổ sung trạng thái deploy. Khôi phục chỉ nhận commit là tổ tiên của `main`, và trỏ `pages/<slug>` về tree SHA cũ.
  - **Tối đa 500 file mỗi lần đăng** từ hub, CLI hoặc MCP (`PUBLISH_MAX_FILES`): kiểm danh sách 1.000 file đã tốn khoảng 2,3 ms CPU, và GitHub giới hạn khoảng 80 lượt tạo nội dung mỗi phút, 500 mỗi giờ. Trang lớn hơn dùng `git push`.
- **Lý do:** một chỗ duy nhất giữ luật chống ghi đè và đặt lại quyền; Worker không giữ file trong bộ nhớ.
- **Đã loại:** đẩy `main` bằng `force`; Contents API (mỗi file một commit); để trình duyệt tự dựng tree (phải giao token GitHub cho trình duyệt); nhận commit của hub bằng tên tác giả.
- **Theo dõi:** chưa ghi lên GitHub thật lần nào; CPU chưa đo được lúc máy rảnh; trang có `page.json` hỏng phải sửa bằng `git push`; slug đã xoá rồi dùng lại thì danh sách phiên bản gồm cả commit của trang cũ (khôi phục một bản của khách hàng khác sẽ đặt quyền về `private`).

### D-54 · So sánh và khôi phục phiên bản trên trình duyệt (T4.3–T4.5, 13/12/2026)

- **Bối cảnh:** D-14 và D-23 đã chọn diff trên trình duyệt. Trang HTML tự chứa có dòng dài hàng trăm nghìn ký tự và ảnh base64; nội dung trang là dữ liệu không tin cậy.
- **Lựa chọn:**
  - Mỗi file so trong một Web Worker riêng, dừng sau 20 s hoặc khi rời màn hình.
  - Không giấu khác biệt: ngắt dòng và thay `data:…;base64,…` bằng `[data:image/png 12,3 KB #hash]` chỉ để hiển thị; mỗi dòng giữ khoảng ký tự gốc. Dòng nhìn giống nhau mà gốc khác nhau được đếm và nói ra.
  - diff2html nhận dữ liệu có cấu trúc, không nhận chuỗi patch: nội dung trang không thể giả làm header của patch. HTML chỉ được chèn ở một component; ký tự vô hình và ký tự đảo chiều chữ hiện thành `⟨U+202E⟩`.
  - Giới hạn: file > 12 MB không tải; hiện 600 dòng, mở thêm tới 5.000. SVG so như văn bản, không hiện thành ảnh.
  - Nhãn "Đang chạy" là phiên bản mới nhất có deploy `live`. Có bản mới hơn mà hub không có kết quả deploy thì không gắn nhãn cho bản nào: thà không nói còn hơn nói sai.
- **Số đo:** file 3,5 MB trên khung iPhone hiện trong 1,3–2,7 s ở máy phát triển. Ước lượng cho máy chậm 4 lần là 3,0–6,3 s, nên chưa chắc đạt < 3 s trên điện thoại yếu.
- **Đã loại:** bỏ khoảng trắng khi so (giấu khác biệt); thư viện định dạng HTML (gói mới, đổi nội dung); diff trên luồng chính.

### D-55 · Vé chủ sở hữu, quyền truy cập và gỡ trang ở hub (T3.3–T3.5, T4.6, 13/12/2026)

- **Bối cảnh:** hub cấp quyền, gate thi hành (D-20). Cần chỗ quay lại sau khi đăng nhập, và cách gỡ trang khiến mọi URL của trang trả 410, kể cả bản deploy cũ.
- **Lựa chọn:**
  - `/go/<slug>` tự kiểm phiên **trước** khi tra danh mục, nên người lạ không dò được slug nào tồn tại. Chưa đăng nhập → `/login?next=/go/…`; SPA chỉ nhận `next` đúng dạng `/go/<slug hợp lệ>` và dựng lại chuỗi từ các phần đã kiểm (không thành open redirect).
  - Đặt hoặc đổi mật khẩu chuyển luôn sang mức `password` và tăng `cred_version`. Đổi mức không tăng `cred_version`: gate chỉ nhận cookie đúng loại với mức hiện tại.
  - Thu hồi một link chỉ ghi `revoked_at`, không ảnh hưởng người dùng link khác.
  - **Gỡ trang là một mức truy cập** `gone` (cột `visibility` là TEXT, không cần migration), không deploy bản thông báo. Gỡ thì tăng `cred_version`, xoá mật khẩu và thu hồi mọi link; nội dung và lịch sử vẫn trong Git. Đặt trở lại luôn về `private`. Đổi `customer` (D-48) không đưa trang đã gỡ trở lại.
  - **"Đăng xuất mọi thiết bị khác"** (`POST /api/devices/sign-out`, màn hình Cài đặt): xoá mọi phiên hub khác và tăng `cred_version` của mọi trang. Cookie trang nằm ở origin của từng trang, sống 7–30 ngày và không biết gì về việc đăng xuất hub. Đây là một phần của bước khẩn cấp ở D-47: khi mất máy hoặc lộ secret thì (1) đổi `BETTER_AUTH_SECRET` nếu secret lộ, (2) bấm nút này, (3) thu hồi token API, (4) kiểm tra và thu hồi link chia sẻ lạ: phiên bị lộ có thể đã tạo một link mở được trang cả năm, và nút này không thu hồi link.
  - Mỗi thay đổi là một batch D1, chỉ ghi khi trang còn trong danh mục.
- **Lý do:** gate đọc quyền từ D1 ở mọi bản deploy, nên 410 có hiệu lực cho cả URL cũ trong tối đa 30 s (thời gian cache quy tắc), không cần chờ deploy.
- **Theo dõi:**
  - Khôi phục D1 bằng Time Travel đưa `revoked_at`, `cred_version` và mật khẩu về giá trị cũ: link và token đã thu hồi sống lại. Sau khi khôi phục phải bấm "Đăng xuất mọi thiết bị khác" (`cred_version` được đặt ít nhất bằng số giây hiện tại nên không trùng số cũ) và thu hồi lại link, token.
  - Trang đổi khách hàng bằng `git push` chỉ được đặt lại quyền khi một lượt đối soát thấy nó. Webhook bị mất thì tới lượt cron (≤ 15 phút), bản mới có thể chạy dưới mức truy cập cũ.
- **Đã loại:** deploy bản thông báo "đã gỡ" (URL bản deploy cũ vẫn còn nội dung; tốn một lượt deploy); giữ `next` trong `sessionStorage` (mất khi GitHub mở app khác).

### D-56 · Token API (T4.7, 13/12/2026)

- **Bối cảnh:** CLI, MCP và workflow deploy gọi API hub mà không có phiên trình duyệt.
- **Lựa chọn:**
  - Token `dhp_…` (256 bit ngẫu nhiên) hiện một lần, D1 chỉ giữ SHA-256. Màn hình Cài đặt cho tạo hai loại quyền: `pages:write`, `deploys:report`.
  - Bảng cho phép tường minh `TOKEN_ROUTES` (`worker/auth/api-token.ts`): route không có trong bảng thì mọi token bị 403, nên route mới mặc định nằm ngoài tầm với của token. Quyền truy cập, mật khẩu, link chia sẻ và chính các token không bao giờ vào bảng này.
  - Request có header `Authorization` chỉ được xét bằng token, không rơi về cookie gửi kèm, và không cần `Origin`. `POST /api/deploys` chỉ nhận token.
  - `last_used_at` ghi tối đa một lần mỗi giờ.
- **Theo dõi:** đổi `OWNER_GITHUB_ID` làm mọi phiên mất hiệu lực nhưng token vẫn chạy; phải thu hồi bằng tay.
- **Đã loại:** kiểm scope ở từng route (quên một route là hở); token có hạn bắt buộc (workflow deploy sẽ chết im lặng).

### D-57 · Deploy trang và báo kết quả (T3.6, 13/12/2026)

- **Bối cảnh:** workflow deploy và webhook cùng bắt đầu từ một push; bên nào xong trước cũng phải ra đúng một phiên bản với đúng trạng thái.
- **Lựa chọn:**
  - Báo cáo `POST /api/deploys` mang cả tree SHA của trang. Hub ghi vào (1) phiên bản của đúng commit; (2) phiên bản hiện tại nếu cùng tree; (3) phiên bản mới nếu hub chưa thấy nội dung này. Đối soát sau đó giữ hàng đã có kết quả thay vì thêm hàng `pending`.
  - Không gắn vào phiên bản **cũ** cùng tree: đó là lần khôi phục nội dung cũ hoặc báo cáo muộn. `failed` của commit khác có cùng nội dung không ghi đè `live`.
  - Workflow `deploy-pages` ở repo nội dung: mỗi trang một job, tối đa 4 job cùng lúc, mỗi slug một hàng đợi, luôn deploy đầu nhánh `main`. Action ghim theo SHA; secret Cloudflare chỉ có ở bước deploy.
  - Workflow không chạy cho tới khi đặt biến `PAGES_PROJECT`, và dừng nếu thiếu `.docs-hub/gate-ref`: deploy với gate cũ nghĩa là trang không được bảo vệ.
  - `.docs-hub/gate-ref` chỉ nhận tag dạng `gate-vX.Y.Z`, không nhận tên nhánh hay SHA. Workflow dừng nếu bản ở tag đó chưa gọi `createGate`: gate tạm trước T3.2 cho mọi request đi qua.
  - Gate mới được thử ở một trang trước: xoá biến `PAGES_PROJECT`, merge thay đổi `gate-ref`, đặt lại biến, deploy riêng trang thử, kiểm tra, rồi mới chạy với `all`.
- **Đã loại:** chỉ khớp theo commit (kẹt `pending` khi HEAD đã sang commit khác); khớp mọi phiên bản cùng tree (khôi phục nội dung cũ sẽ báo `live` trước khi deploy).

### D-58 · CLI `docs-hub` và MCP server (T4.7, T7.1, 13/12/2026)

- **Bối cảnh:** trợ lý AI và máy tính cần đăng trang bằng đúng luật của hub, không thêm thư viện.
- **Lựa chọn:**
  - CLI (`tools/cli`) và MCP (`tools/mcp`) dùng chung `publishPage`, `checkSiteFiles` và client hub; không đổi gì thì không tạo phiên bản. `page.json` đi kèm thay toàn bộ thông tin trang, giống `git push`; tham số thay từng mục.
  - Giao thức MCP viết tay (`protocol.ts`, `stdio.ts`), phục vụ bản `2026-07-28` (không phiên) và `2025-11-25`, `2025-06-18` (qua `initialize`).
  - Rào cho trợ lý AI ở `publish_page`: bắt buộc `mode: create | update`; danh sách `files` thiếu file của bản hiện tại bị từ chối trừ khi `allowRemovingFiles: true`; `directory` phải là đường dẫn tuyệt đối, không phải đường dẫn mạng; hai công cụ ghi khai `destructiveHint` để client hỏi người dùng.
  - Token chỉ đọc từ `DOCS_HUB_TOKEN`, bị từ chối trên dòng lệnh, luôn được che trong output; không đi theo chuyển hướng; chỉ https (trừ localhost).
- **Theo dõi:** (Thay thế bởi D-62) `npx docs-hub` chạy ngoài repo này sẽ tìm gói `docs-hub` trên npm, không phải của dự án. README chỉ cách gọi bằng `node …/bin/docs-hub.js`.
- **Đã loại:** SDK MCP chính thức (cần chủ sở hữu duyệt thêm gói; có thể thay sau, `tools.ts` giữ nguyên); chỉ làm bản giao thức cũ.

### D-59 · Slug tối đa 28 ký tự (13/12/2026)

- **Bối cảnh:** địa chỉ trang là branch alias `<slug>.<pages-project>.pages.dev`. Cloudflare Pages cắt tên nhánh còn 28 ký tự khi tạo alias; tài liệu chính thức không nêu, nhưng nhiều dự án độc lập đã đo được. Slug tới 40 ký tự sẽ khiến hub dẫn tới địa chỉ không tồn tại, và hai slug dài giống nhau 28 ký tự đầu tranh nhau một địa chỉ.
- **Lựa chọn:** `SLUG_PATTERN` tối đa 28 ký tự (`MAX_SLUG_LENGTH`), ở cả hub, CLI, MCP, `prepare-site` và kiểm tra của repo nội dung (ở đó có hiệu lực khi nhánh `feat/deploy-pages` được merge).
- **Lý do:** đổi lúc này không ảnh hưởng trang nào (slug dài nhất đang dùng có 19 ký tự) và không cần bảng ánh xạ slug → alias.
- **Đã loại:** lưu riêng alias thật sau mỗi lần deploy (thêm cột và trạng thái cho một nhu cầu chưa có); giữ 40 ký tự và chờ đo ở T3.7 (lỗi chỉ lộ ra sau khi đã đăng trang thật).
- **Theo dõi:** kiểm lại bằng một nhánh thử dài đúng 28 ký tự khi có Pages project (T1.7).
- Thay phần độ dài slug của quy tắc cũ ở ARCHITECTURE §3.

### D-60 · Màn hình Đăng trang và form thông tin mô tả (T4.1, T4.6, 13/12/2026)

- **Bối cảnh:** đăng trang từ điện thoại với file HTML, thư mục, zip hoặc HTML dán từ trợ lý AI; nội dung là dữ liệu không tin cậy.
- **Lựa chọn:**
  - Giải nén zip bằng fflate trong Web Worker riêng. Đọc mục lục trước, kiểm giới hạn rồi mới giải nén: zip ≤ 100 MiB, giải nén ra ≤ 200 MiB, mỗi file ≤ 25 MiB, tối đa 500 file dùng được (D-53). Mỗi file được giải nén vào vùng nhớ đúng bằng kích thước đã khai, nên zip khai gian không chiếm thêm bộ nhớ. So CRC-32 từng file với mục lục, lệch thì từ chối cả zip: fflate không kiểm CRC và cắt cụt trong im lặng.
  - Dọn đường dẫn (`\` thành `/`, Unicode NFC, bỏ một thư mục gốc chung) và chỉ bỏ qua file rác của hệ điều hành, `.git`; luôn báo cho chủ sở hữu. File bí mật hay tên dành riêng là lỗi, không tự bỏ.
  - Dán cả câu trả lời của AI thì chỉ lấy khối mã HTML. Không có xem trước: HTML đã chọn không bao giờ được render trong origin của hub.
  - Cảnh báo nội dung nhạy cảm chạy trên máy (khoá riêng, token có tiền tố cố định, IPv4 nội bộ), không chặn và không hiện lại token.
  - Nháp giữ trong `sessionStorage` theo tab, không lưu file hay HTML đã dán.
  - Phiên bản gốc đã đổi (`page_changed`): gộp theo từng trường, trường đã gõ giữ nguyên, nêu tên trường bị sửa ở cả hai phía.
- **Đã loại:** API `Unzip` dạng luồng của fflate (đọc theo header từng file, không theo mục lục); `unzip` bất đồng bộ (mở một worker cho mỗi file lớn).
- **Theo dõi:** đăng một file HTML cho trang đang có nhiều file sẽ bỏ các file còn lại (màn hình cảnh báo); chưa thử trên Safari iOS thật.

### D-61 · Gate: một chỗ quyết định, cookie, giới hạn thử mật khẩu (T3.2–T3.5, 13/12/2026)

- **Bối cảnh:** mọi trang đứng sau gate; các trang khác origin nhưng cùng site `pages.dev`, nên trang anh em có thể gửi request kèm cookie và đặt cookie cho cả `<pages-project>.pages.dev`.
- **Lựa chọn:**
  - Toàn bộ gate nằm trong một middleware (`functions/_middleware.ts` gọi `createGate()` ở `src/server/gate.ts`), kể cả `/__hub/*`. Không handler nào chạy được mà chưa qua bước kiểm quyền; `gone`, lỗi cấu hình và lỗi D1 chặn luôn các endpoint.
  - Cookie `__Host-dh`: `1.<kind>.<cred_version>.<hạn>.<id link hoặc 0>.<HMAC>`. Slug được ký nhưng không nằm trong cookie. Hai cookie trùng tên trong một request → coi như không có. `COOKIE_SECRET` cũng là khoá của `ip_hash`, tách bằng tiền tố.
  - Giới hạn thử mật khẩu: 5 lần/15 phút mỗi mạng (IPv4, hoặc /64 của IPv6) và 50 lần/giờ mỗi trang; trừ lượt **trước** khi băm, bằng một câu lệnh nguyên tử. Mật khẩu đúng thì xoá bộ đếm của mạng đó, vì cả văn phòng thường chung một IP. Mạng đã bị chặn không ăn vào 50 lượt của trang.
  - Header thêm cho trang không công khai: `Cross-Origin-Resource-Policy: same-origin`; bỏ `Link`, `ETag`, `Last-Modified`, `Expires`.
  - Form mật khẩu dùng `Referrer-Policy: same-origin`, vì với `no-referrer` trình duyệt gửi `Origin: null` và gate không kiểm được cùng nguồn.
  - E2e chạy `wrangler pages dev` qua `http://127.0.0.1`; gate không phải nới gì cho test.
- **Chấp nhận:** từ 10 mạng trở lên có thể khoá form mật khẩu của một trang tối đa 1 giờ. Chỉ ảnh hưởng người xem mới: ai đã nhập đúng còn cookie 30 ngày, chủ sở hữu vào bằng vé từ hub.
- **Đã loại:** một file function cho mỗi endpoint (dễ hở khi thêm endpoint); chỉ đếm lần sai sau khi băm (nhiều request song song vượt giới hạn); bỏ giới hạn theo trang (mật khẩu tự đặt có thể yếu).
- **Theo dõi:**
  - T1.7: `fail_open` của Pages mặc định là `true`, phải đặt `false` cho cả preview lẫn production.
  - T3.7: đo CPU một lần nhập mật khẩu trên production trước khi dùng mức `password` cho trang thật. Trên máy local một lần băm tốn 15–19 ms trong workerd và 5–7 ms trong Node, nên chưa kết luận được là vừa 10 ms. Số vòng nằm trong từng hash, giảm được mà không cần migration.
  - Bản deploy cũ giữ secret và mã gate cũ: sau khi lộ `COOKIE_SECRET` hoặc vá gate, phải deploy lại mọi trang rồi xoá bản deploy cũ. Suy ra từ tài liệu, chưa thử trên production.

### D-62 · Rào an toàn khi trợ lý AI và CLI đăng trang (T4.7, T7.1, 13/12/2026)

- **Trạng thái:** phần "Lựa chọn" được thay thế bởi D-69. Bối cảnh, đánh đổi, đã loại và theo dõi vẫn đúng.

- **Bối cảnh:** kiểm tra bảo mật D-58: hộp duyệt của trợ lý AI chỉ hiện tham số, không hiện hậu quả. Một lần đăng nhầm thư mục có thể đưa khoá bí mật hoặc cả dự án lên trang mà người khác đang xem.
- **Lựa chọn:**
  - Trang người khác xem được (`password`, `link`, `public`) chỉ đổi khi có `sharedPage: true`. Mức truy cập đọc từ `GET /api/pages` ngay trước khi gửi; trang chưa có trong danh mục coi như đang chia sẻ. CLI in mức truy cập trước khi gửi, không hỏi lại.
  - `check_publish` là công cụ chỉ đọc riêng, thay tham số `dryRun`: người dùng cho phép sẵn lần kiểm tra mà không phải cho phép sẵn lần đăng.
  - File `*.pem`, `*.key`, `*.pfx`, `*.p12` là file bí mật ở mọi nơi (prepare-site, API, màn hình Đăng trang, CLI, MCP).
  - CLI và MCP từ chối thư mục có `.git` ở gốc và tên bắt đầu bằng dấu chấm (trừ `.well-known`, `.nojekyll`). `checkSiteFiles` không cấm tên ẩn, vì trang đăng bằng `git push` được có `.gitignore`.
  - MCP từ chối thư mục đi qua symlink, junction hoặc ổ đĩa ánh xạ, và nêu thư mục thật để gọi lại.
  - Gọi CLI bằng `npx --no -- docs-hub …`: `--no` chặn npm tải gói cùng tên khi máy chưa cài. Rủi ro có cả trong repo này trước khi chạy `npm ci`.
- **Đánh đổi:** chặn cả chứng chỉ công khai `.pem` và file Keynote `.key`; cần thì nén lại hoặc đổi đuôi.
- **Đã loại:** cấm tên ẩn trong `checkSiteFiles` (trang có `.gitignore` sẽ không sửa được thông tin); CLI hỏi lại trước khi gửi (người gõ lệnh là chủ sở hữu).
- **Theo dõi:** tên `docs-hub` trên npm chưa ai đăng ký; giữ chỗ là miễn phí, chủ sở hữu quyết định.

### D-63 · Bản dùng thử trên máy và e2e xuyên suốt (13/12/2026)

- **Bối cảnh:** SPA, hub và gate mới chỉ được kiểm riêng: e2e của SPA giả API, test Worker không có trình duyệt, e2e của gate không có hub. Chưa deploy production được nên chủ sở hữu cũng chưa có chỗ bấm thử.
- **Lựa chọn:**
  - `npm run demo` chạy SPA đã build, hub thật (`createApp`) và gate thật (`createGate()`) trên một D1 local, trong một Worker `apps/hub/worker/demo/index.ts` dưới `wrangler dev`. Chỉ GitHub (repo nội dung, OAuth) và workflow deploy là giả.
  - Một cổng duy nhất: hub ở `http://localhost:<cổng>`, trang ở `http://<slug>.localhost:<cổng>`. Mỗi trang vẫn là một origin riêng như trên production; Chrome và Edge nhận cookie `__Host-` qua http ở đó, nên hub và gate không phải nới gì.
  - Sau mỗi commit, bản dùng thử gửi webhook `push` có chữ ký vào route thật, chờ 5 giây rồi gọi `POST /api/deploys` thật bằng token chỉ có quyền `deploys:report`.
  - Không lọt ra production: config riêng `apps/hub/worker/demo/wrangler.jsonc`, secret là chuỗi giả, host khác `localhost` bị 403, process không ra được mạng. Có test kiểm rằng mã production không import `demo/`, `measure/`, `test/`.
  - `e2e/fullstack.spec.ts` chạy trên đúng bản này, không giả API nào trong trình duyệt.
- **Đã loại:** nhiều process như `e2e/gate` (trang đăng mới không có process sẵn); trang ở các cổng khác nhau của `127.0.0.1` (cookie không phân biệt cổng); biến `DEMO=1` trong entry production (có thể bật nhầm); bỏ qua bước đăng nhập (đó là phần cần kiểm).
- **Chấp nhận:** repo nội dung giả nằm trong bộ nhớ, tắt bản dùng thử là mất những gì đã đăng. `_headers` của trang không được áp dụng.
- **Theo dõi:** chỉ dùng được trên Chrome hoặc Edge của chính máy đang chạy, chưa mở được từ điện thoại. Cookie của `localhost` không phân biệt cổng, nên đăng nhập ở bản dùng thử có thể làm mất phiên đăng nhập của `npm run dev` và ngược lại; không ảnh hưởng dữ liệu.
- Cổng e2e của PWA đổi từ 5183 sang 5181, vì `E2E_GATE_PORT` dùng liền 5 cổng từ 5182.

### D-64 · Trần ghi log cho lượt bị từ chối (T3.2, T2.5, 13/12/2026)

- **Bối cảnh:** gate dùng chung hạn mức 100.000 lượt ghi D1 mỗi ngày với hub. Người lạ gọi liên tục vào trang riêng tư có thể dùng hết hạn mức; khi đó gate không đốt được vé và chủ sở hữu cũng không vào được trang.
- **Lựa chọn:**
  - Lượt bị từ chối (`denied`): trong một isolate, mỗi trang và mạng chỉ ghi 1 hàng mỗi phút.
  - Lượt mở (chủ sở hữu, mật khẩu, link): mỗi trang, mạng và loại chỉ ghi 1 hàng trong 10 phút, tính trên mọi isolate. Một tab tự tải lại mỗi phút tạo 144 hàng một ngày thay vì 1.440.
  - Mọi trang cộng lại tối đa 3 hàng `denied` mỗi phút. Trần này nằm ngay trong câu `INSERT`, vì mỗi trang chạy trong isolate riêng nên đếm trong bộ nhớ không chặn được.
  - Lượt mở trang chỉ ghi khi `Sec-Fetch-Dest` là `document` hoặc không có: trang nạp `<iframe>` liên tục không tốn lượt ghi. `empty` kèm `Sec-Fetch-Mode: navigate` cũng được ghi, vì đó là lượt mở đi qua service worker của trang (22/12/2026). `<iframe>` nạp qua chính service worker đó trông giống hệt nên cũng được xét ghi, nhưng vẫn chỉ 1 hàng trong 10 phút như trên. Nhập sai mật khẩu và vé bị từ chối luôn được xét ghi, vì script tự chọn được header này.
  - Một hàng tốn tới 6 lượt ghi (hàng và hai chỉ mục, lúc ghi và lúc cron xoá). Một ngày xấu nhất:

    | Việc | Lượt ghi |
    | --- | --- |
    | Log từ chối: 3 × 1.440 × 6 | 25.920 |
    | Nhập sai mật khẩu ở 3 trang: 3 × 50 × 24 × 5 | 18.000 |
    | Đồng bộ (D-65): 2.900 chunk × 14 | 40.600 |
    | Còn lại cho vé, lượt mở và hub | 15.480 |

  - Đường dẫn của hàng `denied` cắt còn 100 ký tự, của lượt mở 200 ký tự. Trang đang khoá form mật khẩu thì mạng mới không ghi gì thêm.
  - Cron xoá hàng `denied` sau 14 ngày, các loại khác vẫn 180 ngày. Lượt xoá hàng `denied` chỉ đọc các hàng từ 14 đến 16 ngày tuổi: đọc lại mọi hàng cũ 96 lần một ngày sẽ dùng hết 5 triệu lượt đọc của D1 (D-72).
- **Chấp nhận:** khi đang bị dội, lượt từ chối của người khác có thể không có hàng log. Nhập sai mật khẩu ngay sau khi mở form cũng không có hàng riêng; số lần sai vẫn nằm trong `rate_limits`. Mở nhiều đường dẫn của cùng một trang trong 10 phút chỉ có hàng của đường dẫn đầu.
- **Đã loại:** chỉ đặt trần theo isolate (nhân lên theo số trang); bỏ hẳn log lượt từ chối (mất dấu vết khi có người dò).
- **Theo dõi:** người biết mật khẩu hoặc có link không có trần tổng: khoảng 2.600 lần đăng nhập đúng là dùng hết phần còn lại của ngày. Cách tính lượt ghi lấy từ D1 local và tài liệu, chưa đối chiếu trên production (T3.7).

### D-65 · Lưu snapshot của trang có đồng bộ (T5.2, 13/12/2026)

- **Trạng thái:** đồng bộ vẫn tắt ở mọi trang cho tới T5.6.
- **Bối cảnh:** 30 bản × 20 MB lớn hơn 500 MB của một database D1. Database đầy thì gate không ghi được vé đã dùng và từ chối mọi trang riêng tư.
- **Lựa chọn:**
  - Dùng chung database với gate, có ngân sách cứng: 60 MB mỗi trang, 300 MB mọi trang, tính cả lượt tải lên dở dang. Trang vượt ngân sách thì bỏ lượt dở dang trước, rồi tới bản app tự ghi, rồi tới bản cũ nhất. Tổng vượt thì trả `507` và không xoá dữ liệu của trang nào.
  - Giữ 30 bản hoàn chỉnh, cộng bản đang dùng và bản hub đang chép sang repo sao lưu nếu chúng không nằm trong số đó. Thứ tự ưu tiên ở D-73. Tỉa theo `created_at` sẽ xoá bản thua xung đột ngay khi vừa lưu.
  - Chunk cuối là một transaction: ghi chunk, so với bản mới nhất, đánh dấu xong, tỉa. Nhiều nhất 10 lượt dở dang mỗi trang; cron xoá lượt dở dang quá 1 giờ, tính từ chunk đầu. Chấp nhận: mạng chậm tới mức 20 MB không gửi xong trong 1 giờ (dưới khoảng 6 KB/giây) thì không đồng bộ được, dữ liệu vẫn ở trên máy.
  - Gate kiểm SHA-256 của từng chunk và tổng số byte, không băm lại cả payload. Máy tải về phải tự kiểm checksum.
  - Chunk gửi lại vì mất câu trả lời không ghi gì: giống bản đã lưu thì trả `202` như lần đầu, khác thì `409 other_chunk`.
  - Chunk tối đa 250.000 byte (trước là 1.900.000, D-45). Đo trên máy local đang bận: 9,4 ms CPU cho chunk 250 KB, 25 ms cho chunk 500 KB. Payload 20 MB cần tối đa 81 request.
  - Nhiều nhất 2.900 chunk mỗi ngày UTC cho mọi trang, để đồng bộ không dùng hết lượt ghi D1 của gate (bảng ở D-64). Cả lượt tải lên được tính ngay khi bắt đầu, nên lượt đã bắt đầu luôn gửi tiếp được. 290 chunk cuối chỉ dành cho lượt có tối đa 4 chunk. Lượt tải lên trùng với bản đang dùng mà có thay đổi của chủ sở hữu tính là một chunk, vì nó vẫn ghi vào D1. Hết lượt thì trả `429` kèm `Retry-After` tới 00:00 UTC; dữ liệu vẫn ở trên máy.
  - Lưu dạng chữ thường, không mã hoá: mã hoá cộng băm không vừa 10 ms CPU, và mất khoá là mất mọi bản sao lưu. Ai đọc được D1 thì đọc được dữ liệu của trang.
- **Đã loại:** database D1 riêng cho đồng bộ (thêm một binding và một lần cấu hình Pages, trong khi trần cứng đã đủ bảo vệ gate); khoá upload theo thiết bị (bản mới đẩy mất bản đang gửi dở của cùng máy); chunk dạng BLOB (binding D1 đổi thành mảng số, tốn CPU hơn).
- **Chấp nhận:** một trang chạy script xấu dưới phiên chủ sở hữu có thể dùng hết số chunk trong ngày của mọi trang. Các trang khác đồng bộ lại sau 00:00 UTC, không mất dữ liệu.
- **Theo dõi:** đo CPU một chunk trên production (T3.7, T5.5) trước khi bật đồng bộ; số đo trên máy local chưa chứng minh được là vừa 10 ms.

### D-66 · Snapshot sao lưu không mã hoá (T5.4, 14/12/2026)

- **Bối cảnh:** D-22 chọn chép snapshot dữ liệu ứng dụng sang repo riêng tư `docs-hub-backup`, còn quy tắc cho agent về database lại cấm snapshot vào Git. Dữ liệu trong D1 và trong repo sao lưu đều là chữ thường (D-65).
- **Lựa chọn (chủ sở hữu chốt):** giữ D-22, chép không mã hoá. Hub kiểm repo sao lưu là private trước mỗi lần ghi, không phải thì dừng và báo lỗi. Mật khẩu trang, token và phiên đăng nhập vẫn không bao giờ vào Git.
- **Lý do:** lấy lại dữ liệu bằng tay được ngay, không có khoá để mất. Repo nội dung cùng tài khoản GitHub đã chứa tài liệu của khách nên rủi ro không khác loại.
- **Chấp nhận:** ai vào được tài khoản GitHub thì đọc được dữ liệu. Bản cũ, kể cả của trang đã gỡ, còn trong lịch sử Git cho tới khi xoá bằng tay.
- **Điều kiện đi kèm:** bật xác thực hai lớp cho GitHub; không nhập mật khẩu của khách vào trang ứng dụng.
- **Đã loại:** mã hoá bằng khoá riêng (mất khoá là mất mọi bản sao lưu, tốn thêm CPU của cron); chỉ giữ trong D1 và tải tay (D1 hỏng mà chưa tải thì mất).

### D-67 · Hỏi khi đổi khách hàng của trang (T4.6, 14/12/2026)

- **Bối cảnh:** theo D-41 và D-48, trang đổi `customer` được coi là giao cho khách khác: về `private`, xoá mật khẩu, thu hồi link, xoá snapshot. Sửa một lỗi gõ trong tên khách cũng bị như vậy.
- **Lựa chọn (chủ sở hữu chốt):** khi khách hàng của phiên bản mới khác bản hiện tại, hub hỏi. "Chỉ sửa tên khách" giữ nguyên quyền xem, link và dữ liệu đã lưu. "Giao cho khách khác" đặt lại như D-41. Không chọn sẵn câu nào.
- Thay đổi vào bằng `git push` không có chỗ để hỏi nên vẫn đặt lại, kể cả khi chủ sở hữu lưu tiếp từ hub trước khi danh mục thấy lần push đó; hub nói việc đặt lại trong câu trả lời.
- **Bổ sung sau kiểm tra bảo mật (22/12/2026):**
  - Ngay khi `main` dời (hai trường hợp ở mục sau: trước khi dời), trước mọi lần đọc GitHub, một batch D1 ghi khách mới và đặt lại quyền nếu giao cho khách khác. Thử 2 lần. Không ghi được thì hub nói rõ là chưa đặt lại và bảo đặt trang về Riêng tư ngay; webhook hoặc lượt đối soát đặt lại sau.
  - Trang tạo lại trên slug còn hàng cũ, và trang đã ở đúng khách mới mà chủ sở hữu vẫn chọn giao khách khác, được đặt lại trước khi dời `main`, vì sau đó không lượt đối soát nào thấy việc đổi chủ. Đặt lại không được thì dừng, chưa ghi gì lên GitHub. Lỗi sau bước này thì câu trả lời lỗi vẫn nói quyền đã đóng; riêng trang tạo lại thì không, vì chỉ những gì trang đã xoá để lại bị đặt lại.
  - Câu trả lời chỉ đúng cho hai tên đã hiện trên màn hình. Hub thấy tên khác (có người vừa sửa trang) thì hỏi lại. Đã trả lời "Giao cho khách khác" mà trang vừa được máy khác đổi sang đúng khách đó thì hub vẫn đặt lại.
  - Trang tạo lại trên một slug mà danh mục còn hàng cũ được đặt lại như giao cho khách khác.
  - "Chỉ sửa tên khách" vẫn đặt lại khi danh mục đang ghi một khách khác mà không lần sửa tên nào giải thích: một lần `git push` trước đó đã giao trang cho người khác.
- **Đã loại:** luôn đặt lại (sửa lỗi gõ làm mất dữ liệu); không bao giờ đặt lại (người của khách cũ vẫn vào được trang của khách mới).

### D-68 · Cách chép snapshot sang `docs-hub-backup` (T5.4, 14/12/2026)

- **Bối cảnh:** một snapshot tới 20 MB, nằm trong tối đa 81 hàng `sync_chunks`; mỗi lượt cron chỉ có 10 ms CPU.
- **Lựa chọn:**
  - Trigger riêng `*/5 * * * *` chỉ để sao lưu. Mỗi lượt chép đúng một hàng thành một git blob và ghi tiến độ vào `kv_cache`; lượt chép hàng cuối mới tạo commit. Biểu thức cron lạ thì báo lỗi và không chạy bước nào.
  - Chỉ chép bản mới nhất của từng trang, hai lần bắt đầu cách nhau ít nhất 6 giờ. Trang có lần chép bắt đầu lâu nhất được chép trước. Bản đang chép dở được làm tới xong dù đã có bản mới hơn.
  - Không qua được cùng một hàng sau 12 lượt thì bỏ, nhường trang khác.
  - Mỗi lượt có việc đều hỏi GitHub repo có private không. Không private thì không ghi gì và lượt cron báo lỗi. `GITHUB_BACKUP_REPO` trùng repo nội dung thì bị từ chối.
  - `access.json` mỗi ngày một lần (lượt 03:00 giờ VN): mức truy cập, có mật khẩu hay không, nhãn và hạn của các link chưa bị thu hồi (kể cả link đã hết hạn). Không có hash, salt, token hay `cred_version`.
  - Nút "Tải bản sao lưu" ở Cài đặt: trình duyệt tải từng hàng, kiểm SHA-256 rồi nén. Thiếu dữ liệu của trang nào thì màn hình nêu tên trang đó, tên file có đuôi `-chua-day-du` và trong zip có `CHUA-DAY-DU.txt`.
- **Sức chứa:** 287 hàng một ngày, khoảng 71 MB. Một bản 20 MB cần tối đa 6 giờ 45 phút; thay đổi đến ngay sau khi bắt đầu chép bản trước vào repo sau tối đa 13 giờ 35 phút. Nhiều trang cùng 20 MB và cùng đổi trong ngày thì vượt 24 giờ.
- **Đã loại:** lấy lần sao lưu cuối từ `sync_snapshots` (gate chỉ giữ 30 bản nên mất mốc, trang đó chiếm hết lượt); bỏ bản đang chép khi có bản mới (trang dùng liên tục không bao giờ xong); chép lại ngay mỗi khi có thay đổi (tới 287 commit một ngày cho một trang nhỏ).
- **Theo dõi:** CPU của trigger `*/5` chưa có số đo tin được, xem trên production ở T3.7. Lượt bị dừng không làm hỏng gì nhưng trang đó không tiến được. Chưa chạy với GitHub thật (T1.6).

### D-69 · Cờ của trợ lý AI phải nói đúng điều người dùng đồng ý (T4.7, T7.1, 14/12/2026)

- **Bối cảnh:** kiểm tra bảo mật D-62: cờ `sharedPage: true` chỉ nói "đồng ý" mà không nói đồng ý điều gì, nên trợ lý AI có thể truyền nó sẵn. Khôi phục bản cũ không được kiểm tra gì, và phần quét nội dung bỏ sót nhiều dạng khoá.
- **Lựa chọn:** thay toàn bộ "Lựa chọn" của D-62.
  - Giữ: `check_publish` là công cụ chỉ đọc riêng; CLI và MCP từ chối thư mục có `.git` ở gốc và tên bắt đầu bằng dấu chấm (trừ `.well-known`, `.nojekyll`); MCP từ chối thư mục đi qua symlink, junction hoặc ổ đĩa ánh xạ; gọi CLI bằng `npx --no -- docs-hub …`. File bí mật theo tên có thêm `*.ppk`.
  - Bốn cờ của MCP mang giá trị cụ thể:

    | Cờ | Giá trị | Cần khi |
    | --- | --- | --- |
    | `sharedPage` | `"password"`, `"link"`, `"public"`, `"unknown"` | Trang không ở mức Riêng tư hay Đã gỡ |
    | `allowRemovingFiles` | Số file sẽ mất, hoặc `"unknown"` | `files` thiếu file của bản hiện tại; thư mục hoặc bản cũ làm mất một file HTML hay hơn nửa số file |
    | `allowSecrets` | Đúng danh sách đường dẫn bị nêu | File có khoá riêng, token, hoặc chưa kiểm tra được |
    | `changeCustomer` | `{from, to, as}`: hai tên khách (`null` là không có) và `"rename"` hoặc `"transfer"` | Khách hàng của bản mới khác bản hiện tại, kể cả thêm hay xoá (D-67) |

  - Giá trị thiếu, thừa hoặc khác với trang lúc đó thì từ chối khi chưa ghi gì, nêu giá trị đúng và mọi điểm còn thiếu. Cờ truyền vào khi không có gì cần hỏi cũng bị từ chối. Mức truy cập được đọc lại ngay trước khi ghi.
  - Đổi khách hàng: `check_publish` trả hai tên khách nhưng không có `as`, vì chỉ người dùng trả lời được. CLI dùng `--customer-change rename|transfer` cho `push` và `restore`; thiếu thì dừng trước khi gửi file. Client lấy hai tên như hub (`page.json` của phiên bản mới nhất, danh mục chỉ khi `page.json` đó hỏng) và gửi chúng kèm câu trả lời (`customer`). Hub thấy tên khác thì trả 409 `customer_change_required` với hai tên của nó, chưa ghi gì: CLI nêu hai tên và thoát với mã 1, MCP hỏi lại người dùng. Không công cụ nào tự gửi lại.
  - Kết quả của `push`, `restore`, `publish_page`, `restore_version` nói điều hub đã làm (`accessReset`, có trong `--json` và `structuredContent`), không phải điều đã chọn. `pending` nghĩa là khách cũ có thể vẫn mở được trang cho tới khi hub xử lý xong, nên công cụ bảo mở trang trên hub và đặt về Riêng tư ngay.
  - MCP bỏ ký tự ẩn khỏi mọi chữ và danh sách chữ của `page.json` và danh mục trước khi trả cho model, kể cả trường thêm sau này. Chỉ slug, dự án, khách hàng và `entry` giữ nguyên, vì lời gọi sau phải lặp lại đúng.
  - Quét nội dung (`packages/shared/src/content-scan.ts`, dùng chung cho hub, CLI, MCP) tìm thêm token của chính hub, khoá PGP, khoá PuTTY và khoá PEM nằm trong base64; đọc UTF-16; quét tới 25 MiB. File nén, Office, PDF và file đọc lỗi được báo là "chưa kiểm tra được" thay vì im lặng.
  - File mang đuôi ảnh, phông chữ hay media mà 1024 byte đầu là văn bản cũng được quét, để khoá đổi tên thành `.png` không lọt.
  - Khôi phục được kiểm tra như đăng: so với commit mới nhất của trang (không theo danh mục), quét file mà site hiện tại không có, cùng bốn cờ, và đọc lại commit mới nhất ngay trước khi gửi.
  - File đổi nội dung giữa lúc kiểm tra và lúc gửi thì dừng.
  - `page.json` của thư mục không ghi `customer` trong khi trang có: giữ khách hàng hiện tại và nói rõ. Đây là ngoại lệ duy nhất của quy tắc "`page.json` thay toàn bộ thông tin".
- **Đánh đổi:** trang có PDF hay file nén phải nêu các file đó ở mỗi lần đăng qua trợ lý. Site nhỏ build bằng Vite bị hỏi về file mất ở mỗi bản build, vì tên file đổi.
- **Đã loại:** cờ boolean (không cho người duyệt biết hậu quả); chặn hẳn file có khoá (có trang cần mẫu cấu hình).
- **Theo dõi:** giữa lần đọc lại mức truy cập và lúc commit còn vài giây, chỉ hub mới bịt được. `POST /restore` không nhận `baseTree`: khe hở khi khôi phục còn khoảng một request.

### D-70 · Xem lại và dùng lại dữ liệu cũ của trang (T5.3, 14/12/2026)

- **Bối cảnh:** hai thiết bị cùng sửa thì bản sửa sau thắng, bản thua chỉ còn trong lịch sử (D-65). Chủ sở hữu cần chỗ để xem, tải và lấy lại bản đó.
- **Lựa chọn:**
  - Mục "Dữ liệu đã lưu" ở màn hình trang, hiện khi trang bật đồng bộ hoặc còn bản đã lưu.
  - "Dùng lại" là đổi thứ tự, không chép dữ liệu: `created_at = max(giờ của hub, bản đang dùng + 1)`, `backed_up_at = NULL`. Gate, `sync.js` và cron sao lưu đều chọn bản mới nhất theo `created_at` rồi `id`, nên cùng thấy bản này.
  - Dùng lại được coi như một lần sửa vào lúc đó: thiết bị sửa sau lúc đó vẫn thắng.
  - Chỉ phiên của chủ sở hữu, không có trong `TOKEN_ROUTES`. Danh sách ở màn hình trang chỉ nhận 8 ký tự đầu của `deviceId`; bản sao lưu có đủ.
  - File tải về là dữ liệu nguyên gốc, đã kiểm SHA-256, kiểu `application/octet-stream` để trình duyệt không mở nó trên origin của hub.
- **Đã loại:** chép bản cũ thành snapshot mới (tốn ngân sách 60 MB của trang, không chép nổi 20 MB trong 10 ms CPU); thêm cột đánh dấu bản đang dùng (gate, `sync.js`, cron đều phải đổi theo).
- **Chấp nhận:** sau khi dùng lại, giờ sửa gốc của bản đó không còn.

### D-71 · Công cụ cài đặt production trên máy (T1.6, T1.7, T2.9, 14/12/2026, sửa 22/12/2026)

- **Bối cảnh:** đưa hub lên chạy cần 16 giá trị ở 4 nơi: Worker, Pages production, Pages preview và GitHub App. Ba secret phải giống nhau ở nhiều nơi. Sai một chỗ thì lỗi chỉ hiện khi mở trang; quên Fail closed thì không có lỗi nào báo.
- **Lựa chọn:**
  - `npm run setup -- <lệnh>`: `app-url`, `check` (chỉ đọc), `secrets`, `rotate <TÊN…>`, `pages-fail-closed` (chỉ đọc). Hướng dẫn từng bước ở `docs/SETUP.md`.
  - Công cụ không deploy, không chạy migration, không ghi file. Nó hỏi một lần trước khi gọi ra ngoài và một lần trước khi ghi. `secrets` và `rotate` chỉ chạy khi stdin là terminal: câu "y" từ pipe, script hay trợ lý AI không thay được secret.
  - Secret đi qua stdin của wrangler, không bao giờ là tham số dòng lệnh; mọi chữ in ra đi qua bộ lọc che secret. Sau một câu trả lời ẩn, phần còn lại của đoạn dán trong 200 ms bị bỏ, không tới shell. Chủ sở hữu chỉ dán client secret của App và một API token Cloudflare (Pages) để đọc Fail closed; wrangler luôn ghi bằng lần `wrangler login`, không bằng token đó.
  - Chạy lại `secrets` không thay secret đang dùng; chỉ `rotate` mới thay, và `rotate` từ chối khi nơi dùng secret (Worker, hoặc preview với `COOKIE_SECRET`) chưa có nó: Worker chưa tồn tại, hay wrangler đăng nhập nhầm tài khoản, thì không ghi gì. Nơi bắt đầu dùng secret được ghi sau cùng, nên dừng giữa chừng không làm hỏng gì đang chạy.
  - `pages secret bulk` của wrangler PATCH đúng `deployment_configs` có `fail_open`, nên sau mỗi lần ghi vào Pages công cụ tự đọc lại Fail closed của cả hai môi trường.
  - Giá trị được chính các hàm đọc cấu hình của hub và gate kiểm trước khi gửi. Client secret chỉ được coi là đúng khi GitHub trả lời đúng mã chứng minh điều đó (404); mã khác là "chưa kiểm được".
- **Secret nào kéo theo việc gì:**
  - Lộ `GRANT_SECRET` thì thay cả `COOKIE_SECRET`: người có nó tự ký được vé và đổi lấy cookie chủ sở hữu 7 ngày.
  - Lộ `BETTER_AUTH_SECRET`: thay nó rồi làm các bước khẩn cấp của D-55 (đăng xuất mọi thiết bị khác, thu hồi mọi token API, kiểm tra mức truy cập và link chia sẻ lạ của từng trang).
  - Lộ `CLOUDFLARE_API_TOKEN` (Pages: Edit): token đó deploy được code có binding D1, tức đọc và ghi được toàn bộ D1 của hub (token API, link chia sẻ, mức truy cập), đọc được ba secret của gate, đổi được `HUB_URL` và tắt được Fail closed. Phải thay cả ba secret của gate, chạy lại `secrets` để ghi lại `HUB_URL`, làm các bước khẩn cấp của D-55 hoặc khôi phục D1 về trước lúc lộ, deploy lại mọi trang, xoá mọi bản deploy cũ và lạ, rồi đọc lại Fail closed.
  - Lộ khoá riêng của App: người có khoá ghi được repo nội dung, nên sửa được `.docs-hub/gate-ref` và `scripts/` mà workflow deploy chạy cùng token Cloudflare. Token cài đặt đã cấp sống tới 1 giờ. Thấy commit hay lượt Actions lạ thì xử lý như lộ `CLOUDFLARE_API_TOKEN` và thay `HUB_DEPLOY_TOKEN`.
  - Khôi phục D1 bằng Time Travel làm sống lại phiên, token, link và mật khẩu đã thu hồi hay đã đổi sau mốc đó: làm lại các bước khẩn cấp của D-55 và đặt lại các mật khẩu đã đổi.
  - `wrangler rollback` đưa secret cũ trở lại, và chạy không qua terminal thì nó tự trả lời "có" cho mọi câu hỏi. Rollback và xoá bản deploy cũ do chủ sở hữu tự chạy trong terminal; không rollback về trước một lần thay secret vì bị lộ.
- **Gate mới:** đổi `.docs-hub/gate-ref` deploy mọi trang cùng lúc. Quy trình: xoá biến `PAGES_PROJECT`, merge `gate-ref`, đặt lại biến, deploy riêng `trang-thu`, kiểm tra, rồi mới `all`. Tag phải chứa gate thật (`apps/gate/functions/_middleware.ts` gọi `createGate`); bản trên `main` trước T3.2 cho mọi request đi qua.
- **Đã loại:** GitHub App manifest flow (cần một server nhận mã ở localhost); tự bật Fail closed và tự xoá bản deploy cũ (chủ sở hữu bấm, công cụ chỉ đọc lại); ghi `.dev.vars`.
- **Chấp nhận:** Cloudflare không cho đọc giá trị secret, nên `secrets` chỉ so được tên. `rotate` dừng giữa chừng thì phải chạy lại.
- **Theo dõi:** chưa chạy với tài khoản GitHub và Cloudflare thật; chưa xác nhận `pages secret bulk` có giữ `fail_open` không (công cụ đọc lại nên sẽ thấy); chưa xác nhận một token chỉ có Pages: Edit có deploy được binding D1 không (hướng dẫn coi như được).

### D-72 · Kiểm tra bảo mật cuối M2–M3 (T3.8, 22/12/2026)

- **Bối cảnh:** `security-auditor` đọc lại toàn bộ hub và gate trước lần deploy đầu tiên, ở năm vị trí: người lạ, người có link hoặc mật khẩu, trang có script xấu, phiên hub bị lộ, token bị lộ. Không có lỗi nghiêm trọng hay cao.
- **Đã sửa:**
  - Vé lấy trước khi bấm "Đăng xuất mọi thiết bị khác" vẫn đổi được cookie chủ sở hữu 7 ngày sau đó. Gate nay từ chối vé có `iat` ≤ `cred_version` của trang. Vé ký đúng giây đăng xuất cũng bị từ chối; mở lại từ hub là được.
  - Asset server của Pages giữ mỗi file đã phục vụ một tuần, khoá theo cả URL, và dùng bản đó trước khi trả 404. File đã bỏ khỏi trang, hay file của trang cũ cùng slug, vì vậy vẫn đọc được. Gate nay thêm `__hub_deploy=<commit>` vào request gửi cho asset server, nên mỗi lần deploy có khoá riêng, rồi bỏ phần này khỏi `Location` khi chuyển hướng.
  - Log lượt mở có thể dùng hết lượt đọc D1 mỗi ngày: xem D-64.
  - Bước khẩn cấp ở D-55 có thêm việc kiểm tra link chia sẻ lạ. Worker hub tắt `preview_urls` để bản cũ không còn chạy với D1 production.
- **Chấp nhận:**
  - Service worker của một trang thấy được vé chủ sở hữu của **chính trang đó**. Trang có script xấu có thể gửi vé ra ngoài và giữ quyền chủ sở hữu của trang đó 7 ngày; trang khác và hub không bị ảnh hưởng. Ba trang hiện có dùng service worker riêng nên không chặn hẳn. Gặp trường hợp này: gỡ trang rồi đặt trở lại (tăng `cred_version`), sau đó xoá dữ liệu trang web trên các máy đã mở.
  - Một trang có script xấu đặt được nhiều cookie lớn cho cả `<pages-project>.pages.dev`, làm trình duyệt đó không mở được trang nào. Hub và dữ liệu không bị ảnh hưởng. Cách sửa: xoá cookie của `pages.dev` trong trình duyệt.
  - Ai gửi đủ 100.000 request trong một ngày thì hub và mọi trang ngừng tới 07:00 sáng giờ Việt Nam. Gói Free không có cách chặn; nhờ fail closed, lúc đó không trang nào bị lộ.
- **Đã loại:** chặn mọi service worker (hỏng ba trang hiện có); thêm trường trong `page.json` để cho phép service worker từng trang (chưa làm, chủ sở hữu quyết định).
- **Theo dõi:** cache của asset server chỉ có trên production; test dùng bản giả dựng theo mã của nó. Kiểm lại ở T3.7: đăng bản bỏ một file, file đó phải trả 404.

### D-73 · Khôi phục dữ liệu trên thiết bị khác và xử lý xung đột (T5.3, 22/12/2026)

- **Trạng thái:** đồng bộ vẫn tắt ở mọi trang cho tới T5.6.
- **Bối cảnh:** `sync.js` phải thay localStorage và IndexedDB của một app đang chạy mà không biết gì về app đó. App có thể ghi lại dữ liệu cũ đang giữ trong bộ nhớ, tab có thể bị đóng giữa chừng, đồng hồ hai máy có thể lệch.
- **Nguyên tắc:** thay đổi mà chủ sở hữu thật sự làm không thua, và không bị đẩy khỏi lịch sử, vì những lần app tự ghi.
- **Lựa chọn:**
  - **Ghi dữ liệu trong một lượt tải trang riêng, trước khi app chạy.** Lượt 1 quyết định, tải bản mới, kiểm checksum và lưu quyết định. Lượt 2 chặn app, so lại dữ liệu rồi ghi. Lượt 3 app chạy với dữ liệu mới.
  - **Lưu quyết định trước, ghi sau.** Bản ghi `restore` giữ cả dữ liệu mới lẫn dữ liệu cũ của máy. Dấu `phase` được lưu trước lần ghi đầu tiên: chưa có dấu nghĩa là chưa ghi dở gì, nên bỏ được.
  - **So lại ngay trước khi ghi.** Dữ liệu đã khác lúc quyết định thì bỏ lần khôi phục này, lần mở sau quyết định lại. Sau 3 lần liên tiếp, trang chạy với dữ liệu của máy và có thông báo.
  - **Bản mới hơn thắng, theo lúc chủ sở hữu sửa.** Một lần ghi là của chủ khi có thao tác thật (chạm, gõ, thả, dán, hoặc trả lời một hộp thoại `alert`/`confirm`/`prompt` mà trình duyệt thật sự hiện, tức lệnh gọi chặn từ 200 ms) trong 10 giây trước đó. Dữ liệu app tự ghi mang thời điểm "bản gốc + 1 ms". Hai bản cách nhau dưới 1 giây thì coi như giữa chúng không có thay đổi nào của chủ.
  - **Xoá hết và quay lại cũng là sửa.** Dữ liệu rỗng có thời điểm sửa là việc của chủ; trình duyệt tự xoá dữ liệu thì xoá luôn thời điểm đó. Dữ liệu trùng với một bản **cũ hơn bản gốc**, hoặc với bản của **máy khác** có trước lúc sửa, là một thay đổi chưa ai có. Trùng với chính bản gốc, với bản máy này gửi sau bản gốc, hoặc với một bản có từ lúc sửa trở đi thì không phải thay đổi. Lúc sửa luôn được tính là sau bản gốc, kể cả khi đồng hồ máy bị lùi.
  - **Bản thua được tải lên lịch sử trước**, kể cả khi một bản cũ trong lịch sử có cùng nội dung: bản cũ đó có thể sắp bị tỉa. Tải lên không được thì không ghi đè gì.
  - **Cột `edited`** ở `sync_snapshots`: bản có thay đổi của chủ, và mọi bản thua vừa tải lên (có thể là bản duy nhất). Khi tỉa còn 30 bản: bản vừa lưu, 3 bản mới nhất không `edited`, các bản `edited`, rồi `id` lớn. Nhờ vậy app tự lưu bao nhiêu lần cũng chỉ chiếm 3 chỗ.
  - **Trang bị đặt lại** (gỡ, hoặc giao cho khách khác): hub ghi dấu `sync:reset:<slug>` trong cùng batch xoá snapshot. Máy còn dữ liệu từ trước đó không gửi và không khôi phục gì, mà hỏi chủ: giữ cho trang hiện tại, hay xoá khỏi máy. Máy trống, hoặc có đúng dữ liệu mới nhất, thì không hỏi. Thay đổi làm khi máy chưa biết lần đặt lại, kể cả xoá hết, là của trang cũ: không được gửi như một lần sửa. Máy quên bản gốc của trang cũ, nên sau đó tính như máy chưa từng đồng bộ (bảng dưới). Gate từ chối bản tải lên chưa biết dấu mới (`409 page_reset`).
  - **Dùng lại bản cũ trên hub (D-70)** tính như một lần sửa vào lúc đó, kể cả khi đó là bản gốc của máy. Chỉ thay đổi sau lúc đó mới thắng. Gate lưu `created_at = min(giờ máy gửi, max(giờ gate, bản đang dùng + 1))`, không bao giờ nâng cao hơn giờ máy gửi.
  - **Dữ liệu chưa từng đồng bộ:**

    | Dữ liệu trên máy | Kết quả |
    | --- | --- |
    | Trống, hoặc app tự tạo và chưa ai dùng | Thua mọi dữ liệu thật |
    | Máy bắt đầu trống, chủ đã sửa, gate đã có dữ liệu thật | Vào lịch sử, có thông báo |
    | Có từ trước khi bật đồng bộ, gate chưa có dữ liệu thật | Thắng |
    | Có từ trước khi bật đồng bộ, gate đã có dữ liệu thật | Vào lịch sử, có thông báo |

  - **Không tải lại trang đang dùng.** Trang đã mở quá 10 giây và đã có thao tác thì chỉ hiện thông báo kèm nút "Tải lại trang".
  - **Lỗi lặp lại:** từ lần thứ hai có nút "Mở trang, không đồng bộ lần này". Sau đó không bao giờ ghi bản khôi phục dở dang đè lên máy; dữ liệu trên máy vào lịch sử, và nếu trang đã bị đặt lại thì hỏi chủ.
- **Đã loại:** ghi dữ liệu ngay trong trang đang mở (app ghi đè lại khi rời trang); `navigator.userActivation` (giữ mãi sau cú chạm đầu, trình duyệt cũ không có); đoán `edited` từ thời điểm (sai khi hub dùng lại bản cũ); gate tự nâng bản tải lên lên trên bản đang dùng (làm thay đổi cũ thắng bản chủ vừa dùng lại, trái D-70); hỏi người dùng chọn bản nào khi xung đột (PRD muốn tự quyết và giữ bản thua).
- **Chấp nhận:**
  - App lưu chậm hơn 10 giây sau thao tác cuối thì lần ghi đó bị coi là app tự ghi: vẫn được đẩy, nhưng có thể thua và bị tỉa trước.
  - Trình duyệt bị tắt trong khoảng 2 giây sau khi sửa: dữ liệu còn trên máy nhưng mất thời điểm sửa, nên có thể thua một bản cũ hơn. Nó vẫn vào lịch sử.
  - Khôi phục để lại bản sao đầy đủ của dữ liệu trên mọi máy mà chủ mở trang. Đăng xuất không xoá bản sao đó.
- **Theo dõi:** chưa thử trên iPhone và Android thật, và với snapshot gần 20 MB (T5.5, T6.3).

### D-74 · Trang khai dữ liệu không đồng bộ trong `page.json` (T5.6, 22/12/2026)

- **Trạng thái:** chủ sở hữu duyệt trường mới ngày 22/12/2026. Chưa trang nào khai `syncExclude` cho tới khi xong "Thứ tự triển khai" ở dưới. **Thay thế một phần bởi D-80:** form đăng phiên bản mới tự hỏi trước khi xoá bản dữ liệu, và lần triển khai đầu không cần bước kiểm gate.
- **Phạm vi:** chỉ P1, P5 và P7 có thể cần trường này. P3 thành trang chỉ đọc và P8 không cần đồng bộ (chủ quyết định 22/12/2026), nên cả hai không bật `sync`. Trang có mã PIN hay khoá riêng phải khai tên trước hoặc cùng lúc bật `sync: true`.
- **Bối cảnh:** `sync.js` chép toàn bộ localStorage và IndexedDB của trang. Danh sách loại trừ mặc định chỉ biết các SDK đăng nhập phổ biến (D-45); trang có mã PIN hay khoá riêng phải tự khai. Snapshot nằm trong D1 và repo sao lưu dưới dạng chữ thường (D-65, D-66). Một `page.json` thiếu tên có thể đến từ tab cũ, CLI cũ, phiên bản cũ hay một lần `git push` quên: hub không phân biệt được quên với cố ý bỏ.
- **Nguyên tắc:** không chắc thì dừng đồng bộ, không gửi. Trang vẫn chạy, dữ liệu ở lại máy.
- **Lựa chọn, danh sách:**
  - **Trường `syncExclude`** (tuỳ chọn): `{ localStorage?: string[], indexedDB?: string[] }`. Mẫu glob, `*` khớp mọi chuỗi, phải khớp trọn tên, phân biệt hoa thường, tối đa 50 mẫu × 200 ký tự mỗi danh sách, so theo Unicode NFC. `{}` cũng như không có trường. Giới hạn, luật giữ tên và cách tính dấu vân tay nằm ở một file, `packages/shared/src/sync-exclude.ts`.
  - **`prepare-site` ghi danh sách** vào thuộc tính `data-sync-exclude` của thẻ `sync.js` khi `sync: true`, chỉ gồm ký tự ASCII. Không có danh sách thì thẻ giống hệt trước. Thẻ `sync.js` thứ hai trong cùng trang không chạy.
  - **Bản có `sync: true` không bỏ được tên nào.** Danh sách có hiệu lực là hợp của danh sách hub đang giữ, danh sách trong `page.json` hiện tại và danh sách mới gửi lên, dù thay đổi đến bằng đường nào và dù trước đó trang có đồng bộ hay không.
  - **Bỏ một tên:** đăng một bản `sync: false` mà danh sách đã không còn tên đó, rồi mới đăng bản bật lại. Khôi phục phiên bản không bao giờ bỏ tên, kể cả khi bản cũ tắt `sync`: bản cũ không biết những tên thêm sau nó. Bỏ tên rồi thì phần đó thành dữ liệu chung của các thiết bị; CLI và MCP nói điều này.
  - **Đăng, sửa thông tin và khôi phục qua hub** (form, CLI, MCP): hub tự ghi danh sách hợp vào `page.json` và nêu các tên được giữ (`keptExclusions`).
  - **`git push` thiếu tên:** danh mục giữ danh sách hợp, trang đã deploy mang danh sách ngắn hơn, gate thấy hai dấu vân tay khác nhau và trả `412`. Màn hình của trang nói tên nào thiếu; lưu lại form thông tin là đủ, không cần đổi gì.
- **Lựa chọn, bản dữ liệu hub đang giữ:**
  - **Thêm tên thì hub xoá mọi snapshot của trang**, kể cả lượt tải lên dở dang, dù `sync` bật hay tắt. Trang có snapshot hoàn chỉnh thì hub hỏi trước: `409 copies_deletion_required` kèm các tên, chưa ghi gì; gửi lại với `deleteCopiesFor` đủ các tên đó thì hub làm. Form sửa thông tin, hộp thoại khôi phục, CLI (`--delete-copies`) và MCP (`allowDeletingCopies`, đúng từng tên) hỏi chủ; form đăng trang và nút lưu trữ chỉ sang form sửa thông tin. Không hỏi khi giao trang cho khách khác, vì dữ liệu của khách cũ bị xoá trong mọi trường hợp, và không hỏi về tên `page.json` đã có sẵn. Hub mất ghi chép về danh sách của trang thì hỏi về **mọi** tên.
  - **`git push` thêm tên thì hub xoá mà không hỏi**: lúc hub biết thì commit đã nằm trên `main`. Danh sách ngắn đi thì hub không xoá gì.
  - **Bản sao trong `docs-hub-backup` vẫn còn** sau khi hub xoá; mọi chỗ hỏi đều nói rõ. Sao lưu hỏi lại D1 trước khi dời `main` của repo đó: snapshot đã bị xoá thì không commit.
  - **Sau khi xoá, các thiết bị gửi lại phần được phép**, với thời điểm sửa cũ, nên thiết bị có dữ liệu mới nhất vẫn thắng dù mở sau.
- **Lựa chọn, gate:**
  - **Gate từ chối trang dùng danh sách khác với hub.** `sync.js` gửi dấu vân tay của danh sách (16 ký tự hex) khi hỏi trạng thái và trong từng chunk. Khác với dấu hub đang giữ thì `412 exclude_changed`: đồng bộ tắt trong lượt mở đó, thời điểm sửa vẫn được ghi.
  - **Mọi trang bật `sync` có một hàng `sync:exclude:<slug>` trong `kv_cache`, kể cả khi danh sách trống.** Không có hàng, hoặc hàng không đọc được, thì gate cũng trả `412`. Nhờ vậy `kv_cache` bị xoá trắng không mở đường cho một trang mở từ HTML cũ gửi phần đã khai.
  - **Hàng bị mất tự trở lại.** Lượt đối soát so lại mọi trang (con trỏ HEAD cũng nằm trong `kv_cache`, nên mất cùng lúc) đọc `page.json` của trang bật `sync` mà thiếu hàng rồi ghi lại hàng, tối đa 10 trang mỗi lượt. Nó không đổi phiên bản, không đổi thời điểm cập nhật và **không xoá snapshot**: tên của phiên bản này đã được xử lý khi nó vào danh mục, và thiếu hàng thì gate không nhận thêm gì.
  - **Hai khoá đổi tên:** `catalog:content-head:2` và `catalog:invalid-trees:2`. Hub cũ coi `page.json` có trường mới là sai và nhớ lại điều đó; với khoá mới, hub so lại mọi trang một lần, đọc lại những `page.json` từng bị coi là sai và ghi hàng cho các trang đã bật `sync` từ trước. Hai hàng cũ không ai đọc nữa.
- **Lựa chọn, trang bị xoá rồi trở lại:**
  - **Trang bị xoá khỏi repo để lại danh sách của nó.** Khôi phục một phiên bản ghi các tên đó lại vào `page.json`. Trang trở lại bằng `git push` mà thiếu tên thì dừng đồng bộ cho tới khi `page.json` ghi các tên đó, hoặc có một bản tắt `sync` trước. Thiết bị chọn "Giữ dữ liệu" vì vậy không gửi phần đã khai.
  - **Trang tạo lại qua hub** bắt đầu với danh sách của chính nó, ghi đè danh sách để lại. Sau đó khôi phục một phiên bản của trang trước thì hub không còn nhớ tên cũ: phải tự xem lại danh sách.
  - **Sau khi trang bị đặt lại**, thiết bị được hỏi cả khi thứ còn lại trên máy chỉ là dữ liệu bị danh sách của trang loại trừ. "Xoá khỏi máy này" xoá cả phần đó, chỉ giữ nơi SDK đăng nhập để token.
- **Chi phí:**
  - Phần bị loại trừ không có bản sao nào ngoài thiết bị: mất máy là mất.
  - Thêm một tên là mất toàn bộ lịch sử dữ liệu của trang trên hub (tới 30 bản). Bỏ một tên cần hai lần đăng.
  - Mỗi trang bật `sync` thêm 1 hàng `kv_cache`. Mỗi lần đăng qua hub thêm 2 câu đọc D1; mỗi lượt cập nhật danh mục thêm 1 câu đọc và 1 câu ghi (3 câu khi có trang khai danh sách) trong batch cũ. Gate đọc hàng này trong câu lệnh đang có.
  - `sync.js` dài 41.068 byte (khoảng 15,4 KB gzip); trần trong test là 44.000 và 16.384 byte.
- **Đã loại:** `{}` nghĩa là "bỏ hết" (form và CLI lược bỏ object trống); để CLI và MCP tự giữ danh sách (CLI cũ thì không giữ); cột mới trong `pages` (cần migration); lọc phần bị loại trừ khỏi snapshot cũ (tới 20 MB, không đọc nổi trong 10 ms CPU); coi trang không có hàng là trang chưa từng có danh sách (mất `kv_cache` là lộ).
- **Chấp nhận:**
  - **Tên dữ liệu không phải là bí mật.** Tên nằm trong `page.json` và trong thẻ `sync.js` của mọi file HTML. Giao trang cho khách khác thì tên dữ liệu của khách cũ (không có giá trị nào) vẫn còn ở cả hai chỗ, và người xem của khách mới đọc được chúng trong mã nguồn trang. Vì vậy không đặt tên khách hay thông tin riêng vào tên khoá. Muốn tên biến mất thì phải bỏ tên như ở trên, và khi đó phần ấy trên các thiết bị không còn được loại trừ.
  - **`kv_cache` bị xoá trắng:** không có code nào làm việc này, chỉ xảy ra khi có người sửa D1 bằng tay, nên **đừng xoá tay bảng `kv_cache`**. Mọi trang bật `sync` dừng đồng bộ tới lượt đối soát kế tiếp (cron 15 phút hoặc một lần push), và snapshot của trang không đổi trong lượt đó còn nguyên. Những thứ không tự trở lại:
    - tên mà một `git push` trước đó đã quên, danh sách của trang đã bị xoá khỏi repo, và danh sách của trang đang tắt `sync` (bản bật `sync` sau đó mà thiếu tên thì không bị chặn);
    - nếu một `git push` đổi trang trước khi hàng trở lại: bản quên tên thì tên đó mất và phần đã khai có thể bị gửi lên; bản còn đủ tên thì mọi tên bị coi là mới, nên hub xoá các bản dữ liệu mà không hỏi. Đăng qua hub trong lúc đó thì hub hỏi về mọi tên trước;
    - dấu đặt lại của trang (`sync:reset:<slug>`): thiết bị chưa mở trang từ lần đặt lại đó sẽ không được hỏi, và gửi lên dữ liệu của trang trước, trừ phần đã khai.
  - Chỉ mất các hàng `sync:exclude:*` mà con trỏ HEAD còn (sửa D1 bằng tay) thì các trang dừng đồng bộ tới lần đổi kế tiếp trên `main`.
  - Trang có `page.json` sai ở bản mới nhất thì hàng chưa ghi lại được: trang dừng đồng bộ cho tới khi `page.json` được sửa.
  - Trang tạo lại qua hub mà hub ghi danh mục lỗi sau khi dời `main`: lượt đối soát coi đó là trang cũ trở lại, nên trang dừng đồng bộ và hiện tên cũ là thiếu, cho tới khi chủ lưu form thông tin hoặc đăng một bản tắt `sync` trước.
  - Một bản `sync: false` thiếu tên thì bỏ tên đó, dù là cố ý hay do CLI cũ không biết trường này. Trước khi bật lại `sync` nên xem lại danh sách.
  - Hai lần `git push` (tắt rồi bật) giữa hai lượt đối soát thì hub chỉ thấy bản cuối và giữ tên cũ: trang dừng đồng bộ, không lộ gì.
  - **`deleteCopiesFor` không chứng minh rằng chủ đã đồng ý.** Ai có token API ghi được trang thì cũng gửi được nó. Câu hỏi chặn việc xoá do vô ý, không chặn người cố ý; người đó vốn cũng thêm được tên bằng `git push`.
  - **Sau khi hub xoá snapshot, dữ liệu không rõ tuổi mang giờ hiện tại** (vài chữ gõ trên máy mới, máy chưa đồng bộ lần nào). Nó có thể thắng một bản sửa thật trước đó; bản thua vào lịch sử, không mất.
  - Máy chỉ còn đúng khoá vừa được thêm vào danh sách, vì chủ đã xoá phần khác và đã gửi: sau khi hub xoá snapshot, dữ liệu cũ của máy khác trở lại máy này.
  - Khôi phục đang ghi dở trên một máy đúng lúc một bản `git push` quên tên được deploy: lần mở sau làm nốt theo danh sách ngắn hơn, nên phần từng bị loại trừ trên máy đó bị xoá.
  - Snapshot bị xoá đúng giữa lần sao lưu hỏi D1 cuối cùng và lúc GitHub dời `main` vẫn vào repo sao lưu. Bản đã commit còn trong lịch sử Git, và ở `snapshots/<slug>/latest` cho tới lần chép kế tiếp.
  - Bản dữ liệu đầu tiên của trang tới đúng lúc hub đang ghi commit có thêm tên thì bị xoá mà không hỏi; thiết bị gửi lại ở lần mở sau.
  - Từ lúc đổi danh sách tới khi deploy xong, trang không đồng bộ. Deploy hỏng, hoặc trang có service worker riêng còn trả HTML cũ, thì đồng bộ tắt cho tới khi trang mới được tải. Tab đang mở không có thông báo.
- **Thứ tự triển khai:** deploy hub → đợi một lượt cron (15 phút) để hub ghi hàng cho các trang đã bật `sync` → đưa gate mới tới mọi trang → kiểm từng trang có `sync: true` đã chạy gate mới (`docs/SETUP.md`, "Cập nhật về sau", bước 8) → mới khai `syncExclude` đầu tiên. Gate cũ không so danh sách: khai tên cho một trang còn chạy gate cũ thì hub xoá các bản dữ liệu, nhưng trang lại gửi phần vừa khai lên, và lần deploy đúng về sau không xoá nó nữa. Lỡ gặp thì sau khi deploy đúng, thêm một tên bất kỳ chưa dùng: hub xoá các bản dữ liệu thêm lần nữa. Hub không tự kiểm được bước này vì báo cáo deploy không có phiên bản gate.
- **Theo dõi:** chưa thử với gate thật trên Cloudflare, một lượt deploy thật và repo sao lưu thật; chưa đo CPU trên production của webhook, của commit và của gate sau khi thêm phần này (T3.7). Repo nội dung còn cần schema mới và hướng dẫn trong `pages/README.md`.

### D-75 · Hub đọc bản cũ lấy từ Vercel thẳng từ Git (T6.1, 22/12/2026)

- **Bối cảnh:** D-46 đưa 12 bản cũ của P1 và 1 bản của P3 vào repo nội dung trên một nhánh mà commit cuối trả trang về đúng bản đang chạy, rồi merge. Hub liệt kê phiên bản bằng `GET /commits?path=pages/<slug>`. Như `git log -- <path>`, API này bỏ qua một nhánh khi thư mục ở commit merge giống hệt cha thứ nhất, nên trên `main` nó trả về 0 bản cũ. D-46 và PLAN định nạp các bản đó vào `page_versions`.
- **Lựa chọn:** không nạp `page_versions`. Trong repo nội dung, thêm một commit có hai cha (`main` và đầu nhánh lịch sử cũ) và có thêm `pages/<slug>/VERSIONS.md`. Thư mục trang khác cả hai cha nên GitHub đi theo cả hai nhánh. PR đó phải merge bằng merge commit. Hub đã đọc nguồn và ngày deploy từ trailer của từng commit nên không phải sửa code.
- **Lý do:** Git vẫn là nơi duy nhất giữ lịch sử; danh sách, so sánh, khôi phục, CLI và MCP dùng chung một nguồn; không phải ghi D1 production, không có bảng nào phải giữ khớp với Git.
- **Đã loại:** nạp `page_versions` nguồn `import` rồi trộn vào danh sách (thêm code, thêm một lần ghi D1, và phân trang của GitHub không biết các hàng đó); gọi GitHub thêm một lần từ đầu nhánh cũ (hub phải biết trước SHA); viết lại `main` (D-33).
- **Thay cho** câu cuối của mục "Lựa chọn" ở D-46 ("Hub nạp `page_versions` nguồn `import`…"). Trang không còn bản cũ nào trên Vercel (P2, P4, P5, P6) hoặc có lịch sử trong repo app (P7, P8) thì bản đầu tiên trên hub là commit sao lưu bản đang chạy (T1.3).

### D-76 · Chuyển dữ liệu của app bằng file, không deploy trang trợ giúp (T6.2, 22/12/2026)

- **Bối cảnh:** dữ liệu của P1 và P5 nằm trong localStorage của địa chỉ cũ. PLAN định deploy tạm một trang trợ giúp lên từng project Vercel cũ để đẩy dữ liệu sang hub. Cách đó đụng vào project đang chạy, cần đồng ý từng lần, cần một đường nhận dữ liệu ở hub, và service worker của P1 có thể giữ lại trang trợ giúp.
- **Lựa chọn:** ở địa chỉ cũ, chủ chạy một đoạn mã chỉ đọc (Console trên máy tính, dấu trang trên điện thoại) để lưu dữ liệu ra file. Ở địa chỉ mới, P1 và P5 có mục **Dữ liệu** để nhập file đó, và để xuất về sau. Trang kiểm file bằng đúng các quy tắc nó dùng khi đọc dữ liệu của mình, chỉ hiện nội dung file dưới dạng chữ, hỏi trước khi thay và cho lưu dữ liệu đang có. Nhập là thay toàn bộ, không gộp. P3 xuất kết quả theo hướng dẫn riêng; P7 có sẵn xuất và nhập trong app.
- **Lý do:** không deploy gì lên Vercel, không gửi dữ liệu qua mạng, không thêm đường ghi nào vào hub; nút xuất và nhập còn dùng được cho sao lưu tay về sau.
- **Đã loại:** trang trợ giúp trên project cũ (như trên); gộp hai bộ dữ liệu (không biết bản nào đúng khi cùng một giao dịch khác nhau); đọc thẳng dữ liệu của địa chỉ cũ từ địa chỉ mới (trình duyệt không cho).
- **Giới hạn:** app đã cài lên màn hình chính iPhone có kho dữ liệu riêng, tách khỏi Safari, và chưa có cách xuất nào đã thử được. Chưa thử đoạn mã trên điện thoại thật.

### D-77 · Repo ứng dụng tự đăng bản build (T6.5, 22/12/2026)

- **Bối cảnh:** P7 và P8 có bước build trong repo riêng. Mỗi bản mới phải tải lên bằng tay. Mã của ứng dụng và thư viện của nó chạy trong GitHub Actions nên không được thấy token của hub.
- **Lựa chọn:**
  - Reusable workflow `publish-app.yml` trong repo docs-hub, cộng một workflow mẫu ngắn mà repo ứng dụng chép về. Job `build` chạy mã ứng dụng và không có secret. Job `publish` có token nhưng không chạy mã ứng dụng, chỉ đọc artifact của cùng lần chạy.
  - Workflow lấy mã docs-hub ở đúng commit của chính nó (`job.workflow_repository`, `job.workflow_sha`), nên chỉ có một chỗ ghim phiên bản: dòng `uses:` trong repo ứng dụng. Bước đầu từ chối tên nhánh, chỉ nhận tag `cli-vX.Y.Z` hoặc mã commit đủ 40 ký tự. Workflow mẫu dùng mã commit, tên tag chỉ là ghi chú, vì tag dời được.
  - Chỉ nhận sự kiện `push` và `workflow_dispatch` trên nhánh mặc định. Chỉ kiểm tên nhánh là không đủ: `pull_request_target` và `workflow_run` cũng chạy với tên nhánh mặc định.
  - Ngay trước khi đăng, một bước không có token của hub hỏi GitHub (`github.token`, `contents: read`) commit mới nhất của nhánh mặc định. Khác `$GITHUB_SHA` thì không đăng và cảnh báo. Hàng đợi chỉ xếp thứ tự, không chặn được "Re-run failed jobs" của một commit cũ.
  - Lần chạy thử và lần đăng thật dùng hai nhóm `concurrency` khác nhau: GitHub chỉ giữ một lần chạy đang chờ trong mỗi nhóm, nên lần chạy thử có thể huỷ một lần đăng.
  - Bản build có khoá riêng hoặc chuỗi giống token thì CLI dừng khi có `--app-commit` (mã `secrets_found`). `--allow-secrets` (input `allow-secrets`) bỏ việc dừng cho cả hai loại. `push` thường vẫn chỉ cảnh báo.
  - Job có token không dùng cache của Actions: job build của ứng dụng ghi được vào cùng kho cache. Nó cài đúng CLI và `zod` (`npm ci --ignore-scripts --omit=dev --workspace @docs-hub/cli`).
  - Hợp đồng `POST /api/publish/commit` thêm một trường tuỳ chọn `appCommit` (40 ký tự hex). Có trường này thì commit mang `Docs-Hub-Source: app-build` và `App-Commit: <sha>`, ghi chú luôn có mã ngắn. Trường chỉ chứa mã commit, không chứa tên nguồn, nên không khai được `hub` hay `import`. Phiên của chủ sở hữu gửi trường này thì bị 400.
  - CLI: `push --app-commit <sha>` chỉ cập nhật trang đã có, và không in tiêu đề hay khách hàng của trang, vì nhật ký Actions của repo công khai ai cũng đọc được.
- **Đánh đổi:** `pages:write` áp dụng cho mọi trang, nên token trong một repo ứng dụng ghi được mọi trang. Hub không kiểm chứng được `appCommit`. Bật `allow-secrets` cho một khoá API web thì khoá riêng lọt vào sau này cũng không bị chặn. Commit mới nhất có `[skip ci]` thì phải chạy tay.
- **Đã loại:** composite action (chạy trong job của ứng dụng, token nằm cạnh mã ứng dụng); commit thẳng vào repo nội dung (cần token GitHub ghi được cả repo, bỏ qua mọi kiểm tra của hub); trường `source` tự do (giả được nguồn); thêm input `ref` cho phiên bản CLI (hai chỗ ghim có thể lệch nhau).
- **Đề xuất, chưa làm:** token gắn với một trang. Cần migration: thêm cột `slug` (có thể null) vào `api_tokens`; token có `slug` chỉ dùng được các route của trang đó, `GET /api/pages` chỉ trả trang đó, và `GET /api/blobs/:sha` phải chặn hoặc kiểm blob thuộc trang. Lý do: hiện ai push được một nhánh bất kỳ vào repo ứng dụng đều lấy được token mở mọi trang.

### D-78 · Xem nhật ký truy cập trên hub (T4.8, 22/12/2026)

- **Bối cảnh:** gate ghi `access_log` từ T3.2 (D-64) nhưng hub chưa có chỗ đọc.
- **Lựa chọn:**
  - `GET /api/access-log`, chỉ phiên của chủ, không có trong `TOKEN_ROUTES`. Lọc theo `slug` và `kind` (cả bốn loại), 50 hàng mỗi lần, mới nhất trước.
  - Phân trang theo khoá `(at, id)`, không dùng OFFSET: `next` là `<at>-<id>` của hàng cuối. Hai chỉ mục có sẵn `(at)` và `(slug, at)` đã kết thúc bằng rowid nên không cần migration và SQLite không phải sắp xếp.
  - Lọc "Bị từ chối" chỉ tìm trong 14 ngày gần nhất, đúng thời hạn giữ hàng `denied`. Không có chỉ mục nào chứa `kind`, nên thiếu mốc này thì mỗi lần lọc phải đọc mọi lượt mở của 180 ngày.
  - `ip_hash` không bao giờ nằm trong câu `SELECT`. Hub cũng **không trả nhãn phân biệt người xem**.
  - Các con số trên màn hình (180 ngày, 14 ngày, 10 phút, 3 lượt mỗi phút) là hằng số ở `packages/shared/src/access-log.ts`. Cron dọn D1 dùng hai số đầu; một test so hai số sau với hằng số của gate.
  - Màn hình nói rõ "Bị từ chối" gồm cả người vừa thấy form mật khẩu và chính chủ khi mở thẳng trang chưa qua hub: gate ghi `denied` cho các lượt đó, nên phần lớn hàng `denied` là bình thường.
  - Đường dẫn được giải mã để đọc được tiếng Việt. Đường dẫn chứa ký tự ẩn hoặc ký tự đảo chiều chữ thì giữ dạng mã hoá, vì người lạ tự chọn được đường dẫn của lượt bị từ chối.
- **Đã loại:**
  - Nhãn "mạng A, mạng B" suy ra từ `ip_hash`: điện thoại đổi Wi-Fi và 4G thành hai nhãn, nhiều người sau một mạng thành một nhãn, nên dễ kết luận sai rằng link đã bị chuyển tiếp. Chủ cũng không có thao tác nào theo từng mạng.
  - Chỉ mục có `kind`: thêm một lượt ghi cho mỗi hàng log vào ngân sách ghi của D-64 (và một lượt nữa lúc xoá).
- **Giới hạn đã biết, không thêm migration:** không chỉ mục nào chứa `kind`. Lọc "Chủ sở hữu", "Mật khẩu" hay "Link chia sẻ" cho mọi trang phải đọc qua các hàng `denied`, tệ nhất khoảng 60.000 hàng sau hai tuần bị dò liên tục. Đo trên D1 local với 60.000 hàng `denied`: 60.030 hàng cho một lần đọc, tức khoảng 80 lần là hết 5 triệu lượt đọc của ngày, mà gate dùng chung hạn mức đó. Không lọc loại, hoặc lọc "Bị từ chối" lúc đó, chỉ đọc 51 hàng.
  - Vì vậy danh sách **không tự đọc lại khi quay lại app** (`refetchOnWindowFocus: false`): mỗi lần đọc lại là đọc lại mọi phần đã tải. Nó đọc lại khi mở lại màn hình sau 30 giây hoặc khi có mạng trở lại. Không màn hình nào có sẵn nút tải lại lúc bình thường nên không thêm: app để mở qua đêm thì phải rời màn hình rồi vào lại, và chữ "Hôm nay" là theo lần đọc cuối (ngày bên cạnh vẫn đúng).
- **Nhật ký trống không có nghĩa là không ai mở.** Màn hình nói rõ điều này, vì chủ sẽ dùng nó để đoán xem một link bị lộ đã có người dùng chưa. Không có hàng: trang công khai; script và công cụ tải không gửi như trình duyệt; file không phải HTML do người đã vào được mở; lượt thử mật khẩu khi form đang khoá (429); mật khẩu sai trong cùng phút mạng đó vừa bị từ chối; lượt bị từ chối vượt trần 3 hàng mỗi phút.

### D-79 · Hub hiện địa chỉ của trang và thu gọn lịch sử dài (T3.5, T4.3, 22/12/2026)

- **Bối cảnh:** đi hết sản phẩm trên bản dùng thử (22/12/2026) thấy mức Mật khẩu bảo gửi địa chỉ và mật khẩu cho người xem, nhưng hub không hiện địa chỉ ở đâu. Trang nhiều phiên bản đẩy "Đăng phiên bản mới" và "Sửa thông tin" xuống dưới cả danh sách: mỗi phiên bản cao khoảng 155 px.
- **Lựa chọn:**
  - Mức Mật khẩu và Công khai hiện địa chỉ, có sao chép và chia sẻ. Worker tính địa chỉ (`PageAccess.url`) từ slug, `entry` và `PAGES_HOST`, không lấy gì từ request; `null` khi gate chưa được cấu hình. Chỉ phiên của chủ nhận được.
  - Không hiện ở Riêng tư (người khác mở sẽ bị đưa về trang đăng nhập) và Link chia sẻ (địa chỉ trần không mở được, mỗi link đã có địa chỉ riêng).
  - Bộ nhớ tạm chỉ giữ một thứ: sao chép địa chỉ thì ô mật khẩu thôi báo "Đã sao chép", để mật khẩu chỉ hiện một lần không bị ẩn đi khi chưa lưu.
  - Lịch sử bắt đầu với 5 bản mới nhất, xuống tới bản đang chạy. Bản đã hiện thì không bị giấu lại khi có bản mới hơn; hub nhớ theo từng trang tới khi tải lại.
- **Đã loại:** đưa `PAGES_HOST` vào bản build của SPA (thêm một chỗ phải cấu hình và có thể lệch với Worker); chuyển "Đăng phiên bản mới" lên đầu màn hình ("Sửa thông tin" vẫn nằm dưới danh sách dài).

### D-80 · Bật đồng bộ và khai dữ liệu không gửi lên hub ngay trong hub (T5.7, 22/12/2026)

- **Bối cảnh:** D-74 có trường `syncExclude` và câu hỏi trước khi xoá bản dữ liệu, nhưng chỉ CLI và `git push` khai được tên, và công tắc đồng bộ trong hub bị khoá. Chủ dùng điện thoại nên cần làm được cả hai trong hub.
- **Lựa chọn:**
  - Công tắc và danh sách tên nằm trong một phần gập riêng ở form sửa thông tin, form trang mới và form phiên bản mới. Tiêu đề phần này luôn nói đang bật hay đang tắt, và phần tự mở khi lựa chọn khác với bản đã lưu: bản nháp giữ lại không được bật đồng bộ mà chủ không thấy.
  - Đang bật đồng bộ thì tên đã lưu không có nút "Bỏ", vì hub giữ tên đó dù bản mới thiếu. Tắt đồng bộ thì bỏ được. Tắt, bỏ tên rồi bật lại trong cùng một lần sửa thì tên trở lại danh sách.
  - Tên đang gõ mà chưa bấm "Thêm tên" thì không lưu được. Lưu lặng lẽ thì mã PIN mà chủ tưởng đã khai sẽ bị gửi đi.
  - Tên có khoảng trắng ở hai đầu, dấu nháy bao quanh hoặc ký tự ẩn thì form hỏi lại, không tự sửa: D-74 coi chúng là một phần của tên, nhưng thường là do bàn phím điện thoại hoặc do chép từ câu trả lời của AI.
  - **Form đăng phiên bản mới tự hỏi trước khi xoá bản dữ liệu** (thay một câu của D-74). Phiên bản đầu tiên có mã PIN là lúc cần khai tên nhất, còn chuyển sang form khác thì mất các file đã chọn. Nút lưu trữ vẫn chỉ sang form sửa thông tin.
  - **Tắt đồng bộ luôn làm được**, kể cả khi trang có lỗi file. Hub chỉ kiểm luật `site/` khi bật. Tắt là việc phải làm gấp khi thấy dữ liệu bí mật đang được gửi đi.
  - Tắt đồng bộ **không** dừng việc sao lưu bản dữ liệu mới nhất đang có trên hub: dữ liệu cuối cùng của trang vẫn nên có bản sao. Form nói rõ điều này, và chỉ cách để hub xoá các bản đang giữ: thêm tên vào danh sách.
  - Tên mà `page.json` đánh mất được coi như mọi tên khác trong danh sách và được ghi lại ở mọi lần lưu.
  - Danh sách đổi đồng thời ở máy khác được gộp theo từng tên, không báo xung đột.
- **Lần triển khai đầu không cần bước kiểm gate của D-74:** chưa có tag `gate-v*` nào và chưa gate nào được deploy, nên gate đầu tiên đã biết so danh sách. Cần deploy cả hub và gate trước khi bật đồng bộ cho trang đầu tiên.
- **Đã loại:** tự cắt khoảng trắng; ô văn bản nhiều dòng, mỗi dòng một tên (không gắn được lỗi và loại dữ liệu vào từng tên); đọc `GET /meta` ở màn hình trang (3 lượt gọi GitHub mỗi lần mở; hàng `sync:exclude:<slug>` là danh sách gate đang dùng).
- **Chấp nhận:**
  - Chỉ loại trừ được cả khoá localStorage hoặc cả cơ sở dữ liệu IndexedDB, không loại được một mục bên trong.
  - Trang tạo lại qua hub ở một địa chỉ cũ bắt đầu với danh sách của chính nó (D-74) và nay bật được đồng bộ ngay. Thiết bị chọn "Giữ dữ liệu" khi đó gửi cả phần mà danh sách cũ từng giữ lại.
  - Hub không biết file HTML là UTF-16 khi bật đồng bộ cho trang đã có: deploy dừng với lỗi rõ ràng, trang giữ bản cũ.

### D-81 · Nạp dữ liệu của trang từ bản sao lưu (T5.8, 22/12/2026)

- **Bối cảnh:** D-66 và D-68 sao lưu được dữ liệu, nhưng không có đường đưa bản sao trở lại khi hub đã mất nó. US7 cần cả hai chiều.
- **Lựa chọn:**
  - **Trình duyệt đọc file, hub chỉ nhận từng mảnh.** File là ZIP của hub, ZIP mà GitHub tạo từ repo `docs-hub-backup`, hoặc `manifest.json` cùng các file payload. Trình duyệt kiểm kích thước, CRC và SHA-256, đọc thử bằng chính bộ đọc của `sync.js`, bỏ phần trang khai là chỉ nằm trên thiết bị rồi mới gửi. Hub chỉ có 10 ms CPU một request (D-14), không giải nén hay đọc được 20 MB.
  - **Hub gọi đúng đoạn mã nhận mảnh của gate** (`receiveChunk`), nên mọi giới hạn cũ giữ nguyên: 20 MB một bản, 60 MB một trang, 300 MB tất cả, hạn mức mảnh mỗi ngày, danh sách loại trừ, mốc đặt lại trang.
  - Hub tự đặt mã thiết bị, thời điểm và lý do. Bản nạp mang giờ lúc nạp nên mọi thiết bị nhận nó như sau "Dùng lại" (D-70), và một thay đổi làm sau đó vẫn thắng. Mã thiết bị là một hằng số không trình duyệt nào có, vì giữ mã gốc thì chính thiết bị đó tưởng đây là bản nó vừa gửi.
  - **Dữ liệu của khách hàng cũ:** phải đánh dấu một ô mới nạp được khi manifest ghi khách hàng khác, khi bản đó có từ trước lần đặt lại trang, hoặc khi manifest không ghi khách hàng nào. `manifest.json` vì vậy có thêm trường `customer`.
  - Không nạp khi trang tắt đồng bộ, đã gỡ, không còn trong danh mục, hoặc hub chưa ghi được danh sách loại trừ.
  - Chỉ phiên của chủ gọi được, không có scope nào cho token: bước lọc và lời cảnh báo khách hàng chỉ có ở trình duyệt.
- **Đã loại:** một đường ghi thứ hai trong hub (hai bản của cùng một luật sẽ lệch nhau); cấm hẳn dữ liệu của khách hàng cũ (chủ có thể vừa sửa tên khách hàng và cần đúng dữ liệu đó).
- **Chấp nhận:**
  - Bản nạp thắng cả dữ liệu mới hơn còn trên một thiết bị chưa gửi. Dữ liệu đó vẫn được giữ thành một bản trong lịch sử. Khi hub chưa có bản nào của trang, hộp thoại nhắc mở trang trên thiết bị còn dữ liệu trước.
  - Trang đã gần đầy 60 MB thì các bản cũ nhất bị xoá ngay từ mảnh đầu tiên, kể cả khi sau đó nạp không xong. Hộp thoại nói trước.
  - File có hơn 20 bản của cùng một trang bị từ chối: bản sao lưu thật chỉ có một, còn file lạ có thể làm treo trình duyệt. SHA-256 chỉ chứng minh file không hỏng, không chứng minh file đến từ đâu, nên hộp thoại dặn chỉ dùng file do chính chủ tải về.
  - Giờ sửa gốc chỉ còn trong bản sao lưu; danh sách của hub hiện giờ nạp.
  - Mất cả D1 thì mốc đặt lại cũng mất, khi đó chỉ tên khách hàng trong manifest còn chặn được nhầm lẫn.
  - Hub không tự kiểm nội dung của mảnh, giống như gate tin `sync.js`.
- **CPU (24/12/2026):** đo trên máy local đang chậm khoảng 1,5 lần mức chuẩn của D-47: mảnh giữa 100 KB 9,9 ms, 250 KB 16 ms; mảnh vừa là đầu vừa là cuối 15,6 và 17,7 ms. Để tới mức đó, hub trả lời mảnh cuối không kèm danh sách (trình duyệt đọc riêng), và chỉ kiểm trang ở mảnh đầu và mảnh cuối. Mảnh lớn hơn 100 KB chỉ dùng khi dữ liệu trên khoảng 8 MB, và **có thể vượt 10 ms**. Khi Cloudflare cắt một request thì dữ liệu đang dùng không đổi, bấm lại là gửi tiếp.
- **Theo dõi:** CPU của một mảnh phải đo trên production (T3.7) trước khi tin được với dữ liệu trên 8 MB.

### D-82 · Giới hạn đo được với app nhiều ảnh, và báo khi dữ liệu không sao lưu được nữa (T5.5, 22/12/2026)

- **Đo:** dữ liệu bịa theo đúng cách P7 lưu ảnh (IndexedDB, mỗi ảnh một data URL JPEG cạnh dài 1000 px, chất lượng 0,72, ở đây khoảng 115 KB mỗi ảnh), `sync.js` thật, Chromium với CPU chậm đi 4 lần, máy chủ giả trên cùng máy. Thời gian vì vậy chưa có phần mạng, và máy đang bận nên là số cao.

| Ảnh | JPEG | Snapshot | Chunk | Đọc và mã hoá | Gửi | Lần khựng dài nhất | Khôi phục ở máy khác |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 25 | 2,9 MB | 3,8 MB | 16 | 1,0 s | 0,6 s | 0,4 s | 1,3 s |
| 60 | 6,8 MB | 9,1 MB | 37 | 0,8 s | 1,5 s | 0,5 s | 2,0 s |
| 125 | 14,3 MB | 19,0 MB | 77 | 1,4 s | 2,7 s | 0,8 s | 4,3 s |
| 135 | 15,4 MB | vượt 20 MB | - | 0,7 s | không gửi | 0,3 s | - |

- **Kết luận:** ảnh lưu dạng data URL phình thêm một phần ba, nên một trang chứa được khoảng **15 MB ảnh JPEG**. Giữ nguyên giới hạn 20 MB: nâng lên thì 60 MB của một trang không còn chứa được ba bản, và số chunk vượt con số mà gate và cron sao lưu được tính cho.
- **Nhịp gửi:** `sync.js` đợi 15 giây cho mỗi chunk giữa hai lần gửi. Bản 19 MB vì vậy được gửi nhiều nhất khoảng 19 phút một lần, và 37 lần như thế dùng hết 2.900 chunk của ngày, chung cho mọi trang.
- **CPU của gate** theo chunk chứ không theo cỡ snapshot: 9,4 ms cho chunk 250 KB (D-65, máy local). Con số trên production vẫn phải đo (T3.7).
- **Báo cho chủ:** trước đây dữ liệu vượt 20 MB, hoặc có kiểu `sync.js` không mã hoá được, thì trang chỉ phát sự kiện `too-large` hay `failed`; chủ vẫn tưởng có bản sao lưu. Nay trang hiện thông báo một lần mỗi lượt mở, kèm link về hub. Chỉ chủ thấy, và không bao giờ che câu hỏi "Giữ hay xoá" sau khi trang bị đặt lại.
- **Đã loại:** tự bỏ bớt ảnh khỏi snapshot (khôi phục ra dữ liệu thiếu mà không ai biết); nén snapshot (JPEG gần như không nén thêm được).
- **Chưa kiểm:** điện thoại thật và mạng di động.
