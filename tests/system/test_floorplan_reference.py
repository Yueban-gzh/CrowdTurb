"""Reference image acceptance does not depend on recognition quality."""
from io import BytesIO
import unittest
from PIL import Image
from apps.api.crowdturb.floorplans import inspect_image

class FloorplanReferenceTests(unittest.TestCase):
    def test_small_static_reference_is_accepted_but_oversize_is_rejected(self):
        for size, accepted in [((800, 400), True), ((6001, 100), False)]:
            data = BytesIO()
            Image.new("RGB", size, "white").save(data, "PNG")
            if accepted:
                self.assertEqual(inspect_image(data.getvalue()), ("image/png", *size))
            else:
                with self.assertRaisesRegex(ValueError, "6000"):
                    inspect_image(data.getvalue())
    def test_corrupted_picture_is_rejected(self):
        with self.assertRaises(ValueError):
            inspect_image(b"not a PNG")
