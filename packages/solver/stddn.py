"""Run the exported STDDN acceleration model independently of the web API."""

import argparse
import hashlib
import json
from pathlib import Path

import numpy as np


HISTORY_STEPS = 8
NEIGHBOR_COUNT = 6
NEIGHBOR_RADIUS_M = 4.0
VIEW_COSINE = np.cos(3.14 * 90 / 180)  # Match the training and export preprocessing.


def _neighbors(state):
    position, velocity = state[:, :2], state[:, 2:4]
    relative = position[None, :, :] - position[:, None, :]
    distance = np.linalg.norm(relative, axis=-1)
    speed = np.linalg.norm(velocity, axis=-1, keepdims=True)
    heading = velocity / np.where(speed > 0, speed, np.float32(0.1))
    cosine = np.sum(relative * heading[:, None, :], axis=-1) / np.maximum(distance, 1e-8)
    visible_distance = np.where(cosine >= VIEW_COSINE, distance, np.inf)
    nearest = np.argsort(visible_distance, axis=-1, kind="stable")[:, :NEIGHBOR_COUNT]
    slots = nearest.shape[1]
    mask = np.zeros((len(state), NEIGHBOR_COUNT), dtype=np.bool_)
    mask[:, :slots] = np.take_along_axis(visible_distance, nearest, axis=-1) <= NEIGHBOR_RADIUS_M
    indices = np.zeros(mask.shape, dtype=np.int64)
    indices[:, :slots] = np.where(mask[:, :slots], nearest, 0)
    return indices, mask


def step_inputs(state, history, target, desired_speed):
    """Build batched ONNX inputs from arrays in the same pedestrian order."""
    state = np.asarray(state, dtype=np.float32)
    if state.ndim != 2 or state.shape[1] != 6:
        raise ValueError("state must have shape [N, 6]")

    count = len(state)
    history = np.asarray(history, dtype=np.float32)
    target = np.asarray(target, dtype=np.float32)
    desired_speed = np.asarray(desired_speed, dtype=np.float32)
    if (history.shape, target.shape, desired_speed.shape) != ((count, HISTORY_STEPS, 6), (count, 2), (count,)):
        raise ValueError("history, target and desired_speed must have shapes [N, 8, 6], [N, 2] and [N]")
    if not all(np.isfinite(array).all() for array in (state, history, target, desired_speed)):
        raise ValueError("STDDN inputs must contain finite values")

    neighbor_index, neighbor_mask = _neighbors(state)
    return {
        "state": state[None],
        "history": history[None],
        "target": target[None],
        "desired_speed": desired_speed[None, :, None],
        "neighbor_index": neighbor_index[None],
        "neighbor_mask": neighbor_mask[None],
    }


class StddnModel:
    """Reusable CPU session with a digest of the exact bytes loaded by ONNX Runtime."""

    def __init__(self, model_path: Path, *, threads: int = 2):
        if threads < 1:
            raise ValueError("threads must be positive")
        # Geometry checks and input preparation also use this module's constants.
        # Load the inference dependency only when creating a real model session.
        import onnxruntime as ort

        model = model_path.read_bytes()
        self.model_sha256 = hashlib.sha256(model).hexdigest()
        options = ort.SessionOptions()
        options.intra_op_num_threads = threads
        self._session = ort.InferenceSession(model, sess_options=options, providers=["CPUExecutionProvider"])

    def predict(self, state, history, target, desired_speed) -> np.ndarray:
        """Predict acceleration in m/s² with shape [N, 2]."""
        inputs = step_inputs(state, history, target, desired_speed)
        count = inputs["state"].shape[1]
        if count == 0:
            return np.empty((0, 2), dtype=np.float32)
        acceleration, = self._session.run(["acceleration"], inputs)
        if acceleration.shape != (1, count, 2) or acceleration.dtype != np.float32:
            raise RuntimeError("Unexpected STDDN acceleration shape or dtype")
        if not np.isfinite(acceleration).all():
            raise RuntimeError("STDDN produced non-finite acceleration")
        return acceleration[0]


def main():
    parser = argparse.ArgumentParser(description="Run a two-pedestrian STDDN inference check")
    parser.add_argument("--model", type=Path, required=True, help="Path to the external STDDN ONNX file")
    args = parser.parse_args()
    try:
        model = StddnModel(args.model)
    except OSError as error:
        parser.exit(1, f"Could not read the STDDN ONNX model: {error}\n")

    state = np.array([[0, 0, 0.9, 0, 0, 0], [2, 0.2, 0.8, 0, 0, 0]], dtype=np.float32)
    history = np.repeat(state[:, None], HISTORY_STEPS, axis=1)
    target = [[12, 0], [12, 0.2]]
    acceleration = model.predict(state, history, target, [1.3, 1.2])
    print(json.dumps({"model_sha256": model.model_sha256, "acceleration_mps2": acceleration.tolist()}))


if __name__ == "__main__":
    main()
