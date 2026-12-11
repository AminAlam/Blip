#!/usr/bin/env python3
"""The README's main animation and the pictures that go with it, recorded from the real apps:

  tools/media_story.py [outdir] [hero] [impatient] [phones] [social] [--keep]     (all four by default)
    hero        hero.webp, hero.mp4, hero-still.png: a question, nobody at the desk, the answer from a phone
    impatient   impatient.webp, impatient.png: how Blip takes it when Claude is kept waiting
    phones      phone-answer.png, phone-work.png: pairs of phone screens, each also as ...-dark.png
    social      social.png: GitHub's social preview, 1280 x 640, from the hero's recording
  --keep: use the last recordings in build/media/story if there are any, and leave them there.
Needs about 600 MB of disk while it runs; without --keep all of it is deleted at the end.

What is real: the Mac's popover, the phone's app, the robot's screen and the notification's words all
come from one running bridge and relay (tools/media_world.py), so it is the answer on the phone that
wakes the robot. What is made up: the sessions (no Claude is asked anything) and the time of day. What
is drawn here: the phone's body, its status bar and lock screen, the dot where a finger is, and the
badge that says time was skipped.
"""
import json
import math
import os
import queue
import shutil
import subprocess
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import media_world as mw  # noqa: E402

WORK = mw.WORK
FPS = 30

# ------------------------------------------------------------------ the story

START = (2026, 12, 10, 12, 31, 8)         # a Thursday, and nearly lunch
QUESTION = {"questions": [{
    "question": "Which cache should the sessions use?", "header": "Cache", "multiSelect": False,
    "options": [{"label": "Redis", "description": "Shared by every server; one more thing to run"},
                {"label": "SQLite", "description": "On disk, no new service"}]}]}
BEAT = 1.4                                # the lamp on the robot's screen: lit for half of every 1.4 s
# How long the question has waited each time we look again (minutes: the robot checks its watch, sighs
# while the phone gets its one reminder, gathers cobwebs). Whole beats of the lamp apart, so it goes
# on in step across the cuts.
WAITS = [round(m * 60 / BEAT) * BEAT + 0.35 for m in (3, 15, 47)]
# ... and what web and docs are doing by then
OTHERS = [[("Bash", {"command": "npm run build"}), ("Read", {"file_path": "~/relay.md"})],
          [("Edit", {"file_path": "~/src/Settings.tsx"}), ("Bash", {"command": "npm run lint"})],
          [("Edit", {"file_path": "~/src/theme.css"}), ("Edit", {"file_path": "~/install.md"})]]


def seed(api, web, docs):
    """What the three sessions did before the story starts."""
    for s, prompt, ago in ((docs, "update the install guide", 260), (web, "add a dark mode toggle", 190),
                           (api, "sessions are slow, add a cache", 95)):
        s.hook("SessionStart", source="startup")
        s.you(prompt, ago)
        s.hook("UserPromptSubmit", prompt=prompt)
    docs.hook("PreToolUse", tool_name="Edit", tool_input={"file_path": docs.cwd + "/install.md"})
    web.hook("PreToolUse", tool_name="Edit", tool_input={"file_path": web.cwd + "/src/theme.css"})
    api.claude("Every request reads its session from the database, about 40 ms each time. A cache in front of it would fix that.", 60)
    t = api.tool("Read", {"file_path": api.cwd + "/src/sessions.ts"}, 50)
    api.result(t, "export async function load(id) {\n  return db.sessions.find(id);\n}", 50)
    api.hook("PreToolUse", tool_name="Read", tool_input={"file_path": api.cwd + "/src/sessions.ts"})


LOOK, WAKE = 2.15, 1.45    # s: from the phone coming up to the first tap, and for the robot to come round
CARD_TOP = 55      # the question's card, just under the app's bar


class GaveUp(Exception):
    """The bridge stopped waiting for the phone before the story was over."""


