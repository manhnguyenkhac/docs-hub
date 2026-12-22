// The invented pages of the demo: every name, number and address below is made up. Each version is a whole `site/`
// folder, as the content repo has it, so comparing and restoring have something to show.
import type { PageMeta, SetVisibility } from '@docs-hub/shared'

export interface SampleVersion {
  daysAgo: number
  /** Shown in the version list. */
  note: string
  /** Published from the hub's own screen; otherwise pushed from a computer. */
  fromHub?: true
  /** Files by path in `site/`. */
  files: Record<string, string | Uint8Array>
  meta: Partial<PageMeta>
}

export interface SamplePage {
  slug: string
  meta: Pick<PageMeta, 'title' | 'type' | 'project' | 'status' | 'tags'> & Partial<PageMeta>
  /** Private when left out, like every page without an access row. */
  visibility?: SetVisibility['visibility']
  /** Days since `verifiedAt`; a date written here would be out of date one day. */
  verifiedDaysAgo?: number
  /** Oldest first. */
  versions: SampleVersion[]
}

/** The password of the sample page at level `password`; `npm run demo` prints it. */
export const SAMPLE_PASSWORD = 'xem-thu-2026'
export const SAMPLE_PASSWORD_SLUG = 'so-tay-nhan-su'

const STYLE = `
  :root { color-scheme: light dark; --accent: #3f7d58; }
  body { margin: 0 auto; max-width: 44rem; padding: 24px 16px 64px; font: 1rem/1.6 system-ui, sans-serif; }
  h1 { font-size: 1.6rem; line-height: 1.25; }
  table { width: 100%; border-collapse: collapse; }
  th, td { border: 1px solid #8886; padding: 8px; text-align: left; }
  code { background: #8883; border-radius: 6px; padding: 2px 6px; }
  img { max-width: 100%; height: auto; border-radius: 12px; }
  button, input { font: inherit; min-height: 44px; border-radius: 10px; border: 1px solid #8888; padding: 0 12px; }
  button { background: var(--accent); color: #fff; }
`

function html(title: string, body: string, head = `<style>${STYLE}</style>`): string {
  return `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
${head}
</head>
<body>
<h1>${title}</h1>
${body.trim()}
</body>
</html>
`
}

const steps = (items: readonly string[]) => `<ol>\n${items.map((item) => `<li>${item}</li>`).join('\n')}\n</ol>`

// --- A runbook whose last check is old, so the catalog asks to verify it again ---

const CHECK_TITLE = 'Kiểm tra máy chủ buổi sáng'
const CHECK_DISK = 'Xem dung lượng ổ đĩa: <code>df -h</code>. Dưới 80% là ổn.'
const CHECK_QUEUE = 'Mở bảng theo dõi, chắc chắn hàng đợi công việc đang trống.'
const CHECK_BACKUP = 'Xem bản sao lưu đêm qua đã xong chưa: <code>ls -lt /sao-luu | head</code>.'
const CHECK_REPORT = 'Ghi kết quả vào nhóm Vận hành trước 8 giờ.'

// --- A handbook with a table ---

