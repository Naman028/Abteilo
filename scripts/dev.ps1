<#
.SYNOPSIS
    Starts the local Abteilo development stack on Windows with one command.

.DESCRIPTION
    1. Starts PostgreSQL in WSL and keeps WSL awake while the stack runs.
    2. Starts Ollama if it is not already serving, and checks the required models.
    3. Applies database migrations (a no-op when already at head).
    4. Starts the API (uvicorn --reload, :8000) and the web app (Vite, :5173) in this terminal.
    5. Opens the browser. Press Enter (or Ctrl+C) here to stop everything this script started.

    Configuration comes from ../.env, exactly as for a manual start. PostgreSQL and Ollama are left
    running when you stop; only the API, the web app and the WSL keep-alive are stopped.

.EXAMPLE
    .\scripts\dev.ps1
    .\scripts\dev.ps1 -Seed          # first run on an empty database: create the BINA demo company
    .\scripts\dev.ps1 -ResetDemoPassword   # sign-in fails: set all demo accounts to ABTEILO_DEMO_PASSWORD
    .\scripts\dev.ps1 -NoBrowser -WslDistro Ubuntu-24.04
#>
param(
    [string]$WslDistro = "Ubuntu",
    [switch]$Seed,
    [switch]$ResetDemoPassword,
    [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"
$Root     = Split-Path -Parent $PSScriptRoot
$Backend  = Join-Path $Root "backend"
$Frontend = Join-Path $Root "frontend"
$Python   = Join-Path $Backend ".venv\Scripts\python.exe"
$Models   = @("qwen2.5:7b", "bge-m3")

function Step($text) { Write-Host "==> $text" -ForegroundColor Cyan }
function Ok($text)   { Write-Host "    $text" -ForegroundColor Green }
function Fail($text) { Write-Host "    $text" -ForegroundColor Red; exit 1 }

function Wait-Http($url, $seconds) {
    $deadline = (Get-Date).AddSeconds($seconds)
    while ((Get-Date) -lt $deadline) {
        try {
            $r = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 3
            if ($r.StatusCode -eq 200) { return $true }
        } catch { }
        Start-Sleep -Milliseconds 500
    }
    return $false
}

function Stop-Tree($proc) {
    if ($proc -and -not $proc.HasExited) { & taskkill.exe /T /F /PID $proc.Id 2>$null | Out-Null }
}

# --- prerequisites -------------------------------------------------------------------------------
Step "Checking prerequisites"
if (-not (Test-Path (Join-Path $Root ".env"))) { Fail "Missing .env. Copy .env.example to .env and fill in the database URLs." }
if (-not (Test-Path $Python)) {
    Fail "Missing backend venv. Run: cd backend; python -m venv .venv; .venv\Scripts\pip install -e "".[dev]"""
}
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { Fail "npm not found. Install Node.js LTS." }
if (-not (Test-Path (Join-Path $Frontend "node_modules"))) {
    Step "Installing frontend dependencies (first run)"
    Push-Location $Frontend
    try { & npm install; if ($LASTEXITCODE -ne 0) { Fail "npm install failed." } } finally { Pop-Location }
}
Ok "ok"

$started = @()
try {
    # --- PostgreSQL in WSL ------------------------------------------------------------------------
    Step "Starting PostgreSQL in WSL ($WslDistro)"
    & wsl.exe -d $WslDistro -u root -- service postgresql start | Out-Null
    if ($LASTEXITCODE -ne 0) { Fail "Could not start PostgreSQL in WSL distro '$WslDistro'." }
    # WSL shuts down when idle, which takes PostgreSQL with it; hold it open while the stack runs.
    $keepAlive = Start-Process wsl.exe -ArgumentList "-d", $WslDistro, "--", "sleep", "infinity" `
                                       -WindowStyle Hidden -PassThru
    $started += $keepAlive
    Ok "running (WSL kept awake)"

    # --- backup, before migrations can change the schema ------------------------------------------
    # Daily: at most one encrypted backup a day, the newest 14 kept, the newest restore-verified weekly. When a
    # migration is waiting, always a fresh one first. Backups live on Windows, outside the WSL disk image, so
    # losing WSL does not lose them; the passphrase stays in WSL (plus your password manager), never next to
    # the backups. A failure warns but does not stop development.
    function ConvertTo-WslPath($path) { "/mnt/" + $path.Substring(0, 1).ToLower() + ($path.Substring(2) -replace '\\', '/') }
    $backupDir = Join-Path $env:USERPROFILE "AbteiloBackups"
    New-Item -ItemType Directory -Force $backupDir | Out-Null
    Push-Location $Backend
    try { $current = (& $Python -m alembic current 2>$null) -join " " } finally { Pop-Location }
    $mode = if ($current -match "\(head\)") { "daily" } else { "pre-migration" }
    Step $(if ($mode -eq "pre-migration") { "Backup before the waiting migration" } else { "Daily backup" })
    $backupEnv = @("env", "ABTEILO_BACKUP_PASSPHRASE_FILE=/var/lib/postgresql/.abteilo-backup-pass",
                   "ABTEILO_BACKUP_DIR=$(ConvertTo-WslPath $backupDir)", "bash", "$(ConvertTo-WslPath $Root)/scripts/backup.sh")
    & wsl.exe -d $WslDistro -u postgres -- @backupEnv $mode
    if ($LASTEXITCODE -ne 0) { Write-Host "    Backup failed (see above); continuing without one." -ForegroundColor Yellow }
    else { Ok "done ($backupDir)" }

    # --- Ollama -----------------------------------------------------------------------------------
    Step "Checking Ollama"
    if (-not (Wait-Http "http://127.0.0.1:11434/api/tags" 1)) {
        $ollama = Get-Command ollama -ErrorAction SilentlyContinue
        if (-not $ollama) { Fail "Ollama is not installed or not on PATH (https://ollama.com)." }
        Start-Process $ollama.Source -ArgumentList "serve" -WindowStyle Hidden | Out-Null
        if (-not (Wait-Http "http://127.0.0.1:11434/api/tags" 30)) { Fail "Ollama did not start." }
    }
    $installed = (Invoke-RestMethod "http://127.0.0.1:11434/api/tags").models | ForEach-Object { $_.name }
    foreach ($m in $Models) {
        if (-not ($installed | Where-Object { $_ -eq $m -or $_ -eq "$m`:latest" })) {
            Write-Host "    Model $m is missing; the assistant will not work until you run: ollama pull $m" -ForegroundColor Yellow
        }
    }
    Ok "serving"

    # --- vLLM (optional): started only when .env sets ABTEILO_VLLM_URL, stopped again on exit -------
    # It keeps its model in GPU memory the whole time it runs, so it lives exactly as long as this stack.
    $vllmLine = Select-String -Path (Join-Path $Root ".env") -Pattern '^ABTEILO_VLLM_URL=(\S+)' | Select-Object -First 1
    if ($vllmLine) {
        $vllmUrl = $vllmLine.Matches[0].Groups[1].Value.TrimEnd('/')
        $modelLine = Select-String -Path (Join-Path $Root ".env") -Pattern '^ABTEILO_VLLM_MODEL=(\S+)' | Select-Object -First 1
        $vllmModel = if ($modelLine) { $modelLine.Matches[0].Groups[1].Value } else { "Qwen/Qwen2.5-3B-Instruct-AWQ" }
        # Served under its own short name (e.g. qwen2.5-7b-instruct-awq): a console profile naming a model this
        # server is not running then fails clearly (MODEL_NOT_INSTALLED) instead of being answered by another.
        $servedName = ($vllmModel -split '/')[-1].ToLower()
        Step "Starting vLLM ($servedName); the first start downloads the model"
        if (Wait-Http "$vllmUrl/models" 1) { Ok "already running" }
        else {
            & wsl.exe -d $WslDistro -- bash -lc "test -x ~/vllm-env/bin/vllm"
            if ($LASTEXITCODE -ne 0) { Fail "vLLM is not installed in WSL. Run in WSL: python3 -m venv ~/vllm-env; ~/vllm-env/bin/pip install vllm==0.34.0" }
            # Ollama keeps models in GPU memory for 5 minutes after use: free it so vLLM can claim its share.
            # Ollama reloads them when needed, into what is left (or on the CPU).
            foreach ($m in (Invoke-RestMethod "http://127.0.0.1:11434/api/ps").models) { & ollama stop $m.name 2>$null | Out-Null }
            # Memory tuning per model (an 8 GB laptop GPU fits 7B only with a fixed, smaller conversation cache).
            $argsLine = Select-String -Path (Join-Path $Root ".env") -Pattern '^ABTEILO_VLLM_ARGS=(.+)$' | Select-Object -First 1
            $tuning = if ($argsLine) { $argsLine.Matches[0].Groups[1].Value } else { "--gpu-memory-utilization 0.85 --max-model-len 8192 --enforce-eager" }
            $serve = "~/vllm-env/bin/vllm serve $vllmModel --served-model-name $servedName --port $(([uri]$vllmUrl).Port) $tuning"
            $vllm = Start-Process wsl.exe -WindowStyle Hidden -PassThru -ArgumentList "-d", $WslDistro, "--", "bash", "-lc", "`"$serve`""
            $started += $vllm
            $vllmStarted = $true
            $deadline = (Get-Date).AddMinutes(10)
            while (-not (Wait-Http "$vllmUrl/models" 2) -and -not $vllm.HasExited -and (Get-Date) -lt $deadline) { }
            if (Wait-Http "$vllmUrl/models" 1) { Ok "serving model '$servedName'" }
            else {
                # Never blocks the app: Ollama keeps answering through the model fallback chain.
                Write-Host "    vLLM did not start (GPU memory, or the model is still downloading). Abteilo starts without it;" -ForegroundColor Yellow
                Write-Host "    answers fall back to the local Ollama model." -ForegroundColor Yellow
            }
        }
    }

    # --- database migrations (and optional demo seed) ---------------------------------------------
    Push-Location $Backend
    try {
        Step "Applying database migrations"
        & $Python -m alembic upgrade head
        if ($LASTEXITCODE -ne 0) { Fail "Migrations failed (is the database reachable with the URLs in .env?)." }
        if ($Seed) {
            Step "Seeding the demo company"
            & $Python -m abteilo.seed
        }
        if ($ResetDemoPassword) {
            Step "Setting every demo account's password to ABTEILO_DEMO_PASSWORD from .env"
            & $Python -m abteilo.reset_password --demo
            if ($LASTEXITCODE -ne 0) { Fail "Password reset failed." }
        }
    } finally { Pop-Location }

    # --- background worker: search indexing, knowledge graph, chat retention (stopped on exit) ------------
    $worker = Start-Process $Python -WorkingDirectory $Backend -NoNewWindow -PassThru -ArgumentList "-m", "abteilo.worker"
    $started += $worker
    Step "Background worker started (indexing, knowledge graph, retention)"

    # --- backup runner: acts on the owner console's backup settings and "Back up now" while the stack runs --
    $runner = Start-Process wsl.exe -WindowStyle Hidden -PassThru -ArgumentList (@("-d", $WslDistro, "-u", "postgres", "--") + $backupEnv + "watch")
    $started += $runner
    Step "Backup runner started (every 30 s: Back up now requests and the daily schedule)"

    # --- API and web app (both log into this terminal, e.g. the VS Code terminal) ------------------
    Step "Starting the API on http://127.0.0.1:8000"
    $api = Start-Process $Python -WorkingDirectory $Backend -NoNewWindow -PassThru `
        -ArgumentList "-m", "uvicorn", "abteilo.main:app", "--reload", "--host", "127.0.0.1", "--port", "8000"
    $started += $api
    if (-not (Wait-Http "http://127.0.0.1:8000/readyz" 60)) { Fail "The API did not become ready; see its log above." }
    Ok "ready"

    Step "Starting the web app on http://localhost:5173"
    $web = Start-Process cmd.exe -WorkingDirectory $Frontend -NoNewWindow -PassThru -ArgumentList "/c", "npm run dev"
    $started += $web
    if (-not (Wait-Http "http://localhost:5173" 60)) { Fail "The web app did not start; see its log above." }
    Ok "ready"

    if (-not $NoBrowser) { Start-Process "http://localhost:5173" }

    Write-Host ""
    Write-Host "Abteilo is running:  http://localhost:5173" -ForegroundColor Green
    Write-Host "Demo sign-in (BINA GmbH). Password: the ABTEILO_DEMO_PASSWORD value in .env" -ForegroundColor Green
    Write-Host "  owner@bina.example          Owner (company console, all departments)"
    Write-Host "  lena.weber@bina.example     Engineering Lead"
    Write-Host "  jonas.becker@bina.example   Mechanical Engineer"
    Write-Host "  sara.koch@bina.example      Finance Analyst"
    Write-Host "  mila.hoffmann@bina.example  HR Specialist"
    Write-Host "  tim.schulz@bina.example     IT Administrator"
    Write-Host "  eva.richter@bina.example    Security Officer"
    Write-Host ""
    Write-Host "Sign-in rejected? Stop, then run: .\run-dev.cmd -ResetDemoPassword"
    Write-Host ""
    Write-Host "Keep this terminal open while you use the app. API and web logs follow below. Press Enter (or Ctrl+C) to stop the API, the web app and the WSL keep-alive."
    [void](Read-Host)
}
finally {
    Step "Stopping"
    foreach ($p in $started) { Stop-Tree $p }
    # Stopping the wsl.exe client does not stop the Linux process; end it so the GPU memory is freed.
    if ($vllmStarted) { & wsl.exe -d $WslDistro -- pkill -f "vllm serve" }
    & wsl.exe -d $WslDistro -u root -- pkill -f "backup.sh watch"
    Ok "API, web app and vLLM stopped. PostgreSQL and Ollama are left running (Ollama unloads idle models itself)."
}
