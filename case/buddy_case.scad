// Claude Buddy — monitor-top case, draft 2 ("peeker")
//
// A little robot head that sits on the top edge of the monitor, with two fingers gripping the
// front bezel. Everything prints without supports on a Bambu A1 (0.4 mm nozzle) and goes together
// without glue, tape or screws:
//   front shell    face, display mount, clip slot      print face-down (the textured plate becomes the face)
//   back cover     Nano ESP32 mount + USB exit         print back-down
//   display frame  snaps over the display PCB          print flat
//   clip           grips the monitor                   print on its side
//   ears x2, antenna   accent parts, press-fit         (unchanged since draft 1)
//
// How it holds together (all the numbers are in docs/03-case.md):
//   Nano      drops into four corner seats in the back cover: the USB end tucks under a fixed bar,
//             the antenna end swings down and clicks between two detent fingers. Closing the case puts
//             the front shell's keeper fin behind the board, so it can't come back out.
//   display   sits on four pins; the frame snaps over it under two catch ribs on the side walls.
//   shells    the back cover's lip has three spring bands (bridges that flex along their layers);
//             their bumps click into grooves in the front shell. A screwdriver notch under the head opens it.
//   clip      its tongue slides from the back into a dovetail slot under the front shell (both flanks 45°)
//             and clicks behind a spring band in the slot's roof; the back cover's floor tab closes the slot.
//
// case/render.sh makes the pictures and STLs, case/bambu_project.py the Bambu Studio projects (make case
// runs both), case/check.sh proves that nothing collides, in place and on the way in.
//
// Units mm. Axes: x = width, y = depth (0 = face, + toward the back), z = up (0 = head bottom).
// Values marked MEASURE are worth checking against your own parts before printing.

/* [View] */
view = "assembly"; // [assembly, exploded, side, section_nano, section_latch, section_display, section_clip, section_detent, inside_back, inside_front, fit_all, print_front, print_back, print_frame, print_clip, print_accents, fit_nano, fit_display, fit_seam_front, fit_seam_back, fit_clip_slot, check]

/* [Monitor] */
monitor_t = 18;    // MEASURE: thickness of the monitor's top edge, front to back
lip_drop  = 6;     // how far the fingers hang over the front bezel
arm_drop  = 38;    // back arm length
grip      = 1.0;   // back arm leans this much toward the monitor at its tip (clamping force)

/* [Head] */
W = 46;  H = 54;  D = 46;
wall = 2.0;
split_y = 36;      // seam between the front shell and the back cover (just behind the ears)
r_top = 13;  r_bot = 4;
edge = 1.2;        // chamfer on the front and back edges
ear_d = 17;  ear_t = 4;  ear_y = 27;  ear_z = 31;   // ear cups (press into the side walls)
peg_d = 6;  peg_l = 2;
ant_x = 10;  ant_h = 7;  ant_ball = 7;             // antenna on top, a bit off-centre
grille = true;                                     // shallow "mouth" slots under the screen
tol = 0.25;        // sliding-fit clearance per side

/* [Shell latches] */
skirt_t = 1.2;     // thickness of the back cover's lip
skirt_h = 4.4;     // how far the lip reaches into the front shell
band_t = 1.0;      // spring band thickness (thinner = softer click)
band_h = 2.4;      // spring band height; the window under it is skirt_h - band_h
band_l = 22;       // side band length (the top one is 20: the flat part of the roof)
latch_e = 0.4;     // how far each bump hooks into its groove (more = stronger click)
latch_w = 6;       // bump length along the wall
latch_z = 21;      // height of the two side latches (below the ears)
latch_draw = 0.15; // the grooves sit this much early, so the latches pull the seam shut

/* [Display: Midas MDOB128064WV-YBI] */
pcb_w = 27.3;      // PCB is 27.3 x 27.3 (datasheet)
hole_dx = 20.7;    // mounting holes, horizontal spacing (datasheet)
hole_dz = 23.2;    // mounting holes, vertical spacing (datasheet)
hole_d = 2.5;      // mounting hole diameter (datasheet)
glass_w = 26.7;  glass_h = 19.26;
glass_t = 1.72;    // MEASURE: glass front to PCB front (datasheet: 2.72 +/- 0.3 overall, 1.0 PCB)
glass_gap = 0.28;  // the glass floats this far behind the face, so nothing presses on it
pcb_t = 1.0;       // MEASURE: display PCB thickness (datasheet: 1.0)
va_dz = 1.93;      // MEASURE: the visible area sits this much above the PCB center (datasheet: 1.928)
win_w = 25.0;  win_h = 14.2;   // visible area is 23.74 x 13.2
win_z = 31;        // window center height in the head
frame_t = 2.4;     // display frame thickness
frame_e = 0.8;     // how far the frame's barbs hook under the catch ribs
frame_arm = 1.2;   // thickness of the frame's spring arms
frame_pre = 0.2;   // the catch ribs sit this much low, so the frame stays pressed on the display

/* [Nano ESP32 (ABX00083)] */
nano_l = 43.18;    // MEASURE: PCB length without the USB connector (datasheet: 43.18)
nano_w = 17.78;    // MEASURE: PCB width (datasheet: 17.78)
nano_t = 1.6;      // MEASURE: PCB thickness
nano_back = 5.6;   // room between the board's component side and the back wall (USB plug body needs about 5)
nano_lift = 1.0;   // board bottom edge above the floor = how far the USB-C shell overhangs the PCB
nano_c = 0.2;      // clearance around the board outline, per side
pin_len = 10;      // header pins below the board, including the plastic strip
usb_w = 13.5;      // MEASURE: floor slot for the USB-C plug's body, width
usb_h = 8.5;       // ... and thickness (plug bodies up to about 13 x 7.5 fit)
detent = true;     // the two detent fingers at the antenna end (false: the keeper fin alone holds the board)

