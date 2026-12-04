// Notification (permission_prompt, idle_prompt): shows a Windows desktop toast without blocking Claude.
import { spawn } from 'node:child_process'
import { readInput } from './lib.mjs'

const input = await readInput()
if (process.platform !== 'win32') process.exit(0)

const title =
  input.notification_type === 'permission_prompt'
    ? 'docs-hub: Claude cần bạn duyệt quyền'
    : 'docs-hub: Claude đang chờ bạn'
const message = String(input.message ?? 'Claude Code cần bạn chú ý').slice(0, 200)

// Text is passed through environment variables and XML-escaped, never interpolated into the script.
const script = `
$ErrorActionPreference = 'Stop'
$t = [System.Security.SecurityElement]::Escape($env:DH_TITLE)
$m = [System.Security.SecurityElement]::Escape($env:DH_MESSAGE)
try {
  [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null
  [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] > $null
  $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
  $xml.LoadXml("<toast><visual><binding template='ToastGeneric'><text>$t</text><text>$m</text></binding></visual></toast>")
  $app = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
  [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show([Windows.UI.Notifications.ToastNotification]::new($xml))
} catch {
  Add-Type -AssemblyName System.Windows.Forms
  $n = New-Object System.Windows.Forms.NotifyIcon
  $n.Icon = [System.Drawing.SystemIcons]::Information
  $n.Visible = $true
  $n.ShowBalloonTip(8000, $env:DH_TITLE, $env:DH_MESSAGE, 'Info')
  Start-Sleep -Seconds 9
  $n.Dispose()
}
`

const child = spawn(
  'powershell.exe',
  ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
  {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: { ...process.env, DH_TITLE: title, DH_MESSAGE: message },
  },
)
child.unref()
