FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends tesseract-ocr-eng tesseract-ocr && rm -rf /var/lib/apt/lists/*
WORKDIR /app
RUN pip install --no-cache-dir fastapi uvicorn pymupdf python-docx pillow pytest
COPY . .
USER 10001
CMD ["uvicorn","main:app","--host","0.0.0.0","--port","8000","--limit-concurrency","4"]
