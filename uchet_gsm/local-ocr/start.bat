@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  echo Создаём локальное окружение...
  py -3 -m venv .venv
  if errorlevel 1 goto error
)
".venv\Scripts\python.exe" -m pip install --upgrade pip
if errorlevel 1 goto error
".venv\Scripts\python.exe" -m pip install -r requirements.txt
if errorlevel 1 goto error
echo.
echo Запускаем менеджер локального OCR в системном трее...
start "" ".venv\Scripts\pythonw.exe" "tray_app.py"
exit /b 0

:error
echo.
echo Не удалось установить зависимости. Проверьте Python 3.10+ и подключение к интернету.
pause
