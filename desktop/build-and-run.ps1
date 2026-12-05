# Build and run Verbweaver Desktop in development mode

Write-Host "Building Verbweaver Desktop..." -ForegroundColor Green

# Navigate to project root
$projectRoot = Split-Path -Parent $PSScriptRoot
Set-Location $projectRoot

# Control whether to stop the frontend dev server on exit (default: stop)
$keepFrontend = $false
if ($env:KEEP_FRONTEND) {
    $val = $env:KEEP_FRONTEND.ToString().ToLower()
    if ($val -in @('1','true','yes')) { $keepFrontend = $true }
}

# Detect running dev processes (vite/electron-vite) to avoid file locks during installs
$devProcs = @()
try {
    $devProcs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -and ($_.CommandLine -match 'vite' -or $_.CommandLine -match 'electron-vite') }
} catch {}
$devRunning = ($devProcs.Count -gt 0)

# Bootstrap Node dependencies (root and all workspaces) up-front (avoids conflicts with running dev servers)
if ($devRunning -and -not ($env:FORCE_INSTALL -and ($env:FORCE_INSTALL.ToString().ToLower() -in @('1','true','yes')))) {
    Write-Host "`nDetected running dev processes. Skipping npm install to avoid file locks. Set FORCE_INSTALL=true to override." -ForegroundColor Yellow
} else {
    Write-Host "`nInstalling Node dependencies..." -ForegroundColor Yellow
    # Ensure devDependencies are installed regardless of external NODE_ENV
    $oldNodeEnv = $env:NODE_ENV
    $env:NODE_ENV = ""
    if (Test-Path (Join-Path $projectRoot 'package-lock.json')) {
        npm ci --include=dev
    } else {
        npm install --include=dev
    }
    $env:NODE_ENV = $oldNodeEnv
    if ($LASTEXITCODE -ne 0) {
        Write-Host "Failed to install Node dependencies" -ForegroundColor Red
        exit 1
    }
}

# Backend virtual environment (same location desktop/src/main.ts looks in).
# Pinned backend deps (pydantic-core via PyO3) don't build on Python > 3.13; CI uses 3.11.
# Set PYTHON to choose the interpreter, or REINSTALL_BACKEND=true to re-run pip install.
Write-Host "`nChecking backend setup..." -ForegroundColor Yellow
$venvPath = Join-Path $projectRoot ".venv"
$venvPythonPath = Join-Path $venvPath "Scripts\python.exe"
$requirementsPath = Join-Path $projectRoot "backend\requirements.txt"
# Stamp written only after a successful install, so a half-built venv is never treated as ready
$depsStamp = Join-Path $venvPath ".verbweaver-deps-installed"

# Returns e.g. 313 for Python 3.13, or $null if the interpreter can't be run
function Get-PythonVersion([string]$exe, [string[]]$pyArgs = @()) {
    try {
        $out = & $exe @pyArgs -c "import sys; print(sys.version_info[0] * 100 + sys.version_info[1])" 2>$null
        if ($LASTEXITCODE -eq 0 -and $out) { return [int]"$out".Trim() }
    } catch {}
    return $null
}

if (-not (Test-Path $venvPythonPath)) {
    $pyExe = $null
    $pyArgs = @()
    if ($env:PYTHON) {
        $pyExe = $env:PYTHON
    } else {
        # Prefer the Windows py launcher with a supported version, newest first
        if (Get-Command py -ErrorAction SilentlyContinue) {
            foreach ($v in @('3.13', '3.12', '3.11')) {
                if (Get-PythonVersion 'py' @("-$v")) { $pyExe = 'py'; $pyArgs = @("-$v"); break }
            }
        }
        if (-not $pyExe -and (Get-Command python -ErrorAction SilentlyContinue)) { $pyExe = 'python' }
    }
    if (-not $pyExe) {
        Write-Host "No Python interpreter found. Install Python 3.11-3.13 (e.g. 'winget install Python.Python.3.13') or set PYTHON=..." -ForegroundColor Red
        exit 1
    }
    Write-Host "Creating Python virtual environment at $venvPath with $pyExe $pyArgs..." -ForegroundColor Yellow
    & $pyExe @pyArgs -m venv $venvPath
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path $venvPythonPath)) {
        Write-Host "Failed to create the virtual environment with $pyExe $pyArgs" -ForegroundColor Red
        exit 1
    }
}

$venvVersion = Get-PythonVersion $venvPythonPath
if (-not $venvVersion -or $venvVersion -lt 311 -or $venvVersion -gt 313) {
    $shown = if ($venvVersion) { "Python $([math]::Floor($venvVersion / 100)).$($venvVersion % 100)" } else { "an unusable Python" }
    Write-Host "$venvPath uses $shown, but the pinned backend dependencies need Python 3.11-3.13." -ForegroundColor Red
    Write-Host "Install one (e.g. 'winget install Python.Python.3.13'), then: Remove-Item -Recurse -Force .venv; .\desktop\build-and-run.ps1" -ForegroundColor Red
    exit 1
}

