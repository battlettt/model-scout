$ErrorActionPreference = "Continue"

$ProjectDir = "C:\Users\mslow\Projects\model-scout"
$NodeExe = "C:\Program Files\nodejs\node.exe"
$Log = Join-Path $ProjectDir "refresh-r7.log"
$LockFile = Join-Path $ProjectDir "refresh-r7.lock"
$WebDest = "C:\Users\mslow\Services\web-boards\model-scout"
# A sparse checkout of the portfolio repository, used only by this task. It holds the public copy.
$PublicRepo = "C:\Users\mslow\Services\portfolio-publish"

$env:GCM_INTERACTIVE = "never"
$env:GIT_TERMINAL_PROMPT = "0"
$env:Path = "C:\Program Files\nodejs;C:\Program Files\Git\cmd;" + $env:Path

function Write-Log([string]$Message) {
    $line = "$(Get-Date -Format 'yyyy-MM-ddTHH:mm:ssK') $Message"
    Add-Content -Path $Log -Value $line -Encoding UTF8
}

function Restore-CatalogFiles() {
    Write-Log "Rolling back catalog.json and index.html after failure..."
    & git checkout -- catalog.json index.html 2>&1 | ForEach-Object { $_.ToString() } | Add-Content -Path $Log -Encoding UTF8
}

function Invoke-Step([string]$Name, [string]$Exe, [string[]]$StepArgs, [bool]$Fatal = $true, [bool]$RollbackOnFail = $false) {
    Write-Log "STEP: $Name"
    $output = & $Exe @StepArgs 2>&1 | ForEach-Object { $_.ToString() }
    if ($output) { $output | Add-Content -Path $Log -Encoding UTF8 }
    $code = $LASTEXITCODE
    if ($code -ne 0) {
        if ($RollbackOnFail) { Restore-CatalogFiles }
        if ($Fatal) {
            Write-Log "FAIL: $Name (exit $code)"
            if (Test-Path $LockFile) { Remove-Item -Path $LockFile -Force -ErrorAction SilentlyContinue }
            exit $code
        } else {
            Write-Log "WARN: $Name failed (exit $code); continuing"
        }
    }
    return @{ Code = $code; Output = ($output -join "`n") }
}

# Copy the committed site into the public page. Runs every time, and pushes only when a file differs,
# so a push that failed once is retried on the next run.
function Publish-Public() {
    if (Test-Path (Join-Path $PublicRepo ".git")) {
        Invoke-Step "public: pull" "git" @("-C", $PublicRepo, "pull", "--rebase", "origin", "main") $true | Out-Null
        Invoke-Step "public: copy site" $NodeExe @("tools\publish_site.mjs", (Join-Path $PublicRepo "model-scout")) $true | Out-Null
        if (git -C $PublicRepo status --porcelain -- model-scout) {
            & git -C $PublicRepo add -- model-scout
            Invoke-Step "public: commit" "git" @(
                "-C", $PublicRepo,
                "-c", "user.name=battlettt",
                "-c", "user.email=99453095+battlettt@users.noreply.github.com",
                "commit", "-m", "Refresh Model Scout data"
            ) $true | Out-Null
            Invoke-Step "public: push" "git" @("-C", $PublicRepo, "push", "origin", "main") $true | Out-Null
        }
    } else {
        Write-Log "WARN: $PublicRepo is missing; the public page was not updated."
    }
}

Set-Location $ProjectDir

# Overlap lock (ignore locks older than 20 minutes as stale)
if (Test-Path $LockFile) {
    $ageMin = ((Get-Date) - (Get-Item $LockFile).LastWriteTime).TotalMinutes
    if ($ageMin -lt 20) {
        Write-Log "SKIP: another refresh holds $LockFile ($([math]::Round($ageMin, 1)) min old)."
        exit 0
    }
    Remove-Item -Path $LockFile -Force -ErrorAction SilentlyContinue
}
Set-Content -Path $LockFile -Value $PID -Encoding UTF8

