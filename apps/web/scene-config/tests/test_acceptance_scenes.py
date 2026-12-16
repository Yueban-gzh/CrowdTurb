# -*- coding: utf-8 -*-
"""Issue #22 小场验收：直道、转角、门口、合流、楼梯的几何与通行预期。

这些场景只提供可复现的合成几何和几何层预期，不包含仿真轨迹、指标或
疏散结论。C 运行后应另存轨迹并核对违规穿越、人员重叠、异常停滞和人数收支。
"""

from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

import numpy as np
from jsonschema import Draft7Validator

ROOT = Path(__file__).resolve().parents[1]
REPO = ROOT.parents[2]
sys.path.insert(0, str(ROOT / "python"))
sys.path.insert(0, str(REPO))

from scene_io import _reachable, load_scene, rasterize, validate  # noqa: E402

ACCEPTANCE = ROOT / "scenes/acceptance"


def load(name):
    return load_scene(ACCEPTANCE / name)


def raster(scene):
    return rasterize(scene)


def reachable_cells(R):
    seeds = [cell for cells in R["exit_cells"].values() for cell in cells]
    return _reachable(R["walkable"], seeds)


def zone_support(R, index):
    return (R["zone_id"] == index) & R["walkable"]


def remove_cells(walkable, cells):
    result = walkable.copy()
    for i, j in cells:
        result[j, i] = False
    return result


class AcceptanceSchemaTests(unittest.TestCase):
    def test_all_floor_scenes_match_v03_schema_and_validate_clean(self):
        schema = json.loads((ROOT / "schema/scene_schema_v0.3.json").read_text(encoding="utf-8"))
        validator = Draft7Validator(schema)
        for name in ("01_straight_corridor.json", "02_corner.json", "03_doorway.json", "04_merge.json"):
            with self.subTest(scene=name):
                scene = load(name)
                validator.validate(scene)
                self.assertEqual(validate(scene), [])

    def test_stair_building_contains_two_valid_floor_scenes(self):
        schema = json.loads((ROOT / "schema/scene_schema_v0.3.json").read_text(encoding="utf-8"))
        validator = Draft7Validator(schema)
        building = json.loads((ACCEPTANCE / "05_stair.building.json").read_text(encoding="utf-8"))
        self.assertEqual(building["version"], "crowdturb-building-1")
        self.assertEqual(len(building["floors"]), 2)
        for floor in building["floors"]:
            validator.validate(floor)

    def test_sample_scenes_load_and_match_schema(self):
        for name in ("gym_example.json", "gym_facilities_example.json", "arena_complex_example.json",
                     "mall_demo.json", "passage_optimization_example.json", "floorplan_review_demo.json"):
            with self.subTest(scene=name):
                scene = load_scene(ACCEPTANCE.parent / name)
                schema_path = ROOT / f"schema/scene_schema_v{scene['version']}.json"
                schema = json.loads(schema_path.read_text(encoding="utf-8"))
                Draft7Validator(schema).validate(scene)


class StraightCorridorTests(unittest.TestCase):
    def setUp(self):
        self.scene = load("01_straight_corridor.json")
        self.R = raster(self.scene)

    def test_geometry_is_one_open_straight_room_with_one_exit(self):
        self.assertEqual((self.R["Nx"], self.R["Ny"]), (40, 12))
        self.assertEqual(int(self.R["walkable"].sum()), 382)
        self.assertEqual(self.R["exit_cells"], {"E1": [(39, 5), (39, 6)]})
        boundary = {(i, j) for j in (0, self.R["Ny"] - 1) for i in range(self.R["Nx"])}
        boundary |= {(i, j) for i in (0, self.R["Nx"] - 1) for j in range(self.R["Ny"])}
        walkable_boundary = {(i, j) for i, j in boundary if self.R["walkable"][j, i]}
        self.assertEqual(walkable_boundary, {(39, 5), (39, 6)})

    def test_all_people_have_a_route_to_the_only_exit(self):
        seen = reachable_cells(self.R)
        support = zone_support(self.R, 0)
        self.assertEqual(int(support.sum()), 32)
        self.assertTrue(bool(seen[support].all()))
        self.assertAlmostEqual(float(self.R["rho0"].sum()) * self.R["res"] ** 2, 20.0)


