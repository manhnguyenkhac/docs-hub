# Cài đặt docs-hub từ đầu đến khi chạy thật

Hướng dẫn này đưa code đã merge thành sản phẩm chạy được: hub trên Cloudflare Workers, các trang trên Cloudflare Pages, nội dung và đăng nhập qua GitHub. Làm lần lượt từ trên xuống, mỗi giai đoạn cần kết quả của giai đoạn trước. Mọi thứ đều miễn phí. Nếu một màn hình đòi thẻ thanh toán thì bạn đang ở sai chỗ: dừng lại.

**Cách đọc**

- **Ai làm:** "Bạn" nghĩa là phải tự tay làm (đăng nhập, dán secret, bấm trên web). "Claude Code" nghĩa là có thể nhờ Claude Code chạy, sau khi bạn đồng ý từng việc.
- **[ĐƯA LÊN MẠNG]**: sau bước này có thứ người ngoài truy cập được.
- **[KHÔNG HOÀN TÁC ĐƯỢC]**: không có nút quay lại. Đọc hết bước rồi mới làm.
- Lệnh chạy ở thư mục gốc của repo `docs-hub`, trừ khi có ghi khác.
- Thay cả cụm `<...>`, kể cả hai dấu `<` `>`, bằng giá trị thật. `<bạn>` là tên thư mục của bạn trong `C:/Users`.
- `npm run setup` là công cụ nhỏ của repo này. Nó hỏi trước khi gọi ra ngoài và hỏi lần nữa trước khi ghi. Nó không deploy, không chạy migration, không in secret. Gõ `npm run setup -- help` để xem các lệnh.

**Phần nào chưa từng chạy thật.** Hướng dẫn này viết trước lần cài đặt đầu tiên. Code và công cụ mới được thử trên máy với GitHub và Cloudflare **giả lập**. Workflow deploy trang chưa chạy lần nào trên GitHub Actions. Chưa có bước nào từ giai đoạn 1 trở đi được chạy trên tài khoản thật. Những chỗ dễ khác thực tế nhất:

- Tên nút và vị trí mục trên web GitHub, Cloudflare. Lấy từ tài liệu tháng 12/2026.
- 1.3: cách công cụ nhận ra App đang để riêng tư. 4: cách nó nhận ra client secret sai, và việc đặt secret cho hub trước lần deploy đầu tiên.
- 3.2: giá trị `fail_open` mà công cụ đọc có đúng là mục **Fail open / closed** trên màn hình không, và việc ghi secret hay deploy trang có làm đổi nó không. Vì vậy công cụ tự đọc lại sau mỗi lần ghi vào Pages, còn bảng ở 6.4 và cuối 6.5 bắt bạn đọc lại.
- 6.4: token chỉ có quyền Pages: Edit có deploy được trang dùng D1 hay không. Nếu log của lượt chạy báo thiếu quyền D1, dừng lại và hỏi, đừng tự thêm quyền.
- Toàn bộ giai đoạn 6 và hai phần cuối (secret bị lộ, quay lại bản hub trước).

Nếu màn hình khác với mô tả, dừng lại và hỏi Claude Code, đừng đoán. Đây cũng là lý do giai đoạn 6 bắt đầu bằng một trang vô hại.

**Vài từ dùng nhiều**

| Từ | Nghĩa |
| --- | --- |
| Secret | Giá trị bí mật (khoá, mật khẩu của máy). Ai có nó thì làm được việc của bạn |
| Worker | Chương trình chạy trên máy chủ Cloudflare. Hub là một Worker tên `docs-hub` |
| Pages project | Nơi Cloudflare phục vụ các trang của bạn |
| Gate | Lớp kiểm tra quyền đứng trước mọi file của trang |
| D1 | Cơ sở dữ liệu của Cloudflare |
| Migration | File SQL tạo hoặc sửa bảng trong D1 |
| Deploy | Đưa một phiên bản code hoặc trang lên chạy |
| Webhook | GitHub tự gọi hub mỗi khi có thay đổi trong repo nội dung |

**Các giá trị cần ghi lại.** Ghi vào `INVENTORY.md` của repo private `docs-hub-content`, không ghi vào repo này vì repo này công khai. Không ghi secret vào bất kỳ repo nào.

| Ký hiệu trong hướng dẫn | Là gì | Có từ |
| --- | --- | --- |
| `<owner>` | Tên tài khoản GitHub của bạn | có sẵn |
| `<account-id>` | Mã tài khoản Cloudflare, 32 ký tự | giai đoạn 0 |
| `<acct>` | Tên miền con workers.dev của bạn | giai đoạn 0 |
| `<app-id>` | Số App ID của GitHub App | giai đoạn 1 |
| `<pages-project>` | Tên Pages project | giai đoạn 3 |
| `<pages-host>` | Địa chỉ Cloudflare cấp cho project, thường là `<pages-project>.pages.dev` | giai đoạn 3 |

## Giai đoạn 0: Chuẩn bị máy

**Ai làm:** Bạn.

1. Mở Terminal trong VS Code, chọn Git Bash. Đừng dùng cửa sổ "Git Bash" riêng: cửa sổ đó có thể không ẩn được chữ khi bạn dán secret, và công cụ sẽ từ chối chạy.
2. Lấy code mới nhất:

   ```bash
   git switch main && git pull --ff-only && npm ci
   ```

3. Kiểm tra tài khoản GitHub: `gh auth status`. Tài khoản có dòng `Active account: true` phải là `<owner>`. Nếu không đúng: `gh auth switch`.
4. Đăng nhập Cloudflare bằng công cụ dòng lệnh `wrangler`: `npx wrangler login`, rồi `npx wrangler whoami`. Ghi lại **Account ID** (`<account-id>`). Tài khoản Cloudflare này chỉ dùng cho docs-hub, đừng chạy Worker nào khác ở đó: code khác trong cùng tài khoản có thể chạm tới dữ liệu của hub.
5. Mở dashboard Cloudflare → **Workers & Pages**, tìm **Your subdomain** ở cột bên phải. Phần trước `.workers.dev` là `<acct>`. Nếu chưa có thì tạo. Chốt tên này ngay bây giờ: đổi về sau làm hỏng đăng nhập và webhook.