const handbook = (rows: readonly (readonly [string, string, string])[]) =>
  html(
    'Sổ tay nhân sự mới',
    `
<p>Những việc cần làm trong tuần đầu tiên ở công ty Mây Trắng.</p>
<table>
<thead><tr><th>Ngày</th><th>Việc cần làm</th><th>Gặp ai</th></tr></thead>
<tbody>
${rows.map((cells) => `<tr>${cells.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('\n')}
</tbody>
</table>`,
  )

const FIRST_DAYS = [
  ['Thứ hai', 'Nhận máy tính và thẻ ra vào', 'Chị Lan, hành chính'],
  ['Thứ ba', 'Cài phần mềm, đọc quy định bảo mật', 'Anh Bình, kỹ thuật'],
] as const

// --- A small data app that keeps its data in localStorage ---

const expensesApp = (withTotal: boolean) =>
  html(
    'Sổ chi tiêu',
    `
<p>Dữ liệu chỉ nằm trong trình duyệt này.</p>
<form id="them">
<p><label>Khoản chi<br><input id="ten" required></label></p>
<p><label>Số tiền (nghìn đồng)<br><input id="tien" type="number" min="1" required></label></p>
<button>Thêm</button>
</form>
<ul id="danh-sach"></ul>
${withTotal ? '<p><strong>Tổng: <span id="tong">0</span> nghìn đồng</strong></p>\n' : ''}<script src="app.js"></script>`,
  )

const expensesScript = (withTotal: boolean) => `const KEY = 'so-chi-tieu'
const items = JSON.parse(localStorage.getItem(KEY) ?? '[]')

function show() {
  document.getElementById('danh-sach').replaceChildren(
    ...items.map(({ name, amount }) => {
      const row = document.createElement('li')
      row.textContent = name + ': ' + amount + ' nghìn đồng'
      return row
    }),
  )
${withTotal ? "  document.getElementById('tong').textContent = items.reduce((sum, item) => sum + item.amount, 0)\n" : ''}}

document.getElementById('them').addEventListener('submit', (event) => {
  event.preventDefault()
  items.push({ name: document.getElementById('ten').value, amount: Number(document.getElementById('tien').value) })
  localStorage.setItem(KEY, JSON.stringify(items))
  event.target.reset()
  show()
})
show()
`

// --- A page of several files with a picture ---

const png = (base64: string) => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
/** A bar chart, 320 × 180: five months, then six. */
const CHART_5 = png(
  'iVBORw0KGgoAAAANSUhEUgAAAUAAAAC0BAMAAAAXyugiAAAAD1BMVEX6+vc/fVjmmTR4eHjI3M23p5CLAAAAnklEQVR42u3YwQmAMBBFwbRgLbZg/zV5VgRZ2Y1JmDnmIA8SPPzWAAAAAGABx0DcBgAAAAAx1i2AatuVQIECBQoUKLBziUCBAgUKXDswcZy6lbwc/7BueYMC8wNj3xYoUKDA4j+bQIECBU4cWFkiUKBAgQLXDvwyTKUcx9YtVyxQoECBAgUKFChQoECBAgUKFCjwwT6QOQMBAAAA6OwE/yvWjfAVfRwAAAAASUVORK5CYII=',
)
const CHART_6 = png(
  'iVBORw0KGgoAAAANSUhEUgAAAUAAAAC0BAMAAAAXyugiAAAAD1BMVEX6+vc/fVjmmTR4eHjI3M23p5CLAAAAtUlEQVR42u3Yyw2AIBRFQVqwBVuwBfuvybVEYzCPjzhnyYJMAqubkiRJkiRJkjRB+0B5DUlSQes5QEBAQEBAQEBAQMB/ArtNWRlwvHXLHwQEBIxqOQcICAgICAjYWAIICAgIODcwcK/KJA/HHdYtfxAwHnhzNyAgIGBlYMgxICAg4FDAmhJAQEBAwLmBb4apkOOydcsTAwICAgICAgICAgICAgICAgJetA3UN4GSJEmSJElq3AH39KXMhHFf1wAAAABJRU5ErkJggg==',
)

const GARDEN_HEAD = '<link rel="stylesheet" href="style.css">'
const garden = (months: string) =>
  html(
    'Vườn rau trên sân thượng',
    `
<p>Giới thiệu vườn rau chung của tổ dân phố Hoa Giấy.</p>
<img src="anh/thu-hoach.png" width="320" height="180" alt="Biểu đồ thu hoạch theo tháng">
<p>Thu hoạch ${months}.</p>
<p><a href="lich-cham-soc.html">Xem lịch chăm sóc</a></p>`,
    GARDEN_HEAD,
  )
const gardenPlan = html(
  'Lịch chăm sóc',
  `
${steps(['Thứ hai và thứ năm: tưới nước buổi sáng.', 'Thứ bảy: nhổ cỏ, bón phân hữu cơ.'])}
<p><a href="./">Về trang đầu</a></p>`,
  GARDEN_HEAD,
)

export const SAMPLE_PAGES: readonly SamplePage[] = [
  {
    slug: 'kiem-tra-may-chu',
    meta: {
      title: CHECK_TITLE,
      type: 'runbook',
      project: 'Vận hành',
      status: 'active',
      summary: 'Các bước kiểm tra mỗi sáng, mất khoảng 10 phút.',
      tags: ['máy chủ', 'hằng ngày'],
      appliesTo: 'Ubuntu 24.04',
    },
    verifiedDaysAgo: 120,
    versions: [
      {
        daysAgo: 160,
        note: 'Bản đầu tiên',
        meta: {},
        files: { 'index.html': html(CHECK_TITLE, steps([CHECK_DISK, CHECK_REPORT])) },
      },
      {
        daysAgo: 120,
        note: 'Thêm bước xem bản sao lưu',
        fromHub: true,
        meta: { tags: ['máy chủ', 'hằng ngày', 'sao lưu'] },
        files: { 'index.html': html(CHECK_TITLE, steps([CHECK_DISK, CHECK_BACKUP, CHECK_REPORT])) },
      },
      {
        daysAgo: 3,
        note: 'Thêm bước xem hàng đợi, giờ báo cáo sớm hơn',
        fromHub: true,
        meta: { tags: ['máy chủ', 'hằng ngày', 'sao lưu'] },
        files: {
          'index.html': html(
            CHECK_TITLE,
            steps([CHECK_DISK, CHECK_QUEUE, CHECK_BACKUP, CHECK_REPORT.replace('8 giờ', '7 giờ 30')]),
          ),
        },
      },
    ],
  },
  {
    slug: SAMPLE_PASSWORD_SLUG,
    meta: {
      title: 'Sổ tay nhân sự mới',
      type: 'handbook',
      project: 'Nhân sự',
      customer: 'Công ty Mây Trắng',
      status: 'active',
      summary: 'Việc cần làm trong tuần đầu tiên.',
      tags: ['nhân sự'],
    },
    visibility: 'password',
    versions: [
      { daysAgo: 40, note: 'Nhập nội dung từ bản giấy', meta: {}, files: { 'index.html': handbook(FIRST_DAYS) } },
      {
        daysAgo: 12,
        note: 'Bổ sung ngày thứ tư',
        fromHub: true,
        meta: {},
        files: {
          'index.html': handbook([...FIRST_DAYS, ['Thứ tư', 'Làm quen với nhóm, nhận việc đầu tiên', 'Trưởng nhóm']]),
        },
      },
    ],
  },
  {
    slug: 'so-chi-tieu',
    meta: {
      title: 'Sổ chi tiêu',
      type: 'app',
      project: 'Cá nhân',
      status: 'active',
      summary: 'Ghi các khoản chi; dữ liệu nằm trong trình duyệt.',
      tags: ['tiền', 'ứng dụng'],
    },
    visibility: 'link',
    versions: [
      {
        daysAgo: 25,
        note: 'Ghi được khoản chi',
        meta: {},
        files: { 'index.html': expensesApp(false), 'app.js': expensesScript(false) },
      },
      {
        daysAgo: 8,
        note: 'Thêm dòng tổng',
        fromHub: true,
        meta: {},
        files: { 'index.html': expensesApp(true), 'app.js': expensesScript(true) },
      },
    ],
  },
  {
    slug: 'vuon-rau',
    meta: {
      title: 'Vườn rau trên sân thượng',
      type: 'guide',
      project: 'Cá nhân',
      status: 'active',
      summary: 'Trang nhiều file: có ảnh, kiểu trình bày và một trang con.',
      tags: ['vườn', 'cộng đồng'],
    },
    visibility: 'public',
    versions: [
      {
        daysAgo: 60,
        note: 'Trang giới thiệu',
        meta: {},
        files: { 'index.html': garden('từ tháng 1 đến tháng 5'), 'style.css': STYLE, 'anh/thu-hoach.png': CHART_5 },
      },
      {
        daysAgo: 30,
        note: 'Thêm lịch chăm sóc',
        fromHub: true,
        meta: {},
        files: {
          'index.html': garden('từ tháng 1 đến tháng 5'),
          'lich-cham-soc.html': gardenPlan,
          'style.css': STYLE,
          'anh/thu-hoach.png': CHART_5,
        },
      },
      {
        daysAgo: 1,
        note: 'Cập nhật ảnh thu hoạch tháng 6',
        fromHub: true,
        meta: {},
        files: {
          'index.html': garden('từ tháng 1 đến tháng 6, tháng 6 nhiều nhất'),
          'lich-cham-soc.html': gardenPlan,
          'style.css': STYLE.replace('#3f7d58', '#b86e14'),
          'anh/thu-hoach.png': CHART_6,
        },
      },
    ],
  },
  {
    slug: 'ke-hoach-quy-toi',
    meta: {
      title: 'Kế hoạch quý tới',
      type: 'note',
      project: 'Vận hành',
      status: 'draft',
      tags: ['kế hoạch'],
    },
    versions: [
      {
        daysAgo: 6,
        note: 'Ghi nhanh các ý',
        meta: {},
        files: { 'index.html': html('Kế hoạch quý tới', steps(['Thay ổ đĩa máy chủ dự phòng.', 'Viết lại sổ tay.'])) },
      },
      {
        daysAgo: 2,
        note: 'Thêm ý về đào tạo',
        fromHub: true,
        meta: { summary: 'Bản nháp, chưa chốt với ai.' },
        files: {
          'index.html': html(
            'Kế hoạch quý tới',
            steps(['Thay ổ đĩa máy chủ dự phòng.', 'Viết lại sổ tay.', 'Một buổi đào tạo mỗi tháng.']),
          ),
        },
      },
    ],
  },
  {
    slug: 'quy-trinh-nhap-kho-cu',
    meta: {
      title: 'Quy trình nhập kho (cũ)',
      type: 'other',
      project: 'Kho Sao Mai',
      customer: 'Cửa hàng Sao Mai',
      status: 'active',
      tags: ['kho'],
    },
    versions: [
      {
        daysAgo: 200,
        note: 'Quy trình ban đầu',
        meta: {},
        files: {
          'index.html': html(
            'Quy trình nhập kho (cũ)',
            steps(['Đếm hàng.', 'Ghi sổ giấy.', 'Ký nhận với người giao.']),
          ),
        },
      },
      {
        daysAgo: 90,
        note: 'Lưu trữ: đã thay bằng quy trình mới',
        fromHub: true,
        meta: { status: 'archived' },
        files: {
          'index.html': html(
            'Quy trình nhập kho (cũ)',
            `<p><strong>Không dùng nữa.</strong></p>\n${steps(['Đếm hàng.', 'Ghi sổ giấy.', 'Ký nhận với người giao.'])}`,
          ),
        },
      },
    ],
  },
]
