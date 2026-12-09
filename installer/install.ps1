<#
.SYNOPSIS
  OpenCode Integrated installer: installs the VSIX into VS Code, registers the internal
  AI gateway (router large/medium) in the user's opencode.json, and stores the user's
  API key in the LIG_AI_GATEWAY_API_KEY user environment variable.

.DESCRIPTION
  With no arguments a setup window opens where the API key is entered.
  The key itself is never written to opencode.json; the config reads it with
  {env:LIG_AI_GATEWAY_API_KEY}.

.EXAMPLE
  install.bat                               # setup window
  install.ps1 -NoUI                         # console; asks for the key with hidden input
  install.ps1 -NoUI -Model medium -Vsix D:\pkg\opencode-integrated-0.5.4-win32-x64.vsix
#>
[CmdletBinding()]
param(
  # VSIX to install. Default: newest *.vsix next to this script.
  [string]$Vsix,
  # API key. Leaving it out keeps the registered key (or asks for one in -NoUI mode).
  # Passing it here leaves it in the command history; prefer the window or the hidden prompt.
  [string]$ApiKey,
  [ValidateSet('large', 'medium')][string]$Model = 'large',
  # Path to VS Code's code.cmd when it is not found automatically.
  [string]$CodeCli,
  [switch]$NoUI,
  # Only set the key and opencode.json; do not install the VSIX.
  [switch]$SkipExtension
)

$ErrorActionPreference = 'Stop'
$EnvName     = 'LIG_AI_GATEWAY_API_KEY'
$ProviderId  = 'lig-ai-gateway'
$BaseUrl     = 'http://ais.ligdefenseaerospace.com/ai_infra/llm_api/gateway/router/v1'
$ExtensionId = 'local.opencode-integrated'

# ---------------------------------------------------------------- helpers

function Find-Vsix {
  if ($Vsix) {
    if (-not (Test-Path -LiteralPath $Vsix)) { throw "VSIX 파일이 없습니다: $Vsix" }
    return (Resolve-Path -LiteralPath $Vsix).Path
  }
  foreach ($dir in @($PSScriptRoot, (Join-Path $PSScriptRoot '..\artifacts'))) {
    if (-not (Test-Path -LiteralPath $dir)) { continue }
    $f = Get-ChildItem -LiteralPath $dir -Filter 'opencode-integrated-*.vsix' -File -ErrorAction SilentlyContinue |
      Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if ($f) { return $f.FullName }
  }
  return $null
}

function Find-CodeCli {
  if ($CodeCli) {
    if (-not (Test-Path -LiteralPath $CodeCli)) { throw "code.cmd 경로가 없습니다: $CodeCli" }
    return $CodeCli
  }
  $candidates = @(
    (Join-Path $env:LOCALAPPDATA 'Programs\Microsoft VS Code\bin\code.cmd'),
    (Join-Path $env:ProgramFiles 'Microsoft VS Code\bin\code.cmd')
  )
  if (${env:ProgramFiles(x86)}) { $candidates += (Join-Path ${env:ProgramFiles(x86)} 'Microsoft VS Code\bin\code.cmd') }
  foreach ($c in $candidates) { if (Test-Path -LiteralPath $c) { return $c } }
  $cmd = Get-Command code.cmd -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($cmd) { return $cmd.Source }
  return $null
}

function Get-RegisteredKey { [Environment]::GetEnvironmentVariable($EnvName, 'User') }

function Get-ConfigPath {
  $root = if ($env:XDG_CONFIG_HOME) { $env:XDG_CONFIG_HOME } else { Join-Path $env:USERPROFILE '.config' }
  Join-Path $root 'opencode\opencode.json'
}

function Get-CurrentModel {
  # The gateway model already chosen in opencode.json, so a re-run keeps it.
  try {
    $cfg = [IO.File]::ReadAllText((Get-ConfigPath)) | ConvertFrom-Json
    if ($cfg.model -match "^$([regex]::Escape($ProviderId))/(large|medium)$") { return $Matches[1] }
  } catch { }
  return $null
}
if (-not $PSBoundParameters.ContainsKey('Model')) {
  $current = Get-CurrentModel
  if ($current) { $Model = $current }
}

