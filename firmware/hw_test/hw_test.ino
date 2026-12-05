// Claude Buddy — hardware test: checks the display and the RGB LED before the real firmware
//
// Board:   Arduino Nano ESP32 (FQBN esp32:esp32:nano_nora, Pin Numbering "By Arduino pin (default)")
// Display: Midas MDOB128064WV-YBI — 0.96" SSD1306, 128x64, I2C, 3.3 V
//          rows 0-15 yellow (status band), rows 16-63 sky blue
//
// Wiring (-> Nano ESP32):
//   Display  1 VCC -> 3V3    2 GND -> GND    3 SCL -> A5    4 SDA -> A4
//   Button   one side -> D2, other side -> GND              (internal pull-up, no resistor)
//
// One-button UI:  click = move right (wraps around)   hold = select
//
// What it does:
//   * Blinks the onboard RGB LED at boot (proves the board runs even if the screen stays dark)
//   * Scans the I2C bus and reports the display's address on serial (expect 0x3C)
//   * Rotates through test pages every 4 s: splash, all-pixels-on, checkerboard,
//     color zones, animation (with FPS readout)
//   * Press the button and a menu appears: click to move the highlight right, hold to pick
//     an LED color. A bar fills while you hold so you can see when "hold" kicks in.
//   * Serial monitor (115200) accepts single-key commands; send 'h' for the list.
//
// NOTE: functions are defined before use on purpose: the build runs without ctags-generated
// prototypes (see Makefile).

#include <Arduino.h>
#include <Wire.h>
#include <U8g2lib.h>

U8G2_SSD1306_128X64_NONAME_F_HW_I2C oled(U8G2_R0, U8X8_PIN_NONE);

constexpr uint8_t PIN_BUTTON = D2;

// ---------- onboard RGB LED (active LOW, driven with PWM so we get real colors) ----------
void rgb8(uint8_t r, uint8_t g, uint8_t b) {
  analogWrite(LED_RED,   255 - r);
  analogWrite(LED_GREEN, 255 - g);
  analogWrite(LED_BLUE,  255 - b);
}

// hue 0..359 at full saturation/brightness
void rgbHue(uint16_t hue) {
  hue %= 360;
  uint8_t sector = hue / 60;
  uint8_t rise = (uint16_t)(hue % 60) * 255 / 60;
  uint8_t fall = 255 - rise;
  switch (sector) {
    case 0: rgb8(255, rise, 0); break;
    case 1: rgb8(fall, 255, 0); break;
    case 2: rgb8(0, 255, rise); break;
    case 3: rgb8(0, fall, 255); break;
    case 4: rgb8(rise, 0, 255); break;
    default: rgb8(255, 0, fall); break;
  }
}

// ---------- button: debounced, click vs hold ----------
constexpr uint32_t DEBOUNCE_MS = 25;
constexpr uint32_t HOLD_MS = 600;   // hold this long to "select"

enum ButtonEvent : uint8_t { BTN_NONE, BTN_CLICK, BTN_HOLD };
bool btnDown = false;            // debounced state, true = pressed
bool btnLastRaw = false;
uint32_t btnChangedAt = 0;
uint32_t btnPressedAt = 0;
bool btnHoldFired = false;

ButtonEvent buttonUpdate() {
  bool raw = digitalRead(PIN_BUTTON) == LOW;  // pressed pulls to GND
  uint32_t now = millis();
  if (raw != btnLastRaw) {
    btnLastRaw = raw;
    btnChangedAt = now;
  }
  ButtonEvent ev = BTN_NONE;
  if (now - btnChangedAt >= DEBOUNCE_MS && raw != btnDown) {
    btnDown = raw;
    if (btnDown) {
      btnPressedAt = now;
      btnHoldFired = false;
    } else if (!btnHoldFired) {
      ev = BTN_CLICK;  // released before the hold threshold
    }
  }
  // fire "hold" while still pressed, so selecting feels instant once the bar fills
  if (btnDown && !btnHoldFired && now - btnPressedAt >= HOLD_MS) {
    btnHoldFired = true;
    ev = BTN_HOLD;
  }
  return ev;
}

// 0..1 progress of the current hold, for the fill bar
float holdProgress() {
  if (!btnDown || btnHoldFired) return 0;
  return min(1.0f, (millis() - btnPressedAt) / (float)HOLD_MS);
}

