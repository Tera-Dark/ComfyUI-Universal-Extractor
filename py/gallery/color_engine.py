"""Perceptual OKLab/OKLCH color extraction, palette quantization, and color distance matching.

Pure-Python math is always available as a zero-dependency baseline; NumPy vectorizes
the pixel-level thumbnail pipeline automatically when available (e.g. inside ComfyUI).
"""
from __future__ import annotations

import json
import math
import re
from typing import Any

try:
    import numpy as _np

    HAS_NUMPY = True
except ImportError:
    _np = None  # type: ignore[assignment]
    HAS_NUMPY = False

HEX_COLOR_RE = re.compile(r"^#?([0-9a-fA-F]{6})$")


def normalize_hex_color(value: Any) -> str:
    """Return canonical lowercase '#rrggbb' or '' if invalid."""
    if not isinstance(value, str):
        return ""
    match = HEX_COLOR_RE.match(value.strip())
    if not match:
        return ""
    return f"#{match.group(1).lower()}"


def hex_to_rgb(value: str) -> tuple[int, int, int] | None:
    """Parse '#rrggbb' or 'rrggbb' into (r, g, b) integers in 0..255."""
    normalized = normalize_hex_color(value)
    if not normalized:
        return None
    raw = normalized[1:]
    return int(raw[0:2], 16), int(raw[2:4], 16), int(raw[4:6], 16)


def rgb_to_hex(red: int, green: int, blue: int) -> str:
    return f"#{max(0, min(255, int(round(red)))):02x}{max(0, min(255, int(round(green)))):02x}{max(0, min(255, int(round(blue)))):02x}"


def _srgb_channel_to_linear(channel: float) -> float:
    if channel <= 0.04045:
        return channel / 12.92
    return ((channel + 0.055) / 1.055) ** 2.4


def _linear_channel_to_srgb(channel: float) -> float:
    clamped = max(0.0, min(1.0, channel))
    if clamped <= 0.0031308:
        return 12.92 * clamped
    return 1.055 * (clamped ** (1.0 / 2.4)) - 0.055


def _cbrt(x: float) -> float:
    return math.copysign(abs(x) ** (1.0 / 3.0), x) if x != 0.0 else 0.0


def srgb_to_oklab(red: int | float, green: int | float, blue: int | float) -> tuple[float, float, float]:
    """Convert sRGB (0..255) to Björn Ottosson's perceptual OKLab (L, a, b)."""
    r = _srgb_channel_to_linear(max(0.0, min(255.0, float(red))) / 255.0)
    g = _srgb_channel_to_linear(max(0.0, min(255.0, float(green))) / 255.0)
    b = _srgb_channel_to_linear(max(0.0, min(255.0, float(blue))) / 255.0)

    l_lms = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b
    m_lms = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b
    s_lms = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b

    l_ = _cbrt(l_lms)
    m_ = _cbrt(m_lms)
    s_ = _cbrt(s_lms)

    L = 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_
    a = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_
    b_val = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_
    return (L, a, b_val)


def oklab_to_srgb(L: float, a: float, b_val: float) -> tuple[int, int, int]:
    """Convert OKLab (L, a, b) back to clamped sRGB ints (0..255)."""
    l_ = L + 0.3963377774 * a + 0.2158037573 * b_val
    m_ = L - 0.1055613458 * a - 0.0638541728 * b_val
    s_ = L - 0.0894841775 * a - 1.2914855480 * b_val

    l_lms = l_ * l_ * l_
    m_lms = m_ * m_ * m_
    s_lms = s_ * s_ * s_

    r_lin = 4.0767416621 * l_lms - 3.3077115913 * m_lms + 0.2309699292 * s_lms
    g_lin = -1.2684380046 * l_lms + 2.6097574011 * m_lms - 0.3413193965 * s_lms
    b_lin = -0.0041960863 * l_lms - 0.7034186147 * m_lms + 1.7076147010 * s_lms

    return (
        max(0, min(255, int(round(_linear_channel_to_srgb(r_lin) * 255.0)))),
        max(0, min(255, int(round(_linear_channel_to_srgb(g_lin) * 255.0)))),
        max(0, min(255, int(round(_linear_channel_to_srgb(b_lin) * 255.0)))),
    )


def hex_to_oklab(value: str) -> tuple[float, float, float] | None:
    rgb = hex_to_rgb(value)
    return srgb_to_oklab(*rgb) if rgb is not None else None


def oklab_delta_e(left: tuple[float, float, float], right: tuple[float, float, float]) -> float:
    dl = left[0] - right[0]
    da = left[1] - right[1]
    db = left[2] - right[2]
    return math.sqrt(dl * dl + da * da + db * db)


