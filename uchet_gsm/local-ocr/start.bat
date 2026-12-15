@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  echo Создаём локальное окружение...
  py -3 -m venv .venv
  if errorlevel 1 goto error
)
".venv\Scripts\python.exe" -m pip install --upgrade pip
".venv\Scripts\python.exe" -m pip install -r requirements.txt
if errorlevel 1 goto error
echo.
echo Запускаем локальный OCR. При первом запуске модель скачается автоматически.
".venv\Scripts\python.exe" app.py
pause
:error
echo.
echo Не удалось установить зависимости. Проверьте Python 3.10+ и подключение к интернету.
pause