/* [Clip] */
clip_w = 30;  plate_t = 3;  arm_t = 3;  lip_t = 2.5;
tongue_h = 2;      // dovetail tongue on top of the clip: as wide as the clip, this high
tongue_u = 1.2;    // both flanks lean in 45° over this height; above it they are straight (see dovetail2d)
tongue_c = 0.25;   // clearance around the tongue in its slot, per side (changes the front shell, not the clip)
slot_y = 20;       // the clip's dovetail slot ends here; the back cover's floor tab closes it
tab_w = 32;  tab_h = 4;        // floor tab on the back cover; its notch is the way in for the clip's tongue
clip_detent = true;  // the click when the clip is home (false: only the floor tab keeps it in)
clip_e = 0.45;     // how far the detent bump drops behind the step in the tongue (more = stronger click)
clip_band_t = 1.4; // thickness of the spring band that carries the bump (thinner = softer click)
clip_band_h = 2.4; // ... and its height
clip_bump_w = 8;   // length of the bump along the band
clip_draw = 0.2;   // the step sits this much early, so the bump pushes the tongue against the front of the slot

/* [Checks] */
pose_tilt = 0;     // check views: Nano tilted this many degrees (antenna end toward the front)
pose_slide = 0;    // ... and pulled this far out along its own length
pose_open = 0;     // back cover (with the Nano) moved this far back
pose_frame = 0;    // display frame lifted this far off the display
pose_dx = 0;  pose_dz = 0;   // Nano (or clip) pushed sideways / along its length (or down), to test the clearances
pose_clip = 0;     // clip pulled this far back out of its slot
check_what = "nano"; // [nano, display, electronics, shells, frame, clip, accents, nano_path, close_path, frame_path, clip_path]

$fn = 64;

// ------------------------------------------------------------------ derived positions
// Both shells print with y vertical, so every y below is a layer height. The defaults put the surfaces
// that set a fit (seats, bar, catch ribs, seam) on the 0.2 mm layer grid.

pcb_z   = win_z - va_dz;                 // display PCB center height
boss_h  = glass_t + glass_gap;           // seats under the display PCB
pcb_y0  = wall + boss_h;                 // display PCB front face
pcb_y1  = pcb_y0 + pcb_t;                // display PCB back face = front of the frame
nano_yp = D - wall - nano_back - nano_t; // Nano pin-side face (looks at the display)
nano_ys = nano_yp + nano_t;              // Nano component-side face (sits on the seats)
nano_z0 = wall + nano_lift;              // Nano bottom edge (USB end)
nano_z1 = nano_z0 + nano_l;              // Nano top edge (antenna end)
skirt_in = wall + tol;                    // the lip's outer face, measured in from the outer surface
bump_h  = tol + latch_e;                 // latch bump height above the lip
function latch_ya() = split_y - skirt_h + band_h / 2;   // y of the latch bumps' tips
slot_y0 = 3;                             // front end of the clip's slot: the tongue stops against it
slot_hw = clip_w / 2 + tongue_c;         // half width of the slot at its top
slot_zc = tongue_h + tongue_c;           // ceiling of the slot
block_z = slot_zc + 2;                   // top of the floor block around the slot
cband_y0 = slot_y - 3 - clip_band_h;     // front edge of the clip's spring band; the 3 mm of slot behind it
                                         // guide the tongue before it meets the bump
cbump_y0 = cband_y0 + 0.1;               // where the detent bump's holding ramp starts
tongue_y0 = slot_y0 + 0.1;               // the clip's tongue: front end (the detent pushes it home against the slot's end)
tongue_y1 = slot_y + 0.05;               // ... and back end, 0.1 from the floor tab: the tab stops it before the detent lets go
nano_gap = 10.75;                        // half width of the gap in the cover's rim under the Nano

// ------------------------------------------------------------------ helpers

// extrude a 2D x-z profile along y, from y0 to y1
module ext(y0, y1) { translate([0, y1, 0]) rotate([90, 0, 0]) linear_extrude(y1 - y0) children(); }

// extrude a 2D y-z profile along x, from x0 to x1
module ext_x(x0, x1) { translate([x0, 0, 0]) rotate([90, 0, 90]) linear_extrude(x1 - x0) children(); }

module box(p0, p1) { translate(p0) cube([p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]]); }

module rrect(w, h, rt, rb) {  // rounded rectangle, bottom-centred, different top/bottom radii
  hull() {
    for (s = [-1, 1]) {
      translate([s * (w / 2 - rb), rb]) circle(rb);
      translate([s * (w / 2 - rt), h - rt]) circle(rt);
    }
  }
}

module silhouette(inset = 0) { offset(delta = -inset) rrect(W, H, r_top, r_bot); }

// chamfered prism of a convex profile between y0 and y1
module chamfered(y0, y1) {
  hull() {
    ext(y0, y0 + 0.01) offset(delta = -edge) children();
    ext(y0 + edge, y1 - edge) children();
    ext(y1 - 0.01, y1) offset(delta = -edge) children();
  }
}

// A prism on a wall: the profile is drawn as [outward, y], it runs len along the wall.
// side: "r" / "l" = side walls at height u, "t" = roof at x = u. off = the wall surface it sits on.
module on_wall(side, off, u, len) {
  if (side == "r") translate([W / 2 - off, 0, u]) linear_extrude(len, center = true) children();
  if (side == "l") mirror([1, 0, 0]) translate([W / 2 - off, 0, u]) linear_extrude(len, center = true) children();
  if (side == "t") translate([u, 0, H - off]) rotate([0, -90, 0]) linear_extrude(len, center = true) children();
}

LATCHES = [["r", latch_z, band_l], ["l", latch_z, band_l], ["t", 0, 20]];   // [side, position, band length]

// ------------------------------------------------------------------ head

module head_solid() { chamfered(0, D) silhouette(); }

// z of the head's outer top surface at a given x (for seating the antenna)
function top_z(x) = abs(x) <= W / 2 - r_top ? H : H - r_top + sqrt(r_top * r_top - pow(abs(x) - (W / 2 - r_top), 2));