**Đúng thì thấy:** `whoami` in đúng email và Account ID của bạn. Địa chỉ hub sẽ là `https://docs-hub.<acct>.workers.dev`.

**Nếu sai:** `npm ci` lỗi thì kiểm tra `node -v` (cần 22.22 trở lên). `wrangler login` không mở trình duyệt thì chép địa chỉ nó in ra và tự mở.

Hai việc khác của bạn không chặn phần cài đặt, nhưng nên làm sớm: T1.9 (xuất dữ liệu phía server của P3 và P7) và T1.5 (quyết định về các runbook đang công khai ở địa chỉ cũ).

## Giai đoạn 1: Repo sao lưu và GitHub App

GitHub App là "tài khoản máy" của hub: nó đọc và ghi repo nội dung, gửi webhook và cho bạn đăng nhập.

### 1.1 Tạo repo sao lưu

**Ai làm:** Claude Code hoặc bạn.

```bash
gh repo create docs-hub-backup --private
gh repo view <owner>/docs-hub-content --json visibility
```

**Đúng thì thấy:** lệnh đầu in địa chỉ repo mới. Lệnh sau in `PRIVATE`. Để repo sao lưu trống, hub tự tạo commit đầu tiên. Hub vẫn chạy được khi không có repo này, nhưng khi đó dữ liệu không được sao lưu, nên công cụ cài đặt coi nó là bắt buộc.

**Nếu sai:** báo "Name already exists" thì repo đã có. Kiểm tra nó là private rồi đi tiếp. Nếu `docs-hub-content` là `PUBLIC`: dừng, đổi sang private trước khi làm gì khác.

### 1.2 Tạo GitHub App

**Ai làm:** Bạn.

1. In địa chỉ trang tạo App đã điền sẵn, rồi mở nó trong trình duyệt đang đăng nhập `<owner>`:

   ```bash
   npm run setup -- app-url --hub https://docs-hub.<acct>.workers.dev
   ```

2. Đối chiếu trước khi bấm tạo:

   | Mục | Giá trị |
   | --- | --- |
   | GitHub App name | `docs-hub-bot`. Tên phải là duy nhất trên GitHub, nếu bị trùng thì chọn tên khác, tối đa 34 ký tự |
   | Callback URL | Hai dòng: `https://docs-hub.<acct>.workers.dev/api/auth/callback/github` và `http://localhost:5173/api/auth/callback/github` |
   | Expire user authorization tokens | Bật |
   | Webhook → Active | Bật |
   | Webhook URL | `https://docs-hub.<acct>.workers.dev/api/github/webhook` |
   | Webhook secret | Để trống. Công cụ đặt ở giai đoạn 4 |
   | SSL verification | Bật |
   | Repository permissions | Contents: Read and write. Metadata: Read-only. Actions: Read-only. Không thêm quyền nào khác |
   | Subscribe to events | Chỉ Push |
   | Where can this GitHub App be installed? | Only on this account |

3. Bấm **Create GitHub App**. Ghi lại **App ID** (`<app-id>`) ở đầu trang. Về sau mở lại trang này bằng: GitHub → ảnh đại diện → **Settings** → **Developer settings** → **GitHub Apps** → **Edit**. Bên dưới gọi nó là *trang cài đặt App*.
4. Tạo khoá riêng: mục **Private keys** → **Generate a private key** (giao diện mới: **Credentials** → **Key pairs** → **New key**). Trình duyệt tải về một file `.pem`. Để file này **ngoài** thư mục `docs-hub`, ví dụ `C:/Users/<bạn>/docs-hub-app.pem`. Không gửi file này cho ai, không mở nó trong khung chat với Claude Code.
5. Cài App vào đúng hai repo: **Install App** → **Install** → **Only select repositories** → chọn `docs-hub-content` và `docs-hub-backup`.

### 1.3 Kiểm tra

**Ai làm:** Bạn. Lệnh này chỉ đọc, không thay đổi gì.

```bash
npm run setup -- check --hub https://docs-hub.<acct>.workers.dev --app-id <app-id> --key C:/Users/<bạn>/docs-hub-app.pem
```

**Đúng thì thấy:** mọi dòng là `[ĐẠT]`, dòng cuối là `GitHub App đã sẵn sàng.`

**Nếu sai:** mỗi dòng `[LỖI]` nói rõ phải sửa mục nào. Sửa trong trang cài đặt App rồi chạy lại. Nếu bạn vừa đổi quyền của App, GitHub còn đòi chấp nhận quyền mới ở trang cài đặt của bản đã cài (**Settings → Applications → Installed GitHub Apps → Configure**).

## Giai đoạn 2: Cơ sở dữ liệu D1

### 2.1 Tạo D1

**Ai làm:** Claude Code hoặc bạn.

```bash
npx wrangler d1 create docs-hub-db --location apac
npx wrangler d1 list
```

Chạy ở thư mục gốc. Nếu wrangler hỏi có muốn tự sửa file cấu hình không, trả lời không.

**Đúng thì thấy:** lệnh đầu in một đoạn cấu hình có `database_id`. Lệnh sau có dòng `docs-hub-db` với cùng mã đó.

**Nếu sai:** báo tên đã tồn tại thì D1 đã được tạo từ trước. Lấy mã trong `npx wrangler d1 list`, không tạo cái thứ hai.

### 2.2 Ghi mã vào hai file cấu hình

**Ai làm:** Claude Code sửa và mở PR, bạn merge.

Thay `00000000-0000-0000-0000-000000000000` bằng `database_id` thật trong **cả hai** file:

- `apps/hub/wrangler.jsonc`
- `apps/gate/wrangler.toml`

Giữ nguyên `name` trong `wrangler.toml`. Giữ nguyên `apps/hub/wrangler.measure.jsonc`. Mã này không phải secret: có nó mà không đăng nhập được vào tài khoản Cloudflare của bạn thì không làm được gì.

Sau khi merge:

```bash
git switch main && git pull --ff-only
grep -n "database_id" apps/hub/wrangler.jsonc apps/gate/wrangler.toml
```

**Đúng thì thấy:** ở cả hai file, dòng gán `database_id` có cùng một mã, không còn dãy số 0. PR này sửa luôn các chú thích còn gọi mã đó là giá trị tạm.