// ---------- state ----------
enum Page : uint8_t { SPLASH, ALL_ON, CHECKER, ZONES, ANIM, MENU, PAGE_COUNT };
const char *const PAGE_NAMES[] = {"splash", "all pixels on", "checkerboard", "color zones", "animation", "menu"};
constexpr uint8_t AUTO_PAGES = MENU;  // auto-advance cycles through the pages before MENU

uint8_t oledAddr = 0;      // 7-bit I2C address, 0 = not found
bool rotated = false;      // false: yellow band on top, true: rotated 180 (yellow at bottom)
uint32_t busHz = 400000;
uint8_t contrast = 255;
uint8_t page = SPLASH;
bool autoAdvance = true;
uint32_t pageStartedAt = 0;
constexpr uint32_t PAGE_MS = 4000;
constexpr uint32_t MENU_IDLE_MS = 10000;  // menu goes away after 10 s without a press

// menu
const char *const MENU_ITEMS[] = {"Red", "Green", "Blue", "Party"};
constexpr uint8_t MENU_COUNT = 4;
uint8_t menuCursor = 0;          // highlighted item
int8_t menuChosen = -1;          // picked item, -1 = none yet
uint32_t chosenAt = 0;           // for the "picked!" flash
uint16_t clickCount = 0, holdCount = 0;

// animation
float ballX = 20, ballY = 36, ballVX = 1.7f, ballVY = 1.1f;
uint32_t fpsWindowStart = 0;
uint16_t framesInWindow = 0;
uint16_t fps = 0;

// ---------- I2C ----------
void i2cScan() {
  Serial.println("I2C scan (SDA=A4, SCL=A5):");
  uint8_t found = 0;
  for (uint8_t a = 1; a < 127; a++) {
    Wire.beginTransmission(a);
    if (Wire.endTransmission() == 0) {
      Serial.printf("  device at 0x%02X%s\n", a, (a == 0x3C || a == 0x3D) ? "  <- SSD1306 display" : "");
      found++;
      if (!oledAddr && (a == 0x3C || a == 0x3D)) oledAddr = a;
    }
  }
  if (!found) Serial.println("  nothing found: check VCC/GND, and that SDA->A4 and SCL->A5 aren't swapped");
}

// ---------- pages ----------
void drawSplash() {
  oled.setFont(u8g2_font_6x10_tr);
  oled.drawStr(2, 11, "Claude Buddy");         // yellow band
  char buf[24];
  snprintf(buf, sizeof(buf), "0x%02X", oledAddr);
  oled.drawStr(100, 11, buf);
  oled.drawRFrame(0, 18, 128, 46, 5);          // blue area
  oled.setFont(u8g2_font_helvB12_tr);
  oled.drawStr(14, 40, "hardware test");
  oled.setFont(u8g2_font_6x10_tr);
  oled.drawStr(16, 56, "press button: menu");
}

void drawAllOn() {
  oled.drawBox(0, 0, 128, 64);
}

void drawChecker() {
  for (uint8_t y = 0; y < 64; y += 8)
    for (uint8_t x = 0; x < 128; x += 8)
      if (((x / 8) + (y / 8)) % 2 == 0) oled.drawBox(x, y, 8, 8);
}

// Shows where the yellow band and the blue area are, plus corner ticks to spot cropping.
void drawZones() {
  oled.drawBox(0, 0, 4, 2);    oled.drawBox(124, 0, 4, 2);
  oled.drawBox(0, 62, 4, 2);   oled.drawBox(124, 62, 4, 2);

  oled.setFont(u8g2_font_6x10_tr);
  oled.drawStr(6, 11, "yellow: 128x16");
  oled.drawHLine(0, 15, 128);  // last yellow row

  // little face in the blue zone — a preview of the buddy
  oled.drawRBox(34, 26, 14, 18, 4);   // left eye
  oled.drawRBox(80, 26, 14, 18, 4);   // right eye
  oled.drawLine(54, 52, 64, 56);      // smile
  oled.drawLine(64, 56, 74, 52);
  oled.drawStr(2, 62, rotated ? "180" : "");
  oled.drawStr(98, 62, "blue");
}

