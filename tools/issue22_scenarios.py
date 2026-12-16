"""Shared sparse fixtures for Issue #22 HTTP regression and post-fix diagnostics."""
from tools.audit_workbench_validation import empty_building

SMALL_CASES = ("straight", "corner", "door", "merge", "stairs")


def zone(name, x):
    return {"id": name, "name": name, "profile": "standing", "count": 2,
            "polygon": [[x, 7], [x + 1, 7], [x + 1, 9], [x, 9]]}


def scenario(case):
    scene = empty_building()
    scene["meta"]["name"] = case
    scene["stair"] = {"x_m": 5, "lower_y_m": 2, "upper_y_m": 6, "width_m": 2}
    for floor in scene["floors"]:
        floor["geometry"].update(size=[10, 10], resolution=0.5)
        floor["params"].update(T=20, walk_speed=1.2)
        floor["crowd"]["zones"] = []
        floor["exits"] = []
    lower, upper = scene["floors"]
    lower["exits"] = [{"id": "E1", "name": "South", "side": "S", "offset": 4, "width": 2}]
    if case == "straight":
        lower["geometry"]["walls"] = [[3, 0, 3, 10], [7, 0, 7, 10]]
        lower["crowd"]["zones"] = [zone("Z1", 4.5)]
    elif case == "corner":
        lower["geometry"]["walls"] = [[0, 4, 7, 4]]
        lower["crowd"]["zones"] = [zone("Z1", 1.5)]
    elif case in ("door", "merge"):
        lower["geometry"]["walls"] = [[0, 4, 4, 4], [6, 4, 10, 4]]
        lower["crowd"]["zones"] = ([zone("Z1", 2)] if case == "door"
                                   else [zone("Z1", 1.5), zone("Z2", 7.5)])
    elif case == "stairs":
        upper["crowd"]["zones"] = [zone("Z1", 4.5)]
    else:
        raise ValueError(case)
    return scene
