"""北向上经纬度总览。缩放时从 DEM 对应窗口重新采样，保持统一的高程色标。"""
import math

import numpy as np
import rasterio
from rasterio.io import MemoryFile
from rasterio.transform import from_bounds
from rasterio.warp import Resampling

from . import terrain
from .terrain import Bounds, TerrainError

# 原始 SRTM_1s_QilianMountains.tif 外边界，未解压时仍可定位预设。
_DEFAULT_BOUNDS = Bounds(93.55734671398329, 35.83644589288631, 103.89542849821596, 39.97103181957482)


def metadata():
    try:
        with rasterio.open(terrain._DEM) as src:
            bounds = Bounds(*src.bounds)
    except OSError:
        bounds = _DEFAULT_BOUNDS
    return {"bounds": bounds._asdict(), "presets": terrain.presets()}


def _relief(z, bounds):
    """按米计算坡面法线，西北方向、仰角 45° 的平行光照。"""
    height, width = z.shape
    w, s, e, n = bounds
    dx = (e - w) * 111320 * math.cos(math.radians((s + n) / 2)) / width
    dy = (n - s) * 111000 / height
    valid = np.isfinite(z)
    # 图像行号向南递增。缺值邻域不参与坡度计算，避免边缘出现人为悬崖。
    south, east = np.gradient(z, dy, dx)
    south[~np.isfinite(south)] = 0
    east[~np.isfinite(east)] = 0
    light = (0.707107 + 0.5 * (south + east)) / np.sqrt(1 + south**2 + east**2)
    shade = 0.36 + 0.91 * np.clip(light, 0, 1)
    elevations = [1700, 2600, 3300, 3900, 4600, 5300, 5800]
    colors = [(33, 91, 101), (67, 133, 119), (149, 174, 123), (216, 195, 139),
              (183, 142, 110), (218, 210, 199), (251, 253, 255)]
    rgba = np.zeros((4, height, width), dtype=np.uint8)
    rgba[3, valid] = 255
    z[~valid] = 0
    for k, channel in enumerate(zip(*colors)):
        rgba[k] = np.clip(np.interp(z, elevations, channel) * shade, 0, 255)
    return rgba


def render_png(bounds=None):
    with rasterio.open(terrain._DEM) as src:
        if bounds is None:
            bounds = Bounds(*src.bounds)
            target_width = min(src.width, 2400)
        else:
            bounds.validate()
            target_width = 1280
        bounds.check_coverage(src)
        window = src.window(*bounds)
        if window.width <= 0 or window.height <= 0:
            raise TerrainError("总览选区为空")
        # 按经纬度比例映射。窄长选区限制输出高度，避免分配超大图像。
        ratio = (bounds.north - bounds.south) / (bounds.east - bounds.west)
        width = max(2, round(min(target_width, 2048 / ratio)))
        height = max(2, round(min(2048, target_width * ratio)))
        shape = (height, width)
        z = src.read(1, window=window, out_shape=shape, out_dtype="float32",
                     resampling=Resampling.bilinear)
        mask = src.read_masks(1, window=window, out_shape=shape, resampling=Resampling.nearest)
        z[mask == 0] = np.nan
        if src.nodata is not None:
            z[z == src.nodata] = np.nan
    if not np.isfinite(z).any():
        raise TerrainError("总览选区内没有有效高程")
    rgba = _relief(z, bounds)
    with MemoryFile() as mem:
        with mem.open(driver="PNG", width=width, height=height, count=4, dtype="uint8",
                      transform=from_bounds(*bounds, width, height), zlevel=3) as dst:
            dst.write(rgba)
        return mem.read()
