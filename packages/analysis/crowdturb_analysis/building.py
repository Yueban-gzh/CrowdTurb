"""D's double-floor search adapter. Geometry stays in A; execution stays in E/C."""

from copy import deepcopy
import math
from jsonschema import ValidationError

from .sampling import sample_parameters
from .candidates import parameter_changes
from .comparison import COST_KEYS, comparability_errors, modification_costs
from .core import analyze, validate_trajectory
from layout_eval import apply_layout, evaluate_layout
from scene_io import rasterize, variable_parameters


BUILDING_COSTS = (*COST_KEYS, "stair_expansion_m")
DEFAULT_LIMITS = dict(zip(BUILDING_COSTS, (1, 8, 14, 0, 1)))
SUPPORTED = {"exit_width", "passage_width", "facility_center_x", "facility_center_y", "facility_rotation"}


def optimization_settings(scene, options=None, *, archived_baseline=False):
    options = {} if options is None else options
    if not isinstance(options, dict) or set(options) - {"parameter", "max_runs", "limits", "target_value", "target_values"}:
        raise ValueError("比较设置只接受参数、候选数量、修改额度与目标值。")
    if "target_value" in options and "target_values" in options:
        raise ValueError("请只使用一种目标值格式。")
    targets = [options["target_value"]] if "target_value" in options else options.get("target_values", [])
    if "target_values" in options and (not isinstance(targets, list) or not 2 <= len(targets) <= 6):
        raise ValueError("请填写 2～6 个目标值。")
    parameter = options.get("parameter", {"type": "stair_width"})
    if not isinstance(parameter, dict):
        raise ValueError("请选择有效的优化参数。")
    if parameter.get("type") == "stair_width":
        if set(parameter) != {"type"}:
            raise ValueError("楼梯宽度不接受楼层或目标绑定。")
        allowed_range = (1, 4)
    else:
        if (set(parameter) != {"type", "floor_index", "target_id"}
                or parameter["type"] not in SUPPORTED
                or type(parameter["floor_index"]) is not int or parameter["floor_index"] not in (0, 1)):
            raise ValueError("楼层参数需要有效的 type、floor_index 和 target_id。")
        declarations = variable_parameters(scene["floors"][parameter["floor_index"]])
        declaration = next((d for d in declarations if d["type"] == parameter["type"]
                            and d["target_id"] == parameter["target_id"]), None)
        if declaration is None:
            if not (archived_baseline and parameter["type"] == "exit_width" and parameter["floor_index"] == 0
                    and targets
                    and any(exit["id"] == parameter["target_id"] for exit in scene["floors"][0]["exits"])):
                raise ValueError("所选参数不在该楼层的声明中。")
            allowed_range = None
        else:
            allowed_range = declaration["allowed_range"]
    max_runs = options.get("max_runs", 1)
    if type(max_runs) is not int or not 1 <= max_runs <= 6:
        raise ValueError("候选实际运行次数须为 1–6。")
    limits = options.get("limits", DEFAULT_LIMITS)
    if not isinstance(limits, dict) or set(limits) != set(BUILDING_COSTS):
        raise ValueError("请显式提供全部五类修改预算。")
    if any(type(v) not in (int, float) or not math.isfinite(v) or v < 0 for v in limits.values()):
        raise ValueError("修改预算须为非负有限数值。")
    result = {"parameter": parameter, "max_runs": max_runs, "limits": limits}
    for value in targets:
        if type(value) not in (int, float) or not math.isfinite(value):
            raise ValueError("目标值须为有限数值。")
        if allowed_range is None and value <= 0:
            raise ValueError("出口目标宽度须大于 0 米。")
        if allowed_range is not None and not allowed_range[0] <= value <= allowed_range[1]:
            raise ValueError(f"目标值须在允许范围 {allowed_range[0]}～{allowed_range[1]} 内。")
    if len(set(targets)) != len(targets):
        raise ValueError("请填写不同的目标值。")
    if targets:
        result["max_runs"] = len(targets)
        key = "target_value" if "target_value" in options else "target_values"
        result[key] = options[key]
    return deepcopy(result)


