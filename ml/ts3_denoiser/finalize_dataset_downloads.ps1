param(
    [int]$PollSeconds = 60
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$datasets = @(
    @{
        Name = 'TS3-MISC-Dataset'
        Archive = 'D:\data\public\MISC\MISC_Public_Release.zip'
        Destination = 'D:\data\public\MISC\extracted'
        Kind = 'zip'
    },
    @{
        Name = 'TS3-MSU-Typing'
        Archive = 'D:\data\public\MSU-Typing\MSUTypingDatabase.tar.gz'
        Destination = 'D:\data\public\MSU-Typing\extracted'
        Kind = 'targz'
    },
    @{
        Name = 'TS3-ETH-Acoustic-Event'
        Archive = 'D:\data\public\ETH-Acoustic-Event\ae_dataset.zip'
        Destination = 'D:\data\public\ETH-Acoustic-Event\extracted'
        Kind = 'zip'
    },
    @{
        Name = 'TS3-DCASE2013-Stereo'
        Archive = 'D:\data\public\DCASE2013\singlesounds_stereo.zip'
        Destination = 'D:\data\public\DCASE2013\stereo'
        Kind = 'zip'
    }
)

function Complete-AvailableBitsJobs {
    foreach ($dataset in $datasets) {
        $job = Get-BitsTransfer -Name $dataset.Name -ErrorAction SilentlyContinue
        if (-not $job) {
            continue
        }
        if ($job.JobState -eq 'TransientError') {
            Write-Output "[$(Get-Date -Format o)] Resuming $($dataset.Name): $($job.ErrorDescription)"
            Resume-BitsTransfer -BitsJob $job -Asynchronous | Out-Null
        }
        elseif ($job.JobState -eq 'Transferred') {
            Write-Output "[$(Get-Date -Format o)] Completing $($dataset.Name)"
            Complete-BitsTransfer -BitsJob $job
        }
        elseif ($job.JobState -eq 'Error') {
            Write-Output "[$(Get-Date -Format o)] Permanent BITS error for $($dataset.Name): $($job.ErrorDescription)"
        }
    }
}

function Test-TrainingActive {
    $process = Get-CimInstance Win32_Process | Where-Object {
        $_.CommandLine -match 'run_training_pipeline\.py|train\.py'
    } | Select-Object -First 1
    return $null -ne $process
}

function Expand-Dataset($dataset) {
    $archive = [System.IO.Path]::GetFullPath($dataset.Archive)
    $destination = [System.IO.Path]::GetFullPath($dataset.Destination)
    $marker = Join-Path $destination '.extract-complete'
    if (Test-Path -LiteralPath $marker) {
        return
    }
    if (-not (Test-Path -LiteralPath $archive)) {
        return
    }

    New-Item -ItemType Directory -Force -Path $destination | Out-Null
    Write-Output "[$(Get-Date -Format o)] Extracting $archive to $destination"
    if ($dataset.Kind -eq 'zip') {
        Expand-Archive -LiteralPath $archive -DestinationPath $destination -Force
    }
    elseif ($dataset.Kind -eq 'targz') {
        & tar.exe -xf $archive -C $destination
        if ($LASTEXITCODE -ne 0) {
            throw "tar.exe failed with exit code $LASTEXITCODE for $archive"
        }
    }
    else {
        throw "Unknown archive kind: $($dataset.Kind)"
    }
    New-Item -ItemType File -Force -Path $marker | Out-Null
    Write-Output "[$(Get-Date -Format o)] Extraction complete: $destination"
}

Write-Output "[$(Get-Date -Format o)] Dataset finalizer started"
while ($true) {
    Complete-AvailableBitsJobs

    if (Test-TrainingActive) {
        Write-Output "[$(Get-Date -Format o)] Waiting for active training before extraction"
        Start-Sleep -Seconds $PollSeconds
        continue
    }

    foreach ($dataset in $datasets) {
        Expand-Dataset $dataset
    }
    $unfinished = @($datasets | Where-Object {
        -not (Test-Path -LiteralPath (Join-Path $_.Destination '.extract-complete'))
    })
    if ($unfinished.Count -eq 0) {
        Write-Output "[$(Get-Date -Format o)] All queued datasets downloaded and extracted"
        break
    }
    Start-Sleep -Seconds $PollSeconds
}