function Set-ApiKey([string]$key) {
  # User scope also broadcasts WM_SETTINGCHANGE, so a VS Code started afterwards sees it.
  [Environment]::SetEnvironmentVariable($EnvName, $key, 'User')
  Set-Item -Path "env:$EnvName" -Value $key
}

function Update-OpencodeConfig([string]$model) {
  $path = Get-ConfigPath
  $dir = Split-Path $path -Parent
  if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }

  $cfg = $null
  $backup = $null
  if (Test-Path -LiteralPath $path) {
    $raw = [IO.File]::ReadAllText($path)
    if ($raw.Trim()) {
      try { $cfg = $raw | ConvertFrom-Json }
      catch { throw "opencode.json을 해석할 수 없습니다(주석이 있는 등). 파일을 직접 고친 뒤 다시 실행하세요: $path" }
    }
    $backup = "$path.bak-" + (Get-Date -Format 'yyyyMMddHHmmss')
    Copy-Item -LiteralPath $path -Destination $backup
  }
  if (-not $cfg) { $cfg = [pscustomobject]@{ '$schema' = 'https://opencode.ai/config.json' } }

  $provider = [pscustomobject][ordered]@{
    npm     = '@ai-sdk/openai-compatible'
    name    = 'LIG AI Gateway'
    options = [pscustomobject][ordered]@{
      baseURL = $BaseUrl
      apiKey  = "{env:$EnvName}"
    }
    models  = [pscustomobject][ordered]@{
      large  = [pscustomobject][ordered]@{ name = 'large';  limit = [pscustomobject][ordered]@{ context = 1048576; output = 16000 } }
      medium = [pscustomobject][ordered]@{ name = 'medium'; limit = [pscustomobject][ordered]@{ context = 160000;  output = 16000 } }
    }
  }
  if (-not $cfg.PSObject.Properties['provider'] -or -not $cfg.provider) {
    $cfg | Add-Member -NotePropertyName provider -NotePropertyValue ([pscustomobject]@{}) -Force
  }
  $cfg.provider | Add-Member -NotePropertyName $ProviderId -NotePropertyValue $provider -Force
  $cfg | Add-Member -NotePropertyName model -NotePropertyValue "$ProviderId/$model" -Force

  $json = $cfg | ConvertTo-Json -Depth 32
  [IO.File]::WriteAllText($path, $json, (New-Object Text.UTF8Encoding $false))
  return [pscustomobject]@{ Path = $path; Backup = $backup }
}

function Test-ApiKey([string]$key) {
  # GET /models is enough to tell a rejected key from a network problem.
  try {
    $req = [Net.HttpWebRequest]::Create("$BaseUrl/models")
    $req.Method = 'GET'
    $req.Timeout = 15000
    $req.Headers.Add('Authorization', "Bearer $key")
    $resp = $req.GetResponse()
    $code = [int]$resp.StatusCode
    $resp.Close()
    return [pscustomobject]@{ Ok = $true; Message = "키 확인 완료 (HTTP $code)" }
  } catch {
    $ex = $_.Exception
    while ($ex -and -not ($ex -is [Net.WebException])) { $ex = $ex.InnerException }
    if (-not $ex) { $ex = $_.Exception }
    $r = if ($ex -is [Net.WebException]) { $ex.Response } else { $null }
    if ($r) {
      $code = [int]$r.StatusCode
      $r.Close()
      if ($code -eq 401 -or $code -eq 403) { return [pscustomobject]@{ Ok = $false; Message = "게이트웨이가 키를 거부했습니다 (HTTP $code). 키를 다시 확인하세요." } }
      if ($code -ge 500) { return [pscustomobject]@{ Ok = $false; Message = "게이트웨이 서버 오류 (HTTP $code). 키 문제는 아닐 수 있습니다. 잠시 후 다시 시도하세요." } }
      return [pscustomobject]@{ Ok = $false; Message = "예상하지 못한 응답 (HTTP $code)" }
    }
    return [pscustomobject]@{ Ok = $false; Message = "게이트웨이에 연결할 수 없습니다: $($ex.Message)" }
  }
}

