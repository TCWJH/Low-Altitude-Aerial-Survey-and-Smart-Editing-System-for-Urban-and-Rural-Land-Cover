"""Fetch a deterministic local-only subset of official LoveDA ZIP contents."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from io import RawIOBase
import json
import os
from pathlib import Path
import random
import re
import struct
import threading
from time import sleep
from zipfile import ZipFile
import zlib

import requests


ROOT = Path(__file__).resolve().parent
SPLITS = {
    "train": "https://zenodo.org/records/5706578/files/Train.zip?download=1",
    "val": "https://zenodo.org/records/5706578/files/Val.zip?download=1",
}
IMAGENET = "https://download.pytorch.org/models/resnet18-f37072fd.pth"
THREAD = threading.local()


def fetch(address, start, length):
    if not hasattr(THREAD, "session"):
        THREAD.session = requests.Session()
    for attempt in range(3):
        try:
            with THREAD.session.get(address, headers={"Range": f"bytes={start}-{start + length - 1}"},
                                    stream=True, timeout=(10, 25)) as reply:
                reply.raise_for_status()
                match = re.fullmatch(r"bytes (\d+)-(\d+)/(\d+)", reply.headers.get("Content-Range", ""))
                if reply.status_code != 206 or not match:
                    raise ValueError("source does not honor HTTP range requests")
                first, last, total = map(int, match.groups())
                if first != start or last != min(start + length, total) - 1 or length > 8_000_000:
                    raise ValueError(f"unexpected range {first}..{last} for {start}+{length}")
                data = reply.content
                if len(data) != last - first + 1:
                    raise ValueError("truncated HTTP response")
                return data, total
        except (requests.RequestException, ValueError):
            if attempt == 2:
                raise
            sleep(2 + attempt * 2)


class ZipIndexReader(RawIOBase):
    def __init__(self, address):
        self.address = address
        self.position = 0
        _, self.size = fetch(address, 0, 1)

    def seekable(self):
        return True

    def tell(self):
        return self.position

    def seek(self, offset, whence=os.SEEK_SET):
        base = {os.SEEK_SET: 0, os.SEEK_CUR: self.position, os.SEEK_END: self.size}[whence]
        self.position = base + offset
        if self.position < 0:
            raise OSError("negative seek")
        return self.position

    def read(self, length=-1):
        remaining = max(0, self.size - self.position)
        length = min(remaining, length) if length >= 0 else remaining
        if not length:
            return b""
        data, _ = fetch(self.address, self.position, length)
        self.position += len(data)
        return data


def read_member(address, info):
    offset = info.header_offset
    data, _ = fetch(address, offset, 30 + info.compress_size + 4096)
    signature, _, flags, compression, _, _, _, _, _, name_length, extra_length = struct.unpack(
        "<4s5H3I2H", data[:30]
    )
    start = 30 + name_length + extra_length
    if signature != b"PK\x03\x04" or flags & 1 or data[30:30 + name_length].decode("ascii") != info.filename:
        raise ValueError(f"unexpected ZIP header for {info.filename}")
    if start + info.compress_size > len(data):
        raise ValueError(f"ZIP member truncated in range for {info.filename}")
    compressed = data[start:start + info.compress_size]
    if compression == 0:
        plain = compressed
    elif compression == 8:
        plain = zlib.decompress(compressed, -15)
    else:
        raise ValueError(f"unexpected ZIP compression {compression}")
    if len(plain) != info.file_size or zlib.crc32(plain) != info.CRC:
        raise ValueError(f"ZIP integrity check failed for {info.filename}")
    return plain


def manifest_entry(split, address, pair):
    scene, image, mask = pair
    directory = ROOT / split / scene
    directory.mkdir(parents=True, exist_ok=True)
    tile = Path(image.filename).stem
    item = {"split": split, "scene": scene, "tile": tile, "source": address}
    for kind, info in [("image", image), ("mask", mask)]:
        relative = directory / f"{tile}-{kind}.png"
        data = relative.read_bytes() if relative.is_file() else b""
        if len(data) != info.file_size or zlib.crc32(data) != info.CRC:
            data = read_member(address, info)
            part = relative.with_suffix(".part")
            part.write_bytes(data)
            part.replace(relative)
        item[kind] = {"entry": info.filename, "file": relative.relative_to(ROOT).as_posix(),
                      "bytes": len(data), "sha256": sha256(data).hexdigest()}
    return item


def download_split(split, per_scene, workers):
    address = SPLITS["val" if split == "audit" else split]
    reader = ZipIndexReader(address)
    with ZipFile(reader) as archive:
        infos = {info.filename: info for info in archive.infolist()}
    randomizer = random.Random(3109 if split == "train" else 5627)
    candidates = []
    for scene in ["Urban", "Rural"]:
        pairs = []
        for name in sorted(infos):
            mask = name.replace("/images_png/", "/masks_png/")
            if re.search(rf"/{scene}/images_png/\d+\.png$", "/" + name) and mask in infos:
                pairs.append((scene, infos[name], infos[mask]))
        if split == "audit":
            tile_id = {"Urban": "3514", "Rural": "2522"}[scene]
            selected = [pair for pair in pairs if Path(pair[1].filename).stem == tile_id]
            if len(selected) != 1:
                raise ValueError(f"expected one official {scene} audit tile {tile_id}")
            candidates.append(selected)
        else:
            candidates.append(randomizer.sample(pairs, per_scene))
    joined = [pair for urban_rural in zip(*candidates) for pair in urban_rural]
    print(f"{split}: {len(infos)} entries, download {len(joined)} labeled images", flush=True)
    output = []
    with ThreadPoolExecutor(max_workers=workers) as pool:
        for result in pool.map(lambda pair: manifest_entry(split, address, pair), joined):
            output.append(result)
            print(f"{split} {len(output)}/{len(joined)} {result['scene']} {result['tile']}", flush=True)
    (ROOT / f"{split}-sources.json").write_text(json.dumps(output, indent=2), encoding="utf-8")


def download_imagenet():
    target = ROOT / "resnet18-f37072fd.pth"
    if not target.is_file():
        temporary = target.with_suffix(".part")
        digest = sha256()
        with requests.get(IMAGENET, stream=True, timeout=(10, 40)) as reply, temporary.open("wb") as output:
            reply.raise_for_status()
            for data in reply.iter_content(chunk_size=1 << 20):
                digest.update(data)
                output.write(data)
        if not digest.hexdigest().startswith("f37072fd"):
            raise ValueError("ResNet18 checkpoint failed upstream SHA256 prefix")
        temporary.replace(target)
    digest = sha256(target.read_bytes()).hexdigest()
    if not digest.startswith("f37072fd"):
        raise ValueError("Cached ResNet18 checkpoint failed the upstream SHA256 prefix")
    print(f"ImageNet ResNet18 {target.stat().st_size} B SHA256 {digest}", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("split", choices=["train", "val", "audit", "imagenet"])
    parser.add_argument("--per-scene", type=int, default=32)
    parser.add_argument("--workers", type=int, default=4)
    args = parser.parse_args()
    if args.split == "imagenet":
        download_imagenet()
    else:
        download_split(args.split, args.per_scene, args.workers)