def record(work, timers=True):
    """Plays the story once, in real time apart from the skips, and records it in the folder `work`:
    both recorders' pictures, and marks.json, which says what happened when on their clock."""
    marks, taps = {}, []
    with mw.World(START, timers=timers) as w:
        p = w.open_phone((390, PHONE_H), ZOOM, push=True)
        docs, web, api = w.session("docs", "claude-desktop"), w.session("web", "claude-vscode"), w.session("api", "cli")
        seed(api, web, docs)
        mac = w.open_mac(MAC[0] // 2, MAC[1] // 2)
        time.sleep(1)
        mac.say("rec")
        time.sleep(1.2)

        # one of them gets stuck on a question, and Claude Code waits for a person
        ask_id = api.tool("AskUserQuestion", QUESTION)
        answer = api.ask("AskUserQuestion", QUESTION)
        asked, marks["asked"] = w.now(), mw.uptime()
        push = w.notification()
        p.look(False)          # in a pocket, at lunch
        time.sleep(max(0, marks["asked"] + 3.1 - mw.uptime()))
        marks["lock"] = []
        # time passes; the other two get on with it
        for i, (secs, theirs) in enumerate(zip(WAITS, OTHERS)):
            def meanwhile():
                for s, (tool, args) in zip((web, docs), theirs):
                    s.hook("PreToolUse", tool_name=tool, tool_input={k: v.replace("~", s.cwd) for k, v in args.items()})
            w.skip(asked + secs - w.now(), meanwhile)
            marks[f"wait{i}"] = mw.uptime()
            buzz = False
            if i:              # the phone is in the picture now: what its lock screen says
                try:
                    push, buzz = w.notification(1 if i > 1 else 3), True      # the reminder, from a bridge that sends one
                except queue.Empty:
                    pass
                now = time.localtime(w.now())
                marks["lock"].append({"clock": time.strftime("%H:%M", now), "date": time.strftime("%A, %d %B", now).replace(" 0", " "),
                                      "push": push, "ago": int((w.now() - push["at"]) / 60), "buzz": buzz})
            time.sleep(max(0, marks[f"wait{i}"] + (2.9, 3.7, 2.6)[i] - mw.uptime()))
            if not answer.empty():
                raise GaveUp(f"after {secs / 60:.0f} minutes: {answer.get()}")

        # the phone: the app opens on the question
        p.look(True)
        p.js("location.hash = '#/'; dispatchEvent(new Event('hashchange'))")
        p.until("document.querySelector('article.card')")
        p.js(f"scrollTo(0, document.querySelector('article.card').getBoundingClientRect().top + scrollY - {CARD_TOP})")
        time.sleep(0.4)
        p.do(rec=True)
        marks["phone"] = mw.uptime()
        time.sleep(LOOK)
        taps.append(dict(p.tap("SQLite", at=(0.84, 0.5)), what="pick"))
        time.sleep(0.5)
        taps.append(dict(p.tap("Answer", at=(0.86, 0.6)), what="answer"))
        got = answer.get(timeout=5)
        assert got["hookSpecificOutput"]["decision"]["updatedInput"]["answers"] == {QUESTION["questions"][0]["question"]: "SQLite"}, got

        # ... so Claude carries on
        api.result(ask_id, 'User has answered your questions: "Which cache should the sessions use?"="SQLite".')
        api.hook("PostToolUse", tool_name="AskUserQuestion", tool_input=QUESTION)
        time.sleep(0.25)
        edit = {"file_path": api.cwd + "/src/sessions.ts", "old_string": "  return db.sessions.find(id);",
                "new_string": "  return cache.get(id) ?? cache.put(id, await db.sessions.find(id));"}
        e = api.tool("Edit", edit)
        api.hook("PreToolUse", tool_name="Edit", tool_input=edit)
        marks["answered"] = mw.uptime()
        time.sleep(WAKE)

        # into the conversation, where Claude finishes
        taps.append(dict(p.js("const a = [...document.querySelectorAll('a.srow')].find((x) => x.textContent.includes('api')); const r = box(a); a.click(); return {box: r}"), what="open", t=mw.uptime()))
        p.do(size=[390, CHAT_H])
        p.until("document.querySelector('.msg.claude')")
        marks["chat"] = mw.uptime()
        time.sleep(0.4)
        api.result(e, "The file has been updated.")
        api.hook("PostToolUse", tool_name="Edit", tool_input=edit)
        test = {"command": "npm test", "description": "Run the tests"}
        t = api.tool("Bash", test)
        api.hook("PreToolUse", tool_name="Bash", tool_input=test)
        time.sleep(0.65)
        api.result(t, "48 passed")
        api.claude("Done: sessions load in 0.2 ms now, down from 40. All 48 tests pass.")
        api.hook("PostToolUse", tool_name="Bash", tool_input=test)
        api.hook("Stop")
        marks["done"] = mw.uptime()
        p.until("btn('Commit it')")
        p.js("scrollTo(0, document.documentElement.scrollHeight)")
        time.sleep(1.25)

        # the next job, with one tap: it reaches the session's inbox, and Claude starts on it
        taps.append(dict(p.tap("Commit it", at=(0.93, 0.7)), what="commit"))
        text = api.messages.get(timeout=5)
        assert text == "Commit it", text
        time.sleep(0.3)
        api.you(text, phone=True)
        api.hook("UserPromptSubmit", prompt=text)
        marks["read"] = mw.uptime()
        time.sleep(0.6)
        commit = {"command": "git commit -am 'Cache sessions in SQLite'", "description": "Commit the cache"}
        api.tool("Bash", commit)
        api.hook("PreToolUse", tool_name="Bash", tool_input=commit)
        marks["commit"] = mw.uptime()
        time.sleep(3.6)
        p.do(rec=False)
        mac.say("pause")
        marks["end"] = mw.uptime()
        mac.say("quit")
        mac.p.wait(timeout=60)
        keep(work)
    marks["taps"] = taps
    with open(os.path.join(work, "marks.json"), "w") as f:
        json.dump(marks, f, indent=1)


def keep(work):
    """Moves what the recorders wrote into `work`."""
    shutil.rmtree(work, ignore_errors=True)
    os.makedirs(work)
    for d in ("mac-frames", "phone-frames"):
        if os.path.isdir(os.path.join(WORK, d)):
            shutil.move(os.path.join(WORK, d), os.path.join(work, d))


MAC = (840, 1240)                         # the desk, in pixels: the popover at its own size on a 2x screen
ZOOM = 1.8                                # the phone's pixels per css pixel
PHONE_H, CHAT_H = 392, 336                # how much of the phone's page shows, in css pixels
SCREEN = (69, 702)                        # where the phone's screen is across the picture: x, width
STATUS = 50                               # its status bar, css pixels
SIZE = (840, 1120)


def ease(x):
    """0 to 1, starting and ending slowly."""
    x = min(1.0, max(0.0, x))
    return x * x * x * (x * (6 * x - 15) + 10)


def settle(x):
    """0 to 1, quickly and then coming to rest, as things do on a phone."""
    x = min(1.0, max(0.0, x))
    return 1 - (1 - x) ** 4


def track(t, keys, f=ease):
    """A value that moves between keys [(time it starts to move, seconds it takes, value), ...]."""
    v = keys[0][2]
    for t0, d, to in keys[1:]:
        if t < t0:
            break
        v += (to - v) * f((t - t0) / d)
    return v


class Recording:
    """What both recorders saw, and the film cut from it: pieces [(moment of the recording, seconds)]
    played one after the other, both recorders always at the same moment."""

    def __init__(self, work):
        self.work = work
        self.m = json.load(open(os.path.join(work, "marks.json")))
        self.mac = self._frames("mac-frames", "m")
        self.phone = self._frames("phone-frames", "p")
        self.pieces = []

    def _frames(self, d, k):
        path = os.path.join(self.work, d, "frames.jsonl")
        if not os.path.exists(path):
            return []
        return [(f["t"], os.path.join(self.work, d, f"{k}{f['f']:05d}.png")) for f in map(json.loads, open(path)) if f["f"]]

    @staticmethod
    def at(frames, t):
        """The last picture taken by then."""
        lo, hi = 0, len(frames) - 1
        while lo < hi:
            mid = (lo + hi + 1) // 2
            if frames[mid][0] <= t:
                lo = mid
            else:
                hi = mid - 1
        return frames[lo][1]

    def lamp(self, t):
        """The first moment after t at which the lamp at the top of the robot's screen has just lit."""
        was = True
        for at, path in self.mac:
            if at < t:
                continue
            if at > t + 2 * BEAT:
                break
            on = self.lit(path)
            if on and not was:
                return at
            was = on
        raise RuntimeError("the robot's lamp never lit")

    @staticmethod
    def colour(path, crop):
        """The average colour of a part of a picture."""
        return subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-vf", f"crop={crop},scale=1:1:flags=area", "-f", "rawvideo",
                               "-pix_fmt", "rgb24", "-"], capture_output=True, check=True).stdout

    def lit(self, path):
        px = self.colour(path, "500:16:170:206")
        return px[0] > 110 and px[1] > 90

    def sigh(self, t):
        """Where to start looking so that the robot says *sigh* (it does every 5.2 s), and a moment at which
        the word is there and the lamp is lit: (the last time the lamp lights before it speaks, that moment)."""
        start, spoke, was = self.lamp(t), None, True
        for at, path in self.mac:
            if at < start:
                continue
            word = self.colour(path, SIGH)[2] > 24
            if word and not was:
                spoke = at
                break
            was = word
        if spoke is None:
            raise RuntimeError("the robot never sighed")
        while start + BEAT <= spoke:
            start = self.lamp(start + BEAT * 0.7)
        # the whole word takes it 0.6 s, and fades 2.4 s after it began
        for at, path in self.mac:
            if spoke + 0.75 < at < spoke + 2.2 and self.lit(path):
                return start, at
        raise RuntimeError("the robot's lamp never lit while it sighed")

    @property
    def starts(self):
        """When each piece starts in the film, and at the end how long the film is."""
        out = [0.0]
        for _, secs in self.pieces:
            out.append(out[-1] + secs)
        return out

    def source(self, t):
        """Which moment of the recording the film shows at t."""
        for start, secs in self.pieces:
            if t < secs:
                return start + t
            t -= secs
        return start + secs

    def film(self, moment):
        """When the film shows a moment of its last piece."""
        return self.starts[-2] + moment - self.pieces[-1][0]