def building_candidates(scene, options):
    parameter = options["parameter"]
    targets = [options["target_value"]] if "target_value" in options else options.get("target_values")
    if parameter["type"] == "stair_width":
        width = scene["stair"]["width_m"]
        increment = max(0.5, 2 * scene["floors"][0]["geometry"]["resolution"])
        first = width + increment if width + increment <= 4 else max(1, width - increment)
        values = (targets if targets is not None
                  else list(dict.fromkeys((first, max(1, width - increment), 1.0, 4.0, width))))
        rows = []
        for index, value in enumerate(values, 1):
            layout = deepcopy(scene)
            layout["stair"]["width_m"] = value
            costs = dict.fromkeys(BUILDING_COSTS, 0.0)
            costs["stair_expansion_m"] = max(0.0, value - width)
            rows.append({"candidate_id": f"S{index:04d}", "scene": layout,
                         "changes": [{"stair_width_m": value}], "costs": costs,
                         "status": "duplicate" if value == width else "pending", "reasons": []})
        return rows
    floor_index = parameter["floor_index"]
    floor = scene["floors"][floor_index]
    binding = {k: parameter[k] for k in ("type", "target_id")}
    samples = ([{**binding, "values": targets}] if targets is not None
               else sample_parameters(floor, [binding], max_candidates=27))
    if parameter["type"] == "exit_width":
        current = next(exit["width"] for exit in floor["exits"] if exit["id"] == parameter["target_id"])
    else:
        current = next(d["current_value"] for d in variable_parameters(floor)
                       if d["type"] == parameter["type"] and d["target_id"] == parameter["target_id"])
    baseline_raster = rasterize(floor)
    rows = []
    for index, value in enumerate(samples[0]["values"], 1):
        changes = parameter_changes(floor, samples, [value])
        item = evaluate_layout(floor, changes, base_raster=baseline_raster)
        layout = deepcopy(scene)
        # A supplies changes and costs. Only the full building validator can
        # decide reachability: the upper floor may exit through stairs alone.
        if item["input_hash"] is None:
            state = "invalid"
            reasons = [p["msg"] for p in item["problems"]]
        elif value == current:
            state, reasons = "duplicate", []
        else:
            # Subgrid changes still need full validation before input dedup.
            layout["floors"][floor_index] = apply_layout(floor, changes)
            state, reasons = "pending", []
        rows.append({"candidate_id": f"D{index:04d}", "scene": layout,
                     "changes": [{"floor_index": floor_index, **change} for change in item["changes"]],
                     "costs": {**modification_costs(item), "stair_expansion_m": 0.0},
                     "status": state, "reasons": reasons})
    return rows


def over_budget(row, options):
    return [key for key, cost in row["costs"].items() if cost > options["limits"][key] + 1e-9]


def _validate_view(view):
    trajectory, geometry = view["trajectory"], view["scene"]
    validate_trajectory(trajectory)
    if (trajectory["input_hash"] != geometry["provenance"]["input_hash"]
            or any(trajectory[k] != geometry[k] for k in ("scene_id", "scene_revision", "grid", "walkable"))
            or sorted(trajectory["exit_ids"]) != sorted(e["exit_id"] for e in geometry["exits"])):
        raise ValueError("轨迹与该方案实际几何不一致。")


def compare_building(views, plans, options, threshold, basis):
    baseline = views["baseline"]
    _validate_view(baseline)
    _, analysis = analyze(baseline["trajectory"], threshold, basis, include_field=False)
    metrics = analysis["metrics"]
    rows, eligible = [], []
    for plan in plans:
        row = {key: deepcopy(value) for key, value in plan.items() if key != "scene"}
        row["metrics"] = None
        exceeded = over_budget(row, options)
        if row["status"] == "pending" and exceeded:
            row.update(status="over_budget", reasons=["超出修改预算：" + ", ".join(exceeded)])
        cid = row["candidate_id"]
        if row["status"] == "pending" and cid in views:
            try:
                _validate_view(views[cid])
                if views[cid]["trajectory"]["result_id"] != cid:
                    raise ValueError("候选结果编号与所请求方案不一致。")
                errors = comparability_errors(baseline["trajectory"], views[cid]["trajectory"])
                if errors:
                    row.update(status="incomparable", reasons=errors)
                else:
                    _, result = analyze(views[cid]["trajectory"], threshold, basis, include_field=False)
                    compared = result["metrics"]
                    deltas = {key: compared[key]["value"] - value["value"] for key, value in metrics.items()}
                    changes = [deltas[key] for key in ("remaining_at_end", "congestion_area_time")]
                    better = any(delta < -1e-9 for delta in changes)
                    worse = any(delta > 1e-9 for delta in changes)
                    state = "tradeoff" if better and worse else "worsened" if worse else "improved" if better else "unchanged"
                    row.update(status=state, metrics=compared, deltas=deltas,
                               result_id=views[cid]["trajectory"]["result_id"])
                    if state == "improved":
                        eligible.append(row)
            except (ValueError, KeyError, ValidationError) as error:
                row.update(status="incomparable", reasons=[str(error)])
        rows.append(row)
    eligible.sort(key=lambda r: (r["metrics"]["remaining_at_end"]["value"],
                                 r["metrics"]["congestion_area_time"]["value"], r["candidate_id"]))
    for rank, row in enumerate(eligible, 1):
        row["rank"] = rank
    return {"format": "crowdturb-building-comparison-1", "baseline_metrics": metrics,
            "candidates": rows, "recommendation": eligible[0]["candidate_id"] if eligible else "baseline",
            "policy": options, "threshold": analysis["threshold"],
            "time_range_s": analysis["time_range_s"],
            "density_estimator": analysis["density_estimator"],
            "recommendation_scope": ("已保存布局按实际计算的指标比较。"
                                     if "candidate_revision" in options else
                                     "仅限预算内已实际求解且可比较的方案；未评价不等于无改善。")}