**Nếu sai:** đừng đi tiếp. Gate dùng mã sai sẽ báo lỗi 503 cho mọi trang.

## Giai đoạn 3: Pages project

### 3.1 Tạo project

**Ai làm:** Bạn, trong terminal của mình. Đừng nhờ Claude Code: khi wrangler nhận ra nó đang được một trợ lý AI gọi, lệnh này có thể tạo một Worker thay vì một Pages project.

Chọn tên `<pages-project>`: chữ thường, số, dấu gạch nối. Tên này nằm trong địa chỉ của mọi trang, nên đừng dùng tên khách hàng. Không đổi được về sau.

```bash
cd apps/gate
npx wrangler pages project create <pages-project> --production-branch main
npx wrangler pages project list
cd ../..
```

**Đúng thì thấy:** lệnh đầu in địa chỉ `https://…pages.dev/`. Ghi lại phần sau `https://` làm `<pages-host>`. Lệnh sau có project trong danh sách.

**Nếu sai:**

- Địa chỉ có thêm đuôi lạ (ví dụ `<pages-project>-4xy.pages.dev`): tên đã có người dùng. Vẫn chạy được, công cụ ở giai đoạn 4 tự đọc địa chỉ thật. Nếu không thích thì xoá project trên dashboard và chọn tên khác ngay bây giờ.
- Project không có trong danh sách nhưng có một Worker cùng tên: xoá Worker đó trên dashboard rồi chạy lại trong thư mục `apps/gate`.

### 3.2 Đặt Fail closed

Gói miễn phí có hạn mức mỗi ngày cho gate. Mặc định, khi hết hạn mức Cloudflare bỏ qua gate và phục vụ thẳng file: **trang riêng tư thành công khai**. Fail closed nghĩa là báo lỗi thay vì bỏ qua.

**Ai làm:** Bạn. Dashboard → **Workers & Pages** → `<pages-project>` → **Settings** → **Runtime** → **Fail open / closed** → chọn **Fail closed**. Làm **hai lần**, cho **Production** và cho **Preview**. Các trang chạy ở Preview, nên quên Preview là quên phần quan trọng nhất.

### 3.3 Tạo API token của Cloudflare và kiểm tra lại

Token này dùng cho hai việc: đọc lại Fail closed (ở đây, và mỗi lần công cụ ghi secret vào Pages), và cho GitHub Actions deploy trang.

**Ai làm:** Bạn.

1. Dashboard → biểu tượng hồ sơ → **My Profile** → **API Tokens** → **Create Token** → **Create Custom Token**.
2. Quyền: **Account** → **Cloudflare Pages** → **Edit**. Chỉ một quyền này, chỉ cho tài khoản của bạn.
3. Token chỉ hiện một lần. Cất vào trình quản lý mật khẩu.
4. Đọc lại cài đặt. Công cụ hỏi token và không hiện chữ bạn dán:

   ```bash
   npm run setup -- pages-fail-closed --account <account-id> --pages <pages-project>
   ```

5. Đưa token vào repo nội dung. Lệnh hỏi giá trị, dán vào rồi Enter:

   ```bash
   gh secret set CLOUDFLARE_API_TOKEN --repo <owner>/docs-hub-content
   ```

**Đúng thì thấy:** bước 4 in `[ĐẠT]` cho cả hai môi trường và cho nhánh production `main`.

**Nếu sai:** dòng `[LỖI]` nói môi trường nào còn mở. Sửa ở 3.2 rồi chạy lại. **Không deploy trang nào khi chưa đạt.**

## Giai đoạn 4: Đặt secret cho hub và trang

**Ai làm:** Bạn, trong terminal của mình. Không nhờ Claude Code: lệnh này cần dán secret, và nó không nhận câu trả lời từ một chương trình khác.

1. Tạo client secret: trang cài đặt App → **Client secrets** → **Generate a new client secret**. Giá trị chỉ hiện một lần, cứ để tab đó mở. Mở sẵn cả API token của Cloudflare ở 3.3.
2. Xem trước danh sách, lệnh này không gọi đi đâu:

   ```bash
   npm run setup -- secrets --hub https://docs-hub.<acct>.workers.dev --pages <pages-project> --app-id <app-id> --key C:/Users/<bạn>/docs-hub-app.pem --dry-run
   ```

3. Chạy lại, bỏ `--dry-run` và thêm `--account <account-id>`. Công cụ hỏi API token của Cloudflare, kiểm tra App, sinh các secret ngẫu nhiên, hỏi client secret, cho xem danh sách, rồi chỉ ghi khi bạn gõ `y`. Cuối cùng nó đọc lại Fail closed, vì ghi secret vào Pages chạm vào cùng phần cài đặt đó.

**Đúng thì thấy:** `[ĐẠT]` cho Fail closed ở cả hai môi trường, rồi dòng cuối bắt đầu bằng `Xong.` Công cụ đặt giá trị cho Worker `docs-hub`, cho Pages project ở cả Production lẫn Preview, và đặt webhook secret cho GitHub App. Bạn không phải chép giá trị nào.

**Nếu sai:**

- Dừng giữa chừng: công cụ in đúng phần nào đã đặt, phần nào chưa. Sửa lỗi rồi chạy lại đúng lệnh đó. Secret đang được dùng thì được giữ nguyên.
- Lỗi đăng nhập Cloudflare: `npx wrangler login` rồi chạy lại. Công cụ luôn dùng lần đăng nhập này để ghi secret; API token chỉ dùng để đọc Fail closed.
- Fail closed báo `[LỖI]`: các giá trị đã ghi xong. Bật lại Fail closed như 3.2 rồi chạy lệnh `pages-fail-closed` ở 3.3.
- Lỗi vì Worker `docs-hub` chưa tồn tại: làm 5.1 và 5.2, quay lại đây, rồi mới làm 5.3. Hub chưa có secret sẽ từ chối mọi yêu cầu, nên không lộ gì.
- Công cụ nói một secret đang được dùng nhưng thiếu ở một nơi, và gợi ý `rotate`: đọc hậu quả nó in ra trước khi làm theo.
- Lệnh `rotate` trước đó dừng giữa chừng: chạy lại chính lệnh `rotate` đó. Lệnh `secrets` không sửa được, vì Cloudflare chỉ cho xem tên secret, không cho xem giá trị.
- Bạn đã xoá App cũ và tạo App mới: sau khi `secrets` xong, chạy thêm `rotate GITHUB_WEBHOOK_SECRET` (xem phần lộ secret), vì App mới chưa có webhook secret.