def classify_oklch(L: float, C: float, hue_deg: float) -> str:
    """Classify perceptual OKLCH coordinates into one of the gallery's 12 color families."""
    if L < 0.24 or (L < 0.30 and C < 0.035):
        return "black"
    if L > 0.90 and C < 0.038:
        return "white"
    if C < 0.038:
        return "gray"
    # Dark warm low-chroma tones map cleanly to brown without stealing skin tones or vivid orange.
    if L < 0.62 and 38.0 <= hue_deg < 86.0 and C < 0.145:
        return "brown"
    # High-lightness soft reds/magentas in anime & illustration read perceptually as pink.
    if L > 0.72 and C < 0.16 and (hue_deg >= 342.0 or hue_deg < 24.0):
        return "pink"
    if hue_deg < 36.0 or hue_deg >= 346.0:
        return "red"
    if hue_deg < 72.0:
        return "orange"
    if hue_deg < 118.0:
        return "yellow"
    if hue_deg < 168.0:
        return "green"
    if hue_deg < 216.0:
        return "cyan"
    if hue_deg < 274.0:
        return "blue"
    if hue_deg < 318.0:
        return "purple"
    if hue_deg < 346.0:
        return "pink"
    return "gray"


def color_family_from_rgb(red: int, green: int, blue: int) -> str:
    L, a, b_val = srgb_to_oklab(red, green, blue)
    C = math.hypot(a, b_val)
    hue_deg = (math.degrees(math.atan2(b_val, a)) + 360.0) % 360.0
    return classify_oklch(L, C, hue_deg)


def _encode_color_families(families: list[str]) -> str:
    unique: list[str] = []
    for family in families:
        if family and family not in unique:
            unique.append(family)
    return "\n" + "\n".join(unique) + "\n" if unique else ""


def _kmeans_oklab_pure(
    labs: list[tuple[float, float, float]],
    weights: list[float],
    chromas: list[float],
    k: int = 5,
    iterations: int = 6,
) -> list[tuple[tuple[float, float, float], float, float]]:
    if not labs:
        return []
    n = len(labs)
    if n <= k:
        return [(labs[i], weights[i], chromas[i]) for i in range(n)]

    # Deterministic farthest-first initialization seeded by highest weighted vivid pixel.
    best_seed = max(range(n), key=lambda idx: weights[idx] * (1.0 + chromas[idx] * 2.0))
    centers = [labs[best_seed]]
    min_dists = [oklab_delta_e(lab, centers[0]) for lab in labs]

    for _ in range(1, k):
        next_idx = max(range(n), key=lambda idx: min_dists[idx] * weights[idx])
        if min_dists[next_idx] <= 1e-6:
            break
        center = labs[next_idx]
        centers.append(center)
        for idx, lab in enumerate(labs):
            d = oklab_delta_e(lab, center)
            if d < min_dists[idx]:
                min_dists[idx] = d

    actual_k = len(centers)
    assignments = [0] * n
    for _ in range(iterations):
        acc_w = [0.0] * actual_k
        acc_l = [0.0] * actual_k
        acc_a = [0.0] * actual_k
        acc_b = [0.0] * actual_k
        for idx, (L, a, b_val) in enumerate(labs):
            best_c = 0
            best_d = 1e9
            for c_idx, (cl, ca, cb) in enumerate(centers):
                d = (L - cl) ** 2 + (a - ca) ** 2 + (b_val - cb) ** 2
                if d < best_d:
                    best_d = d
                    best_c = c_idx
            assignments[idx] = best_c
            w = weights[idx]
            acc_w[best_c] += w
            acc_l[best_c] += L * w
            acc_a[best_c] += a * w
            acc_b[best_c] += b_val * w
        for c_idx in range(actual_k):
            if acc_w[c_idx] > 0:
                centers[c_idx] = (acc_l[c_idx] / acc_w[c_idx], acc_a[c_idx] / acc_w[c_idx], acc_b[c_idx] / acc_w[c_idx])

    cluster_w = [0.0] * actual_k
    cluster_c = [0.0] * actual_k
    for idx, c_idx in enumerate(assignments):
        cluster_w[c_idx] += weights[idx]
        cluster_c[c_idx] += chromas[idx] * weights[idx]
    return [
        (centers[c_idx], cluster_w[c_idx], cluster_c[c_idx] / cluster_w[c_idx] if cluster_w[c_idx] > 0 else 0.0)
        for c_idx in range(actual_k)
        if cluster_w[c_idx] > 0
    ]


