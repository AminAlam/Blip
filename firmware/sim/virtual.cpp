// The virtual buddy: the real firmware (buddy.ino) compiled to WebAssembly, so the bridge can show
// the buddy's screen, with the same faces and animations, when no buddy is plugged in. Built by
// firmware/sim/wasm.sh into bridge/buddy.wasm; driven by bridge/virtual.js.
//
// The bridge talks to it as it talks to the real one, over a pretend serial port: it writes the same
// JSON lines in, and reads what the firmware prints (its hello, acks, and the screen mirror's frames).
//   vb_setup(seed, ms)  start the firmware; millis() is ms
//   vb_inbox()          where to put incoming bytes, up to VB_INBOX of them at a time
//   vb_write(n)         n bytes were put there
//   vb_run(ms)          millis() is now ms: run loop() once. It reads what was written, and draws a
//                       frame when 33 ms have passed since the last one, as on the device.
// What the firmware prints arrives through the imported function serial_out(ptr, len).
#include "Arduino.h"
#include "Wire.h"

uint32_t simMillis = 1;
uint32_t simSeed = 1;
uint8_t simLed[4];
SimSerial Serial;
SimEsp ESP;
SimWire Wire;

#include "../buddy/buddy.ino"

extern "C" {
__attribute__((import_module("env"), import_name("serial_out"))) void serial_out(const uint8_t *b, size_t n);
}

// What the bridge has written and the firmware hasn't read yet. The firmware reads it all on every
// loop(), so this only has to hold what arrives between two runs.
static const size_t VB_INBOX = 8192;
static uint8_t inbox[VB_INBOX];
static uint8_t rx[64 * 1024];
static size_t rxHead = 0, rxTail = 0;

int SimSerial::available() { return (int)(rxTail - rxHead); }

int SimSerial::read() {
  if (rxHead == rxTail) return -1;
  uint8_t c = rx[rxHead++];
  if (rxHead == rxTail) rxHead = rxTail = 0;
  return c;
}

size_t SimSerial::printf(const char *fmt, ...) {
  static char out[2048];
  va_list ap;
  va_start(ap, fmt);
  int n = vsnprintf(out, sizeof(out), fmt, ap);
  va_end(ap);
  if (n < 0) return 0;
  size_t len = (size_t)n < sizeof(out) ? (size_t)n : sizeof(out) - 1;
  serial_out((const uint8_t *)out, len);
  return len;
}

size_t SimSerial::write(const uint8_t *b, size_t n) {
  serial_out(b, n);
  return n;
}

static void setClock(uint32_t ms) {
  if ((int32_t)(ms - simMillis) > 0) simMillis = ms;  // never backwards (setup's delay() runs ahead)
}

extern "C" {

__attribute__((export_name("vb_setup"))) void vb_setup(uint32_t seed, uint32_t ms) {
  simSeed = seed ? seed : 1;
  simMillis = ms ? ms : 1;
  setup();
}

__attribute__((export_name("vb_inbox"))) uint8_t *vb_inbox() { return inbox; }
__attribute__((export_name("vb_inbox_size"))) uint32_t vb_inbox_size() { return VB_INBOX; }

// Returns how many bytes were taken: fewer than n only if the firmware has fallen far behind.
__attribute__((export_name("vb_write"))) uint32_t vb_write(uint32_t n) {
  if (n > VB_INBOX) n = VB_INBOX;
  size_t room = sizeof(rx) - rxTail;
  if (n > room) n = (uint32_t)room;
  memcpy(rx + rxTail, inbox, n);
  rxTail += n;
  return n;
}

__attribute__((export_name("vb_run"))) void vb_run(uint32_t ms) {
  setClock(ms);
  loop();
}

__attribute__((export_name("vb_millis"))) uint32_t vb_millis() { return simMillis; }

}  // extern "C"
