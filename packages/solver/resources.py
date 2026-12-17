"""Configurable execution budgets, independent of population or simulated time.

These are machine protection settings, never calibrated model/safety limits.
"""
import math
import os


class ResourceBudgetExceeded(RuntimeError):
    pass


def budget(name, default):
    value = float(os.environ.get(name, default))
    if not math.isfinite(value) or value <= 0:
        raise ValueError(f"{name} 必须是正的有限数值。")
    return value


def runtime_budget_s():
    return budget("CROWDTURB_RUN_TIMEOUT_S", 600)


def execution_resources():
    return {"wall_timeout_s": runtime_budget_s(),
            "pair_workspace_mib": budget("CROWDTURB_PAIR_WORKSPACE_MB", 256),
            "analysis_workspace_mib": budget("CROWDTURB_ANALYSIS_WORKSPACE_MB", 512),
            "max_agent_records": budget("CROWDTURB_MAX_AGENT_RECORDS", 1000000),
            "max_result_frames": budget("CROWDTURB_MAX_RESULT_FRAMES", 250000)}


def check_population_workspace(people):
    # Current neighbor selection materializes several N*N arrays. This is a
    # conservative workspace estimate, not total process RSS or model validity.
    estimated_bytes = people * people * 128
    limit = budget("CROWDTURB_PAIR_WORKSPACE_MB", 256) * 1024**2
    if estimated_bytes > limit:
        raise ResourceBudgetExceeded(
            f"本次 {people} 人预计需要约 {estimated_bytes / 1024**2:.1f} MiB 的人员交互工作空间，"
            f"超过当前配置的 {limit / 1024**2:g} MiB 预算。场景和人数保留；"
            "可增加计算资源并调整 CROWDTURB_PAIR_WORKSPACE_MB。这不是建筑容量或疏散结论。")


def check_output_budget(agent_records, frames):
    if agent_records > budget("CROWDTURB_MAX_AGENT_RECORDS", 1000000) or frames > budget("CROWDTURB_MAX_RESULT_FRAMES", 250000):
        raise ResourceBudgetExceeded(
            "本次轨迹达到当前结果存储预算，计算停止，输入仍保留；尚未得到完整观察结果。"
            "可调整 CROWDTURB_MAX_AGENT_RECORDS / CROWDTURB_MAX_RESULT_FRAMES 后重算。")


def check_analysis_workspace(cells, frames, *, include_field=False, array_field=False):
    # Three float64 values per cell (24 bytes) plus analysis, encoded JSON
    # and compression buffers. Only one grid becomes Python objects at a time.
    field_bytes = 128 if array_field else 256
    estimated_bytes = cells * frames * (field_bytes if include_field else 32)
    setting = "CROWDTURB_FIELD_WORKSPACE_MB" if include_field else "CROWDTURB_ANALYSIS_WORKSPACE_MB"
    limit = budget(setting, 512) * 1024**2
    if estimated_bytes > limit:
        raise ResourceBudgetExceeded(
            f"按本次网格与保存帧数，分析工作空间估算约 {estimated_bytes / 1024**2:.1f} MiB，"
            f"超过当前配置 {limit / 1024**2:g} MiB。输入保留；"
            f"可调整 {setting} 后重试。这是计算资源保护，不是观察时间或建筑容量标准。")
