#!/usr/bin/env python3
"""LoveDA 验证集 mIoU 评估：把导出的 ONNX 权重放回原数据集上量一遍精度。

为什么需要这个脚本：项目里原来只有"图斑看起来对"的截图，没有任何 mIoU 数字。
评委问"精度多少"时，唯一可信的答案是"在 LoveDA Val 上、N 张切片、这张混淆矩阵"。

用法（容器内，主机只需 Docker）：

    docker run --rm -v $PWD:/w -w /w python:3.11-slim-bookworm sh -c \
      "pip install -q onnxruntime onnx numpy pillow requests && \
       python scripts/eval-loveda-miou.py --limit 40 --quantize"

产物：reports/miou-<tag>.json（逐类 IoU、混淆矩阵、耗时），可直接贴进 docs/09-testing.md。

两点与训练脚本对齐的细节（否则数字不可比）：
 * LoveDA 原图里 0 是填充/忽略，真实类别是 1..7；模型输出 7 个通道对应 1..7，故预测类别 = argmax + 1。
 * 训练用 512×512 随机裁剪，这里固定切成 2×2 共四块，避免随机性带来的抖动。
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import numpy as np

VAL_URL = "https://zenodo.org/records/5706578/files/Val.zip?download=1"
SCENES = ("Urban", "Rural")
CLASSES = ["background", "building", "road", "water", "barren", "forest", "agricultural"]
TILE = 512


def download(url: str, target: Path) -> None:
    """带断点续传的下载；Zenodo 断流很常见，续传能省下几十分钟。"""
    import requests

    target.parent.mkdir(parents=True, exist_ok=True)
    done = target.stat().st_size if target.exists() else 0
    headers = {"Range": f"bytes={done}-"} if done else {}
    with requests.get(url, stream=True, headers=headers, timeout=120) as response:
        response.raise_for_status()
        mode = "ab" if done and response.status_code == 206 else "wb"
        if mode == "wb":
            done = 0
        total = done + int(response.headers.get("Content-Length", 0))
        with target.open(mode) as handle:
            for chunk in response.iter_content(1 << 20):
                handle.write(chunk)
                done += len(chunk)
                if total and done % (64 << 20) < (1 << 20):
                    print(f"  {target.name}: {done / 1e6:.0f}/{total / 1e6:.0f} MB", flush=True)


def unpack(archive: Path, root: Path, limit: int) -> list[tuple[Path, Path]]:
    """解出每个场景前 limit 张 影像/标注 对；先从 zip 目录里挑，避免解 2.4 GB 的全量。"""
    import zipfile

    pairs: list[tuple[Path, Path]] = []
    with zipfile.ZipFile(archive) as bundle:
        names = set(bundle.namelist())
        for scene in SCENES:
            images = sorted(n for n in names if f"Val/{scene}/images_png/" in n and n.endswith(".png"))
            for image_name in images[:limit]:
                stem = Path(image_name).stem
                mask_name = f"Val/{scene}/masks_png/{stem}.png"
                if mask_name not in names:
                    continue
                image_path = root / scene / f"{stem}-image.png"
                mask_path = root / scene / f"{stem}-mask.png"
                if not image_path.exists():
                    image_path.parent.mkdir(parents=True, exist_ok=True)
                    image_path.write_bytes(bundle.read(image_name))
                if not mask_path.exists():
                    mask_path.write_bytes(bundle.read(mask_name))
                pairs.append((image_path, mask_path))
    return pairs


class Model:
    def __init__(self, path: Path) -> None:
        import onnxruntime as ort

        self.path = path
        options = ort.SessionOptions()
        options.intra_op_num_threads = 8
        options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        self.session = ort.InferenceSession(str(path), options, providers=["CPUExecutionProvider"])
        self.input = self.session.get_inputs()[0].name

    def probabilities(self, rgb: np.ndarray) -> np.ndarray:
        tensor = (rgb.astype(np.float32) / 255.0).transpose(2, 0, 1)[None]
        return self.session.run(None, {self.input: tensor})[0][0]


def evaluate(model: Model, pairs, crops: int = 4) -> dict:
    import numpy as np
    from PIL import Image

    histogram = np.zeros((7, 7), dtype=np.int64)
    seconds = 0.0
    started = time.time()
    for image_path, mask_path in pairs:
        image = np.array(Image.open(image_path).convert("RGB"))
        mask = np.array(Image.open(mask_path))
        height, width = mask.shape
        step_x, step_y = width // 2, height // 2
        offsets = [(0, 0), (step_x, 0), (0, step_y), (step_x, step_y)][:crops]
        for left, top in offsets:
            patch = image[top:top + TILE, left:left + TILE]
            truth = mask[top:top + TILE, left:left + TILE]
            if patch.shape[0] != TILE or patch.shape[1] != TILE:
                continue
            began = time.time()
            probabilities = model.probabilities(patch)
            seconds += time.time() - began
            predicted = probabilities.argmax(0) + 1  # 模型通道 0..6 对应 LoveDA 1..7
            valid = truth > 0  # LoveDA 的 0 是填充/忽略
            truth_v, predicted_v = truth[valid], predicted[valid]
            histogram += np.bincount((truth_v - 1) * 7 + (predicted_v - 1), minlength=49).reshape(7, 7)
    return metrics(histogram, seconds, time.time() - started, len(pairs))


def metrics(histogram: np.ndarray, infer_seconds: float, total_seconds: float, tiles: int) -> dict:
    intersection = np.diag(histogram).astype(np.float64)
    union = histogram.sum(0) + histogram.sum(1) - intersection
    present = union > 0
    per_class = {CLASSES[i]: round(float(intersection[i] / union[i]), 6) for i in range(7) if present[i]}
    return {
        "mIoU": round(float(np.mean([intersection[i] / union[i] for i in range(7) if present[i]])), 6),
        "accuracy": round(float(intersection.sum() / max(1.0, histogram.sum())), 6),
        "pixels": int(histogram.sum()),
        "tiles": tiles,
        "class_iou": per_class,
        "class_true_pixels": {CLASSES[i]: int(histogram[i].sum()) for i in range(7)},
        "confusion": histogram.tolist(),
        "infer_seconds": round(infer_seconds, 2),
        "total_seconds": round(total_seconds, 1),
        "ms_per_tile": round(1000 * infer_seconds / max(1, tiles * 4), 1),
    }


def quantize(source: Path, target: Path) -> None:
    from onnxruntime.quantization import QuantType, quantize_dynamic

    quantize_dynamic(str(source), str(target), weight_type=QuantType.QInt8)
    print(f"int8 量化完成：{target.name} {target.stat().st_size / 1e6:.1f} MB", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(description="在 LoveDA Val 上评估七类分割模型")
    parser.add_argument("--limit", type=int, default=40, help="每个场景取多少张 1024×1024 切片")
    parser.add_argument("--data", type=Path, default=Path("data/loveda"))
    parser.add_argument("--models", type=Path, default=Path("models"))
    parser.add_argument("--out", type=Path, default=Path("reports"))
    parser.add_argument("--quantize", action="store_true", help="额外导出 int8 版本并对比精度/速度")
    args = parser.parse_args()

    archive = args.data / "Val.zip"
    if not archive.exists() or archive.stat().st_size < 2_000_000_000:
        print(f"下载 LoveDA Val（约 2.4 GB）→ {archive}", flush=True)
        download(VAL_URL, archive)
    pairs = unpack(archive, args.data / "val", args.limit)
    print(f"评估样本：{len(pairs)} 张切片（Urban/Rural 各 {args.limit}）", flush=True)

    report: dict = {"sample": {"tiles": len(pairs), "crops_per_tile": 4, "classes": CLASSES},
                    "source": VAL_URL, "models": {}}
    for name in ("hrnet-w32-loveda.onnx", "unetformer-loveda.onnx"):
        path = args.models / name
        if not path.is_file():
            print(f"跳过（文件不存在）：{path}", flush=True)
            continue
        model = Model(path)
        report["models"][name] = {"fp32": evaluate(model, pairs), "bytes": path.stat().st_size}
        print(f"{name} fp32  mIoU={report['models'][name]['fp32']['mIoU']}", flush=True)
        if args.quantize:
            int8 = path.with_name(path.stem + "-int8.onnx")
            quantize(path, int8)
            quant_model = Model(int8)
            report["models"][name]["int8"] = evaluate(quant_model, pairs)
            report["models"][name]["int8_bytes"] = int8.stat().st_size
            print(f"{name} int8  mIoU={report['models'][name]['int8']['mIoU']}", flush=True)

    args.out.mkdir(parents=True, exist_ok=True)
    target = args.out / ("miou.json" if not args.quantize else "miou-with-int8.json")
    target.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"报告已写入 {target}", flush=True)
    for name, entries in report["models"].items():
        row = [name]
        for kind in ("fp32", "int8"):
            if kind in entries:
                row.append(f"{kind}={entries[kind]['mIoU']:.4f} ({entries[kind]['ms_per_tile']} ms/裁剪)")
        print("  " + "  ".join(row), flush=True)


if __name__ == "__main__":
    main()
