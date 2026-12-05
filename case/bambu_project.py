#!/usr/bin/env python3
"""Packs the case STLs into two Bambu Studio projects in build/case, then runs case/export.sh, which copies
the projects and the STLs into case/print (the committed folder) when the build has no overrides.

claude_buddy.3mf: two plates, one per color, so an A1 without an AMS prints plate 1, swaps the spool, prints plate 2:
  plate 1  dark    front shell + back cover + display frame
  plate 2  orange  clip + ears + antenna
claude_buddy_fit_test.3mf: four small plates of fit-test coupons (Nano mount, display mount, shell latches, clip slot).
Printer, process and filament settings are Bambu's own A1 0.4 mm presets, plus a few overrides (OVERRIDES).

Bambu Studio's command line doesn't follow a preset's "inherits"/"include" chain, so this script resolves
the chain itself and hands it complete presets. Run case/render.sh first (make case does both).
"""
import json
import os
import subprocess
import sys
import tempfile
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "build", "case")
EXPORT = os.path.join(ROOT, "case", "export.sh")
APP = "/Applications/BambuStudio.app"
CLI = os.path.join(APP, "Contents/MacOS/BambuStudio")
PROFILES = os.path.join(APP, "Contents/Resources/profiles/BBL")

MACHINE = "Bambu Lab A1 0.4 nozzle"
PROCESS = "0.20mm Standard @BBL A1"
FILAMENT = "Bambu PLA Basic @BBL A1"
DARK, ORANGE = "#2C2F36", "#D97757"
BED = "Textured PEI Plate"  # the front shell prints face down: the plate's texture becomes the face

# changes to the stock presets (see docs/03-case.md)
OVERRIDES = {"wall_loops": "3", "sparse_infill_density": "15%"}

# project file -> plates; each object is (STL in build/case, object name in Bambu Studio, filament slot, per-object settings)
PROJECTS = {
    "claude_buddy.3mf": [
        ("Head - dark", [
            ("buddy_front.stl", "front shell", 1, {}),
            ("buddy_back.stl", "back cover", 1, {}),
            ("buddy_frame.stl", "display frame", 1, {}),
        ]),
        ("Clip + accents - orange", [
            ("buddy_clip.stl", "clip", 2, {"wall_loops": "4"}),   # the arm has to flex: more walls
            ("buddy_accents.stl", "ears + antenna", 2, {}),
        ]),
    ],
    "claude_buddy_fit_test.3mf": [   # one plate per fit, so each can be printed (and reprinted) on its own
        ("Fit 1 - Nano mount", [
            ("fit_nano.stl", "fit test - Nano mount", 1, {}),
        ]),
        ("Fit 2 - display mount", [
            ("fit_display.stl", "fit test - display mount", 1, {}),
            ("buddy_frame.stl", "display frame", 1, {}),          # the real part: keep it for the head
        ]),
        ("Fit 3 - shell latches", [
            ("fit_seam_front.stl", "fit test - front rim", 1, {}),
            ("fit_seam_back.stl", "fit test - back rim", 1, {}),
        ]),
        ("Fit 4 - clip slot", [
            ("fit_clip_slot.stl", "fit test - clip slot", 1, {}),         # try it with the real clip
        ]),
    ],
}


def resolve(kind, name):
    """A system preset with its whole inherits chain and its includes merged in."""
    chain = []
    while name:
        with open(os.path.join(PROFILES, kind, name + ".json")) as f:
            preset = json.load(f)
        chain.append(preset)
        name = preset.get("inherits")
    merged = {}
    for preset in reversed(chain):  # root first, so children win
        merged.update(preset)
    for inc in chain[0].get("include", []):
        with open(os.path.join(PROFILES, kind, inc + ".json")) as f:
            merged.update({k: v for k, v in json.load(f).items() if k not in ("name", "instantiation")})
    for k in ("inherits", "include"):
        merged.pop(k, None)
    merged["name"] = chain[0]["name"]
    merged["from"] = "system"
    return merged


def write(path, data):
    with open(path, "w") as f:
        json.dump(data, f, indent=2)


