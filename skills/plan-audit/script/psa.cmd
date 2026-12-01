@echo off
setlocal EnableExtensions DisableDelayedExpansion
rem ============================================================
rem psa.cmd - engine launcher (Windows)
rem Flow: detect OS (Windows) -> bundled Node -> system Node
rem       -> node_modules check (auto npm install) -> run CLI
rem Security: args are forwarded one-by-one with quotes so CMD
rem           metacharacters (& | ^ > <) are never re-parsed.
rem ============================================================

set "SCRIPT_DIR=%~dp0"
set "SKILL_DIR=%SCRIPT_DIR%.."
set "CLI=%SCRIPT_DIR%src\cli.js"
set "NODE_EXE=%SKILL_DIR%\runtime\node\node.exe"

rem ---- 1) Node: bundled first, fall back to system PATH ----
if exist "%NODE_EXE%" (
  set "NODE_CMD=%NODE_EXE%"
  goto :node_ok
)
where node >nul 2>nul
if errorlevel 1 goto :node_missing
set "NODE_CMD=node"
echo [psa] Bundled Node not found, using node from PATH

:node_ok
rem ---- 2) Version check (>= 18, warn only) ----
"%NODE_CMD%" -e "var m=Number(process.versions.node.split('.')[0]);if(m<18)console.error('[psa] WARN: Node '+process.versions.node+' < 18.19, engine may fail')"

rem ---- 3) node_modules: install if any dependency missing ----
rem install-deps.mjs 自动降级默认开启；关闭设 PSA_DISABLE_VERSION_FALLBACK=1
set "NEED_INSTALL=0"
for %%P in (commander exceljs jszip) do if not exist "%SCRIPT_DIR%node_modules\%%P" set "NEED_INSTALL=1"
if "%NEED_INSTALL%"=="0" goto :run

echo [psa] node_modules incomplete, installing dependencies...
"%NODE_CMD%" "%SCRIPT_DIR%install-deps.mjs"
if errorlevel 1 (
  echo [psa] ERROR: dependency install failed. See messages above.
  exit /b 1
)
goto :run

:node_missing
echo [psa] ERROR: Bundled Node not found and no 'node' in PATH.
echo   Bundled path: %NODE_EXE%
echo   Fix: redistribute the full Skill folder including runtime\node\node.exe,
echo        or install Node.js ^>= 18.19 and retry.
exit /b 1

:run
if "%~1"=="" (
  echo Usage: psa.cmd ^<subcommand^> [options...]
  echo Example: psa.cmd audit --input PATH\file.docx --profile P
  echo Example: psa.cmd report --cache-dir PATH\cache
  echo Linux/macOS: bash psa.sh ^<subcommand^> [options...]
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
