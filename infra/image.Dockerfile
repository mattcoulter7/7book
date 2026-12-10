FROM python:3.12.12-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends libimage-exiftool-perl && rm -rf /var/lib/apt/lists/*
RUN groupadd -g 1000 seven && useradd -u 1000 -g seven -m seven && mkdir /data /models && chown seven:seven /data /models
WORKDIR /app
COPY services/image/requirements.txt ./
RUN pip install --no-cache-dir torch==2.9.1 --index-url https://download.pytorch.org/whl/cpu && \
    pip install --no-cache-dir -r requirements.txt
COPY services/image services/image
COPY models.lock.json .
USER seven
CMD ["uvicorn","services.image.main:app","--host","0.0.0.0","--port","8000","--limit-concurrency","8"]
