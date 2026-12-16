"""One global lattice, independent quotas and additive overlapping supports."""
import math
import unittest
from itertools import combinations

from packages.solver.population import place_initial_agents, placement_version


class ZonedPopulationTests(unittest.TestCase):
    def test_matching_quota_and_side_length_do_not_fill_a_single_row(self):
        raster = {"res": 1, "rho0": [[1] * 16] * 8, "zone_counts": [8, 8],
                  "zone_masks": [[[1] * 8 + [0] * 8] * 8, [[0] * 8 + [1] * 8] * 8]}
        agents = place_initial_agents(raster, 16)
        for half in (0, 1):
            points = [a["position_m"] for a in agents if int(a["position_m"][0] / 8) == half]
            self.assertEqual(len(points), 8)
            self.assertEqual({(int(x // 4), int(y // 4)) for x, y in points},
                             {(half * 2 + i, j) for i in range(2) for j in range(2)})

    def test_sparse_uniform_zones_do_not_collapse_into_the_first_cells(self):
        raster = {"res": 1, "rho0": [[1] * 18], "zone_counts": [3, 3],
                  "zone_masks": [[[1] * 9 + [0] * 9], [[0] * 9 + [1] * 9]]}
        agents = place_initial_agents(raster, 6)
        self.assertEqual([int(a["position_m"][0]) for a in agents], [1, 4, 7, 10, 13, 16])

    def test_adjacent_unequal_quotas_keep_spacing_and_stable_ids(self):
        raster = {"res": 1, "rho0": [[1, 1, 4, 4]], "zone_counts": [2, 8],
                  "zone_masks": [[[1, 1, 0, 0]], [[0, 0, 1, 1]]]}
        agents = place_initial_agents(raster, 10, id_prefix="F1")
        self.assertEqual(agents, place_initial_agents(raster, 10, id_prefix="F1"))
        self.assertEqual([a["agent_id"] for a in agents], [f"F1-{i:04d}" for i in range(10)])
        self.assertEqual(sum(a["position_m"][0] < 2 for a in agents), 2)
        self.assertTrue(all(math.dist(a["position_m"], b["position_m"]) >= .32 - 1e-7
                            for a, b in combinations(agents, 2)))

    def test_unused_space_elsewhere_cannot_cover_an_independent_shortfall(self):
        plain = {"res": 1, "rho0": [[12, 1, 1, 1]]}
        self.assertEqual(len(place_initial_agents(plain, 15)), 15)
        raster = {**plain, "zone_counts": [12, 3], "zone_masks": [[[1, 0, 0, 0]], [[0, 1, 1, 1]]]}
        with self.assertRaisesRegex(ValueError, "序号 1.*无法.*12.*不会自动减人"):
            place_initial_agents(raster, 15)
        with self.assertRaisesRegex(ValueError, "分区人数"):
            place_initial_agents(raster, 14)

    def test_cell_centre_in_one_zone_does_not_authorize_points_in_another(self):
        raster = {"res": 1, "rho0": [[1, 1]], "zone_counts": [1, 1],
                  "zone_masks": [[[1, 0]], [[0, 1]]],
                  "point_in_zone": lambda index, point: index == 1}
        with self.assertRaisesRegex(ValueError, "序号 1.*已找到 0"):
            place_initial_agents(raster, 2)

    def test_overlapping_bridge_preserves_shared_density_and_independent_count(self):
        raster = {"res": 1, "rho0": [[2, 1, 2, 1]], "zone_counts": [1, 1, 3, 1],
                  "zone_masks": [[[1, 0, 0, 0]], [[0, 0, 1, 0]], [[1, 1, 1, 0]], [[0, 0, 0, 1]]]}
        agents = place_initial_agents(raster, 6)
        cells = [int(a["position_m"][0]) for a in agents]
        self.assertEqual([cells.count(i) for i in range(4)], [2, 1, 2, 1])
        self.assertEqual(placement_version([{}, raster]), "weighted-lattice-2")

    def test_one_zone_per_floor_keeps_legacy_positions_and_version(self):
        plain = {"res": 1, "rho0": [[1, 2, 1]]}
        floor = {**plain, "zone_counts": [4], "zone_masks": [[[1, 1, 1]]]}
        self.assertEqual(placement_version([floor, floor]), "weighted-lattice-1")
        self.assertEqual(place_initial_agents(floor, 4), place_initial_agents(plain, 4))
