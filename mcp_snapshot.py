"""Pure-stdlib Nocturne ATC radar PNG renderer for OverMyHouse MCP.

Zero third-party dependencies (uses only stdlib math, struct, zlib).
Renders a crisp point-in-time radar scope PNG (480-800 px) in ~30-60 ms and
under 4 MB RAM, suitable for native MCP `image` tool responses.
"""
from datetime import datetime, timezone
import math
import struct
import zlib

# Compact 5x7 uppercase bitmap font (each char = 7 rows of 5-bit masks, MSB on left)
_FONT_5X7 = {
    " ": (0, 0, 0, 0, 0, 0, 0),
    "A": (0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11),
    "B": (0x1E, 0x11, 0x11, 0x1E, 0x11, 0x11, 0x1E),
    "C": (0x0E, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0E),
    "D": (0x1C, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1C),
    "E": (0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x1F),
    "F": (0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x10),
    "G": (0x0E, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0F),
    "H": (0x11, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11),
    "I": (0x0E, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E),
    "J": (0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0C),
    "K": (0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11),
    "L": (0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1F),
    "M": (0x11, 0x1B, 0x15, 0x15, 0x11, 0x11, 0x11),
    "N": (0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11),
    "O": (0x0E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E),
    "P": (0x1E, 0x11, 0x11, 0x1E, 0x10, 0x10, 0x10),
    "Q": (0x0E, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0D),
    "R": (0x1E, 0x11, 0x11, 0x1E, 0x14, 0x12, 0x11),
    "S": (0x0F, 0x10, 0x10, 0x0E, 0x01, 0x01, 0x1E),
    "T": (0x1F, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04),
    "U": (0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E),
    "V": (0x11, 0x11, 0x11, 0x11, 0x11, 0x0A, 0x04),
    "W": (0x11, 0x11, 0x11, 0x15, 0x15, 0x1B, 0x11),
    "X": (0x11, 0x11, 0x0A, 0x04, 0x0A, 0x11, 0x11),
    "Y": (0x11, 0x11, 0x0A, 0x04, 0x04, 0x04, 0x04),
    "Z": (0x1F, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1F),
    "0": (0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E),
    "1": (0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E),
    "2": (0x0E, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1F),
    "3": (0x1E, 0x01, 0x01, 0x0E, 0x01, 0x01, 0x1E),
    "4": (0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02),
    "5": (0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E),
    "6": (0x0E, 0x10, 0x10, 0x1E, 0x11, 0x11, 0x0E),
    "7": (0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08),
    "8": (0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E),
    "9": (0x0E, 0x11, 0x11, 0x0F, 0x01, 0x01, 0x0E),
    "-": (0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00),
    ".": (0x00, 0x00, 0x00, 0x00, 0x00, 0x0C, 0x0C),
    ",": (0x00, 0x00, 0x00, 0x00, 0x04, 0x04, 0x08),
    ":": (0x00, 0x0C, 0x0C, 0x00, 0x0C, 0x0C, 0x00),
    "/": (0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10),
    "+": (0x00, 0x04, 0x04, 0x1F, 0x04, 0x04, 0x00),
    "|": (0x04, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04),
    "<": (0x02, 0x04, 0x08, 0x10, 0x08, 0x04, 0x02),
    ">": (0x08, 0x04, 0x02, 0x01, 0x02, 0x04, 0x08),
    "(": (0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02),
    ")": (0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08),
    "*": (0x00, 0x04, 0x15, 0x0E, 0x15, 0x04, 0x00),
}

# Nocturne ATC palette
COL_BG = (7, 13, 24)
COL_SCOPE = (11, 20, 36)
COL_BAR = (13, 23, 40)
COL_RING = (29, 49, 77)
COL_AXIS = (22, 37, 58)
COL_OVR_RING = (29, 111, 122)
COL_HOME = (94, 242, 214)
COL_HUB = (245, 158, 11)
COL_TEXT = (226, 236, 248)
COL_TEXT_DIM = (132, 156, 186)
COL_PILL = (9, 16, 29)
COL_FOCUS = (255, 212, 59)


