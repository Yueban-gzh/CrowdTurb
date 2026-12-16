"""Exercise A's merge fixture through direct sampling and the building adapter."""
import json
import unittest

from apps.api.crowdturb.building_workbench import (
    build_building_preview, building_identity, default_building, prepare_building, preview_initial_population,
)
from apps.api.crowdturb.simulation_input import initial_agents
from apps.api.crowdturb.workbench import load_layout, set_team_paths
from packages.solver.population import PLACEMENT_VERSION, ZONED_PLACEMENT_VERSION, agent_radius
from tools.audit_workbench_validation import ROOT, empty_building


def merge_building():
    floor = json.loads((ROOT / "apps/web/scene-config/scenes/acceptance/04_merge.json").read_bytes())
    scene = default_building(floor)
    scene["stair"].update(x_m=10, lower_y_m=3, upper_y_m=8)
    scene["floors"][1]["crowd"]["zones"] = []
    return scene


class ZonedPopulationIntegrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        set_team_paths(ROOT)

    def test_merge_has_two_real_streams_in_preview_and_solver_input(self):
        from scene_io import point_in_polygon, rasterize
        from test_candidate_integration import stationary_mock

        scene = merge_building()
        floor = scene["floors"][0]
        starts = initial_agents(rasterize(floor), 30, id_prefix="F1")
        zones = floor["crowd"]["zones"]
        self.assertEqual([sum(point_in_polygon(*a["position_m"], zone["polygon"]) for a in starts)
                          for zone in zones], [15, 15])
        preview = preview_initial_population(scene, load_layout)["initial_population"]
        self.assertEqual(preview["placement_version"], ZONED_PLACEMENT_VERSION)
        self.assertEqual(preview["floors"][0]["agents"], starts)

        def simulate(request):
            self.assertEqual(request.placement_version, ZONED_PLACEMENT_VERSION)
            self.assertEqual(request.initial_agents, starts)
            return stationary_mock(request)

        result = build_building_preview(scene, load_layout, simulate, baseline_only=True)
        saved = result["views"]["baseline"]
        self.assertEqual(saved["trajectory"]["frames"][0]["agents"], starts)
        _, rasters, layout, _ = prepare_building(scene, load_layout)
        legacy = building_identity(layout, rasters, version=PLACEMENT_VERSION)
        self.assertNotEqual(saved["trajectory"]["input_hash"], legacy[1])
        saved["trajectory"]["input_hash"] = legacy[1]
        with self.assertRaisesRegex(ValueError, "重新运行原方案"):
            build_building_preview(scene, load_layout, self.fail, saved_baseline=saved, baseline_only=True)

    def test_unchanged_cell_masks_do_not_hide_a_changed_polygon(self):
        scene = merge_building()
        _, before, layout, _ = prepare_building(scene, load_layout)
        scene["floors"][0]["crowd"]["zones"][0]["polygon"][0][0] += .05
        _, after, other, _ = prepare_building(scene, load_layout)
        self.assertEqual(before[0]["input_hash"], after[0]["input_hash"])
        self.assertNotEqual(building_identity(layout, before), building_identity(other, after))

    def test_direct_raster_sampling_avoids_a_subcell_opening(self):
        from scene_io import rasterize

        floor = empty_building()["floors"][0]
        old = rasterize(floor)
        x, y = initial_agents(old, 2)[0]["position_m"]
        floor["geometry"]["openings"] = [{"id": "O1", "name": "小洞", "x": x - .01, "y": y - .01,
                                           "w": .02, "h": .02}]
        opened = rasterize(floor)
        self.assertFalse(opened["opening_mask"].any())
        starts = initial_agents(opened, 2)
        radius = agent_radius(opened["res"], opened["res"])
        self.assertEqual(len(starts), 2)
        self.assertTrue(all(opened["point_permitted"](a["position_m"], radius) for a in starts))
        self.assertFalse(opened["point_permitted"]([x, y], radius))

    def test_upper_only_multiple_zones_mark_the_real_behavior_hash(self):
        from test_system_api import MODEL_PATH
        from packages.solver.stddn import StddnModel
        from packages.solver.trajectory import TrajectorySolver, _digest

        if not MODEL_PATH.is_file():
            self.skipTest("requires local STDDN weights")
        scene = merge_building()
        scene["floors"].reverse()
        scene["floors"][0]["params"]["T"] = .08
        solver = TrajectorySolver(StddnModel(MODEL_PATH))
        result = build_building_preview(scene, load_layout, solver, baseline_only=True)
        trace = result["views"]["baseline"]["trajectory"]
        grid = trace["grid"]
        self.assertEqual(trace["behavior_hash"], _digest({
            "initial": trace["frames"][0]["agents"], "desired_speed": scene["floors"][0]["params"]["walk_speed"],
            "radius": agent_radius(grid["dx"], grid["dy"]), "initial_placement_policy": ZONED_PLACEMENT_VERSION,
            "lane_offset_policy": "id-hash-right-0.12-0.9", "speed_policy": "id-hash-0.9-1.1",
        }))
