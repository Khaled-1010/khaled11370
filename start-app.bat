@echo off
setlocal EnableExtensions

chcp 65001 >nul
pushd "%~dp0"

echo ==============================================================
echo   تشغيل نظام إدارة المخازن والمحاسبة دفعة واحدة
echo ==============================================================

where node >nul 2>&1
if errorlevel 1 (
    echo [خطأ] لم يتم العثور على Node.js في PATH. يرجى تثبيت Node.js 22 أو أحدث.
    goto :fail
)

if not exist "node_modules\better-sqlite3\package.json" (
    echo [تجهيز] تثبيت الحزم الاعتمادية من القفل تلقائياً عبر npm ci...
    call npm ci
    if errorlevel 1 (
        echo [خطأ] فشل تثبيت الحزم الاعتمادية.
        goto :fail
    )
)

node "%~dp0scripts\boot-app.mjs" %*
if errorlevel 1 goto :fail

popd
exit /b 0

:fail
echo.
echo [فشل] تعذر تشغيل التطبيق. راجع الرسالة أعلاه.
popd
echo %CMDCMDLINE% | find /i "/c" >nul && pause
exit /b 1
