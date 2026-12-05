"""Draw the buddy's frame buffer the way the panel looks: lit pixels with thin dark gaps between them,
the yellow and blue zones with the small gap between them that the glass has, inside a dark frame
with rounded corners. Used by tools/media_screens.py for the README's animations.

Standard library only. A frame comes out as raw RGB bytes (for ffmpeg) or as a PNG. The corners
outside the rounded frame are painted KEY, a colour used nowhere else: tools/media_screens.py makes
it transparent in the finished GIF.

U8g2 layout: 8 pages of 128 bytes, each byte a column of 8 pixels, least significant bit on top.
"""
import struct
import zlib

W, H = 128, 64
YELLOW, BLUE = (0xFF, 0xD8, 0x4A), (0x5E, 0xC8, 0xFF)   # as tools/oledpng.py
KEY = (0xFF, 0xFF, 0xFF)                                 # outside the frame (made transparent later)


def mix(a, b, k):
    """a blended toward b by k (0 = a, 1 = b)."""
    return tuple(int(round(x + (y - x) * k)) for x, y in zip(a, b))


def rows_of(fb):
    """The frame buffer as 64 ints, one per row, bit x = pixel x."""
    out = []
    for y in range(H):
        page, bit = (y >> 3) * W, 1 << (y & 7)
        v = 0
        for x in range(W):
            if fb[page + x] & bit:
                v |= 1 << x
        out.append(v)
    return out


