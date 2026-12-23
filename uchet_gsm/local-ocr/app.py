from __future__ import annotations

import base64
import io
import json
import os
import re
import urllib.error
import urllib.request
from typing import Any

import numpy as np
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from PIL import Image
from huggingface_hub import hf_hub_download
from rapidocr import RapidOCR

APP_HOST = "127.0.0.1"
APP_PORT = 8765
MODEL_REPO = "metrika-labs/PP-OCRv6_medium_rec_cyrillic_onnx"

app = FastAPI(title="Uchet GSM Local OCR", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "https://gsm.ekdllab.ru",
        "http://localhost:63342",
        "http://127.0.0.1:63342",
    ],
    allow_credentials=False,
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)

ocr_engine: RapidOCR | None = None


@app.middleware("http")
async def allow_local_browser_access(request, call_next):
    response = await call_next(request)
    response.headers["Access-Control-Allow-Private-Network"] = "true"
    return response


class ImagePayload(BaseModel):
    image: str


ROUTEWAY_MODEL = "gemma-4-31b-it-gembrain-heretic"
ROUTEWAY_API_URL = "https://api.routeway.ai/v1/chat/completions"
ROUTEWAY_KEY_FILE = os.path.join(os.path.dirname(__file__), "routeway_api_key.txt")


def get_routeway_key() -> str:
    key = os.environ.get("ROUTEWAY_API_KEY", "").strip()
    if not key and os.path.isfile(ROUTEWAY_KEY_FILE):
        with open(ROUTEWAY_KEY_FILE, "r", encoding="utf-8") as key_file:
            key = key_file.read().strip()
    return key


@app.get("/routeway/health")
def routeway_health() -> dict[str, Any]:
    return {
        "ok": True,
        "configured": bool(get_routeway_key()),
        "model": ROUTEWAY_MODEL,
    }