INK, PAPER, ORANGE = [0.141, 0.110, 0.086], [0.965, 0.941, 0.910], [0.961, 0.522, 0.220]


def status_bar(x, y, w, clock, ink, css=390):
    """The phone's own status bar: the time, signal, Wi-Fi and battery, around the camera's island.
    css: how wide the phone is, in css pixels."""
    z = w / css
    mid = y + 30 * z
    out = [{"rect": [x + (css / 2 - 62) * z, y + 12 * z, 124 * z, 36 * z], "round": 18 * z, "fill": [0, 0, 0]}]
    if clock:
        out.append({"text": clock, "at": [x + 0.172 * w, mid - 10.5 * z], "font": 17 * z, "weight": "semibold", "align": "center", "color": ink})
    mid += 0.5
    for name, right, size, weight in (("cellularbars", 84, 14.5, "medium"), ("wifi", 61, 14.5, "medium"), ("battery.75percent", 34, 17, "regular")):
        out.append({"symbol": name, "at": [x + w - right * z, mid], "font": size * z, "weight": weight, "color": ink})
    return out


def lock_screen(x, y, w, h, now, note):
    """The phone's lock screen, as `now` has it: the time, and the notification the bridge sent (`note`,
    0 to 1: how far it is in)."""
    z = w / 390
    white, black = [1, 1, 1], [0.07, 0.07, 0.08]
    wall = [{"rect": [x, y, w, h], "fill": [[0.16, 0.11, 0.15], [0.42, 0.22, 0.20], [0.86, 0.47, 0.27]]},
            {"ellipse": [x - 0.35 * w, y + 0.62 * h, 1.7 * w, 1.0 * w], "glow": [[1.0, 0.72, 0.42, 0.55], [1.0, 0.6, 0.3, 0.0]]}]
    out = [{"text": now["date"], "at": [x + w / 2, y + 60 * z], "font": 19 * z, "weight": "semibold", "align": "center", "color": white + [0.92]},
           {"text": now["clock"], "at": [x + w / 2, y + 74 * z], "font": 82 * z, "weight": "semibold", "design": "rounded", "align": "center", "color": white + [0.96]}]
    if note > 0:
        push, ago = now["push"], now["ago"]
        # as the app's service worker puts it: the request, and under it what Blip adds to a reminder
        body = [push["body"]] + ([push["still"]] if push.get("still") else [])
        lines = sum(math.ceil(len(t) / 41) for t in body)
        nx, ny, nw, nh = x + 12 * z, y + 184 * z, w - 24 * z, (74 + 18.2 * lines) * z
        icon = os.path.join(ROOT, "relay", "app", "icons", "apple-touch-icon.png")
        out.append({"group": [
            {"rect": [nx, ny, nw, nh], "round": 26 * z, "fill": [0.98, 0.96, 0.95, 0.93], "shadow": {"c": [0, 0, 0, 0.25], "blur": 26 * z, "dy": 6 * z}},
            {"image": icon, "at": [nx + 14 * z, ny + nh / 2 - 20 * z, 40 * z, 40 * z], "round": 9.5 * z},
            {"text": push["title"], "at": [nx + 66 * z, ny + 14 * z], "font": 15.5 * z, "weight": "semibold", "color": black},
            {"text": f"{ago}m ago" if ago > 0 else "now", "at": [nx + nw - 15 * z, ny + 15 * z], "font": 13.5 * z, "align": "right", "color": black + [0.5]},
            {"text": "from Blip", "at": [nx + 66 * z, ny + 34.5 * z], "font": 15 * z, "weight": "semibold", "color": black},
            {"text": "\n".join(body), "at": [nx + 66 * z, ny + 55 * z], "width": nw - 78 * z, "font": 15 * z, "color": black},
        ], "alpha": min(1, note * 1.6), "about": [nx + nw / 2, ny], "scale": 0.88 + 0.12 * note, "move": [0, -26 * z * (1 - note)]})
    return wall, out, status_bar(x, y, w, "", white + [0.95])


