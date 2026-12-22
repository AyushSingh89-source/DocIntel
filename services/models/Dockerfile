FROM python:3.12-slim
RUN pip install --no-cache-dir fastapi uvicorn tokenizers onnxruntime numpy
WORKDIR /app
COPY download.py .
RUN python download.py
RUN pip install --no-cache-dir --no-deps tokenizers==0.21.4
COPY . .
USER 10001
CMD ["uvicorn","main:app","--host","0.0.0.0","--port","8001"]