function Install-Extension([string]$code, [string]$vsixPath) {
  $ErrorActionPreference = 'Continue'   # code.cmd writes progress to stderr
  $out = & $code --install-extension $vsixPath --force 2>&1 | ForEach-Object { "$_" }
  $rc = $LASTEXITCODE
  return [pscustomobject]@{ Ok = ($rc -eq 0); Output = ($out -join [Environment]::NewLine) }
}

function Test-VsCodeRunning { [bool](Get-Process -Name Code -ErrorAction SilentlyContinue) }

# Runs every step; $log receives progress lines. Returns $true on success.
function Invoke-Install([string]$key, [string]$model, [scriptblock]$log) {
  $ok = $true

  & $log '1/3 API 키'
  if ($key) {
    Set-ApiKey $key
    & $log "    사용자 환경 변수 $EnvName 에 저장했습니다."
  } elseif (Get-RegisteredKey) {
    & $log '    이미 등록된 키를 그대로 사용합니다.'
  } else {
    throw 'API 키가 없습니다. AI 게이트웨이에서 발급받은 키를 입력하세요.'
  }

  & $log '2/3 opencode.json'
  $r = Update-OpencodeConfig $model
  & $log "    $($r.Path)"
  & $log "    게이트웨이 router, 기본 모델 $ProviderId/$model 로 설정했습니다."
  if ($r.Backup) { & $log "    기존 파일 백업: $($r.Backup)" }

  & $log '3/3 VS Code 확장'
  if ($SkipExtension) {
    & $log '    건너뜀 (-SkipExtension)'
  } else {
    $vsixPath = Find-Vsix
    $code = Find-CodeCli
    if (-not $vsixPath) { & $log '    [오류] 설치할 VSIX 파일을 찾지 못했습니다. install.ps1과 같은 폴더에 두세요.'; $ok = $false }
    elseif (-not $code) { & $log '    [오류] VS Code(code.cmd)를 찾지 못했습니다. VS Code를 먼저 설치하거나 -CodeCli로 경로를 지정하세요.'; $ok = $false }
    else {
      & $log "    $([IO.Path]::GetFileName($vsixPath)) 설치 중..."
      $res = Install-Extension $code $vsixPath
      foreach ($line in ($res.Output -split "`r?`n")) { if ($line.Trim()) { & $log "    $line" } }
      if ($res.Ok) { & $log "    $ExtensionId 설치 완료" } else { & $log '    [오류] 확장 설치에 실패했습니다.'; $ok = $false }
    }
  }

  if ($ok) {
    if (Test-VsCodeRunning) {
      & $log '완료. VS Code가 실행 중입니다. 모든 VS Code 창을 닫았다가 다시 열어야 키가 적용됩니다.'
    } else {
      & $log '완료. VS Code를 열면 바로 사용할 수 있습니다.'
    }
  }
  return $ok
}

# ---------------------------------------------------------------- console mode

if ($NoUI) {
  $log = { param($m) Write-Host $m }
  try {
    $key = $ApiKey
    if (-not $key -and -not (Get-RegisteredKey)) {
      $sec = Read-Host -AsSecureString "AI 게이트웨이에서 발급받은 API 키를 입력하세요"
      $key = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
      if (-not $key) { throw 'API 키를 입력하지 않았습니다.' }
    }
    if (Invoke-Install $key $Model $log) { exit 0 } else { exit 1 }
  } catch {
    Write-Host "[오류] $($_.Exception.Message)" -ForegroundColor Red
    exit 1
  }
}

# ---------------------------------------------------------------- window mode

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()

