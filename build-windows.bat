@echo off
setlocal EnableExtensions

chcp 65001 >nul
pushd "%~dp0"

echo ==============================================================
echo   سكربت البناء الرسمي لنظام إدارة المخازن والمحاسبة - ويندوز
echo ==============================================================

where node >nul 2>&1
if errorlevel 1 (
    echo [خطأ] لم يتم العثور على Node.js في PATH. يرجى تثبيت Node.js 22 أو أحدث.
    goto :fail
)

if not exist "node_modules\electron-builder\cli.js" (
    echo [تجهيز] جاري تثبيت الحزم الاعتمادية من القفل عبر npm ci...
    call npm ci
    if errorlevel 1 (
        echo [خطأ] فشل تثبيت الحزم الاعتمادية.
        goto :fail
    )
)

node "%~dp0scripts\build-windows.mjs" %*
if errorlevel 1 goto :fail

echo.
echo [نجاح] اكتمل البناء! جميع المخرجات متوفرة داخل مجلد release\
popd
echo %CMDCMDLINE% | find /i "/c" >nul && pause
exit /b 0

:fail
echo.
echo [فشل] تعذر إتمام عملية البناء للويندوز.
popd
echo %CMDCMDLINE% | find /i "/c" >nul && pause
exit /b 1
