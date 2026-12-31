# Run in Windows PowerShell as administrator, from the bridge user's account.
[CmdletBinding()]
param([switch]$TestRecovery, [string]$EvidencePath, [int]$LegacyBridgePid)

$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Abra o PowerShell como administrador na conta que ja executa o bridge.'
}
if ($EvidencePath) { Start-Transcript -LiteralPath $EvidencePath | Out-Null }

$service = 'OpenBotDiscordBridge'
$task = 'OpenBotDiscordBridgeWorker'
$root = Split-Path -Parent $PSScriptRoot
. (Join-Path $root 'data-dir.ps1')
$dataDir = Get-OpenBotDiscordDataDir -Root $root
$node = Join-Path $env:ProgramFiles 'nodejs\node.exe'
$compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$installDir = Join-Path $env:ProgramFiles $service
$binary = Join-Path $installDir "$service.exe"
$sc = Join-Path $env:SystemRoot 'System32\sc.exe'
$shortcut = Join-Path ([Environment]::GetFolderPath('Startup')) 'OpenBot-Discord-Bots.lnk'
$panelShortcut = Join-Path ([Environment]::GetFolderPath('Startup')) 'OpenBot-Discord-Panel.lnk'
$panelScript = Join-Path $root 'open-panel.ps1'
$backup = "$shortcut.disabled-by-service"
$watchdogScript = Join-Path $root 'watchdog.ps1'
$configPath = Join-Path $dataDir 'bots.json'
$statusPath = Join-Path $dataDir 'bridge-status.json'

function Invoke-ServiceCommand {
    & $sc @args
    if ($LASTEXITCODE -ne 0) { throw "sc.exe retornou $LASTEXITCODE." }
}

function Wait-BridgeReady([datetime]$After) {
    $deadline = (Get-Date).AddSeconds(70)
    do {
        $worker = Get-ScheduledTask -TaskName $task -TaskPath '\'
        $serviceState = Get-Service -Name $service
        if ($worker.State -eq 'Running' -and $serviceState.Status -eq 'Running' -and (Test-Path -LiteralPath $statusPath)) {
            try {
                $state = Get-Content -LiteralPath $statusPath -Raw | ConvertFrom-Json
                $botStates = @($state.bots.PSObject.Properties.Value)
                $bridgePid = [int](Get-Content -LiteralPath (Join-Path $dataDir 'bridge.lock'))
                $process = Get-CimInstance Win32_Process -Filter "ProcessId=$bridgePid"
                $started = [DateTimeOffset]::FromUnixTimeMilliseconds([long]($state.startedAt * 1000)).LocalDateTime
                if ($started -ge $After -and $process.SessionId -eq 0 -and $botStates.Count -eq $expectedBots -and $false -notin $botStates) {
                    return [pscustomobject]@{ ProcessId = $bridgePid; Session = $process.SessionId; Bots = $botStates.Count; Started = $started; Seconds = [math]::Round(((Get-Date) - $After).TotalSeconds, 1) }
                }
            } catch {
                # The worker may be replacing the status file while it starts.
            }
        }
        Start-Sleep -Milliseconds 500
    } while ((Get-Date) -lt $deadline)
    $taskResult = (Get-ScheduledTaskInfo -TaskName $task -TaskPath '\').LastTaskResult
    throw "O bridge nao confirmou todos os bots na sessao 0. Resultado do agendador: $taskResult. Consulte logs\bridge.jsonl."
}

function Assert-RequestsIdle {
    $requestsLog = Join-Path $dataDir 'requests.jsonl'
    if (-not (Test-Path -LiteralPath $requestsLog)) { return }
    $pending = @{}
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    foreach ($line in Get-Content -LiteralPath $requestsLog) {
        if (-not $line.Trim()) { continue }
        try { $row = ConvertFrom-Json -InputObject $line -ErrorAction Stop } catch { continue }
        $key = "$($row.discord_message_id):$($row.agent)"
        if ($row.event -in 'submitted','accepted') { $pending[$key] = [double]$row.at }
        if ($row.event -in 'finished','failed') { $pending.Remove($key) }
    }
    if (@($pending.Values | Where-Object { ($_ -le 0) -or (($now - $_) -le 1800) }).Count) {
        throw 'Ha pedido Discord em andamento. Aguarde antes da migracao.'
    }
}

function Stop-LegacyProcess($RecordedProcess) {
    $process = Get-Process -Id $RecordedProcess.ProcessId -ErrorAction SilentlyContinue
    if (-not $process) { return }
    try {
        if ($process.HasExited) { return }
        if ([math]::Abs(($process.StartTime - $RecordedProcess.CreationDate).TotalSeconds) -gt 1) {
            throw 'O PID anterior mudou de processo. A migracao foi interrompida.'
        }
        $process.Kill()
        if (-not $process.WaitForExit(10000)) { throw "O processo anterior $($process.ProcessName) ainda esta em execucao." }
    } finally {
        $process.Dispose()
    }
}

$files = @($node, $compiler, $configPath, (Join-Path $root 'src\cli.js'), (Join-Path $root 'node_modules\discord.js\package.json'))
foreach ($file in $files) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Arquivo necessario ausente: $file" }
}
$bridgeConfig = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
$expectedBots = @($bridgeConfig.bots).Count
if ($expectedBots -lt 1) { throw 'Nao ha bots configurados.' }
foreach ($bot in $bridgeConfig.bots) {
    $tokenPath = [string]$bot.tokenFile
    if (-not $tokenPath -or -not [IO.Path]::IsPathRooted($tokenPath) -or $tokenPath.StartsWith('\\')) {
        throw 'O servico requer arquivos locais de token com caminho absoluto.'
    }
    $tokenItem = Get-Item -LiteralPath $tokenPath
    if ($tokenItem.Attributes -band [IO.FileAttributes]::Encrypted) { throw 'Um arquivo de token usa EFS, indisponivel no logon S4U.' }
}