module grille_cut() {  // three shallow rounded slots: the "mouth"
  for (i = [0:2]) translate([0, -0.01, win_z - 17.5 - i * 4]) hull()
    for (sx = [-1, 1]) translate([sx * (7 - i * 1.5), 0, 0]) rotate([-90, 0, 0]) cylinder(d = 2.2, h = 1.0);
}

module ear_sockets() { for (s = [-1, 1]) translate([s * W / 2, ear_y, ear_z]) rotate([0, 90, 0]) cylinder(d = peg_d + 0.3, h = 2 * wall + 2, center = true); }

module antenna_hole() { translate([ant_x, D / 2 + 6, top_z(ant_x) - wall - 1]) cylinder(d = 3.3, h = wall + 3); }

module cavity() { ext(wall, D - wall) silhouette(wall); }

module window() {
  hull() {  // straight cut + 45° chamfer opening toward the viewer
    translate([-win_w / 2, wall - 0.5, win_z - win_h / 2]) cube([win_w, 1, win_h]);
    translate([-win_w / 2 - 1.5, -0.01, win_z - win_h / 2 - 1.5]) cube([win_w + 3, 0.01, win_h + 3]);
  }
  translate([-win_w / 2, -1, win_z - win_h / 2]) cube([win_w, wall + 2, win_h]);
}

// Dovetail profile in (x, z): as wide as the clip at the top, both flanks lean in 45° toward the base.
// The clip prints on its -x side. A dovetail narrower than the clip would have its lower flank start in
// mid-air there; this one's lower flank starts on the plate, with the straight part of the flank
// (tongue_h - tongue_u wide) as its first layer, and grows from it as an ordinary 45° overhang.
// grow widens the profile (the slot), blunt takes the knife edge off the slot's two lips.
module dovetail2d(grow = 0, extra = 0, blunt = 0) {
  w1 = clip_w / 2 + grow;  w0 = w1 - tongue_u + blunt;  top = tongue_h + grow;
  polygon([[-w0, -extra], [-w0, blunt], [-w1, tongue_u], [-w1, top], [w1, top], [w1, tongue_u], [w0, blunt], [w0, -extra]]);
}

module shell() {
  difference() {
    head_solid();
    cavity();
    window();
    if (grille) grille_cut();
    ear_sockets();
    antenna_hole();
  }
}

// ------------------------------------------------------------------ front shell

// Seats and pins for the display. The PCB rests on the four seats, a little further back than the
// glass is thick, so the glass never touches the face. The pins only locate it; the frame holds it.
module display_seats() {
  for (sx = [-1, 1], sz = [-1, 1]) translate([sx * hole_dx / 2, wall - 0.01, pcb_z + sz * hole_dz / 2]) {
    intersection() {
      rotate([-90, 0, 0]) cylinder(d = 3.4, h = boss_h + 0.01);
      // flat toward the glass: its edge is only 2 mm from the hole center
      translate([-3, 0, sz > 0 ? -(hole_dz - glass_h) / 2 + 0.4 : -3]) cube([6, boss_h + 1, 3 + (hole_dz - glass_h) / 2 - 0.4]);
    }
    rotate([-90, 0, 0]) cylinder(d = hole_d - 0.4, h = boss_h + pcb_t + 1.6);
    translate([0, boss_h + pcb_t + 1.6, 0]) rotate([-90, 0, 0]) cylinder(d1 = hole_d - 0.4, d2 = hole_d - 1.0, h = 0.4);
  }
}

frame_xa = W / 2 - wall - 2.4;           // outer face of the frame's spring arms
frame_yb = pcb_y1 + frame_t;             // back face of the frame
catch_x  = frame_xa + frame_e + 0.2;     // inner face of the catch ribs
catch_y  = frame_yb - 0.2 - frame_pre;   // tip of the catch

// Catch ribs on the side walls. The frame's barbs snap under the 45° lip.
module display_catches() {
  for (s = [-1, 1]) scale([s, 1, 1]) translate([0, 0, pcb_z - 7.5]) linear_extrude(12) polygon([
    [W / 2 - wall + 0.5, wall - 0.01], [catch_x, wall - 0.01], [catch_x, catch_y - frame_e],
    [catch_x - frame_e, catch_y], [catch_x - frame_e, catch_y + 0.2], [catch_x, catch_y + 0.2 + frame_e / tan(35)], [W / 2 - wall + 0.5, catch_y + frame_e / tan(35) + 2.6]]);
}

// Keeper fin: hangs from the roof and ends just in front of the Nano's antenna end, between the pin
// rows. With the case closed the board can't swing out of its seats. Its front edge is a 45° slope
// so it prints without support; the top is cut low so the roof latch band can flex above it.
fin_z0 = nano_z1 - 2.0;                  // bottom edge: just above the last header pins
fin_z1 = H - skirt_in - skirt_t - latch_e - 0.6;
module keeper_fin() {
  y1 = nano_yp - 0.4;  ys = split_y - skirt_h - 0.4;  top = H - wall + 0.5;
  ext_x(-1.2, 1.2) polygon([[ys - (top - fin_z0), top], [ys, fin_z0], [y1, fin_z0], [y1, fin_z1], [ys, fin_z1], [ys, top]]);
}

// Grooves for the latch bumps. The face toward the seam is 45°: it prints as an overhang and it lets
// the bump ride back out when you pry the case open.
module latch_grooves() {
  d = latch_e + 0.15;  ya = latch_ya();
  for (l = LATCHES) on_wall(l[0], wall + 0.01, l[1], latch_w + 1)
    polygon([[-0.02, ya - 2.0 - d], [d, ya - 2.0], [d, ya + latch_e - latch_draw - d], [-0.02, ya + latch_e - latch_draw + 0.02]]);
}