class Look:
    """Panel geometry and colours at one scale. All sizes in output pixels."""

    def __init__(self, scale=4, glass=18, bevel=8, face=22, radius=26, zone_gap=None, key=KEY):
        s = self.s = scale
        self.key = key
        # the unlit band between yellow and blue: about 0.32 mm on the glass, two pixel pitches (0.17 mm)
        self.zone_gap = 2 * scale if zone_gap is None else zone_gap
        self.pw = W * s - 1                                     # panel: no gap after the last column
        self.ph = H * s - 1 + self.zone_gap
        self.x0 = face + bevel + glass
        self.y0 = face + bevel + glass
        self.width = self.pw + 2 * self.x0
        self.height = self.ph + 2 * self.y0
        self.glass, self.bevel, self.face, self.radius = glass, bevel, face, radius

        self.c_off = (0x0C, 0x0E, 0x11)    # an unlit pixel: the glass, with a faint grid
        self.c_gap = (0x07, 0x08, 0x0A)    # between pixels
        self.c_glass = (0x09, 0x0A, 0x0C)  # glass around the lit area
        self._bg = self._background()
        self._cache = {}

    # -------------------------------------------------------------- the frame around the panel

    def _background(self):
        """RGB rows of everything but the pixels: the face plate, the window's bevel, the glass."""
        w, h = self.width, self.height
        face_c = (0x2A, 0x2D, 0x34)
        rim_c = (0x3C, 0x40, 0x49)
        top_c, bottom_c, side_c = (0x15, 0x17, 0x1B), (0x40, 0x44, 0x4D), (0x23, 0x26, 0x2C)
        r = self.radius
        gx0 = self.face + self.bevel                     # glass rectangle
        gy0 = self.face + self.bevel
        gx1, gy1 = w - gx0, h - gy0
        bx0, by0, bx1, by1 = self.face, self.face, w - self.face, h - self.face  # window, outer edge of the bevel

        def coverage_round_rect(px, py, x0, y0, x1, y1, rad):
            """Fraction of pixel (px, py) inside a rounded rectangle, 4x4 supersampled."""
            n = 0
            for sy in range(4):
                for sx in range(4):
                    x, y = px + (sx + 0.5) / 4, py + (sy + 0.5) / 4
                    cx = min(max(x, x0 + rad), x1 - rad)
                    cy = min(max(y, y0 + rad), y1 - rad)
                    if (x - cx) ** 2 + (y - cy) ** 2 <= rad * rad and x0 <= x <= x1 and y0 <= y <= y1:
                        n += 1
            return n / 16

        rows = []
        for py in range(h):
            row = bytearray()
            for px in range(w):
                # outside the plate (corners only): the key colour
                near_corner = (px < r or px >= w - r) and (py < r or py >= h - r)
                cov = coverage_round_rect(px, py, 0, 0, w, h, r) if near_corner else 1.0
                if cov < 0.5:
                    row += bytes(self.key)
                    continue
                # the plate, with a lighter rim one pixel in
                c = face_c
                inner = coverage_round_rect(px, py, 1, 1, w - 1, h - 1, r - 1) if near_corner or px in (0, w - 1) or py in (0, h - 1) else 1.0
                c = mix(rim_c, face_c, inner)
                # the window: a bevel that opens toward you, lit from above
                if gx0 + 2 <= px <= gx1 - 3 and gy0 + 2 <= py <= gy1 - 3:
                    row += bytes(self.c_glass)   # well inside the glass (what the slow path gives there)
                    continue
                if bx0 - 1 <= px <= bx1 and by0 - 1 <= py <= by1:
                    win = coverage_round_rect(px, py, bx0, by0, bx1, by1, 6)
                    if win > 0:
                        # which side of the bevel: compare distances to the glass rectangle
                        dl, dr, dt, db = gx0 - (px + 0.5), (px + 0.5) - gx1, gy0 - (py + 0.5), (py + 0.5) - gy1
                        m = max(dl, dr, dt, db)
                        bevel_c = top_c if m == dt else bottom_c if m == db else side_c
                        g = coverage_round_rect(px, py, gx0, gy0, gx1, gy1, 3)
                        inside = mix(bevel_c, self.c_glass, g)
                        c = mix(c, inside, win)
                row += bytes(c)
            rows.append(bytes(row))
        return rows

    # -------------------------------------------------------------- the pixels

    def _colors(self, zone, contrast):
        key = (zone, contrast)
        if key not in self._cache:
            base = YELLOW if zone == 0 else BLUE
            # The panel dims when the buddy sleeps (contrast 16 of 255); the eye sees about half.
            k = 1.0 if contrast >= 128 else 0.5
            lit = tuple(int(round(c * k)) for c in base)
            self._cache[key] = (
                bytes(lit),
                bytes(mix(self.c_gap, lit, 0.42)),   # gap between two lit pixels
                bytes(mix(self.c_gap, lit, 0.28)),   # gap between four lit pixels
                bytes(self.c_off),
                bytes(self.c_gap),
            )
        return self._cache[key]

    def _row_lines(self, zone, contrast, cur, below):
        """The output lines for one row of pixels: s-1 lines of pixels, then the gap line under them
        (none for the last row). `below` is the next row in the same zone, or None."""
        key = ("r", zone, contrast, cur, below)
        hit = self._cache.get(key)
        if hit:
            return hit
        lit, bridge, corner, off, gap = self._colors(zone, contrast)
        s1 = self.s - 1
        px = []
        for x in range(W):
            on = (cur >> x) & 1
            px.append((lit if on else off) * s1)
            if x < W - 1:
                px.append(bridge if on and (cur >> (x + 1)) & 1 else gap)
        line = b"".join(px)
        lines = [line] * s1
        if below is not None:
            g = []
            for x in range(W):
                v = (cur >> x) & 1 and (below >> x) & 1
                g.append((bridge if v else gap) * s1)
                if x < W - 1:
                    four = v and (cur >> (x + 1)) & 1 and (below >> (x + 1)) & 1
                    g.append(corner if four else gap)
            lines.append(b"".join(g))
        if len(self._cache) > 20000:
            self._cache = {k: v for k, v in self._cache.items() if k[0] != "r"}
        self._cache[key] = lines
        return lines

    def rgb(self, fb, contrast=255):
        """One frame as raw RGB bytes, width x height."""
        rows = rows_of(fb)
        panel = []
        for y in range(H):
            zone = 0 if y < 16 else 1
            below = rows[y + 1] if y + 1 < H and y != 15 else None
            panel += self._row_lines(zone, contrast, rows[y], below)
            if y == 15:  # the band between the zones: unlit glass
                gapline = self._colors(0, contrast)[4] * self.pw
                panel += [gapline] * (self.zone_gap + 1)
        out = []
        xa, xb = self.x0 * 3, (self.x0 + self.pw) * 3
        for i, bg in enumerate(self._bg):
            j = i - self.y0
            if 0 <= j < len(panel):
                out.append(bg[:xa] + panel[j] + bg[xb:])
            else:
                out.append(bg)
        return b"".join(out)


def write_png(path, rgb, width, height, key=KEY):
    """An RGBA PNG of an RGB frame; the key colour becomes transparent."""
    k = bytes(key)
    rows = []
    for y in range(height):
        line = rgb[y * width * 3:(y + 1) * width * 3]
        px = [line[i:i + 3] for i in range(0, len(line), 3)]
        rows.append(b"\x00" + b"".join(p + (b"\x00" if p == k else b"\xff") for p in px))
    raw = b"".join(rows)

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0))
                + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))
