"""Floor-slab openings: schema, load/validate, rasterization and NPZ export.

Opening semantics: an axis-aligned rectangle in geometry.openings is a hole in
the floor slab of that floor — cell centers inside it are not walkable on this
floor. The stair arrival platform (inside the opening) is re-added as walkable
by the building layer when composing the double-floor grid.
"""

import copy
import json
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
from jsonschema import Draft7Validator

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python"))
from scene_io import initial_position_clear, load_scene, rasterize, validate, export_npz


def make_scene(openings=None):
    return {
        "version": "0.3",
        "meta": {"name": "opening-test", "revision": 1},
        "geometry": {
            "size": [10.0, 10.0],
            "resolution": 0.5,
            "walls": [],
            "obstacles": [],
            "openings": [] if openings is None else openings,
        },
        "exits": [{"id": "E1", "name": "南出口", "side": "S", "offset": 4.0, "width": 2.0}],
        "crowd": {"zones": [{
            "id": "Z1", "name": "人群区", "polygon": [[1, 1], [4, 1], [4, 4], [1, 4]],
            "count": 9, "profile": "standing",
        }]},
        "params": {"walk_speed": 1.2, "T": 100},
    }


OPENING = {"id": "OP1", "name": "楼梯洞口", "x": 5.0, "y": 5.0, "w": 2.0, "h": 2.0}


class OpeningTests(unittest.TestCase):
    def test_rejects_non_array_and_undeclared_or_non_numeric_attributes(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "bad.json"
            for value in (OPENING, [dict(OPENING, depth=1)], [dict(OPENING, x=True)], [None]):
                path.write_text(json.dumps(make_scene(value)), encoding="utf-8")
                with self.subTest(value=value), self.assertRaisesRegex(ValueError, "开洞|openings"):
                    load_scene(path)

    def test_subcell_hole_blocks_continuous_footprint_and_changes_input_only(self):
        small = dict(OPENING, x=1.3, y=1, w=.3, h=.5)
        scene = make_scene([small])
        self.assertFalse(initial_position_clear(scene, [1.45, 1.3], .15))
        self.assertFalse(initial_position_clear(scene, [1.7, 1.3], .15))
        self.assertTrue(initial_position_clear(scene, [1.8, 1.3], .15))
        before, opened = rasterize(make_scene()), rasterize(scene)
        self.assertFalse(opened["opening_mask"].any())
        for key in ("mask_hash", "walkable_hash"):
            self.assertEqual(before[key], opened[key])
        for key in ("input_hash", "layout_hash"):
            self.assertNotEqual(before[key], opened[key])
            other = dict(OPENING, id="OP2")
            self.assertEqual(rasterize(make_scene([other, small]))[key], rasterize(make_scene([small, other]))[key])

    def test_exit_segment_overlap_or_blocked_cell_rejects_partial_opening(self):
        for side, x, y, w, h, rejected in (
            ("S", 4, 0, .5, .5, True), ("S", 4.1, .2, .3, .1, True),
            ("S", 4.1, 0, .1, .1, True), ("N", 4.1, 9.9, .1, .1, True),
            ("W", 0, 4.1, .1, .1, True), ("E", 9.9, 4.1, .1, .1, True),
            ("S", 3.9, 0, .1, .1, False), ("S", 4.1, .1, .1, .1, False),
        ):
            scene = make_scene([dict(OPENING, x=x, y=y, w=w, h=h)])
            scene["exits"][0]["side"] = side
            errors = [p["msg"] for p in validate(scene) if p["level"] == "error"]
            with self.subTest(side=side, x=x, y=y):
                self.assertEqual(any("开洞覆盖出口 E1" in m for m in errors), rejected, errors)

    def test_schema_accepts_openings_and_keeps_plain_scenes_valid(self):
        schema = json.loads((ROOT / "schema/scene_schema_v0.3.json").read_text(encoding="utf-8"))
        Draft7Validator(schema).validate(make_scene([OPENING]))
        Draft7Validator(schema).validate(make_scene())
        bad = copy.deepcopy(OPENING)
        del bad["w"]
        with self.assertRaises(Exception):
            Draft7Validator(schema).validate(make_scene([bad]))

    def test_load_scene_checks_openings(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "scene.json"
            path.write_text(json.dumps(make_scene([OPENING]), ensure_ascii=False), encoding="utf-8")
            self.assertEqual(load_scene(path)["geometry"]["openings"], [OPENING])

            bad = make_scene([{**OPENING, "w": 0}])
            path.write_text(json.dumps(bad), encoding="utf-8")
            with self.assertRaises(ValueError):
                load_scene(path)

            dup = make_scene([OPENING, dict(OPENING)])
            path.write_text(json.dumps(dup), encoding="utf-8")
            with self.assertRaises(ValueError):
                load_scene(path)

            old = make_scene([OPENING])
            old["version"] = "0.2"
            path.write_text(json.dumps(old), encoding="utf-8")
            with self.assertRaises(ValueError):
                load_scene(path)

    def test_validate_flags_out_of_bounds_and_nonpositive(self):
        scene = make_scene([{**OPENING, "x": 9.5, "w": 1.0}])
        msgs = [p["msg"] for p in validate(scene)]
        self.assertTrue(any("超出场地边界" in m for m in msgs), msgs)
        bad = make_scene([{**OPENING, "h": 0}])
        self.assertTrue(any("宽高必须为正" in p["msg"] for p in validate(bad)))

    def test_rasterize_excludes_opening_cells(self):
        base = rasterize(make_scene())
        scene = make_scene([OPENING])
        opened = rasterize(scene)
        self.assertEqual(int(base["walkable"].sum() - opened["walkable"].sum()), 16)
        self.assertEqual(int(opened["opening_mask"].sum()), 16)
        # cell centers inside the opening: ix 10-13, iy 10-13 -> (5.25..6.75)
        self.assertTrue(opened["opening_mask"][10:14, 10:14].all())
        self.assertFalse(opened["walkable"][10:14, 10:14].any())
        self.assertTrue(base["walkable"][10:14, 10:14].all())
        # 相邻楼面/周边格子仍可走
        self.assertTrue(opened["walkable"][10, 9])
        self.assertTrue(opened["walkable"][9, 10])
        self.assertTrue(opened["walkable"][10, 14])
        # 开洞不改变障碍掩码与人群区总量
        self.assertTrue(np.array_equal(base["obstacle_mask"], opened["obstacle_mask"]))
        self.assertAlmostEqual(float(opened["rho0"].sum()) * opened["res"] ** 2, 9.0, places=6)
        self.assertEqual(validate(scene), [])

    def test_export_npz_contains_opening_mask_and_openings(self):
        scene = make_scene([OPENING])
        with tempfile.TemporaryDirectory() as tmp:
            path = export_npz(scene, Path(tmp) / "scene.npz")
            with np.load(path, allow_pickle=False) as data:
                self.assertEqual(int(data["opening_mask"].sum()), 16)
                self.assertEqual(json.loads(str(data["openings_json"]))[0]["id"], "OP1")
                self.assertEqual(int(data["walkable"].sum()), 328 - 16)


if __name__ == "__main__":
    unittest.main()