$font = New-Object Drawing.Font('Malgun Gothic', 9)
$form = New-Object Windows.Forms.Form
$form.Text = 'OpenCode Integrated 설치'
$form.Font = $font
$form.ClientSize = New-Object Drawing.Size(600, 520)
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.StartPosition = 'CenterScreen'

function New-Label([string]$text, [int]$x, [int]$y, [int]$w, [int]$h = 20) {
  $l = New-Object Windows.Forms.Label
  $l.Text = $text; $l.Location = New-Object Drawing.Point($x, $y); $l.Size = New-Object Drawing.Size($w, $h)
  $form.Controls.Add($l); $l
}

$vsixPath = Find-Vsix
$codePath = Find-CodeCli
$hasKey   = [bool](Get-RegisteredKey)

$title = New-Label 'VS Code용 OpenCode Integrated 확장을 설치하고 사내 AI 게이트웨이를 연결합니다.' 16 14 570
$title.Font = New-Object Drawing.Font('Malgun Gothic', 9, [Drawing.FontStyle]::Bold)

New-Label '확장 파일' 16 46 90 | Out-Null
$vsixText = if ($vsixPath) { [IO.Path]::GetFileName($vsixPath) } else { '(찾지 못함 - install.ps1과 같은 폴더에 VSIX를 두세요)' }
$lblVsix = New-Label $vsixText 110 46 475
if (-not $vsixPath) { $lblVsix.ForeColor = 'Firebrick' }

New-Label 'VS Code' 16 70 90 | Out-Null
$codeText = if ($codePath) { $codePath } else { '(찾지 못함 - VS Code를 먼저 설치하세요)' }
$lblCode = New-Label $codeText 110 70 475
if (-not $codePath) { $lblCode.ForeColor = 'Firebrick' }

$grp = New-Object Windows.Forms.GroupBox
$grp.Text = 'API 키'
$grp.Location = New-Object Drawing.Point(16, 100)
$grp.Size = New-Object Drawing.Size(568, 128)
$form.Controls.Add($grp)

$lblKeyState = New-Object Windows.Forms.Label
$lblKeyState.Location = New-Object Drawing.Point(12, 22); $lblKeyState.Size = New-Object Drawing.Size(540, 20)
if ($hasKey) {
  $lblKeyState.Text = '등록된 키가 있습니다. 바꿀 때만 새 키를 입력하고, 그대로 쓰려면 비워 두세요.'
  $lblKeyState.ForeColor = 'DarkGreen'
} else {
  $lblKeyState.Text = 'AI 게이트웨이에서 발급받은 본인의 API 키를 입력하세요. (필수)'
  $lblKeyState.ForeColor = 'Firebrick'
}
$grp.Controls.Add($lblKeyState)

$txtKey = New-Object Windows.Forms.TextBox
$txtKey.Location = New-Object Drawing.Point(12, 48); $txtKey.Size = New-Object Drawing.Size(420, 24)
$txtKey.UseSystemPasswordChar = $true
$grp.Controls.Add($txtKey)

$chkShow = New-Object Windows.Forms.CheckBox
$chkShow.Text = '키 보기'
$chkShow.Location = New-Object Drawing.Point(444, 49); $chkShow.Size = New-Object Drawing.Size(100, 22)
$chkShow.Add_CheckedChanged({ $txtKey.UseSystemPasswordChar = -not $chkShow.Checked })
$grp.Controls.Add($chkShow)

$lblHint = New-Object Windows.Forms.Label
$lblHint.Location = New-Object Drawing.Point(12, 80); $lblHint.Size = New-Object Drawing.Size(540, 40)
$lblHint.ForeColor = 'DimGray'
$lblHint.Text = "키는 opencode.json에 적지 않고 사용자 환경 변수 $EnvName 에만 저장합니다.`n'키 확인'으로 설치 전에 게이트웨이가 키를 받아들이는지 시험할 수 있습니다."
$grp.Controls.Add($lblHint)

