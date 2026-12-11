#!/usr/bin/env python3
"""Render every buddy screen with the simulator (the real firmware, compiled for the Mac).

  tools/screens.py [outdir]     PNGs of each screen + sheet.png, default build/sim/screens

No buddy needed: it feeds the firmware the same JSON lines the bridge would send. Handy while
designing a screen; docs/img/screens.png comes from the real panel (tools/shot.py).
"""
import json
import os
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
from oledpng import write_png, write_sheet  # noqa: E402

TIME = {"time": [1796416346 + 43 * 60, 3600]}  # a Friday evening


def hb(sessions=(), focus=None, **extra):
    """A heartbeat. sessions: (name, state, focused, seconds, verb)."""
    msg = {
        "total": len(sessions),
        "running": sum(1 for s in sessions if s[1] == "b"),
        "waiting": sum(1 for s in sessions if s[1] == "w"),
        "msg": "", "entries": [], "prompts_today": 12, "tools_today": 87, "work_today": 6120,
        "hours": [0, 0, 0, 0, 0, 0, 0, 0, 0, 14, 31, 22, 3, 0, 9, 40, 28, 6, 0, 2, 17, 33, 0, 0],
        "sess": [list(s) for s in sessions],
    }
    if focus:
        msg["focus"] = focus
    msg.update(extra)
    return msg


def focus(name="website", st="b", **kw):
    f = {"id": name, "name": name, "st": st, "pin": False, "verb": "", "obj": "", "ic": "", "t": 0,
         "tools": 0, "files": 0, "prompt": ""}
    f.update(kw)
    return f


WEB_BUSY = focus(verb="Edit", obj="server.js", ic="edit", t=154, tools=14, files=3,
                 prompt="make the login tests pass", todo=[3, 7], task="Fix the failing auth tests")
WEB_RUN = focus(verb="Run", obj="npm test -- --watch=false --coverage", ic="run", t=47, tools=5, files=1,
                prompt="make the login tests pass")
WEB_THINK = focus(verb="Thinking", ic="think", t=8, tools=0, prompt="make the login tests pass and tidy up the auth module")
API_ASK = focus("api", "w", verb="Run", obj="git push origin main", ic="run", t=42, tools=9, files=2,
                prompt="ship it")
API_ASK_LONG = focus("api", "w", verb="Run", obj="rm -rf node_modules dist .cache && npm ci && npm run build -- --production",
                     ic="run", t=5, tools=9, files=2)
WEB_DONE = focus(st="i", t=12, res="done", dur=252, tools=23, files=5, prompt="make the login tests pass",
                 todo=[7, 7], task="")
WEB_ERR = focus(st="i", t=6, res="error", dur=95, tools=4, files=0, prompt="make the login tests pass")
WEB_IDLE = focus(st="i", t=600, res="done", dur=252, tools=23, files=5)

ONE = [("website", "b", 1, 154, "Edit")]
THREE = [("website", "b", 1, 154, "Edit"), ("api", "i", 0, 720, ""), ("docs", "b", 0, 31, "Read")]
THREE_ASK = [("website", "b", 0, 154, "Edit"), ("api", "w", 1, 42, "Run"), ("docs", "i", 0, 900, "")]
THREE_PIN_ASK = [("website", "b", 1, 154, "Edit"), ("api", "w", 0, 42, "Run"), ("docs", "i", 0, 900, "")]


def waited(secs, ask=API_ASK, **kw):
    """Blip loses its patience: how long the request has been open is all it goes by."""
    return hb([("website", "b", 0, 154, "Edit"), ("api", "w", 1, secs, "Run"), ("docs", "i", 0, 900, "")],
              dict(ask, t=secs, **kw))


def elsewhere(secs):
    """The same, while the buddy is pinned to another session."""
    return hb([("website", "b", 1, 154, "Edit"), ("api", "w", 0, secs, "Run"), ("docs", "i", 0, 900, "")],
              dict(WEB_BUSY, pin=True))


def answered(secs, ms):
    """You answered: the bridge says so once, and the session works again."""
    return [mode("claude"), waited(secs), 2000, {"evt": "answered", "name": "api", "waited": secs},
            hb(THREE, focus("api", "b", verb="Thinking", ic="think", t=secs, prompt="ship it")), ms]


QUESTION = focus("api", "w", verb="Answer", obj="Should the old endpoint keep working for a month?", ic="ask", tools=9, files=2)


