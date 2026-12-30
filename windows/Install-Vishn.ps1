$ErrorActionPreference = "Stop"

$AppUrl = "https://vishn-learning-runtime.dhairytopia.workers.dev/operator"
$AppRoot = Join-Path $env:LOCALAPPDATA "Vishn"
$ProfilePath = Join-Path $AppRoot "EdgeProfile"
$ShortcutName = "Vishn Founder Workspace.lnk"

$EdgeCandidates = @(
  (Join-Path $env:ProgramFiles "Microsoft\Edge\Application\msedge.exe"),
  (Join-Path ${env:ProgramFiles(x86)} "Microsoft\Edge\Application\msedge.exe"),
  (Join-Path $env:LOCALAPPDATA "Microsoft\Edge\Application\msedge.exe")
) | Where-Object { $_ -and (Test-Path $_) }

if (-not $EdgeCandidates) {
  throw "Microsoft Edge was not found. Install Edge, then run this installer again."
}

$EdgePath = $EdgeCandidates[0]
New-Item -ItemType Directory -Path $AppRoot -Force | Out-Null
New-Item -ItemType Directory -Path $ProfilePath -Force | Out-Null

$Shell = New-Object -ComObject WScript.Shell
$ShortcutTargets = @(
  (Join-Path ([Environment]::GetFolderPath("Desktop")) $ShortcutName),
  (Join-Path ([Environment]::GetFolderPath("Programs")) $ShortcutName)
)

foreach ($ShortcutPath in $ShortcutTargets) {
  $Shortcut = $Shell.CreateShortcut($ShortcutPath)
  $Shortcut.TargetPath = $EdgePath
  $Shortcut.Arguments = "--app=$AppUrl --user-data-dir=`"$ProfilePath`" --no-first-run"
  $Shortcut.WorkingDirectory = Split-Path $EdgePath
  $Shortcut.Description = "Private Vishn research and founder workspace"
  $Shortcut.Save()
}

Write-Host "Vishn has been installed as a private Edge application." -ForegroundColor Green
Write-Host "Launch it from the Desktop or Start Menu shortcut."
Write-Host "Connect with your existing Vishn admin token. The token stays in this local Edge profile."
Write-Host "The application requires an internet connection for live research and remote execution."
