# Start the backend (port 8000) and the Vite dev server (port 3000) for web development.
# Windows counterpart to start-dev.sh. Each server runs in its own PowerShell window.

Write-Host "Starting Verbweaver Development Servers..." -ForegroundColor Cyan

$root = $PSScriptRoot
Set-Location $root

# Use the project venv (same lookup as desktop/src/main.ts); system Python usually lacks backend deps
$py = @(
    (Join-Path $root ".venv\Scripts\python.exe"),
    (Join-Path $root "backend\.venv\Scripts\python.exe")
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $py) { $py = "python" }

$depsOk = $false
try {
    & $py -c "import uvicorn, fastapi" 2>$null
    $depsOk = ($LASTEXITCODE -eq 0)
} catch {}  # python not on PATH
if (-not $depsOk) {
    Write-Host "$([char]0x2717) $py is missing the backend dependencies." -ForegroundColor Red
    Write-Host "  Create the venv with Python 3.11-3.13, e.g.:" -ForegroundColor Gray
    Write-Host "  py -3.13 -m venv .venv; .venv\Scripts\python.exe -m pip install -r backend\requirements.txt" -ForegroundColor Gray
    Write-Host "  (.\desktop\build-and-run.ps1 also creates it)" -ForegroundColor Gray
    exit 1
}

# Start Backend
Write-Host "`nStarting Backend Server ($py)..." -ForegroundColor Yellow
$backendCommand = "& '$($py.Replace("'", "''"))' -m uvicorn app.main:app --reload --host 0.0.0.0 --port 8000"
$backend = Start-Process powershell -ArgumentList "-NoExit", "-Command", $backendCommand -WorkingDirectory (Join-Path $root "backend") -PassThru
Write-Host "Backend server starting on http://localhost:8000" -ForegroundColor Green

# Wait a bit for backend to start
Start-Sleep -Seconds 3

# Start Frontend (port 3000 comes from frontend/vite.config.ts)
Write-Host "`nStarting Frontend Server..." -ForegroundColor Yellow
$frontend = Start-Process powershell -ArgumentList "-NoExit", "-Command", "npm run dev" -WorkingDirectory (Join-Path $root "frontend") -PassThru
Write-Host "Frontend server starting on http://localhost:3000" -ForegroundColor Green

Write-Host "`nServers are starting..." -ForegroundColor Cyan
Write-Host "Backend PID: $($backend.Id)" -ForegroundColor Gray
Write-Host "Frontend PID: $($frontend.Id)" -ForegroundColor Gray

Write-Host "`nWaiting for servers to be ready..." -ForegroundColor Yellow
Start-Sleep -Seconds 5

# Test if servers are running
Write-Host "`nTesting servers..." -ForegroundColor Yellow
function Test-Server([string]$name, [string]$checkUrl, [string]$displayUrl) {
    try {
        $response = Invoke-WebRequest -Uri $checkUrl -UseBasicParsing -TimeoutSec 5 -ErrorAction Stop
        if ($response.StatusCode -eq 200) {
            Write-Host "$([char]0x2713) $name is running on $displayUrl" -ForegroundColor Green
            return
        }
    } catch {}
    Write-Host "$([char]0x2717) $name is not running" -ForegroundColor Red
}
Test-Server "Backend" "http://localhost:8000/health" "http://localhost:8000"
Test-Server "Frontend" "http://localhost:3000" "http://localhost:3000"

Write-Host "`nTo stop servers, close the PowerShell windows or run:" -ForegroundColor Yellow
Write-Host "Stop-Process -Id $($backend.Id)" -ForegroundColor Gray
Write-Host "Stop-Process -Id $($frontend.Id)" -ForegroundColor Gray
