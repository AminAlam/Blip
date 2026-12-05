#!/usr/bin/env python3
"""Screenshot the buddy through the bridge's screen mirror (GET /api/screen). With no buddy plugged
in, that is the virtual buddy's screen (the firmware running in the bridge): it says so.

  tools/shot.py out.png            the frame on screen about a second from now
  tools/shot.py out.png --at 2.5   the frame 2.5 s from now
  tools/shot.py out-%02d.png --at 0.5 1.0 1.5   several moments from one connection
"""
import argparse
import base64
import json
import os
import socket
import sys
import time
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from oledpng import write_png  # noqa: E402


def frames(until, port):
    """Yield (seconds since connect, frame buffer) from the mirror stream."""
    s = socket.create_connection(("127.0.0.1", port), timeout=3)
    s.sendall(f"GET /api/screen HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAccept: text/event-stream\r\n\r\n".encode())
    start, buf = time.time(), b""
    while time.time() - start < until:
        s.settimeout(max(0.05, until - (time.time() - start)))
        try:
            data = s.recv(65536)
        except socket.timeout:
            break
        if not data:
            break
        buf += data
        while b"\n" in buf:
            line, buf = buf.split(b"\n", 1)
            if line.startswith(b"data: "):
                msg = json.loads(line[6:])
                if msg.get("fb"):
                    yield time.time() - start, base64.b64decode(msg["fb"])
    s.close()


def source(port):
    """Whose screen the bridge streams: 'buddy', 'virtual', or None."""
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/state", timeout=3) as r:
            return json.load(r).get("screen")
    except OSError:
        return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--at", type=float, nargs="+", default=[1.0])
    ap.add_argument("--scale", type=int, default=4)
    ap.add_argument("--port", type=int, default=7337)
    a = ap.parse_args()
    if source(a.port) == "virtual":
        print("no buddy plugged in: this is the virtual buddy (the firmware running in the bridge)", file=sys.stderr)
    times, last, done = sorted(a.at), None, 0
    for t, fb in frames(times[-1] + 1.2, a.port):
        while done < len(times) and t >= times[done] and last is not None:
            name = a.out % done if "%" in a.out else a.out
            write_png(name, last, a.scale)
            done += 1
        last = fb
    while done < len(times) and last is not None:
        name = a.out % done if "%" in a.out else a.out
        write_png(name, last, a.scale)
        done += 1
    if last is None:
        sys.exit("no frame: is the bridge running?")


if __name__ == "__main__":
    main()
