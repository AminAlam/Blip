// Views of the case for the README's animations (tools/media_case.py renders them).
//
// This file only looks at the case: it includes case/buddy_case.scad as it is, with view = "media"
// (a view the model doesn't know, so it draws nothing itself), and places the real parts. Nothing
// here changes a printed part, and every pose below is one of the moves of the real assembly
// (docs/03-case.md), the same moves case/check.sh runs its collision checks along.
//
// The display shows frames drawn by the real firmware: tools/media_case.py writes their lit pixels
// to build/media/case/screen.scad as rectangles, screens = [[[x, y, w, h], ...], ...] in panel pixels.

include <../case/buddy_case.scad>
include <../build/media/case/screen.scad>

media = "turntable";  // [turntable, assembly]
lit = true;           // the display is on (false: dark, not powered yet) ...
screen = 0;           // ... and shows screens[screen]

// assembly poses, all 0 = in place (mm, degrees)
disp_out = 0;         // display lifted off its pins, toward the back
frame_out = 0;        // display frame lifted off the display
cover_out = 0;        // back cover (with the Nano in it) pulled back
nano_away = 0;        // Nano held this far in front of its seats ...
nano_lift = 0;        // ... and this far above them
nano_tilt = 0;        // ... tilted, antenna end toward the front (pose_tilt in the model)
nano_slide = 0;       // ... and pulled out along its length (pose_slide)
clip_back = 0;        // clip pulled back out of its dovetail (pose_clip)
clip_down = 0;        // ... and lowered under the head
ear_out = 0;          // ears pulled out of their sockets
ant_up = 0;           // antenna lifted out of its hole

M_HEAD = "#3a3e48";   // the dark shell, a shade lighter so its shape reads in a small picture
M_COVER = "#343842";
M_ORANGE = "#d97757";
M_FRAME = "#5d6573";

// The panel: 128 x 64 pixels, 0.17 mm apart, rows 0-15 yellow and 16-63 blue with a 0.32 mm band
// between them; its area is the one display_env() colours in.
px = 21.74 / 128;
panel_top = pcb_z + glass_h / 2 - 2.1;
panel_y = pcb_y0 - glass_t - 0.02;     // the front of display_env()'s coloured areas

// display_env(), switched off: a dark plate over its coloured areas; then the lit pixels on that
module display_on(i = 0) {
  display_env(jumpers = false);
  // (it encloses those areas, so no edge of them shows from any side)
  color("#0b0c0f") translate([-10.9, panel_y - 0.03, panel_top - 11.23]) cube([21.8, 0.049, 11.26]);
  if (lit) for (r = screens[i])
    color(r[1] < 16 ? "#ffd84a" : "#5ec8ff")
      translate([-10.87 + r[0] * px, panel_y - 0.06, panel_top - (r[1] + r[3]) * px - (r[1] >= 16 ? 0.32 : 0)])
        cube([r[2] * px, 0.03, r[3] * px]);
}

module ears() {
  for (s = [-1, 1]) translate([s * (W / 2 - 0.01 + ear_out), ear_y, ear_z]) rotate([0, s * 90, 0]) ear();
}

module antenna_in_place() {
  translate([ant_x, D / 2 + 6, top_z(ant_x) - wall - 1 + ant_up]) antenna();
}

if (media == "turntable") {
  color(M_HEAD) front_shell();
  color(M_HEAD) back_shell();
  color(M_ORANGE) clip();
  color(M_ORANGE) { ears(); antenna_in_place(); }
  display_on(screen);
}

if (media == "assembly") {
  color(M_HEAD) front_shell();
  translate([0, disp_out, 0]) display_on(screen);
  color(M_FRAME) translate([0, frame_out, 0]) display_frame();
  translate([0, cover_out, 0]) {
    color(M_COVER) back_shell();
    // the Nano's way in: tilted about the bottom edge of its seats, pulled out along its length
    translate([0, -nano_away, nano_lift]) translate([0, nano_ys, nano_z0]) rotate([nano_tilt, 0, 0])
      translate([0, -nano_ys, -nano_z0 + nano_slide]) nano_env(plug = false);
  }
  color(M_ORANGE) translate([0, clip_back, -clip_down]) clip();
  color(M_ORANGE) { ears(); antenna_in_place(); }
}
