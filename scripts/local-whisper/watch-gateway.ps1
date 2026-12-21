# watch-gateway.ps1 (v4.245.0) - keeps the STT gateway alive on 127.0.0.1:59211.
# One supervisor, hidden, auto-starts at logon (Startup shortcut).
#   - single instance: named mutex, a 2nd copy exits immediately
#   - never spawns on top of a live port (checks TCP 59211 first)
#   - exponential backoff if the gateway keeps dying (5s -> 60s)
#   - answers /health on the same port (server.py process_request)
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\local-whisper\watch-gateway.ps1
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\local-whisper\watch-gateway.ps1 -Once
param(
  [int]$Port = 59211,
  [int]$IntervalSec = 10,
  [string]$Provider = "assemblyai",
  [switch]$Once
)
$ErrorActionPreference = "Continue"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$py = Join-Path $here ".venv\Scripts\python.exe"
$server = Join-Path $here "server.py"
$outLog = Join-Path $here "server.out.log"
$errLog = Join-Path $here "server.err.log"
$watchLog = Join-Path $here "watch-gateway.log"

$mutex = New-Object System.Threading.Mutex($false, "Local\CatTS-SttGatewayWatch")
$owned = $false
try { $owned = $mutex.WaitOne(0) } catch { $owned = $false }
if (-not $owned) { exit 0 }

function Log([string]$msg) {
  $line = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $msg"
  try {
    if ((Test-Path -LiteralPath $watchLog) -and ((Get-Item -LiteralPath $watchLog).Length -gt 512KB)) {
      Move-Item -LiteralPath $watchLog -Destination "$watchLog.old" -Force -ErrorAction SilentlyContinue
    }
    Add-Content -LiteralPath $watchLog -Value $line -ErrorAction SilentlyContinue
  } catch {}
}

function Test-Port {
  try {
    $c = New-Object System.Net.Sockets.TcpClient
    $iar = $c.BeginConnect("127.0.0.1", $Port, $null, $null)
    $ok = $iar.AsyncWaitHandle.WaitOne(400)
    if ($ok) { $c.EndConnect($iar) }
    $c.Close()
    return $ok
  } catch { return $false }
}

function Start-Gateway {
  if (-not (Test-Path -LiteralPath $py)) {
    Log "START FAIL: missing venv python: $py (run run.ps1 once)"
    return $false
  }
  Log "DOWN -> starting gateway on :$Port (provider=$Provider)"
  try {
    Start-Process -FilePath $py `
      -ArgumentList @("-u", $server, "--provider", $Provider, "--port", "$Port") `
      -WorkingDirectory $here -WindowStyle Hidden `
      -RedirectStandardOutput $outLog -RedirectStandardError $errLog | Out-Null
  } catch {
    Log "START FAIL: $($_.Exception.Message)"
    return $false
  }
  $deadline = (Get-Date).AddSeconds(20)
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 500
    if (Test-Port) { return $true }
  }
  return $false
}

Log "watching 127.0.0.1:$Port every ${IntervalSec}s (provider=$Provider)"
$backoff = 5
do {
  if (Test-Port) {
    $backoff = 5
  } else {
    if (Start-Gateway) {
      Log "UP: 127.0.0.1:$Port"
      $backoff = 5
    } else {
      Log "still down; retry in ${backoff}s"
      Start-Sleep -Seconds $backoff
      $backoff = [Math]::Min($backoff * 2, 60)
      continue
    }
  }
  if ($Once) { break }
  Start-Sleep -Seconds $IntervalSec
} while ($true)
