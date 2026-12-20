"""Check generated guards against the real yt-dlp selector parser, without network."""
from yt_dlp import YoutubeDL

LABEL = r"(?i)(?<!non-)(?<!non )(?<!not )(?<!un)watermarked"
GUARDS = (f"[format_note!~=?'{LABEL}'][format_id!~=?'{LABEL}']"
          f"[format!~=?'{LABEL}'][has_watermark!=?1][watermarked!=?1]")

if __name__ == "__main__":
    with YoutubeDL({"quiet": True}) as engine:
        for note, flag, expected in [(None, None, True), ("Playback video", None, True),
                                     ("watermarked", None, False), ("Download, WATERMARKED", None, False),
                                     ("non-watermarked", False, True), (None, True, False)]:
            f = {"format_id": "play", "format_note": note, "has_watermark": flag,
                 "url": "https://example.com/fixture.mp4", "ext": "mp4",
                 "vcodec": "h264", "acodec": "aac"}
            selected = list(engine._select_formats([f], engine.build_format_selector("play[format_id='play']" + GUARDS)))
            assert bool(selected) == expected, (note, flag)
    print("6 real yt-dlp selector checks passed; unknown accepted, explicit watermark rejected.")
