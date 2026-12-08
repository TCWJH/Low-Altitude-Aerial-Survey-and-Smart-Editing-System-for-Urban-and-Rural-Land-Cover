#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"

if ! docker compose version >/dev/null 2>&1; then
    echo "Docker Compose v2 is required. See README.md." >&2
    exit 1
fi

if [ "${1:-}" = '--models' ]; then
    if [ ! -s models/hrnet-w32-loveda.onnx ] || [ ! -s models/unetformer-loveda.onnx ] || [ ! -s models/hd-net-whu.onnx ]; then
        docker compose -f compose.models.yml run --build --rm prepare-models
    fi
    if [ ! -s models/hrnet-w32-loveda.onnx ] || [ ! -s models/unetformer-loveda.onnx ] || [ ! -s models/hd-net-whu.onnx ]; then
        echo "Model setup did not produce the required ONNX files." >&2
        exit 1
    fi
    export MODEL_VARIANT=hrnet
fi

docker compose up -d --build --wait
echo "Open http://127.0.0.1:3000/ in your browser."
