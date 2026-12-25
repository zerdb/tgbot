import argparse
import base64
import mimetypes
import os
import re
import sys
import threading
import time
import tkinter as tk
from pathlib import Path
from tkinter import filedialog, messagebox, ttk
from urllib.parse import urljoin, urlparse, urlsplit, urlunsplit

import requests
from bs4 import BeautifulSoup
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry


PAGE_URL = "https://smtp.bz/"
SAVE_DIR = "downloaded_images"
SAVE_HTML = True
USE_PROXY = False
UPGRADE_URLS = True
DELAY = 0.3
MAX_IMAGES = 10000

SRC_PRIORITY = [
    "data-full", "data-original", "data-large", "data-hi-res",
    "data-original-src", "srcset", "data-srcset",
    "data-src", "data-lazy-src", "data-image", "src",
]
IMAGE_EXTENSIONS = {
    ".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp",
    ".svg", ".avif", ".tif", ".tiff", ".ico",
}


def pick_best_url(tag):
    for attr in SRC_PRIORITY:
        value = tag.get(attr)
        if not value:
            continue
        if attr in {"srcset", "data-srcset"}:
            candidate = parse_srcset(value)
            if candidate:
                return candidate
            continue
        return value.strip()
    return None


def parse_srcset(value):
    """Возвращает URL самого крупного варианта из srcset."""
    candidates = []
    for item in (value or "").split(","):
        parts = item.strip().split()
        if not parts:
            continue
        score = 0.0
        if len(parts) > 1:
            descriptor = parts[1].lower()
            match = re.fullmatch(r"(\d+(?:\.\d+)?)w", descriptor)
            if match:
                score = float(match.group(1))
            else:
                match = re.fullmatch(r"(\d+(?:\.\d+)?)x", descriptor)
                if match:
                    score = float(match.group(1)) * 10000
        candidates.append((score, parts[0]))
    return max(candidates, key=lambda item: item[0])[1] if candidates else None


def is_direct_image_url(url):
    if not url:
        return False
    path = urlparse(url).path.lower()
    return (
        path.endswith(tuple(IMAGE_EXTENSIONS))
        or "/zoom/" in path
    )


def linked_full_image_url(img, base_url):
    """Ищет прямую ссылку на оригинал в ссылке-обёртке картинки."""
    link = img.find_parent("a", href=True)
    if not link:
        return None
    href = urljoin(base_url, link.get("href", "").strip())
    if urlparse(href).scheme in {"http", "https"} and is_direct_image_url(href):
        return href
    return None


def image_variant_key(url):
    """Сводит zoom/print/main одного файла к общему ключу для выбора одного оригинала."""
    path = urlparse(url).path
    path = re.sub(r"/(zoom|print|main|small|thumb|preview)/", "/__image_variant__/", path, flags=re.I)
    return path.lower()


def extract_picture_urls(soup):
    urls = []
    for source in soup.find_all("source"):
        for attr in ("srcset", "data-srcset", "data-src", "src"):
            value = source.get(attr)
            if not value:
                continue
            candidate = parse_srcset(value) if attr in {"srcset", "data-srcset"} else value.strip()
            if candidate:
                urls.append(candidate)
            break
    return urls


def extract_css_urls(soup):
    pattern = re.compile(r"url\(\s*[\"']?([^\"')]+)[\"']?\s*\)", re.I)
    urls = []
    for tag in soup.find_all(style=True):
        urls.extend(m.group(1).strip() for m in pattern.finditer(tag["style"]))
    for style in soup.find_all("style"):
        urls.extend(m.group(1).strip() for m in pattern.finditer(style.get_text()))
    return urls


