# The screens — design notes (firmware 0.5.0)

What the buddy shows, why, and where every pixel goes. The wire format and the Mac side are in
[02-bridge.md](02-bridge.md); this page is about the 128 × 64 pixels. The menu bar popover and the
control panel show the same screens without a buddy: the bridge runs this firmware itself (the
[virtual buddy](02-bridge.md#the-virtual-buddy)).

![Twelve screens, photographed through the screen mirror](img/screens.png)

*From the real panel, through the mirror. Left to right, top to bottom: idle, working, needs you (lamp
on), turn summary, a pinned session, the sessions list, clock, the clock's peek, today, timer, done,
asleep.*

File names like `now.png` below are the pictures that `make screens` draws with the simulator, into
`build/sim/screens/` (see [Working on the screens](#working-on-the-screens)). They are not in the
repository.

## The idea: a face, and the facts

An early version gave three quarters of the screen to a face and one scrolling line to everything
else. It had charm, and it answered one question: *is Claude busy?* It couldn't answer the questions
you actually turn your head for:

1. **Which session is this?** (You usually have two or three.)
2. **What is it doing, and for how long?**
3. **How far along is it?**
4. **Does anything need me, and what exactly?**
5. **How did the last turn go?**

The screens keep the character and answer all five, with one rule: **the face is big when there is
nothing to say, and steps aside when there is.**

- Nothing happening (asleep, idle, celebrating): the face fills the blue area.
- Something to tell: the face shrinks into the top-left corner of the blue area, still alive, still
  blinking and glancing, and a **card** of facts slides in from the right. When the facts run out, the
  card leaves and the face grows back.

It is the same face in both sizes, drawn by the same code from one scale factor, so the change is a
real morph (about a third of a second) and not a cut. The small face keeps its job as a status light:
scanning eyes while working, wide eyes and a "!" when it needs you, a small smile after a good turn,
a small frown after a failed one. When the action changes it glances at the new text, which is the
cue to read it.

## The panel, and what each colour is for

The panel is one-bit, 128 × 64. Rows 0–15 are **yellow**, rows 16–63 are **blue**; that is printed
into the glass, not something the firmware chooses. There are no buttons. There is one RGB LED, hidden
inside the case.

Since the two colours can't be moved, they get fixed jobs:

| Zone | Job | Never |
|---|---|---|
| **Yellow strip** (128 × 16) | *Who and whether*: which session you're looking at, who else is around, and the alarm | details |
| **Blue area** (128 × 48) | *What*: the face, or the face plus a card | identity |

So the answer to "which session is this?" is always in the same place, in the same colour, on every
Claude screen. And yellow is the only place that ever flashes.

### The yellow strip

```
 0        10                                   ~85      ~103        127
 ┌────────┬───────────────────────────────────┬─────────┬───────────┐
 │ [pin]  │ website                           │ ■ □ ■   │   22:26   │  rows 0–15
 └────────┴───────────────────────────────────┴────▔────┴───────────┘
   7×10      session name, helvB10               pips       5×7
```

- **Name** of the session in focus: the name Claude Code gives it (see
  [Session names](02-bridge.md#session-names)); until it has one, its project folder (two sessions
  in the same folder become `api` and `api #2`). Bold 10 px. A long name first drops to the 8 px bold font, then gets cut
  with "..". When the focus moves to another session the new name slides up into place, so a
  change is never silent.
- **Pin** (a 7 × 10 push-pin before the name) when you chose this session yourself. No pin means the
  buddy is following along and may move on.
- **Pips**: one 5 × 5 mark per open session, in the order they were opened, so a session keeps its
  place. Hollow = idle. Solid and beating = working. A blinking "!" = needs you. A short bar under a
  pip marks the session in focus. On the Claude screen the pips are hidden when there is only one
  session, since the name already says it all. The strip has room
  for six; with more, the bridge keeps the focus session, then the ones that need you, then the busy
  ones.
- **Time of day**, small, when there is room next to the name. It gives way first.

**The lamp.** When any session needs you, the strip becomes a lamp: for the first half of every 1.4 s
it is solid yellow with dark letters, `api needs you`; for the second half it is the normal strip.
The lamp names the session that is waiting, which may not be the one in focus (you may have pinned
another). It runs on every screen except Message: the clock, the timer, the stats and the usage page all
give up their title for it. A long name shrinks the lamp's font; if it still doesn't fit it says `NEEDS YOU`.
Once the session has waited two minutes, the lamp also says for how long, where there is room:
`api needs you 41m`. (Not over that session's own card, which has the time already.) If several
are waiting, it names the one in focus, else the one that has waited longest.

Why half and half: a strip that only flashes can't be read, and a strip that only reads doesn't
catch the eye from the side.

### Fonts

| Use | Font | Size |
|---|---|---|
| Session name, card heading (`Edit`, `Run?`, `Done`) | `helvB10` | 10 px bold |
| Session rows, fallback for long names | `helvB08` | 8 px bold |
| The thing being worked on (file, command) | `6x10` | 21 characters a line |
| Context, counters, times | `5x7` | 25 characters a line |
| Clock, timer | `logisoso32` (digits only) | 32 px |
| The one big number on the usage page | `helvB18` | 18 px bold |
| Captions and labels on the usage page | `4x6` | 32 characters a line |

Two bold sizes and two plain sizes, each with one job. The heading is the only large thing in the
blue area, so the eye lands on the verb first. The usage page is the dense one: it
needed a number you can read from across the desk and a font small enough to label a chart 55 pixels
wide, so it brings one font for each and uses them nowhere else.

## Claude: the session in focus

One screen with several states. All of them describe a single session, the one in focus (see
[Session focus](#session-focus) below).

### Asleep, idle, done: the big face

| State | Strip | Blue | Picture |
|---|---|---|---|
| asleep (no sessions, or no bridge) | `no sessions` | closed eyes that breathe, floating z's; the panel dims | `sleep.png` |
| idle | session name, pips, time | open eyes; blinks, looks around, now and then a wink, a squint, a double blink | `idle.png` |
| done (3.5 s after a turn ends) | name of the session that finished, `done!` | happy ^ ^ eyes, a smile, sparkles | `done.png` |

The face is centred at (64, 36). The done celebration is for whichever session finished, even one
that isn't in focus: finishing is worth a look. It names the session, because with three sessions
"done!" alone is a riddle.

### Working: the Now card

`now.png`, `morph-1.png` to `morph-3.png` (the face stepping aside), `now-run.png`,
`now-run-scroll.png`, `now-crowded.png` (six sessions)

```
 row 16 ┌──────────────┬──────────────────────────────────────────────┐
        │  ● ●         │  [icon] Edit                           2:36  │  heading: verb + turn time
        │   ...        │                                              │
 row 38 ├──────────────┴──────────────────────────────────────────────┤
        │ server.js                                                   │  6x10: what it's working on
        │ Fixing the auth tests                                       │  5x7: the todo, else your prompt
        │ ████ ████ ████ ▭▭▭▭ ▭▭▭▭ ▭▭▭▭ ▭▭▭▭                     3/7  │  5 px: progress
 row 63 └─────────────────────────────────────────────────────────────┘
```

- **Small face**, centred at (18, 25), half size. Typing dots under it.
- **Heading**: a 9 × 9 icon, the verb in bold, and how long this turn has been running, right-aligned.
  Verbs are single words so they fit: `Run`, `Read`, `Edit`, `Write`, `Search`, `Find`, `Fetch`,
  `Agent`, `Plan`, `Skill`, `Tool`, `Thinking`. Each has its own icon (a prompt, a page, a pencil, a
  magnifier, a globe, a small robot, a checklist, a thought bubble, a plug). A word that is too wide gives up its icon
  before it gives up letters.
- **What** (baseline 46): the file name or the command. Text that doesn't fit rests for a second and a
  half, then scrolls; a short overflow rocks back and forth, a long one loops.
- **Context** (baseline 55): the todo item in progress if Claude keeps a todo list, otherwise your
  prompt in quotes, so you can tell the sessions apart by what you asked them.
- **Progress** (rows 58–62): one segment per todo, solid when done, beating for the one in progress,
  then `3/7`. With more than 24 todos it becomes a plain bar. Without a todo list this row shows
  `14 tools  3 files`: the tool calls and the files changed in this turn.

While Claude is only thinking there is no object to show, so your prompt gets both text lines
(`now-think.png`).

Why the turn timer: it is the cheapest honest progress signal there is. "Run 0:06" and "Run 14:20"
are different situations.

### Needs you: the Ask card

`ask-a.png` (lamp on), `ask-b.png` (lamp off), `ask-long.png`

```
        │  ◉ ◉  !      │  Run?                                  0:43  │  what it wants, and how long it has waited
        │ git push origin main                                        │  the exact thing
        │ "ship the rate limiter"                                     │  context
        │ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─   │  marching dashes: it is waiting
```

The verb becomes a question: `Run?`, `Edit?`, `Write?`. Underneath is exactly what it wants to do, on
two lines if it needs them. The timer counts how long it has been waiting for you. The dashed line
along the bottom marches, the only moving thing in the blue area, and the strip is the lamp. A
question from Claude (`AskUserQuestion`) shows as `Answer?` with the question.

### Kept waiting

![Blip's patience in six stages, and the moment you answer](img/patience.png)

*From the simulator (`tools/patience.py`). 42 seconds, 2 minutes, 5, 15, 30, 2 hours; then you answer.*

The wide eyes and the "!" are right for the first two minutes. After that they say nothing new, and a
screen that says nothing new stops being looked at. So the longer a session waits, the less patient
Blip gets:

| Waiting for | Blip | Loop | Picture |
|---|---|---|---|
| 0 | wide eyes, a bouncing "!" (the card above) | | `ask-a.png` |
| 2 min | looks at its watch, then at you with one eyebrow up, then at its watch | 4.2 s | `wait-1-watch.png` |
| 5 min | lids half shut, drums its fingers on the table, little finger first | the fingers every 0.9 s | `wait-2-drum.png` |
| 15 min | breathes in, `*sigh*`, rolls its eyes | 5.2 s | `wait-3-sigh.png` |
| 30 min | a cobweb in the corner. A spider comes down on its thread, looks around, and goes up again | 7 s | `wait-4-web.png` |
| 2 h | a skeleton, antenna and all. The fingers still drum | 6 s | `wait-5-bones.png` |

**The joke never covers the question.** From two minutes on, the heading moves into the right corner
(`Run?` over the time), and the space it leaves, 82 × 22 pixels under the strip, is Blip's stage. The
command or the question stays below, in the same place and the same size, at every stage, and a long
one scrolls as before (`wait-4-web-long.png`, `wait-2-drum-question.png`).

**Nobody tells the buddy the stage.** It follows from how long the request has been open, and every
heartbeat says that. So it is right again a moment after a replug, a restart of the bridge or a
reflash. When the session in focus isn't the one that is waiting (you pinned another), Blip acts out
the longest wait next to the Now card (`wait-elsewhere.png`), and the lamp names the session.

**Finally!** (`finally-1.png` to `finally-4.png`) When you answer after two minutes or more, whatever
is left of Blip gives a start (0.4 s, and in the skull a light goes on). Then it jumps, both hands up,
while bits of the wait rain down: dust, threads of web, bones. The strip says `finally!`, then which
session and `after 41m`; the LED flashes green and fades. It takes 3.2 s, then the card of what Claude
does now slides in. An answer within two minutes passes without any of this. If another session is
still waiting and comes into focus, its question cuts the party short: the next question matters more.

The menu bar icon has room for less: [02-bridge.md](02-bridge.md#run-it).

### Just finished: the Summary card

`summary.png`, `summary-error.png`

For a minute after a turn ends, the card stays and says how it went: a check mark and `Done` with the
turn's length, `14 tools, 3 files`, your prompt, and the finished todo bar. A turn that failed shows a
cross, `Error`, and a small frown. Then the card leaves and the face grows back. Without this, the
celebration is over in 3.5 s and you can't tell what just finished if you looked up late.

## Sessions: everyone at a glance

`sessions.png`, `sessions-ask.png`

```
 3 sessions                                                    22:23
 ▐■ website                                              Edit  2:35▌   ← in focus: inverted row
  □ api                                                  idle   12m
  ■ docs                                                 Read  0:32
```

Four rows of 12 px. Each row: the same pip as in the strip, the name in bold, what it is doing (the
verb, `needs you` or `idle`), and a time (running time, or how long it has been idle). The focus
session's row is inverted, a rounded bar. More than four sessions take turns, a page every 4 s. With
no sessions, the sleeping face.

This is the screen to leave on if you run many sessions and care more about the overview than about
any one of them.

## Clock

`clock.png`, `clock-quiet.png`, `clock-peek.png`

The date in the strip, pips on the right (Claude's presence, even here), 32 px digits, and a line
along the bottom that grows through the minute. The digits shift a pixel or two every minute to spare
the OLED.

**The peek.** A clock is a little dead for something with a face. So every few minutes (2.5 to 7,
at random, and only while Claude is quiet) the time slides up, the buddy rises from the bottom edge,
looks around for three seconds, and sinks again. It is the one thing on the device that tells you
nothing at all.
**Try the faces** has no button for it, but `POST /api/simulate {"state":"peek"}` plays it on demand.

## Today

`today.png`, `today-waited.png`

Four numbers (prompts, tool calls, time Claude spent working, time Claude spent waiting for you) over
a 24-bar chart of tool calls per hour, scaled to the busiest hour. What counts as waiting is in
[02-bridge.md](02-bridge.md#the-waiting-meter); with a bridge too old to say, there are three. The current hour has a mark under it, and its tip blinks while
Claude is working: the day, still being written. Numbers reset at midnight; the bridge keeps them
across restarts.

## Usage: what is left, and the week

![The usage page: the real panel, and the awkward states from the simulator](img/usage.png)

*Top row: the real panel; the lamp over it; a plan whose session limit is the tighter one. Middle:
nearly out; figures nine hours old; a limit that has reset. Bottom: a full plan after a quiet week;
no plan figures at all; no bridge data yet. The first two are from the real panel,
the rest from the simulator (`tools/screens.py out usage` draws them all).*

The page answers two questions: **how much of my plan is left**, and **what did this week look
like**. They come from different places and are different kinds of fact, so they get one column
each and are never mixed.

```
 0                                  68   73                          127
 ┌──────────────────────────────────┬────────────────────────────────┐
 │ usage                            │                    as of 21:56 │  yellow: title, age of the figures
 ├──────────────────────────────────┼────────────────────────────────┤
 │ 88%                              │ output tokens                  │  18 px bold │ 4x6
 │                                  │                          █     │
 │ left this week                   │                      ▒   █     │  4x6
 │ ██████████████████████████╫▭▭▭▭  │  .   ▒   ▒   ▒   ▒   ▒   █     │  gauge 68 × 5 with the pace notch │ 7 bars
 │ Fable 96%                        │  S   S   M   T   W   T  [F]    │  the next limit │ weekdays, today inverted
 │ resets Fri 03:00                 │                    today 4.1M  │  reset │ today in words
 └──────────────────────────────────┴────────────────────────────────┘
   left column, x 0–67                 right column, x 73–127
```

### Left: the plan

- **The big number is what is left**, not what is used: "how much do I have left?" is the question
  you look up for, and a gauge that empties reads like a fuel gauge without a legend. `88%` is 18 px
  tall, the only large thing on the page.
- **Which limit.** A plan has several limits at once (the week, the five-hour session, a week for one
  model, and whatever comes next). The page leads with the one that is in force and closest to
  running out, and says which in the caption: `left this week`, `left this session`,
  `left: Fable week`. The next one gets a small line (`Fable 96%`), and `+1` if there are more. The
  popover and the control panel show all of them.
- **The gauge** is that number as a bar, full on the left. The **notch** through it marks where you
  would be if you spent the limit evenly until it resets: fuel to the right of the notch is fuel in
  hand, and a fill that ends left of the notch means you are spending faster than the window
  allows. It is the difference between "38% left" being fine (the session ends in twenty minutes)
  and being a problem (it started half an hour ago).
- **`resets Fri 03:00`**, or `resets in 3h 20m` inside the last day, or `resets in 42m`.
- **The age of the figures** sits in the strip: `as of 21:56`. These numbers are a copy that Claude
  Code keeps. The bridge asks it to refresh them every 10 minutes while it works, and every hour
  otherwise (see [02-bridge.md](02-bridge.md#how-fresh-the-figures-are)), so the page always says
  how old they are.

States:

| State | What changes | Picture |
|---|---|---|
| nearly out (10% or less left, or Claude Code itself flags the limit) | the gauge's last drops blink, once a second | `usage-low.png`, `usage-low-blink.png` |
| figures older than two hours | the strip says `9h ago` instead of a time, and the gauge is hatched instead of solid: this may have moved | `usage-stale.png` |
| the reset time has passed and no new figures have come | `--` and `has reset`, with an empty gauge. The old percentage would be wrong, and zero used would be a guess | `usage-reset.png` |
| no figures at all | `no plan data` and one sentence why; the week still shows | `usage-no-plan.png` |
| nothing from the bridge yet | `waiting...` and nothing else | `usage-waiting.png` |
| bridge gone | `offline` in the strip; the last figures stay | |
| someone needs you | the lamp takes the strip, as everywhere | `usage-needs-you.png` |

### Right: the week

Seven bars, one per day, the oldest on the left and today on the right, scaled to the busiest of
the seven. Under them the weekday letters with today's inverted, and today's figure in words:
`today 4.1M`.

**What a bar measures: output tokens**, which is what Claude wrote that day: its answers, its
thinking and its tool calls, in every session on this computer, subagents included, each API message
counted once. The header says so (`output tokens`), because a bar chart with no unit is decoration.

Why output tokens and not "all tokens": Claude Code re-reads the conversation from its cache on
every step, so cache reads outnumber everything else by two orders of magnitude (on one busy day,
about 1,000 million tokens read from cache against 4 million written by Claude). A bar of total
tokens would measure how long your conversations are, not how much work was done, and one long
session would flatten the rest of the week. Output tokens follow the work. The other three counts
are kept and shown in the popover and the control panel, apart.

What the bars are **not**: they are not the plan percentage. Anthropic does not publish how tokens
of different kinds and models turn into plan usage, so the two columns stay separate facts and the
page does not pretend to convert one into the other. It also shows no money: on a subscription a
dollar figure would be invented.

Two details tie the columns together without mixing them:

- **Solid bars are days in the plan's current week; hatched bars are days before its last reset.**
  So the solid bars are what the big number is made of, and the hatched ones are history. (The
  weekly limit resets on its own schedule, Friday 03:00 in this example, not on Monday.) If the reset time is
  unknown, all bars are solid.
- A day with nothing has a small dash on the baseline instead of a bar, so "nothing" can be told
  from "one pixel".

While Claude is working, the tip of today's bar blinks, as the current hour does on the Today
page. The bar itself moves about once a minute, when the bridge has read the new lines.

### Why it is not in Auto

Auto has one rule: Claude's screen while Claude is busy, the clock otherwise. Usage is a figure you
look up, not an event. So it is a mode you pick, like Today, and it stays where you left it. What
does deserve an interruption is running out, and the right place for that would be the lamp. That
isn't built yet: the figures are now at most about 10 minutes old while Claude Code works (see
[02-bridge.md](02-bridge.md#how-fresh-the-figures-are)), which may be fresh enough for it.

## Timer

`timer.png`, `timer-up.png`

A countdown you start from the menu bar or the control panel (5, 15, 25, 50 minutes, or in the
panel any number up to 180): its label in the strip,
big digits, and a bar along the bottom that runs down. At zero the buddy celebrates (`time's up!`,
happy face, green LED) for 8 s, then goes back to whatever it showed before. Claude can still
interrupt: the lamp takes the strip. The bridge owns the clock, so the countdown survives the buddy
being replugged, and the bridge being restarted.

Why a timer on a Claude gadget: the natural use of this thing is "start Claude on something, do 25
minutes of your own work, look up when either is done".

## Message, and Auto

**Message**: your title in the strip, your text in the blue area, scrolling if long. It is the one
screen the lamp leaves alone, since you put it there on purpose. `message.png`

**Auto** (the default) is not a screen but a rule: the Claude screen while anything is working or
waiting, and for a minute after; the clock otherwise.

## Session focus

The buddy details one session at a time. Which one is decided by the bridge, in one of two ways.

(The same choice decides which session the menu bar popover and the control panel detail, so it
works without a buddy too; there the lists are simply titled *Sessions*. See
[02-bridge.md](02-bridge.md#with-or-without-the-buddy).)

**Follow** (the default) goes where you would look yourself:

1. a session that **needs you** (the most recent one, if several);
2. else the session you **last sent a prompt to**, while it works;
3. and for 20 s after its turn ends, so you can read the summary;
4. else the session that most recently started working;
5. else it stays where it was.

Rule 2 is what keeps it calm. Three busy sessions call tools all the time; if the focus chased the
latest tool call, the screen would be unreadable. The focus moves when *you* do something (send a
prompt), or when a session needs you.

**Pin**: pick a session and the buddy stays on it, whatever the others do. The strip shows the pin.
Other sessions still reach you in the two ways that matter: their pips, and the lamp, which names
them (`ask-elsewhere.png`: pinned on `website`, while `api` asks).

Where to choose:

- **Menu bar popover**: the list under "On the Buddy". Click a session to pin it, click it again (or
  **Follow**) to let go. The focus session is the highlighted row, with a pin or a follow mark.
- **Right-click menu**: "Session on the Buddy", with a check mark on the current choice.
- **Control panel**: the "Session on the buddy" cards.
- **Anything else**: `POST /api/focus` with `{"session":"<id>"}`, `{"session":null}` or
  `{"cycle":1}` (steps through follow → each session → follow; made for a hotkey or a future button).

The choice is kept in the bridge's `state.json`, so it survives restarts. When the pinned session
ends, the buddy goes back to following. If the bridge restarts while a pinned session is quiet, the
pin waits for it to report again (up to three hours) rather than being dropped.

## Motion

Everything moves for a reason, at about 30 frames a second:

| Motion | Means |
|---|---|
| Face shrinks, card slides in from the right (0.35 s) | there is something to read now |
| Session name slides up in the strip | the focus moved to another session |
| Small face glances right | the action just changed |
| Pips beat | that session is working |
| Dashes march | it is waiting for you |
| Strip alternates solid yellow | someone needs you |
| A watch, drumming fingers, a sigh, a spider, bones that drum | it has been waiting for you, and for how long |
| Blip jumps with both hands up (3.2 s) | you answered, after a long wait |
| Text rests, then scrolls | there is more than fits |
| The gauge's last drops blink (usage) | 10% or less of the plan is left |
| The tip of today's bar blinks (today, usage) | Claude is working: the day is still being written |

Nothing else moves, so motion keeps its meaning.

## Privacy

File names, commands and your prompt text appear on the buddy and in the Mac app; they never leave
the machine. If you'd rather not have prompts on a screen that faces the room, turn off **Show Prompt
Text** (gear menu in the popover, or the checkbox in the control panel): the bridge then stops sending
prompt text to the buddy and hides it in the app and the panel. File names and commands still show.

## Left out, on purpose

- **A carousel that rotates through screens by itself.** A glanceable display should be where you
  left it. Auto mode changes screens only when the situation changes.
- **Cost in dollars, or a plan percentage of its own.** Hooks don't carry token counts; the usage
  page takes them from two places that do: Claude Code's own copy of the plan figures, and the
  token counts in its transcripts. What is left out is anything that would have to be invented: a
  price (a subscription has none per token), and a "live" plan percentage worked out from tokens
  (the formula isn't public). The page shows the real figure with its age instead.
- **Usage in Auto, or a usage alarm.** See [Usage](#why-it-is-not-in-auto).
- **Tiny per-session faces in a grid.** Faces under about 20 px wide stop reading as faces on this
  panel; pips say the same thing in 5 px.
- **Showing Claude's reply text.** The panel holds 60 characters comfortably. A summary of what
  happened (tools, files, time) fits; prose doesn't.

## Working on the screens

The firmware can be compiled for the Mac: `firmware/sim` has stand-ins for `Arduino.h`, `Wire.h`
and the U8g2 class, wrapped around the real U8g2 drawing code and the real `buddy.ino`, with a clock
you can step. So a screen can be designed without flashing.

```bash
make screens                 # every scene in tools/screens.py -> build/sim/screens/*.png + sheet.png
tools/screens.py out now ask # into out/, only the scenes whose names start with "now" or "ask"
tools/patience.py            # Blip kept waiting: a GIF of each stage and of "finally!" -> build/fun/ (needs ffmpeg)
tools/shot.py out.png        # a screenshot of the buddy through the bridge's mirror (the virtual one if none is plugged in)
tools/shot.py f-%d.png --at 0.5 1.0 1.5    # several moments
tools/sheet.py all.png a.png b.png --cols 3  # join pictures into a contact sheet
```

`tools/screens.py` feeds the simulator the same JSON lines the bridge sends, so a scene is a few
lines: a heartbeat, a wait, a snapshot. The scene names are the picture names used on this page.
The simulator also covers states that are awkward to stage on a desk: a failed turn
(`summary-error`), six sessions (`now-crowded`), an old bridge (`legacy`), a plan that is nearly out
or has just reset (`usage-low`, `usage-reset`). `tools/screens.py out usage` draws every usage
state. The picture at the top of this page comes from the real panel, through the mirror
(`tools/shot.py`).

On the buddy itself, or in the popover, **Try the faces** has the stages too, so nobody has to wait
two hours for a skeleton: the second row of buttons in the control panel, the menu bar app's
**Try the Faces** menu, or [`POST /api/simulate`](02-bridge.md#wire-protocol-bridge--buddy).

The buddy also reports its own frame timing: `GET /api/device` returns the frames drawn, the worst
gap between two frames and the average time to draw one since the last call. On the real board that
is about 29 frames a second, with a worst gap of 37–45 ms, mirror on or off.
