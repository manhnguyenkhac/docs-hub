# ARCHITECTURE — docs-hub

> Phiên bản 1.0 · 04/12/2026 · Lý do của từng lựa chọn: xem [DECISIONS.md](DECISIONS.md)

## 1. Tổng quan

```mermaid
flowchart LR
  subgraph Owner["Chủ sở hữu"]
    Phone["Điện thoại / máy tính<br/>(trình duyệt, PWA)"]
    Local["Máy tính: clone docs-hub-content<br/>Claude Code / CLI"]
  end
  Viewer["Người xem<br/>(khách, đồng nghiệp)"]

  subgraph CF["Cloudflare (gói Free, không gắn thẻ)"]
    Hub["Worker <b>hub</b><br/>docs-hub.&lt;acct&gt;.workers.dev<br/>Hono API + React SPA"]
    Gate["Pages project <b>&lt;pages-project&gt;</b><br/>&lt;slug&gt;.&lt;pages-project&gt;.pages.dev<br/>file trang + middleware gate"]
    DB[("D1 docs-hub-db")]
  end

  subgraph GH["GitHub (tài khoản Free)"]
    Code["docs-hub (public)<br/>mã nguồn"]
    Content["docs-hub-content (private)<br/>nội dung trang + page.json"]
    Backup["docs-hub-backup (private)"]
    Apps["repo app riêng (private)"]
    App["GitHub App docs-hub-bot"]
    Actions["GitHub Actions"]
  end

  Phone -->|đăng nhập, quản trị| Hub
  Phone -->|mở trang| Gate
  Viewer -->|link + mật khẩu / link chia sẻ| Gate
  Hub <--> DB
  Gate <--> DB
  Hub -->|commit qua App| Content
  Local -->|git push| Content
  Apps -->|Actions build rồi commit bản build| Content
  Content -->|push| Actions
  Actions -->|wrangler pages deploy| Gate
  Actions -->|báo kết quả deploy| Hub
  Content -->|webhook push| Hub
  Hub -->|cron: snapshot dữ liệu app| Backup
  Code -->|merge main: deploy hub| Hub
```

Ba điểm cốt lõi:

1. **GitHub là nguồn sự thật** cho nội dung và lịch sử phiên bản. Mọi thay đổi trang đi qua một commit vào `docs-hub-content`; Cloudflare chỉ là nơi phục vụ.
2. **Mỗi trang một địa chỉ gốc riêng**: branch alias `<slug>.<pages-project>.pages.dev`. Service worker, localStorage, IndexedDB của từng trang không đụng nhau; ứng dụng Angular chạy ở `/` như trên Vercel.
3. **Hub và trang là hai site khác nhau**: `workers.dev` và `pages.dev` là hai mục riêng trong Public Suffix List, nên JavaScript trong trang không gửi được request kèm cookie của hub.

## 2. Thành phần

| Thành phần                | Công nghệ                                                                             | Vai trò                                                                                                                           |
| ------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `apps/hub`                | Cloudflare Worker: Hono 4.13 (API) + React 19.3 SPA (Vite 8.4, Workers Static Assets) | Đăng nhập, danh mục, đăng trang, phiên bản, phân quyền, token API, webhook GitHub, cron                                           |
| `apps/gate`               | Cloudflare Pages Functions (`functions/_middleware.ts`, `/__hub/*`) + công cụ build   | Kiểm tra quyền trước mọi file của trang, form mật khẩu, nhận vé từ hub, endpoint đồng bộ dữ liệu; công cụ chuẩn bị thư mục deploy |
| `packages/db`             | Drizzle ORM 0.45.4 + migration SQL                                                    | Schema D1 dùng chung cho hub và gate                                                                                              |
| `packages/shared`         | TypeScript + zod 4                                                                    | Schema `page.json`, kiểu API, hàm `viFold` chuẩn hoá tiếng Việt, hằng số                                                          |
| `tools/cli`               | Node                                                                                  | `docs-hub push`, `docs-hub backup`                                                                                                |
| `tools/migrate`           | Node (chạy thẳng TypeScript), Playwright                                              | `snapshot`: tải bản đang chạy của trang (`--extra` cho file không trang nào liên kết tới; chỉ theo chuyển hướng trong cùng nguồn, không vào `/api`; chỉ ghi vào `site/` trống, nên làm lại một trang thì tải vào thư mục mới, so sánh rồi thay `site/` và `snapshot.json`); `vercel-check`: đối chiếu với file tree của bản deploy trên Vercel bằng SHA-1, giữ file cấu hình và mã function vào `vercel/`, ghi `deployment.json`; `serve`: server tĩnh chỉ trên 127.0.0.1; `compare`: so bản đang chạy với bản sao lưu (chỉ cho trang gửi GET/HEAD ngoài `/api`, kiểm tra cả từng bước chuyển hướng; chặn và liệt kê mọi request khác, WebSocket và worker). Các lệnh ghi file từ chối mọi bản checkout của repo này, ở mọi nhánh. Sau này: nhập lịch sử từ Vercel API, trang trợ giúp chuyển dữ liệu |
| `tools/mcp` (sau cùng)    | Node, MCP stdio                                                                       | Công cụ cho trợ lý AI gọi API hub                                                                                                 |
| D1 `docs-hub-db`          | SQLite (location hint `apac`)                                                         | Danh mục, phiên bản, quyền, phiên đăng nhập, snapshot dữ liệu app                                                                 |
| GitHub App `docs-hub-bot` | Quyền: Contents RW, Metadata R, Actions R; webhook `push`                             | Hub commit vào repo nội dung và sao lưu; nhận webhook; đăng nhập OAuth của chủ sở hữu                                             |

## 3. Cấu trúc thư mục

### Repo mã `docs-hub` (public)

```
docs-hub/
├─ apps/
│  ├─ hub/
│  │  ├─ worker/            # Hono (Worker): index.ts, routes/, auth/, github/, cron/, lib/, *.test.ts
│  │  │                     #   test/ (công cụ chỉ cho test: GitHub API giả lập), measure/ (Worker đo CPU, không deploy)
│  │  ├─ src/               # React SPA: routes/ (TanStack Router, routeTree.gen.ts), components/ui (shadcn), lib/
│  │  ├─ public/            # favicon, manifest, icon PWA
│  │  ├─ components.json    # cấu hình shadcn (style base-maia, không đổi được)
│  │  ├─ scripts/           # measure-cpu.mjs (`npm run measure:cpu`, đo CPU dưới wrangler dev)
│  │  ├─ vite.config.ts, vitest.config.ts
│  │  ├─ wrangler.measure.jsonc # chỉ để đo CPU local, không bao giờ deploy
│  │  └─ wrangler.jsonc
│  └─ gate/
│     ├─ functions/         # _middleware.ts, __hub/[[path]].ts
│     ├─ src/client/        # sync.ts (+ codec, collect, capture, transport, loop, meta) → dist/client/sync.js → /__hub/sync.js
│     ├─ src/sync-protocol.ts # hợp đồng giữa sync.js và /__hub/sync/* (hằng số, header, kiểu dữ liệu)
│     ├─ src/build/         # prepare-site (Node chạy thẳng TypeScript): kiểm tra site/, copy, chèn sync.js, ghi /__hub/page.json, 404.html
│     ├─ vite.config.ts     # build sync.js thành một IIFE (`npm run build -w @docs-hub/gate`)
│     ├─ tsconfig.client.json # DOM lib cho src/client (tách khỏi kiểu Worker)
│     └─ wrangler.toml      # binding D1 cho production + preview
├─ packages/
│  ├─ db/                   # schema.ts, migrations/
│  └─ shared/
├─ tools/{cli,migrate,mcp}/
├─ e2e/                     # Playwright
├─ docs/
└─ .claude/, AGENTS.md, CLAUDE.md
```

