from __future__ import annotations

import json
import sys
from pathlib import Path

from PIL import Image, ImageDraw

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from py.gallery import color_engine, service  # noqa: E402


def test_oklab_roundtrip_and_perceptual_classification():
    samples = [
        (220, 35, 45, "red"),
        (240, 145, 35, "orange"),
        (245, 225, 55, "yellow"),
        (40, 180, 95, "green"),
        (45, 200, 210, "cyan"),
        (35, 100, 235, "blue"),
        (155, 65, 220, "purple"),
        (245, 185, 205, "pink"),
        (250, 250, 250, "white"),
        (16, 16, 18, "black"),
        (128, 128, 132, "gray"),
        (115, 72, 42, "brown"),
    ]
    for r, g, b, expected in samples:
        lab = color_engine.srgb_to_oklab(r, g, b)
        r2, g2, b2 = color_engine.oklab_to_srgb(*lab)
        assert abs(r - r2) <= 1 and abs(g - g2) <= 1 and abs(b - b2) <= 1
        assert color_engine.color_family_from_rgb(r, g, b) == expected


def test_center_weighted_subject_accent_rescue_and_numpy_parity():
    # White canvas with a centered vivid crimson subject (~16% of pixels).
    img = Image.new("RGBA", (64, 64), (248, 248, 250, 255))
    draw = ImageDraw.Draw(img)
    draw.rectangle([20, 20, 44, 44], fill=(215, 28, 42, 255))

    profiles = [color_engine._extract_pure(img, min_ratio=0.25)]
    if color_engine.HAS_NUMPY:
        profiles.append(color_engine._extract_numpy(img, min_ratio=0.25))

    for profile in profiles:
        assert "red" in profile["color_families_text"]
        assert "white" in profile["color_families_text"]
        palette = json.loads(profile["palette_json"])
        assert len(palette) >= 2
        assert color_engine.color_family_from_rgb(*color_engine.hex_to_rgb(profile["dominant_color"])) == "red"


def test_hex_palette_color_search_sorts_by_perceptual_distance(isolated_gallery_env):
    output_dir = isolated_gallery_env.output_dir
    svc = isolated_gallery_env.service
    red_img = output_dir / "crimson.png"
    blue_img = output_dir / "cobalt.png"
    Image.new("RGB", (64, 64), (210, 32, 48)).save(red_img)
    Image.new("RGB", (64, 64), (35, 95, 225)).save(blue_img)

    page = svc.list_images_page(force_refresh=True)
    assert page["total"] == 2

    # Manually populate OKLab palette via _extract_image_color_profile
    with svc._connect_gallery_index_db() as db:
        for fname in ("crimson.png", "cobalt.png"):
            p = svc._extract_image_color_profile(str(output_dir / fname))
            db.execute(
                """
                UPDATE gallery_images
                SET dominant_color=?, color_family=?, color_families_text=?, color_family_scores_json=?,
                    palette_json=?, color_saturation=?, color_luma=?
                WHERE filename=?
                """,
                (
                    p["dominant_color"],
                    p["color_family"],
                    p["color_families_text"],
                    p["color_family_scores_json"],
                    p["palette_json"],
                    p["color_saturation"],
                    p["color_luma"],
                    fname,
                ),
            )
        db.commit()

    crimson_match = svc.list_images_page(color_family="#d22030")
    assert crimson_match["total"] == 1
    assert crimson_match["images"][0]["filename"] == "crimson.png"

    cobalt_match = svc.list_images_page(color_hex="#235fe1")
    assert cobalt_match["total"] == 1
    assert cobalt_match["images"][0]["filename"] == "cobalt.png"
