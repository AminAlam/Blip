#!/usr/bin/env python3
"""Join screen PNGs made by screens.py / shot.py into one picture: tools/sheet.py out.png a.png b.png ... [--cols N]"""
import struct
import sys
import zlib

def read_png(path):
    data = open(path, "rb").read()
    pos, chunks, w, h = 8, b"", 0, 0
    while pos < len(data):
        n, tag = struct.unpack(">I4s", data[pos:pos + 8])
        body = data[pos + 8:pos + 8 + n]
        if tag == b"IHDR":
            w, h = struct.unpack(">II", body[:8])
        elif tag == b"IDAT":
            chunks += body
        pos += 12 + n
    raw = zlib.decompress(chunks)
    stride = w * 3 + 1
    return w, h, [raw[y * stride + 1:(y + 1) * stride] for y in range(h)]  # filter 0 only (our own files)

def main():
    args = sys.argv[1:]
    cols = 2
    if "--cols" in args:
        i = args.index("--cols")
        cols = int(args[i + 1])
        del args[i:i + 2]
    out, files = args[0], args[1:]
    imgs = [read_png(f) for f in files]
    w, h = imgs[0][0], imgs[0][1]
    gap, bg = 8, bytes((0x1B, 0x1B, 0x1F))
    rows_n = (len(imgs) + cols - 1) // cols
    width = cols * w + (cols + 1) * gap
    rows = []
    for r in range(rows_n):
        rows += [bg * width] * gap
        for y in range(h):
            line = b""
            for c in range(cols):
                i = r * cols + c
                line += bg * gap + (imgs[i][2][y] if i < len(imgs) else bg * w)
            rows.append(line + bg * gap)
    rows += [bg * width] * gap
    raw = b"".join(b"\x00" + r for r in rows)
    def chunk(tag, d):
        return struct.pack(">I", len(d)) + tag + d + struct.pack(">I", zlib.crc32(tag + d) & 0xFFFFFFFF)
    open(out, "wb").write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, len(rows), 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))

if __name__ == "__main__":
    main()