### Repo nội dung `docs-hub-content` (private)

```
docs-hub-content/
├─ INVENTORY.md                 # danh sách trang thật, địa chỉ cũ, checklist di trú
├─ pages/README.md              # quy ước slug, page.json, site/
├─ pages/<slug>/
│  ├─ page.json                 # thông tin mô tả (không deploy)
│  └─ site/                     # file được phục vụ tại gốc địa chỉ của trang
├─ schema/page.schema.json      # sinh từ zod (packages/shared), không sửa tay
├─ scripts/validate*.mjs        # kiểm tra pages/<slug>/: npm run validate, npm test (node:test)
├─ package.json                 # chỉ có script, không thư viện phụ thuộc (chạy không cần npm install)
├─ .vscode/settings.json        # gắn schema cho pages/*/page.json trong VS Code
├─ .docs-hub/gate-ref           # (T3.6) tag của docs-hub dùng để build gate
└─ .github/workflows/deploy-pages.yml   # (T3.6)
```

Trang chuyển từ Vercel có thêm `snapshot.json`, `deployment.json` và `vercel/` (file của bản deploy cũ không được phục vụ: cấu hình, mã function) trong `pages/<slug>/`; `tools/migrate` ghi chúng, chỉ để lưu trữ, không deploy. Công cụ từ chối ghi vào mọi bản checkout của repo `docs-hub` (public).

`page.json` (schema zod `PageMetaSchema` trong `packages/shared/src/page-meta.ts`; xuất JSON Schema bằng `npm run schema:export -w @docs-hub/shared -- <file>`):

```json
{
  "title": "Hướng dẫn cài đặt hệ thống X (môi trường thử nghiệm)",
  "type": "runbook",
  "project": "Dự án A",
  "customer": "Khách A",
  "status": "active",
  "summary": "Các bước cài đặt và kiểm tra",
  "tags": ["cai-dat", "thu-nghiem"],
  "appliesTo": "Hệ thống X v2.1",
  "verifiedAt": "2026-11-05",
  "entry": "index.html",
  "spa": false,
  "sync": true
}
```

- Bắt buộc: `title`, `type` (`runbook | guide | handbook | app | note | other`), `project`, `status` (`active | archived | draft`).
- Quyền truy cập **không** nằm trong Git (xem §5).
- Slug: `^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?# ARCHITECTURE — docs-hub

> Phiên bản 1.0 · 04/12/2026 · Lý do của từng lựa chọn: xem [DECISIONS.md](DECISIONS.md)

## 1. Tổng quan

```mermaid
flowchart LR
  subgraph Owner["Chủ sở hữu"]
    Phone["Điện thoại / máy tính<br/>(trình duyệt, PWA)"]
    Local["Máy tính: clone docs-hub-content<br/>Claude Code / CLI"]
  end
  Viewer["Người xem<br/>(khách, đồng nghiệp)"]

  subgraph CF["Cloudflare (gói Free, không gắn thẻ)"]
    Hub["Worker <b>hub</b><br/>docs-hub.&lt;acct&gt;.workers.dev<br/>Hono API + React SPA"]
    Gate["Pages project <b>&lt;pages-project&gt;</b><br/>&lt;slug&gt;.&lt;pages-project&gt;.pages.dev<br/>file trang + middleware gate"]
    DB[("D1 docs-hub-db")]
  end

  subgraph GH["GitHub (tài khoản Free)"]
    Code["docs-hub (public)<br/>mã nguồn"]
    Content["docs-hub-content (private)<br/>nội dung trang + page.json"]
    Backup["docs-hub-backup (private)"]
    Apps["repo app riêng (private)"]
    App["GitHub App docs-hub-bot"]
    Actions["GitHub Actions"]
  end

  Phone -->|đăng nhập, quản trị| Hub
  Phone -->|mở trang| Gate
  Viewer -->|link + mật khẩu / link chia sẻ| Gate
  Hub <--> DB
  Gate <--> DB
  Hub -->|commit qua App| Content
  Local -->|git push| Content
  Apps -->|Actions build rồi commit bản build| Content
  Content -->|push| Actions
  Actions -->|wrangler pages deploy| Gate
  Actions -->|báo kết quả deploy| Hub
  Content -->|webhook push| Hub
  Hub -->|cron: snapshot dữ liệu app| Backup
  Code -->|merge main: deploy hub| Hub