// Detent for the clip: a bump under the spring band behind the slot's roof. The tongue lifts it on
// the way in (30° ramp); once home it drops behind a step in the tongue (45° ramp, so a firm pull
// gets the clip back out). One layer of flat tip, so it prints at full height.
module clip_bump() {
  bh = tongue_c + clip_e;  y1 = cbump_y0 + bh;  y2 = y1 + 0.2 + bh / tan(30);
  ext_x(-clip_bump_w / 2, clip_bump_w / 2)
    polygon([[cbump_y0, slot_zc + 0.1], [cbump_y0, slot_zc], [y1, slot_zc - bh], [y1 + 0.2, slot_zc - bh], [y2, slot_zc], [y2, slot_zc + 0.1]]);
}

module front_shell() {
  difference() {
    union() {
      intersection() { shell(); translate([-W, -1, -1]) cube([2 * W, split_y + 1, H + 20]); }
      display_seats();
      display_catches();
      keeper_fin();
      // floor block around the dovetail slot: a column on each side and a roof over the tongue
      box([-slot_hw - 2.5, wall, 0], [slot_hw + 2.5, slot_y, block_z]);
    }
    // dovetail slot, open at the back (the back cover's floor tab closes it)
    ext(slot_y0, slot_y + 1) dovetail2d(grow = tongue_c, extra = 1, blunt = 0.3);
    if (clip_detent) {
      // behind the roof sits a spring band: it prints as a bridge between the two columns and flexes
      // along its layers. A window in front of it, nothing above it and nothing behind it leave it free.
      box([-slot_hw, cband_y0 - 1.2, slot_zc - 0.01], [slot_hw, cband_y0, block_z + 1]);
      box([-slot_hw, cband_y0 - 0.01, slot_zc + clip_band_t], [slot_hw, slot_y + 1, block_z + 1]);
      box([-slot_hw, cband_y0 + clip_band_h, slot_zc - 0.01], [slot_hw, slot_y + 1, block_z + 1]);
    }
    // notch in the floor for the back cover's tab; the clip's tongue goes in through it
    box([-tab_w / 2 - tol, slot_y, -1], [tab_w / 2 + tol, split_y + 1, tab_h + tol]);
    latch_grooves();
  }
  if (clip_detent) clip_bump();
}

// ------------------------------------------------------------------ back cover

// Lip that slides inside the front shell. It stands on a thicker rim, which starts with a 45° slope.
module cover_lip() {
  difference() {
    union() {
      ext(split_y - skirt_h, split_y + 0.01) difference() { silhouette(skirt_in); silhouette(skirt_in + skirt_t); }
      difference() {
        ext(split_y, split_y + 3) silhouette(wall - 0.01);
        hull() {
          ext(split_y - 0.1, split_y + 1.5) silhouette(skirt_in + skirt_t);
          ext(split_y + 1.5 + tol + skirt_t, split_y + 3.1) silhouette(wall);
        }
      }
    }
    // no lip where the floor tab is, no lip and no rim under the Nano
    box([-tab_w / 2, split_y - skirt_h - 1, wall - 0.5], [tab_w / 2, split_y, 8]);
    box([-nano_gap, split_y - skirt_h - 1, wall - 0.5], [nano_gap, split_y + 4, 8]);
    for (l = LATCHES) {
      // window under each spring band: the band prints as a bridge and flexes along its layers
      on_wall(l[0], skirt_in, l[1], l[2]) polygon([[-skirt_t - 0.5, split_y - skirt_h + band_h], [0.2, split_y - skirt_h + band_h], [0.2, split_y], [-skirt_t - 0.5, split_y]]);
      // thin the band from the inside
      on_wall(l[0], skirt_in, l[1], l[2]) polygon([[-skirt_t - 0.5, split_y - skirt_h - 0.1], [-band_t, split_y - skirt_h - 0.1], [-band_t, split_y - skirt_h + band_h + 0.01], [-skirt_t - 0.5, split_y - skirt_h + band_h + 0.01]]);
    }
  }
  // latch bumps: a gentle ramp going in, 45° coming out, and one layer of flat tip so it prints at full height
  y0 = max(latch_ya() - 0.2 - bump_h / tan(30), split_y - skirt_h);
  for (l = LATCHES) on_wall(l[0], skirt_in, l[1], latch_w)
    polygon([[-0.1, y0], [0, y0], [bump_h, latch_ya() - 0.2], [bump_h, latch_ya()], [0, latch_ya() + bump_h], [-0.1, latch_ya() + bump_h + 0.1]]);
}

// Floor tab: fills the notch in the front shell's floor and closes the end of the clip's dovetail slot.
// Its top steps down to the rim's height at the seam, so in the print it grows out of the rim at 45°.
module floor_tab() {
  zr = skirt_in + skirt_t - 0.05;   // just under the top of the rim
  hull() {
    box([-tab_w / 2, slot_y + 0.75, 0], [tab_w / 2, split_y - (tab_h - zr), tab_h]);
    box([-tab_w / 2 + 0.6, slot_y + 0.15, 0], [tab_w / 2 - 0.6, split_y - (tab_h - zr), tab_h - 0.6]);
    box([-tab_w / 2, slot_y + 0.75, 0], [tab_w / 2, split_y + 0.01, zr]);
  }
}