$reinstallBackend = $env:REINSTALL_BACKEND -and ($env:REINSTALL_BACKEND.ToString().ToLower() -in @('1','true','yes'))
$depsStale = (-not (Test-Path $depsStamp)) -or ((Get-Item $requirementsPath).LastWriteTime -gt (Get-Item $depsStamp).LastWriteTime)
if ($reinstallBackend -or $depsStale) {
    Write-Host "Installing backend dependencies..." -ForegroundColor Yellow
    & $venvPythonPath -m pip install --upgrade pip
    if ($LASTEXITCODE -eq 0) { & $venvPythonPath -m pip install -r $requirementsPath }
    if ($LASTEXITCODE -ne 0) {
        Write-Host "Failed to install backend dependencies" -ForegroundColor Red
        exit 1
    }
    New-Item -ItemType File -Force -Path $depsStamp | Out-Null
} else {
    Write-Host "Backend environment found" -ForegroundColor Green
}

# Function to start a process in a new window
function Start-ProcessInNewWindow {
    param(
        [string]$Name,
        [string]$WorkingDirectory,
        [string]$Command,
        [string]$Arguments
    )
    
    $startInfo = New-Object System.Diagnostics.ProcessStartInfo
    $startInfo.FileName = "powershell.exe"
    # Ensure paths in arguments are correctly quoted for Set-Location
    $adjustedWorkingDirectory = $WorkingDirectory.Replace("'", "''")
    $startInfo.Arguments = "-NoExit -Command `"Set-Location '$adjustedWorkingDirectory'; Write-Host 'Starting $Name...' -ForegroundColor Green; & '$Command' $Arguments`""
    $startInfo.UseShellExecute = $true
    $startInfo.CreateNoWindow = $false
    
    try {
        $process = [System.Diagnostics.Process]::Start($startInfo)
        if ($process -eq $null) {
            Write-Host "Failed to start process '$Name'. Ensure PowerShell can open new windows." -ForegroundColor Red
        }
        return $process
    } catch {
        Write-Host "Error starting process '$Name': $_" -ForegroundColor Red
        return $null
    }
}

# Build shared module first
Write-Host "`nBuilding shared module..." -ForegroundColor Yellow
Set-Location $projectRoot
npm run build -w shared
if ($LASTEXITCODE -ne 0) {
    Write-Host "Failed to build shared module" -ForegroundColor Red
    exit 1
}

# Find electron-vite. npm usually hoists it to the root node_modules, so check there as well
# as desktop\node_modules. Don't `npm install` it here: that rewrites desktop/package.json and
# package-lock.json (e.g. turns the exact Electron pin into a ^ range).
$desktopPath = Join-Path $projectRoot "desktop"
$electronViteBin = @(
    (Join-Path $desktopPath "node_modules\.bin\electron-vite.cmd"),
    (Join-Path $projectRoot "node_modules\.bin\electron-vite.cmd")
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $electronViteBin) {
    Write-Host "electron-vite not found. Run 'npm ci' in $projectRoot (or rerun this script with FORCE_INSTALL=true)." -ForegroundColor Red
    exit 1
}
Set-Location $projectRoot

# Build frontend (needed for desktop renderer)
Write-Host "`nPreparing frontend..." -ForegroundColor Yellow
$frontendPath = Join-Path $projectRoot "frontend"
# Frontend dependencies come from the root install above. A second `npm ci -w frontend`
# here would wipe node_modules again and drop the root and desktop dependencies.
Set-Location $frontendPath

# Clear stale Vite cache that can break module resolution in workspaces
try {
    $viteTemp = Join-Path $frontendPath "node_modules/.vite-temp"
    if (Test-Path $viteTemp) { Remove-Item -Recurse -Force $viteTemp -ErrorAction SilentlyContinue }
} catch {}
try {
    $viteCache = Join-Path $frontendPath ".vite-cache"
    if (Test-Path $viteCache) { Remove-Item -Recurse -Force $viteCache -ErrorAction SilentlyContinue }
} catch {}

# Start Frontend server (visible cmd window that exits with the process)
Write-Host "`nStarting Frontend server..." -ForegroundColor Yellow
try {
    $frontendProcess = Start-Process -FilePath "cmd.exe" -ArgumentList "/c npm run dev" -WorkingDirectory $frontendPath -PassThru -WindowStyle Normal
} catch {
    Write-Host "Failed to start frontend dev server: $_" -ForegroundColor Red
    $frontendProcess = $null
}

# Wait for frontend to be ready
Write-Host "`nWaiting for frontend server to start..." -ForegroundColor Yellow
if ($frontendProcess) {
    $maxAttempts = 30
    $attempt = 0
    while ($attempt -lt $maxAttempts) {
        try {
            $response = Invoke-WebRequest -Uri "http://localhost:3000" -UseBasicParsing -TimeoutSec 2 -ErrorAction SilentlyContinue
            if ($response -and $response.StatusCode -eq 200) {
                Write-Host "`nFrontend server is ready!" -ForegroundColor Green
                break
            }
        } catch {
            # Server not ready yet or other error
        }
        $attempt++
        Start-Sleep -Seconds 1
        Write-Host "." -NoNewline
    }
    Write-Host "" # Newline after dots

    if ($attempt -eq $maxAttempts) {
        Write-Host "WARNING: Frontend server (http://localhost:3000) did not respond in time. The desktop app might not load correctly." -ForegroundColor Yellow
    }
} else {
    Write-Host "WARNING: Frontend process could not be started. The desktop app will likely fail to load." -ForegroundColor Red
}
Set-Location $projectRoot # Return to project root


# Run in development mode
Write-Host "`nStarting desktop app in development mode..." -ForegroundColor Green
$env:NODE_ENV = "development"
# Ensure Node can resolve workspace-hoisted modules from config (electron-vite in root)
$desktopPath = Join-Path $projectRoot "desktop"
$env:NODE_PATH = "$projectRoot\node_modules;$desktopPath\node_modules"
# Backend startup behavior: start by default; skip only if START_BACKEND is explicitly false
$startBackend = $true
if ($env:START_BACKEND) {
    $sb = $env:START_BACKEND.ToString().ToLower()
    if ($sb -in @('0','false','no')) { $startBackend = $false }
}
if ($startBackend) {
    $env:SKIP_BACKEND = "false"
} else {
    $env:SKIP_BACKEND = "true"
}
                            # For build-and-run, we now start backend by default for a smoother Dev UX.

# Electron 42+ no longer downloads its binary at install time, and electron-vite fails with
# "Electron uninstall" until it exists. require('electron') downloads it if missing.
Push-Location $desktopPath
npm run --silent ensure-electron
$ensureExit = $LASTEXITCODE
Pop-Location
if ($ensureExit -ne 0) {
    Write-Host "Failed to download the Electron binary (npm run ensure-electron)" -ForegroundColor Red
    if ($frontendProcess) { try { Stop-Process -Id $frontendProcess.Id -Force } catch {} }
    exit 1
}

# Start Electron (visible cmd window) and wait for it to exit
try {
    $electronProcess = Start-Process -FilePath "cmd.exe" -ArgumentList "/c `"$electronViteBin`" dev" -WorkingDirectory $desktopPath -PassThru -WindowStyle Normal
} catch {
    Write-Host "Failed to start Electron dev process: $_" -ForegroundColor Red
    if ($frontendProcess) { try { Stop-Process -Id $frontendProcess.Id -Force } catch {} }
    exit 1
}

if ($electronProcess) {
    try {
        Write-Host "Waiting for Electron to exit..." -ForegroundColor Yellow
        Wait-Process -Id $electronProcess.Id
    } catch {}

    Write-Host "Electron exited. Cleaning up child processes..." -ForegroundColor Yellow

    if ($keepFrontend) {
        Write-Host "Leaving frontend dev server running (set KEEP_FRONTEND=false to auto-stop)." -ForegroundColor Yellow
    } else {
        # Stop frontend dev server window
        if ($frontendProcess -and !$frontendProcess.HasExited) {
            try {
                Stop-Process -Id $frontendProcess.Id -Force
                Write-Host "Stopped frontend dev server (PID $($frontendProcess.Id))." -ForegroundColor Green
            } catch {
                Write-Host "Failed to stop frontend dev server: $_" -ForegroundColor Yellow
            }
        }

        # Additionally, stop lingering Node/Vite processes for the frontend
        try {
            $frontendPathEscaped = [Regex]::Escape($frontendPath)
            $nodeCandidates = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
                Where-Object { $_.Name -match 'node(\.exe)?' -or $_.Name -match 'npm(\.exe)?' } |
                Where-Object { $_.CommandLine -and ($_.CommandLine -match 'vite' -or $_.CommandLine -match $frontendPathEscaped) }
            foreach ($p in $nodeCandidates) {
                try {
                    Stop-Process -Id $p.ProcessId -Force
                    Write-Host "Stopped frontend node process (PID $($p.ProcessId))." -ForegroundColor Green
                } catch {
                    Write-Host "Failed to stop node process PID $($p.ProcessId): $_" -ForegroundColor Yellow
                }
            }
        } catch {
            Write-Host "Error while enumerating node processes: $_" -ForegroundColor Yellow
        }
    }

    # Stop backend (Python) processes started from this project's venv
    try {
        $pyProcs = @(Get-Process -Name python -ErrorAction SilentlyContinue) + @(Get-Process -Name pythonw -ErrorAction SilentlyContinue)
        $pyToKill = $pyProcs | Where-Object { $_.Path -and ($_.Path -eq $venvPythonPath) }
        foreach ($p in $pyToKill) {
            try {
                Stop-Process -Id $p.Id -Force
                Write-Host "Stopped backend process (PID $($p.Id))." -ForegroundColor Green
            } catch {
                Write-Host "Failed to stop backend process PID $($p.Id): $_" -ForegroundColor Yellow
            }
        }
    } catch {
        Write-Host "Error while stopping backend processes: $_" -ForegroundColor Yellow
    }
}

Set-Location $projectRoot