def _extract_numpy(rgba_image, *, min_ratio: float) -> dict[str, Any]:
    np = _np
    arr = np.asarray(rgba_image, dtype=np.float64)
    height, width, _ = arr.shape
    if height == 0 or width == 0:
        return {}

    # 2D Gaussian center weighting emphasizes subject foreground over outer background edges.
    ys = np.linspace(-1.0, 1.0, height, dtype=np.float64)[:, None]
    xs = np.linspace(-1.0, 1.0, width, dtype=np.float64)[None, :]
    spatial_2d = 0.35 + 0.65 * np.exp(-((xs * xs + ys * ys) / (2.0 * 0.55 * 0.55)))

    alpha_mask = arr[:, :, 3] >= 24.0
    if not np.any(alpha_mask):
        return {}

    rgb = arr[alpha_mask, :3] / 255.0
    spatial_w = spatial_2d[alpha_mask]

    lin = np.where(rgb <= 0.04045, rgb / 12.92, ((rgb + 0.055) / 1.055) ** 2.4)
    r_lin, g_lin, b_lin = lin[:, 0], lin[:, 1], lin[:, 2]

    l_lms = 0.4122214708 * r_lin + 0.5363325363 * g_lin + 0.0514459929 * b_lin
    m_lms = 0.2119034982 * r_lin + 0.6806995451 * g_lin + 0.1073969566 * b_lin
    s_lms = 0.0883024619 * r_lin + 0.2817188376 * g_lin + 0.6299787005 * b_lin

    l_ = np.cbrt(l_lms)
    m_ = np.cbrt(m_lms)
    s_ = np.cbrt(s_lms)

    L = 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_
    a = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_
    b_val = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_
    C = np.hypot(a, b_val)
    hue = (np.degrees(np.arctan2(b_val, a)) + 360.0) % 360.0

    # Vectorized perceptual classification
    family_names = [
        "black",
        "white",
        "gray",
        "brown",
        "pink",
        "red",
        "orange",
        "yellow",
        "green",
        "cyan",
        "blue",
        "purple",
    ]
    is_black = (L < 0.24) | ((L < 0.30) & (C < 0.035))
    is_white = (~is_black) & (L > 0.90) & (C < 0.038)
    is_gray = (~is_black) & (~is_white) & (C < 0.038)
    chromatic = (~is_black) & (~is_white) & (~is_gray)
    is_brown = chromatic & (L < 0.62) & (hue >= 38.0) & (hue < 86.0) & (C < 0.145)
    is_soft_pink = chromatic & (~is_brown) & (L > 0.72) & (C < 0.16) & ((hue >= 342.0) | (hue < 24.0))
    is_pink = is_soft_pink | (chromatic & (~is_brown) & (hue >= 318.0) & (hue < 346.0))
    rem = chromatic & (~is_brown) & (~is_pink)
    is_red = rem & ((hue < 36.0) | (hue >= 346.0))
    is_orange = rem & (hue >= 36.0) & (hue < 72.0)
    is_yellow = rem & (hue >= 72.0) & (hue < 118.0)
    is_green = rem & (hue >= 118.0) & (hue < 168.0)
    is_cyan = rem & (hue >= 168.0) & (hue < 216.0)
    is_blue = rem & (hue >= 216.0) & (hue < 274.0)
    is_purple = rem & (hue >= 274.0) & (hue < 318.0)

    masks = [
        is_black,
        is_white,
        is_gray,
        is_brown,
        is_pink,
        is_red,
        is_orange,
        is_yellow,
        is_green,
        is_cyan,
        is_blue,
        is_purple,
    ]
    total_spatial_w = float(np.sum(spatial_w)) or 1.0
    family_scores: dict[str, float] = {}
    family_mean_c: dict[str, float] = {}
    for fname, mask in zip(family_names, masks):
        if np.any(mask):
            mw = float(np.sum(spatial_w[mask]))
            if mw > 0.0:
                family_scores[fname] = round(mw / total_spatial_w, 4)
                family_mean_c[fname] = float(np.sum(spatial_w[mask] * C[mask]) / mw)

    # Sort scores descending
    sorted_scores = dict(sorted(family_scores.items(), key=lambda item: item[1], reverse=True))
    mean_chroma = float(np.sum(spatial_w * C) / total_spatial_w)
    mean_luma = float(np.sum(spatial_w * L) / total_spatial_w)

    # K-Means weighted OKLab clustering (k = 5)
    labs_mat = np.stack([L, a, b_val], axis=1)
    pixel_w = spatial_w * np.where(C < 0.035, 0.45, 1.0 + np.minimum(1.2, C * 4.5))

    seed_score = pixel_w * (1.0 + C * 2.0)
    best_seed = int(np.argmax(seed_score))
    centers = [labs_mat[best_seed]]
    min_dists = np.linalg.norm(labs_mat - centers[0], axis=1)
    k = min(5, len(labs_mat))
    for _ in range(1, k):
        next_idx = int(np.argmax(min_dists * pixel_w))
        if min_dists[next_idx] <= 1e-6:
            break
        centers.append(labs_mat[next_idx])
        d = np.linalg.norm(labs_mat - centers[-1], axis=1)
        min_dists = np.minimum(min_dists, d)

    centers_arr = np.asarray(centers, dtype=np.float64)
    labels = np.zeros(len(labs_mat), dtype=np.int64)
    for _ in range(6):
        dists_sq = np.sum((labs_mat[:, None, :] - centers_arr[None, :, :]) ** 2, axis=2)
        labels = np.argmin(dists_sq, axis=1)
        for c_idx in range(len(centers_arr)):
            c_mask = labels == c_idx
            if np.any(c_mask):
                w_slice = pixel_w[c_mask]
                w_sum = float(np.sum(w_slice))
                if w_sum > 0:
                    centers_arr[c_idx] = np.sum(labs_mat[c_mask] * w_slice[:, None], axis=0) / w_sum

    clusters: list[tuple[tuple[float, float, float], float, float]] = []
    for c_idx in range(len(centers_arr)):
        c_mask = labels == c_idx
        if not np.any(c_mask):
            continue
        cw = float(np.sum(pixel_w[c_mask]))
        cc = float(np.sum(C[c_mask] * pixel_w[c_mask]) / cw) if cw > 0 else 0.0
        center = (float(centers_arr[c_idx, 0]), float(centers_arr[c_idx, 1]), float(centers_arr[c_idx, 2]))
        clusters.append((center, cw, cc))

    return _finalize_profile(sorted_scores, family_mean_c, clusters, mean_chroma, mean_luma, min_ratio=min_ratio)


