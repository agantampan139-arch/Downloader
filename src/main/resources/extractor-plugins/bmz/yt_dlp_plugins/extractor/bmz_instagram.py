"""Keep Instagram photos alongside videos in yt-dlp's existing post extractor."""

from yt_dlp.extractor.instagram import InstagramIE
from yt_dlp.utils import determine_ext, int_or_none, url_or_none
import re
from urllib.parse import parse_qs, urlsplit


class InstagramMediaIE(InstagramIE, plugin_name="bmz-media"):
    def _extract_product_media(self, product_media):
        info = super()._extract_product_media(product_media)
        if info.get("formats"):
            info["_bmz_media_type"] = "video"
            return info
        # A video without playable formats must not become its cover photo.
        if int_or_none(product_media.get("media_type")) != 1:
            return info
        images = []
        for candidate in product_media.get("image_versions2", {}).get("candidates", []):
            if not url_or_none(candidate.get("url")):
                continue
            image = {"url": candidate["url"], "width": int_or_none(candidate.get("width")),
                     "height": int_or_none(candidate.get("height"))}
            if not image["width"] or not image["height"]:
                transform = parse_qs(urlsplit(image["url"]).query).get("stp", [""])[0]
                size = re.search(r"(?:^|_)[sp](\d+)x(\d+)(?:_|$)", transform)
                image["width"] = int(size[1]) if size else int_or_none(product_media.get("original_width"))
                image["height"] = int(size[2]) if size else int_or_none(product_media.get("original_height"))
            images.append(image)
        if not images:
            return info
        image = max(images, key=lambda t: (t.get("width") or 0) * (t.get("height") or 0))
        info.update({
            "_bmz_media_type": "image",
            "url": image["url"],
            "ext": determine_ext(image["url"], "jpg"),
            "width": image.get("width"),
            "height": image.get("height"),
            "thumbnail": image["url"],
            "formats": [{"format_id": "original", "url": image["url"],
                         "ext": determine_ext(image["url"], "jpg"),
                         "width": image.get("width"), "height": image.get("height")}],
        })
        return info

    def _extract_product(self, *args, **kwargs):
        info = super()._extract_product(*args, **kwargs)
        entries = info.get("entries", [info])
        info["_bmz_complete"] = bool(entries) and all(
            entry.get("_bmz_media_type") in {"image", "video"} for entry in entries)
        return info