def phone_ops(top, page, clock, lock=None, shake=0.0, dark=False, css=(390, 900), bar=STATUS, shadow=None):
    """The phone, its top edge at `top`: the app's page under a status bar, and the lock screen over it
    (`lock`: its wallpaper, what's on it and its status bar, and how far it has opened, 0 to 1)."""
    x, w = SCREEN
    z = w / css[0]
    y = top + 14
    h = css[1] * z
    inside = [{"rect": [x, y, w, h], "fill": [0.078, 0.067, 0.055] if dark else PAPER}]
    if page:   # the page's own colour goes on up behind the status bar
        inside += [{"image": page, "from": [0, 0, w, 2], "at": [x, y, w, bar * z + 1]}, {"image": page, "at": [x, y + bar * z, w, 0]}]
    inside += status_bar(x, y, w, clock, PAPER if dark else INK, css[0])
    if lock and lock[1] < 1:
        (wall, things, bar), k = lock
        inside += [{"group": wall, "alpha": 1 - ease((k - 0.25) / 0.75)}, {"group": things, "alpha": 1 - ease(k / 0.6), "move": [0, -330 * k * k]},
                   {"group": bar, "alpha": 1 - ease(k / 0.5)}]
    return [{"group": [
        {"rect": [x - 14, top, w + 28, h + 28], "round": 88, "fill": [0.045, 0.045, 0.05], "shadow": shadow or {"c": [0, 0, 0, 0.6], "blur": 60, "dy": -4}},
        {"rect": [x - 12.5, top + 1.5, w + 25, h + 25], "round": 86.5, "stroke": [0.40, 0.40, 0.43], "line": 2.5},
        {"group": inside, "clip": [x, y, w, h, 74]},
    ], "move": [shake, 0]}]


def finger(x, y, down, press):
    """Where a finger is: a dot that comes down, presses and lifts."""
    r = 44 - 9 * press
    return [{"ellipse": [x - r, y - r, 2 * r, 2 * r], "fill": [0.16, 0.10, 0.07, 0.30 + 0.18 * press], "stroke": [1, 1, 1, 0.92], "line": 4, "alpha": down}]


def badge(words, alpha, dy):
    """What says that time was skipped: not part of any app, so it doesn't look like one."""
    w = 372
    x, y = SIZE[0] / 2 - w / 2, 1004
    return [{"group": [
        {"rect": [x, y, w, 88], "round": 44, "fill": [0.97, 0.94, 0.91, 0.97], "shadow": {"c": [0, 0, 0, 0.55], "blur": 40, "dy": 8}},
        {"symbol": "forward.fill", "at": [x + 62, y + 44], "font": 32, "weight": "bold", "color": ORANGE},
        {"group": [{"text": words, "at": [x + 108, y + 21], "font": 37, "weight": "bold", "design": "rounded", "digits": True, "color": INK}],
         "move": [0, dy], "clip": [x, y + 8, w, 72]},
    ], "alpha": alpha}]