if ((Get-Service -Name $service -ErrorAction SilentlyContinue) -or
    (Get-ScheduledTask -TaskName $task -TaskPath '\' -ErrorAction SilentlyContinue) -or
    (Test-Path -LiteralPath $installDir) -or (Test-Path -LiteralPath $backup)) {
    throw 'Ja existe instalacao ou backup do servico. Confira a instalacao antes de tentar novamente.'
}

$automationDir = $env:OPENBOT_AUTOMATION_DIR
if (-not $automationDir) { $automationDir = Join-Path $env:APPDATA 'OpenBot\automation' }
$dbPath = $env:OPENBOT_DB
if (-not $dbPath) { $dbPath = Join-Path $env:APPDATA 'OpenBot\openbot.db' }
if (-not (Test-Path -LiteralPath (Join-Path $automationDir 'url')) -or
    -not (Test-Path -LiteralPath (Join-Path $automationDir 'token'))) {
    throw 'Os arquivos de Local scripts nao estao no perfil desta conta.'
}
$taskPrincipal = New-ScheduledTaskPrincipal -UserId $identity.Name -LogonType S4U -RunLevel Limited
$taskArgs = '.\src\cli.js {0} "{1}" "{2}"'
$preflight = New-ScheduledTaskAction -Execute $node -Argument ($taskArgs -f 'service-preflight', $automationDir, $dbPath) -WorkingDirectory $root
$taskAction = New-ScheduledTaskAction -Execute $node -Argument ($taskArgs -f 'service-start', $automationDir, $dbPath) -WorkingDirectory $root
$taskSettings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$installedService = $false
$installedTask = $false
$createdDirectory = $false
$savedShortcut = $false
$createdPanelShortcut = $false

try {
    Assert-RequestsIdle
    New-Item -ItemType Directory -Path $installDir | Out-Null
    $createdDirectory = $true
    & $compiler /nologo /target:exe "/out:$binary" /reference:System.ServiceProcess.dll /reference:Microsoft.CSharp.dll (Join-Path $PSScriptRoot 'DiscordBridgeService.cs')
    if ($LASTEXITCODE -ne 0) { throw 'Falha ao compilar o servico Windows.' }
    Register-ScheduledTask -TaskName $task -TaskPath '\' -Action $preflight -Principal $taskPrincipal -Settings $taskSettings -Description 'Execucao sem login do processo Node com os acessos do usuario do bridge.' | Out-Null
    $installedTask = $true
    $start = Get-Date
    Start-ScheduledTask -TaskName $task -TaskPath '\'
    do {
        Start-Sleep -Milliseconds 500
        $info = Get-ScheduledTaskInfo -TaskName $task -TaskPath '\'
        $taskState = (Get-ScheduledTask -TaskName $task -TaskPath '\').State
    } while (($taskState -in 'Running','Queued' -or $info.LastRunTime -lt $start.AddSeconds(-1)) -and (Get-Date) -lt $start.AddSeconds(45))
    if ($info.LastTaskResult -ne 0 -or $taskState -ne 'Ready' -or $info.LastRunTime -lt $start.AddSeconds(-1)) {
        throw "O teste da conta sem login falhou (resultado $($info.LastTaskResult)). O vigia anterior continua ativo."
    }
    Write-Output 'Conta sem login: tokens, Local scripts, banco e rede validados.'
    Set-ScheduledTask -TaskName $task -TaskPath '\' -Action $taskAction | Out-Null
    New-Service -Name $service -DisplayName 'OpenBot Discord Bridge' -BinaryPathName "`"$binary`"" -StartupType Manual -DependsOn 'Schedule' -Description 'Inicia e monitora o processo unico do bridge Discord para OpenBot.' | Out-Null
    $installedService = $true
    Invoke-ServiceCommand failure $service reset= 86400 actions= restart/5000/restart/15000/restart/60000
    Invoke-ServiceCommand failureflag $service 1

    $sddl = ((& $sc sdshow $service) | Where-Object { $_ -match '^D:' } | Select-Object -First 1).Trim()
    $descriptor = [Security.AccessControl.RawSecurityDescriptor]::new($sddl)
    # Read status, enumerate dependencies, start, stop and interrogate this service only.
    $access = [Security.AccessControl.CommonAce]::new('None', 'AccessAllowed', 188, $identity.User, $false, $null)
    $descriptor.DiscretionaryAcl.InsertAce($descriptor.DiscretionaryAcl.Count, $access)
    Invoke-ServiceCommand sdset $service ($descriptor.GetSddlForm([Security.AccessControl.AccessControlSections]::All))

    Assert-RequestsIdle
    $watchdogs = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe' OR Name='pwsh.exe'" | Where-Object {
        $_.ProcessId -ne $PID -and $_.CommandLine -match ('(?i)\s-File\s+"?' + [regex]::Escape($watchdogScript) + '(?:"|\s|$)')
    })
    $bridges = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object {
        $_.ParentProcessId -in $watchdogs.ProcessId -and $_.CommandLine -match '(?i)src[\\/]cli\.js"?\s+start(?:\s|$)'
    })
    $lockPath = Join-Path $dataDir 'bridge.lock'
    if (Test-Path -LiteralPath $lockPath) {
        $lockedPid = [int](Get-Content -LiteralPath $lockPath)
        $lockedProcess = Get-Process -Id $lockedPid -ErrorAction SilentlyContinue
        if ($lockedProcess -and -not $lockedProcess.HasExited -and $lockedPid -notin $bridges.ProcessId) {
            $orphan = Get-CimInstance Win32_Process -Filter "ProcessId=$lockedPid"
            $orphanOwner = Invoke-CimMethod -InputObject $orphan -MethodName GetOwnerSid
            if ($LegacyBridgePid -ne $lockedPid -or $orphan.ExecutablePath -ne $node -or
                $orphan.CommandLine -notmatch '(?i)src[\\/]cli\.js"?\s+start(?:\s|$)' -or $orphanOwner.Sid -ne $identity.User.Value) {
                throw 'Existe um processo com o lock do bridge fora do vigia identificado. A migracao foi interrompida.'
            }
            $bridges += $orphan
        }
    }
    if (Test-Path -LiteralPath $shortcut) {
        $shell = New-Object -ComObject WScript.Shell
        if ($shell.CreateShortcut($shortcut).Arguments -notlike "*$watchdogScript*") { throw 'O atalho existente aponta para outra implantacao.' }
        Move-Item -LiteralPath $shortcut -Destination $backup
        $savedShortcut = $true
    }
    foreach ($old in @($watchdogs) + @($bridges)) {
        Stop-LegacyProcess $old
    }

    $start = Get-Date
    Start-Service -Name $service
    $health = Wait-BridgeReady -After $start
    $health | Format-List
    if ($TestRecovery) {
        Assert-RequestsIdle
        $start = Get-Date
        Stop-ScheduledTask -TaskName $task -TaskPath '\'
        $recovered = Wait-BridgeReady -After $start
        if ($recovered.ProcessId -eq $health.ProcessId) { throw 'O processo Node nao mudou no teste de recuperacao.' }
        Write-Output 'Recuperacao apos interrupcao do processo confirmada.'
        $recovered | Format-List
    }
    Set-Service -Name $service -StartupType Automatic
    if (-not (Test-Path -LiteralPath $panelScript -PathType Leaf)) { throw "Script do painel ausente: $panelScript" }
    $panelLink = (New-Object -ComObject WScript.Shell).CreateShortcut($panelShortcut)
    $panelLink.TargetPath = 'powershell.exe'
    $panelLink.Arguments = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$panelScript`" -Login"
    $panelLink.WorkingDirectory = $root
    $panelLink.WindowStyle = 7
    $panelLink.Description = 'Abre o painel local do bridge Discord no login, sem iniciar outro processo.'
    $panelLink.Save()
    $createdPanelShortcut = $true
    Write-Output "Painel no login: $panelShortcut"
    Get-CimInstance Win32_Service -Filter "Name='$service'" | Select-Object Name, State, StartMode, StartName | Format-List
    Invoke-ServiceCommand qfailure $service
    Invoke-ServiceCommand qc $service
    Write-Output 'Instalacao e validacao concluidas.'
} catch {
    if ($installedService) {
        Set-Service -Name $service -StartupType Disabled -ErrorAction SilentlyContinue
        Stop-Service -Name $service -ErrorAction SilentlyContinue
    }
    if ($installedTask) {
        Stop-ScheduledTask -TaskName $task -TaskPath '\' -ErrorAction SilentlyContinue
        Unregister-ScheduledTask -TaskName $task -TaskPath '\' -Confirm:$false
    }
    if ($installedService) { Invoke-ServiceCommand delete $service }
    if ($savedShortcut) { Move-Item -LiteralPath $backup -Destination $shortcut }
    if ($createdPanelShortcut -and (Test-Path -LiteralPath $panelShortcut)) { Remove-Item -LiteralPath $panelShortcut }
    if ($createdDirectory -and (Test-Path -LiteralPath $binary)) { Remove-Item -LiteralPath $binary -ErrorAction SilentlyContinue }
    if ($createdDirectory -and -not (Get-ChildItem -LiteralPath $installDir -Force)) { Remove-Item -LiteralPath $installDir }
    throw
}