void drawAnim() {
  ballX += ballVX;
  ballY += ballVY;
  if (ballX < 6 || ballX > 121) ballVX = -ballVX;
  if (ballY < 22 || ballY > 57) ballVY = -ballVY;
  oled.drawFrame(0, 16, 128, 48);
  oled.drawDisc((int)ballX, (int)ballY, 5);

  framesInWindow++;
  uint32_t now = millis();
  if (now - fpsWindowStart >= 1000) {
    fps = framesInWindow;
    framesInWindow = 0;
    fpsWindowStart = now;
  }
  char buf[24];
  snprintf(buf, sizeof(buf), "%u fps @ %lukHz", fps, (unsigned long)(busHz / 1000));
  oled.setFont(u8g2_font_6x10_tr);
  oled.drawStr(2, 11, buf);
}

void drawMenu() {
  // yellow band: what's going on / how to use it
  oled.setFont(u8g2_font_6x10_tr);
  if (menuChosen >= 0 && millis() - chosenAt < 1200) {
    char buf[24];
    snprintf(buf, sizeof(buf), "picked: %s!", MENU_ITEMS[menuChosen]);
    oled.drawStr(2, 11, buf);
  } else {
    oled.drawStr(2, 11, "click>  hold=pick");
  }

  // blue area: a row of options, the highlighted one is filled
  oled.setFont(u8g2_font_5x8_tr);
  oled.drawStr(2, 26, "LED color");
  const uint8_t w = 31, y = 31, h = 15;
  for (uint8_t i = 0; i < MENU_COUNT; i++) {
    uint8_t x = i * 32;
    uint8_t tw = oled.getStrWidth(MENU_ITEMS[i]);
    if (i == menuCursor) {
      oled.drawRBox(x, y, w, h, 3);
      oled.setDrawColor(0);
      oled.drawStr(x + (w - tw) / 2, y + 11, MENU_ITEMS[i]);
      oled.setDrawColor(1);
    } else {
      oled.drawRFrame(x, y, w, h, 3);
      oled.drawStr(x + (w - tw) / 2, y + 11, MENU_ITEMS[i]);
    }
    if (i == menuChosen) oled.drawDisc(x + w / 2, y + h + 3, 2);  // dot under the active choice
  }

  // hold-to-pick bar: fills while the button is held
  float p = holdProgress();
  if (p > 0) {
    oled.drawFrame(0, 57, 128, 7);
    oled.drawBox(1, 58, (uint8_t)(126 * p), 5);
  } else {
    char buf[24];
    snprintf(buf, sizeof(buf), "clicks %u  holds %u", clickCount, holdCount);
    oled.drawStr(2, 63, buf);
  }
}

// LED on the menu page shows the picked color (Party = rainbow cycle)
void ledForMenu() {
  if (menuChosen >= 0 && millis() - chosenAt < 120) { rgb8(255, 255, 255); return; }  // flash on pick
  switch (menuChosen) {
    case 0: rgb8(255, 0, 0); break;
    case 1: rgb8(0, 255, 0); break;
    case 2: rgb8(0, 0, 255); break;
    case 3: rgbHue((millis() / 8) % 360); break;
    default: rgb8(0, 0, 0); break;
  }
}

// Each test page gets an LED color so you can confirm all three LED channels.
void ledForPage(uint8_t p) {
  switch (p) {
    case SPLASH:  rgb8(255, 255, 255); break;  // white
    case ALL_ON:  rgb8(255, 0, 0); break;      // red
    case CHECKER: rgb8(0, 255, 0); break;      // green
    case ZONES:   rgb8(0, 0, 255); break;      // blue
    case ANIM:    rgb8(255, 0, 255); break;    // magenta
    case MENU:    break;                       // handled by ledForMenu()
  }
}

void showPage(uint8_t p) {
  page = p;
  pageStartedAt = millis();
  ledForPage(page);
  Serial.printf("page: %s\n", PAGE_NAMES[page]);
}

// ---------- serial commands ----------
void printHelp() {
  Serial.println(F(
    "\nClaude Buddy hw test — commands:\n"
    "  n  next page            p  pause/resume auto-advance\n"
    "  o  rotate 180           c  toggle I2C clock 100/400 kHz\n"
    "  +  contrast up          -  contrast down\n"
    "  0  display off          1  display on\n"
    "  i  rescan I2C bus       h  this help\n"
    "Button: click = move right, hold = pick\n"));
}

