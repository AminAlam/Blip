// Blip — display firmware
//
// Board:   Arduino Nano ESP32 (FQBN esp32:esp32:nano_nora, Pin Numbering "By Arduino pin (default)")
// Display: Midas MDOB128064WV-YBI — 0.96" SSD1306 128x64 I2C (SCL -> A5, SDA -> A4, VCC -> 3V3)
//          rows 0-15 yellow = the strip (who, and the alarm), rows 16-63 blue = face and facts
//
// Display-only: the buddy shows information, the bridge app on the Mac decides what.
// Input arrives over USB serial as newline-delimited JSON (see docs/02-bridge.md). The Claude
// status message extends Anthropic's Hardware Buddy heartbeat, so the same parser can later take
// messages from the Claude desktop app over BLE. What each screen shows, and why, is in
// docs/04-screens.md.
//
// NOTE: functions are defined before use on purpose: the build runs without ctags-generated
// prototypes (see Makefile). The same file also compiles on the Mac (firmware/sim).

#include <Arduino.h>
#include <Wire.h>
#include <U8g2lib.h>
#include <ArduinoJson.h>
#include <time.h>

#define FW_VERSION "0.5.0"

U8G2_SSD1306_128X64_NONAME_F_HW_I2C oled(U8G2_R0, U8X8_PIN_NONE);

// Fonts, chosen for a 0.96" panel read from an arm's length away.
#define FONT_TAG   u8g2_font_helvB10_tr    // the strip's title: 11 px capitals, bold
#define FONT_BOLD  u8g2_font_helvB08_tr    // headings in the blue area
#define FONT_TEXT  u8g2_font_6x10_tr       // body text: 21 characters a line
#define FONT_SMALL u8g2_font_5x7_tr        // secondary text: 25 characters a line
#define FONT_TINY  u8g2_font_4x6_tr        // labels only
#define FONT_CLOCK u8g2_font_logisoso32_tn
#define FONT_BIG   u8g2_font_helvB18_tr    // the usage screen's percentage

// ============================================================ settings / state

enum Mode : uint8_t { MODE_AUTO, MODE_CLAUDE, MODE_SESSIONS, MODE_CLOCK, MODE_MESSAGE, MODE_STATS, MODE_USAGE, MODE_TIMER, MODE_COUNT };
const char *const MODE_NAMES[] = {"auto", "claude", "sessions", "clock", "message", "stats", "usage", "timer"};

Mode mode = MODE_AUTO;
uint8_t contrast = 255;   // display brightness
uint8_t ledMax = 128;     // RGB LED brightness cap

enum SessState : uint8_t { S_IDLE, S_BUSY, S_WAITING };
enum Icon : uint8_t { IC_NONE, IC_RUN, IC_EDIT, IC_READ, IC_FIND, IC_WEB, IC_AGENT, IC_TODO, IC_THINK, IC_MCP, IC_COUNT };
const char *const ICON_NAMES[] = {"", "run", "edit", "read", "find", "web", "agent", "todo", "think", "mcp"};

struct ClaudeStatus {
  int total = 0;          // open sessions
  int running = 0;        // sessions working
  int waiting = 0;        // sessions blocked on a permission prompt
  char msg[72] = "";      // one-line summary (used when the bridge sends no "focus")
  uint32_t promptsToday = 0;
  uint32_t toolsToday = 0;
  uint32_t workToday = 0;   // seconds Claude spent working today
  int32_t waitToday = -1;   // seconds Claude spent waiting for you today (-1: the bridge doesn't say)
  uint16_t hours[24] = {};  // tool calls per hour today
  bool rich = false;        // the bridge speaks the 0.3 protocol ("sess" present)
} claude;

// The session the buddy shows in detail: the one you picked on the Mac, or the one it follows.
struct Focus {
  bool present = false;
  uint32_t id = 0;          // hash of the session id, to notice a change of session
  char name[28] = "";
  SessState st = S_IDLE;
  bool pin = false;         // picked by hand (false: following the active session)
  char verb[16] = "";       // "Edit"
  char obj[100] = "";       // "server.js"
  Icon icon = IC_NONE;
  uint32_t startMs = 0;     // millis() when the current state began (turn start, asked, went idle)
  uint16_t tools = 0, files = 0;
  uint8_t todoDone = 0, todoTotal = 0;
  char task[64] = "";       // the todo in progress
  char prompt[120] = "";    // your last prompt ("" when hidden)
  uint8_t res = 0;          // how the last turn ended: 0 nothing yet, 1 done, 2 error
  uint32_t dur = 0;         // ... and how long it took, seconds
} focus;

const uint8_t MAX_SESS = 6;
struct Sess {
  char name[20];
  SessState st;
  bool focused;
  uint32_t startMs;
  char verb[12];
} sess[MAX_SESS];
uint8_t sessCount = 0;

char msgTitle[32] = "message";
char msgText[320] = "Hello from your Mac!";

uint32_t lastRxMs = 0;       // last valid line from the bridge
bool everConnected = false;
uint32_t doneUntil = 0;      // "done!" celebration ends at this millis()
char doneName[28] = "";      // whose turn finished
uint32_t lastActiveMs = 0;   // last time Claude was busy / waiting / done
uint32_t focusChangedMs = 0; // the strip's name tag slides in from here
uint32_t actionChangedMs = 0;  // the little face glances at new text

// A long wait has ended ({"evt":"answered"}): Blip comes back to life (see drawFinally)
uint32_t finallyAt = 0;       // millis() when the answer came; 0 = nothing to celebrate
uint8_t finallyStage = 0;     // how far it had got
uint32_t finallySecs = 0;     // ... after how long
char finallyName[28] = "";    // which session

uint32_t timerEndMs = 0, timerTotalMs = 0, timerDoneMs = 0;  // countdown ("timer" mode)
bool timerOn = false;
char timerLabel[20] = "focus";

uint32_t perfFrames = 0, perfWorst = 0, perfDrawMs = 0, perfSince = 0;  // frame timing, reported by "status"
bool peekNow = false;         // "peek" command: show the clock's peeking buddy right away

bool timeSynced = false;
int64_t localEpochAtSync = 0;  // local wall-clock seconds (UTC + tz offset) at syncMillis
uint32_t syncMillis = 0;

time_t localNow() { return (time_t)(localEpochAtSync + (int64_t)(millis() - syncMillis) / 1000); }

void copyStr(char *dst, size_t n, const char *src) { strlcpy(dst, src ? src : "", n); }

// Plan usage and the week, as the bridge reads them from Claude Code's own files ("usage" mode).
struct Limit {
  char label[10];     // "week", "5h", "Fable"
  char caption[18];   // "left this week"
  char reset[18];     // "resets Fri 03:00"
  float used;         // percent of the limit used; < 0 = unknown (it has reset since the figures were fetched)
  int8_t pace;        // percent of the limit's window gone; < 0 = unknown
  bool low;           // nearly out
};
struct Usage {
  bool known = false;      // the bridge has told us anything at all
  bool stale = false;      // the plan figures are old
  char as[14] = "";        // "as of 21:56"
  Limit lim[3];            // the one closest to running out first
  uint8_t limCount = 0;
  uint32_t days[7] = {0};  // output tokens per day in thousands, today last
  uint8_t wd = 0;          // today's weekday, 0 = Sunday
  uint8_t wk = 0;          // how many days, counted from today, are in the plan's current week
} usage;

// ============================================================ kept waiting
// The longer a session waits for you, the less patient Blip gets. Nothing here is told to it as a
// stage: it follows from how long the request has been open, which every heartbeat says ("t" of the
// session in focus, and the seconds in "sess"), so it is right again a moment after a reconnect.
// How each stage looks is under "the scene", below; docs/04-screens.md has the pictures.

enum Wait : uint8_t { W_FINE, W_WATCH, W_DRUM, W_SIGH, W_WEB, W_BONES, W_COUNT };
const uint32_t WAIT_FROM[W_COUNT] = {0, 120, 300, 900, 1800, 7200};  // seconds: 2 min, 5, 15, 30, 2 h

Wait waitStage(uint32_t secs) {
  uint8_t w = W_COUNT - 1;
  while (w && secs < WAIT_FROM[w]) w--;
  return (Wait)w;
}

// {"evt":"answered","name":"api","waited":2460}: you answered. Short waits pass without a fuss.
void startFinally(const char *name, uint32_t waited) {
  finallyStage = waitStage(waited);
  if (finallyStage == W_FINE) return;
  finallySecs = waited;
  finallyAt = millis() ? millis() : 1;
  lastActiveMs = finallyAt;
  copyStr(finallyName, sizeof(finallyName), name);
}

uint32_t strHash(const char *s) {
  uint32_t h = 2166136261u;
  while (*s) h = (h ^ (uint8_t)*s++) * 16777619u;
  return h;
}

// ============================================================ RGB LED (active LOW, PWM)

void rgb8(uint8_t r, uint8_t g, uint8_t b) {
  analogWrite(LED_RED,   255 - (uint16_t)r * ledMax / 255);
  analogWrite(LED_GREEN, 255 - (uint16_t)g * ledMax / 255);
  analogWrite(LED_BLUE,  255 - (uint16_t)b * ledMax / 255);
}

void rgbScaled(uint8_t r, uint8_t g, uint8_t b, float k) {
  k = constrain(k, 0.0f, 1.0f);
  rgb8((uint8_t)(r * k), (uint8_t)(g * k), (uint8_t)(b * k));
}

// ============================================================ Claude face state

enum Face : uint8_t { F_SLEEP, F_IDLE, F_BUSY, F_ATTENTION, F_DONE };

bool bridgeAlive() { return everConnected && millis() - lastRxMs < 30000; }
bool celebrating() { return (int32_t)(doneUntil - millis()) > 0; }

// The mood of all sessions together: drives the LED and auto mode.
Face currentFace() {
  if (!bridgeAlive()) return F_SLEEP;
  if (claude.waiting > 0) return F_ATTENTION;
  if (celebrating()) return F_DONE;
  if (claude.running > 0) return F_BUSY;
  if (claude.total == 0) return F_SLEEP;
  return F_IDLE;
}

// Auto mode: Claude while something is happening (and for a minute after), clock otherwise.
Mode effectiveMode(Face f) {
  if (mode != MODE_AUTO) return mode;
  if (f == F_BUSY || f == F_ATTENTION || f == F_DONE) return MODE_CLAUDE;
  if (lastActiveMs && millis() - lastActiveMs < 60000) return MODE_CLAUDE;
  return timeSynced ? MODE_CLOCK : MODE_CLAUDE;
}

// ============================================================ serial protocol

void sendAck(const char *cmd, bool ok) {
  Serial.printf("{\"ack\":\"%s\",\"ok\":%s,\"n\":0}\n", cmd, ok ? "true" : "false");
}

void sendHello() {
  Serial.printf("{\"hello\":\"claude-buddy\",\"fw\":\"%s\",\"mode\":\"%s\"}\n", FW_VERSION, MODE_NAMES[mode]);
}

SessState parseState(const char *s) {
  if (!s) return S_IDLE;
  if (s[0] == 'b') return S_BUSY;
  if (s[0] == 'w') return S_WAITING;
  return S_IDLE;
}

// "t" seconds ago, as a millis() timestamp. Heartbeats repeat every 10 s with whole seconds, so
// keep the old timestamp when the new one says the same thing: the timer never jumps backwards.
uint32_t sinceToMs(uint32_t t, uint32_t old, bool same) {
  uint32_t fresh = millis() - t * 1000u;
  if (same && (uint32_t)(fresh - old + 1500u) < 3000u) return old;
  return fresh;
}

