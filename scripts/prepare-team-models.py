#!/usr/bin/env python3
"""Prepare verified ONNX models for the complete course deployment."""

import argparse
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path
from runpy import run_path
from shutil import copyfile
import subprocess
import sys
from tempfile import NamedTemporaryFile, TemporaryDirectory
from time import sleep
from urllib.request import Request, urlopen


EXPORTER = Path(__file__).with_name("export-paper-models.py")
EXPORT_CONTRACT = run_path(str(EXPORTER))
DEFAULT_OUTPUT = EXPORTER.resolve().parents[1] / "models"


@dataclass(frozen=True)
class UpstreamFile:
    path: str
    url: str
    digest: str
    size: int
    source: bool = False


@dataclass(frozen=True)
class PublishedModel:
    name: str
    output: str
    output_size: int
    output_digest: str
    input_name: str
    output_name: str
    channels: int
    source: UpstreamFile
    weights: UpstreamFile


def drive_download(file_id: str) -> str:
    return "https://drive.usercontent.google.com/download?id=" + file_id + "&export=download&confirm=t"


MODELS = (
    PublishedModel(
        "hrnet", "hrnet-w32-loveda.onnx", 118281549,
        "8c9c193e70c8d5cb1275747ae8959f4c9e8ab8f6dcd14d631ba15865523f8379", "rgb", "probabilities", 7,
        UpstreamFile(
            "loveda/_hrnet.py",
            "https://raw.githubusercontent.com/Junjue-Wang/LoveDA/369eac6cc2b7d243c4e52f39eda11c6daa18a452/"
            "Semantic_Segmentation/module/baseline/base_hrnet/_hrnet.py",
            EXPORT_CONTRACT["SOURCES"]["hrnet"], 1048576, source=True,
        ),
        UpstreamFile("hrnetw32.pth", drive_download("1gwTtEZwgF5oxI3QxdqwRtIYymPD3z590"),
                     EXPORT_CONTRACT["CHECKPOINTS"]["hrnet"], 119096167),
    ),
    PublishedModel(
        "hdnet", "hd-net-whu.onnx", 55718530,
        "d15fc3e0e8cf46613739f78c49cc7362b30929adea3373ccdf39de40f3e4513f", "image", "building_probability", 1,
        UpstreamFile(
            "hdnet/model/HDNet.py",
            "https://raw.githubusercontent.com/danfenghong/ISPRS_HD-Net/186d656239fbb364f9f54add8c7ba5045c3657c1/model/HDNet.py",
            EXPORT_CONTRACT["SOURCES"]["hdnet"], 1048576, source=True,
        ),
        UpstreamFile("HDNet_WHU_best.pth", drive_download("1T_6hor4b8-SuTau_24cdk2P-N2RFOIF2"),
                     EXPORT_CONTRACT["CHECKPOINTS"]["hdnet"], 59210586),
    ),
)

COURSE_MODEL = UpstreamFile(
    "unetformer-loveda.onnx",
    "https://github.com/Au123-c/land-cover-survey/releases/download/course-team-2026-12-09/unetformer-loveda.onnx",
    "f5d673af536e4fb0291cf05c504efb40e4d47e4bd1bc2fc3af84bd895bcd9ec6",
    47215809,
)


def has_expected_content(path: Path, asset: UpstreamFile) -> bool:
    if not path.is_file():
        return False
    size = path.stat().st_size
    if asset.source:
        return size <= asset.size and sha256(path.read_bytes().replace(b"\r\n", b"\n")).hexdigest() == asset.digest
    return size == asset.size and EXPORT_CONTRACT["digest"](path) == asset.digest