Không dùng `npx wrangler secret put` để sửa riêng `GRANT_SECRET`, `PASSWORD_PEPPER` hay `COOKIE_SECRET`: các nơi sẽ lệch nhau và trang không mở được.

## Giai đoạn 5: Đưa hub lên chạy

### 5.1 Tạo bảng trong D1 thật

**Ai làm:** Claude Code sau khi bạn đồng ý, hoặc bạn. **[KHÔNG HOÀN TÁC ĐƯỢC]** bằng một lệnh, nhưng lần đầu D1 còn trống nên không mất gì.

```bash
cd apps/hub
npx wrangler d1 migrations apply docs-hub-db --remote
npx wrangler d1 migrations list docs-hub-db --remote
cd ../..
```

**Đúng thì thấy:** lệnh đầu liệt kê các file và báo thành công. Lệnh sau in `No migrations to apply!`.

**Nếu sai:** báo không tìm thấy database thì mã ở giai đoạn 2 chưa đúng hoặc chưa merge.

### 5.2 Deploy hub

**Ai làm:** Claude Code sau khi bạn đồng ý, hoặc bạn. **[ĐƯA LÊN MẠNG]** Hub có địa chỉ công khai, nhưng chỉ `<owner>` đăng nhập được.

```bash
git status --short   # phải trống
git switch main && git pull --ff-only && npm ci
npm run deploy -w @docs-hub/hub
curl -s https://docs-hub.<acct>.workers.dev/api/health
```

**Đúng thì thấy:** wrangler in địa chỉ hub và hai lịch chạy `*/15 * * * *` (cập nhật danh mục, dọn dữ liệu hết hạn) và `*/5 * * * *` (sao lưu). Lệnh cuối in `{"ok":true}`. Lần đầu có thể phải chờ vài phút.

**Nếu sai:** wrangler hỏi `Would you like to continue?` vì Worker được tạo hoặc sửa qua API thì gõ `y`: đó là Worker trống mà giai đoạn 4 đã tạo để giữ secret. Chỉ trả lời như vậy ở lần deploy đầu tiên. Wrangler hỏi đăng ký tên miền con workers.dev thì bạn bỏ sót bước 5 của giai đoạn 0. Nếu tên miền con khác với `<acct>` đã dùng, phải sửa các địa chỉ trong GitHub App rồi chạy lại giai đoạn 4.

### 5.3 Đăng nhập lần đầu và kiểm tra webhook

**Ai làm:** Bạn.

1. Trên điện thoại, mở `https://docs-hub.<acct>.workers.dev` → **Đăng nhập bằng GitHub** → đồng ý.
2. Chờ tối đa 15 phút: hub tự đọc repo nội dung, mỗi lượt 10 trang. Các trang hiện trong danh mục nhưng **chưa mở được**, vì chưa deploy trang nào.
3. Kiểm tra webhook: trang cài đặt App → **Advanced** → **Recent Deliveries**. Mở lần gửi `ping` và bấm **Redeliver**.

**Đúng thì thấy:** bạn vào được danh mục. Lần gửi lại webhook có mã `200`.

**Nếu sai:**

| Hiện tượng | Nguyên nhân thường gặp |
| --- | --- |
| GitHub báo `redirect_uri` không khớp | Callback URL trong App sai. Sửa theo bảng ở 1.2 |
| Hub báo "Tài khoản GitHub này không có quyền truy cập docs-hub." | Trình duyệt đang đăng nhập tài khoản GitHub khác |
| Hub báo "Máy chủ chưa được cấu hình đăng nhập.", hoặc lỗi `503` | Thiếu secret. Chạy lại giai đoạn 4 |
| Lỗi `1102` | Vượt giới hạn CPU của gói miễn phí. Thử lại. Nếu hay gặp thì ghi lại cho T3.7 |
| Webhook trả `401` | Lần gửi `ping` này có thể còn mang chữ ký từ trước khi có secret. Xem lại lần gửi `push` đầu tiên ở giai đoạn 6.2. Nếu nó cũng `401` thì secret bị lệch: chạy `rotate GITHUB_WEBHOOK_SECRET` (xem phần lộ secret) |
| Danh mục vẫn trống sau 30 phút | Chạy lại lệnh `check` ở 1.3 |

Xem lỗi của hub trong lúc nó xảy ra: `npx wrangler tail docs-hub`, dừng bằng Ctrl+C.

### 5.4 Dọn file khoá

**Ai làm:** Bạn. **Chưa xoá ngay:** các lệnh `check` và `rotate GITHUB_WEBHOOK_SECRET` còn cần file này. Khi bảng ở 6.4 đã đạt và lần gửi `push` đầu tiên ở 6.2 có mã `200`, xoá file `.pem` và dọn Thùng rác. Hub đã có bản của nó.

Lần sau cần file khoá thì tạo khoá mới trên GitHub, và làm đúng thứ tự:

1. Chạy lại giai đoạn 4 với khoá mới. Chỉ lệnh `secrets` gửi khoá cho hub. `check` và `rotate` dùng khoá nhưng không gửi.
2. Kiểm tra hub còn làm việc được với GitHub: mở một trang trên hub và xem danh sách phiên bản của nó.
3. Lúc này **mới** xoá khoá cũ trên GitHub. Xoá sớm hơn thì hub mất kết nối với repo nội dung.

## Giai đoạn 6: Deploy các trang

Thứ tự ở đây quan trọng. Workflow (chương trình GitHub Actions tự chạy khi có push) trong repo nội dung **không làm gì** cho tới khi có biến `PAGES_PROJECT`. Nếu đặt biến đó trước rồi mới đưa file `gate-ref` lên, **mọi trang được deploy cùng lúc**, chưa kịp thử trang nào.

### 6.1 Đánh dấu phiên bản gate