void applyHeartbeat(JsonDocument &doc) {
  claude.total = doc["total"] | 0;
  claude.running = doc["running"] | 0;
  claude.waiting = doc["waiting"] | 0;
  copyStr(claude.msg, sizeof(claude.msg), doc["msg"] | "");
  claude.promptsToday = doc["prompts_today"] | 0;
  claude.toolsToday = doc["tools_today"] | 0;
  claude.workToday = doc["work_today"] | 0;
  claude.waitToday = doc["wait_today"] | -1;
  claude.rich = !doc["sess"].isNull();

  uint8_t h = 0;
  for (JsonVariantConst v : doc["hours"].as<JsonArrayConst>()) {
    if (h >= 24) break;
    claude.hours[h++] = v.as<uint16_t>();
  }
  while (h < 24) claude.hours[h++] = 0;

  sessCount = 0;
  for (JsonVariantConst v : doc["sess"].as<JsonArrayConst>()) {
    if (sessCount >= MAX_SESS) break;
    JsonArrayConst a = v.as<JsonArrayConst>();
    Sess &s = sess[sessCount++];
    copyStr(s.name, sizeof(s.name), a[0] | "?");
    s.st = parseState(a[1] | "i");
    s.focused = (a[2] | 0) != 0;
    s.startMs = millis() - (uint32_t)(a[3] | 0) * 1000u;
    copyStr(s.verb, sizeof(s.verb), a[4] | "");
  }

  JsonObjectConst f = doc["focus"].as<JsonObjectConst>();
  focus.present = !f.isNull();
  if (!focus.present) return;
  uint32_t id = strHash(f["id"] | "");
  SessState st = parseState(f["st"] | "i");
  bool same = id == focus.id && st == focus.st;
  if (id != focus.id) focusChangedMs = millis();
  focus.id = id;
  focus.st = st;
  focus.startMs = sinceToMs(f["t"] | 0, focus.startMs, same);
  copyStr(focus.name, sizeof(focus.name), f["name"] | "claude");
  focus.pin = f["pin"] | false;
  const char *verb = f["verb"] | "", *obj = f["obj"] | "";
  if (strcmp(verb, focus.verb) || strcmp(obj, focus.obj)) actionChangedMs = millis();
  copyStr(focus.verb, sizeof(focus.verb), verb);
  copyStr(focus.obj, sizeof(focus.obj), obj);
  focus.icon = IC_NONE;
  const char *ic = f["ic"] | "";
  for (uint8_t i = 1; i < IC_COUNT; i++)
    if (!strcmp(ic, ICON_NAMES[i])) focus.icon = (Icon)i;
  focus.tools = f["tools"] | 0;
  focus.files = f["files"] | 0;
  focus.todoDone = f["todo"][0] | 0;
  focus.todoTotal = f["todo"][1] | 0;
  copyStr(focus.task, sizeof(focus.task), f["task"] | "");
  copyStr(focus.prompt, sizeof(focus.prompt), f["prompt"] | "");
  const char *res = f["res"] | "";
  focus.res = !strcmp(res, "done") ? 1 : !strcmp(res, "error") ? 2 : 0;
  focus.dur = f["dur"] | 0;
}

// ============================================================ screen mirror
// The bridge can ask for a copy of what's on the screen, so the Mac app can show it too.
// {"cmd":"mirror","fps":20,"ms":3000} streams frames as {"fb":"<base64>","c":<contrast>} for ms
// milliseconds: a lease the bridge renews while someone is watching, so it lapses by itself when
// nobody is (or the bridge is gone). fps 0 stops it. A frame is only sent when the picture
// changes, plus one a second as a keepalive. The buffer is U8g2's: 8 pages of 128 bytes, each
// byte a column of 8 pixels, least significant bit on top.

const size_t FB_SIZE = 1024;
uint8_t mirrorFps = 0;
uint32_t mirrorUntil = 0, mirrorLastMs = 0, mirrorSentMs = 0;
uint8_t mirrorPrev[FB_SIZE];
uint8_t mirrorPrevContrast = 0;
bool mirrorForce = false;

void startMirror(int fps, int ms) {
  bool wasOn = mirrorFps && (int32_t)(mirrorUntil - millis()) > 0;
  mirrorFps = constrain(fps, 0, 30);
  mirrorUntil = millis() + constrain(ms, 0, 10000);
  if (!wasOn) mirrorForce = true;  // new watcher: send the current frame right away
}

void mirrorFrame(uint8_t shownContrast) {
  if (!mirrorFps || (int32_t)(mirrorUntil - millis()) <= 0) return;
  uint32_t now = millis();
  if (now - mirrorLastMs < 1000u / mirrorFps) return;
  const uint8_t *fb = oled.getBufferPtr();
  bool changed = memcmp(fb, mirrorPrev, FB_SIZE) || shownContrast != mirrorPrevContrast;
  if (!changed && !mirrorForce && now - mirrorSentMs < 1000) return;
  mirrorLastMs = mirrorSentMs = now;
  mirrorForce = false;
  memcpy(mirrorPrev, fb, FB_SIZE);
  mirrorPrevContrast = shownContrast;

  static const char B64[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  static char out[8 + (FB_SIZE + 2) / 3 * 4 + 16];
  size_t o = 0;
  memcpy(out, "{\"fb\":\"", 7);
  o = 7;
  for (size_t i = 0; i < FB_SIZE; i += 3) {
    uint32_t v = (uint32_t)fb[i] << 16 | (i + 1 < FB_SIZE ? fb[i + 1] << 8 : 0) | (i + 2 < FB_SIZE ? fb[i + 2] : 0);
    out[o++] = B64[v >> 18 & 63];
    out[o++] = B64[v >> 12 & 63];
    out[o++] = i + 1 < FB_SIZE ? B64[v >> 6 & 63] : '=';
    out[o++] = i + 2 < FB_SIZE ? B64[v & 63] : '=';
  }
  o += snprintf(out + o, sizeof(out) - o, "\",\"c\":%u}\n", shownContrast);
  Serial.write((const uint8_t *)out, o);
}

void handleCommand(const char *cmd, JsonDocument &doc) {
  if (!strcmp(cmd, "mode")) {
    const char *m = doc["mode"] | "";
    for (uint8_t i = 0; i < MODE_COUNT; i++) {
      if (!strcmp(m, MODE_NAMES[i])) { mode = (Mode)i; sendAck(cmd, true); return; }
    }
    sendAck(cmd, false);
  } else if (!strcmp(cmd, "message")) {
    copyStr(msgTitle, sizeof(msgTitle), doc["title"] | "message");
    copyStr(msgText, sizeof(msgText), doc["text"] | "");
    sendAck(cmd, true);
  } else if (!strcmp(cmd, "brightness")) {
    contrast = constrain((int)(doc["value"] | 255), 0, 255);
    sendAck(cmd, true);
  } else if (!strcmp(cmd, "led")) {
    ledMax = constrain((int)(doc["value"] | 128), 0, 255);
    sendAck(cmd, true);
  } else if (!strcmp(cmd, "timer")) {
    // {"cmd":"timer","left":1500,"total":1500,"label":"focus"}; left 0 clears it
    uint32_t left = doc["left"] | 0, total = doc["total"] | 0;
    timerOn = left > 0;
    timerEndMs = millis() + left * 1000u;
    timerTotalMs = max(left, total) * 1000u;
    timerDoneMs = 0;
    copyStr(timerLabel, sizeof(timerLabel), doc["label"] | "focus");
    sendAck(cmd, true);
  } else if (!strcmp(cmd, "peek")) {
    peekNow = true;  // the clock's peeking buddy, now instead of in a few minutes
    sendAck(cmd, true);
  } else if (!strcmp(cmd, "mirror")) {
    startMirror(doc["fps"] | 20, doc["ms"] | 3000);
    sendAck(cmd, true);
  } else if (!strcmp(cmd, "hello")) {
    sendHello();
  } else if (!strcmp(cmd, "status")) {
    // frames, the longest wait between two, and the average time to draw and send one, since the last "status"
    Serial.printf("{\"ack\":\"status\",\"ok\":true,\"data\":{\"name\":\"Blip\",\"fw\":\"%s\","
                  "\"mode\":\"%s\",\"sys\":{\"up\":%lu,\"heap\":%lu,\"frames\":%lu,\"ms\":%lu,\"worst\":%lu,\"draw\":%lu}}}\n",
                  FW_VERSION, MODE_NAMES[mode], (unsigned long)(millis() / 1000),
                  (unsigned long)ESP.getFreeHeap(), (unsigned long)perfFrames, (unsigned long)(millis() - perfSince),
                  (unsigned long)perfWorst, (unsigned long)(perfFrames ? perfDrawMs / perfFrames : 0));
    perfFrames = perfWorst = perfDrawMs = 0;
    perfSince = millis();
  } else {
    sendAck(cmd, false);
  }
}

// {"usage":{"as":"as of 21:56","stale":0,"lim":[["week",11.7,14,"resets Fri 03:00",1,"left this week"]],
//           "days":[0,855,443,274,504,2249,3933],"wd":5,"wk":1}}
// lim: label, percent used (-1 unknown), percent of its window gone (-1 unknown), reset text,
//      flags (1 = in force, 2 = nearly out), caption.
void applyUsage(JsonObjectConst u) {
  usage.known = true;
  usage.stale = (u["stale"] | 0) != 0;
  copyStr(usage.as, sizeof(usage.as), u["as"] | "");
  usage.limCount = 0;
  for (JsonArrayConst l : u["lim"].as<JsonArrayConst>()) {
    if (usage.limCount >= 3) break;
    Limit &d = usage.lim[usage.limCount++];
    copyStr(d.label, sizeof(d.label), l[0] | "limit");
    d.used = l[1] | -1.0f;
    d.pace = l[2] | -1;
    copyStr(d.reset, sizeof(d.reset), l[3] | "");
    d.low = ((l[4] | 0) & 2) != 0;
    copyStr(d.caption, sizeof(d.caption), l[5] | "left");
  }
  uint8_t i = 0;
  for (JsonVariantConst v : u["days"].as<JsonArrayConst>())
    if (i < 7) usage.days[i++] = v | 0;
  for (; i < 7; i++) usage.days[i] = 0;
  usage.wd = (u["wd"] | 0) % 7;
  usage.wk = min(7, u["wk"] | 0);
}

void handleLine(const char *line) {
  JsonDocument doc;
  if (deserializeJson(doc, line)) return;  // not JSON: ignore
  lastRxMs = millis();
  everConnected = true;

  JsonArrayConst t = doc["time"].as<JsonArrayConst>();
  if (!t.isNull() && t.size() >= 2) {
    localEpochAtSync = t[0].as<int64_t>() + t[1].as<int32_t>();
    syncMillis = millis();
    timeSynced = true;
  }
  // A heartbeat is the line with "total" and no "cmd": {"cmd":"timer",...} has a "total" of its own
  if (!doc["total"].isNull() && doc["cmd"].isNull()) applyHeartbeat(doc);
  if (!doc["usage"].isNull()) applyUsage(doc["usage"]);

  const char *evt = doc["evt"];
  if (evt && !strcmp(evt, "done")) {
    doneUntil = millis() + 3500;
    lastActiveMs = millis();
    copyStr(doneName, sizeof(doneName), doc["name"] | "");
  }
  if (evt && !strcmp(evt, "answered")) startFinally(doc["name"] | "", doc["waited"] | 0);
  const char *cmd = doc["cmd"];
  if (cmd) handleCommand(cmd, doc);
}

char rxBuf[4096];
size_t rxLen = 0;
bool rxOverflow = false;

void pollSerial() {
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\n') {
      if (!rxOverflow && rxLen) {  // (the bridge sends empty lines as nudges while it mirrors the screen)
        rxBuf[rxLen] = 0;
        handleLine(rxBuf);
      }
      rxLen = 0;
      rxOverflow = false;
    } else if (c == '\r') {
      // ignore
    } else if (rxLen < sizeof(rxBuf) - 1) {
      rxBuf[rxLen++] = c;
    } else {
      rxOverflow = true;  // drop the oversized line
    }
  }
}

// ============================================================ text helpers

// "2:34", or "1h02" from an hour on
void fmtClock(char *b, size_t n, uint32_t secs) {
  if (secs >= 3600) snprintf(b, n, "%luh%02lu", (unsigned long)(secs / 3600), (unsigned long)(secs / 60 % 60));
  else snprintf(b, n, "%lu:%02lu", (unsigned long)(secs / 60), (unsigned long)(secs % 60));
}

// "45s", "12m", "3h"
void fmtAge(char *b, size_t n, uint32_t secs) {
  if (secs < 60) snprintf(b, n, "%lus", (unsigned long)secs);
  else if (secs < 3600) snprintf(b, n, "%lum", (unsigned long)(secs / 60));
  else snprintf(b, n, "%luh", (unsigned long)(secs / 3600));
}

