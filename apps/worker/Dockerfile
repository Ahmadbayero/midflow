FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

# Install ffmpeg static binary and OpenCV runtime deps (X11/GL libs)
RUN apt-get update && apt-get install -y --no-install-recommends \
    wget xz-utils \
    libglib2.0-0 libsm6 libxext6 libxrender1 libxcb1 \
    && rm -rf /var/lib/apt/lists/* \
    && ARCH=$(dpkg --print-architecture) \
    && if [ "$ARCH" = "arm64" ]; then \
         wget -q https://github.com/eugeneware/ffmpeg-static/releases/download/b6.0/ffmpeg-linux-arm64 -O /usr/local/bin/ffmpeg; \
       else \
         wget -q https://github.com/eugeneware/ffmpeg-static/releases/download/b6.0/ffmpeg-linux-x64 -O /usr/local/bin/ffmpeg; \
       fi \
    && chmod +x /usr/local/bin/ffmpeg

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

CMD ["celery", "-A", "app.celery_app", "worker", "-l", "INFO", "--concurrency", "1"]