void handleSerial() {
  while (Serial.available()) {
    char c = Serial.read();
    switch (c) {
      case 'n': showPage((page + 1) % PAGE_COUNT); break;
      case 'p':
        autoAdvance = !autoAdvance;
        Serial.printf("auto-advance %s\n", autoAdvance ? "on" : "off");
        break;
      case 'o':
        rotated = !rotated;
        oled.setDisplayRotation(rotated ? U8G2_R2 : U8G2_R0);
        Serial.printf("rotation: %s\n", rotated ? "180 (yellow band at bottom)" : "normal (yellow band on top)");
        break;
      case 'c':
        busHz = (busHz == 400000) ? 100000 : 400000;
        oled.setBusClock(busHz);
        Serial.printf("I2C clock %lu kHz\n", (unsigned long)(busHz / 1000));
        break;
      case '+': contrast = min(255, contrast + 32); oled.setContrast(contrast); Serial.printf("contrast %u\n", contrast); break;
      case '-': contrast = max(0, contrast - 32);   oled.setContrast(contrast); Serial.printf("contrast %u\n", contrast); break;
      case '0': oled.setPowerSave(1); Serial.println("display off"); break;
      case '1': oled.setPowerSave(0); Serial.println("display on"); break;
      case 'i': i2cScan(); break;
      case 'h': case '?': printHelp(); break;
      default: break;  // ignore newlines etc.
    }
  }
}

// ---------- main ----------
void setup() {
  pinMode(PIN_BUTTON, INPUT_PULLUP);

  // Boot blink: R, G, B. If you see this but the OLED is dark, it's a wiring/display issue.
  rgb8(255, 0, 0); delay(250);
  rgb8(0, 255, 0); delay(250);
  rgb8(0, 0, 255); delay(250);
  rgb8(0, 0, 0);

  Serial.begin(115200);
  uint32_t t0 = millis();
  while (!Serial && millis() - t0 < 1500) delay(10);  // give the USB monitor a moment, don't block forever

  Wire.begin();  // SDA=A4, SCL=A5
  i2cScan();
  if (oledAddr) oled.setI2CAddress(oledAddr << 1);  // U8g2 wants the 8-bit form
  oled.setBusClock(busHz);
  oled.begin();
  oled.setContrast(contrast);
  Serial.printf("OLED %s\n", oledAddr ? "found, init sent" : "NOT found (still trying the default 0x3C)");
  Serial.printf("button: %s\n", digitalRead(PIN_BUTTON) == LOW ? "PRESSED (or stuck to GND?)" : "released");
  printHelp();
  showPage(SPLASH);
}

void loop() {
  handleSerial();

  ButtonEvent ev = buttonUpdate();
  if (btnDown || ev != BTN_NONE) {
    if (page != MENU) {
      // first press just opens the menu; it doesn't move the highlight
      showPage(MENU);
      if (ev == BTN_CLICK) ev = BTN_NONE;
    }
    pageStartedAt = millis();
  }
  if (ev == BTN_CLICK) {
    clickCount++;
    menuCursor = (menuCursor + 1) % MENU_COUNT;
    Serial.printf("click -> highlight %s\n", MENU_ITEMS[menuCursor]);
  } else if (ev == BTN_HOLD && page == MENU) {
    holdCount++;
    menuChosen = menuCursor;
    chosenAt = millis();
    Serial.printf("hold -> picked %s\n", MENU_ITEMS[menuChosen]);
  }

  if (page == MENU) {
    ledForMenu();
    if (millis() - pageStartedAt > MENU_IDLE_MS) showPage(SPLASH);  // menu times out
  } else if (autoAdvance && millis() - pageStartedAt > PAGE_MS) {
    showPage((page + 1) % AUTO_PAGES);
  }

  oled.clearBuffer();
  switch (page) {
    case SPLASH:  drawSplash(); break;
    case ALL_ON:  drawAllOn(); break;
    case CHECKER: drawChecker(); break;
    case ZONES:   drawZones(); break;
    case ANIM:    drawAnim(); break;
    case MENU:    drawMenu(); break;
  }
  oled.sendBuffer();
}
