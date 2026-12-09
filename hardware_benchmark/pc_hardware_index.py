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
    """Нормализует название CPU для точного сопоставления с каталогами производителей."""
    value = value.lower().replace("(r)", "").replace("(tm)", "")
    value = re.sub(r"\([^)]*\)", " ", value)
    value = re.sub(r"\b(cpu|processor|with radeon graphics)\b", " ", value)
    value = re.sub(r"\b\d+[- ]core\b", " ", value)
    value = re.sub(r"\s*@\s*.*$", "", value)
    return re.sub(r"[^a-z0-9]+", "", value)


def extract_tdp_from_product_page(html):
    """Извлекает TDP / Processor Base Power со страницы спецификаций Intel."""
    soup = BeautifulSoup(html, "html.parser")
    text = soup.get_text(" ", strip=True)
    patterns = (
        r"\bTDP\b\s*[:|]?\s*(\d+(?:\.\d+)?)\s*W\b",
        r"\bProcessor Base Power\b\s*[:|]?\s*(\d+(?:\.\d+)?)\s*W\b",
    )
    for pattern in patterns:
        match = re.search(pattern, text, re.IGNORECASE)
        if match:
            value = float(match.group(1))
            return int(value) if value.is_integer() else value
    return None


def get_intel_tdp(cpu_model_name, session):
    """Ищет точную модель на официальном Intel.com и читает её ARK-спецификацию."""
    # Intel.com search выдаёт ссылки на официальные страницы SKU.
    search_url = "https://www.intel.com/content/www/us/en/search.html"
    search_name = cpu_model_name.replace("(R)", "").replace("(TM)", "")
    search_name = re.sub(r"\bCPU\b", "", search_name, flags=re.IGNORECASE)
    search_name = re.sub(r"\s*@\s*.*$", "", search_name).strip()
    params = {"q": search_name, "ws": "products"}
    response = session.get(search_url, params=params, timeout=20)
    response.raise_for_status()
    soup = BeautifulSoup(response.text, "html.parser")

    target = normalize_cpu_name(cpu_model_name)
    product_urls = []
    for link in soup.find_all("a", href=True):
        href = link["href"]
        label = link.get_text(" ", strip=True)
        if "/products/sku/" not in href and "/ark/products/" not in href:
            continue
        if target and target not in normalize_cpu_name(label):
            continue
        product_urls.append(requests.compat.urljoin(response.url, href))

    # Некоторые страницы поиска возвращают ссылки без текста — проверяем
    # только найденные официальные SKU, а совпадение подтверждаем на самой странице.
    for product_url in dict.fromkeys(product_urls):
        product_response = session.get(product_url, timeout=20)
        product_response.raise_for_status()
        product_soup = BeautifulSoup(product_response.text, "html.parser")
        page_name = product_soup.title.get_text(" ", strip=True) if product_soup.title else ""
        if target and target not in normalize_cpu_name(page_name):
            continue
        tdp = extract_tdp_from_product_page(product_response.text)
        if tdp is not None:
            return tdp
    return None


def get_amd_tdp(cpu_model_name, session):
    """Запрашивает точную модель через официальный AMD Product Specifications."""
    url = "https://www.amd.com/en/products/specifications/processors.html"
    clean_name = cpu_model_name.replace("(R)", "").replace("(TM)", "")
    clean_name = re.sub(r"\b\d+[- ]core\b", "", clean_name, flags=re.IGNORECASE)
    clean_name = re.sub(r"\b(processor|cpu|with radeon graphics)\b", "", clean_name, flags=re.IGNORECASE)
    clean_name = re.sub(r"\s*@\s*.*$", "", clean_name).strip()
    response = session.get(url, params={"product-0": clean_name}, timeout=25)
    response.raise_for_status()
    soup = BeautifulSoup(response.text, "html.parser")
    target = normalize_cpu_name(cpu_model_name)

    # В режиме сравнения AMD выводит название и Default TDP отдельными строками.
    for table in soup.find_all("table"):
        selected_name = None
        for row in table.find_all("tr"):
            cells = [cell.get_text(" ", strip=True) for cell in row.find_all(["th", "td"])]
            if len(cells) < 2:
                continue
            label = cells[0].strip().lower()
            if label == "name":
                selected_name = cells[1]
            elif label == "default tdp" and selected_name:
                if normalize_cpu_name(selected_name) != target:
                    continue
                match = re.search(r"(\d+(?:\.\d+)?)\s*W\b", cells[1], re.IGNORECASE)
                if match:
                    value = float(match.group(1))
                    return int(value) if value.is_integer() else value

    # Резервный разбор каталога в виде обычной таблицы.
    for table in soup.find_all("table"):
        rows = table.find_all("tr")
        if not rows:
            continue
        headers = [cell.get_text(" ", strip=True).lower() for cell in rows[0].find_all(["th", "td"])]
        name_index = next((i for i, h in enumerate(headers) if h == "name"), None)
        tdp_index = next((i for i, h in enumerate(headers) if "default tdp" in h), None)
        if name_index is None or tdp_index is None:
            continue
        for row in rows[1:]:
            cells = row.find_all(["td", "th"])
            if max(name_index, tdp_index) >= len(cells):
                continue
            if normalize_cpu_name(cells[name_index].get_text(" ", strip=True)) != target:
                continue
            match = re.search(r"(\d+(?:\.\d+)?)\s*W\b", cells[tdp_index].get_text(" ", strip=True), re.IGNORECASE)
            if match:
                value = float(match.group(1))
                return int(value) if value.is_integer() else value
    return None

def get_cpu_tdp(cpu_model_name):
    """Определяет производителя и получает TDP только из официального каталога."""
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
    }
    try:
        with requests.Session() as session:
            session.headers.update(headers)
            model = cpu_model_name.lower()
            if "intel" in model:
                print("🔎 Ищу TDP в официальном каталоге Intel ARK...")
                value = get_intel_tdp(cpu_model_name, session)
                return (value, "Intel ARK") if value is not None else (None, None)
            if "amd" in model or "ryzen" in model or "athlon" in model or "epyc" in model:
                print("🔎 Ищу TDP в официальном каталоге AMD...")
                value = get_amd_tdp(cpu_model_name, session)
                return (value, "AMD") if value is not None else (None, None)
            print("⚠️ Производитель CPU не распознан — TDP не запрашивался")
            return None, None
    except requests.RequestException as error:
        print(f"⚠️ Не удалось получить TDP с сайта производителя: {error}")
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
        print("    ⚡ TDP:         не найден на официальном сайте производителя")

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