New-Label '기본 모델' 16 242 90 | Out-Null
$cmbModel = New-Object Windows.Forms.ComboBox
$cmbModel.DropDownStyle = 'DropDownList'
$cmbModel.Location = New-Object Drawing.Point(110, 238); $cmbModel.Size = New-Object Drawing.Size(300, 24)
[void]$cmbModel.Items.Add('large  (문맥 1M, 생각 모드)')
[void]$cmbModel.Items.Add('medium (문맥 160k)')
$cmbModel.SelectedIndex = if ($Model -eq 'medium') { 1 } else { 0 }
$form.Controls.Add($cmbModel)

$txtLog = New-Object Windows.Forms.TextBox
$txtLog.Multiline = $true; $txtLog.ReadOnly = $true; $txtLog.ScrollBars = 'Vertical'
$txtLog.Location = New-Object Drawing.Point(16, 276); $txtLog.Size = New-Object Drawing.Size(568, 190)
$txtLog.BackColor = 'White'
$form.Controls.Add($txtLog)

function New-Button([string]$text, [int]$x) {
  $b = New-Object Windows.Forms.Button
  $b.Text = $text; $b.Location = New-Object Drawing.Point($x, 478); $b.Size = New-Object Drawing.Size(110, 30)
  $form.Controls.Add($b); $b
}
$btnTest    = New-Button '키 확인' 238
$btnInstall = New-Button '설치' 356
$btnClose   = New-Button '닫기' 474
$form.AcceptButton = $btnInstall
$form.CancelButton = $btnClose

$uiLog = {
  param($m)
  $txtLog.AppendText($m + [Environment]::NewLine)
  [Windows.Forms.Application]::DoEvents()
}

$btnTest.Add_Click({
  $k = $txtKey.Text.Trim()
  if (-not $k) { $k = Get-RegisteredKey }
  if (-not $k) { [Windows.Forms.MessageBox]::Show('시험할 키를 입력하세요.', $form.Text) | Out-Null; return }
  $form.UseWaitCursor = $true
  & $uiLog '키 확인 중...'
  $r = Test-ApiKey $k
  $form.UseWaitCursor = $false
  & $uiLog ('    ' + $r.Message)
})

$btnInstall.Add_Click({
  $k = $txtKey.Text.Trim()
  if (-not $k -and -not (Get-RegisteredKey)) {
    [Windows.Forms.MessageBox]::Show('AI 게이트웨이에서 발급받은 API 키를 입력하세요.', $form.Text, 'OK', 'Warning') | Out-Null
    $txtKey.Focus() | Out-Null
    return
  }
  $m = if ($cmbModel.SelectedIndex -eq 1) { 'medium' } else { 'large' }
  $btnInstall.Enabled = $false; $btnTest.Enabled = $false
  $form.UseWaitCursor = $true
  $ok = $false
  try {
    $ok = Invoke-Install $k $m $uiLog
  } catch {
    & $uiLog "[오류] $($_.Exception.Message)"
  } finally {
    $form.UseWaitCursor = $false
    $btnInstall.Enabled = $true; $btnTest.Enabled = $true
  }
  if ($ok) {
    $txtKey.Text = ''
    $lblKeyState.Text = '등록된 키가 있습니다. 바꿀 때만 새 키를 입력하고, 그대로 쓰려면 비워 두세요.'
    $lblKeyState.ForeColor = 'DarkGreen'
    [Windows.Forms.MessageBox]::Show("설치가 끝났습니다.`n모든 VS Code 창을 닫았다가 다시 열어 주세요.", $form.Text, 'OK', 'Information') | Out-Null
  } else {
    [Windows.Forms.MessageBox]::Show('설치를 마치지 못했습니다. 아래 기록을 확인하세요.', $form.Text, 'OK', 'Error') | Out-Null
  }
})

$btnClose.Add_Click({ $form.Close() })

[void]$form.ShowDialog()
exit 0
