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
PYTHON = Path(sys.executable).with_name("python.exe")
if not PYTHON.exists():
    PYTHON = Path(sys.executable)
PYTHONW = PYTHON.with_name("pythonw.exe")
if not PYTHONW.exists():
    PYTHONW = Path(sys.executable)
HEALTH_URL = "http://127.0.0.1:8765/health"
STARTUP_NAME = "UchetGsmLocalOCR.lnk"

server_process: subprocess.Popen | None = None
server_lock = threading.Lock()
icon: pystray.Icon | None = None
shutting_down = False
server_state = "stopped"
startup_deadline = 0.0


def make_icon(state: str | bool) -> Image.Image:
    image = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle((5, 5, 59, 59), radius=13, fill=(31, 48, 62, 255))
    # Document
    draw.rounded_rectangle((17, 12, 45, 51), radius=4, fill=(245, 248, 250, 255))
    draw.line((23, 23, 39, 23), fill=(90, 112, 128, 255), width=3)
    draw.line((23, 30, 39, 30), fill=(90, 112, 128, 255), width=3)
    draw.line((23, 37, 34, 37), fill=(90, 112, 128, 255), width=3)
    if state is True or state == "running":
        color = (34, 197, 94, 255)
    elif state == "starting":
        color = (245, 166, 35, 255)
    else:
        color = (239, 83, 80, 255)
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
        f"$s.Arguments='\"{script.replace(chr(39), chr(39)*2)}\"';"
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
    global server_process, server_state, startup_deadline
    with server_lock:
        if server_process is not None and server_process.poll() is None:
            server_state = "starting" if not server_is_running() else "running"
            return
        if server_is_running():
            server_state = "running"
            return
        server_state = "starting"
        startup_deadline = time.monotonic() + 90
        try:
            server_process = subprocess.Popen(
                [str(PYTHON), str(APP_SCRIPT)],
                cwd=str(APP_DIR),
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except Exception:
            server_process = None
            server_state = "stopped"


def stop_server() -> None:
    global server_process, server_state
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
        server_state = "stopped"


def refresh_icon() -> None:
    global server_state
    if icon is None or shutting_down:
        return
    running = server_is_running()
    with server_lock:
        process = server_process
        if running:
            server_state = "running"
        elif server_state == "starting":
            if process is not None and process.poll() is not None:
                server_state = "stopped"
            elif time.monotonic() >= startup_deadline:
                server_state = "stopped"
        elif process is not None and process.poll() is not None:
            server_state = "stopped"

    if server_state == "running":
        icon.icon = make_icon("running")
        icon.title = "Локальный OCR: работает"
    elif server_state == "starting":
        icon.icon = make_icon("starting")
        icon.title = "Локальный OCR: запускается"
    else:
        icon.icon = make_icon("stopped")
        icon.title = "Локальный OCR: остановлен"

    # Refresh the menu's dynamic status and enabled/disabled actions.
    icon.update_menu()


def status_text(item) -> str:
    labels = {
        "running": "Статус: работает",
        "starting": "Статус: запускается…",
        "stopped": "Статус: остановлен",
    }
    return labels.get(server_state, "Статус: проверка…")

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
        pystray.MenuItem(
            "Старт",
            on_start,
            enabled=lambda item: server_state == "stopped",
        ),
        pystray.MenuItem(
            "Стоп",
            on_stop,
            enabled=lambda item: server_state in ("starting", "running"),
        ),
        pystray.Menu.SEPARATOR,
        pystray.MenuItem("Выход", on_exit),
    )
    icon = pystray.Icon(
        "uchet_gsm_local_ocr",
        make_icon("stopped"),
        "Локальный OCR",
        menu,
    )

    start_server()
    refresh_icon()
    threading.Thread(target=monitor, daemon=True).start()
    icon.run()


if __name__ == "__main__":
    main()