**Ai làm:** Claude Code sau khi bạn đồng ý, hoặc bạn.

```bash
git switch main && git pull --ff-only
git tag gate-v0.1.0
git show gate-v0.1.0:apps/gate/wrangler.toml | grep database_id
git show gate-v0.1.0:apps/gate/functions/_middleware.ts | grep createGate
git push origin gate-v0.1.0
```

**Đúng thì thấy:** dòng `database_id` là mã thật, không phải dãy số 0. Lệnh thứ tư in một dòng có `createGate`: đó là gate thật. Không in gì nghĩa là tag trỏ vào bản cũ, bản cho **mọi** request đi qua.

**Nếu sai:** đừng push tag. Xoá bằng `git tag -d gate-v0.1.0`, hoàn tất giai đoạn 2 rồi làm lại. Tag đã push thì không sửa: tạo tag mới `gate-v0.1.1`.

### 6.2 Chuẩn bị repo nội dung

**Ai làm:** Claude Code mở PR, bạn merge. Làm trong repo `docs-hub-content`.

1. Kiểm tra biến chưa có: `gh variable list --repo <owner>/docs-hub-content` không được có `PAGES_PROJECT`.
2. Merge PR thêm workflow `deploy-pages`.
3. Thêm file `.docs-hub/gate-ref` có đúng một dòng `gate-v0.1.0`, rồi merge vào `main`.

**Đúng thì thấy:** tab **Actions** có lượt `deploy-pages` với job bị bỏ qua (Skipped), hoặc không có lượt nào. Trong trang cài đặt App → **Advanced** → **Recent Deliveries**, lần gửi `push` mới nhất có mã `200`.

**Đừng bấm Re-run** ở lượt Skipped này về sau: khi đã có `PAGES_PROJECT`, chạy lại nó sẽ deploy mọi trang cùng lúc.

### 6.3 Đặt secret và biến cho GitHub Actions

**Ai làm:** Bạn, vì có secret.

1. Trên **máy tính** (không phải điện thoại, để khỏi phải gửi token qua tin nhắn): mở hub, đăng nhập, vào **Cài đặt** → **Token API**. Đặt tên token, chỉ chọn quyền **Báo kết quả deploy**, bấm **Tạo token**. Token chỉ hiện một lần.
2. Chạy từng lệnh. Lệnh `secret` hỏi giá trị rồi bạn dán vào:

   ```bash
   gh secret set HUB_DEPLOY_TOKEN --repo <owner>/docs-hub-content
   gh secret set CLOUDFLARE_ACCOUNT_ID --repo <owner>/docs-hub-content
   gh variable set HUB_URL --repo <owner>/docs-hub-content --body https://docs-hub.<acct>.workers.dev
   gh secret list --repo <owner>/docs-hub-content
   ```

3. Khi danh sách có đủ `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `HUB_DEPLOY_TOKEN`, mới đặt biến cuối cùng. Từ lúc này, mỗi thay đổi trong `pages/` đều được deploy:

   ```bash
   gh variable set PAGES_PROJECT --repo <owner>/docs-hub-content --body <pages-project>
   ```

### 6.4 Thử với một trang duy nhất

**Ai làm:** Bạn. **[ĐƯA LÊN MẠNG]** Dùng trang không có thông tin gì quan trọng, vì đây là lúc kiểm tra gate có chặn thật không.

1. Trên hub: **Đăng trang**, địa chỉ `trang-thu`, nội dung dán `<h1>Trang thử</h1>`. Các mục bắt buộc khác (**Tiêu đề**, **Loại trang**, **Dự án**) điền tuỳ ý.
2. Theo dõi: `gh run list --repo <owner>/docs-hub-content --workflow deploy-pages.yml --limit 3`.
3. Khi lượt chạy xong, kiểm tra **đủ** bảng này:

   | Kiểm tra | Phải thấy |
   | --- | --- |
   | Mục **Phiên bản** của trang trong hub | **Đang chạy** |
   | Bấm **Mở trang** trên hub | Chữ "Trang thử" |
   | Mở `https://trang-thu.<pages-host>` trong cửa sổ ẩn danh | Bị đưa về màn hình đăng nhập của hub, **không** thấy "Trang thử" |
   | `curl -sS https://trang-thu.<pages-host>/` | In ra đúng `Chưa có quyền xem`. Không in gì, hoặc in một dòng lỗi của `curl`, thì **chưa đạt**: địa chỉ chưa chạy nên chưa kiểm tra được gì |
   | Mở địa chỉ riêng của bản deploy (dạng `https://<mã>.<pages-host>`, có trong log của lượt chạy) trong cửa sổ ẩn danh | Cũng **không** thấy "Trang thử" |
   | Chạy lại lệnh `pages-fail-closed` ở 3.3 | Vẫn `[ĐẠT]` cả hai môi trường |

**Nếu người lạ thấy được nội dung** (ở bước này hay bất kỳ lúc nào về sau), bạn tự làm ngay ba việc, trong terminal của mình:

1. Chặn các lần deploy tiếp theo: `gh variable delete PAGES_PROJECT --repo <owner>/docs-hub-content`.
2. Huỷ các lượt deploy đang chạy hoặc đang chờ. Việc 1 không dừng chúng:

   ```bash
   gh run list --repo <owner>/docs-hub-content --workflow deploy-pages.yml --limit 20
   gh run cancel <mã-lượt-chạy> --repo <owner>/docs-hub-content
   ```

   Huỷ mọi lượt có trạng thái `in_progress`, `queued` hoặc `waiting`.
3. Gỡ các bản đang chạy. Việc 1 và 2 **không** gỡ chúng. **[KHÔNG HOÀN TÁC ĐƯỢC]** nhưng nội dung vẫn còn trên GitHub. Liệt kê rồi xoá từng bản của trang bị lộ, kể cả bản mới nhất:

   ```bash
   npx wrangler pages deployment list --project-name <pages-project> --environment preview
   npx wrangler pages deployment delete <mã-bản-deploy> --project-name <pages-project> --force
   ```

Chạy lại lệnh liệt kê cho tới khi trang đó không còn bản nào, rồi mở lại địa chỉ trong cửa sổ ẩn danh để chắc là không còn gì. Sau đó mới tìm nguyên nhân. Hay gặp nhất là `gate-ref` trỏ tới phiên bản cũ chưa có gate.