class _Canvas:
    """Minimal fast RGB pixel canvas backed by a single flat bytearray."""

    __slots__ = ("w", "h", "buf")

    def __init__(self, w, h, bg=COL_BG):
        self.w = int(w)
        self.h = int(h)
        self.buf = bytearray(bytes(bg) * (self.w * self.h))

    def set_px(self, x, y, col, alpha=1.0):
        if 0 <= x < self.w and 0 <= y < self.h:
            i = (y * self.w + x) * 3
            if alpha >= 0.999:
                self.buf[i] = col[0]
                self.buf[i + 1] = col[1]
                self.buf[i + 2] = col[2]
            else:
                inv = 1.0 - alpha
                self.buf[i] = int(col[0] * alpha + self.buf[i] * inv)
                self.buf[i + 1] = int(col[1] * alpha + self.buf[i + 1] * inv)
                self.buf[i + 2] = int(col[2] * alpha + self.buf[i + 2] * inv)

    def fill_rect(self, x0, y0, x1, y1, col, alpha=1.0):
        ax = max(0, int(x0))
        ay = max(0, int(y0))
        bx = min(self.w, int(x1))
        by = min(self.h, int(y1))
        if ax >= bx or ay >= by:
            return
        if alpha >= 0.999:
            row = bytes(col) * (bx - ax)
            w3 = self.w * 3
            ax3 = ax * 3
            bx3 = bx * 3
            for y in range(ay, by):
                off = y * w3
                self.buf[off + ax3:off + bx3] = row
        else:
            for y in range(ay, by):
                for x in range(ax, bx):
                    self.set_px(x, y, col, alpha)

    def rect_outline(self, x0, y0, x1, y1, col, alpha=1.0):
        for x in range(int(x0), int(x1) + 1):
            self.set_px(x, int(y0), col, alpha)
            self.set_px(x, int(y1), col, alpha)
        for y in range(int(y0), int(y1) + 1):
            self.set_px(int(x0), y, col, alpha)
            self.set_px(int(x1), y, col, alpha)

    def fill_circle(self, cx, cy, r, col, alpha=1.0):
        ri = int(math.ceil(r))
        r2 = r * r
        for dy in range(-ri, ri + 1):
            y = int(round(cy)) + dy
            if y < 0 or y >= self.h:
                continue
            dx_max = int(math.sqrt(max(0.0, r2 - dy * dy)))
            x0 = max(0, int(round(cx)) - dx_max)
            x1 = min(self.w, int(round(cx)) + dx_max + 1)
            if x0 >= x1:
                continue
            if alpha >= 0.999:
                row = bytes(col) * (x1 - x0)
                off = y * self.w * 3
                self.buf[off + x0 * 3:off + x1 * 3] = row
            else:
                for x in range(x0, x1):
                    self.set_px(x, y, col, alpha)

    def circle_ring(self, cx, cy, r, col, alpha=1.0, dashed=False):
        if r <= 0:
            return
        steps = max(48, int(round(2.0 * math.pi * r * 1.4)))
        for i in range(steps):
            if dashed and ((i // 5) % 2 == 1):
                continue
            ang = (2.0 * math.pi * i) / steps
            x = int(round(cx + r * math.cos(ang)))
            y = int(round(cy + r * math.sin(ang)))
            self.set_px(x, y, col, alpha)

    def line(self, x0, y0, x1, y1, col, alpha=1.0, width=1, dashed=False):
        dx = x1 - x0
        dy = y1 - y0
        steps = int(max(abs(dx), abs(dy)))
        if steps == 0:
            self.set_px(int(round(x0)), int(round(y0)), col, alpha)
            return
        sx = dx / steps
        sy = dy / steps
        half = width // 2
        for i in range(steps + 1):
            if dashed and ((i // 6) % 2 == 1):
                continue
            px = int(round(x0 + sx * i))
            py = int(round(y0 + sy * i))
            if width <= 1:
                self.set_px(px, py, col, alpha)
            else:
                for oy in range(-half, half + 1):
                    for ox in range(-half, half + 1):
                        self.set_px(px + ox, py + oy, col, alpha)

    def fill_triangle(self, p1, p2, p3, col, alpha=1.0):
        min_x = max(0, int(math.floor(min(p1[0], p2[0], p3[0]))))
        max_x = min(self.w - 1, int(math.ceil(max(p1[0], p2[0], p3[0]))))
        min_y = max(0, int(math.floor(min(p1[1], p2[1], p3[1]))))
        max_y = min(self.h - 1, int(math.ceil(max(p1[1], p2[1], p3[1]))))
        x1, y1 = p1
        x2, y2 = p2
        x3, y3 = p3
        denom = (y2 - y3) * (x1 - x3) + (x3 - x2) * (y1 - y3)
        if abs(denom) < 1e-6:
            return
        inv_d = 1.0 / denom
        for y in range(min_y, max_y + 1):
            for x in range(min_x, max_x + 1):
                a = ((y2 - y3) * (x - x3) + (x3 - x2) * (y - y3)) * inv_d
                b = ((y3 - y1) * (x - x3) + (x1 - x3) * (y - y3)) * inv_d
                c = 1.0 - a - b
                if a >= -0.02 and b >= -0.02 and c >= -0.02:
                    self.set_px(x, y, col, alpha)

    def draw_text(self, x, y, text, col=COL_TEXT, scale=1):
        cx = int(x)
        cy = int(y)
        s = str(text or "").upper()
        for ch in s:
            glyph = _FONT_5X7.get(ch, _FONT_5X7[" "])
            for row_i, mask in enumerate(glyph):
                if not mask:
                    continue
                for col_i in range(5):
                    if mask & (1 << (4 - col_i)):
                        if scale == 1:
                            self.set_px(cx + col_i, cy + row_i, col)
                        else:
                            self.fill_rect(cx + col_i * scale, cy + row_i * scale,
                                           cx + (col_i + 1) * scale, cy + (row_i + 1) * scale, col)
            cx += 6 * scale

    def text_width(self, text, scale=1):
        if not text:
            return 0
        return (len(text) * 6 - 1) * scale


def _png_chunk(tag, data):
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)


def encode_png(w, h, rgb_buf):
    """Encode a flat RGB bytearray into a valid PNG byte string."""
    raw = bytearray()
    stride = w * 3
    for y in range(h):
        raw.append(0)  # Filter type 0 (None)
        off = y * stride
        raw.extend(rgb_buf[off:off + stride])
    ihdr = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
    idat = zlib.compress(bytes(raw), level=6)
    return b"\x89PNG\r\n\x1a\n" + _png_chunk(b"IHDR", ihdr) + _png_chunk(b"IDAT", idat) + _png_chunk(b"IEND", b"")


def _plane_color(a):
    if a.get("emergency"):
        return (255, 71, 87)
    if a.get("watched"):
        return (255, 212, 59)
    if a.get("mil"):
        return (255, 107, 107)
    if a.get("kind") == "heli":
        return (74, 222, 128)
    if a.get("biz"):
        return (192, 132, 252)
    alt = a.get("alt")
    if alt is None or alt < 5000:
        return (56, 189, 248)
    if alt < 15000:
        return (45, 212, 191)
    if alt < 30000:
        return (129, 140, 248)
    return (167, 139, 250)


def _alt_tag(alt, ground=False):
    if ground:
        return "GND"
    if alt is None:
        return ""
    v = int(round(float(alt)))
    if v >= 18000:
        return f"FL{round(v / 100):03d}"
    if v >= 1000:
        return f"{v / 1000.0:.1f}K"
    return f"{v}"


def _draw_aircraft_marker(cv, x, y, track_deg, kind, col, focused=False):
    if focused:
        cv.circle_ring(x, y, 13, COL_FOCUS, alpha=0.95)
        cv.circle_ring(x, y, 16, COL_FOCUS, alpha=0.45, dashed=True)
    if kind == "heli":
        # Diamond marker for helicopters
        r = 5
        cv.fill_triangle((x, y - r), (x + r, y), (x - r, y), col)
        cv.fill_triangle((x, y + r), (x + r, y), (x - r, y), col)
        return
    if track_deg is None:
        cv.fill_circle(x, y, 4.0, col)
        return
    # Directional chevron/arrow pointing along heading (0 deg = North/up, 90 deg = East/right)
    rad = math.radians(float(track_deg))
    fx, fy = math.sin(rad), -math.cos(rad)
    rx, ry = math.cos(rad), math.sin(rad)
    size = 7.5 if kind == "heavy" else 6.0
    wing = 4.8 if kind == "heavy" else 3.8
    nose = (x + fx * size, y + fy * size)
    left = (x - fx * (size * 0.65) - rx * wing, y - fy * (size * 0.65) - ry * wing)
    right = (x - fx * (size * 0.65) + rx * wing, y - fy * (size * 0.65) + ry * wing)
    cv.fill_triangle(nose, left, right, col)


def render_radar_png(state, radius_mi=25.0, aircraft=None, focus_hex=None, size_px=640):
    """Render a point-in-time Nocturne radar PNG for the given OverMyHouse state.

    Returns (png_bytes, meta_dict).
    """
    w = h = max(480, min(800, int(size_px)))
    header_h = 28
    footer_h = 24
    scope_top = header_h
    scope_h = h - header_h - footer_h
    cx = w // 2
    cy = scope_top + scope_h // 2
    scope_r = min(w, scope_h) // 2 - 18

    home = state.get("home") or {}
    home_lat = float(home.get("lat") or 0.0)
    home_lon = float(home.get("lon") or 0.0)
    cos_lat = max(0.15, math.cos(math.radians(home_lat)))
    radius = max(3.0, min(70.0, float(radius_mi)))
    px_per_mi = scope_r / radius

    def to_xy(lat, lon):
        east_mi = (float(lon) - home_lon) * 69.0 * cos_lat
        north_mi = (float(lat) - home_lat) * 69.0
        return cx + east_mi * px_per_mi, cy - north_mi * px_per_mi

    def in_scope(x, y, margin=2):
        return (x - cx) ** 2 + (y - cy) ** 2 <= (scope_r + margin) ** 2

    cv = _Canvas(w, h, bg=COL_BG)

    # 1. Radar scope disk & subtle crosshairs
    cv.fill_circle(cx, cy, scope_r, COL_SCOPE)
    cv.line(cx - scope_r, cy, cx + scope_r, cy, COL_AXIS)
    cv.line(cx, cy - scope_r, cx, cy + scope_r, COL_AXIS)

    # Concentric range rings (4 evenly spaced rings)
    for frac in (0.25, 0.5, 0.75, 1.0):
        rr = scope_r * frac
        cv.circle_ring(cx, cy, rr, COL_RING, alpha=0.9 if frac == 1.0 else 0.7)
        ring_mi = radius * frac
        lbl = f"{int(round(ring_mi))}MI" if ring_mi >= 2.0 else f"{ring_mi:.1f}MI"
        lx = cx + 4
        ly = int(round(cy - rr)) + 3
        if scope_top + 4 < ly < h - footer_h - 10:
            cv.draw_text(lx, ly, lbl, COL_TEXT_DIM)

    # Overhead radius dashed ring
    ovr_r = float(state.get("overhead_radius_mi") or 3.5)
    if 0.4 < ovr_r < radius * 0.92:
        cv.circle_ring(cx, cy, ovr_r * px_per_mi, COL_OVR_RING, alpha=0.85, dashed=True)

    # Compass labels outside ring
    cv.draw_text(cx - 2, cy - scope_r - 11, "N", COL_HOME)
    cv.draw_text(cx - 2, cy + scope_r + 5, "S", COL_TEXT_DIM)
    cv.draw_text(cx + scope_r + 6, cy - 3, "E", COL_TEXT_DIM)
    cv.draw_text(cx - scope_r - 11, cy - 3, "W", COL_TEXT_DIM)

    # 2. Hub airport runways & active landing corridors (when within scope)
    hub = state.get("hub")
    flow = state.get("dfw_flow")
    if isinstance(hub, dict) and hub.get("lat") is not None and hub.get("lon") is not None:
        hx, hy = to_xy(hub["lat"], hub["lon"])
        if isinstance(flow, dict):
            for corr in flow.get("corridors") or []:
                frm, to = corr.get("from"), corr.get("to")
                if frm and to and len(frm) >= 2 and len(to) >= 2:
                    x0, y0 = to_xy(frm[0], frm[1])
                    x1, y1 = to_xy(to[0], to[1])
                    if in_scope(x0, y0, 40) or in_scope(x1, y1, 40):
                        cv.line(x0, y0, x1, y1, COL_HUB, alpha=0.35, dashed=True)
            for rw in flow.get("runway_geom") or []:
                rn, rs = rw.get("n"), rw.get("s")
                if rn and rs and len(rn) >= 2 and len(rs) >= 2:
                    x0, y0 = to_xy(rn[0], rn[1])
                    x1, y1 = to_xy(rs[0], rs[1])
                    if in_scope(x0, y0, 4) or in_scope(x1, y1, 4):
                        cv.line(x0, y0, x1, y1, COL_HUB, alpha=0.85, width=2)
        if in_scope(hx, hy, -4):
            cv.fill_circle(hx, hy, 3.0, COL_HUB)
            hcode = (hub.get("code") or "HUB")[:5]
            cv.draw_text(int(hx) + 6, int(hy) - 3, hcode, COL_HUB)

    # 3. Home center marker
    cv.line(cx - 6, cy, cx + 6, cy, COL_HOME, alpha=0.9)
    cv.line(cx, cy - 6, cx, cy + 6, COL_HOME, alpha=0.9)
    cv.fill_circle(cx, cy, 2.5, COL_HOME)

    # 4. Plot trails and aircraft
    ac_list = list(state.get("aircraft") or []) if aircraft is None else list(aircraft)
    focus_norm = (focus_hex or "").strip().upper().lstrip("~")
    plotted = []

    for a in ac_list:
        lat, lon = a.get("lat"), a.get("lon")
        if lat is None or lon is None:
            continue
        x, y = to_xy(lat, lon)
        if not in_scope(x, y, 0):
            continue
        col = _plane_color(a)
        ax_hex = (a.get("hex") or "").strip().upper().lstrip("~")
        focused = bool(focus_norm and ax_hex == focus_norm)
        # Draw trail first (behind marker)
        trail = a.get("trail") or []
        if len(trail) >= 2:
            n_t = len(trail)
            prev_xy = None
            for idx, pt in enumerate(trail):
                if not isinstance(pt, (list, tuple)) or len(pt) < 2:
                    continue
                tx, ty = to_xy(pt[0], pt[1])
                if prev_xy is not None and (in_scope(tx, ty, 0) or in_scope(prev_xy[0], prev_xy[1], 0)):
                    alpha = 0.20 + 0.55 * (idx / max(1, n_t - 1))
                    cv.line(prev_xy[0], prev_xy[1], tx, ty, COL_FOCUS if focused else col, alpha=alpha)
                prev_xy = (tx, ty)
        plotted.append((a, x, y, col, focused))

    # Draw aircraft icons (focused last so it sits on top)
    plotted.sort(key=lambda item: (item[4], item[0].get("watched", False), -(float(item[0].get("d_home") or 999.0))))
    for a, x, y, col, focused in plotted:
        _draw_aircraft_marker(cv, x, y, a.get("track"), a.get("kind"), col, focused=focused)

    # 5. Non-overlapping callsign + altitude tags (prioritize focused, watched, emergency, closest)
    label_candidates = sorted(
        plotted,
        key=lambda item: (
            0 if item[4] else 1,
            0 if item[0].get("emergency") else 1,
            0 if item[0].get("watched") else 1,
            float(item[0].get("d_home") if item[0].get("d_home") is not None else 999.0),
        ),
    )
    placed_boxes = []
    max_labels = 22
    for a, x, y, col, focused in label_candidates:
        if len(placed_boxes) >= max_labels and not focused:
            break
        ident = (a.get("callsign") or a.get("reg") or a.get("hex") or "")[:9]
        atag = _alt_tag(a.get("alt"), ground=bool(a.get("ground")))
        lbl = f"{ident} {atag}".strip() if atag else ident
        if not lbl:
            continue
        tw = cv.text_width(lbl) + 6
        th = 11
        # Try 4 quadrants around the aircraft icon
        offsets = ((9, -6), (9, 6), (-tw - 9, -6), (-tw - 9, 6))
        chosen = None
        for ox, oy in offsets:
            bx0 = int(round(x + ox))
            by0 = int(round(y + oy))
            bx1 = bx0 + tw
            by1 = by0 + th
            if bx0 < 4 or bx1 > w - 4 or by0 < scope_top + 4 or by1 > h - footer_h - 4:
                continue
            overlap = any(not (bx1 + 2 < ox0 or bx0 - 2 > ox1 or by1 + 2 < oy0 or by0 - 2 > oy1)
                          for ox0, oy0, ox1, oy1 in placed_boxes)
            if not overlap or focused:
                chosen = (bx0, by0, bx1, by1)
                break
        if chosen is None:
            continue
        bx0, by0, bx1, by1 = chosen
        placed_boxes.append(chosen)
        cv.fill_rect(bx0, by0, bx1, by1, COL_PILL, alpha=0.86)
        cv.rect_outline(bx0, by0, bx1, by1, COL_FOCUS if focused else col, alpha=0.85 if focused else 0.45)
        cv.draw_text(bx0 + 3, by0 + 2, lbl, COL_FOCUS if focused else COL_TEXT)

    # 6. Header & Footer bars (cleanly clip anything near edges)
    cv.fill_rect(0, 0, w, header_h, COL_BAR)
    cv.line(0, header_h - 1, w - 1, header_h - 1, COL_RING)
    now_s = float(state.get("now") or datetime.now(timezone.utc).timestamp())
    ts_str = datetime.fromtimestamp(now_s, tz=timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    flow_txt = ""
    if isinstance(hub, dict) and hub.get("code") and isinstance(flow, dict) and flow.get("flow"):
        flow_txt = f" | {hub['code']} {str(flow['flow']).upper()}"
    left_hdr = f"OVERMYHOUSE RADAR | {int(round(radius))}MI | {len(plotted)} AC{flow_txt}"
    cv.draw_text(10, 10, left_hdr, COL_TEXT)
    ts_w = cv.text_width(ts_str)
    if ts_w + cv.text_width(left_hdr) + 28 < w:
        cv.draw_text(w - ts_w - 10, 10, ts_str, COL_TEXT_DIM)

    cv.fill_rect(0, h - footer_h, w, h, COL_BAR)
    cv.line(0, h - footer_h, w - 1, h - footer_h, COL_RING)
    legend = (
        ("<5K", (56, 189, 248)),
        ("5-15K", (45, 212, 191)),
        ("15-30K", (129, 140, 248)),
        ("30K+", (167, 139, 250)),
        ("PVT", (192, 132, 252)),
        ("HELI", (74, 222, 128)),
        ("MIL", (255, 107, 107)),
        ("WATCH", (255, 212, 59)),
    )
    lx = 10
    ly = h - footer_h + 8
    for name, c in legend:
        if lx + 12 + cv.text_width(name) > w - 8:
            break
        cv.fill_rect(lx, ly + 1, lx + 6, ly + 7, c)
        cv.draw_text(lx + 9, ly, name, COL_TEXT_DIM)
        lx += 19 + cv.text_width(name)

    png_bytes = encode_png(w, h, cv.buf)
    meta = {
        "width_px": w,
        "height_px": h,
        "bytes": len(png_bytes),
        "radius_mi": radius,
        "plotted_aircraft": len(plotted),
        "labeled_aircraft": len(placed_boxes),
        "timestamp_utc": ts_str,
    }
    return png_bytes, meta


def build_mcp_app_html(initial_payload=None):
    """Build a self-contained Nocturne ATC interactive radar HTML widget for MCP Apps (ui://overmyhouse/radar).

    Speaks the MCP Apps postMessage JSON-RPC bridge (ui/initialize + ui/notifications/tool-result)
    and also renders immediately with initial_payload when opened standalone.
    """
    import json

    init_json = json.dumps(initial_payload or {}, separators=(",", ":")).replace("</", "<\\/")
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'">
<title>OverMyHouse Radar — MCP App</title>
<style>
:root{{--bg:#060b16;--bar:#0b1323;--ring:#1f3352;--fg:#e8f0fe;--dim:#8fa4c4;--home:#4dffb0;--amber:#ffb347;--watch:#ff4fd8;--mil:#ff6b6b}}
*{{box-sizing:border-box}}
html,body{{margin:0;padding:0;background:var(--bg);color:var(--fg);font:12px/1.4 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;overflow:hidden}}
.wrap{{display:flex;flex-direction:column;height:100vh;min-height:420px}}
.bar{{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 11px;background:var(--bar);border-bottom:1px solid var(--ring);flex-wrap:wrap}}
.title{{font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#fff}}
.pills{{display:flex;gap:5px;flex-wrap:wrap;align-items:center}}
.pill{{background:#101b30;border:1px solid var(--ring);color:var(--dim);border-radius:999px;padding:2px 8px;font:inherit;font-size:11px;cursor:pointer}}
.pill.on,.pill:hover{{color:#fff;border-color:#5ec8ff;background:#162947}}
.stage{{position:relative;flex:1;display:flex;align-items:center;justify-content:center;min-height:320px}}
canvas{{display:block;max-width:100%;max-height:100%;cursor:crosshair}}
.card{{position:absolute;right:10px;bottom:10px;width:230px;background:rgba(10,17,31,.94);border:1px solid #304b73;border-radius:10px;padding:9px 11px;box-shadow:0 10px 28px rgba(0,0,0,.65);display:none}}
.card.show{{display:block}}
.card h3{{margin:0 0 3px;font-size:13px;color:#fff;display:flex;justify-content:space-between;align-items:center}}
.card button{{all:unset;cursor:pointer;color:var(--dim);padding:0 4px}}
.card p{{margin:2px 0;font-size:11px;color:#bfd1eb}}
.card b{{color:#fff}}
.foot{{display:flex;justify-content:space-between;align-items:center;padding:5px 11px;background:var(--bar);border-top:1px solid var(--ring);font-size:10.5px;color:var(--dim)}}
.foot a{{color:#5ec8ff;text-decoration:none}}
</style>
</head>
<body>
<div class="wrap">
  <div class="bar">
    <span class="title" id="hdr">OverMyHouse Radar</span>
    <div class="pills" id="filters">
      <button class="pill on" data-cat="all">All</button>
      <button class="pill" data-cat="hub">Approach</button>
      <button class="pill" data-cat="private">Private</button>
      <button class="pill" data-cat="heli">Heli</button>
      <button class="pill" data-cat="mil">Mil</button>
      <button class="pill" id="rad-btn">25 mi</button>
    </div>
  </div>
  <div class="stage">
    <canvas id="cv" width="560" height="560"></canvas>
    <div class="card" id="card">
      <h3><span id="c-title">Flight</span><button id="c-close" aria-label="Close">×</button></h3>
      <div id="c-body"></div>
    </div>
  </div>
  <div class="foot">
    <span id="meta">Click any aircraft to inspect</span>
    <a id="ui-link" href="#" target="_blank" rel="noopener noreferrer" hidden>Open full dashboard ↗</a>
  </div>
</div>
<script>
(() => {{
  const INIT = {init_json};
  const cv = document.getElementById('cv'), ctx = cv.getContext('2d');
  const hdr = document.getElementById('hdr'), meta = document.getElementById('meta');
  const card = document.getElementById('card'), cTitle = document.getElementById('c-title'), cBody = document.getElementById('c-body');
  const radBtn = document.getElementById('rad-btn'), uiLink = document.getElementById('ui-link');
  const RADII = [10, 25, 45, 70];
  let state = INIT || {{}}, cat = 'all', selHex = null, plotted = [];
  let radiusMi = Number(state.radius_mi) || 25;

  function altCol(a) {{
    if (a.watched) return '#ffd43b';
    if (a.mil || a.military) return '#ff6b6b';
    if (a.kind === 'heli') return '#4ade80';
    if (a.biz || a.private_jet) return '#c084fc';
    const alt = a.alt_ft ?? a.alt;
    if (alt == null) return '#8aa0bc';
    if (alt < 5000) return '#38bdf8';
    if (alt < 15000) return '#2dd4bf';
    if (alt < 30000) return '#818cf8';
    return '#a78bfa';
  }}

  function matches(a) {{
    if (cat === 'all') return true;
    if (cat === 'hub') return Boolean(a.hub_approach || a.landing_dfw || a.toward_dfw);
    if (cat === 'private') return Boolean(a.biz || a.private_jet);
    if (cat === 'heli') return a.kind === 'heli';
    if (cat === 'mil') return Boolean(a.mil || a.military);
    return true;
  }}

  function project(lat, lon, home, cx, cy, R) {{
    const cosL = Math.max(0.15, Math.cos(home.lat * Math.PI / 180));
    const dx = (lon - home.lon) * 69.0 * cosL;
    const dy = (lat - home.lat) * 69.0;
    return [cx + (dx / radiusMi) * R, cy - (dy / radiusMi) * R];
  }}

  function appendRow(parent, label, value, suffix) {{
    const p = document.createElement('p');
    if (label) p.appendChild(document.createTextNode(label));
    const b = document.createElement('b');
    b.textContent = value;
    p.appendChild(b);
    if (suffix) p.appendChild(document.createTextNode(suffix));
    parent.appendChild(p);
  }}

  function showCard(a) {{
    if (!a) {{ card.classList.remove('show'); selHex = null; draw(); return; }}
    selHex = a.hex || a.callsign;
    cTitle.textContent = String(a.callsign || a.reg || a.hex || 'Aircraft');
    cBody.textContent = '';
    const who = a.airline || (typeof a.owner === 'string' ? a.owner : (a.owner && a.owner.name) || '');
    if (who) appendRow(cBody, '', String(who), '');
    const mdl = a.model || a.type || '';
    if (mdl) appendRow(cBody, 'Type: ', String(mdl), a.reg ? ' · ' + String(a.reg) : '');
    if (a.route) {{
      const rt = typeof a.route === 'string' ? a.route : ((a.route.from || '?') + ' → ' + (a.route.to || '?'));
      appendRow(cBody, 'Route: ', String(rt), '');
    }}
    const altVal = (a.alt_ft ?? a.alt) != null ? Math.round(a.alt_ft ?? a.alt).toLocaleString() + ' ft' : '—';
    const spdVal = (a.gs_kt ?? a.gs) != null ? Math.round(a.gs_kt ?? a.gs) + ' kt' : '—';
    const pAS = document.createElement('p');
    pAS.appendChild(document.createTextNode('Alt: '));
    const bA = document.createElement('b'); bA.textContent = altVal; pAS.appendChild(bA);
    pAS.appendChild(document.createTextNode(' · Spd: '));
    const bS = document.createElement('b'); bS.textContent = spdVal; pAS.appendChild(bS);
    cBody.appendChild(pAS);
    const dist = a.distance_mi ?? a.d_home;
    if (dist != null) {{
      appendRow(cBody, 'Dist: ', Number(dist).toFixed(1) + ' mi', a.cardinal ? ' ' + String(a.cardinal) : '');
    }}
    card.classList.add('show');
    draw();
  }}

  function draw() {{
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const sz = Math.max(300, Math.min(cv.parentElement.clientWidth - 16, cv.parentElement.clientHeight - 16, 620));
    cv.style.width = sz + 'px'; cv.style.height = sz + 'px';
    cv.width = Math.round(sz * dpr); cv.height = Math.round(sz * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const cx = sz / 2, cy = sz / 2, R = sz * 0.44;

    ctx.fillStyle = '#060b16'; ctx.fillRect(0, 0, sz, sz);
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.fillStyle = '#091224'; ctx.fill();

    // Range rings & crosshairs
    ctx.strokeStyle = '#1b2d4a'; ctx.lineWidth = 1;
    for (const frac of [0.25, 0.5, 0.75, 1]) {{
      ctx.beginPath(); ctx.arc(cx, cy, R * frac, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = '#5e769b'; ctx.font = '10px ui-monospace,monospace';
      ctx.fillText(Math.round(radiusMi * frac) + 'mi', cx + 4, cy - R * frac + 11);
    }}
    ctx.strokeStyle = '#122139';
    ctx.beginPath(); ctx.moveTo(cx - R, cy); ctx.lineTo(cx + R, cy); ctx.moveTo(cx, cy - R); ctx.lineTo(cx, cy + R); ctx.stroke();
    ctx.fillStyle = '#8fa4c4'; ctx.font = 'bold 11px ui-monospace,monospace'; ctx.textAlign = 'center';
    ctx.fillText('N', cx, cy - R - 6); ctx.fillText('S', cx, cy + R + 13);
    ctx.fillText('E', cx + R + 10, cy + 4); ctx.fillText('W', cx - R - 10, cy + 4);
    ctx.textAlign = 'left';

    // Home marker
    ctx.fillStyle = '#4dffb0'; ctx.beginPath(); ctx.arc(cx, cy, 4, 0, Math.PI * 2); ctx.fill();

    const home = state.home || {{ lat: 0, lon: 0 }};
    const list = (Array.isArray(state.aircraft) ? state.aircraft : []).filter(matches);
    plotted = [];
    for (const a of list) {{
      if (a.lat == null || a.lon == null) continue;
      const [x, y] = project(a.lat, a.lon, home, cx, cy, R);
      if (Math.hypot(x - cx, y - cy) > R + 6) continue;
      const col = altCol(a);
      const isSel = selHex && (a.hex === selHex || a.callsign === selHex);
      if (isSel) {{ ctx.strokeStyle = '#ffd43b'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(x, y, 10, 0, Math.PI * 2); ctx.stroke(); }}
      const rad = ((a.track_deg ?? a.track ?? 0) - 90) * Math.PI / 180;
      ctx.save(); ctx.translate(x, y); ctx.rotate(rad);
      ctx.fillStyle = col; ctx.beginPath(); ctx.moveTo(7, 0); ctx.lineTo(-5, -4); ctx.lineTo(-3, 0); ctx.lineTo(-5, 4); ctx.closePath(); ctx.fill();
      ctx.restore();
      const lbl = a.callsign || a.reg || a.hex || '';
      if (lbl) {{
        ctx.fillStyle = isSel ? '#ffd43b' : '#dbe8ff'; ctx.font = '10px ui-monospace,monospace';
        ctx.fillText(lbl, x + 8, y + 3);
      }}
      plotted.push({{ x, y, a }});
    }}
    const hub = state.hub && state.hub.code ? ' · ' + state.hub.code : '';
    hdr.textContent = `OverMyHouse Radar · ${{plotted.length}} ac${{hub}}`;
    radBtn.textContent = radiusMi + ' mi';
    if (typeof state.ui_url === 'string' && /^https?:\\/\\//i.test(state.ui_url)) {{
      uiLink.href = state.ui_url; uiLink.hidden = false;
    }} else {{
      uiLink.removeAttribute('href'); uiLink.hidden = true;
    }}
    meta.textContent = `${{plotted.length}} aircraft plotted (${{cat}}) · click any plane to inspect`;
  }}

  cv.addEventListener('click', (e) => {{
    const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    let best = null, bestD = 18;
    for (const p of plotted) {{ const d = Math.hypot(p.x - x, p.y - y); if (d < bestD) {{ bestD = d; best = p.a; }} }}
    showCard(best);
  }});
  document.getElementById('c-close').addEventListener('click', () => showCard(null));
  document.getElementById('filters').addEventListener('click', (e) => {{
    const b = e.target.closest('button[data-cat]');
    if (!b) return;
    cat = b.dataset.cat;
    for (const x of document.querySelectorAll('#filters button[data-cat]')) x.classList.toggle('on', x === b);
    draw();
  }});
  radBtn.addEventListener('click', () => {{
    radiusMi = RADII[(RADII.indexOf(radiusMi) + 1) % RADII.length];
    draw();
  }});

  // MCP Apps postMessage JSON-RPC bridge
  window.addEventListener('message', (ev) => {{
    if (ev.source !== window.parent) return;
    const msg = ev.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.method === 'ui/notifications/tool-result' && msg.params) {{
      const sc = msg.params.structuredContent || msg.params;
      if (sc && typeof sc === 'object') {{
        state = Object.assign({{}}, state, sc);
        if (!Array.isArray(sc.aircraft) && Array.isArray(sc.current_overhead)) {{
          state.aircraft = sc.current_overhead;
        }}
        if (sc.radius_mi) radiusMi = Number(sc.radius_mi) || radiusMi;
        draw();
      }}
    }}
  }});
  try {{
    window.parent.postMessage({{ jsonrpc: '2.0', id: 1, method: 'ui/initialize', params: {{ appInfo: {{ name: 'overmyhouse-radar', version: '3.0.0' }}, capabilities: {{}} }} }}, '*');
  }} catch (_) {{}}
  window.addEventListener('resize', draw);
  draw();
}})();
</script>
</body>
</html>
"""
