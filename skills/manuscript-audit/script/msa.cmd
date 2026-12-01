@echo off
setlocal EnableExtensions DisableDelayedExpansion
rem ============================================================
rem msa.cmd - engine launcher (Windows)
rem Flow: detect OS (Windows) -> bundled Node -> system Node
rem       -> node_modules check (auto npm install) -> run CLI
rem Security: args are forwarded one-by-one with quotes so CMD
rem           metacharacters (& | ^ > <) are never re-parsed.
rem ============================================================

set "SCRIPT_DIR=%~dp0"
rem runtime/ 在包根（script 的上一级）
set "BUNDLED_NODE=%SCRIPT_DIR%..\runtime\node\node.exe"
set "CLI=%SCRIPT_DIR%src\cli.js"

rem ---- 1) Node: bundled first, fall back to system PATH ----
if exist "%BUNDLED_NODE%" (
  set "NODE_CMD=%BUNDLED_NODE%"
  goto :node_ok
)
where node >nul 2>nul
if errorlevel 1 goto :node_missing
set "NODE_CMD=node"
echo [msa] Bundled Node missing, falling back to system Node.

:node_ok
rem ---- 2) Version check (>= 18, warn only) ----
"%NODE_CMD%" -e "var m=Number(process.versions.node.split('.')[0]);if(m<18)console.error('[msa] WARN: Node '+process.versions.node+' < 18.19, engine may fail')"

rem ---- 3) node_modules: install if any dependency missing ----
rem install-deps.mjs 自带兜底：安装失败时查镜像可用版本，临时改写清单后重试并恢复
set "NEED_INSTALL=0"
for %%P in (commander exceljs jszip) do if not exist "%SCRIPT_DIR%node_modules\%%P" set "NEED_INSTALL=1"
if "%NEED_INSTALL%"=="0" goto :run

echo [msa] node_modules incomplete, installing dependencies...
"%NODE_CMD%" "%SCRIPT_DIR%install-deps.mjs"
if errorlevel 1 (
  echo [msa] ERROR: dependency install failed. See messages above.
  exit /b 1
)
goto :run

:node_missing
echo [msa] ERROR: Bundled Node not found and no 'node' in PATH.
echo   Bundled path: %BUNDLED_NODE%
echo   Fix: redistribute the full Skill folder including runtime\node\node.exe
echo        (at package root, next to script\), or install Node.js ^>= 18.19 and retry.
exit /b 1

:run
if "%~1"=="" (
  echo Usage: msa.cmd ^<subcommand^> [options...]
  echo Example: msa.cmd audit --input PATH\file.docx
  echo Example: msa.cmd report --cache-dir PATH\cache
  echo Linux/macOS: bash msa.sh ^<subcommand^> [options...]
  exit /b 1
)
rem Collect every argument into a quoted list; DisableDelayedExpansion
rem prevents "!" expansion, and quoting blocks CMD metacharacter injection.
set "ARGS="
:collect
if "%~1"=="" goto :exec
set ARGS=%ARGS% "%~1"
shift
goto :collect

:exec
"%NODE_CMD%" "%CLI%" %ARGS%
exit /b %ERRORLEVEL%
