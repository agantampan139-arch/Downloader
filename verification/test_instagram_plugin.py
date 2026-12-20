"""Offline checks for the bundled extension; run with .venv/Scripts/python.exe."""
import importlib.util
from pathlib import Path
import unittest
import sys

sys.dont_write_bytecode = True

spec = importlib.util.spec_from_file_location(
    "bmz_instagram", Path(__file__).resolve().parents[1]
    / "src/main/resources/extractor-plugins/bmz/yt_dlp_plugins/extractor/bmz_instagram.py")
plugin = importlib.util.module_from_spec(spec)
spec.loader.exec_module(plugin)


class InstagramPluginTest(unittest.TestCase):
    def setUp(self):
        self.extractor = plugin.InstagramMediaIE()
        self.photo = {
            "pk": "123", "media_type": 1, "original_width": 1080, "original_height": 1350,
            "image_versions2": {"candidates": [
                {"url": "https://cdn.test/image.jpg?stp=dst-jpg_s150x150_tt6&oh=small"},
                {"url": "https://cdn.test/image.jpg?stp=dst-jpg_e35_tt6&oh=original"},
            ]},
        }

    def test_full_image_preserves_signed_url_and_dimensions(self):
        info = self.extractor._extract_product_media(self.photo)
        self.assertEqual(info["_bmz_media_type"], "image")
        self.assertEqual(info["url"], self.photo["image_versions2"]["candidates"][1]["url"])
        self.assertEqual((info["width"], info["height"]), (1080, 1350))
        self.assertEqual(info["ext"], "jpg")

    def test_string_dimensions_choose_largest_candidate(self):
        self.photo["image_versions2"]["candidates"] = [
            {"url": "https://cdn.test/small.jpg", "width": "150", "height": "150"},
            {"url": "https://cdn.test/large.jpg", "width": "1080", "height": "1350"},
        ]
        self.assertEqual(self.extractor._extract_product_media(self.photo)["width"], 1080)

    def test_mixed_carousel_keeps_order_and_video_formats(self):
        video = {"pk": "456", "media_type": 2, "video_versions": [
            {"url": "https://cdn.test/movie.mp4", "width": 720, "height": 1280}],
            "image_versions2": {"candidates": []}}
        info = self.extractor._extract_product(
            {"carousel_media": [self.photo, video, self.photo]}, get_comments=False)
        self.assertTrue(info["_bmz_complete"])
        self.assertEqual([entry["_bmz_media_type"] for entry in info["entries"]],
                         ["image", "video", "image"])
        self.assertEqual(info["entries"][1]["formats"][0]["url"], "https://cdn.test/movie.mp4")

    def test_missing_video_source_is_not_a_photo(self):
        self.photo["media_type"] = 2
        info = self.extractor._extract_product(self.photo, get_comments=False)
        self.assertFalse(info["_bmz_complete"])
        self.assertNotIn("_bmz_media_type", info)


if __name__ == "__main__":
    unittest.main()