def upgrade_url(url):
    if not UPGRADE_URLS:
        return url
    parts = urlsplit(url)
    query = re.sub(r"[?&](w|h|width|height|size|resize)=\d+", "", parts.query)
    url = urlunsplit((parts.scheme, parts.netloc, parts.path, query, ""))
    replacements = [
        (r"/thumb(s)?/", "/"), (r"/small/", "/"), (r"/preview/", "/"),
        (r"/\d+x\d+/", "/"), (r"/\d+/\d+/", "/"),
        (r"_(thumb|small|mini|preview)(\.[a-z]+)$", r"\2"),
        (r"-thumb(\.[a-z]+)$", r"\1"),
        (r"-small(\.[a-z]+)$", r"\1"),
        (r"-preview(\.[a-z]+)$", r"\1"),
    ]
    for pattern, replacement in replacements:
        upgraded = re.sub(pattern, replacement, url, flags=re.I)
        if upgraded != url:
            return upgraded
    return url


def safe_filename(url, index, content_type="", jpeg_only=False):
    name = os.path.basename(urlparse(url).path).split("?")[0]
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name).strip(" .")
    base, ext = os.path.splitext(name)
    ext = ext.lower()
    if jpeg_only:
        ext = ".jpg"
    if ext not in IMAGE_EXTENSIONS:
        ext = mimetypes.guess_extension(content_type.split(";", 1)[0].lower()) or ""
        if ext == ".jpe":
            ext = ".jpg"
        if ext not in IMAGE_EXTENSIONS:
            ext = ".jpg"
    base = (base or f"image_{index}")[:100]
    return f"{base}{ext}"


def unique_path(path):
    if not os.path.exists(path):
        return path
    base, ext = os.path.splitext(path)
    n = 2
    while os.path.exists(f"{base}_{n}{ext}"):
        n += 1
    return f"{base}_{n}{ext}"


def build_session(referer):
    session = requests.Session()
    retry = Retry(
        total=3,
        connect=3,
        read=3,
        backoff_factor=1,
        status_forcelist=[429, 500, 502, 503, 504],
        allowed_methods=frozenset({"GET", "HEAD"}),
        respect_retry_after_header=True,
    )
    adapter = HTTPAdapter(max_retries=retry, pool_connections=10, pool_maxsize=10)
    session.mount("http://", adapter)
    session.mount("https://", adapter)
    session.headers.update({
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) "
            "Chrome/120.0.0.0 Safari/537.36"
        ),
        "Referer": referer,
        "Accept": (
            "text/html,application/xhtml+xml,application/xml;q=0.9,"
            "image/avif,image/webp,*/*;q=0.8"
        ),
        "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.8",
    })
    if not USE_PROXY:
        session.trust_env = False
    return session


def save_base64(data_uri, save_path, index, jpeg_only=True):
    try:
        header, encoded = data_uri.split(",", 1)
        match = re.search(r"data:image/([\w.+-]+)", header, re.I)
        image_type = match.group(1).lower() if match else "png"
        if jpeg_only and image_type not in {"jpg", "jpeg"}:
            return None, -1
        ext = "." + image_type
        if ext == ".jpeg":
            ext = ".jpg"
        if ext not in IMAGE_EXTENSIONS:
            ext = ".png"
        raw = base64.b64decode(encoded, validate=False)
        if not raw:
            return None, 0
        path = unique_path(os.path.join(save_path, f"embedded_{index}{ext}"))
        with open(path, "wb") as file:
            file.write(raw)
        return os.path.basename(path), len(raw)
    except (ValueError, OSError):
        return None, 0


def is_image_response(response, url):
    content_type = response.headers.get("Content-Type", "").lower()
    ext = os.path.splitext(urlparse(url).path)[1].lower()
    return (
        content_type.startswith("image/")
        or "octet-stream" in content_type
        or ext in IMAGE_EXTENSIONS
    )


def is_jpeg_response(response, url):
    content_type = response.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
    ext = os.path.splitext(urlparse(url).path)[1].lower()
    if content_type == "image/jpeg":
        return True
    if content_type and content_type != "application/octet-stream":
        return False
    return ext in {".jpg", ".jpeg"}


