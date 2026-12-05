// The slice of U8g2's C++ class that buddy.ino uses, on top of the real U8g2 C library: same
// fonts, same drawing code, same 1024-byte frame buffer as the device. Nothing is sent anywhere.
#pragma once
#include <cstdint>
extern "C" {
#include "u8g2.h"
}

#define U8X8_PIN_NONE 255

class U8G2_SSD1306_128X64_NONAME_F_HW_I2C {
  u8g2_t u8g2;
  static uint8_t nop(u8x8_t *, uint8_t, uint8_t, void *) { return 1; }

 public:
  U8G2_SSD1306_128X64_NONAME_F_HW_I2C(const u8g2_cb_t *rotation, uint8_t = U8X8_PIN_NONE) {
    uint8_t tiles;
    u8g2_SetupDisplay(&u8g2, u8x8_d_ssd1306_128x64_noname, u8x8_cad_ssd13xx_fast_i2c, nop, nop);
    uint8_t *buf = u8g2_m_16_8_f(&tiles);
    u8g2_SetupBuffer(&u8g2, buf, tiles, u8g2_ll_hvline_vertical_top_lsb, rotation);
  }
  void setBusClock(uint32_t) {}
  void begin() { u8g2_InitDisplay(&u8g2); u8g2_ClearDisplay(&u8g2); u8g2_SetPowerSave(&u8g2, 0); }
  void setContrast(uint8_t) {}
  void clearBuffer() { u8g2_ClearBuffer(&u8g2); }
  void sendBuffer() {}
  uint8_t *getBufferPtr() { return u8g2_GetBufferPtr(&u8g2); }

  void setFont(const uint8_t *f) { u8g2_SetFont(&u8g2, f); }
  void setFontMode(uint8_t m) { u8g2_SetFontMode(&u8g2, m); }
  void setDrawColor(uint8_t c) { u8g2_SetDrawColor(&u8g2, c); }
  void setBitmapMode(uint8_t m) { u8g2_SetBitmapMode(&u8g2, m); }
  void setClipWindow(int x0, int y0, int x1, int y1) { u8g2_SetClipWindow(&u8g2, x0, y0, x1, y1); }
  void setMaxClipWindow() { u8g2_SetMaxClipWindow(&u8g2); }
  u8g2_uint_t getStrWidth(const char *s) { return u8g2_GetStrWidth(&u8g2, s); }  // unsigned, as on the device
  int getAscent() { return u8g2_GetAscent(&u8g2); }
  int getDescent() { return u8g2_GetDescent(&u8g2); }
  int drawStr(int x, int y, const char *s) { return u8g2_DrawStr(&u8g2, x, y, s); }
  int drawGlyph(int x, int y, uint16_t g) { return u8g2_DrawGlyph(&u8g2, x, y, g); }
  void drawPixel(int x, int y) { u8g2_DrawPixel(&u8g2, x, y); }
  void drawHLine(int x, int y, int w) { u8g2_DrawHLine(&u8g2, x, y, w); }
  void drawVLine(int x, int y, int h) { u8g2_DrawVLine(&u8g2, x, y, h); }
  void drawLine(int x0, int y0, int x1, int y1) { u8g2_DrawLine(&u8g2, x0, y0, x1, y1); }
  void drawBox(int x, int y, int w, int h) { u8g2_DrawBox(&u8g2, x, y, w, h); }
  void drawFrame(int x, int y, int w, int h) { u8g2_DrawFrame(&u8g2, x, y, w, h); }
  void drawRBox(int x, int y, int w, int h, int r) { u8g2_DrawRBox(&u8g2, x, y, w, h, r); }
  void drawRFrame(int x, int y, int w, int h, int r) { u8g2_DrawRFrame(&u8g2, x, y, w, h, r); }
  void drawDisc(int x, int y, int r, uint8_t opt = U8G2_DRAW_ALL) { u8g2_DrawDisc(&u8g2, x, y, r, opt); }
  void drawCircle(int x, int y, int r, uint8_t opt = U8G2_DRAW_ALL) { u8g2_DrawCircle(&u8g2, x, y, r, opt); }
  void drawTriangle(int x0, int y0, int x1, int y1, int x2, int y2) { u8g2_DrawTriangle(&u8g2, x0, y0, x1, y1, x2, y2); }
  void drawXBM(int x, int y, int w, int h, const uint8_t *b) { u8g2_DrawXBM(&u8g2, x, y, w, h, b); }
};

#define U8G2_R0 (&u8g2_cb_r0)