class CornerTests(unittest.TestCase):
    def setUp(self):
        self.scene = load("02_corner.json")
        self.R = raster(self.scene)

    def test_wall_blocks_direct_line_and_turn_is_required(self):
        # W1 在 y=5 挡住西侧直行；北侧纵向走廊只在 x=13 以东。
        self.assertTrue(self.R["wall_mask"][9, 10])
        self.assertTrue(self.R["wall_mask"][9, 20])
        for i in (26, 27, 28, 29, 30):
            self.assertTrue(self.R["walkable"][9, i], i)
        self.assertTrue(bool(self.R["walkable"][20, 27]))
        # 去掉转角连接区（x>=13 且 y<5）后，西侧人群无法到达出口。
        blocked = self.R["walkable"].copy()
        res = self.R["res"]
        for j in range(self.R["Ny"]):
            for i in range(self.R["Nx"]):
                if (i + 0.5) * res >= 13.0 and (j + 0.5) * res < 5.0:
                    blocked[j, i] = False
        seeds = [cell for cells in self.R["exit_cells"].values() for cell in cells]
        seen = _reachable(blocked, seeds)
        support = zone_support(self.R, 0)
        self.assertEqual(int((support & seen).sum()), 0)

    def test_people_reach_exit_after_the_turn(self):
        seen = reachable_cells(self.R)
        support = zone_support(self.R, 0)
        self.assertEqual(int(self.R["walkable"].sum()), 752)
        self.assertEqual(int(support.sum()), 48)
        self.assertTrue(bool(seen[support].all()))
        self.assertEqual(len(self.R["exit_cells"]["E1"]), 3)


class DoorwayTests(unittest.TestCase):
    def setUp(self):
        self.scene = load("03_doorway.json")
        self.R = raster(self.scene)
        self.door_cells = [(i, j) for i in (27, 28) for j in range(18, 22)]

    def test_single_one_metre_door_is_the_only_connection(self):
        self.assertEqual((self.R["Nx"], self.R["Ny"]), (56, 40))
        self.assertEqual(int(self.R["walkable"].sum()), 1988)
        self.assertEqual(len(self.R["exit_cells"]["E1"]), 4)
        for i, j in self.door_cells:
            self.assertTrue(self.R["walkable"][j, i], (i, j))
            self.assertFalse(self.R["wall_mask"][j, i], (i, j))
        # 门洞上下都是墙，没有绕行通路。
        for j in (10, 30):
            self.assertTrue(self.R["wall_mask"][j, 27], (27, j))
            self.assertTrue(self.R["wall_mask"][j, 28], (28, j))

    def test_blocking_door_disconnects_the_crowd_room(self):
        seeds = [cell for cells in self.R["exit_cells"].values() for cell in cells]
        blocked = remove_cells(self.R["walkable"], self.door_cells)
        seen = _reachable(blocked, seeds)
        self.assertFalse(bool(seen[20, 10]))
        self.assertTrue(bool(seen[20, 40]))
        original = reachable_cells(self.R)
        support = zone_support(self.R, 0)
        self.assertEqual(int(support.sum()), 256)
        self.assertTrue(bool(original[support].all()))