class Hero:
    """The film: when each thing happens, and everything in the picture at a moment."""

    def __init__(self, rec):
        self.rec = rec
        m = rec.m
        rec.pieces = [(rec.lamp(m["asked"] + 0.2), 1.3)]               # api needs you
        rec.pieces += [(rec.lamp(m[f"wait{i}"] + 0.4), secs) for i, secs in enumerate((1.0, 1.75, 1.35))]
        rec.pieces.append((m["phone"], 0))
        self.taps = {x["what"]: dict(x, at=rec.film(x["t"])) for x in m["taps"]}
        self.up = rec.starts[2]                                        # the phone comes up
        self.unlock = rec.starts[4] - 0.1                              # its lock screen goes
        self.leave = rec.film(m["read"]) + 0.55                        # the phone goes
        self.length = self.leave + 1.55
        rec.pieces[-1] = (m["phone"], self.length - rec.starts[4])

    def frame(self, t):
        rec, m, up, unlock, leave = self.rec, self.rec.m, self.up, self.unlock, self.leave
        starts = rec.starts
        src = rec.source(t)
        lifted, low, away = 316, SIZE[1] - 13 - round((STATUS + CHAT_H) * ZOOM), SIZE[1] + 60      # the phone's top edge: while you read and answer, after, and gone
        top = track(t, [(0, 0, away), (up, 0.6, low), (unlock, 0.5, lifted), (self.taps["answer"]["at"] + 0.15, 0.5, low), (leave, 0.65, away)])
        desk = -100 * track(t, [(0, 0, 0), (up, 0.6, 1), (leave, 0.65, 0)])
        ops = [{"image": rec.at(rec.mac, src), "at": [0, round(desk), *MAC]}]
        if top < SIZE[1]:
            now = m["lock"][int(t >= starts[3])]
            buzz = up + 0.5                                  # the reminder comes, or the notification was there
            k = (t - buzz) / 0.5 if m["lock"][0]["buzz"] else -1
            shake = 7 * math.sin(k * math.pi * 14) * (1 - k) if 0 < k < 1 else 0
            lock = None
            if t < unlock + 0.5:
                lock = (lock_screen(SCREEN[0], top + 14, SCREEN[1], 1120, now, settle((t - buzz) / 0.35) if k != -1 else 1),
                        ease((t - unlock) / 0.45))
            ops += phone_ops(round(top), rec.at(rec.phone, max(src, m["phone"])), m["lock"][1]["clock"], lock, shake)
            z = SCREEN[1] / 390
            for x in self.taps.values():
                d = t - x["at"]
                if -0.34 < d < 0.26:
                    cx, cy = (x["x"], x["y"]) if "x" in x else (x["box"][0] + x["box"][2] * 0.5, x["box"][1] + x["box"][3] / 2)
                    ops += finger(SCREEN[0] + cx * z, round(top) + 14 + (STATUS + cy) * z,
                                  ease((d + 0.34) / 0.18) * (1 - ease((d - 0.1) / 0.16)), ease((d + 0.12) / 0.12) * (1 - ease((d - 0.04) / 0.1)))
        # time goes by
        if starts[1] - 0.1 < t < unlock + 0.35:
            i = max(0, min(2, sum(t >= e for e in starts[1:4]) - 1))
            a = ease((t - starts[1] + 0.1) / 0.18) * (1 - ease((t - unlock) / 0.25))
            ops += badge(f"{WAITS[i] / 60:.0f} min later", a, 40 * (1 - settle((t - starts[i + 1]) / 0.22)) if i else 0)
        return ops


def compose(jobs):
    """Draws pictures (tools/media_compose.swift) on a few processors at once."""
    n = min(4, max(1, (os.cpu_count() or 2) - 2))
    ps = [subprocess.Popen([os.path.join(WORK, "compose")], stdin=subprocess.PIPE, text=True) for _ in range(n)]
    for i, p in enumerate(ps):
        part = jobs[i * len(jobs) // n:(i + 1) * len(jobs) // n]
        p.stdin.write("".join(json.dumps(j) + "\n" for j in part))
        p.stdin.close()
    for p in ps:
        if p.wait():
            sys.exit("drawing a picture failed")


def film(name, length, frame, size, corner):
    """Draws a film, `frame(t)` at a time: returns [(picture, ms it stays)]."""
    d = os.path.join(WORK, name)
    shutil.rmtree(d, ignore_errors=True)
    os.makedirs(d)
    jobs, shown, last = [], [], None
    for k in range(round(length * FPS)):
        ops = frame(k / FPS)
        ms = round((k + 1) * 1000 / FPS) - round(k * 1000 / FPS)
        if ops == last:
            shown[-1][1] += ms
            continue
        last = ops
        path = os.path.join(d, f"f{len(jobs):04d}.png")
        jobs.append({"out": path, "size": size, "corner": corner, "draw": ops})
        shown.append([path, ms])
    compose(jobs)
    print(f"  {length:.1f} s, {len(shown)} pictures")
    return shown


def webp(shown, out, q):
    """A looping animated WebP: GitHub shows it like a GIF, at a tenth of the size and in full colour."""
    args = ["-loop", "0", "-lossy", "-q", str(q), "-m", "4"]      # (-m 6 takes 30 times as long, for a tenth off)
    for path, ms in shown:
        args += ["-d", str(ms), path]
    path = os.path.join(WORK, "webp.args")
    with open(path, "w") as f:
        f.write("\n".join(args + ["-o", out]))
    subprocess.run(["img2webp", path], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    say(out)


def mp4(shown, out, size, page):
    """The same as a video, for posts: no transparent corners there, so they get a colour."""
    path = os.path.join(WORK, "mp4.txt")
    with open(path, "w") as f:
        f.write("ffconcat version 1.0\n" + "".join(f"file '{p}'\nduration {ms / 1000}\n" for p, ms in shown) + f"file '{shown[-1][0]}'\n")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"color=0x{page}:s={size[0]}x{size[1]}:r={FPS}", "-f", "concat", "-safe", "0", "-i", path,
                    "-filter_complex", "[0][1]overlay=shortest=1:format=auto,format=yuv420p", "-r", str(FPS), "-c:v", "libx264", "-preset", "slow",
                    "-crf", "17", "-movflags", "+faststart", out], check=True)
    say(out)


def say(path):
    print(f"  {os.path.relpath(path, ROOT)}: {os.path.getsize(path) / 1e6:.2f} MB")


made = set()      # the recordings made in this run (two parts use the hero's)