```

Ba điểm cốt lõi:

1. **GitHub là nguồn sự thật** cho nội dung và lịch sử phiên bản. Mọi thay đổi trang đi qua một commit vào `docs-hub-content`; Cloudflare chỉ là nơi phục vụ.
2. **Mỗi trang một địa chỉ gốc riêng**: branch alias `<slug>.<pages-project>.pages.dev`. Service worker, localStorage, IndexedDB của từng trang không đụng nhau; ứng dụng Angular chạy ở `/` như trên Vercel.
3. **Hub và trang là hai site khác nhau**: `workers.dev` và `pages.dev` là hai mục riêng trong Public Suffix List, nên JavaScript trong trang không gửi được request kèm cookie của hub.

## 2. Thành phần

| Thành phần                | Công nghệ                                                                             | Vai trò                                                                                                                           |
| ------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `apps/hub`                | Cloudflare Worker: Hono 4.13 (API) + React 19.3 SPA (Vite 8.4, Workers Static Assets) | Đăng nhập, danh mục, đăng trang, phiên bản, phân quyền, token API, webhook GitHub, cron                                           |
| `apps/gate`               | Cloudflare Pages Functions (`functions/_middleware.ts`, `/__hub/*`) + công cụ build   | Kiểm tra quyền trước mọi file của trang, form mật khẩu, nhận vé từ hub, endpoint đồng bộ dữ liệu; công cụ chuẩn bị thư mục deploy |
| `packages/db`             | Drizzle ORM 0.45.4 + migration SQL                                                    | Schema D1 dùng chung cho hub và gate                                                                                              |
| `packages/shared`         | TypeScript + zod 4                                                                    | Schema `page.json`, kiểu API, hàm `viFold` chuẩn hoá tiếng Việt, hằng số                                                          |
| `tools/cli`               | Node                                                                                  | `docs-hub push`, `docs-hub backup`                                                                                                |
| `tools/migrate`           | Node (chạy thẳng TypeScript), Playwright                                              | `snapshot`: tải bản đang chạy của trang (`--extra` cho file không trang nào liên kết tới; chỉ theo chuyển hướng trong cùng nguồn, không vào `/api`; chỉ ghi vào `site/` trống, nên làm lại một trang thì tải vào thư mục mới, so sánh rồi thay `site/` và `snapshot.json`); `vercel-check`: đối chiếu với file tree của bản deploy trên Vercel bằng SHA-1, giữ file cấu hình và mã function vào `vercel/`, ghi `deployment.json`; `serve`: server tĩnh chỉ trên 127.0.0.1; `compare`: so bản đang chạy với bản sao lưu (chỉ cho trang gửi GET/HEAD ngoài `/api`, kiểm tra cả từng bước chuyển hướng; chặn và liệt kê mọi request khác, WebSocket và worker). Các lệnh ghi file từ chối mọi bản checkout của repo này, ở mọi nhánh. Sau này: nhập lịch sử từ Vercel API, trang trợ giúp chuyển dữ liệu |
| `tools/mcp` (sau cùng)    | Node, MCP stdio                                                                       | Công cụ cho trợ lý AI gọi API hub                                                                                                 |
| D1 `docs-hub-db`          | SQLite (location hint `apac`)                                                         | Danh mục, phiên bản, quyền, phiên đăng nhập, snapshot dữ liệu app                                                                 |
| GitHub App `docs-hub-bot` | Quyền: Contents RW, Metadata R, Actions R; webhook `push`                             | Hub commit vào repo nội dung và sao lưu; nhận webhook; đăng nhập OAuth của chủ sở hữu                                             |

## 3. Cấu trúc thư mục

### Repo mã `docs-hub` (public)

```
docs-hub/
├─ apps/
│  ├─ hub/
│  │  ├─ worker/            # Hono (Worker): index.ts, routes/, auth/, github/, cron/, *.test.ts
│  │  ├─ src/               # React SPA: routes/ (TanStack Router, routeTree.gen.ts), components/ui (shadcn), lib/
│  │  ├─ public/            # favicon, manifest, icon PWA
│  │  ├─ components.json    # cấu hình shadcn (style base-maia, không đổi được)
│  │  ├─ vite.config.ts, vitest.config.ts
│  │  └─ wrangler.jsonc
│  └─ gate/
│     ├─ functions/         # _middleware.ts, __hub/[[path]].ts
│     ├─ src/client/        # sync.ts → /__hub/sync.js
│     ├─ src/build/         # prepare-site (Node chạy thẳng TypeScript): kiểm tra site/, copy, chèn sync.js, ghi /__hub/page.json, 404.html
│     └─ wrangler.toml      # binding D1 cho production + preview
├─ packages/
│  ├─ db/                   # schema.ts, migrations/
│  └─ shared/
├─ tools/{cli,migrate,mcp}/
├─ e2e/                     # Playwright
├─ docs/
└─ .claude/, AGENTS.md, CLAUDE.md
```

### Repo nội dung `docs-hub-content` (private)

```
docs-hub-content/
├─ INVENTORY.md                 # danh sách trang thật, địa chỉ cũ, checklist di trú
├─ pages/README.md              # quy ước slug, page.json, site/
├─ pages/<slug>/
│  ├─ page.json                 # thông tin mô tả (không deploy)
│  └─ site/                     # file được phục vụ tại gốc địa chỉ của trang
├─ schema/page.schema.json      # sinh từ zod (packages/shared), không sửa tay
├─ scripts/validate*.mjs        # kiểm tra pages/<slug>/: npm run validate, npm test (node:test)
├─ package.json                 # chỉ có script, không thư viện phụ thuộc (chạy không cần npm install)
├─ .vscode/settings.json        # gắn schema cho pages/*/page.json trong VS Code
├─ .docs-hub/gate-ref           # (T3.6) tag của docs-hub dùng để build gate
└─ .github/workflows/deploy-pages.yml   # (T3.6)
```

Trang chuyển từ Vercel có thêm `snapshot.json`, `deployment.json` và `vercel/` (file của bản deploy cũ không được phục vụ: cấu hình, mã function) trong `pages/<slug>/`; `tools/migrate` ghi chúng, chỉ để lưu trữ, không deploy. Công cụ từ chối ghi vào mọi bản checkout của repo `docs-hub` (public).

`page.json` (schema zod `PageMetaSchema` trong `packages/shared/src/page-meta.ts`; xuất JSON Schema bằng `npm run schema:export -w @docs-hub/shared -- <file>`):

```json
{
  "title": "Hướng dẫn cài đặt hệ thống X (môi trường thử nghiệm)",
  "type": "runbook",
  "project": "Dự án A",
  "customer": "Khách A",
  "status": "active",
  "summary": "Các bước cài đặt và kiểm tra",
  "tags": ["cai-dat", "thu-nghiem"],
  "appliesTo": "Hệ thống X v2.1",
  "verifiedAt": "2026-11-05",
  "entry": "index.html",
  "spa": false,
  "sync": true
}
```

- Bắt buộc: `title`, `type` (`runbook | guide | handbook | app | note | other`), `project`, `status` (`active | archived | draft`).
- Quyền truy cập **không** nằm trong Git (xem §5).
; cấm `main`, `www`, `hub`, `api`.
- `site/`: ở gốc không được có `__hub`, `_worker.js`, `_routes.json`, `_redirects`, `functions` (không phân biệt hoa thường; `_headers` vẫn dùng được); không có symlink; không có file bí mật thường gặp ở mọi cấp (biến môi trường `.env*`, `.npmrc`, `.netrc`, `.pgpass`, `.git-credentials`, `.dev.vars`, khoá SSH `id_rsa`…, vì wrangler tải cả dotfile lên); tên có `\`, ký tự điều khiển hoặc kết thúc bằng dấu chấm/khoảng trắng; `spa: true` cần `entry` = `index.html` và không có `404.html` ở gốc; `sync: true` không dùng được khi `site/` có `ngsw.json` (service worker Angular). `prepare-site` kiểm tra các luật này lúc deploy (D-42).
- `npm run validate` (repo nội dung, D-43) là bước kiểm tra nhanh trên máy, không cần cài thư viện: đọc `schema/page.schema.json` cho phần cấu trúc và dừng nếu gặp từ khoá schema chưa hỗ trợ; chép tay các quy tắc JSON Schema không mang được: slug, các đoạn của `entry`, khoảng trắng đầu/cuối (báo lỗi, chặt hơn zod vốn tự cắt), và một phần luật `site/` của `prepare-site` (tên dành riêng ở gốc với mọi kiểu chữ: `__hub`, `_worker.js`, `_routes.json`, `_redirects`, `functions`; không symlink; `spa: true` cần `entry` = `index.html` và không có `404.html` ở gốc; `sync: true` bị từ chối khi có `ngsw.json`; tối đa 19.997 file, mỗi file ≤ 25 MiB, trừ 39 byte cho file HTML khi `sync: true`); file bí mật, tên không an toàn và HTML UTF-16/UTF-32 chỉ `prepare-site` chặn lúc deploy. BOM UTF-8 ở đầu `page.json` được bỏ qua như `prepare-site`. Đổi một trong các quy tắc này ở `packages/shared` hay `prepare-site` thì sửa cả `scripts/validate-pages.mjs`.

## 4. Luồng dữ liệu

### 4.1 Đăng hoặc cập nhật trang từ hub (điện thoại)

1. Trình duyệt đọc file người dùng chọn; `.zip` được giải nén bằng fflate ngay trên trình duyệt; HTML dán vào được lưu thành `index.html`.
2. Kiểm tra: có file `entry`, mỗi file ≤ 25 MiB, tổng ≤ 20.000 file, đúng luật `site/` ở §3; form thông tin mô tả bắt buộc.
3. Trình duyệt gửi từng blob qua `POST /api/publish/blobs`; Worker chuyển tiếp nguyên luồng tới GitHub Git Data API (không phân tích nội dung, gần như không tốn CPU).
4. `POST /api/publish/commit`: Worker tạo một tree (gồm `page.json` và các blob), một commit và cập nhật `main` của `docs-hub-content`. Nếu `main` vừa đổi do push khác, Worker dựng lại tree trên HEAD mới.
5. Push kích hoạt workflow `deploy-pages` (mục 4.3), đồng thời GitHub gửi webhook `push` về hub để cập nhật danh mục (mục 4.4).

### 4.2 Cập nhật từ máy tính

`git push` lên `main` của `docs-hub-content` (Claude Code, Cursor hoặc thủ công) → cùng workflow và webhook như 4.1. Với ứng dụng có repo riêng: workflow của repo đó build, lấy token GitHub App (`actions/create-github-app-token`), commit bản build vào `pages/<slug>/site/` rồi push.

### 4.3 Deploy trang (workflow `deploy-pages`, chạy trên `ubuntu-slim`)

1. Xác định các `pages/<slug>/` thay đổi (hoặc toàn bộ khi chạy tay với `all`).
2. Kiểm tra `page.json` theo schema; sai thì dừng và báo lỗi. Lần kiểm tra quyết định là `PageMetaSchema` (zod) trong `prepare-site`; `npm run validate` của repo nội dung chỉ là bước kiểm tra nhanh trước khi commit.
3. Checkout `docs-hub` (public) theo tag trong `.docs-hub/gate-ref`, `npm ci`, `npm run build -w @docs-hub/gate` (T5.1 build `sync.js`), rồi chạy `prepare-site` cho từng trang:
   `npm run prepare-site -w @docs-hub/gate -- --page <content>/pages/<slug> --commit <sha> --out apps/gate/site --sync-script apps/gate/dist/client/sync.js`
   (đường dẫn tương đối tính từ thư mục gọi lệnh; mã thoát 0 = xong, 1 = lỗi nội dung, 2 = sai tham số). Công cụ:
   - đọc `page.json` (bỏ BOM UTF-8 ở đầu nếu có) và kiểm tra bằng `PageMetaSchema` — đây là bước kiểm tra chính thức; slug lấy từ tên thư mục;
   - kiểm tra **trước khi ghi bất cứ gì**: slug, commit SHA đủ 40 ký tự, luật `site/` ở §3 (tên dành riêng ở gốc, symlink, file đặc biệt, file bí mật, tên không an toàn, `entry` tồn tại đúng hoa thường, luật `spa`, `ngsw.json`, file HTML UTF-16/UTF-32 khi `sync: true`), thư mục đầu ra chưa có hoặc đang trống và không chồng lên `site/`; `sync: true` mà không có `--sync-script` thì dừng (không bao giờ deploy thiếu script);
   - copy `site/` giữ nguyên từng byte; nếu `sync: true` thì chèn `<script src="/__hub/sync.js"></script>` ngay sau thẻ `<head …>` của mọi file `.html`/`.htm`. Không có `<head>` thì chèn sau BOM, `<!DOCTYPE>`, chú thích và thẻ `<html …>` (chèn trước `<!DOCTYPE>` sẽ đẩy trang sang quirks mode). Quét theo byte, không giải mã, không cần thư viện HTML; file UTF-16/UTF-32 bị từ chối;
   - ghi `/__hub/page.json` = `{ "slug", "commit" }` để middleware biết mình thuộc trang nào kể cả khi mở bằng URL bản deploy cũ, và `/__hub/sync.js` khi `sync: true`. Đây là hai file tĩnh: Function bắt mọi đường dẫn `functions/__hub/[[path]].ts` (T3.2/T5.2) phải chuyển `__hub/page.json` và `__hub/sync.js` sang file tĩnh bằng `next()`, nếu không gate mất nguồn lấy slug;
   - `spa: false`: giữ `404.html` của trang nếu có, không thì tạo trang 404 tiếng Việt (không chèn `sync.js`); `spa: true`: không có `404.html`, Pages tự trả `/index.html` cho đường dẫn lạ.
4. Chạy `wrangler pages deploy site --project-name <pages-project> --branch <slug>` **trong `apps/gate`**: wrangler đọc `functions/` và `wrangler.toml` ở thư mục đang đứng, nên không copy `functions/` vào thư mục deploy.
5. Gọi `POST /api/deploys` (token `deploys:report`) với `slug`, `commit`, `deploymentId`, `url`, trạng thái.

### 4.4 Đồng bộ danh mục

- Webhook `push` (kiểm chữ ký HMAC, chống xử lý lặp theo `X-GitHub-Delivery`): đọc `page.json` của các trang thay đổi, upsert bảng `pages`, thêm dòng `page_versions` (`deploy_status = pending`).
- GitHub không tự gửi lại webhook bị lỗi, nên cron 15 phút so sánh HEAD của `docs-hub-content` với commit đã xử lý và bù phần thiếu; đồng thời kiểm tra các phiên bản kẹt ở `pending` qua API Actions.

### 4.5 Xem trang

Middleware gate chạy trước mọi request (`_routes.json` bao `/*`):

1. Lấy `slug` từ `/__hub/page.json` (đóng gói theo bản deploy), đọc quy tắc của trang từ D1 (cache trong isolate 30 s).
2. `public` → cho qua. Các mức khác → cần cookie `__Host-dh` hợp lệ (HMAC, đúng slug, chưa hết hạn, đúng `cred_version`).
3. Chưa có cookie:
   - `private` → chuyển tới `hub/go/<slug>`. Hub kiểm tra phiên đăng nhập, tạo **vé** (JWT HS256, `aud = slug`, sống 60 s, `jti` dùng một lần) → `/__hub/grant?t=…` trên trang → gate kiểm vé, ghi `jti` đã dùng, đặt cookie chủ sở hữu (7 ngày).
   - `password` → form mật khẩu (HTML do gate trả) → `POST /__hub/login` → giới hạn số lần thử → so khớp → cookie 30 ngày.
   - `link` → `?k=<token>`: băm token, tra `share_links` (chưa hết hạn, chưa thu hồi) → cookie tới hạn của link (tối đa 7 ngày) → chuyển hướng bỏ `k` khỏi URL.
4. Phản hồi của trang không công khai: `Cache-Control: private, no-store`, `X-Robots-Tag: noindex`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, CSP `frame-ancestors` chỉ cho hub. **Không** dùng CSP `sandbox` (làm hỏng localStorage và In). Trang được dùng `_headers`, nên gate **đặt đè** (`set`) bốn header đầu, gửi `frame-ancestors` thành một header CSP riêng (không thay CSP của trang) và bỏ `Set-Cookie`, `Access-Control-Allow-*` do file tĩnh trả về.
5. Ghi `access_log` cho request tài liệu HTML của trang không công khai.
6. Khi vượt hạn mức Pages Functions, project đặt **fail closed**: trả lỗi, không phục vụ file.

### 4.6 Đồng bộ dữ liệu ứng dụng (`sync: true`)

Chỉ đồng bộ cho phiên chủ sở hữu; người xem khác dùng dữ liệu cục bộ như bình thường. Phía trình duyệt là `sync.js` (T5.1, D-45): mã nguồn `apps/gate/src/client/`, build bằng Vite thành một IIFE `apps/gate/dist/client/sync.js` (~16 KB, ~6,3 KB gzip, không tạo biến toàn cục), prepare-site chép thành `/__hub/sync.js`. Hợp đồng với gate nằm ở `apps/gate/src/sync-protocol.ts`; T5.2 dựng phía gate theo đúng file này.

- **Phạm vi:** chỉ chạy ở tài liệu cấp cao nhất (`window.top === window`), secure context, có `indexedDB`, `crypto.subtle`, `fetch`; chạy một lần mỗi trang (`Symbol.for('docs-hub.sync')`). Không bao giờ ném lỗi vào trang; cảnh báo ghi `console.warn('[docs-hub sync] …')`.
- **Ghi nhận thay đổi:** vá đồng bộ (trước mọi `await`) `Storage.prototype.setItem/removeItem/clear` (chỉ khi `this === localStorage`), `IDBObjectStore.prototype.put/add/delete/clear/createIndex/deleteIndex`, `IDBCursor.prototype.update/delete`, `IDBDatabase.prototype.createObjectStore/deleteObjectStore`, `IDBFactory.prototype.deleteDatabase`. Hàm gốc chạy trước, giá trị trả về và lỗi giữ nguyên; lỗi của sync không bao giờ làm hỏng lệnh ghi của app. Ghi kiểu `localStorage.x = …` (không qua hàm) được bắt bằng so dấu vân tay localStorage mỗi 10 s và khi ẩn trang.
- **Siêu dữ liệu thiết bị:** IndexedDB riêng `__docs_hub_sync` (store `meta`): `deviceId` (UUID chữ thường, `SYNC_DEVICE_ID_PATTERN`), `lastPushed` `{checksum, id}`, `baseVersion`. Không nằm trong snapshot; ghi vào DB này không tính là thay đổi. Bản ghi sai dạng (code của trang cũng ghi được DB này) bị thay bằng `deviceId` mới; trả lời `state` có `deviceId` sai dạng bị coi là body sai; gate (T5.2) cũng kiểm UUID.
- **Snapshot (payload v1):** JSON UTF-8 `{ v: 1, localStorage: [[key, value]…] (sắp theo key), indexedDB: [{ name, version, stores: [{ name, keyPath, autoIncrement, indexes, records: [[key, value]…] }] }] }`. Đọc DB bằng `indexedDB.databases()` (sắp theo tên), mở không kèm version (DB vừa biến mất thì huỷ `onupgradeneeded`, không bao giờ tạo DB), một transaction `readonly`, `getAllKeys/getAll` mỗi lượt 500 bản ghi, đóng DB ngay sau khi đọc và khi có `versionchange`.
- **Loại trừ (không bao giờ vào snapshot):** `SYNC_DEFAULT_EXCLUDE` trong `sync-protocol.ts` — nơi các SDK đăng nhập phổ biến giữ phiên và token (Firebase `firebase:authUser:*` + DB `firebaseLocalStorageDb`, Supabase `sb-*-auth-token*`, Auth0, Okta, Cognito/Amplify, MSAL, oidc-client) — cộng danh sách riêng của trang trong thuộc tính `data-sync-exclude` của thẻ `<script src="/__hub/sync.js">`: JSON `{"localStorage": [...], "indexedDB": [...]}`, mẫu glob (`*` khớp mọi chuỗi), tối đa 50 mẫu × 200 ký tự mỗi danh sách. Thuộc tính có mà sai dạng → `sync.js` không chạy (fail closed). Trang chỉ thêm được, không bỏ được mẫu mặc định. Khoá bị loại trừ cũng không tính vào dấu vân tay localStorage. T3.1/T5.2: prepare-site ghi thuộc tính này từ `page.json` (trường mới, cần chủ duyệt) trước khi bật `sync: true` cho trang nào; T5.3: khôi phục không bao giờ ghi hay xoá khoá/DB bị loại trừ.
- **Mã hoá giá trị (codec tagged JSON, không dùng zod):** kiểu JSON giữ nguyên; `undefined`, `NaN`, `±Infinity`, `-0`, `bigint`, `Date` (epoch ms), `RegExp`, `Map`, `Set`, `ArrayBuffer`, `DataView`, mọi typed array, `Blob` (`type`, base64), `File` (`name`, `type`, `lastModified`, base64) thành object có khoá `$t`; object thường có khoá `$t` riêng được bọc `{ $t: 'Object', v }`. Giá trị không hỗ trợ (hàm, symbol, `Error`, `WeakMap`, vòng lặp tham chiếu…) làm snapshot lỗi (sự kiện `failed`), dữ liệu vẫn ở máy. Giải mã chặt: tag lạ hoặc trường sai là lỗi; khoá `__proto__` vẫn là khoá thường.
- **Giới hạn:** payload ≤ 20.000.000 byte (vượt thì sự kiện `too-large`, không gửi; trong lúc mã hoá đã ước lượng cận trên số byte UTF-8 của chuỗi JSON, kể cả tiếng Việt/CJK và ký tự escape, nên dừng sớm trước khi giữ cả payload trong bộ nhớ); chunk ≤ 1.900.000 byte, cắt đúng ranh giới ký tự UTF-8 (mỗi chunk tự giải mã được, `sync_chunks.data` là TEXT); tối đa 11 chunk.
- **Upload (mỗi chunk một request, tuần tự):** `POST /__hub/sync/snapshot`, body là byte của chunk (`Content-Type: text/plain;charset=UTF-8`), header `X-Docs-Hub-Sync: 1` và `X-Docs-Hub-Sync-Meta` = JSON `{ v, upload (UUID chung các chunk), idx, count, size, checksum (SHA-256 cả payload), chunkSize, chunkChecksum (SHA-256 của chunk), deviceId, baseVersion (số hoặc null), createdAt (epoch ms trên máy), reason (start | interval | hidden | pagehide) }`. Gate kiểm trong từng request: header đánh dấu, `Sec-Fetch-Site` là `same-origin` (nếu trình duyệt gửi; mọi trang cùng site `pages.dev` nên request từ trang anh em mang cookie của trang này), không bao giờ trả header `Access-Control-*` (kể cả `OPTIONS`), chỉ nhận phiên chủ sở hữu (không nhận cookie link chia sẻ hay mật khẩu), meta hợp lệ, độ dài và SHA-256 của chunk, UTF-8 hợp lệ, đúng thứ tự, tổng kích thước ở chunk cuối. Gate **không** băm lại cả payload (10 ms CPU); `checksum` chỉ để bỏ trùng và để máy kiểm khi khôi phục.
- **Mã trả về:** `202 {v:1, received}` cho chunk chưa phải cuối; `201 {v:1, id}` khi lưu xong; `200 {v:1, id, duplicate: true}` khi `checksum` trùng bản mới nhất; `400` meta/chunk sai; `409` sai thứ tự; `413` chunk quá lớn; `401/403/404/405/410` → `sync.js` tắt đồng bộ; lỗi khác của upload (`400`, `409`, `413`, `429`, `5xx`, lỗi mạng) → thử lại ở lần kích hoạt sau. `id` là số nguyên (khớp `sync_snapshots.id`).
- **Trạng thái:** `GET /__hub/sync/state?t=…` (header đánh dấu, `cache: no-store`) → `200 {v:1, enabled, latest: null | {id, createdAt, checksum, size, deviceId}}`. Lỗi mạng hoặc `5xx` → thử lại khi `online` hoặc sau 60 s. Mọi trả lời khác (`401/403/404/405/410`, cả `408`/`429`, body sai, `enabled: false`, kể cả trang SPA trả `index.html`) → tắt đồng bộ cho đến hết phiên trang: gỡ hết bản vá và listener, không thử lại; lần mở trang sau hỏi lại. Như vậy `state` chặt hơn upload (quyết định của chủ: chỉ thử lại khi lỗi mạng hoặc `5xx`).
- **Nhịp:** tạo snapshot 2 s sau lần ghi cuối; mỗi 10 s khi trang hiện, kiểm localStorage và đẩy nếu có thay đổi và đã qua 60 s từ lần đẩy trước; đẩy ngay khi `visibilitychange → hidden` và `pagehide`; đẩy khi mở trang (`start`). Cùng một snapshot không bao giờ gửi hai lần; checksum trùng `lastPushed` thì không gửi (`unchanged`).
- **Khi đóng tab:** snapshot được chuẩn bị sẵn, nên lúc ẩn hoặc rời trang request đầu tiên được gửi đồng bộ. Trình duyệt chỉ cho 64 KiB body `keepalive` mỗi tài liệu, nên chỉ snapshot một chunk ≤ 60 KB được bảo đảm gửi khi đóng tab (`keepalive`); bản lớn hơn gửi bằng `fetch` thường (chắc chắn khi chỉ ẩn tab, cố gắng khi đóng) và được gửi lại ở lần mở sau, dữ liệu vẫn nằm trên máy. Nếu lúc ẩn hoặc rời trang đang có một upload cũ hơn chưa xong, snapshot mới được gửi ngay song song (không chờ), gate bỏ trùng theo checksum; upload cũ xong sau không kéo `lastPushed` về bản cũ.
- **Chống ghi đè trước khi có khôi phục (đến T5.3):** khi mở trang, nếu `latest` thuộc thiết bị khác và khác `baseVersion` của máy này → sự kiện `needs-restore`, máy này không đẩy gì và `sync.js` gỡ hết bản vá, listener và nhịp 10 s như khi tắt (T5.3 bật lại sau khi khôi phục).
- **Sự kiện:** `window` nhận `CustomEvent('docs-hub:sync')` với `detail` một trong `enabled`, `disabled`, `needs-restore`, `prepared`, `pushed`, `unchanged`, `failed`, `too-large` (kiểu `SyncEventDetail`), dùng cho test và chẩn đoán.
- **Chưa bắt được đến lần mở sau:** ghi từ Web Worker, service worker hoặc iframe cùng origin. Ngoài phạm vi: sessionStorage, Cache Storage, cookie, OPFS. CSP chặt của trang có thể chặn `sync.js` (kiểm ở T6.3).
- **Lưu (T5.2):** gate ghi vào `sync_snapshots` + `sync_chunks`, giữ 30 bản gần nhất mỗi trang. Cần thêm cột cho lượt upload dở dang (ví dụ `upload_id`, `completed_at`) bằng migration bổ sung, và chốt ngân sách dung lượng D1 (30 × 20 MB > 500 MB) trước khi làm. Cần chốt thêm ở T5.2: (1) hạn mức byte mỗi trang kiểm trước khi nhận chunk đầu, sao cho dữ liệu đồng bộ không bao giờ làm đầy D1 mà gate cần để ghi `jti` đã dùng và trạng thái giới hạn tần suất (ghi lỗi → gate từ chối mọi trang riêng tư), ví dụ D1 riêng cho sync hoặc trần tổng cứng; (2) mã hoá từng chunk bằng AES-GCM ở gate (đo CPU cùng SHA-256 của chunk trong 10 ms) hoặc ghi vào DECISIONS rằng chủ chấp nhận snapshot không mã hoá trong D1 và repo sao lưu.
- **Khôi phục (T5.3):** khi trang mở, `sync.js` hỏi `/__hub/sync/state`; nếu bản trên server mới hơn và máy không có thay đổi chưa đẩy → ghi đè localStorage + IndexedDB (trừ phần bị loại trừ) rồi tải lại trang một lần (cờ chống lặp).
- **Xung đột** (cả hai phía cùng đổi): bản có `createdAt` mới hơn thắng; bản thua vẫn giữ trong lịch sử; hiện thông báo nhỏ kèm nút xem trên hub.

### 4.7 Phiên bản, so sánh, khôi phục

- Danh sách phiên bản: `page_versions` (nguồn: `hub`, `push`, `import`, `app-build`) đối chiếu `git log -- pages/<slug>`.
- So sánh: hub đọc file của hai commit qua GitHub API (Worker chuyển tiếp nguyên luồng) → trình duyệt định dạng lại HTML, thay `data:…;base64,…` bằng chuỗi giữ chỗ kèm hash → jsdiff → diff2html (theo dòng, ngắt dòng).
- Khôi phục: commit mới trong đó cây `pages/<slug>` trỏ về tree SHA của phiên bản cũ (một lệnh tạo tree, không copy file) → deploy như bình thường.

### 4.8 Sao lưu

| Dữ liệu                             | Bảo vệ                                                                                                                                                |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nội dung trang                      | Git (GitHub)                                                                                                                                          |
| Bảng D1                             | Time Travel 7 ngày (gói Free)                                                                                                                         |
| Snapshot dữ liệu app                | 30 bản trong D1 + cron hub commit bản mới nhất của từng trang (khi đổi) vào `docs-hub-backup`, mỗi lượt cron xử lý một snapshot để giữ dưới 10 ms CPU |
| Cấu hình quyền (không gồm mật khẩu) | Xuất JSON vào `docs-hub-backup` hằng ngày                                                                                                             |
| Sao lưu thủ công                    | Nút "Tải bản sao lưu" trên hub; `docs-hub backup` từ máy tính                                                                                         |

Không dùng GitHub Actions để sao lưu (điều khoản coi là vùng xám).

## 5. Mô hình dữ liệu (D1)

| Bảng                                         | Cột chính                                                                                                                                                                                     | Ghi chú                                                              |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `user`, `session`, `account`, `verification` | do Better Auth sinh                                                                                                                                                                           | Chỉ một user (chủ sở hữu)                                            |
| `pages`                                      | `slug` PK, `title`, `type`, `project`, `customer`, `status`, `summary`, `tags` (JSON), `applies_to`, `verified_at`, `search_text`, `entry`, `spa`, `sync`, `current_version_id`, `updated_at` | Phản chiếu `page.json`                                               |
| `page_access`                                | `slug` PK, `visibility` (`private`/`password`/`link`/`public`), `password_hash`, `password_salt`, `cred_version`, `updated_at`                                                                | Không bao giờ vào Git; mặc định `private`; không có hàng = `private` |
| `page_versions`                              | `id`, `slug`, `commit_sha`, `tree_sha`, `message`, `source`, `deploy_status`, `deployment_id`, `deploy_url`, `file_count`, `total_bytes`, `created_at`                                        |                                                                      |
| `share_links`                                | `id`, `slug`, `token_hash`, `label`, `expires_at`, `revoked_at`, `last_used_at`, `use_count`                                                                                                  | Token chỉ hiện một lần                                               |
| `used_grants`                                | `jti` PK, `expires_at`                                                                                                                                                                        | Chống dùng lại vé                                                    |
| `rate_limits`                                | `key` PK, `window_start`, `count`                                                                                                                                                             | Thử mật khẩu: 5 lần/15 phút mỗi (slug, IP); 50 lần/giờ mỗi slug      |
| `access_log`                                 | `id`, `slug`, `at`, `kind` (`owner`/`password`/`link`/`denied`), `ip_hash` (HMAC có khoá), `path` (không có query)                                                                            | Giữ 180 ngày                                                         |
| `api_tokens`                                 | `id`, `name`, `token_hash`, `scopes` (JSON), `last_used_at`, `revoked_at`                                                                                                                     | Scope: `pages:write`, `deploys:report`, `sync:import`, `backup:read` |
| `sync_snapshots`                             | `id`, `upload_id` (unique theo slug), `slug`, `device_id`, `base_version`, `size`, `checksum`, `chunk_count`, `created_at` (giờ máy khách), `received_at`, `completed_at`, `backed_up_at`       | Chỉ bản có `completed_at` mới được tính là snapshot                  |
| `sync_chunks`                                | `snapshot_id`, `idx`, `data` (TEXT ≤ 1,9 MB)                                                                                                                                                  |                                                                      |
| `webhook_deliveries`                         | `delivery_id` PK, `event`, `received_at`, `status`                                                                                                                                            | Idempotent                                                           |
| `kv_cache`                                   | `key` PK, `value`, `expires_at`                                                                                                                                                               | Token cài đặt GitHub App (khoá `github:installation-token:<appId>:<installationId>`, giá trị `{token, expiresAt}` mã hoá AES-GCM, D-44), con trỏ cron; `expires_at` NULL = không hết hạn |

**Quy ước** (D-41; mã ở `packages/db/src/schema.ts`, SQL ở `packages/db/migrations/0000_schema_v1.sql`):

- Cột SQL viết `snake_case`, khoá Drizzle viết `camelCase` (adapter Better Auth đọc tên khoá).
- Mọi thời điểm là INTEGER mili giây (Drizzle `timestamp_ms`, trong mã là `Date`); mặc định `cast(unixepoch('subsecond') * 1000 as integer)`. Riêng `verified_at` là chuỗi ngày `YYYY-MM-DD` như trong `page.json`.
- Cột kiểu liệt kê (`visibility`, `source`, `deploy_status`, `kind`, `scopes`) là TEXT không có CHECK; giá trị hợp lệ nằm trong `packages/db/src/enums.ts` và được kiểm bằng zod ở biên. `deploy_status`: `pending` | `live` | `failed`.
- Không có khoá ngoại giữa các bảng nghiệp vụ (nối bằng `slug`); chỉ `session`/`account` → `user` của Better Auth có khoá ngoại `ON DELETE cascade`.
- Chỉ mục unique: `user.email`, `session.token`, `page_versions(slug, commit_sha)`, `share_links.token_hash`, `api_tokens.token_hash`, `sync_snapshots(slug, upload_id)`; chỉ mục thường `access_log(at)`, `access_log(slug, at)`, `sync_snapshots(slug, completed_at)`, `share_links(slug)`, `user_id` của `session`/`account` và `identifier` của `verification`.
- `sync_snapshots`: một hàng cho mỗi lượt tải lên nhiều chunk (`upload_id` do máy khách gửi kèm mỗi chunk); `created_at` là giờ máy khách (dùng khi xung đột), `received_at`/`completed_at` là giờ server; bản chưa có `completed_at` không bao giờ là "bản mới nhất".
- `id` dạng INTEGER là rowid; riêng `page_versions.id` và `sync_snapshots.id` có AUTOINCREMENT để id đã xoá không bị cấp lại.
- Xoá trang phải tự dọn theo slug trong một `db.batch`: `page_access` về `private` và tăng `cred_version`, thu hồi `share_links`, xoá `sync_snapshots`/`sync_chunks` (D-41), để trang mới dùng lại slug không thừa hưởng quyền cũ.
- Token OAuth GitHub trong `account` phải được mã hoá (`encryptOAuthTokens`) hoặc không lưu (T2.2, D-41).

Mật khẩu trang: hub sinh ngẫu nhiên 12 ký tự từ bảng 32 ký tự dễ đọc (`xxxx-xxxx-xxxx`, ~60 bit) hoặc chủ sở hữu tự đặt (≥ 12 ký tự). Lưu `PBKDF2-SHA256(HMAC-SHA256(PEPPER, mật khẩu), salt 16 byte, N lần)`, N mặc định 10.000 (cấu hình được, đo CPU ở T3.7). Đổi mật khẩu thì tăng `cred_version`, cookie cũ mất hiệu lực.

## 6. Bảo mật

- **Cô lập:** hub (`*.workers.dev`) và trang (`*.pages.dev`) khác site; mỗi trang khác origin. Tài khoản Cloudflare chỉ dùng cho docs-hub, không deploy Worker lạ cùng subdomain `workers.dev`.
- **Hub:** Better Auth (GitHub OAuth qua GitHub App), chỉ chấp nhận `OWNER_GITHUB_ID`; kiểm tra Origin cho mọi request thay đổi dữ liệu; cookie `Secure; HttpOnly; SameSite=Lax`.
- **Gate:** cookie `__Host-` riêng từng origin, ký HMAC, có `cred_version`; vé từ hub sống 60 s, dùng một lần; token chia sẻ chỉ lưu hash SHA-256; giới hạn thử mật khẩu; fail closed.
- **Secret:** không bao giờ nằm trong Git. Worker/Pages secret qua `wrangler secret`; Actions secret trong repo; máy local dùng `.dev.vars` và `.env` (gitignore, có bản `.example`).
- **Repo công khai:** không chứa tên khách, địa chỉ trang cũ, IP, dữ liệu cá nhân; GitHub secret scanning + push protection, CodeQL, Dependabot, dependency review.

| Nơi lưu                                       | Secret                                                                                                                                                                                                      |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Worker hub                                    | `BETTER_AUTH_SECRET`, `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` (PKCS#8), `GITHUB_APP_INSTALLATION_ID`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_WEBHOOK_SECRET`, `OWNER_GITHUB_ID`, `GRANT_SECRET`, `PASSWORD_PEPPER` |
| Pages project                                 | `GRANT_SECRET`, `COOKIE_SECRET`, `PASSWORD_PEPPER`, `HUB_URL`                                                                                                                                               |
| `docs-hub` Actions (environment `production`) | `CLOUDFLARE_API_TOKEN` (Workers Scripts, D1: Edit), `CLOUDFLARE_ACCOUNT_ID`                                                                                                                                 |
| `docs-hub-content` Actions                    | `CLOUDFLARE_API_TOKEN` (Pages: Edit), `CLOUDFLARE_ACCOUNT_ID`, `HUB_URL`, `HUB_DEPLOY_TOKEN`                                                                                                                |
| Repo app riêng                                | `DOCS_HUB_APP_ID`, `DOCS_HUB_APP_PRIVATE_KEY`                                                                                                                                                               |

## 7. Ngân sách hạn mức (gói free, 03/12/2026)

| Tài nguyên                | Hạn mức                                                                    | Cách giữ trong hạn mức                                                                                                     |
| ------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Workers + Pages Functions | 100.000 request/ngày (cả tài khoản), reset 07:00 giờ VN                    | 1 người dùng; file tĩnh của hub không tính                                                                                 |
| CPU                       | 10 ms/request                                                              | Giải nén, diff, định dạng làm trên trình duyệt; chèn script lúc deploy; Worker chỉ chuyển tiếp luồng; cron xử lý từng phần; đo local bằng `npm run measure:cpu -w @docs-hub/hub` (D-44), production ở T3.7 |
| Subrequest                | 50 fetch/lần gọi; 1.000 tới D1                                             | Commit nhiều file bằng một tree; blob tải lên từng request                                                                 |
| D1                        | 5 GB, 500 MB/DB, 100.000 dòng ghi/ngày, 2 MB/dòng, 50 truy vấn/lần gọi     | Chunk snapshot; `db.batch()`                                                                                               |
| Pages                     | 20.000 file/deploy, 25 MiB/file; giữ deploy 30 ngày (trừ 100 bản mới nhất) | Kiểm tra trước khi đăng; lịch sử thật ở Git                                                                                |
| GitHub Actions            | repo public: không giới hạn; repo private: 12 USD/tháng dùng chung         | Deploy trang trên `ubuntu-slim` (~1 phút)                                                                                  |
| GitHub API                | 5.000 request/giờ cho App; 80 request tạo nội dung/phút                    | Gom file vào một commit                                                                                                    |
| Webhook                   | phải trả lời trong 10 s; không tự gửi lại                                  | Xử lý nhanh rồi trả 202; cron đối soát                                                                                     |
| Context7 (lúc phát triển) | 1.000 lượt/tháng                                                           | Hết thì tra docs qua web                                                                                                   |

## 8. Môi trường và triển khai

| Môi trường | Hub                            | Trang                                                   | D1                                                                                                                                                                          |
| ---------- | ------------------------------ | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Local      | `wrangler dev` qua Vite plugin | `wrangler pages dev` với trang mẫu trong `e2e/fixtures` | Miniflare tại `apps/hub/.wrangler/state` (Vite plugin và `wrangler d1 … --local` dùng chung), tạo bảng bằng `npm run db:migrate:local`; test Worker tự migrate một D1 riêng |
| Production | `docs-hub.<acct>.workers.dev`  | `<slug>.<pages-project>.pages.dev`                      | `docs-hub-db` (apac)                                                                                                                                                        |

Không có staging. Thay đổi hub được kiểm tra bằng CI và e2e trên local trước khi merge.

**CI/CD repo `docs-hub`:**

- `ci.yml` (PR và push `main`): `npm run lint`, `typecheck`, `test`, `build`, `test:e2e`; trace Playwright chỉ lưu khi lỗi, giữ 3 ngày; `concurrency` huỷ lượt cũ.
- `deploy.yml` (push `main` sau khi CI xanh, environment `production`): ghi lại bookmark Time Travel → `wrangler d1 migrations apply --remote` → `wrangler deploy`.
- Thay đổi `apps/gate`: tạo tag `gate-vX.Y.Z`; cập nhật `.docs-hub/gate-ref` trong repo nội dung (PR) → deploy lại toàn bộ trang.
- Bảo vệ `main`: bắt buộc PR, CI xanh, cấm force push, squash merge.

**Repo `docs-hub-content`:** `deploy-pages.yml` như mục 4.3; `concurrency` theo slug.