class MergeTests(unittest.TestCase):
    def setUp(self):
        self.scene = load("04_merge.json")
        self.R = raster(self.scene)
        self.south_door = [(i, j) for i in (11, 12) for j in range(4, 8)]
        self.north_door = [(i, j) for i in (11, 12) for j in range(16, 20)]

    def test_two_inlets_feed_one_shared_exit(self):
        self.assertEqual((self.R["Nx"], self.R["Ny"]), (32, 24))
        self.assertEqual(int(self.R["walkable"].sum()), 616)
        self.assertEqual(len(self.R["exit_cells"]["E1"]), 4)
        seen = reachable_cells(self.R)
        for index in (0, 1):
            support = zone_support(self.R, index)
            self.assertEqual(int(support.sum()), 32)
            self.assertTrue(bool(seen[support].all()))
        for i, j in self.south_door + self.north_door:
            self.assertTrue(self.R["walkable"][j, i], (i, j))

    def test_each_source_depends_on_its_own_inlet(self):
        seeds = [cell for cells in self.R["exit_cells"].values() for cell in cells]
        south_closed = _reachable(remove_cells(self.R["walkable"], self.south_door), seeds)
        north_closed = _reachable(remove_cells(self.R["walkable"], self.north_door), seeds)
        south_zone = zone_support(self.R, 0)
        north_zone = zone_support(self.R, 1)
        self.assertEqual(int((south_zone & south_closed).sum()), 0)
        self.assertTrue(bool(south_closed[north_zone].all()))
        self.assertEqual(int((north_zone & north_closed).sum()), 0)
        self.assertTrue(bool(north_closed[south_zone].all()))


class StairTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from apps.api.crowdturb.building_workbench import prepare_building
        from apps.api.crowdturb.workbench import load_layout, set_team_paths

        set_team_paths(REPO)
        building = json.loads((ACCEPTANCE / "05_stair.building.json").read_text(encoding="utf-8"))
        cls.building = building
        cls.normalized, cls.rasters, cls.layout, cls.problems = prepare_building(building, load_layout)

    def test_building_composition_has_expected_rows_and_stair_columns(self):
        layout = self.layout
        self.assertEqual(layout["grid"]["nx"], 20)
        self.assertEqual(layout["grid"]["ny"], 69)
        self.assertEqual(layout["building"]["floors"], [
            {"row": 0, "rows": 20, "height_m": 0},
            {"row": 49, "rows": 20, "height_m": 3.5},
        ])
        stair = layout["building"]["stair"]
        self.assertEqual((stair["row"], stair["rows"]), (29, 11))
        self.assertEqual((stair["left_m"], stair["right_m"]), (4.0, 6.0))
        self.assertEqual([item["cells"] for item in layout["exits"]], [[(8, 0), (9, 0)]])
        self.assertEqual(len(layout["connections"]), 16)
        self.assertEqual(self.problems, [])

    def test_floor_rasters_keep_crowd_and_exit_counts(self):
        self.assertEqual(int(self.rasters[0]["walkable"].sum()), 326)
        self.assertEqual(int(self.rasters[1]["walkable"].sum()), 324)
        self.assertAlmostEqual(float(self.rasters[0]["rho0"].sum()) * self.rasters[0]["res"] ** 2, 5.0)
        self.assertAlmostEqual(float(self.rasters[1]["rho0"].sum()) * self.rasters[1]["res"] ** 2, 20.0)

    def test_both_floor_crowds_route_to_the_lower_exit_through_stairs(self):
        from packages.solver.trajectory import Navigation

        cells = {item["exit_id"]: item["cells"] for item in self.layout["exits"]}
        nav = Navigation(self.layout["walkable"], self.layout["grid"], cells, self.layout["connections"])
        for index, raster in enumerate(self.rasters):
            offset = self.layout["building"]["floors"][index]["row"]
            support = (raster["zone_id"] >= 0) & raster["walkable"]
            for row, column in np.argwhere(support):
                cell = (int(column), int(row) + offset)
                self.assertIn(cell, nav.next_cell, cell)
        # 每个楼梯列都从一层平台经楼梯段连到二层平台。
        stair = self.layout["building"]["stair"]
        lower_row = 7
        upper_row = 15 + self.layout["building"]["floors"][1]["row"]
        for column in range(8, 12):
            self.assertEqual(self.layout["connections"][(column, lower_row)], (column, stair["row"]))
            self.assertEqual(self.layout["connections"][(column, stair["row"] + stair["rows"] - 1)],
                             (column, upper_row))


if __name__ == "__main__":
    unittest.main()