try {
    Write-Log "--- model-scout refresh start ---"

    # Keep log bounded (last 1500 lines)
    if ((Test-Path $Log) -and ((Get-Content $Log -ErrorAction SilentlyContinue | Measure-Object -Line).Lines -gt 2000)) {
        Get-Content $Log -Tail 1500 | Set-Content -Path $Log -Encoding UTF8
    }

    # Refuse to run unattended git sync if non-catalog tracked files are dirty
    $dirtyOther = @(git status --porcelain | Where-Object {
        $_ -and ($_ -notmatch '^\s*[MADRCU\?]{1,2}\s+(catalog\.json|index\.html)$')
    })
    $treeCleanForPush = ($dirtyOther.Count -eq 0)
    if (-not $treeCleanForPush) {
        Write-Log "WARN: non-catalog files dirty in working tree ($($dirtyOther -join '; ')); will skip git pull/commit/push to avoid publishing mismatched assets."
    } else {
        $anyDirty = git status --porcelain
        if (-not $anyDirty) {
            Invoke-Step "git pull --rebase" "git" @("pull", "--rebase", "origin", "main") $false | Out-Null
        }
    }

    # 1. Multi-source refresh (OpenRouter + ZDR + endpoints + Hugging Face Hub + models.dev)
    $scoutRes = Invoke-Step "scout_refresh.mjs" $NodeExe @("tools\scout_refresh.mjs") $true $true
    $meaningful = ($scoutRes.Output -match 'SCOUT_MEANINGFUL_CHANGE=true')

    # 2. Verify syntax and full test suites before publishing anywhere
    Invoke-Step "node --check app.js" $NodeExe @("--check", "app.js") $true $true | Out-Null
    Invoke-Step "node --check tools/scout_refresh.mjs" $NodeExe @("--check", "tools\scout_refresh.mjs") $true $true | Out-Null
    Invoke-Step "tests/run_tests.js" $NodeExe @("tests\run_tests.js") $true $true | Out-Null
    Invoke-Step "tests/cli_mcp_tests.mjs" $NodeExe @("tests\cli_mcp_tests.mjs") $true $true | Out-Null

    # 3. Always publish fresh snapshot to local R7 web-boards (:8780/model-scout/)
    Invoke-Step "publish to web-boards" $NodeExe @("tools\publish_site.mjs", $WebDest) $true $true | Out-Null
    Write-Log "Published web app -> $WebDest (meaningful=$meaningful)"

    # 4. Commit and push to GitHub Pages only when meaningful data or date changed and tree is clean
    if (-not $treeCleanForPush) {
        Write-Log "Skipping git commit/push because non-catalog files are dirty."
        exit 1
    }
    if (-not $meaningful) {
        # Revert timestamp-only churn so the repo stays clean between meaningful changes
        Restore-CatalogFiles
        Write-Log "No meaningful catalog changes since last commit; local R7 web-board updated, skipped noisy git commit."
        Publish-Public
        Write-Log "--- model-scout refresh done ---"
        exit 0
    }

    $changed = git status --porcelain catalog.json index.html
    if ($changed) {
        $stamp = Get-Date -Format "yyyy-MM-dd"
        git add catalog.json index.html
        Invoke-Step "git commit" "git" @(
            "-c", "user.name=battlettt",
            "-c", "user.email=99453095+battlettt@users.noreply.github.com",
            "commit", "-m", "Refresh catalog from OpenRouter, Hugging Face, and models.dev ($stamp)"
        ) $true | Out-Null
        Invoke-Step "git push origin main" "git" @("push", "origin", "main") $true | Out-Null
    }

    Publish-Public

    Write-Log "--- model-scout refresh done ---"
    exit 0
} finally {
    if (Test-Path $LockFile) { Remove-Item -Path $LockFile -Force -ErrorAction SilentlyContinue }
}
