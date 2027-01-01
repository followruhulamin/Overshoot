# Gets the ffmpeg that goes into the Windows installer, and puts it in src-tauri/ffmpeg. Always the
# same build, and only when it is exactly the file that was tested.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$version = '9.1'
$hash = 'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd'
$target = Join-Path $PSScriptRoot '..\src-tauri\ffmpeg'
if ((Test-Path "$target\ffmpeg.exe") -and (Get-Item "$target\ffmpeg.exe").Length -gt 0) { exit 0 }

$work = Join-Path ([IO.Path]::GetTempPath()) ([Guid]::NewGuid())
New-Item -ItemType Directory $work, $target -Force | Out-Null
$zip = "$work\ffmpeg.zip"
Invoke-WebRequest "https://github.com/GyanD/codexffmpeg/releases/download/$version/ffmpeg-$version-essentials_build.zip" -OutFile $zip
if ((Get-FileHash $zip -Algorithm SHA256).Hash -ne $hash) { throw 'This is not the ffmpeg that was tested.' }
Expand-Archive $zip $work
$found = Get-ChildItem $work -Directory | Select-Object -First 1
Copy-Item "$($found.FullName)\bin\ffmpeg.exe", "$($found.FullName)\bin\ffprobe.exe", "$($found.FullName)\LICENSE", "$($found.FullName)\README.txt" $target -Force
Remove-Item $work -Recurse -Force
