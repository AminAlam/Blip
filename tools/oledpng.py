"""Turn the buddy's 1024-byte frame buffer into a PNG that looks like the panel.

U8g2 layout: 8 pages of 128 bytes, each byte a column of 8 pixels, least significant bit on top.
Rows 0-15 are yellow, rows 16-63 blue. Standard library only (zlib + struct).
"""
import struct
import zlib

W, H = 128, 64
YELLOW, BLUE, OFF = (0xFF, 0xD8, 0x4A), (0x5E, 0xC8, 0xFF), (0x06, 0x07, 0x09)


def pixel(fb, x, y):
    return (fb[(y >> 3) * W + x] >> (y & 7)) & 1


def png(rows, width, height):
    """rows: list of bytes objects, each width*3 long (RGB)."""
    raw = b"".join(b"\x00" + r for r in rows)

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


def frame_rows(fb, scale=4, pad=0):
    """One frame as RGB rows, each OLED pixel `scale` px, with `pad` px of black around it."""
    width = W * scale + 2 * pad
    blank = bytes(OFF) * width
    rows = [blank] * pad
    for y in range(H):
        color = bytes(YELLOW if y < 16 else BLUE)
        line = bytes(OFF) * pad + b"".join((color if pixel(fb, x, y) else bytes(OFF)) * scale for x in range(W)) + bytes(OFF) * pad
        rows += [line] * scale
    rows += [blank] * pad
    return rows, width, len(rows)


def write_png(path, fb, scale=4, pad=8):
    rows, w, h = frame_rows(fb, scale, pad)
    with open(path, "wb") as f:
        f.write(png(rows, w, h))


def write_sheet(path, frames, cols=3, scale=3, pad=6, gap=10, bg=(0x1B, 0x1B, 0x1F)):
    """A contact sheet of several frames."""
    tiles = [frame_rows(fb, scale, pad) for fb in frames]
    tw, th = tiles[0][1], tiles[0][2]
    n_rows = (len(tiles) + cols - 1) // cols
    width = cols * tw + (cols + 1) * gap
    out = []
    bgpx = bytes(bg)
    for r in range(n_rows):
        out += [bgpx * width] * gap
        for y in range(th):
            line = b""
            for c in range(cols):
                i = r * cols + c
                line += bgpx * gap + (tiles[i][0][y] if i < len(tiles) else bgpx * tw)
            out.append(line + bgpx * gap)
    out += [bgpx * width] * gap
    with open(path, "wb") as f:
        f.write(png(out, width, len(out)))
