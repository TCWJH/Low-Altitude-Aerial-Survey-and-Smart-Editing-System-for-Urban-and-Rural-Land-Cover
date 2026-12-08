"""把无地理参考的 JPEG(如 DroneSeg 自带的 DJI 样图)转成带仿射变换的 GeoTIFF。

DroneSeg uploads/ 里的 4 张 DJI_*.JPG 没有 CRS,推理链路需要 GeoTIFF 的
transform 来做像素->地理坐标换算。本脚本虚构一个合理范围的 UTM 坐标系,
让它成为合规测试数据。

用法(负责人 B,联调第一步):
    python scripts/make_test_geotiff.py ../droneseg/backend/uploads/DJI_xxx.JPG output.tif
    python scripts/make_test_geotiff.py <输入图> <输出.tif> [--epsg 32650] [--res 0.1]
    --res: 每像素米数;0.1 即 10cm 分辨率(典型航拍 GSD)
"""
import argparse
import sys
from pathlib import Path

import numpy as np
import rasterio
from rasterio.transform import from_origin
from rasterio.crs import CRS

# 固定测试区原点(虚构,如西安某郊区):东向起点 / 北向起点(UTM 50N 内)
ORIGIN_EAST = 400000.0
ORIGIN_NORTH = 3800000.0


def convert(src: Path, dst: Path, epsg: int, res: float) -> None:
    with rasterio.open(src) as dataset:
        profile = dataset.profile
        data = dataset.read()  # 全量读入(样图 ~13MB,可接受)

    h, w = data.shape[1], data.shape[2]
    transform = from_origin(ORIGIN_EAST, ORIGIN_NORTH, res, res)

    profile.update(
        driver="GTiff",
        crs=CRS.from_epsg(epsg),
        transform=transform,
        compress="deflate",
        tiled=True,
    )
    dst.parent.mkdir(parents=True, exist_ok=True)
    with rasterio.open(dst, "w", **profile) as out:
        out.write(data)

    print(f"OK: {dst}")
    print(f"  size: {w}x{h}, crs: EPSG:{epsg}, res: {res} m/px")
    print(f"  bbox: {ORIGIN_EAST:.0f},{ORIGIN_NORTH - h * res:.0f} -> "
          f"{ORIGIN_EAST + w * res:.0f},{ORIGIN_NORTH:.0f} (EPSG:{epsg})")
    print("验证: gdalinfo " + str(dst))


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("src", type=Path)
    p.add_argument("dst", type=Path)
    p.add_argument("--epsg", type=int, default=32650, help="输出 CRS,默认 UTM 50N")
    p.add_argument("--res", type=float, default=0.1, help="米/像素,默认 0.1")
    a = p.parse_args()
    if not a.src.exists():
        sys.exit(f"输入不存在: {a.src}")
    convert(a.src, a.dst, a.epsg, a.res)


if __name__ == "__main__":
    main()
