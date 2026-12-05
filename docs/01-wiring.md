# The hardware test: check the wiring before anything else

**Building one? Start with [hardware.md](hardware.md).** It has the parts list, the wiring, flashing,
printing and assembly. This page covers the hardware test: a separate firmware that checks the
display and the board before you flash the real one.

## The wiring

Four wires, display → Nano ESP32: **VCC → 3V3, GND → GND, SCL → A5, SDA → A4**. The table, the
diagram and the warnings (pin order on generic displays, VCC/GND) are in
[hardware.md, step 1](hardware.md#step-1-wire-it).

Parts:

- Arduino Nano ESP32 with headers (ABX00083): ESP32-S3, 3.3 V logic, BLE + Wi-Fi, onboard RGB LED.
- Midas MDOB128064WV-YBI OLED ([datasheet](https://www.farnell.com/datasheets/3147962.pdf)): 0.96",
  SSD1306 controller, 128 × 64, I²C, 3.3 V logic. It's a two-colour panel: **rows 0–15 are yellow**
  and **rows 16–63 are sky blue**.

Other displays, and what changes for them, are covered in
[hardware.md, display alternatives](hardware.md#display-alternatives).

## Flash the hardware test

The hardware test lives in `firmware/hw_test`. It needs `arduino-cli`, the `esp32:esp32` core and the
`U8g2` library; [hardware.md, step 2](hardware.md#step-2-flash-the-firmware) shows how to install
them. Plug the Nano in with a **USB-C data cable** (some cables only charge), then run:

```bash
make ports                              # should list "Arduino Nano ESP32"
make upload SKETCH=firmware/hw_test     # compiles + flashes the hardware test
make monitor                            # optional: serial console; press h for commands, i to rescan I2C
```

On Windows, use `arduino-cli compile` and `arduino-cli upload` with `firmware/hw_test` instead of
`firmware/buddy` ([how](hardware.md#flash-it-windows)).

If the upload fails or no port shows up, **double-tap the Nano's RESET button**. The LED pulses
green, which means bootloader mode. Then run the upload again. On Apple Silicon without Rosetta, also
run `brew install dfu-util` once ([why](hardware.md#flash-it-macos-and-linux)).

When you're done, flash the buddy firmware with a plain `make upload`.

The test has an optional button menu on **D2**: any push button wired between D2 and GND. It isn't
part of the parts list; the buddy firmware itself has no buttons, and what it shows is chosen from
the bridge (see [02-bridge.md](02-bridge.md)). With nothing on D2, the menu is ignored.

## What you should see

1. **The RGB LED blinks red → green → blue** at boot. That proves the board is running.
2. On serial, the I²C scan reports **`device at 0x3C  <- SSD1306 display`**, or 0x3D. The test uses
   either address; the buddy firmware only uses 0x3C (see
   [hardware.md](hardware.md#the-displays-address-0x3c-or-0x3d)).
3. The screen cycles through these pages every 4 seconds, with the LED changing colour for each:
   - **Splash**: "Claude Buddy" plus the address in the yellow band, "hardware test" in the blue area
     (LED white)
   - **All pixels on**: the whole panel lit, yellow strip on top and blue below (LED red)
   - **Checkerboard**: to check for stuck rows or columns (LED green)
   - **Colour zones**: a label in the yellow band, a little face in the blue area, corner ticks (LED blue)
   - **Animation**: a bouncing ball in the blue area, with FPS and I²C clock in the yellow band
     (LED magenta)
4. **Press the button** and a menu appears: `LED color: [Red] [Green] [Blue] [Party]`.
   - The first press just opens the menu.
   - **Click** to move the highlight right; it wraps from Party back to Red.
   - **Hold**: a bar fills along the bottom, and when it's full the item is picked. The yellow band
     says "picked: Green!", a dot marks the choice, and the LED changes to that colour (Party cycles a
     rainbow).
   - The menu closes after 10 s without a press.

Serial commands (in `make monitor`): `n` next page · `p` pause · `o` rotate 180° · `c` toggle I²C clock
100/400 kHz · `+`/`-` contrast · `0`/`1` display off/on · `i` rescan I²C.

## Troubleshooting

More, for flashing and the case, is in [hardware.md](hardware.md#troubleshooting).

| Symptom | Likely cause |
|---|---|
| LED doesn't blink at boot | not flashed, or a charge-only cable |
| I²C scan finds nothing | VCC/GND not connected or swapped, SDA/SCL swapped (A4 = SDA, A5 = SCL), or a loose jumper |
| Scan finds 0x3C but the screen is dark | the protective film hides the image (unlikely), or try `+` for contrast |
| Image glitches, or occasional garbage at 400 kHz | weak I²C pull-ups. Press `c` for 100 kHz. If that fixes it, add 4.7 kΩ resistors from SDA and SCL to 3V3 |
| Menu opens by itself and never closes | the button reads "pressed" all the time: the wires are on two legs that are always joined (4-leg button). Use diagonal legs |
| One click moves two steps | contact bounce: the debounce time (25 ms, in `hw_test.ino`) can go up |
| Yellow band at the bottom | the panel is upside down in your hand. Press `o`, or just flip it |

The display's mechanical data (PCB, holes, glass, lit area), and how the case uses it, are in
[hardware.md, display alternatives](hardware.md#display-alternatives) and
[`case/buddy_case.scad`](../case/buddy_case.scad).