def download_one(session, url, save_path, index, referer, jpeg_only=True):
    candidates = [upgrade_url(url)]
    if candidates[0] != url:
        candidates.append(url)

    last_error = None
    skipped_non_jpeg = False

    for candidate in candidates:
        try:
            response = session.get(
                candidate,
                timeout=(5, 30),
                stream=True,
                headers={"Referer": referer},
            )
            response.raise_for_status()

            if not is_image_response(response, candidate):
                response.close()
                continue

            if jpeg_only and not is_jpeg_response(response, candidate):
                response.close()
                skipped_non_jpeg = True
                continue

            path = unique_path(
                os.path.join(
                    save_path,
                    safe_filename(
                        candidate,
                        index,
                        response.headers.get("Content-Type", ""),
                        jpeg_only=jpeg_only,
                    ),
                )
            )

            size = 0
            with open(path, "wb") as file:
                for chunk in response.iter_content(16384):
                    if chunk:
                        file.write(chunk)
                        size += len(chunk)
            response.close()

            if size == 0:
                try:
                    os.remove(path)
                except OSError:
                    pass
                continue

            return os.path.basename(path), size

        except (requests.RequestException, OSError) as error:
            last_error = error

    if last_error:
        raise last_error
    return (None, -1) if skipped_non_jpeg else (None, 0)


def collect_detail_page_urls(soup, page_url):
    """Находит страницы отдельных изображений, на которые ведут карточки каталога."""
    page_host = urlparse(page_url).netloc.lower()
    result = []
    seen = set()

    for img in soup.find_all("img"):
        link = img.find_parent("a", href=True)
        if not link:
            continue
        target = urljoin(page_url, link.get("href", "").strip())
        parsed = urlparse(target)
        if parsed.scheme not in {"http", "https"}:
            continue
        if parsed.netloc.lower() != page_host or is_direct_image_url(target):
            continue
        if parsed.path in {"", "/"} or target.rstrip("/") == page_url.rstrip("/"):
            continue
        if target not in seen:
            seen.add(target)
            result.append(target)

    return result


def collect_urls(soup, base_url):
    raw_urls = []

    # На страницах отдельной картинки ссылки на /zoom/, /print/ или другие
    # прямые файлы могут быть отдельными кнопками «Скачать», а не img.src.
    linked_images = []
    for link in soup.find_all("a", href=True):
        href = urljoin(base_url, link.get("href", "").strip())
        if is_direct_image_url(href):
            path = urlparse(href).path.lower()
            priority = 0 if "/zoom/" in path else 1 if "/print/" in path else 2
            linked_images.append((priority, href))
    # Для одного изображения берём только лучший вариант: zoom > print > main.
    best_linked_images = {}
    for priority, href in sorted(linked_images, key=lambda item: item[0]):
        best_linked_images.setdefault(image_variant_key(href), href)
    raw_urls.extend(best_linked_images.values())

    for img in soup.find_all("img"):
        # Сначала берём прямой оригинал, если он указан ссылкой на картинке.
        full_url = linked_full_image_url(img, base_url)
        if full_url:
            raw_urls.append(full_url)
            continue

        # Если миниатюра ведёт на страницу отдельной картинки, не скачиваем её:
        # сначала загрузим страницу и поищем оригинал там.
        link = img.find_parent("a", href=True)
        if link:
            target = urljoin(base_url, link.get("href", "").strip())
            if not is_direct_image_url(target):
                continue

        raw = pick_best_url(img)
        if raw:
            raw_urls.append(raw)

    raw_urls.extend(extract_picture_urls(soup))
    raw_urls.extend(extract_css_urls(soup))

    result = []
    seen = set()

    for raw in raw_urls:
        if raw.startswith("data:"):
            key = raw
        else:
            full = urljoin(base_url, raw)
            if urlparse(full).scheme not in {"http", "https"}:
                continue
            key = full

        if key not in seen:
            seen.add(key)
            result.append(key)

    return result


def site_folder_name(url):
    host = urlparse(url).netloc.lower().split(":")[0]
    if host.startswith("www."):
        host = host[4:]
    host = re.sub(r"[^\w.-]", "_", host)
    return host or "unknown_site"


