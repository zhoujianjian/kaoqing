@echo off
setlocal
chcp 65001 >nul
title 工地考勤工资管理
cd /d "%~dp0"

set "PYTHONUTF8=1"
set "PY_CMD="

REM 1. 优先尝试 Windows Python 启动器 py -3（即使未勾选 Add to PATH 也能用）
py -3 -c "import sys; raise SystemExit(0 if sys.version_info >= (3,7) else 1)" >nul 2>nul
if not errorlevel 1 (
    set "PY_CMD=py -3"
    goto :run
)

REM 2. 尝试 python（跳过微软商店空壳）
python -c "import sys; raise SystemExit(0 if sys.version_info >= (3,7) else 1)" >nul 2>nul
if not errorlevel 1 (
    set "PY_CMD=python"
    goto :run
)

REM 3. 尝试 python3
python3 -c "import sys; raise SystemExit(0 if sys.version_info >= (3,7) else 1)" >nul 2>nul
if not errorlevel 1 (
    set "PY_CMD=python3"
    goto :run
)

REM 4. 尝试常见默认安装目录
for /d %%D in ("%LOCALAPPDATA%\Programs\Python\Python3*" "C:\Python3*" "D:\Python3*") do (
    if exist "%%D\python.exe" (
        "%%D\python.exe" -c "import sys; raise SystemExit(0 if sys.version_info >= (3,7) else 1)" >nul 2>nul
        if not errorlevel 1 (
            set "PY_CMD="%%D\python.exe""
            goto :run
        )
    )
)

echo.
echo   没有检测到可用的 Python 3.7+。
echo   请先下载安装 Python 3： https://www.python.org/downloads/
echo   安装时请务必勾选 "Add Python to PATH"
echo.
pause
exit /b 1

:run
%PY_CMD% "%~dp0启动.py"
if errorlevel 1 (
    echo.
    echo   程序已退出，如有报错请截图联系技术支持。
    echo.
)
pause