**Nếu sai kiểu khác:**

| Hiện tượng | Nguyên nhân thường gặp |
| --- | --- |
| Lượt chạy lỗi ở bước Deploy | Token Cloudflare sai quyền, sai `CLOUDFLARE_ACCOUNT_ID`, hoặc sai tên project |
| Trang báo `503` | Thiếu secret ở môi trường Preview, hoặc mã D1 trong tag sai. Sửa xong phải deploy lại trang, vì secret gắn với từng bản deploy |
| Trang chạy nhưng hub không đổi trạng thái | `HUB_URL` hoặc `HUB_DEPLOY_TOKEN` sai. Xem bước "Report to the hub" trong log |
| Mở từ hub mà trang báo "Chưa mở được trang" | Trang được deploy trước khi đổi secret: deploy lại trang. Nếu vẫn lỗi thì `GRANT_SECRET` bị lệch: chạy `rotate GRANT_SECRET COOKIE_SECRET` rồi deploy lại |

### 6.5 Deploy các trang còn lại

**Ai làm:** Claude Code sau khi bạn đồng ý, hoặc bạn. **[ĐƯA LÊN MẠNG]** Chỉ làm khi mọi dòng trong bảng 6.4 đã đạt.

```bash
gh workflow run deploy-pages.yml --repo <owner>/docs-hub-content -f slug=all
```

Muốn thận trọng hơn thì thay `all` bằng địa chỉ của từng trang.

**Đúng thì thấy:** mục **Phiên bản** của mọi trang ghi **Đang chạy**. Trang mới luôn ở mức Riêng tư cho tới khi bạn đổi quyền. Mở **từng trang** trong cửa sổ ẩn danh: không trang nào hiện nội dung. Cuối cùng chạy lại lệnh `pages-fail-closed` ở 3.3. Giữ lại `trang-thu` để thử các lần cập nhật gate sau này.

**Nếu sai:** trang nào hiện nội dung cho người lạ thì làm ngay ba việc ở 6.4. Trang nào deploy lỗi thì xem log của nó trong tab **Actions**, các trang khác không bị ảnh hưởng.

## Giai đoạn 7: Việc sau khi chạy

- **Đo CPU (T3.7).** Làm **trước khi** dùng mức **Mật khẩu** cho trang thật: kiểm tra mật khẩu là thao tác nặng nhất của gate và chưa được đo trên máy chủ thật. Đo cả lần đăng một trang có vài trăm file: trên máy phát triển, thao tác này đã sát giới hạn 10 ms. Gặp lỗi `1102` khi đăng thì xem mục **Phiên bản** trước khi đăng lại, vì bản mới có thể đã được ghi.
- **File đã bỏ (T3.7).** Đăng lại `trang-thu` với một file phụ, mở địa chỉ của file đó, rồi đăng lại lần nữa sau khi bỏ file. Khi bản mới đã chạy, địa chỉ file phụ phải báo "Không tìm thấy", kể cả trong trình duyệt vừa mở nó.
- **Sao lưu (T5.4).** Sau 24 giờ, mở repo `docs-hub-backup`: phải có commit của hub. Không có thì mở dashboard → Worker `docs-hub` → **Logs**, tìm dòng `Cron backup` lúc khoảng 03:00: khi chưa có dữ liệu ứng dụng nào, hub chỉ chép một lần mỗi ngày vào giờ đó. `npx wrangler tail` chỉ hiện dòng mới, không xem lại được.
- **Ghi lại** `<pages-project>`, `<acct>`, `<app-id>`, ngày tạo token vào `INVENTORY.md`.
- **Đăng nhập khi chạy trên máy** (không bắt buộc): xem chú thích trong `apps/hub/.dev.vars.example`. Dùng giá trị ngẫu nhiên riêng cho máy, không dùng lại secret của bản thật.

## Cập nhật về sau

**Hub.** Hiện chưa có workflow tự deploy hub, nên sau khi merge phải deploy bằng tay:

```bash
git switch main && git pull --ff-only && npm ci
cd apps/hub
npx wrangler d1 time-travel info docs-hub-db          # ghi lại bookmark in ra
npx wrangler d1 migrations apply docs-hub-db --remote
cd ../..
npm run deploy -w @docs-hub/hub
```

Bookmark là dấu mốc thời gian của D1, dùng để quay lại khi migration làm hỏng dữ liệu.

**Gate.** Bản gate mới đến **mọi trang cùng lúc** khi `.docs-hub/gate-ref` đổi. Vì vậy làm theo thứ tự sau, giống lần đầu ở giai đoạn 6. **[ĐƯA LÊN MẠNG]**

1. Tạo tag mới `gate-vX.Y.Z` và kiểm tra nó như 6.1.
2. Tắt deploy: `gh variable delete PAGES_PROJECT --repo <owner>/docs-hub-content`.
3. Sửa `.docs-hub/gate-ref` trong repo nội dung thành tag mới và merge. Chưa trang nào được deploy. Đừng bấm **Re-run** ở lượt Skipped này về sau, vì lý do ở 6.2.
4. Đặt lại biến: `gh variable set PAGES_PROJECT --repo <owner>/docs-hub-content --body <pages-project>`.
5. Deploy riêng trang thử: `gh workflow run deploy-pages.yml --repo <owner>/docs-hub-content -f slug=trang-thu`.
6. Kiểm tra đủ bảng ở 6.4 với `trang-thu`, kể cả dòng Fail closed.
7. Khi tất cả đạt: `gh workflow run deploy-pages.yml --repo <owner>/docs-hub-content -f slug=all`.
8. Bỏ qua bước này ở lần triển khai đầu tiên: tag gate đầu tiên đã biết so danh sách `syncExclude` (D-74, D-80). Chỉ làm khi nghi một trang còn chạy gate cũ hơn. Kiểm từng trang có `sync: true`: mở trang từ hub, rồi trong cùng trình duyệt mở `https://<slug>.<pages-project>.pages.dev/__hub/sync.js` và tìm chuỗi `exclude=`. Có là đạt. Không có thì deploy lại riêng trang đó: `gh workflow run deploy-pages.yml --repo <owner>/docs-hub-content -f slug=<slug>`. Chưa đủ mọi trang thì chưa thêm tên cho trang nào.