def download_images(
    page_url,
    output_dir,
    limit=MAX_IMAGES,
    delay=DELAY,
    save_html=True,
    no_upgrade=False,
    log=None,
    progress=None,
    jpeg_only=True,
):
    parsed = urlparse(page_url)

    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise ValueError(f"Некорректный URL: {page_url}")

    global UPGRADE_URLS
    old_upgrade = UPGRADE_URLS
    UPGRADE_URLS = not no_upgrade

    max_images = None if limit == 0 else max(limit, 0)
    delay = max(delay, 0)
    base_url = f"{parsed.scheme}://{parsed.netloc}/"
    save_path = os.path.join(output_dir, site_folder_name(page_url))
    os.makedirs(save_path, exist_ok=True)

    session = build_session(page_url)

    def write_log(text):
        if log:
            log(text)

    try:
        write_log(f"🌐 Загружаем страницу: {page_url}")
        response = session.get(page_url, timeout=(10, 30))
        response.raise_for_status()

        if not response.encoding or response.encoding.lower() == "iso-8859-1":
            response.encoding = response.apparent_encoding or "utf-8"

        html = response.text
        write_log(f"✅ HTML получен: {len(html)} символов")

        if save_html:
            with open(
                os.path.join(save_path, "page.html"),
                "w",
                encoding="utf-8",
            ) as file:
                file.write(html)

        soup = BeautifulSoup(html, "html.parser")

        # Каталоги часто содержат только миниатюры-ссылки на отдельные страницы.
        # Открываем эти страницы и собираем прямые ссылки на качественные файлы.
        detail_pages = collect_detail_page_urls(soup, page_url)
        if max_images is not None:
            detail_pages = detail_pages[:max_images]
        write_log(f"🔎 Найдено страниц отдельных изображений: {len(detail_pages)}")

        urls = []
        seen_urls = set()
        for page_index, detail_url in enumerate(detail_pages, 1):
            try:
                detail_response = session.get(detail_url, timeout=(10, 30))
                detail_response.raise_for_status()
                if not detail_response.encoding or detail_response.encoding.lower() == "iso-8859-1":
                    detail_response.encoding = detail_response.apparent_encoding or "utf-8"
                detail_soup = BeautifulSoup(detail_response.text, "html.parser")
                for image_url in collect_urls(detail_soup, detail_url):
                    if image_url not in seen_urls:
                        seen_urls.add(image_url)
                        urls.append(image_url)
                detail_response.close()
                write_log(f"  📄 Страница изображения [{page_index}/{len(detail_pages)}]")
            except requests.RequestException as error:
                write_log(f"  ⚠️ Не открылась страница [{page_index}]: {error}")

            if delay:
                time.sleep(delay)

        # Если страница не содержит карточек-ссылок, используем изображения самой страницы.
        if not detail_pages:
            urls = collect_urls(soup, base_url)
        else:
            # Дополняем результат прямыми изображениями страницы, но не её миниатюрами.
            for image_url in collect_urls(soup, base_url):
                if image_url not in seen_urls:
                    seen_urls.add(image_url)
                    urls.append(image_url)

        if max_images is not None:
            urls = urls[:max_images]

        total = len(urls)
        write_log(f"🔍 Найдено уникальных источников: {total}")
        write_log(f"📂 Папка: {os.path.abspath(save_path)}")

        downloaded = 0
        failed = 0
        skipped = 0

        for index, raw_url in enumerate(urls, 1):
            try:
                if raw_url.startswith("data:"):
                    filename, size = save_base64(raw_url, save_path, index, jpeg_only=jpeg_only)
                else:
                    filename, size = download_one(
                        session,
                        raw_url,
                        save_path,
                        index,
                        page_url,
                        jpeg_only=jpeg_only,
                    )

                if filename:
                    downloaded += 1
                    write_log(
                        f"✅ [{index}/{total}] {filename} "
                        f"({size // 1024} КБ)"
                    )
                elif size == -1:
                    skipped += 1
                    write_log(f"⏭️ [{index}/{total}] Пропущено: не JPG/JPEG")
                else:
                    failed += 1
                    write_log(f"⚠️ [{index}/{total}] Не удалось скачать")

            except (requests.RequestException, OSError) as error:
                failed += 1
                write_log(
                    f"⚠️ [{index}/{total}] "
                    f"{type(error).__name__}: {error}"
                )

            if progress:
                progress(index, total)

            if delay:
                time.sleep(delay)

        write_log("")
        write_log("📊 Итог:")
        write_log(f"   ✅ Скачано: {downloaded}")
        write_log(f"   ⏭️ Пропущено не JPG/JPEG: {skipped}")
        write_log(f"   ⚠️ Ошибок: {failed}")
        write_log(f"   📂 {os.path.abspath(save_path)}")

        return downloaded, failed, save_path

    finally:
        UPGRADE_URLS = old_upgrade
        session.close()


