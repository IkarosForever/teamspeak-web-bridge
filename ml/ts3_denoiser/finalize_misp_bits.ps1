param(
    [int]$PollSeconds = 30
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$items = @(
    @{ Name = 'TS3-MISP-Dev-CSOBx3'; Path = 'D:\data\public\MISP-Meeting\dev\archives\dev-CSOBx3.zip' },
    @{ Name = 'TS3-MISP-Dev-F8N'; Path = 'D:\data\public\MISP-Meeting\dev\archives\dev-F8N.zip' },
    @{ Name = 'TS3-MISP-Dev-Transcription'; Path = 'D:\data\public\MISP-Meeting\dev\archives\dev-Transcription.zip' },
    @{ Name = 'TS3-MISP-Meeting-Summary'; Path = 'D:\data\public\MISP-Meeting\meeting_summary.json' }
)

Write-Output "[$(Get-Date -Format o)] MISP BITS finalizer started"
while ($true) {
    $mainStatusPath = 'D:\data\public\MISP-Meeting\misp_bundle_status.json'
    if (Test-Path -LiteralPath $mainStatusPath) {
        $mainStatus = Get-Content -Raw $mainStatusPath | ConvertFrom-Json
        if ($mainStatus.phase -in @(
            'dev-CSOBx3.zip',
            'dev-F8N.zip',
            'dev-Transcription.zip',
            'meeting_summary.json'
        )) {
            Write-Output "[$(Get-Date -Format o)] Main downloader reached companion files; cancelling duplicate BITS jobs"
            foreach ($item in $items) {
                $job = Get-BitsTransfer -Name $item.Name -ErrorAction SilentlyContinue
                if ($job) {
                    Remove-BitsTransfer -BitsJob $job
                }
            }
            exit 0
        }
    }

    foreach ($item in $items) {
        $job = Get-BitsTransfer -Name $item.Name -ErrorAction SilentlyContinue
        if (-not $job) {
            continue
        }
        if ($job.JobState -eq 'Transferred') {
            Write-Output "[$(Get-Date -Format o)] Completing $($item.Name)"
            Complete-BitsTransfer -BitsJob $job
        }
        elseif ($job.JobState -eq 'TransientError') {
            Write-Output "[$(Get-Date -Format o)] Resuming $($item.Name): $($job.ErrorDescription)"
            Resume-BitsTransfer -BitsJob $job -Asynchronous | Out-Null
        }
        elseif ($job.JobState -eq 'Error') {
            Write-Output "[$(Get-Date -Format o)] Removing failed BITS job $($item.Name); Python will retry"
            Remove-BitsTransfer -BitsJob $job
        }
    }

    $active = @($items | Where-Object {
        Get-BitsTransfer -Name $_.Name -ErrorAction SilentlyContinue
    })
    $missing = @($items | Where-Object {
        -not (Test-Path -LiteralPath $_.Path)
    })
    if ($active.Count -eq 0) {
        break
    }
    Start-Sleep -Seconds $PollSeconds
}

$python = (& py -c "import sys; print(sys.executable)").Trim()
$script = 'C:\Users\10038\Desktop\Teamspeak\ml\ts3_denoiser\download_misp_bundle.py'
$status = 'D:\data\public\MISP-Meeting\misp_companion_status.json'
Write-Output "[$(Get-Date -Format o)] Verifying and extracting MISP development bundle"
& $python $script --skip-csobx3 --skip-f8n --status-path $status
if ($LASTEXITCODE -ne 0) {
    throw "MISP companion verification failed with exit code $LASTEXITCODE"
}
Write-Output "[$(Get-Date -Format o)] MISP development bundle complete"