// "42m", "1h42"
void fmtWork(char *b, size_t n, uint32_t secs) {
  if (secs < 3600) snprintf(b, n, "%lum", (unsigned long)(secs / 60));
  else snprintf(b, n, "%luh%02lu", (unsigned long)(secs / 3600), (unsigned long)(secs / 60 % 60));
}

// Draw with the current font, cut to maxW pixels; ".." marks the cut. Returns the width drawn.
int drawFit(int x, int y, int maxW, const char *s) {
  int w = oled.getStrWidth(s);
  if (w <= maxW) {
    oled.drawStr(x, y, s);
    return w;
  }
  char b[64];
  copyStr(b, sizeof(b), s);
  int len = strlen(b);
  int dots = oled.getStrWidth("..");
  while (len > 0) {
    b[--len] = 0;
    while (len > 0 && b[len - 1] == ' ') b[--len] = 0;
    if (oled.getStrWidth(b) + dots <= maxW) break;
  }
  strlcat(b, "..", sizeof(b));
  oled.drawStr(x, y, b);
  return oled.getStrWidth(b);
}

// Text that doesn't fit scrolls like a ticker: it rests at its start, then moves on.
// Each caller owns a slot, so a new text starts from its beginning.
struct Ticker { uint32_t hash = 0, startMs = 0; } tickers[4];

void drawTicker(uint8_t slot, int x, int y, int maxW, const char *s) {
  int w = oled.getStrWidth(s);
  if (w <= maxW) {
    oled.drawStr(x, y, s);
    return;
  }
  Ticker &t = tickers[slot];
  uint32_t h = strHash(s), now = millis();
  if (h != t.hash) { t.hash = h; t.startMs = now; }
  const int gap = 24;
  const uint32_t rest = 1500, pxPerSec = 30;
  oled.setClipWindow(max(x, 0), max(y - 12, 0), min(x + maxW, 128), min(y + 4, 64));
  uint32_t over = w - maxW;
  if (over <= 40) {  // a little too long: slide to the end and back, resting at both
    uint32_t slide = over * 1000 / pxPerSec;
    uint32_t p = (now - t.startMs) % (2 * (rest + slide));
    int off = p < rest ? 0 : p < rest + slide ? (int)((p - rest) * pxPerSec / 1000)
            : p < 2 * rest + slide ? (int)over : (int)over - (int)((p - 2 * rest - slide) * pxPerSec / 1000);
    oled.drawStr(x - off, y, s);
  } else {           // much too long: go round and round
    uint32_t span = w + gap;
    uint32_t p = (now - t.startMs) % (rest + span * 1000 / pxPerSec);
    int off = p < rest ? 0 : (int)((p - rest) * pxPerSec / 1000);
    oled.drawStr(x - off, y, s);
    oled.drawStr(x - off + span, y, s);
  }
  oled.setMaxClipWindow();
}

// Greedy word wrap into lines of at most `width` characters; returns the number of lines.
// `more` tells whether text was left over.
int wrapText(const char *s, char out[][26], int maxLines, int width, bool *more = nullptr) {
  int n = 0, len = 0;
  char line[26];
  width = min(width, 25);
  auto flush = [&]() {
    if (n < maxLines) {
      line[len] = 0;
      strcpy(out[n++], line);
    }
    len = 0;
  };
  const char *p = s;
  while (*p && n < maxLines) {
    if (*p == '\n') { flush(); p++; continue; }
    if (*p == ' ') { p++; continue; }
    const char *ws = p;
    while (*p && *p != ' ' && *p != '\n') p++;
    int wl = p - ws;
    while (wl > 0 && n < maxLines) {
      int space = len ? 1 : 0;
      if (len + space + wl <= width) {
        if (space) line[len++] = ' ';
        memcpy(line + len, ws, wl);
        len += wl;
        wl = 0;
      } else if (len == 0 || wl > width) {  // a word longer than a line: fill up and break it
        int room = width - len - space;
        if (room < 3) { flush(); continue; }
        if (space) line[len++] = ' ';
        memcpy(line + len, ws, room);
        len += room;
        ws += room;
        wl -= room;
        flush();
      } else {
        flush();
      }
    }
    if (wl > 0) p = ws;  // ran out of lines in the middle of a word
  }
  if (len > 0) flush();
  while (*p == ' ' || *p == '\n') p++;
  if (more) *more = *p != 0 || len > 0;
  return n;
}

// ============================================================ pictures
// Icons are drawn from ASCII art, so they can be edited right here.

struct Art { uint8_t w, h; const char *rows; };

const Art ICONS[IC_COUNT] = {
  {0, 0, ""},
  {9, 9,   // run: a shell prompt
   "........."
   ".#......."
   "..#......"
   "...#....."
   "..#......"
   ".#......."
   "....####."
   "........."
   "........."},
  {9, 9,   // edit: a pencil
   "......##."
   ".....#..#"
   "....#..#."
   "...#..#.."
   "..#..#..."
   ".#..#...."
   ".#.#....."
   ".##......"
   "#........"},
  {9, 9,   // read: a page
   ".#####..."
   ".#...##.."
   ".#....#.."
   ".#.##.#.."
   ".#....#.."
   ".#.##.#.."
   ".#....#.."
   ".######.."
   "........."},
  {9, 9,   // find: a magnifier
   "..###...."
   ".#...#..."
   "#.....#.."
   "#.....#.."
   "#.....#.."
   ".#...#..."
   "..####..."
   "......#.."
   ".......#."},
  {9, 9,   // web: a globe
   "..#####.."
   ".#..#..#."
   "#..#.#..#"
   "#########"
   "#..#.#..#"
   "#########"
   "#..#.#..#"
   ".#..#..#."
   "..#####.."},
  {9, 9,   // agent: a second little robot
   "....#...."
   "....#...."
   ".#######."
   ".#.....#."
   ".#.#.#.#."
   ".#.....#."
   ".#######."
   "..#...#.."
   "........."},
  {9, 9,   // todo: a checklist
   "........."
   "##.#####."
   "##.#####."
   "........."
   "##.#####."
   "##.#####."
   "........."
   "##.###..."
   "##.###..."},
  {9, 9,   // think: a thought bubble
   "..#####.."
   ".#.....#."
   "#.......#"
   "#.#.#.#.#"
   "#.......#"
   ".#.....#."
   "..##.##.."
   ".#......."
   "#........"},
  {9, 9,   // mcp: a plug
   "..#...#.."
   "..#...#.."
   ".#######."
   ".#.....#."
   ".#.....#."
   "..#...#.."
   "...###..."
   "....#...."
   "....#...."},
};

const Art ART_PIN = {7, 10,   // a pushpin: you picked this session
   ".#####."
   "..###.."
   "..###.."
   "..###.."
   ".#####."
   "#######"
   "...#..."
   "...#..."
   "...#..."
   "...#..."};

const Art ART_CHECK = {9, 9,
   "........."
   "........#"
   ".......##"
   "......##."
   "#....##.."
   "##..##..."
   ".####...."
   "..##....."
   "........."};

const Art ART_CROSS = {9, 9,
   "........."
   ".##...##."
   "..##.##.."
   "...###..."
   "...###..."
   "..##.##.."
   ".##...##."
   "........."
   "........."};

void drawArt(int x, int y, const Art &a) {
  for (uint8_t r = 0; r < a.h; r++)
    for (uint8_t c = 0; c < a.w; c++)
      if (a.rows[r * a.w + c] == '#') oled.drawPixel(x + c, y + r);
}

void sparkle(int x, int y, int r = 2) {
  oled.drawHLine(x - r, y, 2 * r + 1);
  oled.drawVLine(x, y - r, 2 * r + 1);
}

// ============================================================ the yellow strip (rows 0-15)
// One grammar on every screen: a title on the left (in Claude's view, the name of the session you
// are looking at), presence on the right (one pip per session, then the time if there is room).
// When any session needs you, the whole strip turns into a flashing lamp that says who.

// Legacy one-liner: long text scrolls like a ticker.
void drawBand(const char *text) {
  oled.setFont(FONT_TEXT);
  drawTicker(0, 2, 11, 124, text);
}

void drawBandRight(const char *text) {
  oled.setFont(FONT_TEXT);
  oled.drawStr(126 - oled.getStrWidth(text), 11, text);
}

int pipsWidth() { return sessCount ? sessCount * 7 - 2 : 0; }

// One 5x9 pip per session, in the order they were opened: hollow = idle, beating = working,
// "!" = needs you. A bar under a pip marks the session in focus.
void drawPips(int x) {
  uint32_t t = millis();
  for (uint8_t i = 0; i < sessCount; i++) {
    int px = x + i * 7;
    switch (sess[i].st) {
      case S_BUSY:
        if (((t / 320) + i) % 2) oled.drawBox(px, 4, 5, 5);
        else oled.drawBox(px + 1, 5, 3, 3);
        break;
      case S_WAITING:
        if ((t / 350) % 2) {
          oled.drawBox(px + 1, 2, 3, 5);
          oled.drawBox(px + 1, 8, 3, 2);
        }
        break;
      default:
        oled.drawFrame(px, 4, 5, 5);
        break;
    }
    if (sess[i].focused) oled.drawHLine(px, 12, 5);
  }
}

// The right side of the strip: pips (when `pips`), then the time of day if it fits next to a
// title `titleW` pixels wide. Returns the x where the right side begins.
int drawStripRight(int titleW, bool pips) {
  int x = 128;
  if (timeSynced) {
    time_t now = localNow();
    struct tm tmv;
    gmtime_r(&now, &tmv);
    char hm[6];
    snprintf(hm, sizeof(hm), "%02d:%02d", tmv.tm_hour, tmv.tm_min);
    oled.setFont(FONT_SMALL);
    int w = oled.getStrWidth(hm);
    int need = w + (pips && sessCount ? pipsWidth() + 6 : 0);
    if (titleW + 8 + need <= 128) {
      x = 128 - w;
      oled.drawStr(x, 10, hm);
      x -= 6;
    }
  }
  if (pips && sessCount) {
    x -= pipsWidth();
    drawPips(x);
    x -= 5;
  }
  return x;
}

// Title in the tag font, cut to fit. yOff slides it (used when the focus moves to another session).
void drawTitle(const char *title, int x, int maxW, int yOff = 0) {
  oled.setFont(FONT_TAG);
  if ((int)oled.getStrWidth(title) > maxW) oled.setFont(FONT_BOLD);  // a long name: smaller letters before fewer
  if (yOff) oled.setClipWindow(0, 0, 128, 16);
  drawFit(x, 12 + yOff, maxW, title);
  if (yOff) oled.setMaxClipWindow();
}

// A plain strip: title left, presence right.
void drawStrip(const char *title, bool pips = true) {
  oled.setFont(FONT_TAG);
  int tw = min((int)oled.getStrWidth(title), 76);
  int right = drawStripRight(tw, pips);
  drawTitle(title, 1, right - 2);
}

// Who needs you, if anyone, and for how many seconds (0 when the bridge doesn't say): the session
// on the card if it's that one, else the one that has waited longest.
const char *alarmName(uint32_t &secs) {
  secs = 0;
  if (claude.waiting <= 0 || !bridgeAlive()) return nullptr;
  const Sess *who = nullptr;
  for (uint8_t i = 0; i < sessCount; i++) {
    if (sess[i].st != S_WAITING) continue;
    uint32_t s = (millis() - sess[i].startMs) / 1000;
    if (who && !sess[i].focused && s <= secs) continue;
    who = &sess[i];
    secs = s;
    if (who->focused) break;
  }
  return who ? who->name : "Claude";
}

// The lamp: for the first half of every 1.4 s the strip is solid yellow and says "<who> needs you",
// and for how long if that's a while and there is room ("41m"; not where the card says it: `timed`).
// Returns true when it drew the strip, false when the caller should draw its own.
bool drawAlarmStrip(bool timed = true) {
  uint32_t secs;
  const char *who = alarmName(secs);
  if (!who || (millis() / 700) % 2) return false;
  oled.drawBox(0, 0, 128, 16);
  oled.setDrawColor(0);
  char b[48], age[12] = "";
  snprintf(b, sizeof(b), "%s needs you", who);
  oled.setFont(FONT_TAG);
  if (oled.getStrWidth(b) > 122) oled.setFont(FONT_BOLD);
  if (oled.getStrWidth(b) > 122) copyStr(b, sizeof(b), "NEEDS YOU"), oled.setFont(FONT_TAG);
  int w = oled.getStrWidth(b), x = (128 - w) / 2;
  if (timed && waitStage(secs) != W_FINE) {
    fmtAge(age, sizeof(age), secs);
    int aw = strlen(age) * 5;
    if (w + aw + 12 <= 128) x = (128 - aw - 6 - w) / 2 + 1;
    else age[0] = 0;
  }
  oled.drawStr(x, 12, b);
  oled.setFont(FONT_SMALL);
  if (age[0]) oled.drawStr(127 - strlen(age) * 5, 11, age);
  oled.setDrawColor(1);
  return true;
}

