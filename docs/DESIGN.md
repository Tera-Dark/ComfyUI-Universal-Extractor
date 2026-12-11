# ComfyUI Universal Extractor — Cupertino Craft Design Contract (v2.0)

This document establishes the persistent visual and interaction specification for **ComfyUI Universal Extractor**, grounded in Apple Human Interface Guidelines (2026) and the `cupertino-craft` v2.0 engineering system. All future stages (color engine, LoRA bridge UI, image search, workbench tools) MUST conform to this contract.

---

## 1. Surface Mode & Design Thesis

- **Surface Mode**: **Utility + Ambient Media Gallery** (macOS Photos / Finder chrome).
- **Design Thesis**: *"Controls step back, generated imagery takes center stage; precision craft lives in concentric radii, hairline hierarchy, tabular metadata, and tactile optical surfaces."*
- **Signature Element**: A calm neutral gallery canvas & darkroom lightbox stage paired with a precision Inspector Recipe & Palette Drawer, unified across Light and Dark modes via semantic elevation.

---

## 2. Two-Layer Surface Discipline

1. **Content Layer (Opaque & Calm)**:
   - Canvas, gallery grid cards, library rows, workbench tool panels, and inspector metadata live on opaque semantic surfaces (`--surface-canvas`, `--surface-primary`, `--surface-secondary`, `--surface-grouped`).
   - **Never** apply `backdrop-filter` / Liquid Glass to content cards, list items, or nested panels.
   - **Never** nest bordered rounded cards inside other bordered rounded cards (`G01`). Use **Grouped Inset Lists** with `1px solid var(--separator-hairline)` dividers or whitespace (`20px–24px`).

2. **Functional Layer (Liquid Glass & Vibrancy)**:
   - **Regular Vibrancy / Liquid Glass** (`saturate(180%–190%) blur(24px–26px)` + `1px solid var(--material-border)` + `inset 0 0.5px 0 var(--glass-inset-highlight)`): Top navigation bar, sidebar chrome, floating popovers (`ue-density-panel`, `ue-update-popover`, `ue-filter-menu`, context menus), floating selection action bar.
   - **Clear Liquid Glass** (`saturate(145%) blur(14px)` + `--scrim-media` 35% dimming protection where needed): Floating controls positioned directly over rich photography/artwork in the Lightbox stage.
   - **No Glass-on-Glass**: Nested sticky headers inside translucent sidebars or modals must NOT stack a second `backdrop-filter`.

---

## 3. Color System (60-30-10 Rule & Semantic Pairing)

| Semantic Role | Light Mode | Dark Mode | Usage |
| :--- | :--- | :--- | :--- |
| `--surface-canvas` | `#F5F5F7` | `#0B0B0D` | 60% root workspace canvas |
| `--surface-primary` | `#FFFFFF` | `#161618` | Primary workspace surfaces, cards |
| `--surface-secondary` | `#FBFBFD` | `#1C1C1E` | Secondary list surfaces |
| `--surface-grouped` | `#ECECF0` | `#262629` | Inputs, segmented tracks, subtle pills |
| `--surface-elevated` | `#FFFFFF` | `#242426` | Modals, sheets, elevated popovers |
| `--label-primary` | `#1D1D1F` | `#F5F5F7` | Titles, body text, primary values |
| `--label-secondary` | `rgba(29,29,31,0.76)` | `rgba(245,245,247,0.78)` | Subtitles, secondary actions |
| `--label-tertiary` | `rgba(29,29,31,0.60)` | `rgba(245,245,247,0.62)` | Metadata, captions, section headers |
| `--separator-hairline` | `rgba(0,0,0,0.08)` | `rgba(255,255,255,0.09)` | Hairline dividers |
| `--accent` | `#0071E3` | `#0A84FF` | Single interactive accent (≤ 10%) |
| `--semantic-green` | `#248A3D` | `#30D158` | Success state (paired with text/icon) |
| `--semantic-amber` | `#B25000` | `#FF9F0A` | Warning state (paired with text/icon) |
| `--semantic-red` | `#D70015` | `#FF453A` | Destructive/error state |

- **Dark Mode Elevation = Lighter**: Higher surfaces in Dark Mode step up cleanly (`#0B0B0D` -> `#161618` -> `#1C1C1E` -> `#242426` -> `#2C2C2E`) with subtle top hairline highlights rather than heavy shadows.
- **No Raw Light Colors**: Theme-aware components must NEVER hardcode `#fff`, `#ffffff`, `#fafafa`, or `rgba(228,228,231,...)` backgrounds/borders (except `#FFFFFF` text on filled accent/danger buttons or scoped darkroom lightbox overlay tokens).

---

## 4. Spatial Geometry, Typography & Motion

- **Concentric Corner Radii**: `r_inner = max(0, r_outer - padding)`
  - Modals / Sheets: `22px` outer -> `12px` inner blocks
  - Popovers / Panels: `16px` outer -> `8px–10px` inner controls
  - Controls / Inputs: `8px–10px`
- **4pt / 8pt Grid & Padding Discipline**: Container padding >= inner child gap. Buttons & topbar tabs stay single-line (`white-space: nowrap; flex-shrink: 0;`).
- **Typography**:
  - `h1, h2, h3`: `--ue-font-display`, tight tracking (`-0.02em` to `-0.026em`), `text-wrap: balance`.
  - Numeric readouts (counts, resolutions, LoRA weights, seeds, steps, dates): `font-variant-numeric: tabular-nums`.
  - **Zero** `text-transform: uppercase` micro-labels (`10px uppercase tracking-[0.14em]` is disallowed).
  - **De-Pilled Metadata**: Static metadata uses plain text separated by `·`, reserving pills/chips strictly for interactive filters/toggles.
- **Motion & Accessibility Trifecta**:
  - Animate ONLY composited properties (`transform`, `opacity`, `filter`). Never transition `width`, `height`, `margin`, `top`, `left`, or `grid-template-columns`.
  - Tactile button press: `transform: scale(0.98)` with `var(--ease-apple-snappy)`.
  - Mandatory `@media (prefers-reduced-transparency: reduce)`, `@media (prefers-contrast: more)`, and `@media (prefers-reduced-motion: reduce)` fallbacks.
