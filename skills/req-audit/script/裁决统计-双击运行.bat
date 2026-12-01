@echo off
rem 裁决统计（双击即用）：把「审核报告.xlsx」拖到本图标上，或双击后按提示输入路径
chcp 6501 >nul
cd /d "%~dp0"
if "%~1"=="" (
  set /p F=请把 审核报告.xlsx 拖到本窗口后回车:
) else (
  set F=%~1
)
set NODE_PATH=%~dp0node_modules
node tools\adjudication-stats.cjs "%F%"
echo.
pause
