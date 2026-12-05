# The case: design notes

**Building one?** Printing, the fit test and assembly are in [hardware.md](hardware.md)
([step 3](hardware.md#step-3-print-the-case), [step 4](hardware.md#step-4-assemble)). This page is the
design: what each part does, how the snaps work, what the model checks, and every parameter.

A small robot head that sits on the top edge of your monitor. Two fingers hook over the front bezel and
a springy arm presses against the back of the monitor. The screen is its face, and the USB-C cable leaves
through the floor behind the monitor, where you can't see it. The Nano's LEDs face the back wall,
so they stay hidden.

It goes together **without screws or tape**, and without glue unless the printed ears turn out
loose:

- the **Nano** drops into four corner seats in the back cover and clicks in, with the jumpers already on;
- the **display** is held by a small frame that snaps over it;
- the **two shells** click together and open again with a screwdriver;
- the **clip** slides into a dovetail under the head, clicks, and is locked in when the case is closed.

The seam between the two shells sits just behind the ears (`split_y = 36`). The back part is a
shallow cover, so the Nano sits almost level with its rim and is easy to reach.

![assembly](img/case/assembly.png)

## Files

The printable files are committed in [`case/print/`](../case/print/), so you can print without
OpenSCAD. `make case` rebuilds everything from [`case/buddy_case.scad`](../case/buddy_case.scad):
`case/render.sh` renders the pictures and STLs into `build/case/`, `case/bambu_project.py` packs the
STLs into the two Bambu Studio projects, and `case/export.sh` copies the projects and the STLs into
`case/print/` (and refreshes the pictures in `docs/img/case/`). A build made with `-D` overrides stays
in `build/case/`, so `case/print/` always matches the `.scad` file as it is.

| File | What |
|---|---|
| **`claude_buddy.3mf`** | **Bambu Studio project: the head** (two plates, settings ready) |
| **`claude_buddy_fit_test.3mf`** | **Bambu Studio project: the fit test** (four small plates) |
| `buddy_front.stl` | front shell: face, display seats, clip slot |
| `buddy_back.stl` | back cover: Nano mount, USB slot, latches |
| `buddy_frame.stl` | display frame |
| `buddy_clip.stl` | monitor clip with its dovetail tongue |
| `buddy_accents.stl` | 2 ears + antenna |
| `fit_nano.stl`, `fit_display.stl`, `fit_seam_front.stl`, `fit_seam_back.stl`, `fit_clip_slot.stl` | fit-test coupons |

Only in `build/case/` (pictures; the ones these docs show are copied to `docs/img/case/`):

| File | What |
|---|---|
| `assembly.png`, `front.png` | how it looks on the monitor |
| `exploded.png` | how the parts go together |
| `side.png` | cut through the middle: display at the front, Nano upright at the back, USB-C going down |
| `section_nano.png` | cut through the Nano mount: seats, bar, keeper fin |
| `section_latch.png` | cut through a shell latch, seen from above: the bump in its groove, the floor tab |
| `section_display.png` | cut through the display frame, seen from above: the barbs under the catch ribs |
| `section_clip.png` | two slices across the clip's slot, seen from behind: the dovetail (top), the spring band with its bump (bottom) |
| `section_detent.png` | slice along the clip's slot, seen from the side: the bump behind the step in the tongue, the floor tab behind it |
| `inside_back.png`, `inside_front.png` | the back cover with the Nano in place; the front shell with the display and frame |
| `fit_test.png` | the fit-test coupons |

## Printing, fit test, assembly

These are build steps, so they're in [hardware.md](hardware.md):
[print settings and orientation](hardware.md#step-3-print-the-case),
[the fit test](hardware.md#print-the-fit-test-first) (what to check on each coupon, and which
parameter to change if it's off) and [assembly](hardware.md#step-4-assemble) (the order, and how
to open it again).

Two notes for changing the model:

- Both shells print with y vertical, so every y in the model is a layer height. The surfaces that set
  a fit (seats, bar, catch ribs, seam) are placed on the 0.2 mm layer grid; another layer height moves
  them by up to half a layer.
- `case/bambu_project.py` builds the projects with Bambu Studio's command line: the stock "0.20mm
  Standard @BBL A1" process with 3 walls and 15% infill (shown as modified), 4 walls on the clip, and
  the Textured PEI plate on all plates. Bambu Studio slices every plate with **no supports** and no
  warnings about floating or unsupported regions.

## How the four mechanisms work

All four flex **along** the printed layers, never across them. A hook that bends across its layers is
what breaks in PLA.

### Nano mount (back cover)

![Nano mount](img/case/section_nano.png)

- **Four seats** under the corner mounting holes. Those corners are the only places on the component
  side that are free of solder joints, LEDs and the radio module. The holes themselves aren't used:
  they're 1.65 mm across, and a 1.3 mm printed pin snaps off. The board is located by its outline instead:
  0.2 mm clearance on each side and at the antenna end, 0.15 mm at the USB end.
- **End stops** under the USB end (part of the floor) and above the antenna end (tied into the roof)
  take the push and pull of the USB plug. Nothing flexes when you plug the cable in.
- **Bar**: a fixed bridge across the pin side of the USB end, overlapping the board by 1.8 mm. Its
  entry edge is chamfered, so the board goes under it at any tilt up to 14°.
- **Two detent fingers** at the antenna end: 0.85 mm posts with a 0.25 mm nub each. They flex 0.25 mm
  (0.6% strain) and only hold the board while the case is open.
- **Keeper fin**: a rib that hangs from the front shell's roof. With the case closed it ends 0.4 mm in
  front of the board's antenna end, between the pin rows, so the board can't swing out. This is the
  positive lock; it has no moving parts.
- **Room**: 5.6 mm behind the board for the USB plug's body, 10 mm pins plus 14 mm jumper housings
  in front, and a floor slot of 13.5 × 8.2 mm for the plug.

### Shell latches

![latch](img/case/section_latch.png)

- The back cover has a 1.2 mm **lip** that slides 4.4 mm into the front shell (0.25 mm clearance), and
  a **floor tab** (32 × 16 × 4 mm) that fills a notch in the front shell's floor. The tab lines the
  shells up and closes the end of the clip's dovetail slot.
- Three **spring bands** are cut into the lip: left, right and top. Each is a bridge 22 mm long
  (20 mm on top), 1.0 mm thick and 2.4 mm high, free underneath, with a bump in the middle. The bump
  hooks 0.4 mm into a groove in the front shell's wall.
- Closing bends each band 0.4 mm: 1.0% strain (1.2% on top), about 4 to 6 N per band. The push to
  close is about 15 N, the pull to open about 27 N (estimates for PLA, E = 3 GPa, friction 0.3).
- The bumps are ramped at 30° going in and 45° coming out, so the case opens without breaking
  anything. The grooves sit 0.15 mm early, which keeps the seam pulled shut.
- Two **screwdriver notches** (4 × 1.6 × 1.2 mm) at the seam on the underside, one on each side of the
  floor tab.

### Display frame

![display frame](img/case/section_display.png)

- The display PCB rests on **four seats** around its mounting holes, 2.0 mm behind the face. The glass
  is 1.72 mm thick, so it floats 0.28 mm behind the window and nothing presses on it. Four 2.1 mm
  **pins** (holes are 2.5 mm) center it.
- The **frame** is a flat U, 2.4 mm thick, that surrounds the PCB (0.4 mm clearance) and touches it
  only on the four hole pads. It's open at the top, where the header is, and its bottom bar runs 1 mm
  below the PCB, clear of the flex cable.
- Four **spring arms** (1.2 mm thick, 10 mm long) carry barbs that snap 0.8 mm under two **catch
  ribs** on the side walls. Snapping in bends each arm 0.6 mm: 1.0% strain, about 1.8 N per arm.
- The barbs and ribs meet at 45°, with 0.2 mm of preload, so the frame takes up small differences in
  PCB thickness and pulls off again by hand (about 13 N).

### Clip joint

![clip dovetail](img/case/section_clip.png)

![clip detent](img/case/section_detent.png)

- **Dovetail.** The clip's tongue is as wide as the clip: 30 mm at the top, 2 mm high, 17 mm long.
  Both flanks lean in at 45° over the lower 1.2 mm; the top 0.8 mm is straight. The slot in the front
  shell's floor has the same shape with 0.25 mm clearance per side (`tongue_c`), and a roof over it.
  The tongue goes in from the back, through the floor tab's notch, and stops against the front end of
  the slot.
- **Why this prints without support.** The clip prints on its side so that its arm bends along the
  layers. On a tongue narrower than the clip, the flank that faces the bed would start in mid-air. On
  this one it starts on the bed: the straight 0.8 mm of the flank is its first layer, and the 45° part
  grows from it like any other overhang. The upper flank just tapers off.
- **Click.** Behind the slot's roof, a **spring band** bridges the slot from side to side: 30.5 mm
  long, 1.4 mm thick, 2.4 mm high, free all round. A bump in its middle reaches 0.45 mm below the top
  of the tongue. The tongue slides 3 mm into the slot before it meets the bump, lifts it on a 30° ramp,
  and the bump rides along the tongue until it drops behind a step near the tongue's back end.
- Lifting the band 0.45 mm strains it 0.8% and takes about 5 N. With friction that makes about 7 N to
  push the clip home and about 11 N to pull it back out over the bump's 45° side (estimates for PLA,
  E = 3 GPa, friction 0.3).
- The step sits 0.2 mm early: the bump pushes the tongue against the front end of the slot, so the
  clip has no play front to back. At rest the band is lifted by 0.1 mm at most.
- **Lock.** With the case closed, the floor tab stands 0.2 mm behind the tongue. The bump only lets go
  after 0.35 mm of travel, so the clip stays clicked in and can't come out until you open the case.

### Checked in the model

`case/check.sh` intersects the printed parts with solid models of the Nano (board, headers, 10 mm
pins, parts, USB plug, four jumper housings) and the display (PCB, glass, flex cable, header, jumpers):

- everything in place: no overlap anywhere;
- the Nano on its way in, jumpers on, at eight positions from 14° tilt down to seated: no contact
  except the two detent nubs in the last degree;
- the Nano pushed 0.12 mm in every direction: no contact;
- the cover closing from 16 mm open, with the Nano and display inside: no contact except the three
  latch bumps;
- the frame going on from 30 mm away: no contact except its four barbs;
- the clip sliding in from 17 mm out: no contact except the detent bump, which rides on the tongue from
  about 13 mm out and drops behind the step at the end; without the bump, no contact at all;
- the clip pushed 0.2 mm sideways or 0.2 mm away from the head: no contact.

## Adjusting it

All dimensions are parameters at the top of [case/buddy_case.scad](../case/buddy_case.scad). Edit
them there, or try values without editing:

```bash
case/render.sh -D monitor_t=22 -D lip_drop=8   # any parameter, applied to every image and STL
python3 case/bambu_project.py                  # then rebuild the Bambu Studio projects
case/check.sh -D monitor_t=22                  # optional: rerun the collision checks
```

With overrides, the results stay in `build/case/`; print from there. To make a value the new default,
edit it in the `.scad` file and run `make case`, which also refreshes `case/print/`. Or open the file
in OpenSCAD for a live preview and sliders (Window → Customizer).

| Parameter | Default | What |
|---|---|---|
| `monitor_t` | 18 | **MEASURE**: thickness of the monitor's top edge, front to back, where the clip sits. Changing it means reprinting the clip |
| `lip_drop` | 6 | how far the fingers hang down over the front bezel (keep it within the bezel) |
| `arm_drop` | 38 | how far the back arm reaches down |
| `grip` | 1.0 | how far the arm tip leans in (more = tighter clamp) |
| `nano_l`, `nano_w` | 43.18, 17.78 | **MEASURE**: the Nano's PCB length (without the USB connector) and width |
| `nano_t` | 1.6 | **MEASURE**: the Nano's PCB thickness |
| `usb_w`, `usb_h` | 13.5, 8.5 | **MEASURE**: floor slot for the USB-C plug's plastic body (fits bodies up to about 13 × 7.5 mm) |
| `pin_len` | 10 | header pin length below the Nano (only used by the collision checks) |
| `glass_t` | 1.72 | **MEASURE**: display glass front to PCB front |
| `pcb_t` | 1.0 | **MEASURE**: display PCB thickness |
| `va_dz` | 1.93 | **MEASURE**: how far the lit area's center sits above the PCB's center |
| `latch_e` | 0.4 | how far the shell latches hook in (0.3 softer, 0.5 stronger) |
| `band_t` | 1.0 | spring band thickness |
| `frame_arm` | 1.2 | thickness of the display frame's spring arms |
| `detent` | true | the Nano's two detent fingers |
| `tongue_c` | 0.25 | clearance around the clip's tongue in its slot (0.3 looser, 0.2 tighter); changes the front shell only |
| `clip_e` | 0.45 | how far the clip's detent bump drops behind the tongue's step (0.35 softer, 0.55 stronger) |
| `clip_band_t` | 1.4 | thickness of the clip detent's spring band |
| `clip_detent` | true | the clip's click (false: a plain roof over the slot; the floor tab alone keeps the clip in) |
| `tol` | 0.25 | clearance of the other sliding fits (cover lip, floor tab) |
| `ant_h`, `ear_d` | 7, 17 | the antenna and ear sizes |
| `grille` | true | the three "mouth" slots under the screen |

The scripts need a recent OpenSCAD development snapshot (they use the Manifold backend). On macOS that's
`brew install --cask openscad@snapshot`; the stable cask is blocked by Gatekeeper. `render.sh` finds
`openscad` on the PATH. The display parameters are the Midas module's; for a generic 0.96" module see
[hardware.md, display alternatives](hardware.md#display-alternatives).

## Background: what the first draft got wrong

The first printed version of the case had these problems. They explain some of the choices above.

| Problem | Cause | Now |
|---|---|---|
| The Nano couldn't go into its slot | The slot was a closed pocket that the board had to slide **up** into by 4 mm, but the floor was only 1 mm below the board. The pocket also left no room for the radio module, which sits on the end it gripped, or for the header strips. | Open seats under the four corners. The board goes in **from the front**, tilted, and swings down: nothing has to slide lengthwise. |
| Nothing held the two shells together | The seam was a plain lip, in the middle of the head | Three snap latches in the lip, plus a floor tab; the seam moved to just behind the ears |
| Nothing held the display on its pins | Plain pins, meant for glue | A snap-on frame; the pins only locate the display |
| The clip slid back out of its slot, and only one side of its tongue was slanted | Nothing closed the slot behind the tongue. The tongue was a narrow half dovetail: the clip prints on its side, and there the lower flank of a narrow full dovetail would start in mid-air. | The tongue is as wide as the clip, so **both flanks are slanted** and the lower one starts on the print bed. It **clicks** behind a spring band when it's home, and the cover's floor tab closes the slot behind it. |
| The window sat 1.9 mm too low on the glass | The visible area isn't centered on the PCB: per the datasheet it's 1.93 mm closer to the header | The display sits 1.93 mm lower behind the same window (`va_dz`) |
