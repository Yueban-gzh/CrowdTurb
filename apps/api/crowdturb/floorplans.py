"""Inspect original floor-plan images before persisting them."""

from io import BytesIO
import re

from PIL import Image

MAX_IMAGE_BYTES = 8 * 1024 * 1024
MEDIA_TYPES = {"PNG": "image/png", "JPEG": "image/jpeg"}
PARSER_VERSION = "orthogonal-lines-v1"


def inspect_image(content: bytes) -> tuple[str, int, int]:
    try:
        with Image.open(BytesIO(content), formats=tuple(MEDIA_TYPES)) as image:
            width, height = image.size
            if min(width, height) < 600 or not 1200 <= max(width, height) <= 6000:
                raise ValueError("平面图长边须为 1200–6000 px，短边至少 600 px。")
            if getattr(image, "is_animated", False):
                raise ValueError("请上传静态 PNG 或 JPG 平面图。")
            media_type = MEDIA_TYPES[image.format]
            image.verify()
        # Some decoders validate payloads only when loading pixels.
        with Image.open(BytesIO(content), formats=tuple(MEDIA_TYPES)) as image:
            image.load()
    except (OSError, SyntaxError, Image.DecompressionBombError) as exc:
        raise ValueError("请上传完整且可解码的 PNG 或 JPG 平面图。") from exc
    return media_type, width, height


def _line_bands(mask):
    """Group long dark runs on adjacent scanlines into a single centreline."""
    width, height = mask.size
    minimum = max(30, width // 12)
    pattern = re.compile(rb"\x01{" + str(minimum).encode("ascii") + rb",}")
    pixels = mask.tobytes()
    bands = []
    active = []
    for row in range(height):
        next_active = []
        for run in pattern.finditer(pixels, row * width, (row + 1) * width):
            start, end = run.start() % width, run.end() - row * width
            band = next((b for b in active if abs(b[0] - start) <= 3 and abs(b[1] - end) <= 3), None)
            if band is None:
                band = [start, end, row, row]
                bands.append(band)
            else:
                active.remove(band)
                band[3] = row
            next_active.append(band)
        active = next_active
    return [band for band in bands if band[3] - band[2] + 1 <= min(32, width // 28)]


def parse_orthogonal_lines(content: bytes, metadata: dict) -> dict:
    """Propose horizontal and vertical wall lines for human review."""
    with Image.open(BytesIO(content)) as original:
        grayscale = original.convert("L")
        grayscale.thumbnail((1600, 1600), Image.Resampling.LANCZOS)
    mask = grayscale.point(lambda value: int(value < 100))
    sx = metadata["width_px"] / mask.width
    sy = metadata["height_px"] / mask.height
    objects = []
    for vertical, plane in ((False, mask), (True, mask.transpose(Image.Transpose.TRANSPOSE))):
        def pixel(x, y):
            return [round(y * sx, 2), round(x * sy, 2)] if vertical else [round(x * sx, 2), round(y * sy, 2)]

        for start, end, top, bottom in _line_bands(plane):
            mid = (top + bottom + 1) / 2
            corners = [pixel(start, top), pixel(end, bottom + 1)]
            objects.append({
                "id": f"W{len(objects) + 1:03d}",
                "type": "wall",
                "name": "待确认墙线",
                "points": [pixel(start, mid), pixel(end, mid)],
                "source_region": [*corners[0], *corners[1]],
                "confidence": 0.5,
                "needs_review": True,
            })
            if len(objects) > 200:
                raise ValueError("检测到过多长线，请裁掉图例和标注区域后重试。")
    if not objects:
        raise ValueError("未检测到足够清晰的横线或竖线。请更换图纸或在编辑器手工描绘。")
    return {
        "format": "crowdturb.floorplan-draft.v1",
        "source": {
            "image_name": metadata["file_name"], "image_width_px": metadata["width_px"],
            "image_height_px": metadata["height_px"], "image_sha256": metadata["image_sha256"],
        },
        "objects": objects,
        "notes": [
            f"本地线条检测 {PARSER_VERSION}；置信度为固定的人工复核标记，不是统计概率。",
            "长线可能来自墙体或尺寸标注。请对照原图校正并补录边界、出口和设施。",
        ],
    }
