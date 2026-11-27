# Deploys the committed `main` branch to a Hugging Face Docker Space.
#
#   powershell -ExecutionPolicy Bypass -File deploy\push-to-huggingface.ps1 -Space <hf-username>/<space-name>
#
# What it does: clones this repo's `main` into a temp folder, puts the Space settings (deploy/huggingface/space-header.md)
# on top of README.md there, commits that one change, and force-pushes it to the Space. Your GitHub repo and README stay
# exactly as they are. When git asks for a password, paste a Hugging Face access token with "write" permission
# (huggingface.co/settings/tokens).
param(
  [Parameter(Mandatory = $true)][string]$Space
)
$ErrorActionPreference = 'Stop'

$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$tmp = Join-Path $env:TEMP 'cedric-voice-agent-hf'
if (Test-Path $tmp) { Remove-Item -Recurse -Force $tmp }

Write-Host "Cloning main from $repo ..."
git clone --quiet --branch main $repo $tmp
if ($LASTEXITCODE -ne 0) { throw 'git clone failed (is everything committed on main?)' }

Push-Location $tmp
try {
  $header = [IO.File]::ReadAllText((Join-Path $repo 'deploy\huggingface\space-header.md'))
  $readme = [IO.File]::ReadAllText((Join-Path $tmp 'README.md'))
  # UTF-8 without a BOM: Hugging Face reads the YAML header from the very first bytes.
  [IO.File]::WriteAllText((Join-Path $tmp 'README.md'), $header + $readme, (New-Object Text.UTF8Encoding $false))

  git add README.md
  git commit --quiet -m "Configure the Hugging Face Space (Docker SDK, port 8080)"
  if ($LASTEXITCODE -ne 0) { throw 'git commit failed' }

  git remote add space "https://huggingface.co/spaces/$Space"
  Write-Host "Pushing to https://huggingface.co/spaces/$Space ..."
  git push --force space HEAD:main
  if ($LASTEXITCODE -ne 0) { throw 'git push failed (check the Space name and that your token has write access)' }
}
finally {
  Pop-Location
}

$sub = ($Space -replace '/', '-').ToLower()
Write-Host ""
Write-Host "Pushed. The Space now builds (about 5-10 minutes the first time)."
Write-Host "  Build logs: https://huggingface.co/spaces/$Space  (Logs tab)"
Write-Host "  App URL:    https://$sub.hf.space   <- share this one (the mic works best outside the embedded page)"
