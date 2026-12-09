if __name__ == "__main__":
    import multiprocessing
    multiprocessing.freeze_support()

import platform
import psutil
import cpuinfo
import requests
from bs4 import BeautifulSoup
import subprocess
import json
import re


def get_real_hardware_info():
    """Собирает реальные данные о железе через Python и системные вызовы."""
    info = {}

    cpu_data = cpuinfo.get_cpu_info()
    info["cpu_model"] = cpu_data.get("brand_raw", "Unknown CPU")
    info["cpu_cores"] = psutil.cpu_count(logical=False) or 0
    info["cpu_threads"] = psutil.cpu_count(logical=True) or 0

    info["cpu_tdp_w"] = None

    mem = psutil.virtual_memory()
    info["ram_total_gb"] = round(mem.total / (1024 ** 3), 1)

    disk_type = "Unknown"
    if platform.system() == "Windows":
        try:
            cmd = "Get-PhysicalDisk | Select-Object MediaType, FriendlyName | ConvertTo-Json"
            result = subprocess.run(
                ["powershell", "-NoProfile", "-Command", cmd],
                capture_output=True,
                text=True,
                timeout=15,
                check=False,
            )
            if result.returncode == 0 and result.stdout.strip():
                disks = json.loads(result.stdout)
                if isinstance(disks, dict):
                    disks = [disks]
                for disk in disks:
                    media_type = disk.get("MediaType")
                    if media_type and media_type != "Unspecified":
                        disk_type = str(media_type)
                        break
        except (subprocess.SubprocessError, json.JSONDecodeError, OSError):
            pass

    if disk_type == "Unknown":
        disk_type = "Unknown (Check manually)"

    info["disk_type"] = disk_type
    return info


def normalize_cpu_name(value):
    """Нормализует название CPU для сопоставления с PassMark."""
    value = value.lower().replace("(r)", " ").replace("(tm)", " ")
    value = re.sub(r"\([^)]*\)", " ", value)
    value = re.sub(r"\b(cpu|processor)\b", " ", value)
    value = re.sub(r"\s*@\s*.*$", "", value)
    return re.sub(r"[^a-z0-9]+", "", value)


def get_passmark_cpu_data(cpu_model_name):
    """Ищет CPU через PassMark Lookup, открывает карточку и читает CPU Mark и TDP."""
    from urllib.parse import quote_plus

    base_url = "https://www.cpubenchmark.net/"
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
    }
    target = normalize_cpu_name(cpu_model_name)

    try:
        print("🔎 Выполняю поиск модели в базе PassMark...", flush=True)
        lookup_url = base_url + "cpu_lookup.php?cpu=" + quote_plus(cpu_model_name)
        response = requests.get(lookup_url, headers=headers, timeout=20)
        response.raise_for_status()
        soup = BeautifulSoup(response.text, "html.parser")

        candidates = []
        for link in soup.find_all("a", href=True):
            href = link["href"]
            if "cpu.php?" not in href:
                continue
            name = normalize_cpu_name(link.get_text(" ", strip=True))
            if name and (name == target or target in name or name in target):
                candidates.append(requests.compat.urljoin(base_url, href))

        # Если поисковая выдача не дала ссылку, используем список PassMark как запасной вариант.
        if not candidates:
            list_response = requests.get(
                base_url + "cpu-list/all", headers=headers, timeout=20
            )
            list_response.raise_for_status()
            list_soup = BeautifulSoup(list_response.text, "html.parser")
            for link in list_soup.find_all("a", href=True):
                href = link["href"]
                if "cpu.php?" not in href:
                    continue
                name = normalize_cpu_name(link.get_text(" ", strip=True))
                if name and (name == target or target in name or name in target):
                    candidates.append(requests.compat.urljoin(base_url, href))

        # Убираем повторы, сохраняя порядок.
        candidates = list(dict.fromkeys(candidates))
        for cpu_page_url in candidates:
            page = requests.get(cpu_page_url, headers=headers, timeout=20)
            page.raise_for_status()
            page_soup = BeautifulSoup(page.text, "html.parser")
            page_text = page_soup.get_text(" ", strip=True)

            # Сверяем модель с заголовком и альтернативными названиями карточки.
            heading = page_soup.find(["h1", "h2"])
            heading_name = normalize_cpu_name(heading.get_text(" ", strip=True)) if heading else ""
            other_names_match = re.search(
                r"Other names\s*:\s*(.*?)(?:CPU First Seen|CPUmark|Overall Rank|$)",
                page_text,
                re.IGNORECASE,
            )
            aliases = normalize_cpu_name(other_names_match.group(1)) if other_names_match else ""
            if target not in heading_name and target not in aliases:
                continue

            tdp_match = re.search(
                r"Typical\s+TDP\s*:\s*(\d+(?:\.\d+)?)\s*W",
                page_text,
                re.IGNORECASE,
            )
            tdp = None
            if tdp_match:
                tdp = float(tdp_match.group(1))
                tdp = int(tdp) if tdp.is_integer() else tdp

            score = None
            score_div = page_soup.find("div", class_="right-desc")
            if score_div:
                score_match = re.search(r"(\d[\d,]*)", score_div.get_text(" ", strip=True))
                if score_match:
                    score = int(score_match.group(1).replace(",", ""))

            # Показываем адрес карточки один раз, независимо от числа извлечённых полей.
            print(f"📄 Страница процессора PassMark: {cpu_page_url}")
            if tdp is None:
                print("⚠️ Typical TDP на странице не найден")
            return score, tdp, "PassMark (Typical TDP)" if tdp is not None else None

        print("⚠️ Подходящая карточка процессора не найдена в PassMark")
        return None, None, None

    except requests.RequestException as error:
        print(f"⚠️ Не удалось получить данные с PassMark: {error}")
        return None, None, None