def parse_args():
    parser = argparse.ArgumentParser(
        description="Скачивание изображений со страницы"
    )
    parser.add_argument("url", nargs="?", default=PAGE_URL)
    parser.add_argument("--output", default=SAVE_DIR)
    parser.add_argument("--limit", type=int, default=MAX_IMAGES)
    parser.add_argument("--delay", type=float, default=DELAY)
    parser.add_argument("--no-html", action="store_true")
    parser.add_argument("--no-upgrade", action="store_true")
    parser.add_argument("--all-formats", action="store_true",
                        help="Скачивать изображения всех поддерживаемых форматов")
    return parser.parse_args()


class ImageDownloaderApp:
    def __init__(self, root):
        self.root = root
        self.root.title("TGBOT • Image Downloader")
        self.root.geometry("760x620")
        self.root.minsize(680, 520)
        self.root.configure(bg="#ffffff")
        self.running = False

        self.url_var = tk.StringVar(value=PAGE_URL)
        self.output_var = tk.StringVar(
            value=str(Path.cwd() / SAVE_DIR)
        )
        self.limit_var = tk.StringVar(value=str(MAX_IMAGES))
        self.delay_var = tk.StringVar(value=str(DELAY))
        self.jpeg_only_var = tk.BooleanVar(value=True)
        self.status_var = tk.StringVar(value="Готово к скачиванию")

        self.build_ui()

    def build_ui(self):
        header = tk.Frame(self.root, bg="#ffffff")
        header.pack(fill="x", padx=28, pady=(24, 14))

        tk.Label(
            header,
            text="IMAGE DOWNLOADER",
            font=("Segoe UI", 22, "bold"),
            fg="#111827",
            bg="#ffffff",
        ).pack(anchor="w")

        tk.Label(
            header,
            text="Скачать изображения со страницы",
            font=("Segoe UI", 10),
            fg="#6b7280",
            bg="#ffffff",
        ).pack(anchor="w", pady=(2, 0))

        card = tk.Frame(self.root, bg="#f3f4f6")
        card.pack(fill="both", expand=True, padx=28, pady=(0, 24))

        fields = tk.Frame(card, bg="#f3f4f6")
        fields.pack(fill="x", padx=22, pady=(20, 10))

        self.add_entry(fields, "URL страницы", self.url_var, 0)

        output_row = tk.Frame(fields, bg="#f3f4f6")
        output_row.grid(row=1, column=0, columnspan=3, sticky="ew", pady=(10, 0))
        output_row.columnconfigure(1, weight=1)

        tk.Label(
            output_row,
            text="Папка",
            width=14,
            anchor="w",
            fg="#374151",
            bg="#f3f4f6",
            font=("Segoe UI", 10),
        ).grid(row=0, column=0)

        tk.Entry(
            output_row,
            textvariable=self.output_var,
            font=("Segoe UI", 10),
            bg="#ffffff",
            fg="#111827",
            insertbackground="#111827",
            relief="flat",
        ).grid(row=0, column=1, sticky="ew", padx=8)

        tk.Button(
            output_row,
            text="Обзор",
            command=self.choose_folder,
            font=("Segoe UI", 9),
            fg="#111827",
            bg="#ffffff",
            activebackground="#e5e7eb",
            relief="flat",
            bd=0,
            cursor="hand2",
            padx=12,
        ).grid(row=0, column=2)

        options = tk.Frame(fields, bg="#f3f4f6")
        options.grid(row=2, column=0, columnspan=3, sticky="w", pady=(12, 0))

        self.add_small_entry(options, "Лимит", self.limit_var, 0)
        self.add_small_entry(options, "Задержка", self.delay_var, 1)

        tk.Checkbutton(
            options, text="Только JPG / JPEG",
            variable=self.jpeg_only_var, onvalue=True, offvalue=False,
            fg="#374151", bg="#f3f4f6", activebackground="#f3f4f6",
            selectcolor="#ffffff", font=("Segoe UI", 9),
        ).grid(row=0, column=5, padx=(10, 0))

        tk.Label(
            options,
            text="0 = без лимита",
            fg="#6b7280",
            bg="#f3f4f6",
            font=("Segoe UI", 9),
        ).grid(row=0, column=4, padx=(8, 0))

        fields.columnconfigure(1, weight=1)

        actions = tk.Frame(card, bg="#f3f4f6")
        actions.pack(fill="x", padx=22, pady=(4, 12))

        self.start_button = tk.Button(
            actions,
            text="⬇  Скачать изображения",
            command=self.start_download,
            font=("Segoe UI", 10, "bold"),
            fg="#111827",
            bg="#2563eb",
            activebackground="#3b82f6",
            relief="flat",
            bd=0,
            cursor="hand2",
            padx=18,
            pady=8,
        )
        self.start_button.pack(side="left")

        tk.Button(
            actions,
            text="Очистить лог",
            command=self.clear_log,
            font=("Segoe UI", 9),
            fg="#111827",
            bg="#ffffff",
            activebackground="#e5e7eb",
            relief="flat",
            bd=0,
            cursor="hand2",
            padx=14,
            pady=8,
        ).pack(side="left", padx=8)

        style = ttk.Style(self.root)
        if "clam" in style.theme_names():
            style.theme_use("clam")
        style.configure("Light.Horizontal.TProgressbar", troughcolor="#e5e7eb", background="#2563eb", bordercolor="#e5e7eb", lightcolor="#2563eb", darkcolor="#2563eb")
        self.progress = ttk.Progressbar(
            actions,
            style="Light.Horizontal.TProgressbar",
            mode="determinate",
            length=220,
        )
        self.progress.pack(side="right", padx=(10, 0))

        log_frame = tk.Frame(card, bg="#ffffff")
        log_frame.pack(fill="both", expand=True, padx=22, pady=(0, 14))

        self.log = tk.Text(
            log_frame,
            bg="#ffffff",
            fg="#374151",
            insertbackground="#111827",
            relief="flat",
            bd=0,
            font=("Consolas", 9),
            wrap="word",
            padx=12,
            pady=10,
        )
        log_scroll = tk.Scrollbar(
            log_frame,
            orient="vertical",
            command=self.log.yview,
            bg="#ffffff", activebackground="#e5e7eb", troughcolor="#f3f4f6", highlightthickness=0, bd=0,
        )
        self.log.configure(yscrollcommand=log_scroll.set)

        self.log.pack(side="left", fill="both", expand=True)
        log_scroll.pack(side="right", fill="y")

        tk.Label(
            self.root,
            textvariable=self.status_var,
            font=("Segoe UI", 9),
            fg="#6b7280",
            bg="#ffffff",
        ).pack(pady=(0, 12))

    def add_entry(self, parent, label, variable, row):
        parent.columnconfigure(1, weight=1)

        tk.Label(
            parent,
            text=label,
            width=14,
            anchor="w",
            fg="#374151",
            bg="#f3f4f6",
            font=("Segoe UI", 10),
        ).grid(row=row, column=0, sticky="w")

        tk.Entry(
            parent,
            textvariable=variable,
            font=("Segoe UI", 10),
            bg="#ffffff",
            fg="#111827",
            insertbackground="#111827",
            relief="flat",
        ).grid(row=row, column=1, columnspan=2, sticky="ew", padx=(8, 0))

    def add_small_entry(self, parent, label, variable, column):
        tk.Label(
            parent,
            text=label,
            fg="#374151",
            bg="#f3f4f6",
            font=("Segoe UI", 9),
        ).grid(row=0, column=column * 2)

        tk.Entry(
            parent,
            textvariable=variable,
            width=9,
            font=("Segoe UI", 9),
            bg="#ffffff",
            fg="#111827",
            insertbackground="#111827",
            relief="flat",
        ).grid(row=0, column=column * 2 + 1, padx=(5, 12))

    def choose_folder(self):
        folder = filedialog.askdirectory(
            title="Выберите папку для скачивания"
        )
        if folder:
            self.output_var.set(folder)

    def append_log(self, text):
        self.root.after(0, self._append_log, text)

    def _append_log(self, text):
        self.log.insert("end", text + "\n")
        self.log.see("end")

    def update_progress(self, current, total):
        self.root.after(
            0,
            lambda: self.progress.configure(
                maximum=max(total, 1),
                value=current,
            ),
        )

    def clear_log(self):
        self.log.delete("1.0", "end")

    def start_download(self):
        if self.running:
            return

        url = self.url_var.get().strip()
        output = self.output_var.get().strip()

        try:
            limit = int(self.limit_var.get())
            delay = float(self.delay_var.get())
            if limit < 0 or delay < 0:
                raise ValueError
        except ValueError:
            messagebox.showerror(
                "Ошибка",
                "Лимит должен быть целым числом >= 0, "
                "задержка — числом >= 0.",
            )
            return

        parsed = urlparse(url)
        if parsed.scheme not in {"http", "https"} or not parsed.netloc:
            messagebox.showerror(
                "Ошибка",
                "Введите корректный URL, например https://example.com",
            )
            return

        if not output:
            messagebox.showerror("Ошибка", "Выберите папку для сохранения.")
            return

        self.running = True
        self.start_button.configure(
            text="⏳  Скачивание...",
            state="disabled",
        )
        self.progress.configure(value=0, maximum=1)
        self.status_var.set("Загрузка страницы...")

        worker = threading.Thread(
            target=self.run_worker,
            args=(url, output, limit, delay, self.jpeg_only_var.get()),
            daemon=True,
        )
        worker.start()

    def run_worker(self, url, output, limit, delay, jpeg_only=True):
        try:
            downloaded, failed, save_path = download_images(
                page_url=url,
                output_dir=output,
                limit=limit,
                delay=delay,
                jpeg_only=jpeg_only,
                log=self.append_log,
                progress=self.update_progress,
            )
            self.root.after(
                0,
                lambda: self.finish(
                    f"Готово: скачано {downloaded}, ошибок {failed}\n"
                    f"Папка: {os.path.abspath(save_path)}"
                ),
            )
        except Exception as error:
            self.append_log(f"❌ Критическая ошибка: {type(error).__name__}: {error}")
            self.root.after(
                0,
                lambda: self.finish("Ошибка скачивания"),
            )

    def finish(self, status):
        self.running = False
        self.start_button.configure(
            text="⬇  Скачать изображения",
            state="normal",
        )
        self.status_var.set(status)


def run_cli():
    args = parse_args()
    download_images(
        page_url=args.url,
        output_dir=args.output,
        limit=args.limit,
        delay=args.delay,
        save_html=not args.no_html,
        no_upgrade=args.no_upgrade,
        jpeg_only=not args.all_formats,
        log=print,
    )


if __name__ == "__main__":
    # Без аргументов запускаем удобное Tkinter-окно.
    # Аргументы сохраняют старый CLI-режим.
    if len(sys.argv) == 1:
        root = tk.Tk()
        ImageDownloaderApp(root)
        root.mainloop()
    else:
        run_cli()