// Nano ESP32 mount. The board stands upright, components toward the back wall, USB-C down.
//   seats      under the four corner holes: the only spots clear of solder joints, LEDs and the module
//   end stops  under the USB end and above the antenna end: they take the push and pull of the USB plug
//   bar        a fixed bridge over the pin side of the USB end: tilt the board to tuck it under
//   fingers    two thin posts with a 0.25 mm detent nub each: the antenna end clicks in between them
module nano_mount() {
  xe = nano_w / 2 + nano_c;          // inner face of the side fences
  yb = D - wall + 0.01;              // back wall
  bar_y1 = nano_yp - 0.4;            // back of the bar (0.4 above the board: bridges sag a little)
  for (s = [-1, 1]) scale([s, 1, 1]) {
    box([nano_w / 2 - 2.0, nano_ys, wall - 0.01], [xe + 1.6, yb, nano_z0 + 2.3]);                 // bottom seat
    box([usb_w / 2 + 0.15, bar_y1 - 0.01, wall - 0.01], [xe + 1.6, yb, nano_z0 - 0.15]);          // bottom end stop
    box([xe, bar_y1 - 0.01, wall - 0.01], [xe + 1.6, yb, nano_z0 + 4]);                           // side fence
    box([nano_w / 2 - 2.6, nano_ys, nano_z1 - 2.2], [nano_w / 2 - 0.6, yb, nano_z1 + nano_c + 0.01]);  // top seat
    box([nano_w / 2 - 3.3, nano_yp + 0.3, nano_z1 + nano_c], [nano_w / 2 - 0.3, yb, H - wall + 0.5]);  // top end stop, tied into the roof
    if (detent) {
      xf = nano_w / 2 + 0.15;
      box([xf, nano_yp - 1.4, nano_z1 - 3.0], [xf + 0.85, yb, nano_z1 - 0.2]);
      translate([0, 0, nano_z1 - 2.2]) linear_extrude(2.0)
        polygon([[xf + 0.01, nano_yp + 0.15], [xf - 0.4, nano_yp - 0.25], [xf + 0.01, nano_yp - 0.65]]);
    }
  }
  // bar; the edge the board slides past is chamfered, so it goes in at any tilt up to about 15°
  ext_x(-xe - 1.6, xe + 1.6) polygon([[bar_y1 - 2.0, wall - 0.01], [bar_y1, wall - 0.01], [bar_y1, nano_z0 + 1.3], [bar_y1 - 0.5, nano_z0 + 1.8], [bar_y1 - 2.0, nano_z0 + 1.8]]);
}

// Slot in the floor for the USB-C plug, centered on the receptacle. It stops at the back wall.
module usb_slot() {
  intersection() {
    translate([0, nano_ys + 1.63, 0]) hull()
      for (s = [-1, 1]) translate([s * (usb_w / 2 - usb_h / 2), 0, -1]) cylinder(d = usb_h, h = wall + 1.01);
    box([-W, 0, -2], [W, D - wall, wall + 0.01]);
  }
}

module back_shell() {
  difference() {
    union() {
      intersection() { shell(); translate([-W, split_y, -1]) cube([2 * W, D, H + 20]); }
      cover_lip();
      floor_tab();
      nano_mount();
    }
    usb_slot();
    // screwdriver notches under the head, at the seam, just outside the floor tab: twist to open the case
    for (s = [-1, 1]) box([s * (tab_w / 2 + 2.75) - 2, split_y - 0.01, -0.01], [s * (tab_w / 2 + 2.75) + 2, split_y + 1.6, 1.2]);
  }
}

// ------------------------------------------------------------------ display frame

// Flat U around the display PCB with four corner tabs that press on the mounting-hole pads, and
// four spring arms whose barbs snap under the catch ribs. Open at the top: the header and its jumpers
// stay free, and the frame passes under the keeper fin on its way in. Prints flat, PCB side down.
module display_frame() {
  hw = pcb_w / 2 + 0.4;              // inner opening
  xo = hw + 1.85;                    // side members
  zt = hw + 0.1;                     // top end of the side members
  zbi = -(pcb_w / 2 + 1.0);          // bottom bar: 1 mm below the PCB, clear of the flex cable's bend
  zb = zbi - 2.5;
  xa = frame_xa;
  zm = (zt + zb) / 2;                // the two arms on each side meet here
  ext(pcb_y1, frame_yb) translate([0, pcb_z]) difference() {
    union() {
      difference() { translate([-xo, zb]) square([2 * xo, zt - zb]); translate([-hw, zbi]) square([2 * hw, zt - zbi + 1]); }
      for (sx = [-1, 1]) scale([sx, 1]) {
        // corner tabs: a 2 mm ring around each pin, joined to the corner (the flex cable passes 2.2 mm from the lower holes)
        hull() { translate([hole_dx / 2, hole_dz / 2]) circle(2.0); translate([11, 12]) square([hw + 0.1 - 11, zt - 12]); }
        hull() { translate([hole_dx / 2, -hole_dz / 2]) circle(2.0); translate([11, zbi - 0.1]) square([hw + 0.1 - 11, -12 - zbi + 0.1]); }
        // spring arms, rooted at the top and bottom corners, tips at mid-height
        translate([xo - 0.1, zt - 3]) square([xa - xo + 0.1, 3]);
        translate([xa - frame_arm, zm + 0.5]) square([frame_arm, zt - zm - 0.5]);
        translate([xo - 0.1, zb]) square([xa - xo + 0.1, 3]);
        translate([xa - frame_arm, zb]) square([frame_arm, zm - 0.5 - zb]);
      }
    }
    for (sx = [-1, 1], sz = [-1, 1]) translate([sx * hole_dx / 2, sz * hole_dz / 2]) circle(d = hole_d + 0.2);
  }
  // barbs: 45° on the back so they wedge under the catch ribs and take up any slack
  for (sx = [-1, 1], z0 = [zm + 0.5, zm - 4.5]) scale([sx, 1, 1]) translate([0, 0, pcb_z + z0]) linear_extrude(4) polygon([
    [xa - 0.01, pcb_y1], [xa + frame_e - 0.3, pcb_y1], [xa + frame_e, pcb_y1 + 0.3], [xa + frame_e, frame_yb - frame_e], [xa - 0.01, frame_yb]]);
}

// ------------------------------------------------------------------ clip

module clip_profile() {  // in (y, z), z = 0 is the head bottom / top of the clip plate
  T = monitor_t;
  translate([-lip_t, -plate_t]) square([T + arm_t + lip_t, plate_t]);                  // plate
  translate([-lip_t, -plate_t - 2]) square([lip_t, 2.01]);                             // lip root
  hull() {                                                                              // back arm, leaning in
    translate([T, -plate_t - 0.01]) square([arm_t, 0.02]);
    translate([T - grip, -plate_t - arm_drop]) square([arm_t, 0.02]);
  }
  translate([T - grip + 0.2, -plate_t - arm_drop + 2.5]) circle(1.4);                   // grip bump
  translate([T + arm_t - 0.01, -plate_t]) polygon([[0, 0], [0, -6], [3, 0]]);            // gusset
}