@app.post("/routeway/recognize")
def recognize_with_routeway(payload: ImagePayload) -> dict[str, Any]:
    api_key = get_routeway_key()
    if not api_key:
        raise HTTPException(
            status_code=400,
            detail=(
                "Не найден API-ключ Routeway. Сохраните его одной строкой "
                "в файле local-ocr/routeway_api_key.txt и перезапустите локальный сервис."
            ),
        )

    image_data = payload.image.strip()
    if not image_data.startswith("data:image/") or "," not in image_data:
        raise HTTPException(status_code=400, detail="Ожидалось изображение в формате data:image/...;base64,...")

    prompt = (
        "Ты распознаёшь заполненный российский путевой лист. Внимательно прочитай изображение, "
        "включая рукописные значения. Верни ТОЛЬКО один JSON-объект без Markdown и пояснений. "
        "Ключи строго такие: number, date, car, driver, odoStart, odoEnd, fuelStart, fuelIssued, "
        "fuelEnd, route. number — номер путевого листа из его поля/шапки, сохрани все цифры и формат ПЛ-ГГГГ-000001, если он читается; "
        "date укажи в формате YYYY-MM-DD, если дату можно уверенно прочитать; "
        "числовые поля верни строками с цифрами и десятичной точкой, без единиц измерения; "
        "car — госномер/название автомобиля как написано; driver — ФИО; route — маршрут/задание. "
        "Если поле отсутствует или его нельзя уверенно прочитать, верни null. "
        "КРИТИЧЕСКИ ВАЖНО ДЛЯ ЧИСЕЛ: перепроверь каждую цифру посимвольно по изображению. "
        "Не отбрасывай последний ноль и другие конечные цифры: написанное 10 должно быть 10, а не 1; 100 должно быть 100, а не 10. "
        "Особенно внимательно проверь fuelStart (остаток топлива при выезде): прочитай всю запись целиком, включая цифры справа от первой цифры и возле границ ячейки. "
        "Не угадывай число по смыслу, норме или соседним полям. Если крайняя цифра действительно неразборчива, верни null, а не сокращённое число. "
        "Не используй значения из адреса/шапки документа как пробег. "
        "В конце ещё раз сравни каждое возвращаемое числовое значение с написанным в соответствующей ячейке. "
        "Проверь, что odoStart — показание при выезде, а odoEnd — при возврате."
    )
    request_body = {
        "model": ROUTEWAY_MODEL,
        "messages": [
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": prompt},
                    {"type": "image_url", "image_url": {"url": image_data}},
                ],
            }
        ],
        "temperature": 0,
        "max_tokens": 1200,
    }
    request = urllib.request.Request(
        ROUTEWAY_API_URL,
        data=json.dumps(request_body).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            api_result = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        details = exc.read().decode("utf-8", errors="replace")[:1800]
        raise HTTPException(
            status_code=502,
            detail=f"Routeway API вернул HTTP {exc.code}: {details}",
        )
    except urllib.error.URLError as exc:
        raise HTTPException(status_code=502, detail=f"Не удалось подключиться к Routeway: {exc.reason}")
    except TimeoutError:
        raise HTTPException(status_code=504, detail="Routeway не ответил за 120 секунд.")

    try:
        content = api_result["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError):
        raise HTTPException(status_code=502, detail="Routeway вернул ответ неожиданного формата.")

    if isinstance(content, list):
        raw_text = "\n".join(
            str(part.get("text", "")) for part in content if isinstance(part, dict)
        ).strip()
    else:
        raw_text = str(content or "").strip()

    cleaned = re.sub(r"^\s*```(?:json)?\s*|\s*```\s*$", "", raw_text, flags=re.IGNORECASE)
    parsed = None
    try:
        parsed = json.loads(cleaned)
    except json.JSONDecodeError:
        match = re.search(r"\{.*\}", cleaned, flags=re.DOTALL)
        if match:
            try:
                parsed = json.loads(match.group(0))
            except json.JSONDecodeError:
                parsed = None

    if isinstance(parsed, dict):
        expected = ("date", "car", "driver", "odoStart", "odoEnd", "fuelStart", "fuelIssued", "fuelEnd", "route")
        parsed = {key: parsed.get(key) for key in expected}
    else:
        parsed = None

    return {"model": ROUTEWAY_MODEL, "data": parsed, "raw": raw_text}



GEMINI_MODEL = "gemini-3.5-flash-lite"
GEMINI_API_URL = f"https://generativelanguage.googleapis.com/v1beta/models/{GEMINI_MODEL}:generateContent"
GEMINI_KEY_FILE = os.path.join(os.path.dirname(__file__), "gemini_api_key.txt")


def get_gemini_key() -> str:
    key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not key and os.path.isfile(GEMINI_KEY_FILE):
        with open(GEMINI_KEY_FILE, "r", encoding="utf-8") as key_file:
            key = key_file.read().strip()
    return key


@app.get("/gemini/health")
def gemini_health() -> dict[str, Any]:
    return {
        "ok": True,
        "configured": bool(get_gemini_key()),
        "model": GEMINI_MODEL,
    }


@app.post("/gemini/recognize-number")
def recognize_waybill_number_with_gemini(payload: ImagePayload) -> dict[str, Any]:
    api_key = get_gemini_key()
    if not api_key:
        raise HTTPException(status_code=400, detail="Не найден API-ключ Gemini.")
    image_data = payload.image.strip()
    if not image_data.startswith("data:image/") or "," not in image_data:
        raise HTTPException(status_code=400, detail="Ожидалось изображение в формате data:image/...;base64,...")
    header, encoded = image_data.split(",", 1)
    mime_type = header[5:].split(";", 1)[0].strip()
    if mime_type not in ("image/jpeg", "image/png", "image/webp", "image/gif"):
        raise HTTPException(status_code=400, detail="Gemini: неподдерживаемый формат изображения.")
    prompt = ("Это отдельная вырезка с полным номером путевого листа. Прочитай номер посимвольно, ровно как он напечатан. "
              "Верни JSON с ключами number и raw. number должен содержать ПОЛНУЮ строку в точном формате ПЛ-ГГГГ-000001, "
              "включая кириллические буквы ПЛ, дефисы, год и все шесть цифр серии с ведущими и конечными нулями. "
              "raw — точная строка, которую ты видишь на изображении. Не заменяй буквы цифрами и цифры буквами, "
              "не склеивай отдельные фрагменты, не дополняй нулями, не обрезай символы и не используй дату для восстановления номера. "
              "Если хотя бы один символ не читается или полная строка не совпадает с форматом, верни null в number, "
              "а в raw сохрани то, что действительно видно. Ничего не угадывай.")
    request_body = {"contents": [{"role": "user", "parts": [{"text": prompt}, {"inlineData": {"mimeType": mime_type, "data": encoded}}]}],
                    "generationConfig": {"temperature": 0, "maxOutputTokens": 200, "responseMimeType": "application/json"}}
    request = urllib.request.Request(GEMINI_API_URL, data=json.dumps(request_body).encode("utf-8"),
        headers={"x-goog-api-key": api_key, "Content-Type": "application/json"}, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=90) as response:
            result = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        details = exc.read().decode("utf-8", errors="replace")[:1200]
        raise HTTPException(status_code=502, detail=f"Gemini API вернул HTTP {exc.code}: {details}")
    except (urllib.error.URLError, TimeoutError) as exc:
        raise HTTPException(status_code=502, detail=f"Gemini не смог распознать номер: {exc}")
    try:
        raw = "\n".join(str(part.get("text", "")) for part in result["candidates"][0]["content"]["parts"] if isinstance(part, dict)).strip()
        cleaned = re.sub(r"^\s*```(?:json)?\s*|\s*```\s*$", "", raw, flags=re.IGNORECASE)
        data = json.loads(cleaned)
        return {"number": data.get("number"), "raw": data.get("raw") or raw}
    except (KeyError, IndexError, TypeError, json.JSONDecodeError):
        return {"number": None, "raw": raw if "raw" in locals() else ""}


@app.post("/gemini/recognize")
def recognize_with_gemini(payload: ImagePayload) -> dict[str, Any]:
    api_key = get_gemini_key()
    if not api_key:
        raise HTTPException(
            status_code=400,
            detail=(
                "Не найден API-ключ Gemini. Сохраните его одной строкой "
                "в файле local-ocr/gemini_api_key.txt и перезапустите локальный сервис."
            ),
        )

    image_data = payload.image.strip()
    if not image_data.startswith("data:image/") or "," not in image_data:
        raise HTTPException(status_code=400, detail="Ожидалось изображение в формате data:image/...;base64,...")
    header, encoded = image_data.split(",", 1)
    mime_type = header[5:].split(";", 1)[0].strip()
    if mime_type not in ("image/jpeg", "image/png", "image/webp", "image/gif"):
        raise HTTPException(status_code=400, detail="Gemini: неподдерживаемый формат изображения.")

    prompt = (
        "Ты распознаёшь путевой лист по КОЛЛАЖУ ИЗ ОТДЕЛЬНЫХ ВЫРЕЗОК, а не по полной странице. "
        "На одном длинном изображении сверху вниз расположены отдельные фрагменты. "
        "Каждый фрагмент начинается с хорошо видимой пронумерованной подписи поля; "
        "читай значение только внутри фрагмента под соответствующей подписью. "
        "Порядок подписанных областей: Номер путевого листа; Дата; Автомобиль; Водитель; Одометр при выезде; "
        "Одометр при возврате; Остаток газа при выезде; Выдано газа; Остаток газа при возврате; "
        "Маршрут / задание. Не смешивай соседние фрагменты и не переноси текст из одного поля в другое. "
        "Верни ТОЛЬКО один JSON-объект без Markdown и пояснений. Ключи строго такие: "
        "number, date, car, driver, odoStart, odoEnd, fuelStart, fuelIssued, fuelEnd, route. "
        "number — полная строка номера из выделенной области Номер путевого листа, посимвольно и без изменений, в точном формате ПЛ-ГГГГ-000001; "
        "сохрани кириллический префикс ПЛ, оба дефиса, год и все шесть цифр серии; не исправляй похожие символы, не объединяй разрозненные группы, "
        "не дополняй нулями, не обрезай и не используй дату для восстановления номера; если хотя бы один символ не читается или формат не совпадает, верни null. "
        "date укажи в формате YYYY-MM-DD; числовые поля верни строками с цифрами и десятичной точкой, "
        "без единиц измерения; car — госномер как написан; driver — полное ФИО, насколько оно видно; "
        "route — только текст из отдельной области Маршрут / задание. Не используй адрес организации "
        "из шапки и другие посторонние подписи как маршрут. "
        "КРИТИЧЕСКИ ВАЖНО: перепроверь каждую цифру посимвольно. Не отбрасывай конечные нули: "
        "10 — это 10, не 1; 100 — это 100, не 10. Особенно внимательно прочитай fuelStart, "
        "fuelIssued и fuelEnd. Не угадывай по смыслу, норме или соседним значениям. "
        "Если символ в соответствующей вырезке действительно неразборчив, верни null для этого поля. "
        "Если фрагмент пустой, верни null. Не пытайся восстановить значения по контексту всей страницы."
    )
    request_body = {
        "contents": [{
            "role": "user",
            "parts": [
                {"text": prompt},
                {"inlineData": {"mimeType": mime_type, "data": encoded}},
            ],
        }],
        "generationConfig": {
            "temperature": 0,
            "maxOutputTokens": 1200,
            "responseMimeType": "application/json",
        },
    }
    request = urllib.request.Request(
        GEMINI_API_URL,
        data=json.dumps(request_body).encode("utf-8"),
        headers={
            "x-goog-api-key": api_key,
            "Content-Type": "application/json",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            api_result = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        details = exc.read().decode("utf-8", errors="replace")[:1800]
        raise HTTPException(
            status_code=502,
            detail=f"Gemini API вернул HTTP {exc.code}: {details}",
        )
    except urllib.error.URLError as exc:
        raise HTTPException(status_code=502, detail=f"Не удалось подключиться к Gemini API: {exc.reason}")
    except TimeoutError:
        raise HTTPException(status_code=504, detail="Gemini API не ответил за 120 секунд.")

    try:
        parts = api_result["candidates"][0]["content"]["parts"]
        raw_text = "\n".join(str(part.get("text", "")) for part in parts if isinstance(part, dict)).strip()
    except (KeyError, IndexError, TypeError):
        feedback = api_result.get("promptFeedback", {})
        raise HTTPException(status_code=502, detail=f"Gemini не вернул текстовый ответ: {json.dumps(feedback, ensure_ascii=False)[:700]}")

    cleaned = re.sub(r"^\s*```(?:json)?\s*|\s*```\s*$", "", raw_text, flags=re.IGNORECASE)
    parsed = None
    try:
        parsed = json.loads(cleaned)
    except json.JSONDecodeError:
        match = re.search(r"\{.*\}", cleaned, flags=re.DOTALL)
        if match:
            try:
                parsed = json.loads(match.group(0))
            except json.JSONDecodeError:
                parsed = None

    if isinstance(parsed, dict):
        expected = ("number", "date", "car", "driver", "odoStart", "odoEnd", "fuelStart", "fuelIssued", "fuelEnd", "route")
        parsed = {key: parsed.get(key) for key in expected}
    else:
        parsed = None

    return {"model": GEMINI_MODEL, "data": parsed, "raw": raw_text}

def get_engine() -> RapidOCR:
    global ocr_engine
    if ocr_engine is None:
        model_path = hf_hub_download(
            repo_id=MODEL_REPO,
            filename="inference.onnx",
        )
        ocr_engine = RapidOCR(params={
            "Rec.model_path": model_path,
            "Rec.rec_img_shape": [3, 48, 640],
        })
        # Keep long handwritten lines from being aggressively compressed.
        rec = ocr_engine._load_rec_model()
        original_resize = rec.resize_norm_img
        rec.rec_image_shape = [3, 48, 48]
        rec.resize_norm_img = lambda img, ratio: original_resize(
            img, max(640 / 48, 1.5 * ratio)
        )
    return ocr_engine


@app.get("/health")
def health() -> dict[str, Any]:
    return {
        "ok": True,
        "service": "uchet-gsm-local-ocr",
        "model": MODEL_REPO,
        "model_loaded": ocr_engine is not None,
    }


@app.post("/recognize")
def recognize(payload: ImagePayload) -> dict[str, Any]:
    raw = payload.image
    if "," in raw and raw.startswith("data:"):
        raw = raw.split(",", 1)[1]
    try:
        image_bytes = base64.b64decode(raw, validate=True)
        image = Image.open(io.BytesIO(image_bytes)).convert("RGB")
        pixels = np.asarray(image)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Не удалось прочитать изображение: {exc}")

    try:
        engine = get_engine()

        result = engine(pixels)
        # RapidOCR may return NumPy arrays; never use them in boolean context.
        raw_texts = getattr(result, "txts", None)
        raw_scores = getattr(result, "scores", None)
        raw_boxes = getattr(result, "boxes", None)
        texts = list(raw_texts) if raw_texts is not None else []
        scores = list(raw_scores) if raw_scores is not None else []
        boxes = list(raw_boxes) if raw_boxes is not None else []
        lines = []
        for i, text in enumerate(texts):
            clean = str(text).strip()
            if not clean:
                continue
            box = boxes[i].tolist() if i < len(boxes) and hasattr(boxes[i], "tolist") else (boxes[i] if i < len(boxes) else [])
            lines.append({
                "text": clean,
                "confidence": float(scores[i]) if i < len(scores) else None,
                "box": box,
            })
        return {
            "text": "\n".join(line["text"] for line in lines),
            "lines": lines,
            "model": MODEL_REPO,
        }
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Ошибка локального OCR: {exc}")


if __name__ == "__main__":
    import uvicorn
    print("Локальный OCR доступен только на этом компьютере: http://127.0.0.1:8765")
    print("При первом запуске модель будет скачана с Hugging Face; сканы никуда не отправляются.")
    uvicorn.run(app, host=APP_HOST, port=APP_PORT, log_level="info")
