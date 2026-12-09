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


def calculate_index(info, passmark_score):
    """Вычисляет итоговый индекс производительности."""
    print("\n--- Результаты ---")
    print(
        f"Процессор: {info['cpu_model']} "
        f"({info['cpu_cores']} ядер / {info['cpu_threads']} потоков)"
    )
    print(f"Память: {info['ram_total_gb']} ГБ")
    print(f"Диск: {info['disk_type']}")

    if passmark_score:
        print(f"PassMark CPU Mark: {passmark_score}")
        cpu_score = min(100, round((passmark_score / 50000) * 100))
    else:
        print("PassMark рейтинг не найден. Используем приблизительную оценку.")
        cpu_score = min(100, info["cpu_cores"] * 5)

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

    print(f"\nОценка CPU (из 100): {cpu_score}")
    print(f"Оценка RAM (из 100): {ram_score}")
    print(f"Оценка диска (из 100): {disk_score}")
    print(f"ИТОГОВЫЙ ИНДЕКС: {total}/100")


if __name__ == "__main__":
    hardware = get_real_hardware_info()
    score = get_passmark_score(hardware["cpu_model"])
    calculate_index(hardware, score)
