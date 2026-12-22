# docs-hub

Hub cá nhân, ưu tiên điện thoại, để quản lý tập trung các trang HTML do AI tạo: runbook, cẩm nang và ứng dụng nhỏ. Mỗi trang chạy trên một địa chỉ gốc riêng và có phân quyền (riêng tư, mật khẩu, link có hạn, công khai). Nội dung và lịch sử phiên bản nằm trên GitHub.

- Yêu cầu sản phẩm: [docs/PRD.md](docs/PRD.md)
- Kiến trúc: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Quyết định: [docs/DECISIONS.md](docs/DECISIONS.md)
- Kế hoạch: [docs/PLAN.md](docs/PLAN.md)

> Repo này công khai. Không commit tên khách hàng, địa chỉ trang cũ, IP, dữ liệu cá nhân hay secret. Nội dung các trang nằm trong repo private `docs-hub-content`.

## Yêu cầu

- Node.js ≥ 22.22 (khuyên dùng 24 LTS) và npm 10
- Git; trên Windows cần Git for Windows (Git Bash)

## Cài đặt

```bash
npm install                      # cài thư viện và git hooks (lefthook)
npx playwright install chromium  # trình duyệt cho test e2e
cp apps/hub/.dev.vars.example apps/hub/.dev.vars   # secret local của hub (để trống được khi chỉ chạy khung)
```

## Chạy local

```bash
npm run db:migrate:local   # tạo/cập nhật bảng D1 local (chạy lại khi có migration mới)
npm run dev          # hub (SPA + API Worker) tại http://localhost:5173
```

Kiểm tra nhanh: mở http://localhost:5173 và http://localhost:5173/api/health.

## Kiểm tra

| Lệnh                | Việc                                                                      |
| ------------------- | ------------------------------------------------------------------------- |
| `npm run demo`      | Bản dùng thử đủ hub và gate ở http://localhost:5186, GitHub giả, dữ liệu bịa (D-63) |
| `npm run lint`      | Biome: lint + kiểm tra format                                             |
| `npm run format`    | Biome: format toàn repo                                                   |
| `npm run typecheck` | Sinh type Worker (`wrangler types`) rồi chạy TypeScript cho mọi workspace |
| `npm test`          | Vitest: package dùng chung (Node) + Worker hub (chạy trong workerd) + logic `sync.js` của gate (Node) |
| `npm run test:e2e`  | Playwright trên khung Pixel 7 và iPhone 15 (tự bật dev server và server thử `sync.js` ở 127.0.0.1:5180) |
| `npm run build`     | Build mọi workspace                                                       |
| `npm run verify`    | lint + typecheck + test + build                                           |
| `npm run measure:cpu -w @docs-hub/hub` | Đo CPU mỗi thao tác của client GitHub App dưới `wrangler dev` (D-44) |

## Cấu trúc

```
apps/hub        Worker: Hono API (worker/) + React SPA (src/) phục vụ bằng Workers Static Assets
apps/gate       Pages Functions: middleware phân quyền trước mọi file của trang; script trang sync.js (src/client)
packages/shared Hằng số, schema và kiểu dùng chung
packages/db     Schema Drizzle cho D1 và migration
tools/setup     Cài đặt production: kiểm GitHub App, sinh và đặt secret, đọc lại Fail closed (docs/SETUP.md)
tools/migrate   Công cụ di trú: tải bản đang chạy (snapshot), đối chiếu với bản deploy trên Vercel, server tĩnh, so sánh
e2e/            Test Playwright
docs/           PRD, ARCHITECTURE, DECISIONS, PLAN
```

## Deploy

Chưa deploy. Hướng dẫn cài đặt production từng bước (GitHub App, D1, Pages project, secret, deploy lần đầu): [docs/SETUP.md](docs/SETUP.md). Sau đó:

- **Hub:** deploy tay bằng `npm run deploy -w @docs-hub/hub` sau khi áp migration D1. Chưa có workflow tự deploy khi merge.
- **Trang:** push vào `main` của repo `docs-hub-content`; workflow `deploy-pages` deploy từng trang lên `<slug>.<pages-project>.pages.dev`.

Secret production đặt bằng `npm run setup -- secrets` (danh sách trong ARCHITECTURE §6), không bao giờ commit.

## Đóng góp

- Nhánh `feat|fix|chore/<số-issue>-<tên>`, commit theo Conventional Commits (tiếng Anh), PR squash có `Closes #n`.
- Không push thẳng vào `main`.