// Fingers over the front bezel: one full-width tab with a 90° V notch between the two fingers.
// The clip prints on its side (x up), so every face that looks down is either on the bed or at 45°:
// the notch and the outer corners are 45° chamfers. Round fingertips would start in mid-air.
module fingers() {
  w = clip_w / 2;
  z0 = -plate_t - 1;             // overlaps the lip root
  zb = -plate_t - lip_drop;      // fingertips
  c = min(3.5, lip_drop - 1.5);  // outer corner chamfer, and the notch depth
  rotate([90, 0, 0]) linear_extrude(lip_t) polygon([
    [-w, z0], [w, z0], [w, zb + c], [w - c, zb], [c, zb], [0, zb + c], [-c, zb], [-(w - c), zb], [-w, zb + c]]);
}

// Dovetail tongue on top of the plate. The front corners are chamfered so it finds its way into the slot.
// The channel in its top, open to the back, ends in the step that the detent bump drops behind.
module tongue() {
  w = clip_w / 2;  c = 0.6;  d = 0.8;  gw = clip_bump_w / 2 + 1;
  yg = cbump_y0 + (slot_zc - tongue_h) + clip_draw;   // top of the step's 45° wall
  difference() {
    intersection() {
      ext(tongue_y0, tongue_y1) dovetail2d(extra = 0.01);
      translate([0, 0, -1]) linear_extrude(tongue_h + 2)
        polygon([[-w + c, tongue_y0], [w - c, tongue_y0], [w, tongue_y0 + c], [w, tongue_y1], [-w, tongue_y1], [-w, tongue_y0 + c]]);
      ext_x(-w, w) polygon([[tongue_y0, -1], [tongue_y0, tongue_h - c], [tongue_y0 + c, tongue_h], [tongue_y1, tongue_h], [tongue_y1, -1]]);
    }
    // the channel is only as wide as the bump, and its sides are 45°: the upper one is an overhang in the print
    if (clip_detent) intersection() {
      ext_x(-w, w) polygon([[yg - 1, tongue_h + 1], [yg + d, tongue_h - d], [tongue_y1 + 1, tongue_h - d], [tongue_y1 + 1, tongue_h + 1]]);
      ext(0, slot_y + 1) polygon([[-gw - d - 1, tongue_h + 1], [-gw, tongue_h - d], [gw, tongue_h - d], [gw + d + 1, tongue_h + 1]]);
    }
  }
}

module clip() {
  translate([-clip_w / 2, 0, 0]) rotate([90, 0, 90]) linear_extrude(clip_w) clip_profile();
  fingers();
  tongue();
}

// ------------------------------------------------------------------ accent parts

module ear() {  // cup with a chamfered rim and a ring groove; peg presses into the side socket
  // the face prints on the bed, so it stays flat: groove instead of a raised ring, chamfer instead of a fillet
  difference() {
    rotate_extrude() polygon([[0, 0], [ear_d / 2, 0], [ear_d / 2, ear_t - 1.2], [ear_d / 2 - 1.2, ear_t], [0, ear_t]]);
    translate([0, 0, ear_t - 0.6]) difference() { cylinder(d = ear_d - 7, h = 1); cylinder(d = ear_d - 10, h = 3, center = true); }
  }
  translate([0, 0, -peg_l]) cylinder(d = peg_d, h = peg_l + 0.01);
}

module antenna() {  // rod + ball, cone underneath so it prints standing up
  cylinder(d = 3, h = ant_h + wall + 1);
  translate([0, 0, ant_h + wall + 1 + ant_ball / 2 - 1]) {
    sphere(d = ant_ball);
    translate([0, 0, -ant_ball / 2 - 1]) cylinder(d1 = 3, d2 = ant_ball * 0.7, h = ant_ball / 2);
  }
}

module accents_in_place(sink = 0.01) {   // sink: overlap with the head, so previews show no seam
  for (s = [-1, 1]) translate([s * (W / 2 - sink), ear_y, ear_z]) rotate([0, s * 90, 0]) ear();
  translate([ant_x, D / 2 + 6, top_z(ant_x) - wall - 1]) antenna();
}

// ------------------------------------------------------------------ electronics (not printed)
// Solid envelopes of the real parts, from the datasheets. The views show them, and view = "check"
// intersects them with the printed parts to prove nothing collides.

// Arduino Nano ESP32 with soldered headers. JP1 (3V3, A4, A5, GND) is the row on the -x side.
module nano_env(jumpers = true, plug = true) {
  row = [3.81, 3.81 + 14 * 2.54];   // first and last pin, measured from the USB end
  translate([0, nano_yp, nano_z0]) {
    color("#1f8a8a") box([-nano_w / 2, 0, 0], [nano_w / 2, nano_t, nano_l]);
    color("#bbb") box([-4.6, nano_t, -nano_lift], [4.6, nano_t + 3.3, 6.4]);                       // USB-C receptacle
    color("#ccc") box([-5.3, nano_t, nano_l - 14.4], [5.3, nano_t + 2.0, nano_l]);                 // NORA-W106 module
    color("#333") box([-5.5, nano_t, 6.4], [5.5, nano_t + 2.2, nano_l - 14.4]);                    // button, RGB LED, regulators
    color("#3c3") for (s = [-1, 1]) box([s * 5.9 - 0.6, nano_t, 0.4], [s * 5.9 + 0.6, nano_t + 0.8, 2.4]);  // LEDs beside the USB connector
    for (s = [-1, 1]) {
      color("#222") box([s * 7.62 - 1.27, -2.54, row[0] - 1.27], [s * 7.62 + 1.27, 0, row[1] + 1.27]);       // header strip
      color("#da3") box([s * 7.62 - 0.32, -pin_len, row[0] - 0.32], [s * 7.62 + 0.32, 0, row[1] + 0.32]);    // pins
      color("#999") box([s * 7.62 - 0.9, nano_t, row[0] - 0.9], [s * 7.62 + 0.9, nano_t + 2.0, row[1] + 0.9]); // solder joints
    }
    if (jumpers) color("#444") for (n = [2, 8, 9, 14])   // 3V3, A4, A5, GND
      box([-7.62 - 1.3, -2.54 - 14, row[0] + (n - 1) * 2.54 - 1.3], [-7.62 + 1.3, -2.54, row[0] + (n - 1) * 2.54 + 1.3]);
    if (plug) color("#666") translate([0, nano_t + 1.63, -nano_lift - 18]) hull()                                // slim plug: 12.4 x 6.5
      for (s = [-1, 1]) translate([s * (6.2 - 3.25), 0, 0]) cylinder(d = 6.5, h = 18);
  }
}

