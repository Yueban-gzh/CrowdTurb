"""Cover the same slab geometry in preview, routing, live sessions and archives."""
from contextlib import closing
from copy import deepcopy
from io import BytesIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from urllib.request import urlopen

from apps.api.crowdturb.archive_review import inspect_archive
from apps.api.crowdturb.building_workbench import (
    building_identity, building_initial_agents, check_building_agents, prepare_building,
)
from apps.api.crowdturb.live_layout import prepare_live_layout
from apps.api.crowdturb.run_archive import write_archive
from apps.api.crowdturb.workbench import build_preview, load_layout, set_team_paths
from packages.solver.live import LiveCrowd
from packages.solver.population import PLACEMENT_VERSION
from packages.solver.stddn import StddnModel
from packages.solver.trajectory import TrajectorySolver
from test_system_api import ApiServerHarness, MODEL_PATH
from test_zoned_workbench import merge_building
from tools.audit_workbench_validation import ROOT, facility


def opened(level, x, y, w, h):
    scene = json.loads((ROOT / "apps/web/scene-config/scenes/acceptance/05_stair.building.json").read_bytes())
    scene["floors"][level]["geometry"]["openings"] = [
        {"id": "OP1", "name": "楼梯洞口", "x": x, "y": y, "w": w, "h": h}]
    return scene


class BuildingOpeningTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        set_team_paths(ROOT)

    def test_thin_passage_banks_block_both_floors_even_when_no_cell_centre_is_inside(self):
        import numpy as np
        from packages.solver.trajectory import Navigation
        scene = opened(0, 8, 8, .5, .5)
        scene["floors"][0]["geometry"]["openings"] = []
        for f in scene["floors"]:
            f["geometry"]["passages"] = [{
                "id": "P1", "name": "薄隔挡", "center": [5, 5], "direction": "y",
                "length": 2, "width": 1.8, "envelope_width": 2,
                "width_limits": [1, 2], "adjustable": True,
            }]
        _, rasters, layout, _ = prepare_building(scene, load_layout)
        live = prepare_live_layout(scene, load_layout)
        wider = deepcopy(scene)
        wider["floors"][1]["geometry"]["passages"][0]["width"] = 1.9
        _, changed, grid, _ = prepare_building(wider, load_layout)
        self.assertEqual(grid["walkable"], layout["walkable"])
        self.assertNotEqual(building_identity(grid, changed), building_identity(layout, rasters))
        self.assertEqual(len(layout["bank_rects"]), 4)
        self.assertEqual(live["opening_rects"], layout["opening_rects"] + layout["bank_rects"])
        nav = Navigation(layout["walkable"], layout["grid"], {"E": [(8, 0)]},
                         layout["connections"], live["opening_rects"])
        for level, raster in enumerate(rasters):
            self.assertFalse(raster["passage_wall_mask"].any())
            from scene_io import rasterize
            permitted = rasterize(scene["floors"][level])["point_permitted"]
            self.assertFalse(permitted([4.05, 5], .15))
            self.assertTrue(permitted([5, 5], .15))
            y = 5 + layout["building"]["floors"][level]["row"] * .5
            for a, b in ((3.98, 4.12), (6.02, 5.88)):
                self.assertFalse(nav.permits(np.array([a, y]), np.array([b, y])))
                self.assertTrue(nav.permits(np.array([a, y + 1]), np.array([b, y + 1])))
            self.assertTrue(nav.permits(np.array([5, y - 1]), np.array([5, y + 1])))

    @unittest.skipUnless(MODEL_PATH.is_file(), "requires local STDDN weights")
    def test_grid_only_bank_result_remains_readable_but_must_be_recomputed(self):
        from test_candidate_integration import upper_scene
        scene = upper_scene()
        solver = TrajectorySolver(StddnModel(MODEL_PATH))
        old = build_preview(ROOT, scene, solver, baseline_only=True, replay_grid_only_banks=True)
        archive = BytesIO()
        write_archive(archive, "old", {"run_id": "old", "source": "stddn"}, old)
        saved = inspect_archive(archive.read())["views"]["baseline"]
        with self.assertRaisesRegex(ValueError, "重新运行原方案"):
            build_preview(ROOT, scene, self.fail, saved_baseline=saved, baseline_only=True)
        current = build_preview(ROOT, scene, solver, baseline_only=True)["views"]["baseline"]["trajectory"]
        self.assertEqual(current["simulation_settings"]["collision_version"], "local-separation-3-banks")
        self.assertNotEqual(current["input_hash"], saved["trajectory"]["input_hash"])

    def test_restore_only_upper_landing_without_changing_original_floor_or_spawn_support(self):
        scene = opened(1, 3, 4, 4, 4)
        before = deepcopy(scene)
        _, rasters, layout, _ = prepare_building(scene, load_layout)
        self.assertEqual(scene, before)
        row = layout["building"]["floors"][1]["row"] + 15
        self.assertFalse(rasters[1]["walkable"][15, 8:12].any())
        self.assertEqual(layout["walkable"][row][7:13], [False, True, True, True, True, False])
        self.assertFalse(any(layout["walkable"][row - 1][8:12]))
        self.assertFalse(any(layout["density"][row][8:12]))
        self.assertEqual(len(layout["connections"]), 16)
        self.assertEqual(layout["exits"][0]["cells"], [(8, 0), (9, 0)])
        self.assertEqual(layout["walkable"], prepare_live_layout(scene, load_layout)["bundle"]["walkable"])

    def test_obstacles_always_win_over_restored_landing(self):
        for key, obj in (
            ("walls", {"id": "W", "name": "墙", "a": [4, 7.75], "b": [6, 7.75]}),
            ("obstacles", {"id": "O", "name": "设备", "x": 4, "y": 7.5, "w": 1, "h": .5}),
            ("facilities", facility("F", "展台", [5, 7.75], 1, .5)),
            ("passages", {"id": "P", "name": "过道", "center": [5, 7.75], "length": 2, "direction": "y",
                          "width": 1, "envelope_width": 2, "width_limits": [1, 2], "adjustable": True}),
        ):
            scene = opened(1, 4, 7.5, 2, .5)
            scene["floors"][1]["geometry"][key] = [obj]
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "楼梯平台"):
                prepare_building(scene, load_layout)
        with self.assertRaisesRegex(ValueError, "一楼楼梯平台"):
            prepare_building(opened(0, 4, 3.5, 2, .5), load_layout)
        with self.assertRaisesRegex(ValueError, "无法到达任何楼梯"):
            prepare_building(opened(1, 3, 4, 4, 4.5), load_layout)

    def test_same_grid_candidate_may_not_cover_or_move_a_baseline_person(self):
        scene = opened(0, 1.2, 1, 1, 1)
        scene["floors"][0]["geometry"]["openings"] = []
        original, rasters, layout, _ = prepare_building(scene, load_layout)
        agents = building_initial_agents(original, rasters, layout)
        x, y = agents[0]["position_m"]
        candidate = opened(0, x - .01, y - .01, .02, .02)
        raw, changed, grid, _ = prepare_building(candidate, load_layout)
        self.assertEqual(grid["walkable"], layout["walkable"])
        self.assertNotEqual(building_identity(grid, changed)[1], building_identity(layout, rasters)[1])
        with self.assertRaisesRegex(ValueError, "候选覆盖初始人员"):
            check_building_agents(agents, raw, changed, grid)

    @unittest.skipUnless(MODEL_PATH.is_file(), "requires local STDDN weights")
    def test_http_opening_validation_solve_and_archive(self):
        scene = opened(0, 1.2, 1, 1, 1)
        scene["floors"][1] = opened(1, 4, 7.5, 2, .5)["floors"][1]
        with TemporaryDirectory() as tmp, closing(ApiServerHarness(Path(tmp) / "test.sqlite3", MODEL_PATH)) as api:
            path = "/api/workbench/scene/validate"
            for spec in ((4, 0, .5, .5), (4, 0, 1, .5), (4.1, 0, .1, .1), (9.5, 1, 1, 1)):
                status, result = api.request("POST", path, {"scene": opened(0, *spec)})
                self.assertEqual(status, 422, result)
                self.assertIn("开洞", result["error"]["message"])
            status, preview = api.request("POST", path, {"scene": scene})
            self.assertEqual(status, 200, preview)
            status, task = api.request("POST", "/api/workbench/runs", {"scene": scene, "baseline_only": True})
            self.assertEqual(status, 202, task)
            job = api.wait_for_run(task["run"]["run_id"])
            self.assertEqual(job["status"], "succeeded", job)
            with urlopen(api.url + "/api/workbench/runs/" + job["run_id"] + "/archive") as stream:
                view = inspect_archive(stream.read())["views"]["baseline"]
            for raw, saved in zip(scene["floors"], view["layout"]["floors"]):
                self.assertEqual(raw["geometry"]["openings"], saved["geometry"]["openings"])
            trace = view["trajectory"]
            self.assertEqual(len(trace["exit_events"]), 25)
            self.assertEqual(trace["frames"][0]["agents"][:5], preview["initial_population"]["floors"][0]["agents"])
            for frame in trace["frames"]:
                for person in frame["agents"]:
                    x, y = person["position_m"]
                    self.assertFalse(1.2 < x < 2.2 and 1 < y < 2, (frame["time_s"], person))

    @unittest.skipUnless(MODEL_PATH.is_file(), "requires local STDDN weights")
    def test_live_steps_and_layout_replacement_respect_subcell_openings(self):
        definition = prepare_live_layout(opened(0, 3.45, 0, .06, 2.1), load_layout)
        live = LiveCrowd(StddnModel(MODEL_PATH), definition, rates=[2, 1])
        x, y = map(float, live.motion.state[0, :2])
        replacement = prepare_live_layout(opened(0, x - .01, y - .01, .02, .02), load_layout)
        with self.assertRaisesRegex(ValueError, "覆盖了行人"):
            live.replace_layout(replacement)
        for _ in range(65):
            live.advance()
            for person in live.frame()["agents"]:
                x, y = person["position_m"]
                self.assertFalse(3.45 < x < 3.51 and 0 < y < 2.1)
        self.assertGreater(live.entered, 25)

    @unittest.skipUnless(MODEL_PATH.is_file(), "requires local STDDN weights")
    def test_old_multizone_archive_is_readable_but_not_a_reusable_baseline(self):
        from unittest.mock import patch
        scene = merge_building()
        scene["floors"][0]["params"]["T"] = .08
        solver = TrajectorySolver(StddnModel(MODEL_PATH))
        # Model the old adapter by retaining density while omitting the new zone metadata.
        def old_loader(floor):
            native, raster = load_layout(floor)
            for name in ("zone_masks", "zone_counts", "zone_polygons", "point_in_zone"):
                raster.pop(name, None)
            return native, raster
        with patch("apps.api.crowdturb.workbench.load_layout", old_loader):
            result = build_preview(ROOT, scene, solver, baseline_only=True)
        _, rasters, layout, _ = prepare_building(scene, load_layout)
        old_hash = building_identity(layout, rasters, version=PLACEMENT_VERSION)[1]
        archive = BytesIO()
        write_archive(archive, "old", {"run_id": "old", "source": "stddn"}, result)
        saved = inspect_archive(archive.read())["views"]["baseline"]
        self.assertEqual(saved["trajectory"]["input_hash"], old_hash)
        self.assertNotEqual(old_hash, building_identity(layout, rasters)[1])
        with self.assertRaisesRegex(ValueError, "重新运行原方案"):
            build_preview(ROOT, scene, self.fail, saved_baseline=saved, baseline_only=True)