Bước 8 cần làm lại sau **mỗi lần đưa `gate-ref` về một tag cũ**. Gate cũ không so danh sách `syncExclude`: khai tên cho một trang còn chạy gate cũ thì trang vẫn gửi phần đó lên hub (D-74).

Khi bản mới có cả hub và gate thì deploy hub trước, đợi ít nhất 15 phút để hub chạy một lượt cập nhật danh mục, rồi mới làm phần gate. Làm ngược lại thì không mất gì, nhưng các trang có `sync: true` dừng đồng bộ cho tới lượt đó.

Nếu bản mới vá lỗi bảo mật, xoá thêm các bản deploy cũ như bước 2 ở phần dưới: bản cũ vẫn chạy gate cũ.

## Khi một secret bị lộ

Lộ nghĩa là giá trị đã xuất hiện ở nơi người khác có thể đọc: commit, ảnh chụp, khung chat, log. Thay giá trị **trước**, dọn dấu vết sau. Xoá commit không đủ.

**Ai làm:** Bạn, trong terminal của mình. `rotate` và `secrets` không nhận câu trả lời từ một chương trình khác, kể cả Claude Code.

**Vì sao phải xoá bản deploy cũ.** Mỗi lần deploy trang tạo một bản có địa chỉ riêng và vẫn mở được về sau. Bản cũ giữ **secret cũ** và **code gate cũ**. Người có secret cũ vẫn vào được trang qua bản cũ, dù bạn đã đổi secret.

**Các bước khẩn cấp trên hub.** Nhiều dòng trong bảng dưới cần chúng:

- **A.** Hub → **Cài đặt** → **Đăng xuất mọi thiết bị khác**. Mọi phiên khác và mọi cookie của trang mất hiệu lực, kể cả cookie mật khẩu và cookie của link.
- **B.** **Cài đặt** → **Token API**: thu hồi **mọi** token, rồi tạo lại cái bạn cần. Token deploy mới đặt bằng `gh secret set HUB_DEPLOY_TOKEN --repo <owner>/docs-hub-content`.
- **C.** Mở từng trang trên hub, mục **Quyền truy cập**: mức truy cập phải đúng như bạn đã đặt, và thu hồi mọi link chia sẻ bạn không nhận ra. Bước A không thu hồi link.

| Secret bị lộ | Việc phải làm |
| --- | --- |
| `COOKIE_SECRET` | `npm run setup -- rotate COOKIE_SECRET --pages <pages-project> --account <account-id>`, rồi làm cả hai bước dưới bảng |
| `GRANT_SECRET` | `npm run setup -- rotate GRANT_SECRET COOKIE_SECRET --pages <pages-project> --account <account-id>`, rồi làm cả hai bước dưới bảng. Phải đổi **cả hai**: người có `GRANT_SECRET` đã có thể tự lấy cookie chủ sở hữu, dùng được 7 ngày |
| `PASSWORD_PEPPER` | `npm run setup -- rotate PASSWORD_PEPPER --pages <pages-project> --account <account-id>`, rồi làm cả hai bước dưới bảng. **Mọi mật khẩu trang hỏng**, phải đặt lại từng trang |
| `BETTER_AUTH_SECRET` | `npm run setup -- rotate BETTER_AUTH_SECRET`, rồi các bước khẩn cấp A, B, C. Bạn phải đăng nhập lại trên mọi thiết bị. Người có secret này đã có thể vào hub với tư cách bạn |
| `GITHUB_WEBHOOK_SECRET` | `npm run setup -- rotate GITHUB_WEBHOOK_SECRET --app-id <app-id> --key <file.pem>`. Cần file khoá, xem 5.4 |
| Khoá riêng của App (file `.pem`) | Làm theo mục riêng bên dưới |
| Client secret của App | Tạo cái mới, chạy lại giai đoạn 4 và dán nó, rồi **xoá cái cũ** trên GitHub. Cần file khoá, xem 5.4 |
| `CLOUDFLARE_API_TOKEN` | Nặng nhất. Làm theo mục riêng bên dưới |
| Token API của hub (`dhp_…`) | Bước khẩn cấp B. Nếu token có quyền đăng trang, xem lại các commit gần đây của `docs-hub-content` |
| Không rõ cái nào | Làm hết bảng, bắt đầu từ `CLOUDFLARE_API_TOKEN` |

**Riêng `CLOUDFLARE_API_TOKEN`.** Token có quyền Pages: Edit deploy được code chạy cạnh các trang. Code đó đọc được ba secret của gate, và đọc, ghi được **toàn bộ** D1 của hub: tạo token API cho riêng nó, tạo link chia sẻ, đặt trang thành công khai, đổi `HUB_URL` sang một hub giả để lấy phiên đăng nhập. Làm lần lượt:

1. Dashboard → **API Tokens** → **Roll** token đó. Token cũ hết hiệu lực ngay.
2. Đặt token mới: `gh secret set CLOUDFLARE_API_TOKEN --repo <owner>/docs-hub-content`.
3. `npm run setup -- rotate COOKIE_SECRET GRANT_SECRET PASSWORD_PEPPER --pages <pages-project> --account <account-id>`. Mọi mật khẩu trang phải đặt lại.
4. Chạy lại lệnh `secrets` của giai đoạn 4 (để trống client secret là giữ cái cũ). Cần file khoá, xem 5.4. `rotate` không đụng tới `HUB_URL`; chỉ `secrets` ghi lại nó.
5. Dọn D1, chọn một trong hai cách:
   - Làm các bước khẩn cấp A, B, C, và đặt lại mật khẩu của mọi trang ở mức Mật khẩu.
   - Hoặc khôi phục D1 về một mốc **trước** khi token bị lộ (xem phần cuối), rồi làm các việc phải làm sau khi khôi phục.
6. Làm cả hai bước dưới đây. Ở bước 2, xoá cả những bản deploy mà bạn không nhận ra, và kiểm tra cả môi trường `production` (thay `preview` trong lệnh liệt kê): bình thường ở đó không có bản nào.
7. Cuối cùng chạy lệnh `pages-fail-closed` ở 3.3: người có token có thể đã tắt Fail closed.

