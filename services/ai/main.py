from io import BytesIO
from zipfile import ZipFile
from subprocess import run
from threading import Lock
from unicodedata import normalize

import pymupdf
from PIL import Image
from docx import Document
from fastapi import FastAPI, HTTPException, Request
from starlette.concurrency import run_in_threadpool

app = FastAPI()
lock = Lock()
Image.MAX_IMAGE_PIXELS = 16_000_000


def ocr(data):
    result = run(["tesseract", "stdin", "stdout", "-l", "eng"],
                 input=data, capture_output=True, check=True, timeout=35)
    return result.stdout.decode()


def pages(data, mime):
    if mime == "text/plain":
        yield data.decode("utf-8-sig"), "utf8"
    elif mime.startswith("image/"):
        with Image.open(BytesIO(data)) as image:
            if image.width * image.height > Image.MAX_IMAGE_PIXELS:
                raise ValueError()
            image.verify()
        yield ocr(data), "ocr"
    elif mime == "application/pdf":
        with pymupdf.open(stream=data, filetype="pdf") as pdf:
            if pdf.needs_pass or len(pdf) > 300:
                raise ValueError()
            for page in pdf:
                text = page.get_text(sort=True)
                if text.strip():
                    yield text, "pdf"
                else:
                    scale = min(2.5, 3500 / max(page.rect.width, page.rect.height))
                    pix = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale))
                    yield ocr(pix.tobytes("png")), "ocr"
    elif mime.endswith("wordprocessingml.document"):
        with ZipFile(BytesIO(data)) as archive:
            if sum(f.file_size for f in archive.infolist()) > 80_000_000:
                raise ValueError()
        doc = Document(BytesIO(data))
        lines = [p.text for p in doc.paragraphs]
        for table in doc.tables:
            lines.extend(" | ".join(c.text for c in row.cells) for row in table.rows)
        yield "\n".join(lines), "docx"
    else:
        raise ValueError()


def extract(data, mime):
    result = []
    length = 0
    with lock:
        for number, (raw, method) in enumerate(pages(data, mime), 1):
            text = normalize("NFC", raw.replace("\x00", "")).strip()
            length += len(text)
            if length > 4_000_000:
                raise ValueError()
            result.append(dict(number=number, text=text, method=method))
    if not length:
        raise ValueError()
    return result


@app.get("/health")
def health():
    return {"ready": True}


@app.post("/extract")
async def process(request: Request):
    if int(request.headers.get("content-length", "-1")) not in range(1, 26214401):
        raise HTTPException(413)
    try:
        return await run_in_threadpool(extract, await request.body(), request.headers["content-type"])
    except Exception as error:
        raise HTTPException(422, "Unreadable document") from error