def _extract_pure(rgba_image, *, min_ratio: float) -> dict[str, Any]:
    width, height = rgba_image.size
    if width <= 0 or height <= 0:
        return {}
    raw_pixels = (
        list(rgba_image.get_flattened_data())
        if hasattr(rgba_image, "get_flattened_data")
        else list(rgba_image.getdata())
    )

    labs: list[tuple[float, float, float]] = []
    weights: list[float] = []
    chromas: list[float] = []
    spatial_weights: list[float] = []
    family_mass: dict[str, float] = {}
    family_chroma_mass: dict[str, float] = {}

    total_spatial_w = 0.0
    chroma_sum = 0.0
    luma_sum = 0.0

    denom_x = max(1, width - 1)
    denom_y = max(1, height - 1)
    inv_2sig2 = 1.0 / (2.0 * 0.55 * 0.55)

    for idx, (red, green, blue, alpha) in enumerate(raw_pixels):
        if int(alpha) < 24:
            continue
        x = idx % width
        y = idx // width
        dx = (2.0 * x / denom_x) - 1.0 if width > 1 else 0.0
        dy = (2.0 * y / denom_y) - 1.0 if height > 1 else 0.0
        sw = 0.35 + 0.65 * math.exp(-((dx * dx + dy * dy) * inv_2sig2))

        L, a, b_val = srgb_to_oklab(red, green, blue)
        C = math.hypot(a, b_val)
        hue = (math.degrees(math.atan2(b_val, a)) + 360.0) % 360.0
        family = classify_oklch(L, C, hue)

        total_spatial_w += sw
        chroma_sum += sw * C
        luma_sum += sw * L
        family_mass[family] = family_mass.get(family, 0.0) + sw
        family_chroma_mass[family] = family_chroma_mass.get(family, 0.0) + sw * C

        labs.append((L, a, b_val))
        chromas.append(C)
        spatial_weights.append(sw)
        weights.append(sw * (0.45 if C < 0.035 else 1.0 + min(1.2, C * 4.5)))

    if not labs or total_spatial_w <= 0.0:
        return {}

    family_scores = {
        family: round(mass / total_spatial_w, 4)
        for family, mass in sorted(family_mass.items(), key=lambda item: item[1], reverse=True)
    }
    family_mean_c = {
        family: family_chroma_mass[family] / mass
        for family, mass in family_mass.items()
        if mass > 0.0
    }
    mean_chroma = chroma_sum / total_spatial_w
    mean_luma = luma_sum / total_spatial_w
    clusters = _kmeans_oklab_pure(labs, weights, chromas, k=5, iterations=6)
    return _finalize_profile(family_scores, family_mean_c, clusters, mean_chroma, mean_luma, min_ratio=min_ratio)