// ============================================================ the face
// One face at two sizes. Big, it fills the blue area (asleep, idle, celebrating). When there are
// facts to show it shrinks into the top left corner and the facts slide in beside it: `k` runs
// from 0 (big) to 1 (small), and the geometry follows.

struct Geo { float cx, cy, s; };  // point between the eyes, and scale (1 = big)

constexpr float BIG_X = 64, BIG_Y = 36, MINI_X = 18, MINI_Y = 25, MINI_S = 0.5f;

float ease(float k) { return k * k * (3 - 2 * k); }

Geo faceGeo(float k) {
  float e = ease(constrain(k, 0.0f, 1.0f));
  return {BIG_X + (MINI_X - BIG_X) * e, BIG_Y + (MINI_Y - BIG_Y) * e, 1 + (MINI_S - 1) * e};
}

// One rounded eye centered on (cx, cy). Very flat = closed.
void eye(int cx, int cy, int w, int h) {
  if (h <= 3 || w <= 3) {
    oled.drawBox(cx - w / 2, cy - (h > 1 ? 1 : 0), w, max(h, 1) > 2 ? 2 : max(h, 1));
    return;
  }
  int r = min(min(w, h) / 3, 6);
  if (2 * (r + 1) > min(w, h)) r = max(0, min(w, h) / 2 - 1);
  if (r < 1) oled.drawBox(cx - w / 2, cy - h / 2, w, h);
  else oled.drawRBox(cx - w / 2, cy - h / 2, w, h, r);
}

// idle "life": look around, blink, and now and then a little act
float lookX = 0, lookY = 0;
int targetX = 0, targetY = 0;
uint32_t nextLookAt = 0, nextBlinkAt = 0, blinkUntil = 0;
enum Act : uint8_t { ACT_NONE, ACT_WINK, ACT_HAPPY, ACT_PONDER, ACT_DOUBLE_BLINK, ACT_COUNT };
Act act = ACT_NONE;
uint32_t actStart = 0, nextActAt = 0;

void updateIdleLife() {
  uint32_t now = millis();
  if (now > nextLookAt) {
    targetX = random(-7, 8);
    targetY = random(-3, 4);
    nextLookAt = now + random(1500, 4500);
  }
  lookX += (targetX - lookX) * 0.25f;
  lookY += (targetY - lookY) * 0.25f;
  if (now > nextBlinkAt) {
    blinkUntil = now + 130;
    nextBlinkAt = now + random(2500, 6000);
  }
  if (!nextActAt) nextActAt = now + random(9000, 20000);
  if (act == ACT_NONE && now > nextActAt) {
    act = (Act)random(1, ACT_COUNT);
    actStart = now;
  }
  if (act != ACT_NONE && now - actStart > 1400) {
    act = ACT_NONE;
    nextActAt = now + random(14000, 40000);
  }
}

struct FaceOpts {
  bool thinking = false;  // busy without a tool: gaze up instead of reading
  bool sad = false;       // idle after an error
  bool glance = false;    // small face: look at the text beside it
};

void drawFace(Face f, Geo g, FaceOpts o = FaceOpts()) {
  uint32_t t = millis();
  float s = g.s;
  auto S = [&](float v) { return (int)lroundf(v * s); };
  int cx = (int)lroundf(g.cx), cy = (int)lroundf(g.cy);
  int ex1 = cx - S(20), ex2 = cx + S(20);
  bool small = s < 0.75f;

  switch (f) {
    case F_IDLE: {
      updateIdleLife();
      int ox = S(lookX), oy = S(lookY);
      if (o.glance) ox = S(7), oy = 0;
      int hl = 20, hr = 20;
      bool blink = t < blinkUntil;
      uint32_t at = t - actStart;
      bool happy = false;
      switch (o.sad ? ACT_NONE : act) {
        case ACT_WINK: if (at > 200 && at < 900) hr = 2; break;
        case ACT_HAPPY: happy = at > 150 && at < 1250; break;
        case ACT_PONDER: ox = S(6), oy = S(-4); break;
        case ACT_DOUBLE_BLINK: blink = (at > 100 && at < 230) || (at > 400 && at < 530); break;
        default: break;
      }
      if (blink) hl = hr = 2;
      if (happy) {  // squint into a smile
        for (int d = 0; d < max(1, S(3)); d++) {
          oled.drawLine(ex1 + ox - S(8), cy + S(3) + d, ex1 + ox, cy - S(4) + d);
          oled.drawLine(ex1 + ox, cy - S(4) + d, ex1 + ox + S(8), cy + S(3) + d);
          oled.drawLine(ex2 + ox - S(8), cy + S(3) + d, ex2 + ox, cy - S(4) + d);
          oled.drawLine(ex2 + ox, cy - S(4) + d, ex2 + ox + S(8), cy + S(3) + d);
        }
      } else {
        eye(ex1 + ox, cy + oy, S(16), max(2, S(hl)));
        eye(ex2 + ox, cy + oy, S(16), max(2, S(hr)));
      }
      int mx = cx + ox, my = cy + S(18) + oy / 2;
      int a = S(5), b = max(1, S(2));
      if (o.sad) {  // small frown
        oled.drawLine(mx - a, my + b, mx - b, my);
        oled.drawLine(mx - b, my, mx + b, my);
        oled.drawLine(mx + b, my, mx + a, my + b);
      } else {      // small smile
        oled.drawLine(mx - a, my, mx - b, my + b);
        oled.drawLine(mx - b, my + b, mx + b, my + b);
        oled.drawLine(mx + b, my + b, mx + a, my);
      }
      break;
    }
    case F_BUSY: {
      int ox, oy = 0;
      if (o.glance) ox = S(7);
      else if (o.thinking) ox = S(5) + (int)lroundf(sinf(t * TWO_PI / 2600.0f) * S(2)), oy = -S(5);  // gazing up
      else ox = (int)lroundf(sinf(t * TWO_PI / 1400.0f) * S(6));                                     // reading
      eye(ex1 + ox, cy + oy, S(16), S(12));
      eye(ex2 + ox, cy + oy, S(16), S(12));
      uint8_t active = (t / 220) % 3;  // "typing" dots
      for (uint8_t i = 0; i < 3; i++) {
        int x = cx + S((i - 1) * 8), y = cy + S(small ? 18 : 20);
        if (small) {
          if (i == active) oled.drawBox(x - 1, y - 1, 2, 2);
          else oled.drawPixel(x, y);
        } else {
          oled.drawDisc(x, y, i == active ? 2 : 1);
        }
      }
      break;
    }
    case F_ATTENTION: {
      eye(ex1, cy, S(18), S(24));
      eye(ex2, cy, S(18), S(24));
      oled.setDrawColor(0);  // pupils
      if (small) {
        oled.drawBox(ex1, cy - 2, 2, 2);
        oled.drawBox(ex2, cy - 2, 2, 2);
      } else {
        oled.drawDisc(ex1 + 2, cy - 2, 3);
        oled.drawDisc(ex2 + 2, cy - 2, 3);
      }
      oled.setDrawColor(1);
      if (small) oled.drawFrame(cx - 1, cy + S(18), 3, 3);
      else oled.drawCircle(cx, cy + 20, 3);  // "o" mouth
      int b = (int)(fabsf(sinf(t * PI / 400.0f)) * (small ? 3 : 6));
      if (small) {
        oled.setFont(FONT_TAG);
        oled.drawStr(cx + 20, cy + 6 - b, "!");
      } else {
        oled.setFont(u8g2_font_helvB14_tr);
        oled.drawStr(cx + S(48), cy + S(10) - b, "!");
      }
      break;
    }
    case F_DONE: {
      for (int d = 0; d < max(1, S(3)); d++) {  // happy "^" eyes
        oled.drawLine(ex1 - S(8), cy + S(4) + d, ex1, cy - S(4) + d);
        oled.drawLine(ex1, cy - S(4) + d, ex1 + S(8), cy + S(4) + d);
        oled.drawLine(ex2 - S(8), cy + S(4) + d, ex2, cy - S(4) + d);
        oled.drawLine(ex2, cy - S(4) + d, ex2 + S(8), cy + S(4) + d);
      }
      for (int d = 0; d < max(1, S(2)); d++) {  // big smile
        oled.drawLine(cx - S(10), cy + S(14) + d, cx - S(5), cy + S(19) + d);
        oled.drawLine(cx - S(5), cy + S(19) + d, cx + S(5), cy + S(19) + d);
        oled.drawLine(cx + S(5), cy + S(19) + d, cx + S(10), cy + S(14) + d);
      }
      if (!small) {
        const int8_t sp[4][2] = {{-48, -10}, {48, -12}, {-44, 18}, {44, 16}};
        for (uint8_t i = 0; i < 4; i++)
          if (((t / 140) + i) % 3 == 0) sparkle(cx + S(sp[i][0]), cy + S(sp[i][1]));
      }
      break;
    }
    case F_SLEEP:
    default: {
      int breath = small ? 0 : (int)lroundf(sinf(t * TWO_PI / 4200.0f));  // breathing: a pixel up, a pixel down
      eye(ex1, cy + S(4) + breath, S(16), 2);
      eye(ex2, cy + S(4) + breath, S(16), 2);
      oled.setFont(small ? FONT_TINY : FONT_TEXT);
      for (uint8_t i = 0; i < 3; i++) {  // floating z's
        float p = ((t + i * 900) % 2700) / 2700.0f;
        oled.drawStr(cx + S(34) + i * S(5) + (int)(p * S(6)), cy + S(12) - (int)(p * S(20)), "z");
      }
      break;
    }
  }
}

// ============================================================ kept waiting: the scene
// While a session has been waiting for you for two minutes or more, the heading gives up some room
// and Blip gets a stage: 82 pixels wide, between the strip and the text (rows 16-37). What it asks
// stays where it was, in full, below. Every scene is drawn from the time alone, so each loops.

constexpr int SCENE_W = 82, FLOOR_Y = 37;
constexpr int FACE_X = 24, FACE_Y = 25;   // between the eyes
Wait sceneStage = W_FINE;
uint32_t sceneMs = 0;        // when this stage came on

const Art ART_SPIDER = {9, 5,
   ".#.###.#."
   "#.#####.#"
   ".#######."
   "#.#####.#"
   ".#.....#."};

const Art ART_SPIDER_2 = {9, 5,   // its legs, the other way
   "#..###..#"
   ".#######."
   "#.#####.#"
   ".#######."
   "#.......#"};

const Art ART_BONE = {7, 3, "##...##" ".#####." "##...##"};
const Art ART_FIST = {13, 11,     // a fist from the right, its wrist on the right edge
   "..#####......"
   ".########...."
   "##########..."
   "#...########."
   "#############"
   "#...#########"
   "#############"
   "#...#########"
   "###########.."
   ".########...."
   "..#####......"};

// 0 -> 1 -> 0 while p goes from 0 to 1, and 0 outside
float bump(float p) { return p <= 0 || p >= 1 ? 0 : sinf(p * (float)PI); }

void sceneClip() { oled.setClipWindow(0, 16, SCENE_W, FLOOR_Y + 1); }

// An eye whose upper `lid` rows are shut, with a pupil at (px, py) from its middle (px 99: none)
void lidEye(int cx, int cy, int w, int h, int lid, int px = 99, int py = 0) {
  eye(cx, cy, w, h);
  oled.setDrawColor(0);
  if (lid > 0) oled.drawBox(cx - w / 2, cy - h / 2, w, lid);
  if (px != 99) oled.drawBox(cx + px - 1, cy + py - 1, 3, 3);
  oled.setDrawColor(1);
}

