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


# Проверенные значения TDP для моделей, которые не удалось найти в базе PassMark.
# Источник для Intel Core i5-7400: Intel ARK, Product ID 97147 — 65 W.
CPU_TDP_FALLBACK = {
    "i5-7400": 65,
}


def get_cpu_tdp(cpu_model_name):
    """Ищет TDP процессора в списке PassMark Power Performance."""
    def normalize(value):
        value = value.lower().replace("(r)", "").replace("(tm)", "")
        value = re.sub(r"\s*@\s*.*$", "", value)
        return re.sub(r"[^a-z0-9]+", "", value)

    target = normalize(cpu_model_name)

    # Если модель есть в локальном списке проверенных характеристик, используем её.
    model_match = re.search(r"\\b(i[3579]-\\d{4,5}[a-z]{0,2})\\b", cpu_model_name, re.IGNORECASE)
    if model_match:
        known_tdp = CPU_TDP_FALLBACK.get(model_match.group(1).lower())
        if known_tdp:
            return known_tdp

    url = "https://www.cpubenchmark.net/power_performance.html"
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
    }

    try:
        response = requests.get(url, headers=headers, timeout=15)
        response.raise_for_status()
        soup = BeautifulSoup(response.text, "html.parser")
        cpu_list = soup.find("div", id="allcpu")
        if not cpu_list:
            return None

        for item in cpu_list.find_all("li"):
            name_tag = item.find("span", class_="prdname")
            details_tag = item.find("span", class_="more_details")
            if not name_tag or not details_tag:
                continue

            candidate = normalize(name_tag.get_text(" ", strip=True))
            if candidate != target and not (candidate in target or target in candidate):
                continue

            details = details_tag.get("onclick", "")
            values = re.split(r"\s*,\s*", details[2:-2]) if len(details) > 4 else []
            if len(values) > 7:
                tdp_text = values[7].strip().strip("\\'\\\"")
                try:
                    tdp = float(tdp_text)
                    if tdp > 0:
                        return int(tdp) if tdp.is_integer() else tdp
                except ValueError:
                    pass
        return None
    except requests.RequestException as error:
        print(f"Не удалось получить TDP с PassMark: {error}")
        return None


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
        print(f"    ⚡ TDP:         {info['cpu_tdp_w']} Вт (PassMark)")
    else:
        print("    ⚡ TDP:         нет данных в базе PassMark")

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
    hardware["cpu_tdp_w"] = get_cpu_tdp(hardware["cpu_model"])
    calculate_index(hardware, score)
