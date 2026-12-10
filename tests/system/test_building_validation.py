"""Regression checks for actual upper-floor destinations in the A/E adapter."""

from copy import deepcopy
import unittest

from apps.api.crowdturb.building_workbench import prepare_building
from apps.api.crowdturb.workbench import load_layout, set_team_paths
from tools.audit_workbench_validation import ROOT, empty_building, facility


class BuildingValidationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        set_team_paths(ROOT)

    def test_upper_unused_exit_does_not_reject_clear_facility_or_mutate_input(self):
        scene = empty_building()
        upper = scene["floors"][1]
        upper["geometry"]["facilities"] = [facility("FU", "二层服务台", [24, .8], 2, 1)]
        upper["variable_parameters"] = [{"name": "模板出口宽度", "type": "exit_width", "target_id": "E1", "unit": "m",
            "allowed_range": [3, 5], "current_value": 4, "scene_diff": [{"exit_id": "E1", "width": 4}]}]
        before = deepcopy(scene)
        normalized, _, layout, _ = prepare_building(scene, load_layout)
        self.assertEqual(scene, before)
        self.assertEqual(normalized["floors"][1]["exits"], upper["exits"])
        self.assertEqual(normalized["floors"][1]["variable_parameters"], upper["variable_parameters"])
        self.assertEqual(len(layout["exits"]), 1)
        self.assertEqual(layout["exits"][0]["exit_id"], "E1")

    def test_actual_lower_exit_clearance_and_upper_boundary_still_checked(self):
        scene = empty_building()
        scene["floors"][0]["geometry"]["facilities"] = [facility("FL", "一层服务台", [24, .8], 2, 1)]
        with self.assertRaisesRegex(ValueError, "一楼.*距出口.*小于"):
            prepare_building(scene, load_layout)
        scene = empty_building()
        scene["floors"][1]["geometry"]["facilities"] = [facility("FU", "越界服务台", [-1, 24])]
        with self.assertRaisesRegex(ValueError, "二楼.*超出场地边界"):
            prepare_building(scene, load_layout)

    def test_stair_platform_and_real_upper_route_remain_required(self):
        scene = empty_building()
        scene["floors"][1]["geometry"]["obstacles"] = [{"id": "OB", "name": "平台阻挡", "x": 23, "y": 19.5, "w": 2, "h": 1}]
        with self.assertRaisesRegex(ValueError, "楼梯平台被墙或设施占用"):
            prepare_building(scene, load_layout)
        scene = empty_building()
        scene["floors"][1]["geometry"]["walls"] = [[0, 10, 48, 10]]
        with self.assertRaisesRegex(ValueError, "二楼.*人群区.*无法到达.*楼梯"):
            prepare_building(scene, load_layout)


if __name__ == "__main__":
    unittest.main()