// An eye shut from tiredness: a shallow bowl
void shutEye(int cx, int cy) {
  oled.drawBox(cx - 3, cy + 2, 7, 2);
  oled.drawBox(cx - 4, cy + 1, 2, 2);
  oled.drawBox(cx + 3, cy + 1, 2, 2);
  oled.drawVLine(cx - 5, cy - 1, 3);
  oled.drawVLine(cx + 5, cy - 1, 3);
}

// A clock hand from (cx, cy): n of 12
void clockHand(int cx, int cy, int n, float len) {
  float a = n * TWO_PI / 12;
  oled.drawLine(cx, cy, cx + (int)lroundf(sinf(a) * len), cy - (int)lroundf(cosf(a) * len));
}

// 2 min: it looks at its watch, then at you, then at its watch
void sceneWatch(uint32_t t, uint32_t in, int dx) {
  uint32_t p = t % 4200;
  bool you = p > 2500 && p < 3900;
  bool blink = p > 2500 && p < 2620;
  int cx = FACE_X + dx, h = blink ? 2 : 12;
  for (int s = -1; s <= 1; s += 2) {
    int up = you && !blink && s > 0 ? 1 : 0;
    lidEye(cx + s * 10, FACE_Y + 2 - up, 9, h, 0, blink ? 99 : you ? 0 : 2, you ? 0 : 3);
    if (up) oled.drawHLine(cx + 6, FACE_Y - 7, 9);       // one eyebrow goes up
  }
  oled.drawHLine(cx - 3, FLOOR_Y - 1, 6);
  // the arm comes in from below, the watch on its wrist; it sinks a little while it looks at you
  float up = ease(min(1.0f, in / 350.0f));
  int y = FLOOR_Y - 10 + (int)((1 - up) * 24) + (you ? (int)(bump((p - 2500) / 1400.0f) * 5) : 0);
  sceneClip();
  drawArt(42 + dx, y - 5, ART_FIST);
  oled.drawBox(55 + dx, y - 2, 30, 6);
  oled.drawBox(74 + dx, y - 5, 12, 12);                  // the sleeve
  oled.setDrawColor(0);
  oled.drawVLine(73 + dx, y - 5, 12);
  oled.drawDisc(63 + dx, y + 1, 9);
  oled.setDrawColor(1);
  oled.drawDisc(63 + dx, y + 1, 8);
  oled.setDrawColor(0);
  clockHand(63 + dx, y + 1, (t / 2400) % 12, 4);
  clockHand(63 + dx, y + 1, (t / 200) % 12, 6);
  oled.setDrawColor(1);
  oled.setMaxClipWindow();
}

// 5 min: it drums its fingers
void sceneDrum(uint32_t t, uint32_t in, int dx) {
  int cx = FACE_X + dx;
  uint32_t p = t % 5200;
  int px = p > 3600 && p < 4600 ? -2 : 1;                // a look away, and back at you
  bool blink = p > 3500 && p < 3620;
  lidEye(cx - 10, FACE_Y, 10, 12, blink ? 10 : 5, blink ? 99 : px, 2);
  lidEye(cx + 10, FACE_Y, 10, 12, blink ? 10 : 5, blink ? 99 : px, 2);
  oled.drawHLine(cx - 5, FLOOR_Y - 3, 8);                // a mouth pulled to one side
  oled.drawPixel(cx + 3, FLOOR_Y - 4);
  oled.drawPixel(cx + 4, FLOOR_Y - 5);

  int hx = 46 + dx + (int)((1 - ease(min(1.0f, in / 350.0f))) * 40);
  sceneClip();
  oled.drawHLine(42 + dx, FLOOR_Y, SCENE_W);             // the table
  uint32_t beat = t % 900;
  for (int i = 0; i < 4; i++) {                          // little finger first
    float up = bump(((int)beat - i * 110) / 200.0f);
    int tip = FLOOR_Y - 1 - (int)(up * 6);
    oled.drawRBox(hx + i * 6, 23, 5, tip - 23, 2);
  }
  oled.drawRBox(hx - 1, 19, 25, 8, 3);                   // the back of the hand, and the arm
  oled.drawBox(hx + 18, 20, 40, 6);
  oled.setMaxClipWindow();
}

// 15 min: it sighs
void sceneSigh(uint32_t t, uint32_t in, int dx) {
  (void)in;
  uint32_t p = t % 5200;
  int cx = FACE_X + dx;
  sceneClip();
  if (p < 900) {                                         // breathing in: up, eyes shut
    int y = FACE_Y - (int)(ease(p / 900.0f) * 4);
    shutEye(cx - 10, y);
    shutEye(cx + 10, y);
    oled.drawHLine(cx - 2, y + 8, 5);
  } else if (p < 2700) {                                 // and all the way out
    int y = FACE_Y - 4 + (int)(ease(min(1.0f, (p - 900) / 700.0f)) * 8);
    shutEye(cx - 10, y);
    shutEye(cx + 10, y);
    oled.drawCircle(cx, y + 7, 2);
  } else {                                               // then its eyes go round, the long way
    float a = (p - 2900) / 1400.0f;
    int px = 2, py = 3;
    bool roll = a > 0 && a < 1;
    if (a <= 0) px = -3, py = 1;
    if (roll) px = (int)lroundf(-cosf(a * (float)PI) * 3), py = 1 - (int)lroundf(sinf(a * (float)PI) * 4);
    lidEye(cx - 10, FACE_Y + 2, 10, 12, a < 1 ? 0 : 6, px, py);
    lidEye(cx + 10, FACE_Y + 2, 10, 12, a < 1 ? 0 : 6, px, py);
    oled.drawHLine(cx - 4, FLOOR_Y - 1, 9);
  }
  if (p >= 1000 && p < 4000) {                           // the sigh itself, on its way out
    float q = (p - 1000) / 3000.0f;
    char word[7];
    copyStr(word, min(7, 2 + (int)(q * 24)), "*sigh*");
    oled.setFont(FONT_TEXT);
    if (q < 0.8f || (t / 66) % 2) oled.drawStr(cx + 20, FLOOR_Y - 1 - (int)(q * 10), word);
  }
  oled.setMaxClipWindow();
}

// A cobweb in a corner, r across: spokes, and rings that sag toward the corner. sx: 1 opens to the right
void cobweb(int x, int y, int r, int sx, int rings) {
  const float A[4] = {0.06f, 0.52f, 1.05f, 1.51f};
  for (int i = 0; i < 4; i++) {
    float q = i == 0 || i == 3 ? r : r * 0.96f;
    oled.drawLine(x, y, x + sx * (int)lroundf(cosf(A[i]) * q), y + (int)lroundf(sinf(A[i]) * q));
  }
  for (int n = 1; n <= rings; n++) {
    float q = r * (n + 0.25f) / (rings + 0.6f);
    for (int i = 0; i < 3; i++)
      oled.drawLine(x + sx * (int)lroundf(cosf(A[i]) * q), y + (int)lroundf(sinf(A[i]) * q),
                    x + sx * (int)lroundf(cosf(A[i + 1]) * q), y + (int)lroundf(sinf(A[i + 1]) * q));
  }
}

// 30 min: cobwebs, and somebody has moved in
void sceneWeb(uint32_t t, uint32_t in, int dx) {
  int cx = FACE_X + 12 + dx;
  // down on its thread, a look around, and up again
  uint32_t p = t % 7000;
  float d = p < 1600 ? ease(p / 1600.0f) : p < 4800 ? 1 : p < 6400 ? 1 - ease((p - 4800) / 1600.0f) : 0;
  if (in < 900) d = min(d, in / 900.0f);
  int sy = 15 + (int)(d * 15);
  int sx = 66 + (p > 1600 && p < 4800 ? (int)lroundf(sinf((p - 1600) * TWO_PI / 1600.0f) * 2) : 0);

  sceneClip();
  cobweb(0, 16, 25, 1, 3);
  cobweb(SCENE_W - 1, 16, 11, -1, 1);
  bool blink = p > 5200 && p < 5500;
  for (int s = -1; s <= 1; s += 2) {
    int ex = cx + s * 10;
    oled.setDrawColor(0);                                // the threads stop short of its eyes
    oled.drawBox(ex - 6, FACE_Y, 12, 10);
    oled.setDrawColor(1);
    lidEye(ex, FACE_Y + 2, 10, 12, blink ? 10 : 5, blink ? 99 : 2, sy < 24 ? 1 : 2);
  }
  oled.drawHLine(cx - 3, FLOOR_Y - 1, 7);
  oled.drawLine(66, 16, sx, sy);
  drawArt(sx - 4, sy, (t / 260) % 2 ? ART_SPIDER : ART_SPIDER_2);
  oled.setMaxClipWindow();
}

// Blip's skull, antenna and all. jaw: how far it hangs open; glow: a light in its eyes
void skull(int x, int y, int jaw, bool glow) {
  oled.drawLine(x + 16, y, x + 18, y - 2);
  oled.drawBox(x + 18, y - 4, 2, 2);
  oled.drawRBox(x, y, 24, 13, 4);
  oled.drawBox(x + 4, y + 13 + jaw, 16, 4);
  oled.setDrawColor(0);
  oled.drawRBox(x + 3, y + 3, 7, 7, 2);
  oled.drawRBox(x + 14, y + 3, 7, 7, 2);
  oled.drawPixel(x + 12, y + 9);
  oled.drawHLine(x + 11, y + 10, 3);
  for (int i = 0; i < 4; i++) oled.drawVLine(x + 6 + i * 4, y + 13 + jaw, 3);
  oled.drawHLine(x + 4, y + 12, 16);
  oled.setDrawColor(1);
  if (glow) {
    oled.drawBox(x + 5, y + 5, 3, 3);
    oled.drawBox(x + 16, y + 5, 3, 3);
  }
}

// 2 h: what is left of it. The fingers still drum.
void sceneBones(uint32_t t, uint32_t in, int dx) {
  (void)in;
  bool start = dx != 0;                                  // you answered: a light goes on in there
  uint32_t p = t % 6000;
  int jaw = p > 3000 && p < 3900 && (t / 90) % 2 ? 1 : 0;   // its teeth chatter
  sceneClip();
  skull(2 + dx, 20, start ? 1 : jaw, start);
  // lying on its back: spine, ribs
  int x = 29 + dx, by = FLOOR_Y - 4;
  oled.drawHLine(x, by, 25);
  oled.drawHLine(x, by + 1, 25);
  for (int i = 0; i < 4; i++) {
    int rx = x + 4 + i * 5, h = i == 3 ? 6 : 8;
    oled.drawVLine(rx, by - h, h + 4);
    oled.drawHLine(rx + 1, by - h - 1, 2);
  }
  // an arm, up from the elbow, and the hand that drummed
  oled.drawLine(x + 25, by, x + 31, by - 11);
  oled.drawLine(x + 26, by, x + 32, by - 11);
  oled.drawBox(x + 30, by - 13, 4, 3);
  oled.drawLine(x + 34, by - 11, x + 40, by - 4);
  oled.drawLine(x + 34, by - 10, x + 40, by - 3);
  uint32_t beat = t % 1500;
  for (int i = 0; i < 4; i++) {
    float up = bump(((int)beat - i * 130) / 240.0f);
    int fx = x + 40 + i * 4;
    oled.drawLine(fx - 1, by - 4, fx + 1, FLOOR_Y - (int)(up * 4));
    oled.drawPixel(fx, by - 4);
  }
  oled.drawHLine(x + 39, by - 4, 14);
  oled.setMaxClipWindow();
}

void drawScene(Wait stage, int dx = 0) {
  uint32_t t = millis();
  if (stage != sceneStage) sceneStage = stage, sceneMs = t;
  uint32_t in = t - sceneMs;
  switch (stage) {
    case W_WATCH: sceneWatch(t, in, dx); break;
    case W_DRUM:  sceneDrum(t, in, dx); break;
    case W_SIGH:  sceneSigh(t, in, dx); break;
    case W_WEB:   sceneWeb(t, in, dx); break;
    case W_BONES: sceneBones(t, in, dx); break;
    default: break;
  }
}

// ============================================================ Claude: the session in focus

uint32_t focusSecs() { return (millis() - focus.startMs) / 1000; }