def calculate_index(info, passmark_score):
    """Вычисляет индекс и красиво выводит результаты в консоль."""

    def score_bar(value, width=20):
        filled = round(max(0, min(100, value)) / 100 * width)
        return "█" * filled + "░" * (width - filled)

    print("\n" + "═" * 48)
    print("             🖥️  ИНДЕКС ПРОИЗВОДИТЕЛЬНОСТИ ПК")
    print("═" * 48)

    print("\n🧩  ПРОЦЕССОР")
    print(f"    Модель:       {info['cpu_model']}")
    print(f"    Ядра / потоки: {info['cpu_cores']} / {info['cpu_threads']}")
    if info.get("cpu_tdp_w"):
        print(f"    ⚡ TDP:         {info['cpu_tdp_w']} Вт ({info.get('cpu_tdp_source', 'официальный сайт')})")
    else:
        print("    ⚡ TDP:         не найден на странице PassMark")

    print("\n🧠  ОПЕРАТИВНАЯ ПАМЯТЬ")
    print(f"    Объём:        {info['ram_total_gb']} ГБ")

    print("\n💾  НАКОПИТЕЛЬ")
    print(f"    Тип диска:    {info['disk_type']}")

    if passmark_score:
        print(f"\n🏁  PassMark CPU Mark: {passmark_score:,}".replace(",", " "))
        cpu_score = min(100, round((passmark_score / 50000) * 100))
        cpu_source = "PassMark"
    else:
        print("\n⚠️  PassMark не ответил — оценка CPU приблизительная")
        cpu_score = min(100, info["cpu_cores"] * 5)
        cpu_source = "по числу физических ядер"

    ram_gb = info["ram_total_gb"]
    if ram_gb >= 32:
        ram_score = 100
    elif ram_gb >= 16:
        ram_score = 85
    elif ram_gb >= 8:
        ram_score = 60
    elif ram_gb >= 4:
        ram_score = 35
    else:
        ram_score = 15

    disk_type = info["disk_type"].upper()
    if "SSD" in disk_type:
        disk_score = 100
    elif "HDD" in disk_type:
        disk_score = 40
    else:
        disk_score = 50

    total = round(cpu_score * 0.4 + ram_score * 0.3 + disk_score * 0.3)

    print("\n" + "─" * 48)
    print("📊  ОЦЕНКА КОМПЛЕКТУЮЩИХ")
    print("─" * 48)
    print(f"⚙️  CPU   {score_bar(cpu_score)}  {cpu_score:>3}/100")
    print(f"🧠  RAM   {score_bar(ram_score)}  {ram_score:>3}/100")
    print(f"💽  Диск  {score_bar(disk_score)}  {disk_score:>3}/100")
    print(f"\nℹ️  Оценка CPU: {cpu_source}")

    print("\n" + "═" * 48)
    print(f"🏆  ИТОГОВЫЙ ИНДЕКС:  {total:>3}/100")
    if total >= 80:
        verdict = "🚀 Отличная производительность"
    elif total >= 60:
        verdict = "👍 Хорошая производительность"
    elif total >= 40:
        verdict = "👌 Средняя производительность"
    else:
        verdict = "🐢 Базовая производительность"
    print(f"    {verdict}")
    print("═" * 48 + "\n")

if __name__ == "__main__":
    import multiprocessing
    multiprocessing.freeze_support()

    try:
        print("\\n" + "═" * 48, flush=True)
        print("       🖥️  АНАЛИЗ КОНФИГУРАЦИИ КОМПЬЮТЕРА", flush=True)
        print("═" * 48, flush=True)
        print("🔧 Сбор информации о процессоре, памяти и дисках...", flush=True)

        hardware = get_real_hardware_info()
        print(f"✅ Оборудование обнаружено: {hardware['cpu_model']}", flush=True)

        print("🌐 Поиск процессора и характеристик в базе PassMark...", flush=True)
        score, hardware["cpu_tdp_w"], hardware["cpu_tdp_source"] = get_passmark_cpu_data(hardware["cpu_model"])

        print("📊 Подготовка итогового индекса...", flush=True)
        calculate_index(hardware, score)
    except Exception as error:
        print(f"\\n❌ Произошла ошибка: {error}", flush=True)
        raise
    finally:
        try:
            input("\\nНажмите Enter, чтобы закрыть программу...")
        except EOFError:
            pass
