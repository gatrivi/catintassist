# One-shot launcher for the local Whisper STT gateway.
# First run creates a venv and installs faster-whisper (~model downloads on start).
# Usage:  powershell -ExecutionPolicy Bypass -File scripts\local-whisper\run.ps1
#         powershell -ExecutionPolicy Bypass -File scripts\local-whisper\run.ps1 --model small
$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$venv = Join-Path $here ".venv"
$py = Join-Path $venv "Scripts\python.exe"

if (-not (Test-Path $py)) {
  Write-Host "[local-whisper] creating venv + installing deps (one time)..."
  python -m venv $venv
  & $py -m pip install --upgrade pip
  & $py -m pip install -r (Join-Path $here "requirements.txt")
}

Write-Host "[local-whisper] starting gateway (Ctrl+C to stop)"
# -u: unbuffered, so [groq] lines appear immediately even when redirected to a log file.
& $py -u (Join-Path $here "server.py") @args