// How long the request on this card has been open; on another session's card, the one that has
// waited longest. 0: nobody waits.
uint32_t waitedSecs() {
  if (!bridgeAlive() || claude.waiting <= 0) return 0;
  if (focus.present && focus.st == S_WAITING) return focusSecs();
  uint32_t most = 0;
  for (uint8_t i = 0; i < sessCount; i++)
    if (sess[i].st == S_WAITING) most = max<uint32_t>(most, (millis() - sess[i].startMs) / 1000);
  return most;
}

// Segmented progress: one segment per todo. Done = solid, the one in progress beats, the rest hollow.
void drawTodoBar(int x, int y, int w, int h) {
  int n = focus.todoTotal;
  if (n <= 0) return;
  if (n > 24) {  // too many for segments: a plain bar
    oled.drawFrame(x, y, w, h);
    oled.drawBox(x, y, w * focus.todoDone / n, h);
    return;
  }
  for (int i = 0; i < n; i++) {
    int x0 = x + (w + 1) * i / n, x1 = x + (w + 1) * (i + 1) / n - 1;
    int sw = x1 - x0;
    if (i < focus.todoDone) oled.drawBox(x0, y, sw, h);
    else if (i == focus.todoDone && focus.st == S_BUSY && (millis() / 400) % 2) oled.drawBox(x0, y, sw, h);
    else oled.drawFrame(x0, y, sw, h);
  }
}

// The line under the action: the todo in progress, else your prompt.
void drawContextLine(int x, int y, uint8_t slot) {
  oled.setFont(FONT_SMALL);
  char b[128];
  if (focus.todoTotal && focus.task[0]) copyStr(b, sizeof(b), focus.task);
  else if (focus.prompt[0]) snprintf(b, sizeof(b), "\"%s\"", focus.prompt);
  else return;
  drawTicker(slot, x, y, 128 - x, b);
}

// The bottom row: todo progress, else this turn's counters.
void drawMetaRow(int x, bool counters) {
  char b[40];
  if (focus.todoTotal) {
    snprintf(b, sizeof(b), "%u/%u", focus.todoDone, focus.todoTotal);
    oled.setFont(FONT_SMALL);
    int w = oled.getStrWidth(b);
    drawTodoBar(x, 58, 122 - w - x, 5);
    oled.drawStr(128 - w, 63, b);
  } else if (counters && (focus.tools || focus.files)) {
    oled.setFont(FONT_SMALL);
    if (focus.files) snprintf(b, sizeof(b), "%u tool%s  %u file%s", focus.tools, focus.tools == 1 ? "" : "s", focus.files, focus.files == 1 ? "" : "s");
    else snprintf(b, sizeof(b), "%u tool%s", focus.tools, focus.tools == 1 ? "" : "s");
    oled.drawStr(x, 63, b);
  }
}

// Heading beside the small face: icon, bold word from `left` on, a time on the right.
// A long word ("Thinking") gives up its icon before it gives up letters.
void drawHeading(int x, int left, const Art *icon, const char *word, const char *right) {
  oled.setFont(FONT_SMALL);
  int rw = oled.getStrWidth(right);
  oled.drawStr(x + 128 - rw, 29, right);
  int tx = x + left, end = x + 128 - rw - 2;
  oled.setFont(FONT_TAG);
  int ww = oled.getStrWidth(word);
  if (icon && icon->w && tx + icon->w + 2 + ww <= end) {
    drawArt(tx, 20, *icon);
    tx += icon->w + 2;
  }
  if (tx + ww > end) oled.setFont(FONT_BOLD);
  drawFit(tx, 30, end - tx, word);
}

// The same beside a scene (kept waiting): both in the corner, the word over the time
void drawCornerHeading(int x, const char *word, const char *right) {
  oled.setFont(FONT_BOLD);
  oled.drawStr(x + 128 - oled.getStrWidth(word), 26, word);
  oled.setFont(FONT_SMALL);
  oled.drawStr(x + 128 - oled.getStrWidth(right), 35, right);
}

// Working: what it is doing right now, for how long, and how far along.
void drawNowCard(int x, bool scene) {
  char el[12];
  fmtClock(el, sizeof(el), focusSecs());
  if (scene) drawCornerHeading(x, focus.verb[0] ? focus.verb : "Working", el);
  else drawHeading(x, 40, &ICONS[focus.icon], focus.verb[0] ? focus.verb : "Working", el);
  if (focus.obj[0]) {
    oled.setFont(FONT_TEXT);
    drawTicker(1, x + 1, 46, 127, focus.obj);
    drawContextLine(x + 1, 55, 2);
  } else if (focus.todoTotal && focus.task[0]) {
    drawContextLine(x + 1, 46, 2);
  } else if (focus.prompt[0]) {  // thinking: your prompt takes the stage, on two lines
    static char lines[2][26];
    bool more = false;
    int n = wrapText(focus.prompt, lines, 2, 25, &more);
    if (more && n == 2) {
      int len = strlen(lines[1]);
      if (len > 23) len = 23;
      strcpy(lines[1] + len, "..");
    }
    oled.setFont(FONT_SMALL);
    for (int i = 0; i < n; i++) oled.drawStr(x + 1, 46 + i * 9, lines[i]);
  }
  drawMetaRow(x + 1, true);
}

// Needs you: what it wants to do, in full, and how long it has been asking.
void drawAskCard(int x, bool scene) {
  char el[12], word[20];
  fmtClock(el, sizeof(el), focusSecs());
  snprintf(word, sizeof(word), "%s?", focus.verb[0] ? focus.verb : "Allow");
  if (scene) drawCornerHeading(x, word, el);
  else drawHeading(x, 46, nullptr, word, el);  // the bouncing "!" stands where the icon would be
  static char lines[2][26];
  bool more = false;
  int n = wrapText(focus.obj[0] ? focus.obj : "Claude is waiting for your answer", lines, 2, 21, &more);
  oled.setFont(FONT_TEXT);
  if (n == 2 && more) {  // longer than two lines: the second one scrolls through the rest
    oled.drawStr(x + 1, 46, lines[0]);
    drawTicker(1, x + 1, 57, 127, focus.obj + strlen(lines[0]) + (focus.obj[strlen(lines[0])] == ' ' ? 1 : 0));
  } else {
    for (int i = 0; i < n; i++) oled.drawStr(x + 1, 46 + i * 11, lines[i]);
    if (n < 2) drawContextLine(x + 1, 57, 2);  // room to spare: what you asked for
  }
  // marching dashes along the bottom edge: something is waiting
  int off = (millis() / 60) % 8;
  for (int dx = -8 + off; dx < 128; dx += 8) oled.drawHLine(x + dx, 63, 4);
}

// Just finished: how the turn went.
void drawSummaryCard(int x) {
  char d[12];
  fmtClock(d, sizeof(d), focus.dur);
  bool err = focus.res == 2;
  drawHeading(x, 40, err ? &ART_CROSS : &ART_CHECK, err ? "Error" : "Done", focus.dur ? d : "");
  char b[48];
  oled.setFont(FONT_TEXT);
  if (err) snprintf(b, sizeof(b), "the turn hit an error");
  else if (focus.files) snprintf(b, sizeof(b), "%u tool%s, %u file%s", focus.tools, focus.tools == 1 ? "" : "s", focus.files, focus.files == 1 ? "" : "s");
  else if (focus.tools) snprintf(b, sizeof(b), "%u tool%s used", focus.tools, focus.tools == 1 ? "" : "s");
  else snprintf(b, sizeof(b), "no tools needed");
  oled.drawStr(x + 1, 46, b);
  drawContextLine(x + 1, 55, 2);
  drawMetaRow(x + 1, false);
}

enum Card : uint8_t { CARD_NONE, CARD_NOW, CARD_ASK, CARD_SUMMARY };
float cardK = 0;             // 0 = big face, 1 = small face with a card beside it
Card shownCard = CARD_NONE;  // the card on screen (kept while it slides out)

// The focus session's face: like currentFace(), but for one session.
Face focusFace() {
  if (!bridgeAlive() || claude.total == 0) return F_SLEEP;
  if (focus.present && focus.st == S_WAITING) return F_ATTENTION;
  if (celebrating()) return F_DONE;
  if (!focus.present) return currentFace();
  if (focus.st == S_BUSY) return F_BUSY;
  return F_IDLE;
}

void drawClaudeStrip(Face f) {
  if (!bridgeAlive()) return drawBand(everConnected ? "bridge offline" : "waiting for bridge...");
  if (drawAlarmStrip(!(focus.present && focus.st == S_WAITING))) return;
  if (!claude.rich) {  // an older bridge: its one-line summary
    const char *band = claude.msg;
    if (!band[0]) band = f == F_BUSY ? "working..." : f == F_ATTENTION ? "needs you" : f == F_DONE ? "done!" : f == F_SLEEP ? "no sessions" : "idle";
    return drawBand(band);
  }
  if (!focus.present) return drawStrip("no sessions", false);

  const char *title = focus.name;
  int right;
  oled.setFont(FONT_TAG);
  if (f == F_DONE) {
    if (doneName[0]) title = doneName;
    oled.setFont(FONT_TEXT);
    right = 127 - oled.getStrWidth("done!");
    oled.drawStr(right, 11, "done!");
    right -= 4;
  } else {
    int tw = min(oled.getStrWidth(title) + (focus.pin ? 9 : 0), 76);
    right = drawStripRight(tw, sessCount > 1);
  }
  int x = 1;
  uint32_t since = millis() - focusChangedMs;
  int yOff = since < 240 ? (int)(14 * (1 - ease(since / 240.0f))) : 0;  // a new session slides up into place
  if (focus.pin && f != F_DONE) {
    oled.setClipWindow(0, 0, 128, 16);
    drawArt(0, 2 + yOff, ART_PIN);
    oled.setMaxClipWindow();
    x = 10;
  }
  drawTitle(title, x, right - x - 1, yOff);
}

bool finallyOn();
void drawFinally();

void drawClaude() {
  if (finallyOn()) {       // the answer came after a long wait
    cardK = 0.35f;         // when it's over, the face shrinks from here and the next card slides in
    shownCard = CARD_NONE;
    return drawFinally();
  }
  Face f = focusFace();
  Card want = CARD_NONE;
  if (claude.rich && focus.present) {
    if (f == F_ATTENTION) want = CARD_ASK;
    else if (f == F_BUSY) want = CARD_NOW;
    else if (f == F_IDLE && focus.res && focusSecs() < 60) want = CARD_SUMMARY;
  }
  // morph: the face shrinks first, then the card slides in from the right (and back)
  if (want != CARD_NONE) {
    if (shownCard != want && cardK < 0.45f) shownCard = want;         // nothing on screen yet
    else if (shownCard != want) shownCard = want, actionChangedMs = millis();  // card to card: swap
    cardK = min(1.0f, cardK + 0.09f);
  } else {
    cardK = max(0.0f, cardK - 0.09f);
    if (cardK <= 0) shownCard = CARD_NONE;
  }

  drawClaudeStrip(f);

  Wait stage = cardK >= 1 && (shownCard == CARD_ASK || shownCard == CARD_NOW) ? waitStage(waitedSecs()) : W_FINE;
  if (stage == W_FINE) sceneStage = W_FINE;
  bool scene = stage != W_FINE;
  if (shownCard != CARD_NONE && cardK > 0.4f) {
    int x = (int)((1 - ease((cardK - 0.4f) / 0.6f)) * 110);
    switch (shownCard) {
      case CARD_NOW: drawNowCard(x, scene); break;
      case CARD_ASK: drawAskCard(x, scene); break;
      case CARD_SUMMARY: drawSummaryCard(x); break;
      default: break;
    }
  }
  if (scene) return drawScene(stage);
  FaceOpts o;
  o.thinking = focus.present && focus.icon == IC_THINK;
  o.sad = shownCard == CARD_SUMMARY && focus.res == 2;
  o.glance = cardK >= 1 && millis() - actionChangedMs < 450;
  drawFace(f, faceGeo(cardK), o);
}

// ============================================================ finally!
// You answered, after two minutes or more. What was left of Blip gives a start, pulls itself
// together, and jumps for joy with both hands up, while bits of the wait rain down: cogs, dust,
// cobwebs, bones. Then the card of what Claude does next slides in.

constexpr uint32_t START_MS = 420, FINALLY_MS = 3200;

bool finallyOn() {
  if (!finallyAt) return false;
  uint32_t t = millis() - finallyAt;
  // another session is still waiting: its question comes first (a moment later, once the bridge has said so)
  if (t >= FINALLY_MS || (t > 200 && claude.waiting > 0 && focus.present && focus.st == S_WAITING)) finallyAt = 0;
  return finallyAt != 0;
}

