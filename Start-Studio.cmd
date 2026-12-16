@echo off
setlocal
cd /d "%~dp0"
set "PYTHONUTF8=1"
set "STUDIO_PY=.venv-studio\Scripts\python.exe"
if exist "%STUDIO_PY%" goto launch
if not exist ".venv\Scripts\python.exe" goto missing
set "STUDIO_PY=.venv\Scripts\python.exe"
:launch
if "%~1"=="" (
  "%STUDIO_PY%" tools\start_workbench.py --open-browser
) else (
  "%STUDIO_PY%" tools\start_workbench.py %*
)
set "STUDIO_RC=%errorlevel%"
if "%STUDIO_RC%"=="0" exit /b 0
echo Studio stopped. Check README.md for setup instructions.
if "%~1"=="" pause
exit /b %STUDIO_RC%
:missing
echo Install Python 3.12 and Node.js 22, then run the following in this folder:
echo   py -3.12 -m venv .venv-studio
echo   .venv-studio\Scripts\python.exe -m pip install -r requirements-stddn.txt
echo   npm --prefix apps/web/studio ci
echo Place the ONNX model under data\models as described in README.md.
if "%~1"=="" pause
exit /b 1
