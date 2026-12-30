param([switch]$RemoveLocalProfile)
$ErrorActionPreference = "Stop"
$ShortcutName = "Vishn Founder Workspace.lnk"
$Targets = @(
  (Join-Path ([Environment]::GetFolderPath("Desktop")) $ShortcutName),
  (Join-Path ([Environment]::GetFolderPath("Programs")) $ShortcutName)
)
foreach ($Target in $Targets) {
  if (Test-Path $Target) { Remove-Item -LiteralPath $Target -Force }
}
if ($RemoveLocalProfile) {
  $ProfilePath = Join-Path $env:LOCALAPPDATA "Vishn"
  if (Test-Path $ProfilePath) { Remove-Item -LiteralPath $ProfilePath -Recurse -Force }
}
Write-Host "Vishn shortcuts removed."
if (-not $RemoveLocalProfile) { Write-Host "The local Edge profile and saved session data were retained. Re-run with -RemoveLocalProfile to remove them." }