void drawFinallyStrip(uint32_t t) {
  if (t < START_MS + 900) {   // the lamp, one last time, steady
    oled.drawBox(0, 0, 128, 16);
    oled.setDrawColor(0);
    oled.setFont(FONT_TAG);
    const char *w = t < START_MS ? "!" : "finally!";
    oled.drawStr((128 - oled.getStrWidth(w)) / 2, 12, w);
    oled.setDrawColor(1);
    return;
  }
  char b[16], age[12];
  fmtAge(age, sizeof(age), finallySecs);
  snprintf(b, sizeof(b), "after %s", age);
  oled.setFont(FONT_TEXT);
  int right = 127 - oled.getStrWidth(b);
  oled.drawStr(right, 11, b);
  drawTitle(finallyName[0] ? finallyName : "finally!", 1, right - 6);
}

// A hand in the air: an open mitten on an arm that comes up from the bottom edge
void cheerHand(int x, int y, int side) {
  oled.drawRBox(x - 5, y - 6, 11, 11, 4);
  oled.drawRBox(x - side * 7 - 1, y - 2, 4, 6, 1);
  for (int i = 0; i < 4; i++) oled.drawLine(x - 2 + i, y + 4, x - 2 + i - side * 5, 64);
}

void drawFinally() {
  uint32_t t = millis() - finallyAt;
  drawFinallyStrip(t);
  if (t < START_MS) {   // a start: everything rattles
    drawScene((Wait)finallyStage, (t / 45) % 2 ? 1 : -1);
    return;
  }
  t -= START_MS;
  oled.setClipWindow(0, 16, 128, 64);
  // out of a ring of sparks
  if (t < 330) {
    float q = t / 330.0f;
    for (int i = 0; i < 12; i++) {
      float a = i * TWO_PI / 12, r0 = 8 + q * 44, r1 = r0 + 10 * (1 - q) + 2;
      oled.drawLine(64 + (int)(cosf(a) * r0 * 1.4f), 40 + (int)(sinf(a) * r0), 64 + (int)(cosf(a) * r1 * 1.4f), 40 + (int)(sinf(a) * r1));
    }
  }
  // bits of the wait, thrown up and falling
  uint32_t seed = finallyAt;
  for (int i = 0; i < 14; i++) {
    seed = seed * 1103515245u + 12345u;
    float vx = (int)((seed >> 16) % 100) - 50, vy = -60 - (int)((seed >> 8) % 60), s = t / 1000.0f;
    int x = 64 + (i % 2 ? 16 : -16) + (int)(vx * s * 1.3f), y = 44 + (int)(vy * s + 62 * s * s);
    if (y > 68) continue;
    int spin = (t / 110 + i) % 2;
    switch (finallyStage) {
      case W_BONES:
        if (i % 2) { drawArt(x - 3, y - 1, ART_BONE); break; }
        oled.drawVLine(x, y - 3, 6);
        oled.drawBox(x - 1, y - 4, 3, 2);
        oled.drawBox(x - 1, y + 2, 3, 2);
        break;
      case W_WEB:
        if (i == 0) drawArt(x - 4, y - 2, spin ? ART_SPIDER : ART_SPIDER_2);
        else if (spin) oled.drawLine(x - 3, y, x + 3, y - 2);
        else oled.drawLine(x - 2, y - 2, x + 2, y + 2);
        break;
      case W_WATCH:
        if (i == 0) { oled.drawDisc(x, y, 6); oled.setDrawColor(0); clockHand(x, y, t / 60 % 12, 4); oled.setDrawColor(1); break; }
        // fall through
      default:
        if (spin) oled.drawBox(x - 1, y - 1, 3, 3);
        else oled.drawHLine(x - 2, y, 5);
    }
  }
  // Blip, jumping: higher at first
  float beat = t / 400.0f, hop = fabsf(sinf(beat * (float)PI)) * max(2.0f, 9 - beat * 1.4f);
  float pop = t < 260 ? ease(t / 260.0f) : 1;
  Geo g = {64, 40 - hop, 0.5f + 0.5f * pop};
  oled.setDrawColor(0);
  oled.drawRBox(36, 24 - (int)hop, 57, 40, 8);   // nothing falls in front of its face
  oled.setDrawColor(1);
  drawFace(F_DONE, g);
  if (t > 160) {
    int w = (int)lroundf(sinf(t * TWO_PI / 420.0f) * 3), in = t < 420 ? (int)((1 - ease((t - 160) / 260.0f)) * 34) : 0;
    cheerHand(18 + w, 36 - (int)hop + in, -1);
    cheerHand(110 + w, 36 - (int)hop + in, 1);
  }
  oled.setMaxClipWindow();
}

// ============================================================ sessions: everyone at a glance

void drawSessions() {
  if (!drawAlarmStrip()) {
    char title[24];
    if (!bridgeAlive()) copyStr(title, sizeof(title), "bridge offline");
    else if (claude.total == 0) copyStr(title, sizeof(title), "no sessions");
    else snprintf(title, sizeof(title), "%d session%s", claude.total, claude.total == 1 ? "" : "s");
    drawStrip(title, false);
  }
  if (!sessCount) {
    drawFace(F_SLEEP, faceGeo(0));
    return;
  }
  // up to 4 rows; more sessions than that take turns, a page every 4 s
  uint8_t first = 0;
  if (sessCount > 4) first = ((millis() / 4000) % ((sessCount + 3) / 4)) * 4;
  for (uint8_t r = 0; r < 4 && first + r < sessCount; r++) {
    const Sess &s = sess[first + r];
    int y = 16 + r * 12;
    if (s.focused) {
      oled.drawRBox(0, y, 128, 12, 2);
      oled.setDrawColor(0);
    }
    uint32_t t = millis();
    switch (s.st) {  // the same pips as in the strip
      case S_BUSY:
        if (((t / 320) + first + r) % 2) oled.drawBox(3, y + 3, 5, 5);
        else oled.drawBox(4, y + 4, 3, 3);
        break;
      case S_WAITING:
        if ((t / 350) % 2) {
          oled.drawBox(4, y + 2, 3, 5);
          oled.drawBox(4, y + 8, 3, 2);
        }
        break;
      default:
        oled.drawFrame(3, y + 3, 5, 5);
        break;
    }
    char age[12];
    uint32_t secs = (millis() - s.startMs) / 1000;
    if (s.st == S_IDLE) fmtAge(age, sizeof(age), secs);
    else fmtClock(age, sizeof(age), secs);
    oled.setFont(FONT_SMALL);
    int aw = oled.getStrWidth(age);
    oled.drawStr(126 - aw, y + 9, age);
    const char *what = s.st == S_WAITING ? "needs you" : s.st == S_BUSY ? s.verb : "idle";
    int ww = oled.getStrWidth(what);
    oled.drawStr(126 - aw - 5 - ww, y + 9, what);
    oled.setFont(FONT_BOLD);
    drawFit(12, y + 10, 126 - aw - 5 - ww - 4 - 12, s.name);
    oled.setDrawColor(1);
  }
}

// ============================================================ clock

float peekK = 0;          // 0 = clock, 1 = the buddy has popped up
uint32_t nextPeekAt = 0, peekStart = 0;

void drawClock(Face f) {
  if (!timeSynced) {
    drawBand("clock: waiting for time");
    oled.setFont(FONT_CLOCK);
    oled.drawStr(20, 58, "--:--");
    return;
  }
  static const char *const DAYS[] = {"Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"};
  static const char *const MONTHS[] = {"Jan", "Feb", "Mar", "Apr", "May", "Jun",
                                       "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"};
  time_t now = localNow();
  struct tm tmv;
  gmtime_r(&now, &tmv);

  if (!drawAlarmStrip()) {
    char date[24];
    snprintf(date, sizeof(date), "%s %d %s", DAYS[tmv.tm_wday], tmv.tm_mday, MONTHS[tmv.tm_mon]);
    oled.setFont(FONT_TAG);
    oled.drawStr(1, 12, date);
    if (!bridgeAlive()) {
      oled.setFont(FONT_SMALL);
      oled.drawStr(128 - oled.getStrWidth("offline"), 10, "offline");
    } else if (sessCount) {
      drawPips(128 - pipsWidth());
    }
  }

  // Now and then the buddy peeks in: the time slides up out of the way, the face rises, looks
  // around, and ducks again. Never while Claude is busy, so the clock stays readable then.
  uint32_t ms = millis();
  bool quiet = f == F_IDLE || f == F_SLEEP;
  if (!nextPeekAt) nextPeekAt = ms + random(150000, 420000);
  if (quiet && !peekStart && ((int32_t)(ms - nextPeekAt) > 0 || peekNow)) peekStart = ms ? ms : 1;
  peekNow = false;
  bool up = peekStart && quiet && ms - peekStart < 3200;
  peekK = up ? min(1.0f, peekK + 0.1f) : max(0.0f, peekK - 0.1f);
  if (peekStart && !up && peekK <= 0) {
    peekStart = 0;
    nextPeekAt = ms + random(150000, 420000);
  }
  int lift = (int)(ease(peekK) * 48);

  oled.setClipWindow(0, 16, 128, 64);
  char hm[6];
  snprintf(hm, sizeof(hm), "%02d:%02d", tmv.tm_hour, tmv.tm_min);
  oled.setFont(FONT_CLOCK);
  int w = oled.getStrWidth(hm);
  int drift = (tmv.tm_min % 5) - 2;  // shift a couple of pixels over time: OLED burn-in guard
  oled.drawStr((128 - w) / 2 + drift, 58 - lift, hm);
  if (lift > 0) {
    Geo g = faceGeo(0);
    g.cy += 48 - lift;
    oled.setClipWindow(0, 16, 128, 64);
    drawFace(F_IDLE, g);
  }
  oled.setMaxClipWindow();
  if (lift < 40) oled.drawHLine(0, 63, (tmv.tm_sec * 128) / 60);  // seconds progress line
}

// ============================================================ message

void drawMessage() {
  drawBand(msgTitle[0] ? msgTitle : "message");
  static char lines[16][26];
  int n = wrapText(msgText, lines, 16, 21);
  const int visible = 4;
  int first = 0;
  if (n > visible) {  // long text: scroll a line every 2.5 s, pause on the last page
    int steps = n - visible + 1;
    first = (millis() / 2500) % (steps + 1);
    if (first >= steps) first = steps - 1;
  }
  oled.setFont(FONT_TEXT);
  for (int i = 0; i < visible && first + i < n; i++) oled.drawStr(1, 26 + i * 12, lines[first + i]);
}

// ============================================================ today

void drawStatColumn(int cx, const char *value, const char *label) {
  oled.setFont(FONT_TAG);
  if (oled.getStrWidth(value) > 31) oled.setFont(FONT_BOLD);
  oled.drawStr(cx - oled.getStrWidth(value) / 2, 29, value);
  oled.setFont(FONT_TINY);
  oled.drawStr(cx - oled.getStrWidth(label) / 2, 37, label);
}

void drawStats() {
  if (!drawAlarmStrip()) drawStrip("today");
  // the time Claude worked, and the time it waited for you; three columns when the bridge is too old to say
  bool waits = claude.waitToday >= 0;
  char b[16];
  snprintf(b, sizeof(b), "%lu", (unsigned long)claude.promptsToday);
  drawStatColumn(waits ? 15 : 21, b, claude.promptsToday == 1 ? "prompt" : "prompts");
  snprintf(b, sizeof(b), "%lu", (unsigned long)claude.toolsToday);
  drawStatColumn(waits ? 46 : 64, b, claude.toolsToday == 1 ? "tool" : "tools");
  fmtWork(b, sizeof(b), claude.workToday);
  drawStatColumn(waits ? 77 : 106, b, "working");
  if (waits) {
    fmtWork(b, sizeof(b), claude.waitToday);
    drawStatColumn(111, b, "waiting");
  }

  // the day as 24 bars of tool calls, one an hour; the current hour beats
  int hour = -1;
  if (timeSynced) {
    time_t now = localNow();
    struct tm tmv;
    gmtime_r(&now, &tmv);
    hour = tmv.tm_hour;
  }
  uint16_t top = 1;
  for (uint8_t h = 0; h < 24; h++) top = max(top, claude.hours[h]);
  const int x0 = 4, base = 56, maxH = 15;
  for (uint8_t h = 0; h < 24; h++) {
    int x = x0 + h * 5;
    int bh = claude.hours[h] ? max(2, (int)((uint32_t)claude.hours[h] * maxH / top)) : 0;
    if (bh) oled.drawBox(x, base - bh, 4, bh);
    else oled.drawHLine(x + 1, base - 1, 2);                // an empty hour
    if (h == hour && claude.running > 0 && (millis() / 500) % 2) {  // this hour is still growing
      oled.setDrawColor(0);
      oled.drawBox(x, base - max(bh, 2), 4, 2);
      oled.setDrawColor(1);
    }
    if (h == hour) oled.drawHLine(x, base + 1, 4);          // you are here
  }
  oled.setFont(FONT_TINY);
  static const char *const TICKS[] = {"0", "6", "12", "18"};
  for (uint8_t i = 0; i < 4; i++) oled.drawStr(x0 + i * 30, 64, TICKS[i]);
}

