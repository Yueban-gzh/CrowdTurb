"""Run the D paired evaluation against completed workbench records."""
import json
from threading import BoundedSemaphore

from .service import ApiError
from tools.review_archive_pairs import review

MAX_GROUPS = 6
_review_slot = BoundedSemaphore(1)


def _comparison_option(record):
    comparison = record.get("comparison")
    if record.get("status") != "succeeded" or record.get("source") != "stddn" or not comparison:
        return None
    views = record.get("views", ())
    if "baseline" not in views:
        return None
    rows = comparison.get("candidates", [])
    geometry = comparison.get("baseline_geometry_key")
    if geometry:
        plans = {row["geometry_key"]: (f"布局 V{row['candidate_revision']}" if row.get("candidate_revision")
                                       else f"组合 {row['candidate_id']}")
                 for row in rows if row.get("geometry_key") and row["status"] != "duplicate"}
        variants = {row["geometry_key"]: row["candidate_id"] for row in rows
                    if row.get("geometry_key") and row.get("metrics") and row["candidate_id"] in views}
        return (_option(record, {"type": "layout"}, [geometry, sorted(plans)], {"layouts": list(plans.values())}),
                variants, plans) if variants else None

    parameter = comparison.get("policy", {}).get("parameter") or {"type": "stair_width"}
    kind = parameter.get("type")
    if kind not in ("stair_width", "passage_width", "exit_width"):
        return None
    widths = {}
    for row in rows:
        key = row["candidate_id"]
        if not row.get("metrics") or key not in views:
            continue
        changes = row.get("changes", [])
        if len(changes) != 1:
            return None
        change = changes[0]
        if kind == "stair_width":
            width = change.get("stair_width_m")
        else:
            binding = "passage_id" if kind == "passage_width" else "exit_id"
            if change.get(binding) != parameter.get("target_id") or change.get("floor_index") != parameter.get("floor_index"):
                return None
            width = change.get("width")
        if not isinstance(width, (int, float)) or width in widths:
            return None
        widths[width] = key
    if not widths:
        return None
    return _option(record, parameter, sorted(widths), {"widths": sorted(widths)}), widths, {
        width: f"{width} m" for width in widths}


def _option(record, parameter, identifiers, labels):
    comparison = record["comparison"]
    metrics = comparison["baseline_metrics"]
    population = metrics["exited_people"]["value"] + metrics["remaining_at_end"]["value"]
    cohort = json.dumps([parameter, identifiers, record.get("model_sha256"), comparison["time_range_s"],
                         comparison["threshold"], comparison["density_estimator"], population], sort_keys=True)
    return {"run_id": record["run_id"], "scene_name": record.get("scene_name") or "双层场馆",
            "created_at": record.get("created_at"), "cohort": cohort, "parameter": parameter,
            **labels}


def options(service):
    return {"max_groups": MAX_GROUPS, "runs": [option[0] for record in service.list_previews()
                                              if (option := _comparison_option(record)) is not None]}


def review_runs(service, run_ids):
    if (not isinstance(run_ids, list) or not 2 <= len(run_ids) <= MAX_GROUPS
            or not all(isinstance(key, str) and 0 < len(key) <= 128 for key in run_ids)
            or len(set(run_ids)) != len(run_ids)):
        raise ApiError(400, "invalid_review_runs", f"请选择 2 至 {MAX_GROUPS} 条不同的对比记录。")
    records = {record["run_id"]: record for record in service.list_previews()}
    selected = [_comparison_option(records.get(key, {})) for key in run_ids]
    if any(item is None for item in selected) or len({item[0]["cohort"] for item in selected}) != 1:
        raise ApiError(422, "incompatible_review_runs", "请选择采用相同候选和计算设置的已完成对比。")
    parameter = selected[0][0]["parameter"]
    labels = selected[0][2]
    groups = [{"name": f"第 {index} 组 · {item['scene_name']}",
               "baseline": {"run_id": item["run_id"], "view": "baseline"},
               "candidates": {labels[identifier]: {"run_id": item["run_id"], "view": key}
                              for identifier, key in variants.items()}}
              for index, (item, variants, _) in enumerate(selected, 1)]

    cached_id, artifacts = None, None
    def load_view(reference):
        nonlocal cached_id, artifacts
        run_id, key = reference["run_id"], reference["view"]
        if run_id != cached_id:
            _, artifacts = service.get_preview(run_id)
            cached_id = run_id
        view = artifacts.get("views", {}).get(key)
        if not view:
            raise ValueError(f"运行 {run_id} 缺少方案 {key} 的轨迹。")
        layout = view.get("layout") or (artifacts["scene"] if key == "baseline"
                                       else artifacts.get("editable_scenes", {}).get(key))
        if not layout:
            raise ValueError(f"运行 {run_id}/{key} 没有保存原生布局。")
        return {**view, "layout": layout}, {**reference, "input_hash": view["trajectory"]["input_hash"]}

    if not _review_slot.acquire(blocking=False):
        raise ApiError(409, "review_busy", "另一份复核正在生成，请稍后重试。")
    try:
        return review({"parameter": parameter, "groups": groups}, load_view=load_view)
    except (ValueError, TypeError, KeyError, IndexError) as exc:
        raise ApiError(422, "review_not_comparable", str(exc)) from exc
    finally:
        _review_slot.release()
