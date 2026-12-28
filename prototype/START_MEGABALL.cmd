@echo off
setlocal
pushd "%~dp0" || exit /b 1
set "MEGABALL_CHECK="
if /i "%~1"=="--check" set "MEGABALL_CHECK=1"

powershell.exe -NoProfile -Command ^
  "$ErrorActionPreference = 'Stop';" ^
  "$url = 'http://127.0.0.1:3456/';" ^
  "$local = Get-Content -Raw -LiteralPath 'js/h1/manifest.json' | ConvertFrom-Json;" ^
  "function Test-MegaballServer {" ^
  "  try {" ^
  "    $remote = Invoke-RestMethod -Uri ($url + 'js/h1/manifest.json') -TimeoutSec 2;" ^
  "    return $remote.modelSha -eq $local.modelSha -and $remote.files.'./js/h1_controller.js' -eq $local.files.'./js/h1_controller.js';" ^
  "  } catch { return $false }" ^
  "};" ^
  "if (-not (Test-MegaballServer)) {" ^
  "  $node = (Get-Command node.exe).Source;" ^
  "  $server = Start-Process -FilePath $node -ArgumentList @('server.js','--port','3456') -WorkingDirectory (Get-Location).Path -WindowStyle Hidden -PassThru;" ^
  "  for ($i = 0; $i -lt 20 -and -not (Test-MegaballServer); $i++) {" ^
  "    if ($server.HasExited) { break }; Start-Sleep -Milliseconds 500;" ^
  "  }" ^
  "};" ^
  "if (-not (Test-MegaballServer)) { throw 'Megaball local server unavailable at port 3456. No existing processes were stopped.' };" ^
  "if ($env:MEGABALL_CHECK) { Write-Host 'MEGABALL_OK' } else { Start-Process $url }"
set "result=%ERRORLEVEL%"
popd
if not "%result%"=="0" if not defined MEGABALL_CHECK pause
exit /b %result%