// ============================================================ usage: what's left of the plan, and the week

// Thousands of tokens as "855k", "3.9M", "12M".
void fmtTokens(char *b, size_t n, uint32_t k) {
  if (k == 0) snprintf(b, n, "0");
  else if (k < 1000) snprintf(b, n, "%luk", (unsigned long)k);
  else if (k < 9950) snprintf(b, n, "%lu.%luM", (unsigned long)((k + 50) / 1000), (unsigned long)((k + 50) % 1000 / 100));
  else snprintf(b, n, "%luM", (unsigned long)((k + 500) / 1000));
}

// A fuel gauge: full = everything left. `mark` (0..100, or < 0) is where an even pace would be by
// now: fuel to the right of the mark is fuel in hand. Old figures are drawn hatched: this may have moved.
void drawGauge(int x, int y, int w, int h, float left, int mark, bool hatched, bool low) {
  oled.drawFrame(x, y, w, h);
  int fill = left < 0 ? 0 : (int)lroundf((w - 2) * constrain(left, 0.0f, 100.0f) / 100.0f);
  if (left > 0 && fill < 1) fill = 1;
  if (low && (millis() / 500) % 2) fill = 0;  // the last drops blink
  if (hatched) {
    for (int dx = 0; dx < fill; dx++)
      for (int dy = 0; dy < h - 2; dy++)
        if ((dx + dy) % 2 == 0) oled.drawPixel(x + 1 + dx, y + 1 + dy);
  } else if (fill) {
    oled.drawBox(x + 1, y + 1, fill, h - 2);
  }
  if (mark >= 0) {
    int mx = x + 1 + (w - 3) * (100 - constrain(mark, 0, 100)) / 100;
    oled.setDrawColor(2);  // XOR: visible on the fill and off it
    oled.drawVLine(mx, y + 1, h - 2);
    oled.setDrawColor(1);
    oled.drawVLine(mx, y - 2, 2);
    oled.drawVLine(mx, y + h, 2);
  }
}

// Left: the limit closest to running out, as a percentage left, a fuel gauge and its reset time.
// Right: output tokens per day for the last seven days; days of the plan's current week are solid.
void drawUsage() {
  if (!drawAlarmStrip()) {
    drawTitle("usage", 1, 60);
    const char *as = !bridgeAlive() ? "offline" : usage.limCount ? usage.as : "";
    oled.setFont(FONT_SMALL);
    oled.drawStr(128 - oled.getStrWidth(as), 10, as);
  }
  char b[24];
  const int LW = 68;  // the left column's width

  if (usage.limCount) {
    const Limit &l = usage.lim[0];
    float left = l.used < 0 ? -1 : 100 - l.used;
    if (left < 0) copyStr(b, sizeof(b), "--");
    else snprintf(b, sizeof(b), "%d%%", (int)(left < 1 && left > 0 ? 1 : lroundf(left)));
    oled.setFont(FONT_BIG);
    oled.drawStr(0, 35, b);
    oled.setFont(FONT_TINY);
    drawFit(1, 43, LW - 1, l.caption);
    drawGauge(0, 46, LW, 5, left, l.pace, usage.stale, l.low);
    if (usage.limCount > 1) {  // the next limit, small: "Fable 96%", and "+1" if there are more
      const Limit &o = usage.lim[1];
      char more[32];
      if (o.used < 0) snprintf(more, sizeof(more), "%s --", o.label);
      else snprintf(more, sizeof(more), "%s %d%%", o.label, (int)lroundf(100 - o.used));
      if (usage.limCount > 2) snprintf(more + strlen(more), sizeof(more) - strlen(more), "  +%d", usage.limCount - 2);
      drawFit(1, 58, LW - 1, more);
    }
    drawFit(1, 64, LW - 1, l.reset);
  } else {
    oled.setFont(FONT_BOLD);
    oled.drawStr(1, 30, usage.known ? "no plan data" : "waiting...");
    if (usage.known) {
      oled.setFont(FONT_TINY);
      oled.drawStr(1, 40, "Claude Code has");
      oled.drawStr(1, 47, "not fetched its");
      oled.drawStr(1, 54, "usage figures yet");
    }
  }

  if (!usage.known) return;

  // the week
  const int x0 = 73, base = 51, maxH = 25;
  oled.setFont(FONT_TINY);
  oled.drawStr(x0, 23, "output tokens");
  uint32_t top = 1;
  for (uint8_t i = 0; i < 7; i++) top = max(top, usage.days[i]);
  static const char DAYS[] = "SMTWTFS";
  for (uint8_t i = 0; i < 7; i++) {
    int x = x0 + i * 8;
    uint32_t v = usage.days[i];
    int bh = v ? max(2, (int)((uint64_t)v * maxH / top)) : 0;
    bool thisWeek = usage.wk == 0 || i >= 7 - usage.wk;
    if (!bh) oled.drawHLine(x + 2, base - 1, 2);              // nothing that day
    else if (thisWeek) oled.drawBox(x, base - bh, 6, bh);
    else {                                                    // before the plan's week began: faded
      for (int dx = 0; dx < 6; dx++)
        for (int dy = 1; dy <= bh; dy++)
          if ((dx + dy) % 2 == 0) oled.drawPixel(x + dx, base - dy);
    }
    if (i == 6 && bh && claude.running > 0 && (millis() / 500) % 2) {  // today is still growing
      oled.setDrawColor(0);
      oled.drawBox(x, base - bh, 6, 2);
      oled.setDrawColor(1);
    }
    char d[2] = {DAYS[(usage.wd + 1 + i) % 7], 0};
    if (i == 6) {                                             // today
      oled.drawBox(x, 52, 6, 6);
      oled.setDrawColor(0);
    }
    oled.drawStr(x + 1, 58, d);
    oled.setDrawColor(1);
  }
  for (int x = x0; x < 128; x += 2) oled.drawPixel(x, base);
  char t[10];
  fmtTokens(t, sizeof(t), usage.days[6]);
  snprintf(b, sizeof(b), "today %s", t);
  oled.drawStr(128 - oled.getStrWidth(b), 64, b);
}

// ============================================================ timer

void drawTimer(Face f) {
  uint32_t ms = millis();
  int32_t left = timerOn ? (int32_t)(timerEndMs - ms) : 0;
  if (timerOn && left <= 0) {  // time's up: celebrate once
    timerOn = false;
    timerDoneMs = ms ? ms : 1;
    doneUntil = ms + 3500;
    doneName[0] = 0;
  }
  if (timerDoneMs && ms - timerDoneMs < 8000) {
    if (!drawAlarmStrip()) drawStrip("time's up!");
    drawFace(F_DONE, faceGeo(0));
    return;
  }
  if (!drawAlarmStrip()) drawStrip(timerOn ? timerLabel : "timer");
  oled.setFont(FONT_CLOCK);
  char b[8];
  if (timerOn) {
    uint32_t secs = (left + 999) / 1000;
    snprintf(b, sizeof(b), "%02lu:%02lu", (unsigned long)min<uint32_t>(secs / 60, 99), (unsigned long)(secs % 60));
  } else {
    copyStr(b, sizeof(b), "--:--");
  }
  oled.drawStr((128 - oled.getStrWidth(b)) / 2, 56, b);
  if (timerOn && timerTotalMs) {  // what's left, as a bar that runs down
    int w = (int)((uint64_t)left * 128 / timerTotalMs);
    oled.drawBox(0, 61, constrain(w, 1, 128), 3);
  } else if (!timerOn) {
    oled.setFont(FONT_TINY);
    const char *hint = "start one from the Mac";
    oled.drawStr((128 - oled.getStrWidth(hint)) / 2, 64, hint);
  }
}

// ============================================================ LED moods

void ledUpdate(Face f) {
  uint32_t t = millis();
  if (finallyAt && t - finallyAt < FINALLY_MS && f != F_ATTENTION) {   // you answered: green, fading out
    rgbScaled(0, 255, 60, 1 - (t - finallyAt) / (float)FINALLY_MS);
    return;
  }
  switch (f) {
    case F_IDLE:  // slow, dim breathing in Claude orange
      rgbScaled(217, 119, 87, 0.05f + 0.07f * (0.5f + 0.5f * sinf(t * TWO_PI / 4000.0f)));
      break;
    case F_BUSY:  // brighter pulse
      rgbScaled(217, 119, 87, 0.35f + 0.65f * (0.5f + 0.5f * sinf(t * TWO_PI / 1500.0f)));
      break;
    case F_ATTENTION:  // amber blink
      if ((t / 250) % 2) rgb8(255, 110, 0);
      else rgb8(0, 0, 0);
      break;
    case F_DONE:  // green flash, fading out
      rgbScaled(0, 255, 60, (int32_t)(doneUntil - t) / 3500.0f);
      break;
    case F_SLEEP:
    default:
      if (celebrating()) rgbScaled(0, 255, 60, (int32_t)(doneUntil - t) / 3500.0f);  // the timer, with no bridge
      else rgb8(0, 0, 0);
      break;
  }
}

// Dim the panel while asleep (less burn-in, less glow at night).
uint8_t appliedContrast = 0;
void applyContrast(Face f, Mode m) {
  uint8_t want = contrast;
  if ((m == MODE_CLAUDE || m == MODE_SESSIONS) && f == F_SLEEP && !celebrating()) want = min<uint8_t>(contrast, 16);
  if (want != appliedContrast) {
    oled.setContrast(want);
    appliedContrast = want;
  }
}

// ============================================================ main

void setup() {
  rgb8(0, 0, 0);
  Serial.setRxBufferSize(8192);
  Serial.begin(115200);

  Wire.begin();  // SDA=A4, SCL=A5
  oled.setBusClock(400000);
  oled.begin();
  oled.setContrast(contrast);
  appliedContrast = contrast;
  randomSeed(esp_random());

  oled.clearBuffer();
  drawBand("Blip " FW_VERSION);
  drawFace(F_DONE, faceGeo(0));
  oled.sendBuffer();
  rgbScaled(217, 119, 87, 1.0f);
  delay(900);
  rgb8(0, 0, 0);

  sendHello();
}

void loop() {
  pollSerial();

  static uint32_t lastFrame = 0;
  uint32_t now = millis();
  if (now - lastFrame < 33) return;  // ~30 fps
  if (lastFrame) perfWorst = max<uint32_t>(perfWorst, now - lastFrame);
  lastFrame = now;

  Face f = currentFace();
  if (f == F_BUSY || f == F_ATTENTION || f == F_DONE) lastActiveMs = now;
  Mode m = effectiveMode(f);

  applyContrast(m == MODE_CLAUDE ? focusFace() : f, m);
  ledUpdate(f);

  oled.clearBuffer();
  switch (m) {
    case MODE_SESSIONS: drawSessions(); break;
    case MODE_CLOCK:    drawClock(f); break;
    case MODE_MESSAGE:  drawMessage(); break;
    case MODE_STATS:    drawStats(); break;
    case MODE_USAGE:    drawUsage(); break;
    case MODE_TIMER:    drawTimer(f); break;
    case MODE_CLAUDE:
    default:            drawClaude(); break;
  }
  oled.sendBuffer();
  mirrorFrame(appliedContrast);
  perfFrames++;
  perfDrawMs += millis() - now;
}