def _finalize_profile(
    family_scores: dict[str, float],
    family_mean_c: dict[str, float],
    clusters: list[tuple[tuple[float, float, float], float, float]],
    mean_chroma: float,
    mean_luma: float,
    *,
    min_ratio: float,
) -> dict[str, Any]:
    def cluster_rank(entry: tuple[tuple[float, float, float], float, float]) -> float:
        _center, weight, chroma = entry
        neutral = chroma < 0.038
        return weight * (0.55 if neutral else 1.0 + min(0.9, chroma * 3.5))

    ranked = sorted(clusters, key=cluster_rank, reverse=True)
    palette: list[str] = []
    palette_labs: list[tuple[float, float, float]] = []
    for center, _w, _c in ranked:
        if any(oklab_delta_e(center, prev) < 0.055 for prev in palette_labs):
            continue
        rgb = oklab_to_srgb(*center)
        hex_color = rgb_to_hex(*rgb)
        if hex_color not in palette:
            palette.append(hex_color)
            palette_labs.append(center)
        if len(palette) >= 5:
            break

    if not palette:
        return {}

    dominant_hex = palette[0]
    dom_rgb = hex_to_rgb(dominant_hex) or (0, 0, 0)
    dominant_family = color_family_from_rgb(*dom_rgb)

    base_families = [family for family, score in family_scores.items() if score >= min_ratio]
    # Subject-accent rescue: capture salient chromatic foreground colors (e.g., red dress on white studio backdrop).
    for family, score in family_scores.items():
        if family in base_families or family in {"white", "gray", "black"}:
            continue
        if score >= 0.12 and family_mean_c.get(family, 0.0) >= 0.08:
            base_families.append(family)

    color_families = list(base_families)
    warm_score = sum(family_scores.get(family, 0.0) for family in ("red", "orange", "yellow", "pink", "brown"))
    cool_score = sum(family_scores.get(family, 0.0) for family in ("green", "cyan", "blue", "purple"))
    if warm_score >= min_ratio:
        color_families.append("warm")
    if cool_score >= min_ratio:
        color_families.append("cool")

    norm_sat = max(0.0, min(1.0, mean_chroma * 3.0))
    is_low_sat = norm_sat < 0.18
    if is_low_sat:
        color_families.append("low_saturation")

    primary_family = base_families[0] if base_families else dominant_family

    return {
        "dominant_color": dominant_hex,
        "color_family": primary_family,
        "color_families_text": _encode_color_families(color_families),
        "color_family_scores_json": json.dumps(
            {
                **family_scores,
                "warm": round(warm_score, 4),
                "cool": round(cool_score, 4),
                "low_saturation": round(1.0 if is_low_sat else 0.0, 4),
            },
            ensure_ascii=False,
        ),
        "palette_json": json.dumps(palette, ensure_ascii=False),
        "color_saturation": round(norm_sat, 4),
        "color_luma": round(max(0.0, min(1.0, mean_luma)), 4),
    }


def extract_color_profile_from_rgba(rgba_image, *, min_ratio: float = 0.25) -> dict[str, Any]:
    """Compute perceptual OKLab color profile and K-Means palette from a Pillow RGBA image."""
    if HAS_NUMPY:
        return _extract_numpy(rgba_image, min_ratio=min_ratio)
    return _extract_pure(rgba_image, min_ratio=min_ratio)


def palette_color_distance(
    target_lab: tuple[float, float, float],
    palette_hexes: list[str],
    dominant_hex: str = "",
    *,
    lab_cache: dict[str, tuple[float, float, float] | None] | None = None,
) -> float:
    """Return minimum OKLab Delta-E from target_lab to an image's palette (with gentle primary bias)."""
    candidates = [item for item in palette_hexes if isinstance(item, str) and item.strip()]
    if dominant_hex and dominant_hex not in candidates:
        candidates.insert(0, dominant_hex)
    if not candidates:
        return 9.99

    cache = lab_cache if lab_cache is not None else {}
    best = 9.99
    for index, raw_hex in enumerate(candidates[:6]):
        if raw_hex in cache:
            lab = cache[raw_hex]
        else:
            lab = hex_to_oklab(raw_hex)
            cache[raw_hex] = lab
        if lab is None:
            continue
        dist = oklab_delta_e(target_lab, lab) + 0.008 * index
        if dist < best:
            best = dist
    return best
