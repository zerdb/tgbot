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


def get_passmark_score(cpu_model_name):
    """Ищет процессор на сайте PassMark и возвращает найденный CPU Mark."""
    search_name = (
        cpu_model_name.replace("(R)", "")
        .replace("(TM)", "")
        .replace("CPU", "")
        .split("@")[0]
        .strip()
    )
    url = "https://www.cpubenchmark.net/cpu_list.php"
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
    }

    try:
        print(f"Поиск на PassMark: {search_name}...")
        response = requests.get(url, headers=headers, timeout=15)
        response.raise_for_status()
        soup = BeautifulSoup(response.text, "html.parser")

        for link in soup.find_all("a", href=True):
            link_text = link.get_text(strip=True)
            if search_name.lower() in link_text.lower():
                href = link["href"]
                cpu_page_url = (
                    href if href.startswith("http")
                    else requests.compat.urljoin("https://www.cpubenchmark.net/", href)
                )
                print(f"Найдена страница: {cpu_page_url}")

                cpu_page = requests.get(cpu_page_url, headers=headers, timeout=15)
                cpu_page.raise_for_status()
                cpu_soup = BeautifulSoup(cpu_page.text, "html.parser")

                score_div = cpu_soup.find("div", class_="right-desc")
                if score_div:
                    match = re.search(r"(\d[\d,]*)", score_div.get_text(" ", strip=True))
                    if match:
                        return int(match.group(1).replace(",", ""))

        return None
    except requests.RequestException as error:
        print(f"Ошибка при запросе к PassMark: {error}")
        return None


def normalize_cpu_name(value):
    """Нормализует название CPU, убирая брендовые маркеры и частоту."""
    value = value.lower().replace("(r)", " ").replace("(tm)", " ")
    value = re.sub(r"\\([^)]*\\)", " ", value)
    value = re.sub(r"\\b(cpu|processor)\\b", " ", value)
    value = re.sub(r"\\s*@\\s*.*$", "", value)
    return re.sub(r"[^a-z0-9]+", "", value)


def get_passmark_cpu_page(cpu_model_name):
    """Находит страницу модели PassMark и проверяет её по названию/Other names."""
    base_url = "https://www.cpubenchmark.net/"
    target = normalize_cpu_name(cpu_model_name)
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
    }

    response = requests.get(
        requests.compat.urljoin(base_url, "cpu_list.php"),
        headers=headers,
        timeout=20,
    )
    response.raise_for_status()
    soup = BeautifulSoup(response.text, "html.parser")

    candidates = []
    for link in soup.find_all("a", href=True):
        link_name = normalize_cpu_name(link.get_text(" ", strip=True))
        if not link_name:
            continue
        if link_name == target:
            candidates.insert(0, link)
        elif target in link_name or link_name in target:
            candidates.append(link)

    checked_urls = set()
    for link in candidates:
        page_url = requests.compat.urljoin(base_url, link["href"])
        if page_url in checked_urls:
            continue
        checked_urls.add(page_url)

        page = requests.get(page_url, headers=headers, timeout=20)
        page.raise_for_status()
        page_text = BeautifulSoup(page.text, "html.parser").get_text(" ", strip=True)
        normalized_page = normalize_cpu_name(page_text)

        # PassMark включает OEM/системные варианты в строку Other names.
        # Проверяем всю страницу, а не только заголовок ссылки из общего списка.
        if target and target in normalized_page:
            return page_url, page_text

    return None, None


def get_cpu_tdp(cpu_model_name):
    """Получает Typical TDP со страницы конкретного CPU на PassMark."""
    try:
        print("🔎 Ищу страницу процессора в базе PassMark...")
        cpu_page_url, page_text = get_passmark_cpu_page(cpu_model_name)

        if not cpu_page_url:
            print("⚠️ Модель и её альтернативное название не найдены в PassMark")
            return None, None

        print(f"📄 Страница процессора: {cpu_page_url}")
        match = re.search(
            r"\\bTypical\\s+TDP\\s*:\\s*(\\d+(?:\\.\\d+)?)\\s*W\\b",
            page_text,
            re.IGNORECASE,
        )
        if not match:
            print("⚠️ На странице PassMark поле Typical TDP не найдено")
            return None, None

        value = float(match.group(1))
        value = int(value) if value.is_integer() else value
        return value, "PassMark (Typical TDP)"

    except requests.RequestException as error:
        print(f"⚠️ Не удалось получить TDP с PassMark: {error}")
        return None, None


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
    hardware = get_real_hardware_info()
    score = get_passmark_score(hardware["cpu_model"])
    hardware["cpu_tdp_w"], hardware["cpu_tdp_source"] = get_cpu_tdp(hardware["cpu_model"])
    calculate_index(hardware, score)