def patch_settings(project):
    """Fixes up the project-wide settings the command line can't set."""
    name = "Metadata/project_settings.config"
    with zipfile.ZipFile(project) as z:
        entries = [(info, z.read(info.filename)) for info in z.infolist()]
    settings = json.loads(next(data for info, data in entries if info.filename == name))
    settings["curr_bed_type"] = BED  # each plate already says so; this is the default shown in the toolbar
    # [process, filament 1, filament 2, printer]: lets Bambu Studio show the process preset as modified
    settings["different_settings_to_system"][0] = ";".join(sorted(OVERRIDES))
    tmp = project + ".tmp"
    with zipfile.ZipFile(tmp, "w") as z:
        for info, data in entries:
            if info.filename == name:
                data = json.dumps(settings, indent=4).encode()
            z.writestr(info, data)
    os.replace(tmp, project)
    return settings


def build(project, plates_spec, tmp, presets, filaments):
    # the object name comes from the file name, so link each STL under its display name
    links = os.path.join(tmp, os.path.splitext(os.path.basename(project))[0])
    os.mkdir(links)
    plates = []
    for plate_name, objs in plates_spec:
        objects = []
        for stl, name, slot, params in objs:
            link = os.path.join(links, name + ".stl")
            os.symlink(os.path.join(OUT, stl), link)
            # assemble_index -1: a standalone object (equal indices would be merged into one)
            objects.append({"path": link, "count": 1, "filaments": [slot],
                            "assemble_index": [-1], "print_params": params})
        plates.append({"plate_name": plate_name, "need_arrange": True,
                       "plate_params": {"curr_bed_type": BED}, "objects": objects})
    assemble = os.path.join(links, "assemble.json")
    write(assemble, {"plates": plates})

    cmd = [CLI, "--debug", "1",
           "--load-settings", presets,
           "--load-filaments", ";".join(filaments),
           "--load-assemble-list", assemble,
           "--export-3mf", project]
    run = subprocess.run(cmd, capture_output=True, text=True, cwd=links)  # it drops a result.json in cwd
    if run.returncode != 0 or not os.path.exists(project):
        sys.stderr.write(run.stdout[-3000:] + run.stderr[-3000:])
        sys.exit(f"Bambu Studio failed (exit {run.returncode})")

    settings = patch_settings(project)
    with zipfile.ZipFile(project) as z:
        n_plates = z.read("Metadata/model_settings.config").decode().count("<plate>")
    print(f"{os.path.relpath(project, ROOT)}: {n_plates} plate{'s' if n_plates != 1 else ''}, "
          f"{settings['printer_settings_id']}, {settings['print_settings_id']}, "
          f"bed {settings['printable_area'][2]}, {settings['curr_bed_type']}")


def main():
    if os.path.exists(CLI):
        build_all()
    else:
        print("Bambu Studio not found in /Applications: skipping the .3mf projects (the STLs are in build/case)")
    sys.stdout.flush()  # keep this script's lines ahead of export.sh's
    subprocess.run([EXPORT], check=True)


def build_all():
    missing = sorted({stl for plates in PROJECTS.values() for _, objs in plates for stl, *_ in objs
                      if not os.path.exists(os.path.join(OUT, stl))})
    if missing:
        sys.exit(f"missing {', '.join(missing)}: run case/render.sh first")

    with tempfile.TemporaryDirectory(prefix="bambu-") as tmp:
        machine = resolve("machine", MACHINE)
        process = resolve("process", PROCESS)
        process.update(OVERRIDES)
        filaments = []
        for i, colour in enumerate([DARK, ORANGE], 1):
            fil = resolve("filament", FILAMENT)
            fil["filament_colour"] = [colour]
            filaments.append(os.path.join(tmp, f"filament{i}.json"))
            write(filaments[-1], fil)
        write(os.path.join(tmp, "machine.json"), machine)
        write(os.path.join(tmp, "process.json"), process)
        presets = f"{tmp}/machine.json;{tmp}/process.json"
        for name, plates_spec in PROJECTS.items():
            build(os.path.join(OUT, name), plates_spec, tmp, presets, filaments)


if __name__ == "__main__":
    main()
