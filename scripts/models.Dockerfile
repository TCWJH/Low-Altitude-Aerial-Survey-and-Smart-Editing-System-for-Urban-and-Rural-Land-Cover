FROM python:3.11-slim-bookworm

ENV PYTHONUNBUFFERED=1
WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends libgomp1 \
    && rm -rf /var/lib/apt/lists/*
RUN python -m pip install --no-cache-dir torch==2.6.0+cpu --index-url https://download.pytorch.org/whl/cpu \
    && python -m pip install --no-cache-dir numpy==1.26.4 onnx==1.17.0 protobuf==5.29.5 onnxruntime==1.22.0

COPY export-paper-models.py prepare-team-models.py ./
ENTRYPOINT ["python", "/app/prepare-team-models.py", "--output-dir", "/models"]
