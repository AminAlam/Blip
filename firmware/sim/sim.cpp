// Claude Buddy screen simulator: runs the real firmware (buddy.ino) on the Mac and saves what it
// would draw. Built and driven by tools/screens.py; see docs/04-screens.md.
//
// It reads a script on stdin, one step per line:
//   > {"total":1,...}     a line from the bridge, exactly as it would arrive over USB
//   + 1500                let 1500 ms pass (the firmware draws a frame every 33 ms)
//   snap name             save the current frame to <outdir>/name.fb (U8g2's 1024-byte buffer)
//   peek                  make the clock's peeking buddy show up now instead of in a few minutes
//   rec name              from now on save every frame the firmware draws to <outdir>/name, one record
//                         per frame: millis() (4 bytes, little endian), the panel's contrast (1 byte)
//                         and the 1024-byte frame buffer (tools/media_screens.py turns them into GIFs)
//   stop                  stop recording
#include <string>

#include "Arduino.h"
#include "Wire.h"

uint32_t simMillis = 1000;
uint8_t simLed[4];
SimSerial Serial;
SimEsp ESP;
SimWire Wire;

#include "../buddy/buddy.ino"

static FILE *rec = nullptr;
static uint32_t recSeen = 0;  // perfFrames when we last looked: it moves on when loop() draws a frame

static void record() {
  if (!rec || perfFrames == recSeen) return;
  recSeen = perfFrames;
  uint8_t head[5] = {(uint8_t)simMillis, (uint8_t)(simMillis >> 8), (uint8_t)(simMillis >> 16),
                     (uint8_t)(simMillis >> 24), appliedContrast};
  fwrite(head, 1, sizeof(head), rec);
  fwrite(oled.getBufferPtr(), 1, 1024, rec);
}

static void run(uint32_t ms) {
  uint32_t end = simMillis + ms;
  while ((int32_t)(end - simMillis) > 0) {
    simMillis += 11;  // loop() spins freely on the device; it draws when 33 ms have passed
    loop();
    record();
  }
}

int main(int argc, char **argv) {
  std::string out = argc > 1 ? argv[1] : ".";
  setup();
  char line[4096];
  while (fgets(line, sizeof(line), stdin)) {
    size_t n = strlen(line);
    while (n && (line[n - 1] == '\n' || line[n - 1] == '\r')) line[--n] = 0;
    if (line[0] == '>') {
      handleLine(line + 1);
    } else if (line[0] == '+') {
      run((uint32_t)atol(line + 1));
    } else if (!strcmp(line, "peek")) {
      peekNow = true;
    } else if (!strncmp(line, "rec ", 4)) {
      if (rec) fclose(rec);
      rec = fopen((out + "/" + (line + 4)).c_str(), "wb");
      if (!rec) { perror("rec"); return 1; }
      recSeen = perfFrames;
    } else if (!strcmp(line, "stop")) {
      if (rec) fclose(rec);
      rec = nullptr;
    } else if (!strncmp(line, "snap ", 5)) {
      run(34);  // make sure the frame shows the latest state
      FILE *f = fopen((out + "/" + (line + 5) + ".fb").c_str(), "wb");
      if (!f) { perror("snap"); return 1; }
      fwrite(oled.getBufferPtr(), 1, 1024, f);
      fclose(f);
    }
  }
  if (rec) fclose(rec);
  return 0;
}
