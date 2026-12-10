Set-StrictMode -Version 2.0
$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$scriptPath = [IO.Path]::GetFullPath($env:TS_WEB_DEPLOY_SCRIPT)
$root = Split-Path -Parent $scriptPath

function Show-Error([string]$message) {
  [void][Windows.Forms.MessageBox]::Show(
    $message,
    "TeamSpeak Web 一键部署",
    [Windows.Forms.MessageBoxButtons]::OK,
    [Windows.Forms.MessageBoxIcon]::Error
  )
}

function Show-Info([string]$message) {
  [void][Windows.Forms.MessageBox]::Show(
    $message,
    "TeamSpeak Web 一键部署",
    [Windows.Forms.MessageBoxButtons]::OK,
    [Windows.Forms.MessageBoxIcon]::Information
  )
}

function Test-Administrator {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($identity)
  return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

Set-Location -LiteralPath $root

$requiredFiles = @(
  "package.json",
  "package-lock.json",
  ".env.example",
  "src\server.js",
  "bin\teamspeak-web-native-bridge.exe"
)

foreach ($relativePath in $requiredFiles) {
  if (-not (Test-Path -LiteralPath (Join-Path $root $relativePath))) {
    Show-Error "部署包不完整，缺少文件：$relativePath"
    exit 2
  }
}

if ($env:TS_WEB_DEPLOY_VALIDATE_ONLY -eq "1") {
  Write-Output "Deployment launcher validation passed."
  exit 0
}

function Read-EnvFile([string]$path) {
  $values = @{}
  if (-not (Test-Path -LiteralPath $path)) {
    return $values
  }

  foreach ($line in [IO.File]::ReadAllLines($path, [Text.Encoding]::UTF8)) {
    if ($line -notmatch '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$') {
      continue
    }

    $key = $matches[1]
    $value = $matches[2].Trim()
    if ($value.Length -ge 2) {
      $first = $value.Substring(0, 1)
      $last = $value.Substring($value.Length - 1, 1)
      if (($first -eq $last) -and ($first -eq "'" -or $first -eq '"' -or [int][char]$first -eq 96)) {
        $value = $value.Substring(1, $value.Length - 2)
      }
    }
    $values[$key] = $value
  }
  return $values
}

function Get-EnvDefault($values, [string]$key, [string]$fallback) {
  if ($values.ContainsKey($key)) {
    return [string]$values[$key]
  }
  return $fallback
}

function ConvertTo-EnvValue([string]$value) {
  if ([string]::IsNullOrEmpty($value)) {
    return ""
  }

  $clean = $value.Replace("`r", " ").Replace("`n", " ")
  if (-not $clean.Contains("'")) {
    return "'" + $clean + "'"
  }
  $backtick = [char]96
  if (-not $clean.Contains([string]$backtick)) {
    return ([string]$backtick) + $clean + ([string]$backtick)
  }

  if (-not $clean.Contains('"')) {
    return '"' + $clean + '"'
  }

  throw "输入值不能同时包含单引号、双引号和反引号。"
}

function Set-EnvValue([string]$content, [string]$key, [string]$value, [bool]$quoteValue = $true) {
  $rendered = if ($quoteValue) { ConvertTo-EnvValue $value } else { $value }
  $line = "$key=$rendered"
  $pattern = '(?m)^' + [Regex]::Escape($key) + '=.*$'
  if ([Regex]::IsMatch($content, $pattern)) {
    return [Regex]::Replace($content, $pattern, [Text.RegularExpressions.MatchEvaluator]{ param($match) $line }, 1)
  }
  return $content.TrimEnd() + "`r`n" + $line + "`r`n"
}

function Test-Port([string]$value) {
  $number = 0
  return [int]::TryParse($value, [ref]$number) -and $number -ge 1 -and $number -le 65535
}

function Get-DefaultTS3ServerExecutable {
  $desktop = [Environment]::GetFolderPath("Desktop")
  $candidates = @(
    (Join-Path $desktop "teamspeak3-server_win64\ts3server.exe"),
    (Join-Path $desktop "teamspeak3-server_win64\ts3server_win64.exe"),
    (Join-Path $root "..\teamspeak3-server_win64\ts3server.exe"),
    (Join-Path $root "..\teamspeak3-server_win64\ts3server_win64.exe")
  )

  foreach ($candidate in $candidates) {
    if (Test-Path -LiteralPath $candidate -PathType Leaf) {
      return [IO.Path]::GetFullPath($candidate)
    }
  }
  return ""
}

function New-ServerAdminPassword {
  $alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"
  $bytes = New-Object byte[] 20
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  try {
    $rng.GetBytes($bytes)
  } finally {
    $rng.Dispose()
  }

  $builder = New-Object Text.StringBuilder
  foreach ($value in $bytes) {
    [void]$builder.Append($alphabet[$value % $alphabet.Length])
  }
  return $builder.ToString()
}

function Get-TS3ServerProcesses([string]$executablePath) {
  $normalizedPath = [IO.Path]::GetFullPath($executablePath)
  $matches = New-Object Collections.Generic.List[object]
  foreach ($process in @(Get-WmiObject Win32_Process -ErrorAction SilentlyContinue)) {
    if ([string]::IsNullOrWhiteSpace([string]$process.ExecutablePath)) {
      continue
    }
    if ([string]::Equals([IO.Path]::GetFullPath($process.ExecutablePath), $normalizedPath, [StringComparison]::OrdinalIgnoreCase)) {
      [void]$matches.Add($process)
    }
  }
  return $matches.ToArray()
}

function Get-ExistingTS3Arguments([string]$commandLine, [string]$executablePath) {
  if ([string]::IsNullOrWhiteSpace($commandLine)) {
    return ""
  }

  $trimmed = $commandLine.Trim()
  if ($trimmed.StartsWith('"')) {
    $closingQuote = $trimmed.IndexOf('"', 1)
    if ($closingQuote -ge 1) {
      return $trimmed.Substring($closingQuote + 1).Trim()
    }
  }

  if ($trimmed.StartsWith($executablePath, [StringComparison]::OrdinalIgnoreCase)) {
    return $trimmed.Substring($executablePath.Length).Trim()
  }
  return ""
}

function Read-TS3QueryResponse($stream, [int]$timeoutMs) {
  $stream.ReadTimeout = $timeoutMs
  $buffer = New-Object byte[] 4096
  $builder = New-Object Text.StringBuilder
  $deadline = [DateTime]::UtcNow.AddMilliseconds($timeoutMs)

  while ([DateTime]::UtcNow -lt $deadline) {
    try {
      $read = $stream.Read($buffer, 0, $buffer.Length)
      if ($read -le 0) {
        break
      }
      [void]$builder.Append([Text.Encoding]::UTF8.GetString($buffer, 0, $read))
      if ($builder.ToString() -match '(?m)^error id=\d+ msg=.*$') {
        break
      }
    } catch [IO.IOException] {
      break
    }
  }
  return $builder.ToString()
}

function Test-TS3ServerAdminLogin([string]$hostName, [int]$port, [string]$password, [int]$timeoutMs = 20000) {
  $deadline = [DateTime]::UtcNow.AddMilliseconds($timeoutMs)
  $lastMessage = "ServerQuery 尚未就绪。"

  while ([DateTime]::UtcNow -lt $deadline) {
    $client = New-Object Net.Sockets.TcpClient
    try {
      $connect = $client.BeginConnect($hostName, $port, $null, $null)
      if (-not $connect.AsyncWaitHandle.WaitOne(1500)) {
        $lastMessage = "连接 ServerQuery 超时。"
        continue
      }
      $client.EndConnect($connect)
      $stream = $client.GetStream()
      [void](Read-TS3QueryResponse $stream 1200)

      $command = "login serveradmin $password`n"
      $payload = [Text.Encoding]::UTF8.GetBytes($command)
      $stream.Write($payload, 0, $payload.Length)
      $stream.Flush()
      $response = Read-TS3QueryResponse $stream 2500
      if ($response -match '(?m)^error id=0 msg=ok') {
        return @{ Success = $true; Message = "" }
      }
      $lastMessage = if ([string]::IsNullOrWhiteSpace($response)) { "ServerQuery 未返回登录结果。" } else { $response.Trim() }
    } catch {
      $lastMessage = $_.Exception.Message
    } finally {
      $client.Close()
    }
    Start-Sleep -Milliseconds 600
  }

  return @{ Success = $false; Message = $lastMessage }
}

function Stop-TS3ServerThroughQuery([string]$hostName, [int]$port, [string]$password) {
  $client = New-Object Net.Sockets.TcpClient
  try {
    $connect = $client.BeginConnect($hostName, $port, $null, $null)
    if (-not $connect.AsyncWaitHandle.WaitOne(3000)) {
      throw "连接 ServerQuery 超时。"
    }
    $client.EndConnect($connect)
    $stream = $client.GetStream()
    [void](Read-TS3QueryResponse $stream 1200)

    $login = [Text.Encoding]::UTF8.GetBytes("login serveradmin $password`n")
    $stream.Write($login, 0, $login.Length)
    $stream.Flush()
    $loginResponse = Read-TS3QueryResponse $stream 2500
    if ($loginResponse -notmatch '(?m)^error id=0 msg=ok') {
      throw "使用新密码登录 ServerQuery 失败：$($loginResponse.Trim())"
    }

    $shutdown = [Text.Encoding]::UTF8.GetBytes("serverprocessstop`n")
    $stream.Write($shutdown, 0, $shutdown.Length)
    $stream.Flush()
  } finally {
    $client.Close()
  }
}

function Reset-TS3ServerAdminPassword([string]$executablePath, [string]$password, [int]$queryPort) {
  $fullPath = [IO.Path]::GetFullPath($executablePath)
  $workingDirectory = Split-Path -Parent $fullPath
  $running = @(Get-TS3ServerProcesses $fullPath)
  $originalArguments = ""

  $services = @(Get-WmiObject Win32_Service -ErrorAction SilentlyContinue | Where-Object {
    -not [string]::IsNullOrWhiteSpace([string]$_.PathName) -and
    ([string]$_.PathName).IndexOf($fullPath, [StringComparison]::OrdinalIgnoreCase) -ge 0
  })
  if ($services.Count -gt 1) {
    throw "检测到多个 Windows 服务使用同一个 TS3 Server 程序，无法安全判断应重启哪个服务。"
  }

  $managedService = if ($services.Count -eq 1) { $services[0] } else { $null }
  if ($null -ne $managedService) {
    if (-not (Test-Administrator)) {
      throw "所选 TS3 Server 由 Windows 服务 $($managedService.Name) 管理。请关闭本窗口，右击一键部署.cmd 并选择以管理员身份运行。"
    }
    $originalArguments = Get-ExistingTS3Arguments ([string]$managedService.PathName) $fullPath
  }

  if ($running.Count -gt 0) {
    if ([string]::IsNullOrWhiteSpace($originalArguments)) {
      $originalArguments = Get-ExistingTS3Arguments ([string]$running[0].CommandLine) $fullPath
    }

    $answer = [Windows.Forms.MessageBox]::Show(
      "重置 serveradmin 密码必须重启 TeamSpeak 3 Server。`r`n`r`n工具将关闭当前所选 TS3 Server，使用新密码参数重新启动。建议先备份 ts3server.sqlitedb。`r`n`r`n是否继续？",
      "确认重置 serveradmin 密码",
      [Windows.Forms.MessageBoxButtons]::YesNo,
      [Windows.Forms.MessageBoxIcon]::Warning
    )
    if ($answer -ne [Windows.Forms.DialogResult]::Yes) {
      throw "用户取消了 serveradmin 密码重置。"
    }

    if ($null -ne $managedService) {
      try {
        Stop-Service -Name $managedService.Name -Force -ErrorAction Stop
        $serviceObject = Get-Service -Name $managedService.Name
        $serviceObject.WaitForStatus([System.ServiceProcess.ServiceControllerStatus]::Stopped, [TimeSpan]::FromSeconds(20))
      } catch {
        throw "无法停止 Windows 服务 $($managedService.Name)：$($_.Exception.Message)"
      }
    } else {
      foreach ($process in $running) {
        Stop-Process -Id ([int]$process.ProcessId) -Force -ErrorAction Stop
      }
      foreach ($process in $running) {
        try {
          Wait-Process -Id ([int]$process.ProcessId) -Timeout 15 -ErrorAction SilentlyContinue
        } catch {}
      }
    }
    Start-Sleep -Milliseconds 800
  } elseif ($null -ne $managedService -and $managedService.State -ne "Stopped") {
    try {
      Stop-Service -Name $managedService.Name -Force -ErrorAction Stop
      $serviceObject = Get-Service -Name $managedService.Name
      $serviceObject.WaitForStatus([System.ServiceProcess.ServiceControllerStatus]::Stopped, [TimeSpan]::FromSeconds(20))
    } catch {
      throw "无法停止 Windows 服务 $($managedService.Name)：$($_.Exception.Message)"
    }
  }

  $arguments = [Regex]::Replace($originalArguments, '(?i)(^|\s)serveradmin_password=(?:"[^"]*"|\S+)', '').Trim()
  if (-not [string]::IsNullOrWhiteSpace($arguments)) {
    $arguments += " "
  }
  $arguments += "serveradmin_password=$password"

  Write-Host "Resetting TeamSpeak ServerQuery serveradmin password..." -ForegroundColor Cyan
  $serverProcess = Start-Process -FilePath $fullPath -ArgumentList $arguments -WorkingDirectory $workingDirectory -PassThru
  Start-Sleep -Milliseconds 1000
  if ($serverProcess.HasExited) {
    throw "TS3 Server 启动后立即退出，退出代码 $($serverProcess.ExitCode)。请检查 TS3 Server logs 文件夹。"
  }

  $loginResult = Test-TS3ServerAdminLogin "127.0.0.1" $queryPort $password 25000
  if (-not $loginResult.Success) {
    throw "TS3 Server 已启动，但无法使用新密码登录 ServerQuery：$($loginResult.Message)"
  }

  if ($null -ne $managedService) {
    Write-Host "Restoring Windows service $($managedService.Name)..." -ForegroundColor Cyan
    Stop-TS3ServerThroughQuery "127.0.0.1" $queryPort $password
    try {
      Wait-Process -Id $serverProcess.Id -Timeout 20 -ErrorAction SilentlyContinue
    } catch {}
    try {
      Start-Service -Name $managedService.Name -ErrorAction Stop
      $serviceObject = Get-Service -Name $managedService.Name
      $serviceObject.WaitForStatus([System.ServiceProcess.ServiceControllerStatus]::Running, [TimeSpan]::FromSeconds(20))
    } catch {
      throw "密码已经重置，但恢复 Windows 服务 $($managedService.Name) 失败：$($_.Exception.Message)"
    }

    $serviceLogin = Test-TS3ServerAdminLogin "127.0.0.1" $queryPort $password 25000
    if (-not $serviceLogin.Success) {
      throw "Windows 服务已经恢复，但无法使用新密码登录 ServerQuery：$($serviceLogin.Message)"
    }
  }
  Write-Host "ServerQuery serveradmin password reset and login verification passed." -ForegroundColor Green
}

$envPath = Join-Path $root ".env"
$existingValues = Read-EnvFile $envPath

$form = New-Object Windows.Forms.Form
$form.Text = "TeamSpeak Web 部署配置"
$form.StartPosition = "CenterScreen"
$form.FormBorderStyle = "FixedDialog"
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.ClientSize = New-Object Drawing.Size(610, 680)
$form.AutoScaleMode = [Windows.Forms.AutoScaleMode]::Dpi
$form.Font = New-Object Drawing.Font("Microsoft YaHei UI", 9)

$description = New-Object Windows.Forms.Label
$description.Location = New-Object Drawing.Point(18, 14)
$description.Size = New-Object Drawing.Size(574, 42)
$description.Text = "填写网页服务与 TeamSpeak 3 ServerQuery 配置。重新部署时会自动读取现有 .env；密码只保存在本机 .env 中。"
$form.Controls.Add($description)

$fields = @{}
$fieldSpecs = @(
  @{ Key = "PORT"; Label = "网页服务端口"; Default = "3050"; Password = $false },
  @{ Key = "TS3_HOST"; Label = "TS3 服务器地址"; Default = "127.0.0.1"; Password = $false },
  @{ Key = "TS3_QUERY_PORT"; Label = "ServerQuery 端口"; Default = "10011"; Password = $false },
  @{ Key = "TS3_SERVER_PORT"; Label = "TS3 语音端口"; Default = "9987"; Password = $false },
  @{ Key = "TS3_QUERY_USERNAME"; Label = "ServerQuery 用户名"; Default = "serveradmin"; Password = $false },
  @{ Key = "TS3_QUERY_PASSWORD"; Label = "ServerQuery 密码"; Default = ""; Password = $true },
  @{ Key = "TS3_QUERY_NICKNAME"; Label = "Query 昵称"; Default = "WebBridge"; Password = $false },
  @{ Key = "TS3_SERVER_PASSWORD"; Label = "服务器密码（没有则留空）"; Default = ""; Password = $true },
  @{ Key = "TS3_BRIDGE_DEFAULT_CHANNEL_ID"; Label = "默认频道 ID"; Default = "1"; Password = $false },
  @{ Key = "TS3_BRIDGE_DEFAULT_CHANNEL_NAME"; Label = "默认频道名称（可留空）"; Default = ""; Password = $false },
  @{ Key = "WEBRTC_ICE_SERVERS"; Label = "STUN/TURN 地址"; Default = "stun:stun.cloudflare.com:3478"; Password = $false }
)

$y = 58
foreach ($spec in $fieldSpecs) {
  $label = New-Object Windows.Forms.Label
  $label.Location = New-Object Drawing.Point(18, ($y + 4))
  $label.Size = New-Object Drawing.Size(205, 24)
  $label.Text = $spec.Label

  $textBox = New-Object Windows.Forms.TextBox
  $textBox.Location = New-Object Drawing.Point(226, $y)
  $textBox.Size = New-Object Drawing.Size(366, 26)
  $textBox.Text = Get-EnvDefault $existingValues $spec.Key $spec.Default
  if ($spec.Key -eq "WEBRTC_ICE_SERVERS" -and [string]::IsNullOrWhiteSpace($textBox.Text)) {
    $textBox.Text = $spec.Default
  }
  $textBox.UseSystemPasswordChar = [bool]$spec.Password
  $textBox.Tag = $spec.Key

  $fields[$spec.Key] = $textBox
  $form.Controls.Add($label)
  $form.Controls.Add($textBox)
  $y += 33
}

$showPasswords = New-Object Windows.Forms.CheckBox
$showPasswords.Location = New-Object Drawing.Point(226, $y)
$showPasswords.Size = New-Object Drawing.Size(150, 24)
$showPasswords.Text = "显示密码"
$showPasswords.Add_CheckedChanged({
  $fields["TS3_QUERY_PASSWORD"].UseSystemPasswordChar = -not $showPasswords.Checked
  $fields["TS3_SERVER_PASSWORD"].UseSystemPasswordChar = -not $showPasswords.Checked
  $resetPassword.UseSystemPasswordChar = -not $showPasswords.Checked
})
$form.Controls.Add($showPasswords)

$resetGroup = New-Object Windows.Forms.GroupBox
$resetGroup.Location = New-Object Drawing.Point(18, ($y + 28))
$resetGroup.Size = New-Object Drawing.Size(574, 116)
$resetGroup.Text = "忘记 serveradmin 密码"

$resetServerAdmin = New-Object Windows.Forms.CheckBox
$resetServerAdmin.Location = New-Object Drawing.Point(12, 21)
$resetServerAdmin.Size = New-Object Drawing.Size(250, 22)
$resetServerAdmin.Text = "重置本机 TS3 Server 的 serveradmin 密码"
$resetGroup.Controls.Add($resetServerAdmin)

$resetExeLabel = New-Object Windows.Forms.Label
$resetExeLabel.Location = New-Object Drawing.Point(12, 50)
$resetExeLabel.Size = New-Object Drawing.Size(105, 22)
$resetExeLabel.Text = "TS3 Server 程序"
$resetGroup.Controls.Add($resetExeLabel)

$resetExecutable = New-Object Windows.Forms.TextBox
$resetExecutable.Location = New-Object Drawing.Point(122, 47)
$resetExecutable.Size = New-Object Drawing.Size(356, 26)
$resetExecutable.Text = Get-DefaultTS3ServerExecutable
$resetGroup.Controls.Add($resetExecutable)

$browseExecutable = New-Object Windows.Forms.Button
$browseExecutable.Location = New-Object Drawing.Point(486, 46)
$browseExecutable.Size = New-Object Drawing.Size(75, 27)
$browseExecutable.Text = "浏览..."
$browseExecutable.Add_Click({
  $picker = New-Object Windows.Forms.OpenFileDialog
  $picker.Title = "选择 TeamSpeak 3 Server 可执行文件"
  $picker.Filter = "TeamSpeak Server (ts3server*.exe)|ts3server*.exe|可执行文件 (*.exe)|*.exe"
  $picker.CheckFileExists = $true
  if (-not [string]::IsNullOrWhiteSpace($resetExecutable.Text)) {
    $picker.InitialDirectory = Split-Path -Parent $resetExecutable.Text
  }
  if ($picker.ShowDialog() -eq [Windows.Forms.DialogResult]::OK) {
    $resetExecutable.Text = $picker.FileName
  }
})
$resetGroup.Controls.Add($browseExecutable)

$resetPasswordLabel = New-Object Windows.Forms.Label
$resetPasswordLabel.Location = New-Object Drawing.Point(12, 84)
$resetPasswordLabel.Size = New-Object Drawing.Size(105, 22)
$resetPasswordLabel.Text = "新的 Query 密码"
$resetGroup.Controls.Add($resetPasswordLabel)

$resetPassword = New-Object Windows.Forms.TextBox
$resetPassword.Location = New-Object Drawing.Point(122, 80)
$resetPassword.Size = New-Object Drawing.Size(356, 26)
$resetPassword.UseSystemPasswordChar = $true
$resetGroup.Controls.Add($resetPassword)

$generatePassword = New-Object Windows.Forms.Button
$generatePassword.Location = New-Object Drawing.Point(486, 79)
$generatePassword.Size = New-Object Drawing.Size(75, 27)
$generatePassword.Text = "随机生成"
$generatePassword.Add_Click({
  $resetPassword.Text = New-ServerAdminPassword
})
$resetGroup.Controls.Add($generatePassword)

$setResetControlsEnabled = {
  $enabled = $resetServerAdmin.Checked
  $resetExeLabel.Enabled = $enabled
  $resetExecutable.Enabled = $enabled
  $browseExecutable.Enabled = $enabled
  $resetPasswordLabel.Enabled = $enabled
  $resetPassword.Enabled = $enabled
  $generatePassword.Enabled = $enabled
  if ($enabled -and [string]::IsNullOrWhiteSpace($resetPassword.Text)) {
    $resetPassword.Text = New-ServerAdminPassword
  }
  if ($enabled) {
    $fields["TS3_QUERY_USERNAME"].Text = "serveradmin"
  }
}
$resetServerAdmin.Add_CheckedChanged($setResetControlsEnabled)
& $setResetControlsEnabled
$form.Controls.Add($resetGroup)

$statusLabel = New-Object Windows.Forms.Label
$statusLabel.Location = New-Object Drawing.Point(18, ($y + 151))
$statusLabel.Size = New-Object Drawing.Size(574, 58)
$statusLabel.ForeColor = [Drawing.Color]::FromArgb(170, 35, 35)
$form.Controls.Add($statusLabel)

$deployButton = New-Object Windows.Forms.Button
$deployButton.Location = New-Object Drawing.Point(398, 636)
$deployButton.Size = New-Object Drawing.Size(92, 30)
$deployButton.Text = "开始部署"
$deployButton.DialogResult = [Windows.Forms.DialogResult]::OK

$cancelButton = New-Object Windows.Forms.Button
$cancelButton.Location = New-Object Drawing.Point(500, 636)
$cancelButton.Size = New-Object Drawing.Size(92, 30)
$cancelButton.Text = "取消"
$cancelButton.DialogResult = [Windows.Forms.DialogResult]::Cancel

$form.AcceptButton = $deployButton
$form.CancelButton = $cancelButton
$form.Controls.Add($deployButton)
$form.Controls.Add($cancelButton)

while ($true) {
  $dialogResult = $form.ShowDialog()
  if ($dialogResult -ne [Windows.Forms.DialogResult]::OK) {
    exit 0
  }

  $errors = New-Object Collections.Generic.List[string]
  foreach ($portKey in @("PORT", "TS3_QUERY_PORT", "TS3_SERVER_PORT")) {
    if (-not (Test-Port $fields[$portKey].Text.Trim())) {
      [void]$errors.Add("端口必须是 1 到 65535 之间的整数。")
      break
    }
  }

  if ([string]::IsNullOrWhiteSpace($fields["TS3_HOST"].Text)) {
    [void]$errors.Add("TS3 服务器地址不能为空。")
  }
  if ([string]::IsNullOrWhiteSpace($fields["TS3_QUERY_USERNAME"].Text)) {
    [void]$errors.Add("ServerQuery 用户名不能为空。")
  }
  if ([string]::IsNullOrWhiteSpace($fields["TS3_QUERY_PASSWORD"].Text)) {
    if (-not $resetServerAdmin.Checked) {
      [void]$errors.Add("ServerQuery 密码不能为空；如果忘记密码，请勾选下方重置选项。")
    }
  }

  if ($resetServerAdmin.Checked) {
    $resetPath = $resetExecutable.Text.Trim()
    $resetValue = $resetPassword.Text.Trim()
    if ([string]::IsNullOrWhiteSpace($resetPath) -or -not (Test-Path -LiteralPath $resetPath -PathType Leaf)) {
      [void]$errors.Add("请选择有效的 ts3server*.exe 文件。")
    } elseif ([IO.Path]::GetFileName($resetPath) -notmatch '^ts3server(?:_win32|_win64)?\.exe$') {
      [void]$errors.Add("所选文件必须是 ts3server.exe、ts3server_win32.exe 或 ts3server_win64.exe。")
    }
    if ($resetValue.Length -lt 8 -or $resetValue.Length -gt 64) {
      [void]$errors.Add("新的 serveradmin 密码长度必须为 8 到 64 个字符。")
    } elseif ($resetValue -notmatch '^[A-Za-z0-9!#%+,\-\.:=@\^_~]+$') {
      [void]$errors.Add("新密码只能使用英文字母、数字及 ! # % + , - . : = @ ^ _ ~。")
    }
  }

  $channelId = 0
  if (-not [int]::TryParse($fields["TS3_BRIDGE_DEFAULT_CHANNEL_ID"].Text.Trim(), [ref]$channelId) -or $channelId -lt 1) {
    [void]$errors.Add("默认频道 ID 必须是大于 0 的整数。")
  }

  if ($errors.Count -eq 0) {
    if ($resetServerAdmin.Checked) {
      $fields["TS3_QUERY_USERNAME"].Text = "serveradmin"
      $fields["TS3_QUERY_PASSWORD"].Text = $resetPassword.Text.Trim()
    }
    break
  }
  $statusLabel.Text = [string]::Join("`r`n", $errors.ToArray())
}

$form.Hide()

try {
  $nodeInstaller = Join-Path $root "node-v18.20.8-x64.msi"
  $nodeDirectory = Join-Path $env:ProgramFiles "nodejs"
  $nodeExe = Join-Path $nodeDirectory "node.exe"
  $npmCmd = Join-Path $nodeDirectory "npm.cmd"
  $requiredNodeVersion = "18.20.8"
  $requiredInstallerHash = "BD8B92343E12DBE9E573D2F5D5FEC6953FCF12E00ADD58A29A6774391D02F342"

  $installedVersion = ""
  if (Test-Path -LiteralPath $nodeExe) {
    $installedVersion = ((& $nodeExe --version) -join "").Trim().TrimStart("v")
  }

  if ($installedVersion -ne $requiredNodeVersion) {
    if (-not (Test-Path -LiteralPath $nodeInstaller)) {
      throw "找不到内置安装包 node-v18.20.8-x64.msi。"
    }

    $actualHash = (Get-FileHash -LiteralPath $nodeInstaller -Algorithm SHA256).Hash
    if ($actualHash -ne $requiredInstallerHash) {
      throw "Node.js 安装包校验失败，文件可能不完整或已被修改。"
    }

    $installerLog = Join-Path $env:TEMP "TeamSpeakWeb-node-install.log"
    $installArguments = @(
      "/i",
      ('"{0}"' -f $nodeInstaller),
      "/qn",
      "/norestart",
      "/L*v",
      ('"{0}"' -f $installerLog)
    )
    $installerOptions = @{
      FilePath = "msiexec.exe"
      ArgumentList = $installArguments
      Wait = $true
      PassThru = $true
    }
    if (-not (Test-Administrator)) {
      $installerOptions.Verb = "RunAs"
    }
    $installer = Start-Process @installerOptions
    if ($installer.ExitCode -ne 0 -and $installer.ExitCode -ne 3010) {
      throw "Node.js 安装失败，Windows Installer 返回 $($installer.ExitCode)。日志：$installerLog"
    }
  }

  $machinePath = [Environment]::GetEnvironmentVariable("Path", "Machine")
  $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
  $env:Path = "$nodeDirectory;$machinePath;$userPath"

  if (-not (Test-Path -LiteralPath $nodeExe) -or -not (Test-Path -LiteralPath $npmCmd)) {
    throw "Node.js 安装完成后仍未找到 node.exe 或 npm.cmd，请重启服务器后再次运行一键部署。"
  }

  $finalNodeVersion = ((& $nodeExe --version) -join "").Trim().TrimStart("v")
  if ($finalNodeVersion -ne $requiredNodeVersion) {
    throw "当前 Node.js 版本为 $finalNodeVersion，需要 $requiredNodeVersion。"
  }

  if ($resetServerAdmin.Checked) {
    Reset-TS3ServerAdminPassword $resetExecutable.Text.Trim() $resetPassword.Text.Trim() ([int]$fields["TS3_QUERY_PORT"].Text.Trim())
  }

  $templatePath = Join-Path $root ".env.example"
  $content = if (Test-Path -LiteralPath $envPath) {
    [IO.File]::ReadAllText($envPath, [Text.Encoding]::UTF8)
  } else {
    [IO.File]::ReadAllText($templatePath, [Text.Encoding]::UTF8)
  }

  foreach ($key in $fields.Keys) {
    $content = Set-EnvValue $content $key $fields[$key].Text.Trim() $true
  }

  $bridgeCommand = 'bin\teamspeak-web-native-bridge.exe --host {host} --port {serverPort} --nickname "{nickname}" --channel {channelId} --channel-name "{channelName}" --server-password "{serverPassword}" --channel-password "{channelPassword}"'
  $fixedSettings = [ordered]@{
    VOICE_BRIDGE_ADAPTER = "process"
    TS3_BRIDGE_COMMAND = $bridgeCommand
    TS3_BRIDGE_JOIN_CHECK = "1"
    BRIDGE_DIAGNOSTIC_LOOPBACK = "0"
    BRIDGE_TS3_SEND_AUDIO = "bot-transcode"
    BRIDGE_ENABLE_TS3_BOT_MODE = "1"
    BRIDGE_TS3_BOT_CODEC = "voice"
    BRIDGE_TS3_BOT_STARTUP_MUTE_MS = "1500"
    BRIDGE_TS3_BOT_IDLE_END_MS = "900"
    BRIDGE_TS3_BOT_VAD_THRESHOLD = "0.003"
    BRIDGE_BROWSER_AUDIO_OUTPUT = "0"
    WEBRTC_UDP_PORT_MIN = "40000"
    WEBRTC_UDP_PORT_MAX = "40100"
  }

  foreach ($setting in $fixedSettings.GetEnumerator()) {
    $content = Set-EnvValue $content $setting.Key ([string]$setting.Value) $false
  }

  if (Test-Path -LiteralPath $envPath) {
    Copy-Item -LiteralPath $envPath -Destination (Join-Path $root ".env.bak") -Force
  }

  $utf8NoBom = New-Object Text.UTF8Encoding($false)
  [IO.File]::WriteAllText($envPath, $content, $utf8NoBom)

  $netsh = Join-Path $env:SystemRoot "System32\netsh.exe"
  & $netsh advfirewall firewall delete rule 'name=TeamSpeak Web WebRTC' | Out-Null
  & $netsh advfirewall firewall add rule 'name=TeamSpeak Web WebRTC' dir=in action=allow protocol=UDP 'localport=40000-40100' | Out-Null
  if ($LASTEXITCODE -ne 0) {
    throw "无法添加 Windows 防火墙 UDP 40000-40100 入站规则。"
  }

  Write-Host "Installing production dependencies..." -ForegroundColor Cyan
  $npmInstall = Start-Process -FilePath $npmCmd -ArgumentList @("ci", "--omit=dev") -WorkingDirectory $root -Wait -PassThru -NoNewWindow
  if ($npmInstall.ExitCode -ne 0) {
    throw "npm ci --omit=dev 执行失败，退出代码 $($npmInstall.ExitCode)。"
  }

  $runtimeCheck = Start-Process -FilePath $npmCmd -ArgumentList @("run", "check:runtime") -WorkingDirectory $root -Wait -PassThru -NoNewWindow
  if ($runtimeCheck.ExitCode -ne 0) {
    throw "运行环境检查失败，退出代码 $($runtimeCheck.ExitCode)。"
  }

  Show-Info "部署完成。`r`n`r`nNode.js：$finalNodeVersion`r`n配置文件：$envPath`r`nWindows 防火墙：已开放 UDP 40000-40100`r`n`r`n请同时在云服务器安全组开放 UDP 40000-40100，然后双击一键启动.cmd。"
  exit 0
} catch {
  Show-Error "部署失败：`r`n`r`n$($_.Exception.Message)"
  exit 3
}
