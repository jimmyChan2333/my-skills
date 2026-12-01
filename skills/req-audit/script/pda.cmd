@echo off
setlocal EnableExtensions DisableDelayedExpansion
rem ============================================================
rem pda.cmd - engine launcher (req-audit) (Windows)
rem Flow: detect OS (Windows) -> bundled Node -> system Node
rem       -> node_modules check (auto npm install) -> run CLI
rem Security: the raw argument tail (%*) is forwarded unchanged, so comma /
rem           semicolon separated values stay intact. Callers must double-quote
rem           arguments containing spaces or CMD metacharacters (& | ^ > <).
rem           Example: pda.cmd audit-mark --blocks "块_001,块_002"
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
echo [pda] Bundled Node not found, using node from PATH 1>&2

:node_ok
rem ---- 2) Version check (>= 18, warn only) ----
"%NODE_CMD%" -e "var m=Number(process.versions.node.split('.')[0]);if(m<18)console.error('[pda] WARN: Node '+process.versions.node+' < 18.19, engine may fail')"

rem ---- 3) node_modules: install if any dependency missing ----
rem install-deps.mjs 自动降级默认开启；关闭设 PSA_DISABLE_VERSION_FALLBACK=1
set "NEED_INSTALL=0"
for %%P in (commander exceljs jszip) do if not exist "%SCRIPT_DIR%node_modules\%%P" set "NEED_INSTALL=1"
if "%NEED_INSTALL%"=="0" goto :run

echo [pda] node_modules incomplete, installing dependencies...
"%NODE_CMD%" "%SCRIPT_DIR%install-deps.mjs"
if errorlevel 1 (
  echo [pda] ERROR: dependency install failed. See messages above.
  exit /b 1
)
goto :run

:node_missing
echo [pda] ERROR: Bundled Node not found and no 'node' in PATH.
echo   Bundled path: %NODE_EXE%
echo   Fix: redistribute the full Skill folder including runtime\node\node.exe,
echo        or install Node.js ^>= 18.19 and retry.
exit /b 1

:run
if "%~1"=="" (
  echo Usage: pda.cmd ^<subcommand^> [options...]
  echo Example: pda.cmd audit --input PATH\file.docx --profile P
  echo Example: pda.cmd report --cache-dir PATH\cache
  echo Linux/macOS: bash pda.sh ^<subcommand^> [options...]
  exit /b 1
)
rem Forward %* verbatim: batch parameters split on commas/semicolons, which
rem would truncate values such as --blocks/--attachments. The caller's own
rem double quotes are preserved (they keep spaces and metacharacters safe).
"%NODE_CMD%" "%CLI%" %*
exit /b %ERRORLEVEL%