def fetch(asset: UpstreamFile, cache: Path, offline: bool) -> Path:
    path = cache / asset.path
    if has_expected_content(path, asset):
        return path
    if offline:
        raise ValueError(f"离线缓存缺少匹配的 {asset.path}。请将作者发布的文件放入 --cache-dir 指定的目录。")
    path.parent.mkdir(parents=True, exist_ok=True)
    print(f"正在获取作者公开文件 {asset.path}…", flush=True)
    request = Request(asset.url, headers={"User-Agent": "LAI-LCS-Model-Prep/1.0"})
    for attempt in range(1, 4):
        temporary = None
        try:
            with urlopen(request, timeout=40) as response, NamedTemporaryFile(dir=path.parent, delete=False) as stream:
                temporary = Path(stream.name)
                total = 0
                for block in iter(lambda: response.read(1024 * 1024), b""):
                    total += len(block)
                    if total > asset.size:
                        raise ValueError("下载文件大小超过上游文件的限定值")
                    stream.write(block)
            if not has_expected_content(temporary, asset):
                raise ValueError("下载文件的大小或 SHA-256 与已核对的作者发布件不同")
            temporary.replace(path)
            return path
        except (OSError, ValueError) as exc:
            if attempt == 3:
                raise ValueError(f"无法准备 {asset.path}。{exc}") from exc
            print(f"{asset.path} 第 {attempt} 次获取失败，正在重试。", flush=True)
            sleep(attempt)
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)


def installed(model: PublishedModel, path: Path) -> bool:
    if not path.is_file():
        return False
    length = path.stat().st_size
    if length == model.output_size and EXPORT_CONTRACT["digest"](path) == model.output_digest:
        return True
    if not (model.output_size * .9 <= length <= model.output_size * 1.1):
        return False

    import onnx
    from google.protobuf.message import DecodeError

    try:
        graph = onnx.load(path, load_external_data=False).graph
        if len(graph.input) != 1 or len(graph.output) != 1:
            return False
        for value, name, dimensions in (
            (graph.input[0], model.input_name, (1, 3, 512, 512)),
            (graph.output[0], model.output_name, (1, model.channels, 512, 512)),
        ):
            tensor = value.type.tensor_type
            if (value.name != name or tensor.elem_type != onnx.TensorProto.FLOAT
                    or tuple(dim.dim_value for dim in tensor.shape.dim) != dimensions):
                return False
        onnx.checker.check_model(str(path))
    except (DecodeError, onnx.checker.ValidationError, OSError, ValueError):
        return False
    return True


def prepare(output: Path, cache: Path, offline: bool) -> None:
    for model in MODELS:
        if installed(model, output / model.output):
            print(f"{model.output} 已通过检查，沿用本地文件。", flush=True)
            continue
        source = fetch(model.source, cache, offline)
        weights = fetch(model.weights, cache, offline)
        argument = ["--encoder", str(source)] if model.name == "hrnet" else ["--checkout", str(source.parents[1])]
        subprocess.run(
            [sys.executable, str(EXPORTER), model.name, *argument, "--checkpoint", str(weights),
             "--output-dir", str(output)], check=True,
        )
        if not installed(model, output / model.output):
            raise ValueError(f"{model.output} 导出后未通过文件检查")
    course_path = output / COURSE_MODEL.path
    if not has_expected_content(course_path, COURSE_MODEL):
        model = fetch(COURSE_MODEL, cache, offline)
        with TemporaryDirectory(prefix="course-model-", dir=output) as staging:
            temporary = Path(staging) / COURSE_MODEL.path
            copyfile(model, temporary)
            temporary.replace(course_path)
    print(f"模型已就绪。文件目录为 {output}", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--cache-dir", type=Path, help="Optional directory containing the official source files and checkpoints")
    parser.add_argument("--offline", action="store_true", help="Only use existing validated models or a local cache")
    args = parser.parse_args()
    output = args.output_dir.resolve()
    try:
        if args.cache_dir:
            prepare(output, args.cache_dir.resolve(), args.offline)
        else:
            with TemporaryDirectory(prefix="lailcs-model-assets-") as directory:
                prepare(output, Path(directory), args.offline)
    except (OSError, ValueError, ImportError, subprocess.CalledProcessError) as exc:
        parser.exit(1, f"模型准备失败。{exc}\n")


if __name__ == "__main__":
    main()
