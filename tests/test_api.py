"""通过环回 HTTP 服务验证 JSON、PNG、掩膜和无 DEM 降级行为。"""
from contextlib import contextmanager
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
import json
from threading import Thread
import unittest
from unittest.mock import patch
from urllib.parse import urlencode
import warnings

import numpy as np
from rasterio.errors import NotGeoreferencedWarning
from rasterio.io import MemoryFile
from rasterio.transform import from_origin

from backend import terrain
import serve


class QuietHandler(serve.Handler):
    def log_message(self, *args):
        pass


@contextmanager
def dem(z, step=.001):
    """101×101 原像元，中心 (100, 38)。"""
    with MemoryFile() as mem:
        with mem.open(driver="GTiff", width=101, height=101, count=1, crs="EPSG:4326",
                      dtype=z.dtype, nodata=32767,
                      transform=from_origin(100 - 50.5 * step, 38 + 50.5 * step, step, step)) as src:
            src.write(z, 1)
        with patch.object(terrain.rasterio, "open", side_effect=lambda path: mem.open()):
            yield


class ApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
        cls.thread = Thread(target=cls.server.serve_forever, args=(.02,))
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.thread.join()
        cls.server.server_close()

    def tearDown(self):
        serve.window.cache_clear()
        serve.png.cache_clear()

    def get(self, route, status=200, **args):
        conn = HTTPConnection(*self.server.server_address, timeout=15)
        try:
            conn.request("GET", "/api/" + route + ("?" + urlencode(args) if args else ""))
            response = conn.getresponse()
            body = response.read()
            self.assertEqual(response.status, status, body[:160])
            self.assertEqual(int(response.getheader("Content-Length")), len(body))
            if status == 200 and route == "overview.png":
                self.assertEqual(response.getheader("Content-Type"), "image/png")
                self.assertTrue(body.startswith(b"\x89PNG\r\n\x1a\n"))
                with warnings.catch_warnings():
                    warnings.simplefilter("ignore", NotGeoreferencedWarning)
                    with MemoryFile(body) as mem, mem.open() as src:
                        self.assertEqual(src.count, 4)
                        return src.read()
            self.assertIn("application/json", response.getheader("Content-Type"))
            value = json.loads(body)
            if status != 200:
                self.assertTrue(value["error"])
            return value
        finally:
            conn.close()

    def test_missing_dem(self):
        with patch.object(terrain.rasterio, "open", side_effect=FileNotFoundError):
            meta = self.get("overview")
            self.assertEqual(set(meta), {"bounds", "presets"})
            self.assertEqual(len(meta["presets"]), 8)
            b = meta["bounds"]
            for p in meta["presets"]:
                self.assertEqual(set(p), {"code", "lon", "lat", "bounds"})
                self.assertTrue(b["west"] < p["lon"] < b["east"])
                self.assertTrue(b["south"] < p["lat"] < b["north"])
            self.get("overview.png", 503)
            self.get("terrain", 503, code="V1")
            self.get("geo", 503, code="S1", x=0, y=0)
            self.assertEqual(self.get("terrain", code="flat")["valid_count"], 121**2)
            self.get("geo", code="flat", x=-1800, y=1800)

    def test_invalid_queries(self):
        self.get("terrain", 400, code="unknown")
        self.get("terrain", 400, code="custom")
        self.get("geo", 400, code="flat", x="NaN", y=1)
        self.get("geo", 400, code="flat", x="inf", y=0)
        self.get("geo", 400, code="flat", x=1800.01, y=0)
        self.get("geo", 400, code="flat", y=0)
        with dem(np.ones((101, 101), dtype="float32")):
            for args in (dict(west=100), dict(west=100, east=100, south=38, north=38.01),
                         dict(west=100, east=100.01, south=38.01, north=38),
                         dict(west=100, east="nan", south=38, north=38.01),
                         dict(west=99.949, east=100, south=38, north=38.01)):
                with self.subTest(args=args):
                    self.get("terrain", 400, code="custom", **args)
                    self.get("overview.png", 400, **args)
                    self.get("geo", 400, code="custom", x=0, y=0, **args)

    def test_masked_rectangle_and_geo(self):
        z = np.full((101, 101), 3200, dtype="float32")
        z[:, :30] = 32767
        args = dict(code="custom", west=99.96, south=37.99, east=100.04, north=38.01)
        with dem(z):
            grid = self.get("terrain", **args)
            nx, ny = grid["nx"], grid["ny"]
            self.assertEqual(nx, 201)
            self.assertEqual(ny, 75)
            self.assertEqual(grid["bounds"], {k: args[k] for k in terrain.Bounds._fields})
            self.assertEqual(len(grid["heights"]), nx * ny)
            self.assertLess(grid["valid_count"], nx * ny)
            self.assertEqual(grid["valid_count"], sum(grid["mask"]))
            self.assertEqual(grid["heights"][nx * ny // 2], 3200)
            self.assertEqual(grid["heights"][0], 0)
            hx, hy = (nx // 2) * grid["stepX"], (ny // 2) * grid["stepY"]
            self.assertAlmostEqual(hx, 3513, delta=5)
            self.assertAlmostEqual(hy, 1110, delta=5)
            self.get("geo", 400, x=-hx, y=0, **args)
            self.get("geo", 400, x=hx + 0.1, y=0, **args)
            self.get("geo", 400, x=0, y=hy + 0.1, **args)
            for x, y in ((0, 0), (hx, hy), (hx, -hy)):
                point = self.get("geo", x=x, y=y, **args)
                xy = terrain.geo_to_local("custom", point["lon"], point["lat"], grid["bounds"])
                np.testing.assert_allclose(xy, (x, y), atol=1e-6)

    def test_empty_and_invalid_center(self):
        args = dict(west=99.98, south=37.99, east=100.02, north=38.01)
        z = np.full((101, 101), 32767, dtype="int16")
        with dem(z):
            self.assertIn("没有有效高程", self.get("terrain", 400, code="custom", **args)["error"])
            self.get("overview.png", 400, **args)
        z[:, :49] = 123
        with dem(z):
            self.assertIn("中心", self.get("terrain", 400, code="custom", **args)["error"])
            self.get("geo", 400, code="custom", x=-1200, y=0, **args)

    def test_center_cell_with_nodata_neighbor(self):
        # 中心原像元有效，东、北、东北相邻格点中任一个无效都不能建窗。
        args = dict(code="custom", west=99.99, south=37.99, east=100.01, north=38.01)
        for row, col in ((50, 51), (49, 50), (49, 51)):
            z = np.full((101, 101), 3200, dtype="float32")
            z[row, col] = 32767
            with self.subTest(row=row, col=col), dem(z, step=.0003):
                self.assertIn("中心所在网格单元", self.get("terrain", 400, **args)["error"])
                self.get("geo", 400, x=0, y=0, **args)

    def test_overview_mask_shading_and_crop(self):
        # 对称山脊两侧高程相同，西坡受光更亮。东北角为无数据。
        z = np.tile(4200 - 30 * np.abs(np.arange(101) - 50), (101, 1)).astype("float32")
        z[:30, 70:] = 32767
        with dem(z):
            meta = self.get("overview")
            self.assertAlmostEqual(meta["bounds"]["west"], 99.9495)
            image = self.get("overview.png")
            self.assertEqual(image.shape, (4, 101, 101))
            self.assertEqual(image[3, 10, 90], 0)
            self.assertEqual(image[3, 90, 90], 255)
            self.assertGreater(image[0, 50, 30], image[0, 50, 70])
            self.assertNotEqual(image[0, 50, 30], image[2, 50, 30])
            b = dict(west=99.998, south=37.999, east=100.002, north=38.001)
            self.get("terrain", 400, code="custom", **b)
            detail = self.get("overview.png", **b)
            self.assertEqual(detail.shape, (4, 640, 1280))
            self.assertTrue((detail[3] == 255).all())
            self.assertGreater(detail[0, 320, 100], detail[0, 320, -100])

    @unittest.skipUnless(terrain._DEM.is_file(), "本地未解压祁连山 DEM")
    def test_real_overview_and_zoom(self):
        meta = self.get("overview")
        image = self.get("overview.png")
        self.assertEqual(image.shape, (4, 960, 2400))
        self.assertAlmostEqual(image[3].mean() / 255, .466, delta=.01)
        b = dict(west=99.9, south=38.6, east=100.2, north=38.75)
        self.get("terrain", 400, code="custom", **b)
        detail = self.get("overview.png", **b)
        self.assertEqual(detail.shape, (4, 640, 1280))
        self.assertGreater(detail[0].std(), 10)
        p = meta["presets"][0]
        preset = self.get("terrain", code=p["code"])
        rounded = {k: f"{v:.9f}" for k, v in p["bounds"].items()}
        self.assertEqual(self.get("terrain", code="custom", **rounded), dict(preset, code="custom"))
        self.assertEqual(self.get("geo", code="custom", x=600, y=-300, **rounded),
                         self.get("geo", code=p["code"], x=600, y=-300))


if __name__ == "__main__":
    unittest.main()