// the Nano on its way in: tilted about the bottom edge of its seats, pulled out along its length
module nano_posed() {
  translate([0, nano_ys, nano_z0]) rotate([pose_tilt, 0, 0]) translate([pose_dx, -nano_ys, -nano_z0 + pose_slide + pose_dz]) nano_env(plug = false);
}

// Midas MDOB128064WV-YBI, header at the top
module display_env(jumpers = true) {
  translate([0, pcb_y0, pcb_z]) {
    color("#2a6fb0") difference() {
      box([-pcb_w / 2, 0, -pcb_w / 2], [pcb_w / 2, pcb_t, pcb_w / 2]);
      for (sx = [-1, 1], sz = [-1, 1]) translate([sx * hole_dx / 2, -1, sz * hole_dz / 2]) rotate([-90, 0, 0]) cylinder(d = hole_d, h = pcb_t + 2);
    }
    color("#111") box([-glass_w / 2, -glass_t, -glass_h / 2], [glass_w / 2, 0, glass_h / 2]);
    color("#ffd84a") box([-10.87, -glass_t - 0.02, glass_h / 2 - 2.1 - 2.72], [10.87, -glass_t, glass_h / 2 - 2.1]);            // yellow rows
    color("#5ec8ff") box([-10.87, -glass_t - 0.02, glass_h / 2 - 2.1 - 11.2], [10.87, -glass_t, glass_h / 2 - 2.1 - 2.72]);     // blue rows
    color("#553") box([-7, -glass_t - 0.2, -pcb_w / 2 + 0.2], [7, pcb_t + 0.8, -glass_h / 2 + 4.5]);        // flex cable bend + shading tape
    color("#333") box([-8.3, pcb_t, -11], [8.3, pcb_t + 1.5, 9.8]);                                         // component area
    color("#333") box([-10.2, pcb_t, -7.4], [10.2, pcb_t + 0.8, -4.1]);                                     // flex solder row
    color("#999") box([-4.6, -1.0, 12 - 0.8], [4.6, 0, 12 + 0.8]);                                          // header solder joints
    color("#222") box([-5.08, pcb_t, 12 - 1.27], [5.08, pcb_t + 2.54, 12 + 1.27]);                          // header strip
    color("#da3") box([-4.2, pcb_t, 12 - 0.32], [4.2, pcb_t + 7.5, 12 + 0.32]);                             // pins
    if (jumpers) color("#444") box([-5.2, pcb_t + 2.54, 12 - 1.3], [5.2, pcb_t + 2.54 + 14, 12 + 1.3]);     // jumper housings
  }
}

module ghost_monitor() {
  color("#9a9a9a", 0.35) translate([-80, 0, -plate_t - 90]) cube([160, monitor_t, 90]);
}

// ------------------------------------------------------------------ fit-test coupons
// Slices of the real parts: small, quick prints to try the fits before printing the head.

// the Nano mount: a strip of the back wall (thinned to 1 mm) with the floor (USB slot) and the roof
module fit_nano() intersection() { back_shell(); box([-12.5, split_y - 1.6, -1], [12.5, D - 1, H + 1]); }

// the face around the window, with the display seats and the catch ribs (use it with the display frame)
module fit_display() intersection() { front_shell(); box([-W, -1, 11], [W, 9.6, 48.6]); }

// the front shell's rim: latch grooves and the floor notch
module fit_seam_front() intersection() { front_shell(); box([-W, split_y - 5.5, -1], [W, D, H + 1]); }

// the back cover's rim: lip, spring bands and the root of the floor tab
module fit_seam_back() intersection() {
  back_shell();
  box([-W, split_y - skirt_h - 1, -1], [W, split_y + 3.2, H + 1]);
  difference() { box([-W, 0, -1], [W, D, H + 1]); ext(-1, D + 1) silhouette(4.6); }
}

// the clip's slot: the floor block with the dovetail and the spring band (try it with the real clip)
module fit_clip_slot() intersection() { front_shell(); box([-slot_hw - 3.5, wall + 0.4, -1], [slot_hw + 3.5, slot_y, block_z + 0.01]); }

// ------------------------------------------------------------------ views

HEAD = "#2c2f36";  CLIP = "#d97757";  CUT = "#80868f";  FRAME = "#5a6270";

// keeps the half below `at` on the given axis (render.sh renders these with --render so the cut faces keep their color)
module keep(axis, at) intersection() {
  children();
  if (axis == "x") translate([at - 400, -200, -200]) cube(400);
  if (axis == "y") translate([-200, at - 400, -200]) cube(400);
  if (axis == "z") translate([-200, -200, at - 400]) cube(400);
}

module printed_parts() { front_shell(); back_shell(); display_frame(); }

module to_print_front() { rotate([90, 0, 0]) children(); }                            // face on the plate
module to_print_back()  { translate([0, 0, D]) rotate([-90, 0, 0]) children(); }      // back on the plate

module section(axis, at) {   // lighter than HEAD so the walls read against the inside
  color(CUT) keep(axis, at) front_shell();
  color("#b8ad98") keep(axis, at) back_shell();   // a different tone, so the seam and the latches read
  color("#d9a441") keep(axis, at) display_frame();
  color(CLIP) keep(axis, at) clip();
  keep(axis, at) display_env();
  keep(axis, at) nano_env();
}