**Riêng khoá riêng của App.** Người có khoá ghi được vào `docs-hub-content` và `docs-hub-backup`. Ở repo nội dung, họ có thể sửa `.docs-hub/gate-ref` hoặc `scripts/`, mà workflow deploy chạy với token Cloudflare và token deploy của hub.

1. Tạo khoá mới trong trang App, đưa nó vào hub, rồi xoá khoá cũ, đúng thứ tự ở 5.4.
2. Token mà khoá cũ đã lấy được còn dùng được tối đa 1 giờ: chờ 1 giờ rồi mới làm bước 3.
3. Xem lịch sử commit của hai repo, nhất là `.docs-hub/`, `scripts/` và `.github/`, và tab **Actions** của repo nội dung tìm lượt chạy bạn không bắt đầu.
4. Nếu thấy bất kỳ thay đổi hay lượt chạy lạ nào: coi như `CLOUDFLARE_API_TOKEN` cũng đã lộ và làm hết mục riêng ở trên, rồi thay cả `HUB_DEPLOY_TOKEN` (bước khẩn cấp B).

Lệnh `rotate` là **[KHÔNG HOÀN TÁC ĐƯỢC]**: giá trị cũ mất hẳn. Nó chỉ thay secret đang được dùng, và tự đọc lại Fail closed sau khi ghi vào Pages. Nếu nó dừng giữa chừng, chạy lại ngay, vì các nơi đang giữ giá trị khác nhau.

**Bước 1: deploy lại mọi trang.** Trong lúc này mở trang từ hub có thể lỗi, vì trang còn giữ secret cũ.

```bash
gh workflow run deploy-pages.yml --repo <owner>/docs-hub-content -f slug=all
```

**Bước 2: xoá mọi bản deploy cũ. [KHÔNG HOÀN TÁC ĐƯỢC]** Bạn tự làm, trong terminal của mình. Chạy từ một chương trình khác (kể cả Claude Code), lệnh xoá không hỏi gì, không xoá gì, mà vẫn báo thành công. Chỉ làm khi bước 1 đã xong cho tất cả các trang. Nội dung không mất, vì nó nằm trên GitHub.

```bash
npx wrangler pages deployment list --project-name <pages-project> --environment preview
npx wrangler pages deployment delete <mã-bản-deploy> --project-name <pages-project>
```

Lệnh xoá hỏi lại, gõ `y`. Với mỗi trang (cột Branch), giữ bản mới nhất và xoá mọi bản cũ hơn. Đừng thêm `--force`: thiếu nó thì Cloudflare từ chối xoá bản mà địa chỉ chính của trang đang dùng, nhờ vậy bạn không xoá nhầm. Lệnh liệt kê chỉ hiện các bản gần nhất, nên xoá xong thì chạy lại nó, cho tới khi mỗi trang chỉ còn một bản. Nếu có quá nhiều trang, danh sách không hiện được bản cũ: xem ở dashboard → `<pages-project>` → **Deployments**.

Trang đã bị xoá khỏi repo nội dung thì không được deploy lại, nên bản cuối của nó vẫn giữ secret cũ. Với riêng các trang đó, xoá hết mọi bản và thêm `--force` cho bản cuối.

**Đúng thì thấy:** địa chỉ riêng của một bản đã xoá không mở được nữa, còn địa chỉ chính của trang vẫn chạy. Sau cùng, chạy lại lệnh `pages-fail-closed` ở 3.3.

## Khi một lần deploy hub bị hỏng

**Ai làm:** Bạn, trong terminal của mình. Đừng nhờ Claude Code: chạy từ một chương trình khác, `wrangler rollback` tự trả lời "có" cho mọi câu hỏi, kể cả câu hỏi về secret ở dưới.

```bash
npx wrangler deployments list --name docs-hub
npx wrangler rollback --name docs-hub
curl -s https://docs-hub.<acct>.workers.dev/api/health
```

**Đúng thì thấy:** `{"ok":true}` và bạn đăng nhập được. Sau đó sửa lỗi bằng một PR như thường, rồi deploy lại.

**Cần biết:**

- Lần deploy **đầu tiên** không có bản cũ để quay lại (bản trước nó là Worker trống của giai đoạn 4): sửa code rồi deploy lại.
- Nếu wrangler cảnh báo secret đã thay đổi từ phiên bản đó, trả lời **không**. Bản cũ mang theo secret cũ: secret đã lộ có hiệu lực lại và hub lệch với các trang. Trường hợp này hãy sửa code rồi deploy bản mới.
- Quay lại code **không** quay lại D1. Phần lớn migration chỉ thêm bảng hoặc cột nên code cũ vẫn chạy.
- Chỉ khi dữ liệu D1 bị hỏng mới khôi phục D1. **[KHÔNG HOÀN TÁC ĐƯỢC]** một cách dễ dàng: lệnh ghi đè **toàn bộ** D1, mất mọi thay đổi sau mốc đó (quyền truy cập, mật khẩu, link chia sẻ, dữ liệu đồng bộ). Gói miễn phí giữ 7 ngày. Ghi lại bookmark mà lệnh in ra, nó là đường quay lại duy nhất.

  ```bash
  cd apps/hub
  npx wrangler d1 time-travel restore docs-hub-db --bookmark <bookmark>
  ```

  Không có bookmark thì dùng một thời điểm trong 7 ngày gần nhất, viết kèm múi giờ:

  ```bash
  npx wrangler d1 time-travel restore docs-hub-db --timestamp 2026-12-20T08:00:00+07:00
  ```

- Sau khi khôi phục D1, làm ngay:
  - Các bước khẩn cấp A, B, C ở phần lộ secret. Phiên đăng nhập, token API, link chia sẻ và mức truy cập trở về như ở mốc đó, kể cả những cái bạn đã thu hồi sau mốc đó.
  - Đặt lại mật khẩu của mọi trang đã đổi mật khẩu sau mốc đó: mật khẩu cũ có hiệu lực lại.
- Một **trang** bị hỏng thì không cần các bước này: mở trang trên hub và khôi phục phiên bản trước.
