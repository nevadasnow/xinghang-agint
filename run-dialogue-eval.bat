@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ============================================
echo  Dialogue quality exam - 20 questions
echo ============================================
echo.
npm run eval:dialogue
echo.
echo Exam finished. Report saved under .verify\dialogue-eval\
pause
