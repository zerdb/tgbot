from __future__ import annotations

import os
import subprocess
import sys
import threading
import time
from pathlib import Path

import pystray
from PIL import Image, ImageDraw

APP_DIR = Path(__file__).resolve().parent
APP_SCRIPT = APP_DIR / "app.py"
PYTHON = Path(sys.executable)
PYTHONW = PYTHON.with_name("pythonw.exe")
if not PYTHONW.exists():
    PYTHONW = PYTHON
HEALTH_URL = "http://127.0.0.1:8765/health"
STARTUP_NAME = "UchetGsmLocalOCR.lnk"

server_process: subprocess.Popen | None = None
server_lock = threading.Lock()
icon: pystray.Icon | None = None
shutting_down = False


def make_icon(running: bool) -> Image.Image:
    image = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle((5, 5, 59, 59), radius=13, fill=(31, 48, 62, 255))
    # Document
    draw.rounded_rectangle((17, 12, 45, 51), radius=4, fill=(245, 248, 250, 255))
    draw.line((23, 23, 39, 23), fill=(90, 112, 128, 255), width=3)
    draw.line((23, 30, 39, 30), fill=(90, 112, 128, 255), width=3)
    draw.line((23, 37, 34, 37), fill=(90, 112, 128, 255), width=3)
    color = (34, 197, 94, 255) if running else (239, 83, 80, 255)
    draw.ellipse((41, 41, 58, 58), fill=color, outline=(255, 255, 255, 255), width=2)
    return image


def startup_folder() -> Path:
    appdata = os.environ.get("APPDATA")
    if not appdata:
        raise RuntimeError("Не удалось определить папку автозагрузки Windows.")
    return Path(appdata) / "Microsoft" / "Windows" / "Start Menu" / "Programs" / "Startup"


def install_autostart() -> None:
    """Create a per-user Startup shortcut without requiring administrator rights."""
    folder = startup_folder()
    folder.mkdir(parents=True, exist_ok=True)
    shortcut = folder / STARTUP_NAME
    script = str(APP_DIR / "tray_app.py")
    pythonw = str(PYTHONW)
    working_dir = str(APP_DIR)

    # Use PowerShell's built-in WScript.Shell COM object; no extra Python package needed.
    ps = (
        "$w=New-Object -ComObject WScript.Shell;"
        f"$s=$w.CreateShortcut('{str(shortcut).replace(chr(39), chr(39)*2)}');"
        f"$s.TargetPath='{pythonw.replace(chr(39), chr(39)*2)}';"
        f"$s.Arguments='\\"{script.replace(chr(39), chr(39)*2)}\\"';"
        f"$s.WorkingDirectory='{working_dir.replace(chr(39), chr(39)*2)}';"
        "$s.Description='Локальный OCR для Учёта путевых листов';"
        "$s.Save()"
    )
    subprocess.run(
        ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps],
        check=True,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


def remove_autostart() -> None:
    try:
        (startup_folder() / STARTUP_NAME).unlink(missing_ok=True)
    except OSError:
        pass


def server_is_running() -> bool:
    # The health endpoint is checked by the tray status updater; avoid extra dependencies.
    try:
        from urllib.request import urlopen
        with urlopen(HEALTH_URL, timeout=0.8) as response:
            return response.status == 200
    except Exception:
        return False


def start_server() -> None:
    global server_process
    with server_lock:
        if server_process is not None and server_process.poll() is None:
            return
        if server_is_running():
            return
        server_process = subprocess.Popen(
            [str(PYTHON), str(APP_SCRIPT)],
            cwd=str(APP_DIR),
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )


def stop_server() -> None:
    global server_process
    with server_lock:
        process = server_process
        server_process = None
        if process is not None and process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=8)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=3)


def refresh_icon() -> None:
    if icon is None or shutting_down:
        return
    running = server_is_running()
    icon.icon = make_icon(running)
    icon.title = "Локальный OCR: работает" if running else "Локальный OCR: остановлен"


def status_text(item) -> str:
    return "Статус: работает" if server_is_running() else "Статус: остановлен"


def on_start(icon_obj, item) -> None:
    start_server()
    refresh_icon()


def on_stop(icon_obj, item) -> None:
    stop_server()
    refresh_icon()


def on_exit(icon_obj, item) -> None:
    global shutting_down
    shutting_down = True
    stop_server()
    icon_obj.stop()


def monitor() -> None:
    while not shutting_down:
        refresh_icon()
        time.sleep(3)


def main() -> None:
    global icon
    if os.name != "nt":
        raise RuntimeError("Трей-менеджер предназначен для Windows.")

    try:
        install_autostart()
    except Exception:
        # The tray app remains usable even if Windows Startup registration is blocked.
        pass

    menu = pystray.Menu(
        pystray.MenuItem(status_text, None, enabled=False),
        pystray.Menu.SEPARATOR,
        pystray.MenuItem("Старт", on_start),
        pystray.MenuItem("Стоп", on_stop),
        pystray.Menu.SEPARATOR,
        pystray.MenuItem("Выход", on_exit),
    )
    icon = pystray.Icon(
        "uchet_gsm_local_ocr",
        make_icon(False),
        "Локальный OCR",
        menu,
    )

    start_server()
    threading.Thread(target=monitor, daemon=True).start()
    icon.run()


if __name__ == "__main__":
    main()
