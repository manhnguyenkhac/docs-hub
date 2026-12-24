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
| `packages/shared`         | TypeScript + zod 4                                                                    | Schema `page.json`, kiểu API, hàm `viFold` chuẩn hoá tiếng Việt, quét nội dung nhạy cảm (`content-scan.ts`), định dạng giờ, hằng số                                                          |
| `tools/cli`               | Node (chạy thẳng TypeScript), `node:util` parseArgs                                   | `docs-hub push`, `list`, `versions`, `restore` qua API hub với token `pages:write` (D-58, D-69); xuất client hub và phần kiểm tra, đăng, khôi phục trang cho `tools/mcp`; `push --app-commit` cho bản build của repo ứng dụng, workflow mẫu ở `app-repo/` (D-77); `src/test/fake-hub.ts` là hub giả cho test |
| `tools/migrate`           | Node (chạy thẳng TypeScript), Playwright                                              | `snapshot`: tải bản đang chạy của trang (`--extra` cho file không trang nào liên kết tới; chỉ theo chuyển hướng trong cùng nguồn, không vào `/api`; chỉ ghi vào `site/` trống, nên làm lại một trang thì tải vào thư mục mới, so sánh rồi thay `site/` và `snapshot.json`); `vercel-check`: đối chiếu với file tree của bản deploy trên Vercel bằng SHA-1, giữ file cấu hình và mã function vào `vercel/`, ghi `deployment.json`; `vercel-history`: nhập các bản production cũ còn trên Vercel vào repo nội dung, mỗi bản một commit mang ngày deploy và trailer `Vercel-Deployment`/`Deployed-At`, nối sau HEAD trên một nhánh, commit cuối trả `site/` và `vercel/` về bản đang chạy (D-46); `serve`: server tĩnh chỉ trên 127.0.0.1; `compare`: so bản đang chạy với bản sao lưu (chỉ cho trang gửi GET/HEAD ngoài `/api`, kiểm tra cả từng bước chuyển hướng; chặn và liệt kê mọi request khác, WebSocket và worker). Các lệnh ghi file từ chối mọi bản checkout của repo này, ở mọi nhánh. |
| `tools/mcp`               | Node, MCP stdio viết tay (2026-07-28, 2025-11-25, 2025-06-18)                         | `list_pages`, `search_pages`, `get_page`, `check_publish`, `publish_page`, `restore_version` cho trợ lý AI (D-58, D-69) |
| `tools/setup`             | Node (chạy thẳng TypeScript), wrangler                                                | `npm run setup`: kiểm GitHub App, sinh, đặt và thay secret, đọc lại Fail closed; không deploy, không chạy migration (D-71) |
| D1 `docs-hub-db`          | SQLite (location hint `apac`)                                                         | Danh mục, phiên bản, quyền, phiên đăng nhập, snapshot dữ liệu app                                                                 |
| GitHub App `docs-hub-bot` | Quyền: Contents RW, Metadata R, Actions R; webhook `push`                             | Hub commit vào repo nội dung và sao lưu; nhận webhook; đăng nhập OAuth của chủ sở hữu                                             |

## 3. Cấu trúc thư mục

### Repo mã `docs-hub` (public)

```
docs-hub/
├─ apps/
│  ├─ hub/
│  │  ├─ worker/            # Hono (Worker): index.ts (fetch + scheduled), routes/, auth/, github/, catalog/ (đối soát), content/ (ghi và đọc
│  │  │                     #   repo nội dung, D-53), backup/ (sao lưu snapshot, D-68), cron/ (D-51), lib/, *.test.ts
│  │  │                     #   auth/ (Better Auth, chỉ chủ sở hữu, D-47; token API, D-56), test/ (công cụ chỉ cho test: GitHub API và OAuth
│  │  │                     #   giả lập, repo nội dung giả là một mô hình Git nhỏ),
│  │  │                     #   measure/ (Worker đo CPU, không deploy), demo/ (bản dùng thử trên máy, không deploy, D-63)
│  │  ├─ src/               # React SPA: routes/ (TanStack Router, routeTree.gen.ts), components/ (page, publish, versions, ui = shadcn),
│  │  │                     #   lib/, sw.ts (service worker, D-52)
│  │  ├─ public/            # favicon, manifest, icon PWA, _headers (header bảo mật cho file tĩnh)
│  │  ├─ components.json    # cấu hình shadcn (style base-maia, không đổi được)
│  │  ├─ scripts/           # measure-cpu.mjs (`npm run measure:cpu`, đo CPU dưới wrangler dev), render-icons.mjs (dựng icon PNG từ favicon.svg)
│  │  ├─ vite.config.ts, vitest.config.ts
│  │  ├─ wrangler.measure.jsonc # chỉ để đo CPU local, không bao giờ deploy
│  │  └─ wrangler.jsonc
│  └─ gate/
│     ├─ functions/         # _middleware.ts: chạy trước mọi đường dẫn, gọi src/server/gate.ts
│     ├─ src/server/        # gate.ts (quyết định), cookie, grant, login, share-link, page-cache, store (câu SQL), access-log, sync, sync-upload, sync-store (đồng bộ dữ liệu, D-65), responses (trang và header)
│     ├─ src/client/        # sync.ts (+ codec, collect, capture, transport, loop, meta, decide, restore, notice, input) → dist/client/sync.js → /__hub/sync.js
│     ├─ src/sync-protocol.ts # hợp đồng giữa sync.js và /__hub/sync/* (hằng số, header, kiểu dữ liệu)
│     ├─ src/build/         # prepare-site (Node chạy thẳng TypeScript): kiểm tra site/, copy, chèn sync.js, ghi /__hub/page.json, 404.html
│     ├─ vite.config.ts     # build sync.js thành một IIFE (`npm run build -w @docs-hub/gate`)
│     ├─ tsconfig.client.json # DOM lib cho src/client (tách khỏi kiểu Worker)
│     └─ wrangler.toml      # binding D1 cho production + preview
├─ packages/
│  ├─ db/                   # schema.ts, migrations/
│  └─ shared/
├─ tools/{cli,mcp,migrate,setup}/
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
├─ .docs-hub/gate-ref           # (T3.6) tag `gate-vX.Y.Z` của docs-hub dùng để build gate
├─ scripts/deploy-pages.mjs     # (T3.6) chọn trang cần deploy, kiểm gate-ref, báo kết quả cho hub; không thư viện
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
  "sync": true,
  "syncExclude": { "localStorage": ["pin", "nháp:*"], "indexedDB": ["khoa-rieng"] }
}
```

