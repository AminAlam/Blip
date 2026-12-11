# Blip — build helpers
#
# Installing: ./install.sh (see INSTALL.md) wraps these with checks, the hooks and a service.
#
# No hardware needed (Node 20+; the app also needs the Xcode command line tools):
#   make app        build + install the menu bar app (runs the bridge, starts at login)
#   make bridge     run the bridge + control panel by hand (http://127.0.0.1:7337)
#   make site       the public page, with the phone app's demo inside: build/site (docs/site.md;
#                   "make site SERVE=7441" also serves it, at http://localhost:7441/Blip/)
#
# For the buddy (needs arduino-cli):
#   make            compile the buddy firmware
#   make upload     compile + flash (auto-detects the Nano ESP32's USB port)
#   make monitor    open the serial monitor at 115200 (stop the bridge first: one port, one owner)
#   make ports      list connected boards
#   make screens    draw every screen with the simulator (the firmware compiled for the Mac): build/sim/screens
#   make wasm       the virtual buddy: the firmware compiled to WebAssembly, into bridge/buddy.wasm, which
#                   the bridge runs to show the buddy's screen without one (and relay/app/buddy.wasm, the
#                   same file, for the web app). Run it after changing the firmware, and commit the result.
#                   Needs the WASI SDK: make wasm-sdk fetches it.
#
# For the case (needs OpenSCAD):
#   make case       render the 3D-printed case: preview PNGs, STLs + Bambu Studio projects in build/case,
#                   refreshed into case/print (the files to print) and docs/img/case
#
# For the README's animations (ffmpeg, OpenSCAD, swiftc, the simulator's libraries):
#   make media      rebuild docs/media (tools/make_media.sh; "make media PART=screens|case|app" for one part)
#
# Override:  make upload SKETCH=firmware/hw_test PORT=/dev/cu.usbmodemXXXX   (Linux: PORT=/dev/ttyACM0)

# Espressif's core (3.x): newer BLE stack than Arduino's own 2.0.x fork, and native arm64 esptool.
FQBN   ?= esp32:esp32:nano_nora
SKETCH ?= firmware/buddy
# The board's port: found by arduino-cli, unless given on the command line (make upload PORT=...).
# A PORT from the environment is ignored: web tools often set PORT=3000.
ifneq ($(origin PORT),command line)
  PORT = $(shell arduino-cli board list 2>/dev/null | awk '$$1 ~ /^\/dev\/(cu\.usbmodem|ttyACM)/ && /nano_nora/ {print $$1; exit}')
endif
BUILD  := build/$(notdir $(SKETCH))
WASI_SDK ?= 34

COMPILE_FLAGS :=
UPLOAD_FLAGS  :=

# Apple Silicon without Rosetta 2: Arduino's bundled ctags and dfu-util are x86-only.
#  - ctags only generates auto-prototypes for .ino files; our sketches define functions before
#    use, so a no-op stub is enough.
#  - dfu-util: use Homebrew's native build (brew install dfu-util). Upload properties are
#    flattened from tools.dfu-util.*, hence the bare "path"/"upload.pattern" keys. Upstream
#    dfu-util has no -Q (Arduino-fork flag), so the pattern uses -R (reset into the app) instead.
# With Rosetta installed (softwareupdate --install-rosetta) none of this kicks in.
NO_ROSETTA := $(shell [ "$$(uname -m)" = arm64 ] && ! arch -x86_64 /usr/bin/true 2>/dev/null && echo yes)
ifeq ($(NO_ROSETTA),yes)
  STUB_DIR := $(abspath build/.tools)
  COMPILE_FLAGS += --build-property tools.ctags.path=$(STUB_DIR)
  UPLOAD_FLAGS  += --upload-property path=$(shell brew --prefix 2>/dev/null)/bin
  UPLOAD_FLAGS  += --upload-property 'upload.pattern="{path}/{cmd}" --device {vid.0}:{pid.0} -D "{build.path}/{build.project_name}.bin" -R'
  CTAGS_STUB    := $(STUB_DIR)/ctags
endif

.PHONY: compile upload monitor ports check-port bridge app case screens wasm wasm-sdk media site

compile: $(CTAGS_STUB)
	arduino-cli compile -b $(FQBN) --build-path $(BUILD) $(COMPILE_FLAGS) $(SKETCH)

upload: compile check-port
	arduino-cli upload -b $(FQBN) -p $(PORT) --input-dir $(BUILD) $(UPLOAD_FLAGS) $(SKETCH)

monitor: check-port
	arduino-cli monitor -p $(PORT) -c baudrate=115200

ports:
	arduino-cli board list

app:
	app/build.sh

case:
	case/render.sh
	python3 case/bambu_project.py

screens:
	firmware/sim/build.sh
	python3 tools/screens.py

wasm:
	firmware/sim/wasm.sh

# The WASI SDK (https://github.com/WebAssembly/wasi-sdk/releases), unpacked into build/toolchain, for make wasm.
wasm-sdk:
	@os=$$(uname -s | sed 's/Darwin/macos/;s/Linux/linux/'); arch=$$(uname -m | sed 's/aarch64/arm64/'); \
	name=wasi-sdk-$(WASI_SDK).0-$$arch-$$os; mkdir -p build/toolchain; \
	if [ -d build/toolchain/$$name ]; then echo "already there: build/toolchain/$$name"; exit 0; fi; \
	echo "==> downloading $$name"; \
	curl -fL "https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-$(WASI_SDK)/$$name.tar.gz" | tar xz -C build/toolchain && \
	echo "build/toolchain/$$name"

media:
	tools/make_media.sh $(PART)

site:
	node site/build.mjs $(if $(SERVE),--serve $(SERVE))

bridge:
	cd bridge && ([ -d node_modules ] || npm install --no-fund --no-audit) && node server.js

check-port:
	@if [ -z "$(PORT)" ]; then \
	  echo "No Nano ESP32 found. Plug it in with a data USB-C cable, then run 'make ports'."; \
	  echo "If it still doesn't show up, double-tap its RESET button (LED pulses green = bootloader) and retry."; \
	  exit 1; \
	fi

$(STUB_DIR)/ctags:
	@mkdir -p $(STUB_DIR)
	@printf '#!/bin/sh\n# no-op ctags (see Makefile)\nexit 0\n' > $@
	@chmod +x $@