// a thin slice of the printed parts, between a and b on the given axis: a true cross-section, nothing behind it
module slice(axis, a, b) {
  module cut() intersection() {
    children();
    if (axis == "x") box([a, -200, -200], [b, 200, 200]);
    if (axis == "y") box([-200, a, -200], [200, b, 200]);
  }
  color(CUT) cut() front_shell();
  color("#b8ad98") cut() back_shell();
  color(CLIP) cut() clip();
}

if (view == "assembly") {
  color(HEAD) front_shell();
  color(HEAD) back_shell();
  color(CLIP) clip();
  color(CLIP) accents_in_place();
  display_env();
  ghost_monitor();
} else if (view == "exploded") {
  color(HEAD) translate([0, -104, 0]) front_shell();
  translate([0, -40, 0]) display_env(jumpers = false);
  color("#d9a441") translate([0, -20, 0]) display_frame();
  color(HEAD) translate([0, 14, 0]) back_shell();
  translate([0, 14, 0]) nano_env(plug = false);
  color(CLIP) translate([0, -104, -24]) clip();
  color(CLIP) for (s = [-1, 1]) translate([s * (W / 2 + 14), -104 + ear_y, ear_z]) rotate([0, s * 90, 0]) ear();
  color(CLIP) translate([ant_x, -104 + D / 2 + 6, top_z(ant_x) + 8]) antenna();
} else if (view == "side") {             // cut through the middle, seen from +x
  section("x", 0);
  ghost_monitor();
} else if (view == "section_nano") {     // cut through one row of the Nano's mounting holes
  section("x", 7.62);
} else if (view == "section_latch") {    // cut through the two side latches, seen from above
  section("z", latch_z);
} else if (view == "section_display") {  // cut through the display frame's upper barbs, seen from above
  section("z", pcb_z + 2.5);
} else if (view == "section_clip") {     // slices across the clip's slot, seen from behind
  slice("y", 9.5, 10);                                         // the dovetail
  translate([0, 0, -13]) slice("y", cbump_y0 + tongue_c + clip_e, cbump_y0 + tongue_c + clip_e + 0.2);   // the spring band, at the tip of its bump
} else if (view == "section_detent") {   // slice along the middle of the clip's slot, seen from +x
  slice("x", -0.5, 0);
} else if (view == "inside_back") {      // the back cover with the Nano in its seats, jumpers on
  color("#b8ad98") back_shell();
  nano_env(plug = false);
} else if (view == "inside_front") {     // the front shell from behind: display, frame, keeper fin
  color(CUT) front_shell();
  color("#d9a441") display_frame();
  display_env(jumpers = false);
} else if (view == "fit_all") {          // the five fit-test coupons and the display frame, as printed
  color(HEAD) {
    translate([-45, 0, -1]) to_print_back() fit_nano();
    translate([0, 30, 0]) to_print_front() fit_display();
    translate([52, 0, 0]) translate([0, 0, -(split_y - 5.5)]) to_print_front() fit_seam_front();
    translate([104, 0, 0]) translate([0, 0, split_y + 3.2 - D]) to_print_back() fit_seam_back();
  }
  color(FRAME) translate([0, -20, -pcb_y1]) to_print_front() display_frame();
  color(HEAD) translate([-50, -22, -(wall + 0.4)]) to_print_front() fit_clip_slot();
} else if (view == "print_front") {
  to_print_front() front_shell();
} else if (view == "print_back") {
  to_print_back() back_shell();
} else if (view == "print_frame") {
  translate([0, 0, -pcb_y1]) to_print_front() display_frame();   // PCB side on the plate
} else if (view == "print_clip") {
  rotate([0, -90, 0]) translate([clip_w / 2, 0, 0]) clip();      // on its side
} else if (view == "print_accents") {
  for (i = [0, 1]) translate([i * (ear_d + 4), 0, ear_t]) rotate([180, 0, 0]) ear();  // face down, peg up
  translate([-ear_d, 0, 0]) antenna();

// fit-test coupons, in their print orientation
} else if (view == "fit_nano") {
  translate([0, 0, -1]) to_print_back() fit_nano();
} else if (view == "fit_display") {
  to_print_front() fit_display();
} else if (view == "fit_seam_front") {
  translate([0, 0, -(split_y - 5.5)]) to_print_front() fit_seam_front();
} else if (view == "fit_seam_back") {
  translate([0, 0, split_y + 3.2 - D]) to_print_back() fit_seam_back();
} else if (view == "fit_clip_slot") {
  translate([0, 0, -(wall + 0.4)]) to_print_front() fit_clip_slot();

// collision checks: each one should come out empty (case/check.sh runs them all)
} else if (view == "check") {
  if (check_what == "nano") intersection() { printed_parts(); nano_env(); }
  if (check_what == "display") intersection() { printed_parts(); display_env(); }
  if (check_what == "electronics") intersection() { nano_env(); display_env(); }
  if (check_what == "shells") intersection() { front_shell(); back_shell(); }
  if (check_what == "frame") intersection() { front_shell(); display_frame(); }
  if (check_what == "clip") intersection() { union() { printed_parts(); nano_env(plug = false); display_env(); } clip(); }
  if (check_what == "clip_path") intersection() { front_shell(); translate([pose_dx, pose_clip, pose_dz]) clip(); }
  if (check_what == "accents") intersection() { union() { front_shell(); back_shell(); } accents_in_place(sink = 0); }
  if (check_what == "nano_path") intersection() { back_shell(); nano_posed(); }
  if (check_what == "close_path") intersection() {
    union() { front_shell(); display_frame(); display_env(); clip(); }
    translate([0, pose_open, 0]) { back_shell(); nano_env(plug = false); }
  }
  if (check_what == "frame_path") intersection() {
    union() { front_shell(); display_env(jumpers = false); }
    translate([0, pose_frame, 0]) display_frame();
  }
}
