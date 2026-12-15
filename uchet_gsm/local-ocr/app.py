from __future__ import annotations

import base64
import io
import os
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

        def run_ocr(arr):
            result = engine(arr)
            texts = list(getattr(result, "txts", []) or [])
            scores = list(getattr(result, "scores", []) or [])
            return [
                {"text": str(text).strip(), "confidence": float(scores[i]) if i < len(scores) else None}
                for i, text in enumerate(texts) if str(text).strip()
            ]

        # Повторяем распознавание на исходном, контрастном и бинаризованном вариантах.
        from PIL import ImageEnhance, ImageOps
        pil = Image.fromarray(pixels)
        variants = [pixels]
        gray = ImageOps.grayscale(pil)
        contrast = ImageEnhance.Contrast(gray).enhance(1.8)
        variants.append(np.asarray(contrast.convert("RGB")))
        threshold = contrast.point(lambda value: 255 if value > 165 else 0)
        variants.append(np.asarray(threshold.convert("RGB")))
        candidates = [run_ocr(arr) for arr in variants]
        lines = max(candidates, key=lambda batch: (sum(len(x["text"]) for x in batch), len(batch)))
        return {
            "text": "\\n".join(line["text"] for line in lines),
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
