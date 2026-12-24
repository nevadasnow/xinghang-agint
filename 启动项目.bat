@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ============================================
echo   星海陪伴终端 - 启动开发模式
echo ============================================
echo.
echo 正在启动，请稍候...
echo 启动后会出现一个 Electron 窗口。
echo 关闭应用时，直接关掉那个窗口即可；
echo 若要彻底停止服务，关掉本黑窗口。
echo.
npm run dev
pause
