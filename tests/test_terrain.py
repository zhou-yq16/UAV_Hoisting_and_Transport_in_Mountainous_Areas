"""在项目根目录运行 python -B -m unittest discover -s tests -p test_terrain.py -v。"""
import json
import unittest
from unittest.mock import patch

import numpy as np
from rasterio.io import MemoryFile
from rasterio.transform import from_origin

from backend import terrain


CENTERS = {
    "V1": (100.059577, 38.698074), "V2": (98.399760, 39.284494),
    "R1": (97.912783, 39.370733), "R2": (100.831410, 38.154773),
    "B1": (95.002781, 39.293118), "B2": (100.896089, 37.581558),
    "S1": (95.813151, 39.715686), "S2": (101.025176, 38.215140),
}
SYNTHETIC = ("flat", "slope", "valley", "ridge")
MID = 60 * 121 + 60


class TerrainTests(unittest.TestCase):
    def check_window(self, code, w):
        self.assertEqual(json.loads(json.dumps(w, allow_nan=False)), w)
        self.assertEqual((w["code"], w["n"], w["step"]), (code, 121, 30))
        self.assertEqual((w["lon"], w["lat"]), CENTERS.get(code, CENTERS["S2"]))
        self.assertEqual((w["nx"], w["ny"], w["stepX"], w["stepY"]), (121, 121, 30, 30))
        self.assertEqual(set(w["bounds"]), {"west", "south", "east", "north"})
        self.assertEqual(len(w["heights"]), 121**2)
        self.assertEqual(len(w["mask"]), 121**2)
        self.assertTrue(all(type(m) is int and m in (0, 1) for m in w["mask"]))
        self.assertEqual(w["valid_count"], sum(w["mask"]))
        self.assertTrue(all(m or h == 0 for h, m in zip(w["heights"], w["mask"])))

    def test_synthetic_without_dem(self):
        with patch.object(terrain.rasterio, "open", side_effect=AssertionError("读取了 DEM")):
            for code in SYNTHETIC:
                with self.subTest(code=code):
                    w = terrain.build_window(code)
                    self.check_window(code, w)
                    self.assertEqual(w["source"], "synthetic")
                    self.assertEqual(w["valid_count"], 121**2)

    def test_flat_and_slope_order(self):
        self.assertEqual(set(terrain.build_window("flat")["heights"]), {0})
        h = terrain.build_window("slope")["heights"]
        self.assertEqual([h[0], h[120], h[-121], h[-1]], [-270, 90, -90, 270])
        self.assertEqual((h[MID], h[MID + 1], h[MID + 121]), (0, 3, 1.5))

    def test_valley_and_ridge_sections(self):
        for code, section in (("valley", [360, 18, 0, 18, 360]),
                              ("ridge", [0, 60, 120, 60, 0])):
            with self.subTest(code=code):
                z = np.reshape(terrain.build_window(code)["heights"], (121, 121))
                np.testing.assert_allclose(z[60, [0, 57, 60, 63, 120]], section)
                np.testing.assert_array_equal(z[0], z[-1])

    def test_coordinates_origin_axes_and_roundtrip(self):
        for code in (*CENTERS, *SYNTHETIC):
            lon, lat = CENTERS.get(code, CENTERS["S2"])
            with self.subTest(code=code):
                np.testing.assert_allclose(terrain.local_to_geo(code, 0, 0),
                                           (lon, lat), rtol=0, atol=1e-10)
                self.assertGreater(terrain.local_to_geo(code, 30, 0)[0], lon)
                self.assertGreater(terrain.local_to_geo(code, 0, 30)[1], lat)
                for x, y in ((0, 0), (-1800, -1800), (-1800, 1800),
                             (1800, -1800), (1800, 1800), (-41.2, 617.5)):
                    geo = terrain.local_to_geo(code, x, y)
                    np.testing.assert_allclose(terrain.geo_to_local(code, *geo),
                                               (x, y), rtol=0, atol=1e-5)

    def test_custom_axes_and_limits(self):
        def rectangle(width, height):
            west = terrain.local_to_geo("S2", -width / 2, 0)[0]
            east = terrain.local_to_geo("S2", width / 2, 0)[0]
            south = terrain.local_to_geo("S2", 0, -height / 2)[1]
            north = terrain.local_to_geo("S2", 0, height / 2)[1]
            return terrain.Bounds(west, south, east, north)

        for width, height in ((600, 12000), (12000, 600), (1490, 2710)):
            with self.subTest(width=width, height=height):
                b = rectangle(width, height)
                g = terrain.grid_for("custom", b)
                for count, step, length in ((g.nx, g.step_x, width), (g.ny, g.step_y, height)):
                    self.assertEqual(count, min(201, 1 + 2 * round(length / 60)))
                    self.assertAlmostEqual((count - 1) * step, length, delta=0.01)
                point = terrain.local_to_geo("custom", -251, 127, b)
                np.testing.assert_allclose(terrain.geo_to_local("custom", *point, b), (-251, 127), atol=1e-6)
        for width, height in ((599, 900), (900, 599), (12001, 900), (900, 12001)):
            with self.assertRaisesRegex(terrain.TerrainError, "600"):
                terrain.grid_for("custom", rectangle(width, height))

    def test_center_requires_all_four_samples(self):
        for row, col in ((60, 60), (60, 61), (61, 60), (61, 61)):
            with self.subTest(row=row, col=col):
                z = np.zeros((121, 121))
                z[row, col] = np.nan
                with patch.object(terrain, "_read_dem", return_value=(z, {}, {})):
                    with self.assertRaisesRegex(terrain.TerrainError, "中心"):
                        terrain.build_window("S2")

    def test_geo_shared_cell_on_exact_gridline(self):
        # 前端坐标 u 恰为 1，若先加半宽再除以步长则为 0.9999999999999997。
        g = {"nx": 21, "ny": 5, "stepX": 29.7, "stepY": 32.2, "mask": [1] * 105,
             "projection": terrain.grid_for("S2").projection}
        x = -9 * g["stepX"]
        g["mask"][2 * 21 + 2] = 0
        self.assertIn("lon", terrain.point_geo(g, x - 1e-8, 0))
        with self.assertRaisesRegex(terrain.TerrainError, "无效高程"):
            terrain.point_geo(g, x, 0)

    def test_preset_tolerance(self):
        for p in terrain.presets():
            b = p["bounds"]
            grid = terrain.grid_for(p["code"])
            self.assertEqual(terrain.grid_for("custom", dict(b, east=b["east"] + 1e-9)), grid)
            self.assertNotEqual(terrain.grid_for("custom", dict(b, east=b["east"] + 2e-9)), grid)

    def test_unknown_code(self):
        for func, args in ((terrain.build_window, ()), (terrain.local_to_geo, (0, 0)),
                           (terrain.geo_to_local, (101, 38))):
            with self.assertRaises(ValueError):
                func("X1", *args)

    def test_reproject_nodata_zero_and_orientation(self):
        # 四个象限从西北顺时针分别为 30、40、有效零、10，西南和东北角为缺值。
        lon, lat = CENTERS["S2"]
        z = np.zeros((101, 101), dtype="float32")
        z[:50, :50], z[:50, 50:], z[50:, :50] = 30, 40, 10
        z[75:, :25] = z[:25, 75:] = 32767
        affine = from_origin(lon - 0.02525, lat + 0.02525, 0.0005, 0.0005)
        with MemoryFile() as mem:
            with mem.open(driver="GTiff", width=101, height=101, count=1,
                          crs="EPSG:4326", dtype=z.dtype, nodata=32767, transform=affine) as src:
                src.write(z, 1)
            with patch.object(terrain.rasterio, "open", return_value=mem.open()):
                w = terrain.build_window("S2")
        self.check_window("S2", w)
        h, m = w["heights"], w["mask"]
        for i in (0, -1):
            self.assertEqual((h[i], m[i]), (0, 0))
        self.assertEqual(w["center_check"]["source_height"], 0)
        self.assertEqual(m[MID], 1)
        for row, col, value in ((40, 40, 10), (40, 80, 0), (80, 40, 30), (80, 80, 40)):
            i = row * 121 + col
            self.assertEqual((h[i], m[i]), (value, 1))
        self.assertLessEqual(max(h), 40)

    @unittest.skipUnless(terrain._DEM.is_file(), "本地未解压祁连山 DEM")
    def test_all_presets_reproduce_as_custom(self):
        self.assertEqual({p["code"]: (p["lon"], p["lat"]) for p in terrain.presets()}, CENTERS)
        for p in terrain.presets():
            with self.subTest(code=p["code"]):
                w = terrain.build_window(p["code"])
                self.check_window(p["code"], w)
                self.assertEqual(w["valid_count"], 121**2)
                self.assertEqual(w["bounds"], p["bounds"])
                rounded = {k: round(v, 9) for k, v in p["bounds"].items()}
                for bounds in (p["bounds"], rounded):
                    self.assertEqual(terrain.build_window("custom", bounds), dict(w, code="custom"))

    @unittest.skipUnless(terrain._DEM.is_file(), "本地未解压祁连山 DEM")
    def test_real_dem_control_points(self):
        # 原图行列从左上角按 0 起算。控制点直接取自源文件，不取重投影结果。
        for code, row, col, height in (("S2", 6515, 27710, 2878), ("V1", 4723, 24127, 2156)):
            with self.subTest(code=code):
                w = terrain.build_window(code)
                self.check_window(code, w)
                self.assertEqual(w["valid_count"], 121**2)
                self.assertEqual(w["source_meta"]["nodata"], 32767)
                check = w["center_check"]
                self.assertEqual((check["source_row"], check["source_col"],
                                  check["source_height"]), (row, col, height))
                self.assertEqual(check["grid_height"], w["heights"][MID])
                self.assertAlmostEqual(check["delta_m"], w["heights"][MID] - height)
                self.assertLess(abs(check["delta_m"]), 2.0)
                xy = terrain.geo_to_local(code, check["source_lon"], check["source_lat"])
                self.assertLess(np.hypot(*xy), 0.1)


if __name__ == "__main__":
    unittest.main()
