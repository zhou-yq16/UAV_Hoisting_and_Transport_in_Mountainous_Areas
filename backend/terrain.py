"""WGS84 经纬度选区，中心 AEQD 米制网格。行从南向北，列从西向东。

索引 row*nx+col，原点在中心格点。合成窗借用 S2 的水平坐标系。
"""
from dataclasses import dataclass
from functools import lru_cache
import math
from pathlib import Path
from typing import NamedTuple

import numpy as np
import rasterio
from rasterio.transform import from_origin
from rasterio.warp import Resampling, reproject, transform
from rasterio.windows import Window

N = 121
STEP = 30
_MID = N // 2
_WGS84 = "EPSG:4326"
_CENTERS = {
    "V1": (100.059577, 38.698074), "V2": (98.399760, 39.284494),
    "R1": (97.912783, 39.370733), "R2": (100.831410, 38.154773),
    "B1": (95.002781, 39.293118), "B2": (100.896089, 37.581558),
    "S1": (95.813151, 39.715686), "S2": (101.025176, 38.215140),
}
_SYNTHETIC = ("flat", "slope", "valley", "ridge")
_DEM = (Path(__file__).resolve().parents[1]
        / "祁连山地区30 m分辨率数字高程模型（DEM）数据"
        / "SRTM_v41_1s_QilianMountains" / "SRTM_1s_QilianMountains.tif")


class TerrainError(ValueError):
    """可直接返回给调用方的选区或坐标错误。"""


class Bounds(NamedTuple):
    west: float
    south: float
    east: float
    north: float

    def validate(self):
        if not (-180 <= self.west < self.east <= 180 and -90 <= self.south < self.north <= 90):
            raise TerrainError("经纬度矩形无效，需要西经度小于东经度、南纬度小于北纬度")

    def check_coverage(self, src):
        if src.crs != _WGS84:
            raise RuntimeError(f"需要 WGS84 经纬度 DEM，实际为 {src.crs}")
        left, bottom, right, top = src.bounds
        if self.west < left or self.south < bottom or self.east > right or self.north > top:
            raise TerrainError("选区超出 DEM 外接矩形")


def _projection(lon, lat):
    return f"+proj=aeqd +lat_0={lat} +lon_0={lon} +datum=WGS84 +units=m +no_defs"


@dataclass(frozen=True)
class Grid:
    lon: float
    lat: float
    bounds: Bounds
    nx: int = N
    ny: int = N
    step_x: float = STEP
    step_y: float = STEP

    @property
    def projection(self):
        return _projection(self.lon, self.lat)


@lru_cache(maxsize=len(_CENTERS))
def _preset(code):
    if code not in _CENTERS:
        raise TerrainError("未知地形窗口")
    lon, lat = _CENTERS[code]
    # bounds 表示选区，取两轴端点的经纬跨度，保持矩形精确居中。
    half = _MID * STEP
    xs, ys = transform(_projection(lon, lat), _WGS84, [-half, half, 0, 0], [0, 0, -half, half])
    dx, dy = (xs[1] - xs[0]) / 2, (ys[3] - ys[2]) / 2
    return Grid(lon, lat, Bounds(lon - dx, lat - dy, lon + dx, lat + dy))


def presets():
    return [{"code": code, "lon": lon, "lat": lat, "bounds": _preset(code).bounds._asdict()}
            for code, (lon, lat) in _CENTERS.items()]


def _axis(length):
    # 容许投影往返的微小浮点误差，固定偶数段，使原点始终落在格点上。
    if not 600 - 1e-6 <= length <= 12000 + 1e-6:
        raise TerrainError("选区宽、高均须在 600–12000 米之间")
    segments = 2 * min(100, round(length / (2 * STEP)))
    return segments + 1, length / segments


def grid_for(code, bounds=None):
    if code != "custom":
        if bounds is not None:
            raise TerrainError("地形矩形参数需要 code=custom")
        return _preset("S2" if code in _SYNTHETIC else code)
    if bounds is None:
        raise TerrainError("请提供 west、south、east、north")
    if isinstance(bounds, dict):
        bounds = Bounds(**bounds)
    bounds.validate()
    # UI 保留九位小数。四边都匹配才复用原投影与 30 m 步长。
    for key in _CENTERS:
        preset = _preset(key)
        if all(b - 1e-9 <= v <= b + 1e-9 for v, b in zip(bounds, preset.bounds)):
            return preset
    w, s, e, n = bounds
    lon, lat = (w + e) / 2, (s + n) / 2
    xs, ys = transform(_WGS84, _projection(lon, lat), [w, e, lon, lon], [lat, lat, s, n])
    nx, step_x = _axis(xs[1] - xs[0])
    ny, step_y = _axis(ys[3] - ys[2])
    return Grid(lon, lat, bounds, nx, ny, step_x, step_y)


def local_to_geo(code: str, x: float, y: float, bounds=None) -> tuple[float, float]:
    """局部东、北坐标（米）转 WGS84 (经度, 纬度)，不裁剪到窗口。"""
    lons, lats = transform(grid_for(code, bounds).projection, _WGS84, [x], [y])
    return lons[0], lats[0]


