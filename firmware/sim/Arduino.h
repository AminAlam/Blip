// Just enough of Arduino for buddy.ino to compile on the Mac (sim.cpp) and to WebAssembly
// (virtual.cpp). Time is set from outside: the simulator moves millis() forward itself, so every run
// draws exactly the same frames; the virtual buddy gets the bridge's clock.
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>

extern uint32_t simMillis;
inline uint32_t millis() { return simMillis; }
inline void delay(uint32_t ms) { simMillis += ms; }

#ifndef PI
#define PI 3.1415926535897932384626433832795f
#endif
#define TWO_PI 6.283185307179586476925286766559f
#define constrain(v, lo, hi) ((v) < (lo) ? (lo) : ((v) > (hi) ? (hi) : (v)))
using std::max;
using std::min;

inline void randomSeed(unsigned long s) { srand((unsigned)s); }
inline long random(long lo, long hi) { return hi > lo ? lo + rand() % (hi - lo) : lo; }
inline long random(long hi) { return random(0, hi); }
#ifdef __wasm__
extern uint32_t simSeed;  // the virtual buddy: a new seed each run, from the bridge
inline uint32_t esp_random() { return simSeed; }
#else
inline uint32_t esp_random() { return 42; }
#endif

enum { LED_RED = 1, LED_GREEN = 2, LED_BLUE = 3 };
extern uint8_t simLed[4];  // last analogWrite per LED pin (active low)
inline void analogWrite(int pin, int v) { simLed[pin & 3] = (uint8_t)v; }

#ifdef __wasm__
// The virtual buddy (virtual.cpp): the bridge writes lines in and reads what the firmware prints.
struct SimSerial {
  void begin(unsigned long) {}
  void setRxBufferSize(size_t) {}
  int available();
  int read();
  size_t printf(const char *fmt, ...) __attribute__((format(printf, 2, 3)));
  size_t write(const uint8_t *b, size_t n);
};
#else
// The screen simulator (sim.cpp): nothing comes in, and what the firmware prints goes nowhere.
struct SimSerial {
  void begin(unsigned long) {}
  void setRxBufferSize(size_t) {}
  int available() { return 0; }
  int read() { return -1; }
  size_t printf(const char *, ...) { return 0; }
  size_t write(const uint8_t *, size_t n) { return n; }
};
#endif
extern SimSerial Serial;

struct SimEsp {
  uint32_t getFreeHeap() { return 0; }
};
extern SimEsp ESP;
