# Build your own Blip

This page takes you from a shopping list to a working buddy on your monitor. You need no soldering
and no screws, and glue only if the printed ears turn out loose.

The software (the bridge, the macOS menu bar app and the Claude Code hooks) works without any
hardware and is set up separately, with [INSTALL.md](../INSTALL.md). You only need it in
[step 5](#step-5-connect-it-to-your-computer).

- [What you'll build](#what-youll-build)
- [Parts list](#parts-list)
- [Display alternatives](#display-alternatives)
- [Tools](#tools)
- [Step 1: wire it](#step-1-wire-it)
- [Step 2: flash the firmware](#step-2-flash-the-firmware)
- [Step 3: print the case](#step-3-print-the-case)
- [Step 4: assemble](#step-4-assemble)
- [Step 5: connect it to your computer](#step-5-connect-it-to-your-computer)
- [Troubleshooting](#troubleshooting)

## What you'll build

![The buddy clipped on the top edge of a monitor, its screen asking a question](media/robot.webp)

The buddy is a small robot head that sits on the top edge of your monitor. Its face is a 0.96" OLED,
128 × 64 pixels. The top 16 rows are yellow and the rest are blue. An Arduino Nano ESP32 drives the
screen over four jumper wires. The head has six printed parts: front shell, back cover, display
frame, clip, two ears and an antenna. They snap together. The clip hooks over the monitor's front
bezel, and a springy arm presses on the back. One USB-C cable powers the buddy and carries its data.
The cable leaves through the floor of the head, behind the monitor.

![The clip on a monitor, seen through it: the fingers on the front bezel, the arm on the back](img/case/assembly.png)

The parts cost about €50 (US$45). Printing takes about 3 hours, and most of that runs unattended.

## Parts list

| Part | Exact model | Qty | Why this one | Approx. price | Where to buy |
|---|---|---|---|---|---|
| Microcontroller | Arduino **Nano ESP32 with headers**, SKU **ABX00083** | 1 | ESP32-S3 with native USB-C and 3.3 V logic. The case's mount is shaped around this board. Its header pins are already soldered, so the jumpers push straight on. | US$19.30, €21.60 | [Arduino Store](https://store.arduino.cc/products/nano-esp32-with-headers), [DigiKey](https://www.digikey.com/en/products/detail/arduino/ABX00083/21219775), [Farnell CPC](https://cpc.farnell.com/arduino/abx00083/arduino-nano-esp32-with-headers/dp/SC20187) |
| Display | Midas **MDOB128064WV-YBI**: 0.96" OLED, 128 × 64, SSD1306 controller, I²C, yellow/blue | 1 | The case is measured to its [datasheet](https://www.farnell.com/datasheets/3147962.pdf). It has 4 pins on a 2.54 mm pitch and runs on 2.8 to 5.2 V. | about €14 or £11, + VAT | [Farnell](https://de.farnell.com/en-DE/midas/mdob128064wv-ybi/graphic-oled-cob-128-x-64pixel/dp/3565084) (order code 3565084), [CPC](https://cpc.farnell.com/midas-displays/mdob128064wv-ybi/graphic-oled-cob-128-x-64pixel/dp/SC20891), [RS](https://uk.rs-online.com/web/p/oled-displays/2543586) (254-3586) |
| Jumper wires | Female to female, 2.54 mm ("Dupont"), 10 to 15 cm | 4 | Both boards have pins, so female ends push on. Short wires are easier to tuck into the head. | US$3.95 for 40 | [Adafruit 266](https://www.adafruit.com/product/266) (150 mm), [Elecrow](https://www.elecrow.com/20mm-to-254mm-dualfemale-jumper-wire-200mm-40pcs-pack-p-601.html) (200 mm, US$1.40 for 40), or any "Dupont F-F" pack on Amazon or AliExpress |
| USB cable | USB-C on one end, your computer's port (USB-C or USB-A) on the other, 1 to 2 m long, **data** cable | 1 | Power and data. Some cables only charge. The plug body must be no bigger than 13 × 7.5 mm to fit the slot in the head's floor. | about US$5 | maybe one in a drawer; for example [Adafruit 4474](https://www.adafruit.com/product/4474) (USB-A to C, 1 m) |
| Filament, dark | PLA, 1.75 mm | 47 g | front shell, back cover, display frame (31 g) and the fit-test coupons (16 g) | about US$1 of a US$20 to 23 spool (1 kg) | [Bambu Lab PLA Basic](https://us.store.bambulab.com/products/pla-basic-filament), or any PLA |
| Filament, orange | PLA, 1.75 mm (PETG for the clip if you have it) | 10 g | clip, ears and antenna | about US$0.25 | same |

Prices were checked on 5 December 2026 for single units, before shipping. They are approximate. The
Arduino Store's euro price includes VAT; the DigiKey, Farnell and RS prices don't. On a small order
from a distributor, shipping can cost more than the parts, so check before you order.

**Total: about €50 or US$45.** If you already have a USB-C data cable and some PLA, it's about €42
or US$39.

The filament weights are Bambu Studio's estimates for the two projects in
[step 3](#step-3-print-the-case).

### With or without headers?

Arduino sells the Nano ESP32 in two versions:

- **ABX00083, "Nano ESP32 with headers"**
  ([Arduino Store](https://store.arduino.cc/products/nano-esp32-with-headers),
  [DigiKey](https://www.digikey.com/en/products/detail/arduino/ABX00083/21219775)). The two 15-pin
  header strips are already soldered on. **Buy this one.**
- **ABX00092, without headers**
  ([DigiKey](https://www.digikey.com/en/products/detail/arduino/ABX00092/21219771) lists it as "NO
  HEADERS", US$18.30). It's a bare board. For the buddy you'd have to solder header strips on
  yourself, pins on the side without the components, like the ABX00083. It saves you US$1.

The display's datasheet drawing shows its 4-pin header as part of the module. If yours arrives with
four empty holes, you need to solder a 4-pin 2.54 mm header in. The pins go on the back, the side
without the glass.

## Display alternatives

The cheap 0.96" I²C OLED modules sold on Amazon and AliExpress have a blue PCB and 4 pins. Most use
the same SSD1306 controller, so the firmware drives them unchanged. **They won't fit the case as
printed, though.** Their mounting holes are in other places. Three numbers in the model fix that.

The only full drawing of a generic module we found is LCDWiki's
[MC096GX](https://lcdwiki.com/0.96inch_OLED_Module_MC096GX)
([drawing](https://www.lcdwiki.com/res/MC096GX/MC096GX-size-EN.jpg)). This is how it compares:

| | Midas MDOB128064WV-YBI ([datasheet](https://www.farnell.com/datasheets/3147962.pdf)) | Generic, LCDWiki MC096GX | Parameter in [`case/buddy_case.scad`](../case/buddy_case.scad) |
|---|---|---|---|
| PCB, width × height | 27.3 × 27.3 mm | 27.3 × 27.8 mm (0.5 mm more at the bottom) | `pcb_w` (width) |
| Mounting holes | Ø2.5 mm | Ø2.0 mm | `hole_d` |
| Hole spacing, along the header × top to bottom | 20.7 × 23.2 mm | about 23.3 × 24.3 mm (worked out from the edge distances) | `hole_dx`, `hole_dz` |
| Glass | 26.7 × 19.26 mm, centred on the PCB | 26.70 × 19.27 mm, centred on the PCB | (drawn only) |
| Lit area, centre above the centre of the four holes | 1.93 mm | about 1.85 mm | `va_dz` |
| Header | 4 pins, centred, 1.65 mm from the top edge | 4 pins, centred, about 1.5 mm from the top edge | (fits as is) |
| Pin order, seen from the front | VCC, GND, SCL, SDA | VCC, GND, SCL, SDA, or GND, VCC, SCL, SDA (see below) | (wiring) |
| PCB thickness; glass front to PCB front | 1.0 mm; 1.72 mm | not given | `pcb_t`; `glass_t` |

What this means:

- **Fits as is:** the width, the glass, the lit area (0.08 mm off, which the window easily covers),
  the header and the notch for the flex cable.
- **Doesn't fit:** the mounting holes. The case centres the display on four Ø2.1 mm printed pins at
  the Midas hole positions. On the generic board, the holes are 2.6 mm further apart side to side and
  1.1 mm top to bottom, and they're too small for those pins.
- **Slightly different:** the generic board is 0.5 mm taller at the bottom edge. The display frame's
  bottom bar still clears it by 0.5 mm.
- **Unknown:** the thickness. Measure `pcb_t` and `glass_t` on your module.
- **Other boards are different shapes altogether.** For example,
  [Adafruit's 0.96" OLED](https://www.adafruit.com/products/326) is 29.2 × 26.7 mm, and
  [DFRobot's](https://wiki.dfrobot.com/dfr0650/) and
  [Soldered's](https://docs.soldered.com/ssd1306/hardware/) are 30 × 30 mm. Those need more than a
  parameter change.

To use a generic module:

1. Measure it with calipers. For the hole spacing, measure from the outer edge of one hole to the
   outer edge of the next, then subtract one hole diameter. `hole_dx` runs along the header edge,
   `hole_dz` from top to bottom.
2. Rebuild the case with your numbers. These are the LCDWiki values; put in your own:

   ```bash
   case/render.sh -D hole_dx=23.3 -D hole_dz=24.3 -D hole_d=2.0
   python3 case/bambu_project.py
   ```

   This needs OpenSCAD (see [tuning](#tuning-the-fit)). The results go to `build/case/`.
3. Print only plate "Fit 2 - display mount" of `build/case/blip_fit_test.3mf`, and try your
   display in it (see [fit test](#print-the-fit-test-first)).
4. When it fits, put the three values into `case/buddy_case.scad` and print the head.

With these three values, [`case/check.sh`](../case/check.sh) finds no collisions in the model, the
same as with the Midas numbers. That's a check of the model, not a print. Generic boards vary
between sellers, so measure yours.

### Pin order: check the labels

The Midas pins are **VCC, GND, SCL, SDA**, left to right with the header at the top, seen from the
front ([datasheet](https://www.farnell.com/datasheets/3147962.pdf), page 3). Generic modules come
both ways, VCC first or GND first; one
[Arduino forum thread](https://forum.arduino.cc/t/0-96-i2c-oled-power-inputs/561341) reports two
batches with the two orders. **Wire by the
labels printed on your board, not by position.** Swapping VCC and GND can destroy the module.

### The display's address: 0x3C or 0x3D

An SSD1306 module answers at I²C address 0x3C or 0x3D. A resistor on the back sets which one. It's
usually marked "IIC ADDRESS SELECT 0x78 / 0x7A", which are the same two addresses written as 8-bit
numbers ([LCDWiki](https://lcdwiki.com/0.96inch_OLED_Module_MC096GX)). The Midas module this case
was built around answers at 0x3C; its datasheet doesn't say.

The two firmwares handle the address differently:

- **The buddy firmware only talks to 0x3C.** `firmware/buddy/buddy.ino` uses U8g2's default address
  and doesn't scan the bus.
- **The hardware test scans for both.** `firmware/hw_test` uses whichever answers, and prints it on
  serial (see [01-wiring.md](01-wiring.md)).

If your module is at 0x3D, do one of these:

- Move the resistor on the back to the "0x78" position. This needs soldering.
- Or add one line to `setup()` in `firmware/buddy/buddy.ino`, just before `oled.begin();`:

  ```cpp
  oled.setI2CAddress(0x3D * 2);  // U8g2 wants the 8-bit form
  ```

### Controller and colours

- **Controller:** the firmware drives an **SSD1306**. If a listing says **SH1106** (a similar chip,
  more common on 1.3" modules), expect the picture to be shifted sideways with a stripe of noise at
  one edge. Fix it by changing the `U8G2_SSD1306_128X64_NONAME_F_HW_I2C` line near the top
  of `buddy.ino` to `U8G2_SH1106_128X64_NONAME_F_HW_I2C`
  ([U8g2 constructors](https://github.com/olikraus/u8g2/wiki/u8g2setupcpp)). We haven't tried a
  module with the newer SSD1315 controller.
- **Colours:** the firmware puts its title strip on the top 16 rows, which are yellow on this panel.
  A single-colour (white or blue) module works the same; the strip just isn't yellow. On a two-colour
  module, check that the listing says the yellow part is 16 rows.

## Tools

- A computer with a USB port, running macOS, Linux or Windows. The project is developed and tested on
  macOS; flashing from Linux and Windows is described below but untested. Blip itself doesn't support
  Windows (see [step 5](#step-5-connect-it-to-your-computer)).
- A 3D printer. Every part is 54 mm or smaller, so any bed is big enough. The ready-made projects are
  for a Bambu Lab A1 with a 0.4 mm nozzle; the STLs work in any slicer.
- A flat screwdriver or a coin, to open the head again.
- Optional: calipers, to measure your monitor (see [step 3](#before-you-print-measure-your-monitor)),
  or parts that don't fit.
- Optional: a craft knife, to scrape the first-layer rim off the clip's tongue if it's tight.

### Is any soldering needed?

**No**, if you buy the Nano ESP32 *with headers* (ABX00083) and a display with its 4 pins fitted.
You need a soldering iron only for these:

- the Nano without headers (ABX00092);
- a display that arrives without pins;
- moving a generic display's address resistor (see [above](#the-displays-address-0x3c-or-0x3d));
- the optional 1 µF capacitor across VCC and GND that Midas recommends
  ([datasheet](https://www.farnell.com/datasheets/3147962.pdf)). The buddy runs fine without it.

## Step 1: wire it

Unplug the USB cable first, then connect four wires:

| Display pin | Nano ESP32 pin | What it does |
|---|---|---|
| **1 VCC** | **3V3** | power. The module accepts 2.8 to 5.2 V; 3.3 V matches the Nano's logic levels |
| **2 GND** | **GND** | ground |
| **3 SCL** | **A5** | I²C clock |
| **4 SDA** | **A4** | I²C data |

```
   MDOB128064WV-YBI            Arduino Nano ESP32
  ┌──────────────┐            ┌──────────────────┐
  │ 1 VCC ───────┼────────────┼─ 3V3             │
  │ 2 GND ───────┼────────────┼─ GND             │
  │ 3 SCL ───────┼────────────┼─ A5              │
  │ 4 SDA ───────┼────────────┼─ A4              │
  └──────────────┘            └──────────────────┘
```

- **Check VCC and GND twice before you plug in USB.** On a generic display, go by the labels on the
  board ([pin order](#pin-order-check-the-labels)).
- A4 and A5 are the Nano ESP32's default I²C pins (SDA and SCL;
  [pinout](https://docs.arduino.cc/hardware/nano-esp32/)). 3V3, A4, A5 and one GND are all on the
  same header row, so the four wires stay together.
- The display draws about 14 mA, 22 mA at most ([datasheet](https://www.farnell.com/datasheets/3147962.pdf)).
- Leave the protective film on the glass until you put the display in the case.

The wires stay on for the case: in [step 4](#step-4-assemble) you mount both boards with the jumpers
plugged in.

Want to test the wiring by itself first? [01-wiring.md](01-wiring.md) has a hardware test. It scans
the I²C bus, shows test patterns and blinks the LED. It's worth running if you use a generic display
or if the screen stays dark.

## Step 2: flash the firmware

### Install arduino-cli

| System | How ([Arduino's install guide](https://arduino.github.io/arduino-cli/latest/installation/)) |
|---|---|
| macOS | `brew install arduino-cli` |
| Linux | `brew install arduino-cli`, or `curl -fsSL https://raw.githubusercontent.com/arduino/arduino-cli/master/install.sh \| sh`, which puts it in `./bin`; add that folder to your `PATH` |
| Windows | the MSI installer, [arduino-cli_latest_Windows_64bit.msi](https://downloads.arduino.cc/arduino-cli/arduino-cli_latest_Windows_64bit.msi) |

### Install the ESP32 core and the two libraries

```bash
arduino-cli core update-index
arduino-cli core install esp32:esp32
arduino-cli lib install U8g2 ArduinoJson
```

- `esp32:esp32` is Espressif's board package. It's in Arduino's default index, so you don't need an
  extra board URL. It takes about 6 GB of disk, because it carries toolchains for every ESP32 chip.
- Tested with arduino-cli 1.5.1, esp32 3.3.11, U8g2 2.36.19 and ArduinoJson 7.4.3.

### Flash it (macOS and Linux)

Plug the Nano in with the data cable. Then, in the repository folder:

```bash
make ports      # should list "Arduino Nano ESP32"
make upload     # compiles firmware/buddy and flashes it
```

On **Linux**, `make` looks for the board on `/dev/ttyACM*` (untested so far). If it doesn't find it,
give it the port that `make ports` shows:

```bash
make upload PORT=/dev/ttyACM0
```

Linux also has to let your user open the board. If the upload fails with "LIBUSB_ERROR_ACCESS" or "No
DFU capable USB device available", set up Arduino's udev rules
([Arduino support](https://support.arduino.cc/hc/en-us/articles/9005041052444-Fix-udev-rules-on-Linux)),
then unplug the board and plug it back in.

**Apple Silicon Macs:** Arduino's bundled `ctags` and `dfu-util` are Intel-only. Without Rosetta 2, the
Makefile works around them: it uses a do-nothing `ctags` and Homebrew's native `dfu-util`, so run
`brew install dfu-util` once. With Rosetta installed (`softwareupdate --install-rosetta`), the stock
tools work and the workaround stays off.

### Flash it (Windows)

`make` isn't needed. In PowerShell or Command Prompt, from the repository folder:

```bat
arduino-cli board list
arduino-cli compile -b esp32:esp32:nano_nora firmware/buddy
arduino-cli upload -b esp32:esp32:nano_nora -p COM5 firmware/buddy
```

Replace `COM5` with the port that `board list` shows for the Nano ESP32. This does what `make upload`
does on a Mac.

The Nano ESP32 takes new firmware in DFU mode, and Windows needs a driver for that. Only Arduino's
own "Arduino ESP32 Boards" package installs it
([Arduino forum](https://forum.arduino.cc/t/cant-upload-to-nano-esp32/1152190)). If the upload says
"No DFU capable USB device available", install that package once, for example from the Arduino IDE 2
Boards Manager, and accept the driver prompt. Then flash again with the commands above. We haven't
tested this on Windows.

### Check that it works

At every power-up:

1. The RGB LED glows orange for about a second.
2. The screen shows **"Blip 0.4.2"** (the firmware version) in the yellow strip, with a happy
   face below.
3. Then it shows **"waiting for bridge..."** and a sleeping face, and the screen dims. That's
   correct: nothing is talking to it yet.

To check the serial link, open the serial monitor:

- macOS and Linux: `make monitor` (add `PORT=/dev/ttyACM0` on Linux if it can't find the board).
- Windows: `arduino-cli monitor -p COM5 -c baudrate=115200`.

Type `{"cmd":"hello"}` and press Enter. The buddy answers:

```
{"hello":"claude-buddy","fw":"0.4.2","mode":"auto"}
```

The buddy also sends this line by itself at boot, but usually before the monitor is open. Quit the
monitor with Ctrl+C. Only one program can use the port at a time, so quit the menu bar app or the
bridge before you open the monitor.

## Step 3: print the case

The printable files are in [`case/print/`](../case/print/):

| File | What it is |
|---|---|
| `blip_fit_test.3mf` | Bambu Studio project: the fit test, four small plates. **Print this first.** |
| `blip.3mf` | Bambu Studio project: the head, two plates, one per colour |
| `buddy_front.stl`, `buddy_back.stl`, `buddy_frame.stl`, `buddy_clip.stl`, `buddy_accents.stl` | the head's parts, for other slicers: front shell, back cover, display frame, clip, ears + antenna |
| `fit_nano.stl`, `fit_display.stl`, `fit_seam_front.stl`, `fit_seam_back.stl`, `fit_clip_slot.stl` | the fit-test coupons, for other slicers |

`make case` rebuilds all of them from [`case/buddy_case.scad`](../case/buddy_case.scad); see
[tuning](#tuning-the-fit).

### Before you print: measure your monitor

The clip is made for a monitor whose top edge is **18 mm** thick, front to back, where the clip sits.
Measure yours. If it's different, set `monitor_t` to your value and rebuild before you print the clip
(see [tuning](#tuning-the-fit)). Only the clip changes.

### With Bambu Studio

Open the project by double-clicking it, or with File → Open Project. Both projects are set up for a
Bambu Lab A1 with a 0.4 mm nozzle, the Textured PEI plate and Bambu PLA Basic. Each plate uses one
filament, so you don't need an AMS: print a plate, swap the spool, print the next.

| Project | Plate | Parts | Colour | Time | Filament |
|---|---|---|---|---|---|
| `blip.3mf` | 1 "Head - dark" | front shell, back cover, display frame | dark | about 68 min | 31 g |
| | 2 "Clip + accents - orange" | clip, ears, antenna | orange | about 36 min | 10 g |
| `blip_fit_test.3mf` | 1 to 4 | the coupons ([below](#print-the-fit-test-first)) | dark | 18 to 23 min each, 77 min in all | 16 g |

The times and weights are Bambu Studio's estimates. With another filament, pick its preset for each
slot. With another Bambu printer, switch the printer in Bambu Studio after you open the project, and
check that the settings below are still there.

### With another slicer

Import the STLs. They're already turned the right way for printing. Then use these settings:

| Setting | Value | Why |
|---|---|---|
| Layer height | **0.20 mm** | The surfaces that set a fit sit on the 0.2 mm layer grid. Another layer height moves them by up to half a layer. |
| Walls | 3, and **4 on the clip** | The clip's arm has to flex. |
| Infill | 15% | |
| Supports | **none** | Every part prints without them. |
| Brim | **none on the clip**; a brim on the antenna | A brim would fill the gap under the clip's tongue. The antenna is small and tall. |
| Plate | textured PEI for the front shell, if you have one | It prints face down, so the plate's texture becomes the face. |
| Material | PLA; PETG for the clip if you have it | |

| Part | Lies on the plate | Notes |
|---|---|---|
| front shell | face down | The clip's spring band prints as a 30 mm bridge. |
| back cover | back down | The three spring bands in its lip print as 22 mm bridges. |
| display frame | flat | |
| clip | on its side | The layers follow the C shape, so the arm bends instead of snapping. |
| ears, antenna | ears face down, antenna standing | |

### Colours

Any two colours work. The projects and pictures use a dark grey for the head and frame and an orange
for the clip, ears and antenna. The display frame sits inside the head, so its colour doesn't show.

### Print the fit test first

The fit test checks the fits with your own Nano, display and printer before you spend 1 h 45 min on
the head. Each coupon is a slice of the real part, so what fits here fits in the head. Print a plate,
try it, and only change a parameter if something is off.

![The four fit-test coupons](img/case/fit_test.png)

| Plate | Coupon | Time | Filament | What to check | If it's off |
|---|---|---|---|---|---|
| 1 | Nano mount | 18 min | 3.4 g | With the jumpers on: tilt the Nano, tuck its USB end under the bar, swing the antenna end down. It should click between the two thin fingers and sit flat on all four seats with no more than a hair of play. Plug and unplug the USB cable through the slot. | Too tight or loose lengthwise: `nano_l`. Sideways: `nano_w`. Plug body doesn't fit the slot: `usb_w`, `usb_h`. The click is too hard: `detent = false` (the case holds the board anyway) |
| 2 | Display mount + frame | 23 min | 5.8 g | The display drops onto the four pins, glass in the window. The whole lit area shows, evenly framed. Press the frame on until both sides click; the display must not rattle. Pull the frame off again by its bottom bar. | Lit area too high or low in the window: `va_dz`. Frame won't click or the display rattles: `pcb_t`, `glass_t`. Click too hard: `frame_arm` 1.0. Pins miss the holes: see [display alternatives](#display-alternatives) |
| 3 | Shell latches (two rims) | 18 min | 5.2 g | Push the two rings together: three clicks, seam closed all round. Open them with a flat screwdriver twisted in one of the two notches on the underside. Do it ten times. | Too hard to close or open: `latch_e` 0.3. Too loose: `latch_e` 0.5. Lip too tight in the shell: `tol` 0.3 |
| 4 | Clip slot | 18 min | 1.6 g | Needs the real clip (plate 2 of the head project). The end of the coupon that was on top in the print, with the thin band across it, is the way in. Lay the clip's plate against the side with the slot, fingers pointing away from the band, and slide the tongue in. It should slide with a light drag, then click and stop, with no wobble. Pull it back out: a firm tug, then it slides free. Do it ten times. | Too tight to slide: first scrape off the squashed rim on the tongue's edge that lay on the print bed; if it's still tight, `tongue_c` 0.3. It rattles: `tongue_c` 0.2. Click too weak: `clip_e` 0.55 (up to 0.65). Too hard: `clip_e` 0.35, or `clip_band_t` 1.2. All of these change the front shell only; the clip stays as printed |

The display frame on plate 2 is the real part. Keep it for the head, and delete it from plate 1 of
`blip.3mf` before you print that.

### Tuning the fit

All the dimensions are parameters at the top of
[`case/buddy_case.scad`](../case/buddy_case.scad). The ones marked **MEASURE** are worth checking
against your own parts:

| Parameter | Default | What to measure |
|---|---|---|
| `monitor_t` | 18 | thickness of the monitor's top edge, front to back, where the clip sits |
| `nano_l`, `nano_w`, `nano_t` | 43.18, 17.78, 1.6 | the Nano's PCB: length without the USB connector, width, thickness |
| `usb_w`, `usb_h` | 13.5, 8.5 | the floor slot for your USB-C plug's body (fits bodies up to about 13 × 7.5 mm) |
| `glass_t`, `pcb_t` | 1.72, 1.0 | display: glass front to PCB front; PCB thickness |
| `va_dz` | 1.93 | how far the lit area's centre sits above the centre of the display's four holes |
| `hole_dx`, `hole_dz`, `hole_d` | 20.7, 23.2, 2.5 | the display's mounting holes, for a [generic display](#display-alternatives) |

The full list, with the fit and click parameters, is in
[03-case.md](03-case.md#adjusting-it).

You need [OpenSCAD](https://openscad.org/downloads.html), a recent development snapshot, because the
scripts use its Manifold backend. This project uses 2026.10.11. On macOS:
`brew install --cask openscad@snapshot`. Bambu Studio is only needed for the `.3mf` projects;
`case/bambu_project.py` looks for it in `/Applications`, so on Linux and Windows you get the STLs
only. The scripts are POSIX shell; on Windows, use WSL (untested).

There are two ways to change a parameter:

- **To try a value**, pass it on the command line. The results go to `build/case/`, and `case/print/`
  stays as it is. Print from `build/case/`:

  ```bash
  case/render.sh -D monitor_t=22      # any parameter: images and STLs
  python3 case/bambu_project.py       # the Bambu Studio projects
  case/check.sh -D monitor_t=22       # optional: the collision checks
  ```

- **To keep a value**, edit it in `case/buddy_case.scad` and run `make case`. That also refreshes
  `case/print/`.

You can also open the `.scad` file in OpenSCAD and change values with sliders (Window → Customizer).

## Step 4: assemble

![How the parts go together](media/case-assembly.gif)

![Exploded view](img/case/exploded.png)

Go in this order: the clip has to be in before you close the case.

1. **Display → front shell.** Peel the protective film off the glass. Lay the front shell face down.
   Lower the display onto the four pins, header at the top, glass in the window.
2. **Display frame.** Put the frame over the display, open side toward the header. Press its two
   sides down until they click under the catch ribs on the side walls. The frame touches only the
   four corner pads; it stays clear of the glass, the flex cable and the header.
3. **Jumpers → display.** Plug the four jumpers onto the display's header: VCC, GND, SCL, SDA.
4. **Jumpers → Nano.** Plug the other ends onto the Nano: 3V3, GND, A5, A4 (see
   [step 1](#step-1-wire-it)).
5. **Nano → back cover.** Lay the back cover on its back. Hold the Nano with the USB-C connector
   toward the slot in the floor and the components facing the back wall. Tilt it a little, antenna
   end up (anything from 3° to 14°). Slide the USB end under the bar until it stops, then swing the
   antenna end down. It clicks between the two fingers. The jumpers stick straight out of the cover.

   ![The Nano in the back cover](img/case/inside_back.png)

6. **Clip.** The clip goes in from the back of the front shell. Hold the clip under the shell,
   fingers pointing to the face. Put its tongue into the wide notch in the shell's floor and slide the
   clip toward the face. The tongue enters the dovetail slot, drags a little, and **clicks** when it's
   home.
7. **Close it.** Tuck the wires into the front shell; there's free room below the display's jumpers.
   Line up the cover's floor tab with the notch in the front shell's floor and push the cover on.
   You'll hear three clicks: left, right, top. The floor tab now sits right behind the clip's tongue
   and locks it in. The keeper fin sits behind the Nano.
8. **Ears and antenna.** Press the ears into the side sockets and the antenna into the top hole. If
   they're loose, a drop of glue holds them; these are the only parts where that's ever needed.
9. **Cable and monitor.** Plug the USB-C cable in from below, through the slot in the floor. Hook the
   clip's fingers over the monitor's front bezel and let the arm spring against the back. Run the
   cable down the back of the monitor to your computer.

**Opening it again:**

1. Unplug the cable and take the head off the monitor.
2. Twist a flat screwdriver or a coin in one of the two notches under the head, at the seam.
3. With the case open:
   - To take the Nano out, lift its antenna end out from between the fingers and pull it away from
     the bar.
   - To take the display out, pull the frame off by its bottom bar.
   - To take the clip off, pull it back out of its slot with a firm tug.

How each snap works, and what the model checks, is in [03-case.md](03-case.md).

## Step 5: connect it to your computer

Install the software with [INSTALL.md](../INSTALL.md) (or hand it to your coding agent, as the
[README](../README.md#install) shows) and choose a setup with the buddy. Then plug the buddy in.
The bridge finds it, asks who it is (the `hello` line from [step 2](#check-that-it-works)) and
starts sending it what Claude Code is doing. How the bridge and the buddy talk is in
[02-bridge.md](02-bridge.md), and what each screen means is in [04-screens.md](04-screens.md).

The buddy on Linux hasn't been tried yet. Windows isn't supported: the bridge would have to run
inside WSL, with the buddy's USB port passed through to it (for example with usbipd-win), and nobody
has tried that.

## Troubleshooting

| Symptom | What to try |
|---|---|
| Nothing at all: no LED at boot, no port in `make ports` | Probably a charge-only cable: try another cable or port. If that doesn't help, **double-tap the Nano's RESET button**. The LED pulses green, which means bootloader mode. Then flash again. |
| The LED glows orange at boot, but the screen stays blank | Check the four wires: VCC and GND the right way round, SDA on A4, SCL on A5, nothing loose. Then flash the hardware test ([01-wiring.md](01-wiring.md)): its I²C scan says whether the display answers at all. |
| The hardware test finds the display at **0x3D** | The buddy firmware only talks to 0x3C: see [the display's address](#the-displays-address-0x3c-or-0x3d). |
| The hardware test finds nothing on I²C | Power or wiring: VCC and GND swapped (check the labels), SDA and SCL swapped, or a loose jumper. |
| Picture upside down | The display is mounted with its header at the bottom; in the case it goes header up. If it's still upside down with the header at the top (some generic modules), change `U8G2_R0` to `U8G2_R2` in the `U8G2_SSD1306_...` line near the top of `firmware/buddy/buddy.ino` and flash again. |
| Picture shifted sideways, with noise at one edge | An SH1106 controller, not an SSD1306: see [controller](#controller-and-colours). |
| Picture glitches now and then | Weak I²C pull-ups on the module. Check with the hardware test: `c` switches it to 100 kHz. If that helps, add 4.7 kΩ resistors from SDA and SCL to 3V3 (soldering). |
| Screen dim, "waiting for bridge..." | That's normal until the bridge runs: see [step 5](#step-5-connect-it-to-your-computer). |
| `make upload`: "No Nano ESP32 found" | Check the cable (it must carry data), then double-tap RESET. Linux: pass the port, `make upload PORT=/dev/ttyACM0`. |
| "No DFU capable USB device available" | Double-tap RESET (the LED pulses green) and flash again. Linux: [udev rules](#flash-it-macos-and-linux). Windows: [DFU driver](#flash-it-windows). Apple Silicon without Rosetta: `brew install dfu-util`. |
| "bad CPU type in executable" or a `ctags` error on a Mac | Arduino's Intel-only tools on Apple Silicon: use `make upload` (it routes around them) or install Rosetta. See [Apple Silicon](#flash-it-macos-and-linux). |
| The serial monitor can't open the port | Another program has it. Quit the menu bar app or the bridge first. |
| The Nano won't click in, or rattles | `nano_l`, `nano_w`: see [fit test](#print-the-fit-test-first), plate 1. |
| The display rattles, or the frame won't click | `pcb_t`, `glass_t`: plate 2. If the pins miss the holes, it's not a Midas module: see [display alternatives](#display-alternatives). |
| The case is hard to close or falls open | `latch_e`, `tol`: plate 3. |
| The clip is tight in its slot, or wobbles | Scrape the squashed first-layer rim off the tongue's edge first. Then `tongue_c`, `clip_e`: plate 4. |
| The clip doesn't hold on the monitor | Measure the monitor's top edge and set `monitor_t`. `grip` (default 1.0) makes the arm lean in further. Only the clip needs reprinting. |
| The USB plug doesn't fit the floor slot | The plug body is bigger than 13 × 7.5 mm: use a slimmer cable, or widen `usb_w` and `usb_h`. |
