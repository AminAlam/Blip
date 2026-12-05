#!/usr/bin/env python3
"""What is in a GIF: size, frames, duration, and per frame its delay, rectangle and bytes.

  tools/gifinfo.py file.gif [--frames]
"""
import sys


def frames(data):
    """Yield (delay in 1/100 s, (x, y, w, h), bytes of image data) for each frame."""
    pos = 6
    w, h, flags = data[pos], data[pos + 2], data[pos + 4]
    pos = 13
    if flags & 0x80:
        pos += 3 * (2 << (flags & 7))
    delay = 0
    while pos < len(data):
        b = data[pos]
        if b == 0x3B:
            return
        if b == 0x21:
            label = data[pos + 1]
            pos += 2
            if label == 0xF9:
                delay = data[pos + 2] | data[pos + 3] << 8
            while data[pos]:
                pos += data[pos] + 1
            pos += 1
        elif b == 0x2C:
            x, y = data[pos + 1] | data[pos + 2] << 8, data[pos + 3] | data[pos + 4] << 8
            fw, fh = data[pos + 5] | data[pos + 6] << 8, data[pos + 7] | data[pos + 8] << 8
            fl = data[pos + 9]
            start = pos
            pos += 10
            if fl & 0x80:
                pos += 3 * (2 << (fl & 7))
            pos += 1  # LZW minimum code size
            while data[pos]:
                pos += data[pos] + 1
            pos += 1
            yield delay, (x, y, fw, fh), pos - start
            delay = 0
        else:
            raise ValueError(f"bad block {b:#x} at {pos}")


def set_transparent(path, rgb):
    """Make one colour of the first frame transparent (the corners outside a rounded frame).

    ffmpeg's GIF encoder only crops each frame to what changed when its input is opaque, so the
    frames are encoded opaque with a key colour in the corners, and this marks that colour
    transparent in the first frame's Graphic Control Extension. Later frames never change the
    corners, so they keep showing the page behind the GIF (ffmpeg writes them with a transparent
    index of their own, 255, for the pixels that did not change)."""
    data = bytearray(open(path, "rb").read())
    flags = data[10]
    pos = 13
    table = None
    if flags & 0x80:
        n = 2 << (flags & 7)
        table = data[pos:pos + 3 * n]
        pos += 3 * n
    gce = None
    while True:
        b = data[pos]
        if b == 0x21:
            if data[pos + 1] == 0xF9:
                gce = pos
            pos += 2
            while data[pos]:
                pos += data[pos] + 1
            pos += 1
        elif b == 0x2C:
            fl = data[pos + 9]
            if fl & 0x80:
                table = data[pos + 10:pos + 10 + 3 * (2 << (fl & 7))]
            break
        else:
            raise ValueError(f"unexpected block {b:#x} before the first image")
    idx = next((i for i in range(len(table) // 3) if tuple(table[3 * i:3 * i + 3]) == tuple(rgb)), None)
    if idx is None:
        raise ValueError(f"colour {rgb} is not in the first frame's palette")
    if gce is None:
        data[pos:pos] = bytes([0x21, 0xF9, 0x04, 0x05, 0, 0, idx, 0])  # disposal 1: keep, transparent
    else:
        data[gce + 3] = (data[gce + 3] & ~0x1C) | 0x04 | 0x01           # disposal 1: keep, transparent
        data[gce + 6] = idx
    open(path, "wb").write(bytes(data))


def main():
    path = sys.argv[1]
    data = open(path, "rb").read()
    w, h = data[6] | data[7] << 8, data[8] | data[9] << 8
    fs = list(frames(data))
    total = sum(f[0] for f in fs)
    delays = sorted(set(f[0] for f in fs))
    print(f"{path}: {len(data) / 1e6:.2f} MB, {w}x{h}, {len(fs)} frames, {total / 100:.2f} s, delays {delays} cs, "
          f"loops: {'yes' if b'NETSCAPE2.0' in data[:2000] else 'no'}")
    if "--frames" in sys.argv:
        for i, (d, r, n) in enumerate(fs):
            print(f"{i:4d} {d:3d}cs {r} {n}")


if __name__ == "__main__":
    main()
