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
  - Chủ sở hữu merge PR của repo nội dung bằng **merge commit** (không squash) để giữ từng commit. Hub nạp `page_versions` nguồn `import` từ các trailer khi có D1 production.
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
  - Thu hồi phiên khẩn cấp (mất máy, lộ cookie): chưa có nút "đăng xuất mọi nơi". Đổi `BETTER_AUTH_SECRET` làm mọi cookie mất hiệu lực ngay, hoặc xoá các dòng `session` (cần chủ sở hữu đồng ý). Đăng xuất vẫn xoá cookie trên trình duyệt kể cả khi D1 lỗi, nên dòng phiên có thể còn tới khi hết hạn.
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