def recording(name, play, keep_old):
    """The folder of a recording: the last one with --keep, if there is one, or a new one."""
    work = os.path.join(WORK, name)
    if not ((keep_old or name in made) and os.path.exists(os.path.join(work, "marks.json"))):
        print(f"==> recording {name}")
        try:
            play(work)
        except GaveUp as e:
            print(f"  this bridge stopped waiting {e}\n  recording with its timers held instead: the film shows more than it can do")
            play(work, timers=False)
        made.add(name)
    return work


def hero(out, keep_old):
    h = Hero(Recording(recording("hero", record, keep_old)))
    print("==> hero")
    shown = film("film", h.length, h.frame, SIZE, 30)
    webp(shown, os.path.join(out, "hero.webp"), 87)      # below 85 the plain parts of the phone get patchy
    mp4(shown, os.path.join(out, "hero.mp4"), SIZE, "14161A")
    still(h, h.taps["pick"]["at"] - 0.4, os.path.join(out, "hero-still.png"))


def still(h, t, out):
    compose([{"out": out, "size": SIZE, "corner": 30, "draw": h.frame(t)}])
    say(out)


# ------------------------------------------------------------------ social: the hero's two apps, and the words

YELLOW = [1.0, 0.847, 0.29]


def social(out, keep_old):
    h = Hero(Recording(recording("hero", record, keep_old)))
    print("==> social")
    t = h.rec.lamp(h.rec.source(h.unlock + 0.75))      # the question on the phone, and the robot's lamp lit
    t = h.rec.film(t) + 0.1
    w, hh = 1280, 640
    ops = [{"rect": [0, 0, w, hh], "fill": [[0.094, 0.098, 0.118], [0.070, 0.074, 0.090]]},
           {"ellipse": [600, -330, 860, 860], "glow": [[0.961, 0.522, 0.220, 0.20], [0.961, 0.522, 0.220, 0.0]]}]
    # the picture without its desk: the top of the popover, and the phone, going out of the bottom
    k = 0.655
    mac = h.rec.at(h.rec.mac, h.rec.source(t))
    frame = h.frame(t)
    ops.append({"group": [{"group": [{"image": mac, "from": [69, 70, 702, 560], "at": [69, -30, 702, 560]}], "clip": [69, -30, 702, 700, 22]},
                          {"rect": [69, -30, 702, 700], "round": 22, "stroke": [1, 1, 1, 0.13], "line": 2}] + frame[1:],
                "move": [712, 46], "scale": k})
    ops += [{"image": os.path.join(ROOT, "relay", "app", "icons", "icon-192.png"), "at": [64, 54, 56, 56], "round": 13},
            {"text": "Blip", "at": [136, 58], "font": 40, "weight": "bold", "design": "rounded", "color": PAPER}]
    y = 150
    for line in ([("Know which", PAPER)], [("Claude Code session", PAPER)], [("needs you.", YELLOW)], [("Answer it from", PAPER)], [("your phone.", ORANGE)]):
        ops.append({"text": [{"text": t_, "color": c} for t_, c in line], "at": [62, y], "font": 65, "weight": "heavy", "design": "rounded", "track": -0.8})
        y += 73
    ops.append({"text": "End-to-end encrypted, through your own relay.", "at": [64, 548], "font": 26, "weight": "medium", "color": PAPER + [0.66]})
    path = os.path.join(out, "social.png")
    compose([{"out": path, "size": [w, hh], "draw": ops}])
    say(path)


# ------------------------------------------------------------------ impatient: how long can Blip wait?

# What the robot does (firmware/buddy/buddy.ino, WAIT_FROM), when, and for how long the film looks at it.
STAGES = [(5, "just now", "Claude has a question.", 1.6), (125, "2 minutes", "Checks the time.", 1.9), (305, "5 minutes", "Drums its fingers.", 1.8),
          (905, "15 minutes", "Sighs.", 2.7), (1810, "30 minutes", "Makes a friend.", 2.1), (7205, "2 hours", "Still here.", 2.2),
          (None, "You answer", "Finally.", 2.9)]
SIGHS = 3                           # the stage whose moment has to be looked for
SIGH = "130:36:345:312"             # where the word appears in the Mac's picture: w:h:x:y
TABS = {"questions": [{"question": "Should I use tabs or spaces?", "header": "Indent", "multiSelect": False,
                       "options": [{"label": "Tabs", "description": "One per level"}, {"label": "Spaces", "description": "Two per level"}]}]}
PANEL = [0.165, 0.165, 0.17]        # the popover's own background
HEAD = [80, 84, 680, 522]           # where the robot's head is in the Mac's picture


