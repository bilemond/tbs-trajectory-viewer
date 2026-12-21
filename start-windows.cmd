@echo off
setlocal
pushd "%~dp0"
where py >nul 2>nul
if not errorlevel 1 (
  py -3 reader.py --open
) else (
  python reader.py --open
)
if errorlevel 1 (
  echo Install Python 3.9+ for OSS. Opening the offline viewer.
  start "" index.html
  pause
)
popd