def geo_to_local(code: str, lon: float, lat: float, bounds=None) -> tuple[float, float]:
    """WGS84 (经度, 纬度) 转局部 (东, 北) 米，不裁剪到窗口。"""
    xs, ys = transform(_WGS84, grid_for(code, bounds).projection, [lon], [lat])
    return xs[0], ys[0]


def _valid_cell(window, x, y):
    """与前端 surface 一致，点所在单元的四个角必须都有有效高程。"""
    nx, ny = window["nx"], window["ny"]
    sx, sy = window["stepX"], window["stepY"]
    hx, hy = (nx // 2) * sx, (ny // 2) * sy
    if not (-hx <= x <= hx and -hy <= y <= hy):
        raise TerrainError("坐标无效或超出地形窗口")
    i = max(0, min(nx - 2, math.floor(x / sx + (nx - 1) / 2)))
    j = max(0, min(ny - 2, math.floor(y / sy + (ny - 1) / 2)))
    a = j * nx + i
    return all(window["mask"][k] for k in (a, a + 1, a + nx, a + nx + 1))


def point_geo(window, x, y):
    if not _valid_cell(window, x, y):
        raise TerrainError("该点所在网格单元含无效高程")
    lons, lats = transform(window["projection"], _WGS84, [x], [y])
    return {"lon": lons[0], "lat": lats[0]}


def _synthetic(code: str) -> np.ndarray:
    axis = (np.arange(N) - _MID) * STEP
    x, y = np.meshgrid(axis, axis)
    if code == "flat":
        return np.zeros_like(x, dtype=float)
    if code == "slope":
        return 0.10 * x + 0.05 * y
    if code == "valley":
        return 0.20 * np.abs(x)
    # 南北走向的三角形突脊，半宽 180 m、峰高 120 m。
    return 120.0 * np.maximum(0, 1 - np.abs(x) / 180.0)


def _read_dem(g: Grid) -> tuple[np.ndarray, dict, dict]:
    # Rasterio 的仿射变换从西北角外边界起算，偏半格使中心采样点为 (0, 0)。
    edge_x, edge_y = g.nx * g.step_x / 2, g.ny * g.step_y / 2
    north_up = np.empty((g.ny, g.nx), dtype=np.float32)
    with rasterio.open(_DEM) as src:
        g.bounds.check_coverage(src)
        row, col = src.index(g.lon, g.lat)
        pixel_lon, pixel_lat = src.xy(row, col)
        pixel = src.read(1, window=Window(col, row, 1, 1), masked=True)
        raw = None if np.ma.is_masked(pixel) else float(pixel[0, 0])
        # 传递波段引用，GDAL 只读重投影所需的源像元。
        reproject(
            source=rasterio.band(src, 1), destination=north_up,
            src_nodata=src.nodata, dst_nodata=np.nan,
            dst_transform=from_origin(-edge_x, edge_y, g.step_x, g.step_y),
            dst_crs=g.projection, resampling=Resampling.bilinear,
            tolerance=0.0,
        )
        metadata = {
            "crs": str(src.crs), "width": src.width, "height": src.height,
            "resolution_deg": list(src.res), "dtype": src.dtypes[0],
            "nodata": src.nodata if src.nodata is not None and math.isfinite(src.nodata) else None,
            "resampling": "bilinear",
        }
    grid = float(north_up[g.ny // 2, g.nx // 2])
    if not np.isfinite(north_up).any():
        raise TerrainError("选区内没有有效高程")
    if raw is None or not math.isfinite(raw) or not math.isfinite(grid):
        raise TerrainError("选区中心无有效高程")
    check = {
        "source_row": row, "source_col": col,
        "source_lon": float(pixel_lon), "source_lat": float(pixel_lat),
        "source_height": raw, "grid_height": grid, "delta_m": grid - raw,
    }
    return north_up[::-1], metadata, check


def build_window(code: str, bounds=None) -> dict:
    """仅 mask[i] == 1 时高程有效。n、step 保留为 X 轴的兼容字段。"""
    g = grid_for(code, bounds)
    if code in _SYNTHETIC:
        z = _synthetic(code)
        source, metadata, check = "synthetic", {"model": code}, None
    else:
        z, metadata, check = _read_dem(g)
        source = _DEM.name
    valid = np.isfinite(z)
    window = {
        "code": code, "lon": g.lon, "lat": g.lat, "bounds": g.bounds._asdict(),
        "nx": g.nx, "ny": g.ny, "stepX": g.step_x, "stepY": g.step_y,
        "n": g.nx, "step": g.step_x,
        "heights": np.where(valid, z, 0).ravel().tolist(),
        "mask": valid.astype(np.uint8).ravel().tolist(),
        "source": source, "source_meta": metadata, "center_check": check,
        "projection": g.projection, "height_unit": "m",
        "valid_count": int(valid.sum()),
    }
    if not _valid_cell(window, 0, 0):
        raise TerrainError("选区中心所在网格单元含无效高程")
    return window