WEEK = ["week", 11.7, 14, "resets Fri 03:00", 1, "left this week"]
FABLE = ["Fable", 3.6, 14, "resets Fri 03:00", 0, "left: Fable week"]


def usage(lim, days=(0, 855, 443, 274, 504, 2249, 3933), stale=0, wk=1, **kw):
    """The bridge's usage line: limits (label, % used, % of window gone, reset text, flags, caption) and 7 days."""
    u = {"as": "as of 21:56", "stale": stale, "lim": lim, "days": list(days), "wd": 5, "wk": wk}
    u.update(kw)
    return {"usage": u}


def mode(m):
    return {"cmd": "mode", "mode": m}


# name -> steps. A dict is a line from the bridge, a number lets that many ms pass.
SCENES = {
    "sleep": [mode("claude"), hb(), 2000],
    "idle": [mode("claude"), hb([("website", "i", 1, 600, "")], WEB_IDLE), 2000],
    "now": [mode("claude"), hb(ONE, WEB_BUSY), 3000],
    "now-run": [mode("claude"), hb([("website", "b", 1, 47, "Run")], WEB_RUN), 1200],
    "now-run-scroll": [mode("claude"), hb([("website", "b", 1, 47, "Run")], WEB_RUN), 4000],
    "now-think": [mode("claude"), hb([("website", "b", 1, 8, "Thinking")], WEB_THINK), 2500],
    "now-multi": [mode("claude"), hb(THREE, dict(WEB_BUSY, pin=True)), 3350],
    "now-crowded": [mode("claude"), hb([("blip", "b", 0, 5, "Run"), ("website", "i", 0, 99, ""), ("blip-firmware #2", "b", 1, 3900, "Search"),
                                        ("api", "b", 0, 5, "Edit"), ("docs", "i", 0, 5, ""), ("infra", "b", 0, 5, "Run")],
                                       focus("blip-firmware #2", verb="Search", obj="TODO|FIXME", ic="find", t=3900, tools=212, files=31, pin=True,
                                             prompt="find every loose end before the release")), 2000],
    "ask-long-name": [mode("claude"), hb([("blip-firmware #2", "w", 1, 5, "Write")],
                                         focus("blip-firmware #2", "w", verb="Write", obj="docs/04-screens.md", ic="edit", t=5)), 2850],
    "morph-1": [mode("claude"), hb([("website", "i", 1, 600, "")], WEB_IDLE), 1500, hb(ONE, WEB_BUSY), 100],
    "morph-2": [mode("claude"), hb([("website", "i", 1, 600, "")], WEB_IDLE), 1500, hb(ONE, WEB_BUSY), 235],
    "morph-3": [mode("claude"), hb([("website", "i", 1, 600, "")], WEB_IDLE), 1500, hb(ONE, WEB_BUSY), 300],
    "ask-a": [mode("claude"), hb(THREE_ASK, API_ASK), 2850],
    "ask-b": [mode("claude"), hb(THREE_ASK, API_ASK), 3550],
    "ask-long": [mode("claude"), hb(THREE_ASK, API_ASK_LONG), 3550],
    "ask-elsewhere": [mode("claude"), hb(THREE_PIN_ASK, dict(WEB_BUSY, pin=True)), 2850],
    "wait-1-watch": [mode("claude"), waited(130), 2850],
    "wait-2-drum": [mode("claude"), waited(310), 2850],
    "wait-2-drum-question": [mode("claude"), waited(330, QUESTION), 1650],
    "wait-3-sigh": [mode("claude"), waited(910), 4500],
    "wait-4-web": [mode("claude"), waited(1860), 2850],
    "wait-4-web-long": [mode("claude"), waited(1860, API_ASK_LONG), 2850],
    "wait-5-bones": [mode("claude"), waited(7260), 2850],
    "wait-elsewhere": [mode("claude"), elsewhere(2460), 2850],
    "wait-elsewhere-clock": [mode("clock"), elsewhere(2460), 2850],
    "finally-1": answered(2460, 200),
    "finally-2": answered(2460, 520),
    "finally-3": answered(2460, 900),
    "finally-4": answered(2460, 1900),
    "done": [mode("claude"), hb(ONE, WEB_BUSY), 1500, hb([("website", "i", 1, 0, "")], dict(WEB_DONE, t=0)),
             {"evt": "done", "name": "website"}, 1200],
    "summary": [mode("claude"), hb([("website", "i", 1, 12, "")], WEB_DONE), 2000],
    "summary-error": [mode("claude"), hb([("website", "i", 1, 6, "")], WEB_ERR), 2000],
    "sessions": [mode("sessions"), hb(THREE, WEB_BUSY), 1650],
    "sessions-ask": [mode("sessions"), hb(THREE_ASK, API_ASK), 3550],
    "clock": [mode("clock"), hb(THREE, WEB_BUSY), 1000],
    "clock-quiet": [mode("clock"), hb(), 1000],
    "clock-peek": [mode("clock"), hb([("website", "i", 1, 600, "")], WEB_IDLE), "peek", 1500],
    "today": [mode("stats"), hb(THREE, WEB_BUSY), 1000],
    "today-waited": [mode("stats"), hb(THREE, WEB_BUSY, wait_today=840), 1000],
    "today-waited-long": [mode("stats"), hb(THREE, WEB_BUSY, wait_today=11040, work_today=41220, tools_today=1287, prompts_today=104), 1000],
    "timer": [mode("timer"), hb(THREE, WEB_BUSY), {"cmd": "timer", "left": 1500, "total": 1500, "label": "focus"}, 61000],
    "timer-up": [mode("timer"), hb(), {"cmd": "timer", "left": 2, "total": 1500, "label": "focus"}, 3200],
    "message": [mode("message"), {"cmd": "message", "title": "hello", "text": "Back in 10 minutes. Coffee first, then code."}, hb(), 500],
    "usage": [mode("usage"), hb(THREE, WEB_BUSY), usage([WEEK, FABLE]), 1300],
    "usage-session": [mode("usage"), hb(), usage([["5h", 62, 71, "resets in 1h 27m", 1, "left this session"], WEEK, FABLE]), 1300],
    "usage-low": [mode("usage"), hb(), usage([["week", 96.4, 80, "resets in 1d", 3, "left this week"]], wk=6), 1300],
    "usage-low-blink": [mode("usage"), hb(), usage([["week", 96.4, 80, "resets Fri 03:00", 3, "left this week"]], wk=6), 1800],
    "usage-stale": [mode("usage"), hb(), usage([WEEK, FABLE], stale=1, **{"as": "9h ago"}), 1300],
    "usage-reset": [mode("usage"), hb(), usage([["week", -1, -1, "has reset", 1, "left this week"]], stale=1, wk=0, **{"as": "3d ago"}), 1300],
    "usage-full": [mode("usage"), hb(), usage([["week", 0, 0, "resets Fri 03:00", 1, "left this week"]], days=[120, 0, 0, 0, 0, 0, 0], wk=1), 1300],
    "usage-no-plan": [mode("usage"), hb(), usage([], **{"as": ""}), 1300],
    "usage-waiting": [mode("usage"), hb(), 1300],
    "usage-needs-you": [mode("usage"), hb(THREE_ASK, API_ASK), usage([WEEK, FABLE]), 2850],
    "legacy": [mode("claude"), {"total": 1, "running": 1, "waiting": 0, "msg": "$ npm test", "entries": []}, 1000],
}


def script(steps):
    out = ["> " + json.dumps(TIME)]
    for s in steps:
        if isinstance(s, dict):
            out.append("> " + json.dumps(s))
        elif s == "peek":
            out.append("peek")
        else:
            out.append(f"+ {s}")
    return out


def main():
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "build", "sim", "screens")
    only = sys.argv[2:]
    os.makedirs(out, exist_ok=True)
    subprocess.run([os.path.join(ROOT, "firmware", "sim", "build.sh")], check=True)
    frames = []
    for name, steps in SCENES.items():
        if only and not any(name.startswith(o) for o in only):
            continue
        lines = script(steps) + [f"snap {name}"]
        subprocess.run([os.path.join(ROOT, "build", "sim", "sim"), out], input="\n".join(lines) + "\n", text=True, check=True)
        fb_path = os.path.join(out, name + ".fb")
        with open(fb_path, "rb") as f:
            fb = f.read()
        os.remove(fb_path)
        write_png(os.path.join(out, name + ".png"), fb)
        frames.append(fb)
    write_sheet(os.path.join(out, "sheet.png"), frames, cols=3, scale=3)
    print(f"{len(frames)} screens in {out}")


if __name__ == "__main__":
    main()