def record_wait(work, timers=False):
    """A question on the Mac alone, left for two hours, then answered at the desk."""
    marks = []
    with mw.World(START, phones=False, timers=timers) as w:
        docs, web, api = w.session("docs", "claude-desktop"), w.session("web", "claude-vscode"), w.session("api", "cli")
        seed(api, web, docs)
        mac = w.open_mac(MAC[0] // 2, MAC[1] // 2)
        time.sleep(1)
        asked = w.now()
        api.ask("AskUserQuestion", TABS)
        for secs, *_ in STAGES:
            if secs is None:
                break
            w.skip(asked + secs - w.now())
            time.sleep(1.2)
            mac.say("rec")
            marks.append(mw.uptime())
            time.sleep(9.5 if len(marks) - 1 == SIGHS else 4.2)
            if len(marks) < len(STAGES) - 1:
                mac.say("pause")
        marks.append(mw.uptime())
        api.hook("PostToolUse", tool_name="AskUserQuestion", tool_input=TABS)
        time.sleep(4.5)
        mac.say("quit")
        mac.p.wait(timeout=60)
        keep(work)
    with open(os.path.join(work, "marks.json"), "w") as f:
        json.dump(marks, f)


def impatient(out, keep_old):
    if "WAIT_FROM" not in open(os.path.join(ROOT, "firmware", "buddy", "buddy.ino")).read():
        print("==> impatient: left out, this firmware waits with the same face for ever")
        return
    rec = Recording(recording("wait", record_wait, keep_old))
    print("==> impatient")
    stills = []                     # the lamp lit, and the moment its stage looks most like itself
    for i, (m, (secs, _, _, look)) in enumerate(zip(rec.m, STAGES)):
        start, still = rec.sigh(m) if i == SIGHS else (rec.lamp(m) if secs else m, None)
        rec.pieces.append((start, look))
        stills.append(still or start + 0.25)
    starts, n = rec.starts, len(STAGES)
    size = (840, 780)

    def frame(t):
        i = sum(t >= e for e in starts[1:-1])
        since = t - starts[i]
        _, when, what, _ = STAGES[i]
        k = settle(since / 0.3) if i else 1      # (the first picture has to stand by itself)
        ops = [{"rect": [0, 0, *size], "fill": PANEL},
               {"image": rec.at(rec.mac, rec.source(t)), "from": HEAD, "at": [80, 20, HEAD[2], HEAD[3]]},
               {"group": [{"text": when, "at": [420, 560], "font": 66, "weight": "bold", "design": "rounded", "align": "center", "digits": True,
                           "color": ORANGE if i < n - 1 else [0.302, 0.741, 0.451]},
                          {"text": what, "at": [420, 646], "font": 36, "weight": "medium", "align": "center", "color": PAPER + [0.8]}],
                "alpha": 0.25 + 0.75 * k, "move": [0, 14 * (1 - k)]}]
        for j in range(n):      # how far along
            on = j == i
            ops.append({"rect": [420 - 15 * (n - 1) - (12 if on else 6) + 30 * j, 730, 24 if on else 12, 12], "round": 6, "fill": PAPER + [0.85 if on else 0.22]})
        return ops
    webp(film("wait-film", starts[-1], frame, size, 30), os.path.join(out, "impatient.webp"), 90)

    # all of them at once, for where a picture has to stand still
    w, hh = 840, 1270
    ops = [{"rect": [0, 0, w, hh], "fill": PANEL},
           {"text": "Claude has a question. You're at lunch.", "at": [420, 40], "font": 39, "weight": "bold", "design": "rounded", "align": "center", "color": PAPER}]
    words = {0: "Waits politely."}
    for i, (secs, when, what, look) in enumerate(STAGES[:-1]):
        x, y = 35 + 400 * (i % 2), 112 + 382 * (i // 2)
        ops += [{"image": rec.at(rec.mac, stills[i]), "from": HEAD, "at": [x + 15, y + 4, 340, 261]},
                {"text": when, "at": [x + 185, y + 264], "font": 36, "weight": "bold", "design": "rounded", "align": "center", "color": ORANGE},
                {"text": words.get(i, what), "at": [x + 185, y + 309], "font": 29, "weight": "medium", "align": "center", "color": PAPER + [0.8]}]
    path = os.path.join(out, "impatient.png")
    compose([{"out": path, "size": [w, hh], "corner": 30, "draw": ops}])
    say(path)


# ------------------------------------------------------------------ phones: pairs of screens

PLAN = """## Dark mode

1. Move the colours in `theme.css` into variables
2. Add a **dark** set, and follow the system's setting
3. A switch in Settings, kept in `localStorage`
4. Check the contrast of every screen

No new dependencies. I'd start with the variables."""


WHOLE, EDGE = (440, 956), 34      # a big iPhone's screen, css pixels, and what its app leaves free at the bottom


def record_phones(work, timers=False):
    """Four screens of the web app, light and dark, from the same bridge."""
    shutil.rmtree(work, ignore_errors=True)
    os.makedirs(work)
    clocks = {}
    with mw.World((2026, 12, 10, 10, 41, 12), timers=timers) as w:
        for name, title in (("blog", "Draft the release post"), ("dotfiles", "Tidy up the shell setup")):
            s = w.session(name, "cli")
            s.you(title.lower(), 90000)
            s.title(title)
            s.leave()
        docs, web, api = w.session("docs", "claude-desktop"), w.session("web", "claude-vscode"), w.session("api", "cli")
        p = w.open_phone((WHOLE[0], WHOLE[1] - STATUS), SCREEN[1] / WHOLE[0])
        p.js(f"document.documentElement.style.setProperty('--bottom', '{EDGE}px')")
        seed(api, web, docs)
        time.sleep(3.3)      # the bridge reads Claude Code's list of sessions every 3 s at most
        # scrolled to where a message starts under the tabs, with nothing peeping out from behind them
        tidy = """const under = document.querySelector('[role=tablist]').getBoundingClientRect().bottom + 20;
          const above = [...document.querySelectorAll('.msgs > *')].filter((x) => x.getBoundingClientRect().top < under);
          const first = above.pop();
          if (first) scrollBy(0, first.getBoundingClientRect().top - under);
          const top = document.querySelector('.msgs').previousElementSibling;
          for (const x of [top, ...above]) if (x && x.getBoundingClientRect().top < under) x.style.visibility = 'hidden';"""
        lit = "document.querySelector('canvas').getContext('2d').getImageData(64, 0, 1, 1).data[0] > 200"

        def shots(name):
            p.js("document.activeElement?.blur()")
            clocks[name] = time.strftime("%H:%M", time.localtime(w.now()))
            for dark in (False, True):
                p.do(dark=dark)
                time.sleep(0.7)
                if name == "question":      # with the robot's lamp on
                    p.until(f"!({lit})")
                    p.until(lit)
                p.do(shot=os.path.join(work, f"{name}{'-dark' if dark else ''}.png"))
            p.do(dark=False)
        mac = p.js("return [...links].at(-1).id")
        go = lambda to: p.js(f"location.hash = {json.dumps(to)}")  # noqa: E731

        # the question, on the home screen
        ask_id = api.tool("AskUserQuestion", QUESTION)
        answer = api.ask("AskUserQuestion", QUESTION)
        p.until("document.querySelector('article.card')")
        time.sleep(1.5)
        w.skip(38)
        p.js("dispatchEvent(new Event('hashchange'))")
        time.sleep(3.2)
        p.tap("SQLite")
        shots("question")
        p.tap("Answer")
        answer.get(timeout=5)

        # the conversation, with what changed
        api.result(ask_id, 'User has answered your questions: "Which cache should the sessions use?"="SQLite".')
        api.hook("PostToolUse", tool_name="AskUserQuestion", tool_input=QUESTION)
        api.claude("SQLite it is. I'll keep each session for ten minutes.")
        edit = {"file_path": api.cwd + "/src/sessions.ts", "old_string": "  return db.sessions.find(id);",
                "new_string": "  const hit = cache.get(id);\n  if (hit) return hit;\n  const s = await db.sessions.find(id);\n  cache.put(id, s, { minutes: 10 });\n  return s;"}
        api.hook("PreToolUse", tool_name="Edit", tool_input=edit)
        api.result(api.tool("Edit", edit), "The file has been updated.")
        w.skip(100)
        test = {"command": "npm test", "description": "Run the tests"}
        api.hook("PreToolUse", tool_name="Bash", tool_input=test)
        api.result(api.tool("Bash", test), "48 passed")
        api.claude("Done: sessions load in **0.2 ms** now, down from 40. All 48 tests pass.")
        api.hook("Stop")
        go(f"#/s/{mac}/{api.id}")
        p.until("[...document.querySelectorAll('.tool-head')].some((b) => b.textContent.includes('Edited'))")
        p.js("[...document.querySelectorAll('.tool-head')].find((b) => b.textContent.includes('Edited')).click()")
        time.sleep(0.6)
        p.js("scrollTo(0, document.documentElement.scrollHeight)")
        p.js(tidy)
        shots("chat")

        # the plan
        web.you("plan it first, then do it", 30)
        web.claude("The colours are spread over 14 files, so I'd gather them first. Here's the plan.", 5)
        web.ask("ExitPlanMode", {"plan": PLAN})
        go(f"#/s/{mac}/{web.id}")
        p.until("document.querySelector('article.card')")
        w.skip(12)
        p.js("dispatchEvent(new Event('hashchange'))")
        time.sleep(3.2)
        p.js("scrollTo(0, document.documentElement.scrollHeight)")
        p.js(tidy)
        shots("plan")

        # a new session
        go("#/new")
        p.until("[...document.querySelectorAll('[role=radio]')].length > 4")
        p.tap("api")
        time.sleep(0.3)
        p.tap("Plan first")
        p.js("const t = document.querySelector('.dock textarea'); t.value = 'find out why the login test is flaky'; t.dispatchEvent(new Event('input'))")
        shots("new")
    with open(os.path.join(work, "marks.json"), "w") as f:
        json.dump({"clocks": clocks}, f)


def phones(out, keep_old):
    work = recording("phones", record_phones, keep_old)
    print("==> phones")
    clocks = json.load(open(os.path.join(work, "marks.json")))["clocks"]
    z = SCREEN[1] / WHOLE[0]
    wide, gap, pad = SCREEN[1] + 28, 70, 34
    size = [2 * wide + gap + 2 * pad, round(WHOLE[1] * z) + 28 + 2 * pad]
    for name, pair in (("answer", ("question", "plan")), ("work", ("chat", "new"))):
        for dark in ("", "-dark"):
            ops = []
            for i, shot in enumerate(pair):
                ops.append({"group": phone_ops(pad, os.path.join(work, f"{shot}{dark}.png"), clocks[shot], dark=bool(dark), css=WHOLE, shadow={"c": [0, 0, 0, 0.24], "blur": 26, "dy": 8}),
                            "move": [pad - SCREEN[0] + 14 + i * (wide + gap), 0]})
                # the bar at the bottom edge
                ops.append({"rect": [pad + 14 + i * (wide + gap) + SCREEN[1] / 2 - 72 * z, pad + 14 + (WHOLE[1] - 13) * z, 144 * z, 5 * z],
                            "round": 2.5 * z, "fill": (PAPER if dark else INK) + [0.9]})
            path = os.path.join(out, f"phone-{name}{dark}.png")
            compose([{"out": path, "size": size, "draw": ops}])
            say(path)


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    parts = {"hero": hero, "impatient": impatient, "phones": phones, "social": social}
    out = args.pop(0) if args and args[0] not in parts else os.path.join(ROOT, "docs", "media")
    keep_old = "--keep" in sys.argv
    os.makedirs(out, exist_ok=True)
    try:
        print("==> compiling the recorders")
        mw.build()
        for name in args or parts:
            parts[name](os.path.abspath(out), keep_old)
    finally:
        if not keep_old:
            shutil.rmtree(WORK, ignore_errors=True)


if __name__ == "__main__":
    main()