- Bắt buộc: `title`, `type` (`runbook | guide | handbook | app | note | other`), `project`, `status` (`active | archived | draft`).
- Quyền truy cập **không** nằm trong Git (xem §5).
- `syncExclude` (tuỳ chọn, D-74): tên khoá localStorage và tên database IndexedDB không bao giờ gửi lên hub, mẫu glob khớp trọn tên, tối đa 50 mẫu × 200 ký tự mỗi danh sách. Chỉ có tác dụng khi `sync: true`. Bản có `sync: true` không bỏ được tên nào; muốn bỏ một tên thì đăng một bản `sync: false` đã không còn tên đó trước. Mẫu mặc định (§4.6) luôn áp dụng. Không loại trừ được một phần của giá trị hay một store trong database.
- Slug: `^[a-z0-9](?:[a-z0-9-]{0,26}[a-z0-9])?$` (tối đa 28 ký tự vì Pages cắt branch alias, D-59); cấm `main`, `www`, `hub`, `api`.
- `site/`: ở gốc không được có `__hub`, `_worker.js`, `_routes.json`, `_redirects`, `functions` (không phân biệt hoa thường; `_headers` vẫn dùng được); không có symlink; không có file bí mật thường gặp ở mọi cấp (biến môi trường `.env*`, `.npmrc`, `.netrc`, `.pgpass`, `.git-credentials`, `.dev.vars`, khoá SSH `id_rsa`…, kho khoá `*.pem`, `*.key`, `*.pfx`, `*.p12`, `*.ppk`, vì wrangler tải cả dotfile lên); tên có `\`, ký tự điều khiển hoặc kết thúc bằng dấu chấm/khoảng trắng; `spa: true` cần `entry` = `index.html` và không có `404.html` ở gốc; `sync: true` không dùng được khi `site/` có `ngsw.json` (service worker Angular). `prepare-site` kiểm tra các luật này lúc deploy (D-42).
- `npm run validate` (repo nội dung, D-43) là bước kiểm tra nhanh trên máy, không cần cài thư viện: đọc `schema/page.schema.json` cho phần cấu trúc và dừng nếu gặp từ khoá schema chưa hỗ trợ; chép tay các quy tắc JSON Schema không mang được: slug, các đoạn của `entry`, khoảng trắng đầu/cuối (báo lỗi, chặt hơn zod vốn tự cắt; trừ tên trong `syncExclude`, cả hai bên đều giữ nguyên), và một phần luật `site/` của `prepare-site` (tên dành riêng ở gốc với mọi kiểu chữ: `__hub`, `_worker.js`, `_routes.json`, `_redirects`, `functions`; không symlink; `spa: true` cần `entry` = `index.html` và không có `404.html` ở gốc; `sync: true` bị từ chối khi có `ngsw.json`; tối đa 19.997 file, mỗi file ≤ 25 MiB, trừ 39 byte và độ dài thuộc tính `data-sync-exclude` cho file HTML khi `sync: true`, như `checkSiteFiles`); file bí mật, tên không an toàn và HTML UTF-16/UTF-32 chỉ `prepare-site` chặn lúc deploy. BOM UTF-8 ở đầu `page.json` được bỏ qua như `prepare-site`. Đổi một trong các quy tắc này ở `packages/shared` hay `prepare-site` thì sửa cả `scripts/validate-pages.mjs`.

## 4. Luồng dữ liệu

### 4.1 Đăng hoặc cập nhật trang từ hub (điện thoại)

1. Trình duyệt đọc file người dùng chọn; `.zip` được giải nén bằng fflate ngay trên trình duyệt, trong Web Worker (giới hạn ở D-60); HTML dán vào được lưu thành `index.html`. `/publish` đăng trang mới, `/publish?slug=<slug>` đăng phiên bản mới: bản mới thay toàn bộ `site/`. Màn hình chờ danh sách file của phiên bản đang thay để nêu các file sẽ mất; không có danh sách thì chủ sở hữu phải xác nhận mới đăng được.
2. Kiểm tra: có file `entry`, mỗi file ≤ 25 MiB, tối đa 500 file (trang lớn hơn dùng `git push`), đúng luật `site/` ở §3 (`checkSiteFiles` trong `packages/shared`, hub kiểm lại trên cùng luật); form thông tin mô tả bắt buộc.
3. Trình duyệt (hoặc CLI, MCP) gửi từng blob qua `POST /api/publish/blobs`; Worker chuyển tiếp nguyên luồng tới GitHub Git Data API, không đọc nội dung. File không đổi so với phiên bản gốc không gửi lại.
4. `POST /api/publish/commit` (`apps/hub/worker/content/commit-page.ts`, D-53): đọc HEAD, kiểm `baseTree` với tree hiện tại của `pages/<slug>`, tạo tree mới cho `site/` và `page.json`, một commit có trailer `Docs-Hub-Source: hub`, rồi đẩy `main` không `force`. Request bằng token có `appCommit` thì trailer là `Docs-Hub-Source: app-build` cùng `App-Commit: <sha>`, và ghi chú có mã ngắn của commit đó (D-77). `main` vừa đổi thì dựng lại trên HEAD mới, tối đa 3 vòng (409 `head_moved`). GitHub từ chối dời `main` (luật của repo) thì trả 409 `commit_refused`, chưa có gì được ghi. Xong thì ghi ngay phiên bản `pending` vào danh mục; ghi lỗi không làm hỏng kết quả vì webhook và cron ghi bù. SPA hiện thay đổi ngay rồi tải lại danh mục. Mỗi request commit tối đa khoảng 20 lần gọi GitHub, không phụ thuộc số file.
5. Push kích hoạt workflow `deploy-pages` (mục 4.3), đồng thời GitHub gửi webhook `push` về hub để cập nhật danh mục (mục 4.4).

### 4.2 Cập nhật từ máy tính

`git push` lên `main` của `docs-hub-content` (Claude Code, Cursor hoặc thủ công) → cùng workflow và webhook như 4.1.

**CLI và MCP (D-58).** `docs-hub push <thư mục> --slug <slug>` đọc thư mục (hoặc `site/` + `page.json`), từ chối symlink, thư mục có `.git` ở gốc và tên ẩn, lấy `GET /api/pages/:slug/meta` và mức truy cập từ `GET /api/pages`, kiểm bằng `checkSiteFiles` và `PageMetaSchema`, so SHA blob với bản hiện tại rồi gọi `publishPage`: cùng API với màn hình đăng trang. MCP `publish_page` dùng đúng phần này. Trước khi ghi, mức truy cập được đọc lại; trang người khác xem được, file sẽ mất và file có khoá phải được nêu đúng trong cờ `sharedPage`, `allowRemovingFiles`, `allowSecrets` của MCP. Khách hàng của trang đổi thì phải có câu trả lời: `--customer-change rename|transfer` ở CLI, cờ `changeCustomer` ở MCP (§4.7). Câu trả lời đi kèm hai tên đã hỏi (`customer`), lấy như hub từ `page.json` của phiên bản mới nhất; hub thấy tên khác thì trả 409 và không ghi gì. Kết quả nói theo `accessReset` của hub; `pending` thì bảo chủ sở hữu đặt trang về Riêng tư ngay. Khôi phục qua CLI và MCP được kiểm tra cùng cách (D-69). Địa chỉ và token lấy từ `DOCS_HUB_URL`, `DOCS_HUB_TOKEN`; chỉ https (trừ localhost), không theo chuyển hướng.

**Repo ứng dụng riêng (T6.5, D-77):** push vào nhánh mặc định → job `build` của ứng dụng (không có secret) → artifact → reusable workflow `publish-app.yml` của docs-hub (có token, không chạy mã ứng dụng) → `docs-hub push --app-commit` → hub commit vào `docs-hub-content` → `deploy-pages` như mọi phiên bản khác. Không đăng khi nhánh mặc định đã có commit mới hơn, khi bản build có khoá riêng hoặc token, hay khi trang chưa có trên hub. Hướng dẫn: [APP-REPO.md](APP-REPO.md).

### 4.3 Deploy trang (workflow `deploy-pages`, chạy trên `ubuntu-slim`)

1. Xác định các `pages/<slug>/` thay đổi (hoặc toàn bộ khi chạy tay với `all`).
2. Kiểm tra `page.json` theo schema; sai thì dừng và báo lỗi. Lần kiểm tra quyết định là `PageMetaSchema` (zod) trong `prepare-site`; `npm run validate` của repo nội dung chỉ là bước kiểm tra nhanh trước khi commit.
3. Checkout `docs-hub` (public) theo tag trong `.docs-hub/gate-ref` (chỉ nhận `gate-vX.Y.Z`; dừng nếu bản đó chưa có gate thật, D-57), `npm ci`, `npm run build -w @docs-hub/gate` (T5.1 build `sync.js`), rồi chạy `prepare-site` cho từng trang:
   `npm run prepare-site -w @docs-hub/gate -- --page <content>/pages/<slug> --commit <sha> --out apps/gate/site --sync-script apps/gate/dist/client/sync.js`
   (đường dẫn tương đối tính từ thư mục gọi lệnh; mã thoát 0 = xong, 1 = lỗi nội dung, 2 = sai tham số). Công cụ:
   - đọc `page.json` (bỏ BOM UTF-8 ở đầu nếu có) và kiểm tra bằng `PageMetaSchema` — đây là bước kiểm tra chính thức; slug lấy từ tên thư mục;
   - kiểm tra **trước khi ghi bất cứ gì**: slug, commit SHA đủ 40 ký tự, luật `site/` ở §3 (tên dành riêng ở gốc, symlink, file đặc biệt, file bí mật, tên không an toàn, `entry` tồn tại đúng hoa thường, luật `spa`, `ngsw.json`, file HTML UTF-16/UTF-32 khi `sync: true`), thư mục đầu ra chưa có hoặc đang trống và không chồng lên `site/`; `sync: true` mà không có `--sync-script` thì dừng (không bao giờ deploy thiếu script);
   - copy `site/` giữ nguyên từng byte; nếu `sync: true` thì chèn `<script src="/__hub/sync.js"></script>` ngay sau thẻ `<head …>` của mọi file `.html`/`.htm`. Không có `<head>` thì chèn sau BOM, `<!DOCTYPE>`, chú thích và thẻ `<html …>` (chèn trước `<!DOCTYPE>` sẽ đẩy trang sang quirks mode). Quét theo byte, không giải mã, không cần thư viện HTML; file UTF-16/UTF-32 bị từ chối;
   - ghi `/__hub/page.json` = `{ "slug", "commit" }` để middleware biết mình thuộc trang nào, bản deploy nào, kể cả khi mở bằng URL bản deploy cũ, và `/__hub/sync.js` khi `sync: true`. Gate coi hai file này là file tĩnh được bảo vệ như mọi file; đường dẫn `/__hub/*` khác mà gate không có thì trả 404;
   - `spa: false`: giữ `404.html` của trang nếu có, không thì tạo trang 404 tiếng Việt (không chèn `sync.js`); `spa: true`: không có `404.html`, Pages tự trả `/index.html` cho đường dẫn lạ.
4. Chạy `wrangler pages deploy site --project-name <pages-project> --branch <slug>` **trong `apps/gate`**: wrangler đọc `functions/` và `wrangler.toml` ở thư mục đang đứng, nên không copy `functions/` vào thư mục deploy.
5. Gọi `POST /api/deploys` (token `deploys:report`, chỉ nhận token) với `slug`, `commit`, `tree`, `status` (`live`/`failed`), `deploymentId`, `url`. Hub ghi vào phiên bản của commit đó; không có thì vào phiên bản hiện tại khi cùng tree SHA; không có nữa thì tạo phiên bản mới, và đối soát sau đó giữ lại hàng này thay vì thêm hàng `pending`. Nhờ vậy báo cáo và webhook đến trước hay sau đều được (D-57).

Mỗi trang là một job (tối đa 4 job cùng lúc, mỗi slug một hàng đợi) và luôn deploy đầu nhánh `main`. Workflow không chạy cho tới khi đặt biến `PAGES_PROJECT`, và dừng nếu thiếu `.docs-hub/gate-ref`.

### 4.4 Đồng bộ danh mục

- Webhook `POST /api/github/webhook` (D-48):
  - Kiểm chữ ký `X-Hub-Signature-256` (HMAC-SHA256, `GITHUB_WEBHOOK_SECRET`); body tối đa 512 KiB.
  - Chống xử lý lặp theo chữ ký của body (`webhook_deliveries`: `done`, `failed`; chỉ lần `failed` mới chạy lại). `X-GitHub-Delivery` không được ký nên chỉ dùng trong log.
  - Push chỉ là tín hiệu: payload không được đọc, hub đối soát với HEAD `main`. `ping` trả 200, sự kiện khác trả 202.
- Đối soát `reconcileCatalog` (`apps/hub/worker/catalog/reconcile.ts`), dùng chung cho webhook và cron:
  1. Đọc HEAD `main` (`GET /repos/{repo}/branches/main`).
  2. Đọc con trỏ `kv_cache` `catalog:content-head:2`; trùng HEAD thì dừng.
  3. Liệt kê `pages/` ở HEAD (`GET /repos/{repo}/contents/pages?ref=<sha>`) lấy tree SHA từng thư mục.
  4. Chỉ tải `page.json` (raw) của thư mục có tree SHA khác với phiên bản mà hàng `pages` được dựng từ đó, tối đa 10 trang mỗi lượt; bỏ qua thư mục đã biết là sai (`kv_cache` `catalog:invalid-trees:2`) cho tới khi nó đổi. Trang bật `sync` mà không có hàng `sync:exclude:<slug>` đọc được cũng được đọc lại, chỉ để ghi lại hàng đó: không đổi phiên bản, không xoá snapshot (D-74).
  5. Một batch D1 với số câu lệnh cố định:
     - thêm `page_versions` (`push`, `pending`);
     - upsert `pages` (kèm `search_text` = `viFold`, `current_version_id`);
     - dọn theo D-41 cho thư mục đã biến mất, và reset quyền (không xoá hàng) cho trang đổi `customer`, trừ khi có ghi chú `customer:rename:<slug>` khớp cả hai tên (D-67). Hàng danh mục đã đổi sau lúc đối soát đọc nó thì không bị ghi đè hay xoá;
     - hợp `syncExclude` của `page.json` với danh sách trong `sync:exclude:<slug>`, kể cả hàng mà một trang đã bị xoá để lại (bản tắt `sync` thì không hợp), xoá snapshot của trang có thêm tên, rồi ghi danh sách có hiệu lực, dấu vân tay và những tên `page.json` thiếu (`catalog/sync-exclude.ts`). Mọi trang bật `sync` đều có hàng này, kể cả khi danh sách trống. Trang biến mất thì hàng còn tên ở lại;
     - tiến con trỏ khi không còn trang chờ.
  - `page.json` sai thì giữ nguyên hàng cũ.
  - `pages/` không tồn tại (404) hoặc không còn thư mục trang nào là lỗi, không bao giờ được hiểu là danh mục rỗng.
- Đọc danh mục: `GET /api/pages` (cần phiên chủ sở hữu) trả `{ pages: CatalogPage[] }` trong một truy vấn D1, mới cập nhật trước. Mỗi mục gồm các trường của `page.json`, `searchText`, mức truy cập (`private` khi chưa có hàng `page_access`) và trạng thái deploy của phiên bản hiện tại. Bộ lọc tuỳ chọn cho client API (`project`, `type`, `status`, so khớp chính xác; sai giá trị → 400); không có bộ lọc theo khách hàng để tên khách không nằm trong URL và log. SPA tải cả danh mục một lần không kèm bộ lọc rồi tìm, lọc, sắp xếp trên trình duyệt (D-23, D-49). Màn hình danh mục (`/`): ô tìm (`matchesSearch` trên `searchText`), bộ lọc loại, trạng thái, dự án trên URL (`CatalogSearchSchema`), thẻ trang với mức truy cập, trạng thái, deploy lỗi, cảnh báo `verifiedAt` > 90 ngày; thẻ mở trang qua `/go/<slug>`. Hợp đồng nằm ở `packages/shared/src/catalog.ts`; không bao giờ trả mật khẩu, salt hay `cred_version`.
- Quyền truy cập: mọi câu trả lời của `/api/pages/:slug/access…`, gỡ trang, đặt lại và thu hồi link mang `PageAccess`, gồm `url` là địa chỉ người xem mở (`https://<slug>.<PAGES_HOST>/`, thêm file `entry` khi khác `index.html`), `null` khi Worker chưa cấu hình gate (D-79).
- Commit do hub tạo được ghi vào danh mục ngay (`recordHubCommit`) theo cùng luật đặt lại quyền và cùng cách ghi `sync:exclude:<slug>` (trang tạo lại qua hub thì chỉ với danh sách của chính nó); con trỏ `catalog:content-head:2` bị xoá để lượt đối soát kế tiếp so lại toàn bộ. `source` là `hub` hoặc `app-build` theo trailer `Docs-Hub-Source` khi HEAD là commit của hub và đúng trang có tên trong commit, còn lại là `push`.
- Hai trigger cron (`worker/cron/index.ts`, `CRON_STEPS`, D-51): `*/5 * * * *` chỉ chép sao lưu (§4.8); `*/15 * * * *` chạy tuần tự các bước độc lập dưới đây. Biểu thức không có trong `CRON_STEPS` thì lượt đó báo lỗi và không chạy bước nào.
  1. `reconcileCatalog`: bù webhook bị mất và làm nốt trang vượt giới hạn mỗi lượt. GitHub App chưa cấu hình thì bỏ qua.
  2. Dọn D1 trong một batch, mỗi bảng tối đa 500 hàng: `webhook_deliveries` > 30 ngày, `kv_cache` hết hạn, `used_grants` hết hạn > 1 giờ, `rate_limits` > 1 ngày, `access_log` > 180 ngày (hàng `denied` > 14 ngày, D-64), lượt đồng bộ dở dang > 1 giờ cùng chunk của nó (D-65).
  - Bước lỗi không chặn bước sau; lượt có bước lỗi được báo là lỗi trong Cron Events.
  - Phiên bản `pending` lâu không bị đổi thành `failed`: hub chỉ biết là chưa có báo cáo.

### 4.5 Xem trang

Middleware gate chạy trước mọi request (`_routes.json` bao `/*`):

1. Thiếu secret hoặc secret quá ngắn, `HUB_URL` sai, không đọc được `/__hub/page.json`, lỗi D1, mức truy cập lạ → 503 cho mọi người, kể cả trang công khai. Lỗi không được cache.
2. Lấy `slug` và `commit` từ `/__hub/page.json` (đóng gói theo bản deploy), đọc quy tắc của trang từ D1 (cache trong isolate 30 s). Cookie có chữ ký đúng mà không khớp quy tắc trong cache thì đọc lại D1 ngay; vé, đăng nhập và `?k=` luôn đọc quy tắc mới. Chiều ngược lại vẫn trễ tối đa 30 s: trang vừa đổi từ `public` sang `private`/`gone`, hay link vừa thu hồi, còn mở được ở isolate đã có cache.
3. `gone` → 410 cho mọi người (kể cả chủ sở hữu), mọi đường dẫn, mọi URL bản deploy. `public` → cho qua, giữ nguyên phản hồi. Mọi request chuyển cho asset server của Pages có thêm `__hub_deploy=<commit>` trong query (bỏ lại khỏi `Location` khi chuyển hướng): asset server giữ file một tuần theo cả URL, nên thiếu phần này thì file đã bỏ khỏi trang vẫn đọc được (D-72).
4. Các mức khác cần cookie `__Host-dh` hợp lệ (HMAC, đúng slug, chưa hết hạn, đúng `cred_version`; D-61). Cookie chủ sở hữu mở mọi mức trừ `gone`; cookie mật khẩu hay link chỉ có giá trị khi trang đang ở đúng mức đó.
5. Chưa có cookie: request không phải điều hướng → 401, không chuyển hướng. Điều hướng:
   - `private` → 302 tới `hub/go/<slug>?to=<đường dẫn>`. Hub kiểm tra phiên đăng nhập, tạo **vé** (JWT HS256, `aud = slug`, sống 60 s, `jti` dùng một lần) → `GET /__hub/grant?t=…` trên trang → gate kiểm vé, ghi `jti` đã dùng, đặt cookie chủ sở hữu (7 ngày). Prefetch và `HEAD` không đốt vé. Vé sai, quá hạn, đã dùng hoặc ký trước lần đăng xuất mọi thiết bị (`iat` ≤ `cred_version`, D-72) → 403 với nút "Mở lại từ hub", không tự chuyển hướng.
   - `password` → form mật khẩu (401, HTML do gate trả) → `POST /__hub/login` (form ≤ 8 KiB, đúng `Origin`) → giới hạn số lần thử → so khớp → cookie 30 ngày. `GET /__hub/login` → 303 về trang.
   - `link` → `?k=<token>`: băm token, tra `share_links` (chưa hết hạn, chưa thu hồi) → cookie tới hạn của link (tối đa 7 ngày) → chuyển hướng bỏ `k` khỏi URL. Không có hoặc sai token → 403, cùng một câu cho mọi lý do.
6. Phản hồi của trang không công khai: `Cache-Control: private, no-store`, `X-Robots-Tag: noindex`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `Cross-Origin-Resource-Policy: same-origin` (các trang cùng site `pages.dev`), CSP `frame-ancestors` chỉ cho hub; bỏ `Link`, `ETag`, `Last-Modified`, `Expires` và bỏ `If-*`, `Range` của request, nên file luôn trả 200 đủ nội dung. **Không** dùng CSP `sandbox` (làm hỏng localStorage và In). Trang được dùng `_headers`, nên gate **đặt đè** (`set`) các header trên, gửi `frame-ancestors` thành một header CSP riêng (không thay CSP của trang) và bỏ `Set-Cookie`, `Access-Control-Allow-*` do file tĩnh trả về.
7. Ghi `access_log` cho mỗi tài liệu HTML của trang không công khai và mỗi lần bị từ chối (gồm 302 về hub, vé sai, mật khẩu sai), không ghi lượt 429. Lượt mở chỉ ghi khi `Sec-Fetch-Dest` là `document` hoặc không có, hoặc là `empty` với `Sec-Fetch-Mode: navigate` (service worker của trang chuyển tiếp lượt mở); nhập sai mật khẩu và vé bị từ chối thì không xét header này. Lượt mở: tối đa 1 hàng mỗi trang, mạng và loại trong 10 phút, đường dẫn cắt còn 200 ký tự. Lượt bị từ chối: trong một isolate tối đa 1 hàng mỗi trang, mạng và phút, thêm trần 3 hàng mỗi phút cho mọi trang, đường dẫn cắt còn 100 ký tự (D-64). Ghi bằng `waitUntil`; lỗi ghi không ảnh hưởng phản hồi.
8. Khi vượt hạn mức Pages Functions, project phải **fail closed**: trả lỗi, không phục vụ file. Mặc định của Cloudflare là mở, riêng cho từng môi trường, và `wrangler.toml` không đặt được, nên T1.7 đặt `fail_open` = `false` cho cả preview lẫn production rồi đọc lại.
9. Trang có `manifest.webmanifest` mà không công khai cần `crossorigin="use-credentials"` trong thẻ `<link rel="manifest">`, nếu không trình duyệt tải manifest không kèm cookie và nhận 401 (M6).

**Xem nhật ký trên hub (T4.8, D-78):** hợp đồng `packages/shared/src/access-log.ts`, chỉ phiên của chủ. `GET /api/access-log?slug=&kind=&before=` → `{entries[], next}`; mỗi mục có `id`, `slug`, `title` (`null` khi trang không còn trong danh mục), `kind`, `path`, `at`; không có `ip_hash`. 50 mục mỗi lần, mới nhất trước; gửi lại `next` ở `before` để lấy tiếp. Tham số sai → 400. `kind=denied` chỉ tìm trong 14 ngày gần nhất. Màn hình `/access-log` (bộ lọc trên URL, nhóm theo ngày giờ Việt Nam) mở từ Cài đặt và từ mục Quyền truy cập của trang.

### 4.6 Đồng bộ dữ liệu ứng dụng (`sync: true`)

Chỉ đồng bộ cho phiên chủ sở hữu; người xem khác dùng dữ liệu cục bộ như bình thường. Phía trình duyệt là `sync.js` (T5.1, D-45): mã nguồn `apps/gate/src/client/`, build bằng Vite thành một IIFE `apps/gate/dist/client/sync.js` (~41 KB, ~15,4 KB gzip, trần trong test 44.000 và 16.384 byte; không tạo biến toàn cục), prepare-site chép thành `/__hub/sync.js`. Hợp đồng với gate nằm ở `apps/gate/src/sync-protocol.ts`; T5.2 dựng phía gate theo đúng file này.

- **Phạm vi:** chỉ chạy ở tài liệu cấp cao nhất (`window.top === window`), secure context, có `indexedDB`, `crypto.subtle`, `fetch`; chạy một lần mỗi trang (`Symbol.for('docs-hub.sync')`). Không bao giờ ném lỗi vào trang; cảnh báo ghi `console.warn('[docs-hub sync] …')`.
- **Ghi nhận thay đổi:** vá đồng bộ (trước mọi `await`) `Storage.prototype.setItem/removeItem/clear` (chỉ khi `this === localStorage`), `IDBObjectStore.prototype.put/add/delete/clear/createIndex/deleteIndex`, `IDBCursor.prototype.update/delete`, `IDBDatabase.prototype.createObjectStore/deleteObjectStore`, `IDBFactory.prototype.deleteDatabase`. Hàm gốc chạy trước, giá trị trả về và lỗi giữ nguyên; lỗi của sync không bao giờ làm hỏng lệnh ghi của app. Ghi kiểu `localStorage.x = …` (không qua hàm) được bắt bằng so dấu vân tay localStorage mỗi 10 s và khi ẩn trang.
- **Siêu dữ liệu thiết bị:** IndexedDB riêng `__docs_hub_sync` (store `meta`), không nằm trong snapshot; ghi vào DB này không tính là thay đổi. Bản ghi `state`: `deviceId` (UUID chữ thường, `SYNC_DEVICE_ID_PATTERN`), `lastPushed` `{checksum, id}`, `baseVersion` và `baseCreatedAt` (bản gốc: bản mà dữ liệu trên máy dựa vào), `changedAt` (lúc chủ sở hữu sửa lần cuối mà chưa gửi xong), `clockSkew` (giờ gate trừ giờ máy), `fresh`, `startedEmpty` (máy bắt đầu từ trống), `gaveUp` (một lần khôi phục đã bị bỏ qua), `reset` (dấu đặt lại đã xử lý), `restored` (kết quả khôi phục để lượt mở sau báo lại). Bản ghi `restore` và `phase` (`writing`, `resumed`, `given-up`) chỉ tồn tại khi một lần khôi phục chưa xong. Bản ghi sai dạng (code của trang cũng ghi được DB này) bị thay bằng `deviceId` mới; gate cũng kiểm UUID.
- **Snapshot (payload v1):** JSON UTF-8 `{ v: 1, localStorage: [[key, value]…] (sắp theo key), indexedDB: [{ name, version, stores: [{ name, keyPath, autoIncrement, indexes, records: [[key, value]…] }] }] }`. Đọc DB bằng `indexedDB.databases()` (sắp theo tên), mở không kèm version (DB vừa biến mất thì huỷ `onupgradeneeded`, không bao giờ tạo DB), một transaction `readonly`, `getAllKeys/getAll` mỗi lượt 500 bản ghi, đóng DB ngay sau khi đọc và khi có `versionchange`.
- **Loại trừ (không bao giờ vào snapshot):** `SYNC_DEFAULT_EXCLUDE` trong `sync-protocol.ts` — nơi các SDK đăng nhập phổ biến giữ phiên và token (Firebase `firebase:authUser:*` + DB `firebaseLocalStorageDb`, Supabase `sb-*-auth-token*`, Auth0, Okta, Cognito/Amplify, MSAL, oidc-client) — cộng danh sách riêng của trang trong thuộc tính `data-sync-exclude` của thẻ `<script src="/__hub/sync.js">`: JSON `{"localStorage": [...], "indexedDB": [...]}`, mẫu glob (`*` khớp mọi chuỗi), tối đa 50 mẫu × 200 ký tự mỗi danh sách. Thuộc tính có mà sai dạng → `sync.js` không chạy (fail closed). Trang chỉ thêm được, không bỏ được mẫu mặc định. Khoá bị loại trừ cũng không tính vào dấu vân tay localStorage. `prepare-site` ghi thuộc tính này từ `syncExclude` của `page.json` (D-74). Tên và mẫu so theo NFC. Thêm tên thì hub xoá mọi snapshot của trang, vì chúng còn chứa phần vừa bị loại trừ (bản trong `docs-hub-backup` vẫn còn); các thiết bị gửi lại phần được phép ở lần mở sau, với thời điểm sửa cũ. Khôi phục không ghi hay xoá khoá/DB bị loại trừ; riêng "Xoá khỏi máy này" sau khi trang bị đặt lại chỉ giữ danh sách mặc định.
- **Danh sách phải khớp với hub (D-74):** `sync.js` gửi dấu vân tay của danh sách (8 byte đầu của SHA-256 trên danh sách tên đã chuẩn hoá, dạng hex) trong `?exclude=` của `GET /__hub/sync/state` và trường `exclude` của meta từng chunk; danh sách trống thì không gửi gì. Gate so với `kv_cache` `sync:exclude:<slug>`: khác, không có hàng, hoặc hàng không đọc được → `412 exclude_changed`. Vì hub giữ danh sách hợp, một `git push` quên tên làm đồng bộ dừng chứ không làm lộ phần đó. Lúc ghi chunk đầu, câu lệnh D1 so lại lần nữa, nên danh sách đổi giữa chừng cũng không lọt. Chỉ chủ sở hữu nhận được `412`, nên thay đổi trong lượt mở đó vẫn được ghi thời điểm, và máy mới vẫn được coi là mới.
- **Sửa trong hub (D-80):** form thông tin và form đăng trang bật, tắt `sync` và sửa `syncExclude`. Luật nằm ở máy chủ; form chỉ nói trước, bằng cùng hàm `changeExclusions` (`apps/hub/src/lib/sync-exclusions.ts`, `lib/use-copies-question.ts`). Trước khi lưu, form báo trang không đồng bộ được: `ngsw.json`, file HTML không còn chỗ cho thẻ `sync.js`, mọi lỗi file khiến hub từ chối bật `sync` (`lib/site-errors.ts`), và file HTML UTF-16/UTF-32 khi chọn file để đăng (`isUnsupportedEncoding` trong `packages/shared/src/site-check.ts`, `prepare-site` dùng chung). File tên giống service worker chỉ có cảnh báo. Tắt `sync` thì hub không kiểm file, nên luôn tắt được; bản dữ liệu mới nhất chưa sao lưu vẫn vào `docs-hub-backup` sau đó.
- **Mã hoá giá trị (codec tagged JSON, không dùng zod):** kiểu JSON giữ nguyên; `undefined`, `NaN`, `±Infinity`, `-0`, `bigint`, `Date` (epoch ms), `RegExp`, `Map`, `Set`, `ArrayBuffer`, `DataView`, mọi typed array, `Blob` (`type`, base64), `File` (`name`, `type`, `lastModified`, base64) thành object có khoá `$t`; object thường có khoá `$t` riêng được bọc `{ $t: 'Object', v }`. Giá trị không hỗ trợ (hàm, symbol, `Error`, `WeakMap`, vòng lặp tham chiếu…) làm snapshot lỗi (sự kiện `failed`), dữ liệu vẫn ở máy. Giải mã chặt: tag lạ hoặc trường sai là lỗi; khoá `__proto__` vẫn là khoá thường.
- **Giới hạn:** payload ≤ 20.000.000 byte (vượt thì sự kiện `too-large`, không gửi; trong lúc mã hoá đã ước lượng cận trên số byte UTF-8 của chuỗi JSON, kể cả tiếng Việt/CJK và ký tự escape, nên dừng sớm trước khi giữ cả payload trong bộ nhớ); chunk ≤ 250.000 byte để vừa 10 ms CPU của gate (D-65), cắt đúng ranh giới ký tự UTF-8 (mỗi chunk tự giải mã được, `sync_chunks.data` là TEXT); tối đa 81 chunk.
- **Upload (mỗi chunk một request, tuần tự):** `POST /__hub/sync/snapshot`, body là byte của chunk (`Content-Type: text/plain;charset=UTF-8`), header `X-Docs-Hub-Sync: 1` và `X-Docs-Hub-Sync-Meta` = JSON `{ v, upload (UUID chung các chunk), idx, count, size, checksum (SHA-256 cả payload), chunkSize, chunkChecksum (SHA-256 của chunk), deviceId, baseVersion (số hoặc null), createdAt, edited, reset, reason (start | interval | hidden | pagehide | archive) }`. `createdAt` là lúc chủ sở hữu sửa lần cuối, theo giờ gate; dưới 1e12 (`FIRST_EDIT_MS`) nghĩa là chưa ai sửa. `edited`: có thay đổi của chủ chưa từng được tải lên, hoặc là bản thua (`archive`), kể cả khi chỉ có thứ app tự ghi. `reset`: dấu đặt lại mà máy đang theo. Gate lưu `created_at = min(createdAt, max(giờ gate, created_at của bản mới nhất + 1))`, nên máy có đồng hồ chạy nhanh không chặn được máy khác. Gate kiểm trong từng request: header đánh dấu, `Sec-Fetch-Site` là `same-origin` (nếu trình duyệt gửi; mọi trang cùng site `pages.dev` nên request từ trang anh em mang cookie của trang này), không bao giờ trả header `Access-Control-*` (kể cả `OPTIONS`), chỉ nhận phiên chủ sở hữu (không nhận cookie link chia sẻ hay mật khẩu), meta hợp lệ, độ dài và SHA-256 của chunk, UTF-8 hợp lệ, đúng thứ tự, tổng kích thước ở chunk cuối. Gate **không** băm lại cả payload (10 ms CPU); `checksum` chỉ để bỏ trùng và để máy kiểm khi khôi phục.
- **Mã trả về:** `202 {v:1, received}` cho chunk chưa phải cuối, kể cả chunk gửi lại đúng như bản đã lưu; `201 {v:1, id, previous}` khi lưu xong (`previous`: bản mới nhất ngay trước đó, hoặc `null`); `200 {v:1, id, duplicate: true}` khi `checksum` trùng bản mới nhất (nếu `edited` thì bản đó được đánh dấu và nâng thời điểm); `400` meta/chunk sai; `409` sai thứ tự hoặc chunk gửi lại khác bản đã lưu (`other_chunk`), hoặc trang đã bị đặt lại (`page_reset`); `413` chunk quá lớn; `401/403/404/405/410` và `412` (`exclude_changed`) → `sync.js` tắt đồng bộ; lỗi khác của upload (`400`, `409`, `413`, `429`, `5xx`, lỗi mạng) → thử lại ở lần kích hoạt sau, riêng `429` thì không gửi gì trước `Retry-After`. `id` là số nguyên (khớp `sync_snapshots.id`).
- **Trạng thái:** `GET /__hub/sync/state?t=…` (header đánh dấu, `cache: no-store`) → `200 {v:1, enabled, now, slug, hubUrl, reset, latest, history}`: `now` là giờ gate, `reset` là dấu đặt lại của trang (0 khi chưa từng), `history` có nhiều nhất 31 bản và bản đầu là `latest`; mỗi bản có `{id, createdAt, checksum, size, chunks, deviceId, baseVersion}`. Lỗi mạng hoặc `5xx` → thử lại khi `online` hoặc sau 60 s. Mọi trả lời khác (`401/403/404/405/410`, cả `408`/`429`, body sai, `enabled: false`, kể cả trang SPA trả `index.html`) → tắt đồng bộ cho đến hết phiên trang, không thử lại; lần mở trang sau hỏi lại. Máy chưa từng đồng bộ thì gỡ hết bản vá và listener; máy đã từng đồng bộ vẫn ghi lại thời điểm chủ sửa, như khi mất mạng. Như vậy `state` chặt hơn upload (quyết định của chủ: chỉ thử lại khi lỗi mạng hoặc `5xx`).
- **Nhịp:** tạo snapshot 2 s sau lần ghi cuối. Khi trang hiện, mỗi 10 s kiểm localStorage và đẩy nếu có thay đổi và đã đủ khoảng chờ: 60 s hoặc 15 s × số chunk, lấy số lớn hơn; chỉ có thứ app tự ghi thì ít nhất 15 phút. Trước khi đẩy, và khi trang hiện lại, hỏi lại `state` nếu câu trả lời cuối cũ hơn 60 s. Khi mở trang (`start`), khi `visibilitychange → hidden` và `pagehide` thì đẩy ngay, trừ lúc ẩn trang với bản trên 4 chunk chưa đủ khoảng chờ. Cùng một snapshot không bao giờ gửi hai lần; checksum trùng `lastPushed` thì không gửi (`unchanged`).
- **Khi đóng tab:** snapshot được chuẩn bị sẵn, nên lúc ẩn hoặc rời trang request đầu tiên được gửi đồng bộ. Trình duyệt chỉ cho 64 KiB body `keepalive` mỗi tài liệu, nên chỉ snapshot một chunk ≤ 60 KB được bảo đảm gửi khi đóng tab (`keepalive`); bản lớn hơn gửi bằng `fetch` thường (chắc chắn khi chỉ ẩn tab, cố gắng khi đóng) và được gửi lại ở lần mở sau, dữ liệu vẫn nằm trên máy. Nếu lúc ẩn hoặc rời trang đang có một upload cũ hơn chưa xong, snapshot mới được gửi ngay song song (không chờ), gate bỏ trùng theo checksum; upload cũ xong sau không kéo `lastPushed` về bản cũ.
- **Sự kiện:** `window` nhận `CustomEvent('docs-hub:sync')` với `detail` một trong `enabled`, `disabled`, `needs-restore` (gate có bản mới hơn nhưng lượt mở này không khôi phục), `restoring`, `restored`, `conflict`, `prepared`, `pushed`, `unchanged`, `failed`, `too-large` (kiểu `SyncEventDetail`), dùng cho test và chẩn đoán. Dữ liệu quá 20 MB hoặc có kiểu không mã hoá được thì chủ còn thấy một thông báo trên trang, một lần mỗi lượt mở (D-82).
- **Chưa bắt được đến lần mở sau:** ghi từ Web Worker, service worker hoặc iframe cùng origin. Ngoài phạm vi: sessionStorage, Cache Storage, cookie, OPFS. CSP chặt của trang có thể chặn `sync.js` (kiểm ở T6.3).
- **Lưu (T5.2, D-65):** `apps/gate/src/server/sync*.ts` ghi vào `sync_snapshots` + `sync_chunks`. Thứ tự kiểm: trang đã gỡ (410) → cookie chủ sở hữu (401) → `X-Docs-Hub-Sync: 1` và `Sec-Fetch-Site` là `same-origin` nếu có (403) → phương thức (405) → meta (400), cỡ (413), độ dài, SHA-256 và UTF-8 của chunk (400) → `pages.sync` bật (404) → danh sách loại trừ khớp (412) → trang bị đặt lại (409) → thứ tự chunk (409) → trần ngày (429) → ngân sách (507); thua cuộc đua với lượt khác → 503. Lỗi D1 → 503. Mỗi chunk là một transaction nên không có trạng thái lưu nửa chừng; một request dùng tối đa 14 câu lệnh D1.
- **Ngân sách lưu:** 60 MB mỗi trang, 300 MB mọi trang, kể cả lượt dở dang. Vượt của trang: bỏ lượt dở dang trước, rồi bản không `edited`, rồi bản cũ nhất, trừ `latest` và bản hub đang chép. Vượt của tổng: từ chối, không xoá gì. Nhiều nhất 10 lượt dở dang mỗi trang. Mỗi ngày UTC nhiều nhất 2.900 chunk cho mọi trang (`rate_limits`, khoá `sync:day`), 290 chunk cuối chỉ cho lượt có tối đa 4 chunk; hết thì 429 kèm `Retry-After`.
- **Giữ bản:** 30 bản hoàn chỉnh theo thứ tự: bản vừa lưu, 3 bản mới nhất không `edited` (`SYNC_KEEP_UNEDITED`), các bản `edited`, rồi `id` lớn nhất. Cộng `latest`, và bản hub đang chép sang repo sao lưu (`kv_cache`, khoá `backup:progress`), nếu chúng không nằm trong số đó. `history` liệt kê nhiều nhất 31 bản theo cùng thứ tự ưu tiên.
- **Quyết định khi mở trang (T5.3, D-73, `decide.ts`)**, so dữ liệu trên máy với `latest` và `history`:
  - Bản mới nhất cũ hơn bản gốc của máy, và bản máy gửi cuối không còn trên gate: hub đã xoá snapshot (D-74), máy gửi dữ liệu của mình lên trên. Luật này đứng trước các luật dưới.
  - Không ai khác đẩy từ lần trước, hoặc hai bên giống nhau: đẩy phần khác nếu có.
  - Gate mới hơn, máy không có thay đổi chưa gửi: khôi phục, không thông báo. Cũng vậy khi chủ vừa dùng lại một bản cũ trên hub (D-70).
  - "Đã gửi" nghĩa là dữ liệu trùng checksum với bản gốc, với bản máy này gửi sau bản gốc, hoặc với một bản có `createdAt` từ `max(changedAt, baseCreatedAt + 1)` trở đi. Trùng với bản cũ hơn, hoặc với bản của máy khác có trước lúc sửa, vẫn là thay đổi chưa gửi.
  - Máy có thay đổi của chủ, gate chỉ hơn ở thứ app tự ghi: máy thắng.
  - Cả hai cùng đổi: `createdAt` lớn hơn thắng. Máy thua thì tải bản của mình lên lịch sử trước (`reason: archive`), xong mới khôi phục; tải lên lỗi thì không ghi đè gì.
- **Khôi phục** tải trang 3 lượt:
  1. Tải các chunk, kiểm `size` và SHA-256, giải mã thử. Lưu bản ghi `restore` (dữ liệu mới và dữ liệu cũ của máy), đặt khoá localStorage `__docs_hub_sync`, chặn mọi lệnh ghi của trang cũ rồi tải lại. Các tab khác của trang thấy khoá này và tải lại theo.
  2. `sync.js` chạy trước app, thấy khoá thì ẩn phần còn lại của trang, giữ Web Lock `__docs_hub_sync`, chụp lại dữ liệu và so với lúc quyết định; khác thì bỏ. Giống thì lưu `phase: writing`, ghi dữ liệu, cập nhật siêu dữ liệu trong một transaction, bỏ khoá, tải lại.
  3. App chạy với dữ liệu mới. Lượt này không khôi phục nữa, để không lặp.
- **Phạm vi ghi khi khôi phục:** mọi khoá và database ngoài danh sách loại trừ bị thay cho khớp snapshot, kể cả xoá thứ snapshot không có. Thứ bị loại trừ không bị đọc, ghi hay xoá.
- **Khôi phục bị gián đoạn:** đã có `phase` thì không tab nào chạy app hay đẩy dữ liệu, lần mở sau ghi lại từ đầu. Hết chỗ: trả lại dữ liệu cũ của máy và báo. Tab khác giữ database: chờ, sau 5 s nhờ chủ đóng tab đó. Lỗi từ lần thứ hai: có nút "Mở trang, không đồng bộ lần này". Lựa chọn đó được giữ ở `phase: given-up`; thứ chủ sửa khi đó vào lịch sử ở lần mở sau, còn nếu trang đã bị đặt lại trong lúc đó thì hỏi chủ.
- **Trang bị đặt lại:** khi trang bị gỡ hoặc giao cho khách khác, hub xoá snapshot và tăng dấu `sync:reset:<slug>` (`kv_cache`, không hết hạn). Máy còn dữ liệu từ trước đó hỏi chủ: "Giữ dữ liệu", "Xoá khỏi máy này" hoặc "Để sau". Chưa trả lời thì không gửi và không khôi phục gì. Máy trống hoặc có đúng bản mới nhất thì không hỏi, trừ khi trên máy còn dữ liệu chỉ bị danh sách của trang loại trừ. Chọn "Giữ" trong trường hợp đó không ghi thời điểm sửa mới. Thời điểm sửa có từ trước lúc trang mở mà máy chưa biết lần đặt lại bị bỏ, cả trong snapshot đã chuẩn bị.
- **Thông báo:** chỉ khi đã quyết thay chủ, khi cần hỏi hoặc khi lỗi; nằm trong shadow root, `role="status"`, đóng được, có link tới trang trên hub.
- **Dữ liệu ở lại trên máy:** mọi máy mà chủ mở trang khi đã đăng nhập đều giữ bản sao đầy đủ. Đăng xuất **không** xoá bản sao đó: trên máy dùng chung phải xoá dữ liệu trang trong trình duyệt.

- **Xem và dùng lại trên hub (D-70):** hợp đồng `packages/shared/src/snapshots.ts`, chỉ phiên của chủ sở hữu. `GET /api/pages/:slug/snapshots` → `{sync, exclusions?, missingExclusions?, snapshots[]}`, bản đang dùng đứng đầu, không có dữ liệu; `exclusions` là các tên đang có hiệu lực, đọc từ `kv_cache`, có cả khi `sync` tắt. `POST /api/pages/:slug/snapshots/:id/use` đặt `created_at = max(giờ hub, bản đang dùng + 1)` và `backed_up_at = NULL` rồi trả danh sách mới; chọn bản đang dùng thì không ghi gì. Màn hình trang có mục "Dữ liệu đã lưu" khi trang bật đồng bộ hoặc còn bản đã lưu; tải về dùng API của §4.8 và kiểm SHA-256 ở trình duyệt.
- **Nạp từ bản sao lưu (D-81):** mục "Dữ liệu đã lưu" → "Nạp từ bản sao lưu". Trình duyệt đọc file trong một worker (`apps/hub/src/lib/backup-file.ts`), giữ các bản của trang đang mở, kiểm SHA-256 với `manifest.json`, bỏ những tên hub ghi ở `sync:exclude:<slug>` và danh sách mặc định của `sync.js`, rồi gửi từng mảnh tới `POST /api/pages/:slug/snapshots/import`. `GET` cùng đường dẫn → `{excluded, reset, customer}`. Chỉ phiên của chủ, cùng origin. Worker gọi `receiveChunk` của gate, nên bản mới chịu mọi giới hạn của một lần tải lên từ thiết bị; `device_id` là `IMPORT_DEVICE_ID`, `created_at` là lúc nạp. Tới mảnh cuối bản đó mới thành bản đang dùng; bản dở dang bị cron dọn sau 1 giờ. Mất mạng giữa chừng thì bấm lại là gửi tiếp từ mảnh đang dở.

### 4.7 Phiên bản, so sánh, khôi phục

- Danh sách: `GET /api/pages/:slug/versions?page=n` đọc lịch sử commit của `pages/<slug>` trên GitHub, 30 bản mỗi trang, ghép trạng thái deploy từ `page_versions`. Nguồn (`hub`, `push`, `import`, `app-build`) lấy từ trailer của commit, rồi từ `page_versions`, mặc định `push`. Bản nhập từ Vercel xếp theo ngày deploy thật (`Deployed-At`).
- Nhãn "Đang chạy" là phiên bản mới nhất có deploy `live`. Có bản mới hơn mà hub không có kết quả deploy, hoặc trang đã gỡ, thì không gắn nhãn. Sau khi đăng, sửa hoặc khôi phục, màn hình hỏi lại danh sách mỗi 10 giây khi tab đang hiện, tối đa 10 phút, để báo lần deploy đã xong hay lỗi. Tên phiên bản và nhãn trạng thái dùng chung cho SPA, CLI và MCP (`packages/shared/src/version-text.ts`, `labels.ts`).
- So sánh: `/pages/<slug>/compare?from=<commit>&to=<commit>`. Trình duyệt tải cây file của hai commit (`GET /api/pages/:slug/versions/:commit/files`), ghép theo đường dẫn và blob SHA (thêm, xoá, sửa, đổi tên), mở file thì tải hai blob (`GET /api/blobs/:sha`, luôn là tệp tải về) và so trong Web Worker: thay data URI bằng chuỗi giữ chỗ → ngắt dòng HTML/CSS/JS → jsdiff → diff2html theo dòng, 3 dòng ngữ cảnh (D-54).
- Khôi phục: `POST /api/pages/:slug/restore { commit }` tạo commit mới trong đó cây `pages/<slug>` trỏ về tree SHA của phiên bản cũ (một lệnh tạo tree, không copy file) → deploy như bình thường. Commit phải thuộc `main`. Bản cũ có `customer` khác thì hub hỏi trước, xem mục dưới.
- **Đổi khách hàng (D-67):** đăng, sửa thông tin hoặc khôi phục mà `customer` khác bản hiện tại thì request phải có `customerChange`, và nên có `customer {from, to}` là hai tên đã hiện cho chủ sở hữu. Thiếu câu trả lời, hub thấy tên khác, hoặc lần dựng lại trên `main` mới thấy tên khác lần đầu → `409 customer_change_required` kèm hai tên, chưa ghi gì.
  - `rename` giữ quyền, link và dữ liệu. Trước khi dời `main`, hub lưu ghi chú `customer:rename:<slug>:<commit>` trong `kv_cache` (2 giờ) để webhook không đặt lại quyền. Ghi chú chỉ bị xoá khi hàng trong danh mục đã mang tên mới; ghi chú nối tiếp (A→B, B→C) vẫn giải thích A→C, và lượt đối soát ghi tên mới thì giữ ghi chú bắt đầu từ tên đó.
  - `transfer`, hoặc `rename` khi danh mục ghi khách khác `from` mà không ghi chú nào giải thích: đặt lại như D-41.
  - `waitUntil` được đăng ký trước khi dời `main`. Ngay sau khi `main` dời: `recordCustomer`, một batch D1, thử 2 lần: ghi khách mới và bỏ phiên bản hiện tại của hàng nếu hàng chưa bị ai ghi từ lúc đọc, đặt lại quyền, dọn ghi chú, xoá con trỏ HEAD. Đặt lại xong mà hàng chưa mang tên mới thì để một ghi chú "đã xử lý" (dấu `done`), để webhook không đặt lại lần nữa. Lượt đối soát đọc ghi chú này trước HEAD; thấy khách không đổi thì xoá nó. Trước khi dời `main` để giao khách khác, hub chỉ xoá ghi chú dẫn tới tên mới. Hàng phiên bản ghi sau, không đè hàng mới hơn.
  - Trang tạo lại trên slug còn hàng cũ, và trang mà `main` đã ghi đúng khách mới khi chủ sở hữu chọn giao khách khác: chạy batch `recordCustomer` trước khi dời `main`. Batch này lỗi thì request dừng, chưa dời `main`. Trang còn tồn tại mà request lỗi sau bước này thì câu trả lời lỗi có `error.accessReset: 'done'`; hub, CLI và MCP nói rõ quyền đã đóng.
  - Trả `{ commit, accessReset? }`. `accessReset` có mỗi khi request đặt lại hoặc phải đặt lại trang: giao khách khác (kể cả khi trang đã ở khách mới), tạo lại trang trên slug còn hàng cũ, hoặc một `git push` trước đó đã đổi khách mà danh mục chưa thấy. `pending` nghĩa là chưa đặt lại được và webhook hoặc lượt đối soát sẽ làm.
  - Lượt đối soát xoá ghi chú của mọi trang nó đặt lại hoặc xoá. Con trỏ HEAD chỉ được lưu khi mọi hàng của lượt đã được ghi. Đổi bằng `git push` không có ghi chú nên vẫn đặt lại.
- Sửa thông tin mô tả và lưu trữ: `GET`/`PUT /api/pages/:slug/meta` kèm `baseTree`; đổi `entry`/`spa`/`sync` thì hub kiểm lại luật `site/` trên danh sách file thật.
- **Danh sách loại trừ (D-74):** `commitPage` tính `syncExclude` trên từng HEAD nó dựng commit: hợp của danh sách hub giữ, `page.json` trên `main` và bản gửi lên (`changeExclusions` trong `packages/shared/src/sync-exclude.ts`; CLI dùng cùng hàm để báo trước). Tên được giữ nằm trong `keptExclusions` của câu trả lời.
  - Có tên mới trong khi trang có snapshot hoàn chỉnh: `409 copies_deletion_required` với `error.exclusions`; gửi lại kèm `deleteCopiesFor` (form thông tin, form đăng phiên bản mới, hộp thoại khôi phục, CLI, MCP). Hub không có ghi chép về danh sách của trang thì mọi tên đều là tên mới. Quá 50 mẫu: `409 too_many_exclusions`. Hai lỗi này đến trước khi hub đặt lại quyền của trang được giao cho khách khác.
  - Khôi phục đặt lại cây cũ nguyên vẹn, trừ `syncExclude`: mọi tên đang có hiệu lực được giữ, kể cả tên của một trang đã bị xoá khỏi repo; `page.json` được ghi lại nếu thiếu tên. Kết quả trùng bản hiện tại: `409 already_current`.
  - `GET /api/pages/:slug/meta` trả thêm `missingExclusions` (tên hub giữ mà `page.json` thiếu, đồng bộ đang dừng), `isListUnknown` (`page.json` có danh sách mà hub không có ghi chép) và `hasCopies`.
  - CLI: `--delete-copies` ở `push` và `restore`; `--json` có `syncExclude: { added, removed, kept, deletesCopies, isPaused }`. MCP: `allowDeletingCopies: string[]` ở `publish_page` và `restore_version`, phải đúng từng tên.
- Gỡ trang không phải là một phiên bản: đó là mức truy cập `gone` (§5, D-55).
- Lỗi GitHub: 503 `github_not_configured`, 429 `github_busy` (kèm `Retry-After`), 502 `github_error`; log chỉ có tên endpoint và mã trạng thái.

### 4.8 Sao lưu

| Dữ liệu                             | Bảo vệ                                                                                                                                                |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nội dung trang                      | Git (GitHub)                                                                                                                                          |
| Bảng D1                             | Time Travel 7 ngày (gói Free)                                                                                                                         |
| Snapshot dữ liệu app                | 30 bản trong D1 + cron 5 phút chép bản mới nhất của từng trang vào `docs-hub-backup`, mỗi lượt một hàng `sync_chunks` (≤ 250.000 byte), không mã hoá (D-66, D-68) |
| Cấu hình quyền (không gồm mật khẩu) | `access.json` trong `docs-hub-backup`, mỗi ngày một lần (lượt 03:00 giờ VN), chỉ commit khi đổi                                                       |
| Sao lưu thủ công                    | Nút "Tải bản sao lưu" ở màn hình Cài đặt                                                                                                              |

- **Chọn bản để chép** (`apps/hub/worker/backup/run.ts`): bản đang chép dở; không có thì bản mới nhất (`created_at`, rồi `id`) chưa có `backed_up_at` của trang có lần chép bắt đầu lâu nhất và đã qua 6 giờ.
- **Một lượt:** `GET /repos/{owner}/{repo}` phải trả `private: true` → một batch D1 ghi số lần thử và đọc một hàng → `POST /git/blobs` → ghi tiến độ. Hàng cuối: cây `snapshots/<slug>/latest`, kiểm bản này còn chờ sao lưu, commit `backup: <slug>`, đẩy `main` không `force`, rồi ghi `backed_up_at` và xoá tiến độ. Nhiều nhất 7 lần gọi GitHub khi không phải thử lại.
- **Trong repo:** `access.json`; `snapshots/<slug>/latest/manifest.json` và `payload-001.txt`… Lấy lại bằng tay: `cat payload-*.txt > payload.json`, so `sha256sum payload.json` với `checksum` trong manifest. Manifest có `customer`: khách hàng của trang lúc sao lưu, `null` là không thuộc ai, thiếu là không biết (D-81). Bản cũ nằm trong lịch sử Git.
- **Tải về:** `GET /api/backup` (danh sách bản mới nhất, lần sao lưu cuối, cấu hình quyền) và `GET /api/backup/snapshots/:id/chunks/:idx` (byte thuần, luôn là tệp tải về: dữ liệu của trang không được chạy trên origin của hub). Trình duyệt ghép, kiểm SHA-256, nén thành `docs-hub-backup-<ngày>.zip`. Cần phiên chủ sở hữu hoặc token scope `backup:read`. Hợp đồng ở `packages/shared/src/backup.ts`.

Không dùng GitHub Actions để sao lưu (điều khoản coi là vùng xám).

### 4.9 Đăng nhập chủ sở hữu (D-19, D-47)

1. `/` gọi `GET /api/me`; 401 (hoặc 503 khi chưa cấu hình) → `/login`.
2. Nút "Đăng nhập bằng GitHub" gọi `POST /api/auth/sign-in/social` (`provider: github`): Better Auth đặt state + PKCE verifier vào cookie `oauth_state` mã hoá (10 phút, không ghi D1) và trả URL `github.com/login/oauth/authorize`; trình duyệt mở URL đó.
3. GitHub gọi lại `GET /api/auth/callback/github?code&state`: Better Auth kiểm state và cookie, đổi code lấy token (`POST github.com/login/oauth/access_token` kèm `code_verifier`), rồi `GET api.github.com/user` (không gọi `/user/emails`).
4. `validateUserInfo` so `id` của hồ sơ GitHub với `OWNER_GITHUB_ID`: khác → `/login?error=not_owner`, không ghi gì. Trùng → tạo (lần đầu) `user` + `account` không có token, tạo `session`, đặt cookie phiên, chuyển về `/`.
5. Mỗi request `/api/*` sau đó: middleware đọc phiên từ D1 (2 truy vấn), so `user.email` với `github-<OWNER_GITHUB_ID>@docs-hub.invalid`, kiểm `Origin` với request thay đổi dữ liệu, chuyển tiếp cookie khi Better Auth gia hạn phiên (mỗi ngày một lần).
6. "Đăng xuất" gọi `POST /api/auth/sign-out`: xoá hàng `session` và cookie.
7. "Đăng xuất mọi thiết bị khác" (Cài đặt) gọi `POST /api/devices/sign-out`: xoá mọi phiên khác và tăng `cred_version` của mọi trang, nên cookie trang trên mọi máy hết hiệu lực trong ≤ 30 s. Token API phải thu hồi riêng (D-55).

### 4.10 PWA của hub (D-52)

- `src/sw.ts` (vite-plugin-pwa `injectManifest`, ra `dist/client/sw.js`, chỉ đăng ký trong bản build) lưu trước `index.html`, JS, CSS, font và favicon trong cache `docs-hub-shell-<revision của index.html>`. Điều hướng: mạng trước, shell đã lưu khi mất mạng.
- `/api/*` và `/go/*` không bao giờ đi qua service worker.
- SPA lưu body của `GET /api/pages` trong cache `docs-hub-catalog` (`src/lib/saved-catalog.ts`), dùng khi mạng hỏng kèm dòng "Đang xem bản đã lưu lúc …"; xoá khi đăng xuất hoặc gặp 401.
- `public/_headers` đặt CSP (`script-src 'self'`…) và header chống nhúng khung cho mọi file tĩnh, gồm cả fallback SPA. Cloudflare không áp file này cho phản hồi của Worker, nên `/go/*` tự đặt header.

## 5. Mô hình dữ liệu (D1)

| Bảng                                         | Cột chính                                                                                                                                                                                     | Ghi chú                                                              |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `user`, `session`, `account`, `verification` | do Better Auth sinh                                                                                                                                                                           | Chỉ một user (chủ sở hữu)                                            |
| `pages`                                      | `slug` PK, `title`, `type`, `project`, `customer`, `status`, `summary`, `tags` (JSON), `applies_to`, `verified_at`, `search_text`, `entry`, `spa`, `sync`, `current_version_id`, `updated_at` | Phản chiếu `page.json`                                               |
| `page_access`                                | `slug` PK, `visibility` (`private`/`password`/`link`/`public`/`gone`), `password_hash`, `password_salt`, `cred_version`, `updated_at`                                                       | Hash, salt và `cred_version` không bao giờ vào Git; mức truy cập có trong `access.json` của repo sao lưu (D-68); mặc định `private`; không có hàng = `private`; `gone` = đã gỡ, không ai xem được, đặt trở lại về `private` (D-55) |
| `page_versions`                              | `id`, `slug`, `commit_sha`, `tree_sha`, `message`, `source`, `deploy_status`, `deployment_id`, `deploy_url`, `file_count`, `total_bytes`, `created_at`                                        |                                                                      |
| `share_links`                                | `id`, `slug`, `token_hash`, `label`, `expires_at`, `revoked_at`, `last_used_at`, `use_count`                                                                                                  | Token chỉ hiện một lần                                               |
| `used_grants`                                | `jti` PK, `expires_at`                                                                                                                                                                        | Chống dùng lại vé                                                    |
| `rate_limits`                                | `key` PK, `window_start`, `count`                                                                                                                                                             | Thử mật khẩu: khoá `login:<slug>:<ip_hash>` 5 lần/15 phút (IPv4, hoặc /64 của IPv6); `login:<slug>` 50 lần/giờ (D-61). Trần đồng bộ trong ngày: khoá `sync:day` (D-65) |
| `access_log`                                 | `id`, `slug`, `at`, `kind` (`owner`/`password`/`link`/`denied`), `ip_hash` (HMAC có khoá), `path` (không có query)                                                                            | Giữ 180 ngày; hàng `denied` giữ 14 ngày, có trần ghi (D-64)          |
| `api_tokens`                                 | `id`, `name`, `token_hash`, `scopes` (JSON), `last_used_at`, `revoked_at`                                                                                                                     | Scope: `pages:write`, `deploys:report`, `sync:import`, `backup:read`; bảng route cho phép ở `TOKEN_ROUTES`; `last_used_at` ghi tối đa một lần mỗi giờ (D-56) |
| `sync_snapshots`                             | `id`, `upload_id` (unique theo slug), `slug`, `device_id`, `base_version`, `size`, `checksum`, `chunk_count`, `created_at` (giờ máy khách), `received_at`, `completed_at`, `backed_up_at`, `edited`       | Chỉ bản có `completed_at` mới được tính là snapshot; lượt dở dang quá 1 giờ bị cron xoá (D-65) |
| `sync_chunks`                                | `snapshot_id`, `idx`, `data` (TEXT ≤ 250.000 byte)                                                                                                                                             |                                                                      |
| `webhook_deliveries`                         | `delivery_id` PK (chữ ký hex của body), `event`, `received_at`, `status` (`done`/`failed`)                                                                                                      | Idempotent; chỉ lần `failed` mới chạy lại (D-48)                     |
| `kv_cache`                                   | `key` PK, `value`, `expires_at`                                                                                                                                                               | Token cài đặt GitHub App (khoá `github:installation-token:<appId>:<installationId>`, giá trị `{token, expiresAt}` mã hoá AES-GCM, D-44), con trỏ đối soát, `backup:progress` (tiến độ chép, hạn 3 ngày; gate đọc để không tỉa bản đang chép), `backup:page:<slug>` (`{begunAt, doneAt}`, xoá cùng dữ liệu của trang), `sync:reset:<slug>` (dấu đặt lại của trang, chỉ tăng, D-73), `sync:exclude:<slug>` (danh sách loại trừ có hiệu lực: `{names, fingerprint, missing?}`; có ở mọi trang bật `sync`, thiếu thì gate không đồng bộ trang đó; còn tên thì ở lại khi trang bị xoá khỏi repo, D-74), `customer:rename:<slug>:<commit>` (ghi chú sửa tên khách hàng, hạn 2 giờ, D-67); `expires_at` NULL = không hết hạn |

**Quy ước** (D-41; mã ở `packages/db/src/schema.ts`, SQL ở `packages/db/migrations/`):

- Cột SQL viết `snake_case`, khoá Drizzle viết `camelCase` (adapter Better Auth đọc tên khoá).
- Mọi thời điểm là INTEGER mili giây (Drizzle `timestamp_ms`, trong mã là `Date`); mặc định `cast(unixepoch('subsecond') * 1000 as integer)`. Riêng `verified_at` là chuỗi ngày `YYYY-MM-DD` như trong `page.json`.
- Cột kiểu liệt kê (`visibility`, `source`, `deploy_status`, `kind`, `scopes`) là TEXT không có CHECK; giá trị hợp lệ nằm trong `packages/db/src/enums.ts` và được kiểm bằng zod ở biên. `deploy_status`: `pending` | `live` | `failed`.
- Không có khoá ngoại giữa các bảng nghiệp vụ (nối bằng `slug`); chỉ `session`/`account` → `user` của Better Auth có khoá ngoại `ON DELETE cascade`.
- Chỉ mục unique: `user.email`, `session.token`, `page_versions(slug, commit_sha)`, `share_links.token_hash`, `api_tokens.token_hash`, `sync_snapshots(slug, upload_id)`; chỉ mục thường `access_log(at)`, `access_log(slug, at)`, `sync_snapshots(slug, completed_at)`, `share_links(slug)`, `user_id` của `session`/`account` và `identifier` của `verification`.
- `sync_snapshots`: một hàng cho mỗi lượt tải lên nhiều chunk (`upload_id` do máy khách gửi kèm mỗi chunk); `created_at` là giờ máy khách (dùng khi xung đột), `received_at`/`completed_at` là giờ server; bản chưa có `completed_at` không bao giờ là "bản mới nhất". `edited` (migration `0001_sync_snapshot_edited.sql`): có thay đổi của chủ sở hữu, giữ lâu hơn khi tỉa (D-73). Gate mới cần cột này: áp migration trước khi deploy trang.
- `id` dạng INTEGER là rowid; riêng `page_versions.id` và `sync_snapshots.id` có AUTOINCREMENT để id đã xoá không bị cấp lại.
- Xoá trang phải tự dọn theo slug trong một batch: `page_access` về `private`, xoá mật khẩu và tăng `cred_version`, thu hồi `share_links`, xoá `sync_snapshots`/`sync_chunks`, tăng dấu `sync:reset:<slug>`, xoá `backup:page:<slug>` (D-41, làm trong `reconcileCatalog`, D-48), để trang mới dùng lại slug không thừa hưởng quyền cũ. Không có hàng `page_access` nghĩa là `private` với `cred_version` 1, nên lần xoá đầu tạo hàng với `cred_version` 2.
- `pages.current_version_id` trỏ tới phiên bản mà hàng danh mục được dựng từ đó (commit mới nhất đã đối soát); trạng thái deploy nằm trên phiên bản. Con trỏ đối soát là khoá `catalog:content-head:2` trong `kv_cache`; thư mục có `page.json` sai nằm ở khoá `catalog:invalid-trees:2` (`:2` từ D-74).
- Đăng nhập (D-47): `user.email` là `github-<id>@docs-hub.invalid` (suy từ GitHub id, không lưu email thật); `account` không lưu token OAuth (cột token luôn NULL, `encryptOAuthTokens` bật làm lớp thứ hai); `verification` không được dùng (state OAuth nằm trong cookie mã hoá).

Mật khẩu trang: hub sinh ngẫu nhiên 12 ký tự từ bảng 32 ký tự dễ đọc (`xxxx-xxxx-xxxx`, ~60 bit) hoặc chủ sở hữu tự đặt (≥ 12 ký tự). Lưu `PBKDF2-SHA256(HMAC-SHA256(PEPPER, mật khẩu), salt 16 byte, N lần)`, N mặc định 10.000 (cấu hình được, đo CPU ở T3.7). Đổi mật khẩu thì tăng `cred_version`, cookie cũ mất hiệu lực.

## 6. Bảo mật

- **Cô lập:** hub (`*.workers.dev`) và trang (`*.pages.dev`) khác site; mỗi trang khác origin. Tài khoản Cloudflare chỉ dùng cho docs-hub, không deploy Worker lạ cùng subdomain `workers.dev`.
- **Hub (D-47):** Better Auth (GitHub OAuth qua GitHub App), chỉ chấp nhận `OWNER_GITHUB_ID` (kiểm lúc đăng nhập và ở mỗi request); mọi `/api/*` cần phiên trừ `GET /api/health`, 3 endpoint đăng nhập (`/api/auth/sign-in/social`, `/api/auth/callback/github`, `/api/auth/sign-out`) và `POST /api/github/webhook` (tự xác thực bằng chữ ký HMAC, D-48), các endpoint Better Auth khác trả 404; request thay đổi dữ liệu phải có `Origin` của hub; cookie `__Secure-better-auth.session_token`, `Secure; HttpOnly; SameSite=Lax`, phiên 7 ngày, không cookie cache; không lưu token OAuth; không đăng nhập bằng ID token; phản hồi `/api/*` có `Cache-Control: no-store`; log không ghi tham số truy vấn D1.
- **Token API (D-56):** request có `Authorization: Bearer dhp_…` chỉ được xét bằng token (không dùng cookie, không cần `Origin`) và chỉ tới được các route trong `TOKEN_ROUTES` với đúng scope; route không có trong bảng trả 403 cho mọi token. `/go/*` nằm ngoài `/api/*` và tự kiểm phiên.
- **CLI và MCP (D-58):** token không nhận trên dòng lệnh, không in ra; nội dung file trả cho trợ lý AI nằm trong khung có thẻ ngẫu nhiên và được ghi rõ là dữ liệu không tin cậy; hai công cụ ghi khai `destructiveHint`. Bốn cờ của `publish_page` và `restore_version` mang đúng điều người dùng đồng ý: mức truy cập, số file sẽ mất, đường dẫn các file có khoá, hai tên khách hàng kèm câu trả lời; giá trị khác thực tế, hoặc cờ không ai hỏi, thì bị từ chối. `check_publish` chỉ đọc, trả `needs` là các cờ cần hỏi người dùng (D-69). MCP chạy với quyền đọc file của người dùng, nên lớp chặn cuối là người dùng duyệt từng lần gọi `publish_page`.
- **Gate:** cookie `__Host-` riêng từng origin, ký HMAC, có `cred_version`; vé từ hub sống 60 s, dùng một lần; token chia sẻ chỉ lưu hash SHA-256; giới hạn thử mật khẩu; fail closed. Rủi ro đã chấp nhận (service worker của trang, cookie làm đầy trình duyệt, hết 100.000 request mỗi ngày) ở D-72.
- **Secret:** không bao giờ nằm trong Git. Secret production đặt bằng `npm run setup -- secrets`, không đặt tay, vì `GRANT_SECRET`, `PASSWORD_PEPPER`, `COOKIE_SECRET` phải giống nhau ở nhiều nơi. Chạy lại không thay secret đang dùng; `npm run setup -- rotate <TÊN>` thay ở mọi nơi. Lộ `GRANT_SECRET` thì thay cả `COOKIE_SECRET`; lộ `CLOUDFLARE_API_TOKEN` thì thay cả ba (D-71, `docs/SETUP.md`). Actions secret trong repo; máy local dùng `.dev.vars` và `.env` (gitignore, có bản `.example`).
- **Repo công khai:** không chứa tên khách, địa chỉ trang cũ, IP, dữ liệu cá nhân; GitHub secret scanning + push protection, CodeQL, Dependabot, dependency review.

| Nơi lưu                                       | Secret                                                                                                                                                                                                      |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Worker hub                                    | `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` (origin hub), `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` (PKCS#8), `GITHUB_APP_INSTALLATION_ID`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_WEBHOOK_SECRET` (≥ 32 ký tự), `GITHUB_CONTENT_REPO` và `GITHUB_BACKUP_REPO` (`owner/tên`, không bí mật nhưng để ngoài repo công khai; thiếu repo sao lưu thì cron bỏ qua bước chép), `OWNER_GITHUB_ID`, `GRANT_SECRET`, `PASSWORD_PEPPER` (mỗi cái ≥ 32 ký tự, cùng giá trị với Pages project), `PAGES_HOST` (địa chỉ Cloudflare cấp cho project, thường là `<pages-project>.pages.dev` nhưng có thêm đuôi khi tên đã có người dùng; không bí mật) |
| Pages project (đặt cho **cả** preview lẫn production: trang là branch alias, tức môi trường preview) | `GRANT_SECRET`, `COOKIE_SECRET`, `PASSWORD_PEPPER`, `HUB_URL`. Secret gắn với từng bản deploy: sau khi đổi vì bị lộ phải deploy lại mọi trang và xoá bản deploy cũ (D-61) |
| `docs-hub` Actions (environment `production`; chưa cần khi chưa có `deploy.yml`) | `CLOUDFLARE_API_TOKEN` (Workers Scripts, D1: Edit), `CLOUDFLARE_ACCOUNT_ID`                                                                                                                                 |
| `docs-hub-content` Actions                    | `CLOUDFLARE_API_TOKEN` (Pages: Edit), `CLOUDFLARE_ACCOUNT_ID`, `HUB_URL`, `HUB_DEPLOY_TOKEN`                                                                                                                |
| Repo app riêng                                | `DOCS_HUB_APP_ID`, `DOCS_HUB_APP_PRIVATE_KEY`                                                                                                                                                               |

## 7. Ngân sách hạn mức (gói free, 03/12/2026)

| Tài nguyên                | Hạn mức                                                                    | Cách giữ trong hạn mức                                                                                                     |
| ------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Workers + Pages Functions | 100.000 request/ngày (cả tài khoản), reset 07:00 giờ VN                    | 1 người dùng; file tĩnh của hub không tính                                                                                 |
| CPU                       | 10 ms/request                                                              | Giải nén, diff, định dạng làm trên trình duyệt; chèn script lúc deploy; Worker chỉ chuyển tiếp luồng; cron xử lý từng phần (sao lưu: một hàng ≤ 250.000 byte mỗi lượt); đo local bằng `npm run measure:cpu -w @docs-hub/hub` (D-44, D-47), production ở T3.7; callback đăng nhập là đường nặng nhất (D-47); webhook ghi D1 bằng số câu lệnh cố định, tối đa 10 trang mỗi lượt, body ≤ 512 KiB (D-48) |
| Subrequest                | 50 fetch/lần gọi; 1.000 tới D1                                             | Commit nhiều file bằng một tree; blob tải lên từng request                                                                 |
| D1                        | 5 GB, 500 MB/DB, 100.000 dòng ghi/ngày, 2 MB/dòng, 50 truy vấn/lần gọi     | Chunk snapshot; `db.batch()`; trần ghi mỗi ngày cho log từ chối và đồng bộ (bảng ở D-64)                                   |
| Pages                     | 20.000 file/deploy, 25 MiB/file; giữ deploy 30 ngày (trừ 100 bản mới nhất) | Kiểm tra trước khi đăng; lịch sử thật ở Git                                                                                |
| GitHub Actions            | repo public: không giới hạn; repo private: 12 USD/tháng dùng chung         | Deploy trang trên `ubuntu-slim` (~1 phút)                                                                                  |
| GitHub API                | 5.000 request/giờ cho App; 80 request tạo nội dung/phút                    | Gom file vào một commit                                                                                                    |
| Webhook                   | phải trả lời trong 10 s; không tự gửi lại                                  | Xử lý ngay (tối đa 10 trang, vài lần gọi GitHub) rồi trả 200; cron đối soát phần còn lại (D-48)                               |
| Context7 (lúc phát triển) | 1.000 lượt/tháng                                                           | Hết thì tra docs qua web                                                                                                   |

## 8. Môi trường và triển khai

| Môi trường | Hub                            | Trang                                                   | D1                                                                                                                                                                          |
| ---------- | ------------------------------ | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Local      | `wrangler dev` qua Vite plugin | `wrangler pages dev` với trang mẫu trong `e2e/fixtures` | Miniflare tại `apps/hub/.wrangler/state` (Vite plugin và `wrangler d1 … --local` dùng chung), tạo bảng bằng `npm run db:migrate:local`; test Worker tự migrate một D1 riêng |
| Production | `docs-hub.<acct>.workers.dev`  | `<slug>.<pages-project>.pages.dev`                      | `docs-hub-db` (apac)                                                                                                                                                        |

Đăng nhập trên local: `.dev.vars` có `BETTER_AUTH_URL=http://localhost:5173` và client ID/secret của GitHub App (App khai thêm callback `http://localhost:5173/api/auth/callback/github`). Test Worker dùng giá trị giả trong `apps/hub/vitest.config.ts`, không đọc `.dev.vars`.

Cài đặt production từng bước: [SETUP.md](SETUP.md).

Không có staging. Thay đổi hub được kiểm tra bằng CI và e2e trên local trước khi merge. `npm run demo` (cổng 5186, đổi bằng `-- --port <cổng>`) chạy cả sản phẩm trên máy với GitHub và deploy giả, 6 trang mẫu bịa, không cần secret hay mạng, không đọc `.dev.vars` (D-63); dữ liệu ở `apps/hub/.wrangler/demo/<cổng>` và làm lại mỗi lần chạy. `e2e/fullstack.spec.ts` chạy trên chính bản này (cổng `E2E_FULLSTACK_PORT`, mặc định 5187). Project Playwright `pwa` chạy `e2e/pwa.spec.ts` trên bản build qua `vite preview` (cổng `E2E_PWA_PORT`, mặc định 5181); `pixel` và `iphone` chạy các spec còn lại trên dev server. E2e của gate (`e2e/gate/server.ts`) chạy `wrangler pages dev` qua `http://127.0.0.1`, mỗi trang một tiến trình, cổng `E2E_GATE_PORT` (mặc định 5182) và 4 cổng kế tiếp. `apps/hub/worker/gate-flow.test.ts` chạy hub thật và gate thật trên cùng một D1.

**CI/CD repo `docs-hub`:**

- `ci.yml` (PR và push `main`): `npm run lint`, `typecheck`, `test`, `build`, `test:e2e`. E2e chia thành 4 job chạy cùng lúc (`--shard`), job `e2e` chỉ xanh khi cả 4 xanh; ruleset của `main` bắt buộc đúng hai tên `verify` và `e2e`. Trace Playwright chỉ lưu khi lỗi, giữ 3 ngày; `concurrency` huỷ lượt cũ.
- Deploy hub: chưa có workflow. Dự kiến ở T2.9 là `deploy.yml` (push `main` sau khi CI xanh, environment `production`): ghi lại bookmark Time Travel → `wrangler d1 migrations apply --remote` → `wrangler deploy`.
- Thay đổi `apps/gate`: tạo tag `gate-vX.Y.Z`; xoá biến `PAGES_PROJECT`, cập nhật `.docs-hub/gate-ref` trong repo nội dung (PR), đặt lại biến, deploy riêng trang thử và kiểm tra, rồi mới deploy lại toàn bộ trang (D-57, `docs/SETUP.md`).
- Bảo vệ `main`: bắt buộc PR, CI xanh, cấm force push, squash merge.

**Repo `docs-hub-content`:** `deploy-pages.yml` như mục 4.3; `concurrency` theo slug.
