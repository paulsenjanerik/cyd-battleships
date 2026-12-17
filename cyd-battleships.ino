// cyd-battleships: 4x CYD (ESP32 2.8" ILI9341) — 2 spillere x 2 lag.
// Hver skjerm er et lag: ATTACK = rutenett du skyter fra, FLEET = ditt eget brett.
// Alle 4 enheter kommuniserer via ESP-NOW kringkasting (ingen router nødvendig).
//
// Offisielle Battleship-regler: 10x10 (A-J / 1-10), skip Carrier 5, Battleship 4,
// Cruiser 3, Submarine 3, Destroyer 2. Horisontal/vertikal plassering, ingen
// overlapp (touching lov). Annenhver tur ett skudd. Senket kunngjøres med navn.
//
// Ved første oppstart velger du rolle på skjermen (lagres i Preferences).

#include <WiFi.h>
#include <esp_now.h>
#include <Preferences.h>
#include <SPI.h>
#include <TFT_eSPI.h>
#include <XPT2046_Touchscreen.h>
#include <HTTPClient.h>
#include <HTTPUpdate.h>
#include <WiFiClientSecure.h>
#include <ArduinoOTA.h>
#include <WiFiManager.h>      // tzapu/WiFiManager — WiFi-oppsett fra mobil (system.ino)
#include "config.h"
#include "protocol.h"
#include "game.h"
#include "version.h"

TFT_eSPI tft;
XPT2046_Touchscreen ts(TOUCH_CS, TOUCH_IRQ);
SPIClass touchSPI(TOUCH_SPI_BUS);     // CYD: touch har egen SPI-buss, ikke TFT-bussen
Preferences prefs;

Role    myRole      = ROLE_NONE;
Board   board;                        // fleet: eget brett / attack: egne skudd+treff
bool    placed[3]   = {false, false, false};
uint8_t turn        = 0;              // avledet av ply: 0 = ikke startet/over, ellers 1/2
bool    waitingShot = false;
bool    gameOver    = false;
uint8_t winner      = 0;
uint8_t gameRound   = 0;              // runde mod 256; økes ved hver RESET
uint8_t ply          = 0;              // antall gyldige skudd
Message lastResult  = {0};            // fleet: siste RESULT (replay ved duplikat-SHOT)
bool    hasLastResult = false;
uint32_t shotSentAt = 0;
uint8_t shotTries   = 0;
uint32_t lastSyncAt = 0;
uint8_t resetRepeats = 0;
uint32_t resetSentAt = 0;
bool    fleetReady  = false;
int8_t  pendX = -1, pendY = -1;
uint8_t selectedShip = 0;             // hvilket skip som plasseres
uint8_t rot          = 0;             // 0=->, 1=ned, 2=<-, 3=opp
char    banner[48]   = "";            // siste hendelse (senket/treff/bom)
uint8_t frame        = 0;             // animasjonsframe for vannets shimmer
// drag & drop ved plassering
bool    wasTouched   = false;
bool    dragActive   = false;
bool    dragMoved    = false;
int     dragSX = 0, dragSY = 0, dragCX = 0, dragCY = 0;
uint8_t dragRot      = 0;
bool    dragPickup   = false;   // drag startet på et plassert skip (plukk opp)
bool    holding      = false;   // skip ligger i hånden etter rent trykk
bool    aimActive    = false;   // angrep: stylus nede, sikter (skyter ved løft)
int8_t  aimX = -1, aimY = -1;   // -1 = utenfor brettet (slipp = avbryt)
uint32_t resetArmedUntil = 0;   // «Ny» må trykkes to ganger innen RESET_CONFIRM_MS

static const char ROT_ARROW[4] = {'>', 'v', '<', '^'};

// ESP-NOW-mottak skjer i WiFi-tasken: meldinger legges i kø og behandles i loop(),
// ellers tegner to tråder på SPI-bussen samtidig (korrupt skjerm / krasj).
QueueHandle_t rxQueue = nullptr;

// Touch-kalibrering (rå XPT2046-verdier ved skjermpunktene CAL_P1/CAL_P2). Lagres i Preferences.
int16_t calRawX1 = TS_MINX, calRawX2 = TS_MAXX, calRawY1 = TS_MINY, calRawY2 = TS_MAXY;
int16_t calPx1 = 0, calPx2 = 319, calPy1 = 0, calPy2 = 239;

// Langt trykk på statuslinja (y < 22) åpner systemmenyen
bool     menuPressCandidate = false;
uint32_t menuPressAt = 0;

// ---------------- ESP-NOW ----------------

#if defined(ESP_ARDUINO_VERSION_MAJOR) && ESP_ARDUINO_VERSION_MAJOR >= 3   // core 3.x har ny signatur
void onRecv(const esp_now_recv_info_t *info, const uint8_t *data, int len) {
#else
void onRecv(const uint8_t *mac, const uint8_t *data, int len) {
#endif
  if (len != sizeof(Message) || !rxQueue) return;
  Message m;
  memcpy(&m, data, sizeof(m));
  xQueueSend(rxQueue, &m, 0);   // full kø = pakke tapt; retry/SYNC leger det
}

void sendMsg(Message &m) {
  m.round = gameRound;
  m.ply = ply;
  if (m.type == MSG_SHOT || m.type == MSG_RESULT || m.type == MSG_GAMEOVER || m.type == MSG_RESET || m.type == MSG_PLACED || m.type == MSG_SYNC)
    m.fromRole = (uint8_t)myRole;
  espnowSend(m);   // (var sendMsg(m) — uendelig rekursjon/krasj)
}

void handleMessage(const Message &m) {
  if (m.type < MSG_SHOT || m.type > MSG_SYNC) return;
  if (m.type != MSG_RESET && m.type != MSG_SYNC && m.player != 1 && m.player != 2) return;
  // runde-sjekk (mod 256): ny runde = vi har gått glipp av RESET; gammel runde = forsinket pakke
  int d = ((int)m.round - (int)gameRound + 256) % 256;
  if (d >= 128) return;
  if (d > 0) { resetGame(); gameRound = m.round; }

  switch (m.type) {
    case MSG_PLACED:
      placed[m.player] = true;
      if (placed[1] && placed[2] && turn == 0 && ply == 0) turn = 1;
      redrawStatus();
      break;

    case MSG_SYNC:
      if (m.player != 1 && m.player != 2) return;
      if (m.hit) placed[m.player] = true;
      if (placed[1] && placed[2] && turn == 0 && ply == 0) turn = 1;
      if (m.ply > ply) { ply = m.ply; turn = m.sunk ? 0 : turnOfPly(ply); }
      if (m.sunk && !gameOver && (m.next == 1 || m.next == 2)) {
        gameOver = true;
        winner = m.next;
        showGameOver();
      }
      redrawStatus();
      break;

    case MSG_SHOT:
      // kun motstanderens FLEET besvarer skuddet
      if (myRole == opponentFleetOf(m.player)) {
        auto resendOver = [&]() {
          if (gameOver) {
            Message g = {MSG_GAMEOVER, (uint8_t)myRole, winner, 0, 0, 0, 0, NO_SHIP, winner, {0}, {0}, gameRound, ply};
            sendMsg(g);
          }
        };
        // duplikat (retry): svar med samme RESULT, ikke "bom"
        if (hasLastResult && lastResult.player == m.player && lastResult.x == m.x && lastResult.y == m.y) {
          sendMsg(lastResult);
          resendOver();
          break;
        }
        uint8_t turnNow = gameOver ? 0 : turnOfPly(ply);
        bool inb = m.x >= 0 && m.x < GRID_N && m.y >= 0 && m.y < GRID_N;
        if (inb && board.shot[m.y][m.x]) {
          // allerede skutt: svar med sannheten
          int8_t idx = board.owner[m.y][m.x];
          bool sunkNow = idx >= 0 && board.ships[idx].sunk;
          Message r = {MSG_RESULT, (uint8_t)myRole, m.player, m.x, m.y, idx >= 0 ? 1 : 0,
                       sunkNow ? 1 : 0, sunkNow ? (uint8_t)idx : NO_SHIP, turnNow, {0}, {0}, gameRound, ply};
          if (sunkNow) {
            Ship &s = board.ships[idx];
            for (int i = 0; i < s.len; i++) { r.sx[i] = s.cx[i]; r.sy[i] = s.cy[i]; }
          }
          sendMsg(r);
          resendOver();
          break;
        }
        if (gameOver) {
          Message r = {MSG_RESULT, (uint8_t)myRole, m.player, m.x, m.y, 0, 0, NO_SHIP, turnNow, {0}, {0}, gameRound, ply};
          sendMsg(r);
          resendOver();
          break;
        }
        bool hit = false;
        uint8_t sunkShip = NO_SHIP;
        bool ok = board.shoot(m.x, m.y, hit, sunkShip);
        if (ok && sunkShip != NO_SHIP) {
          snprintf(banner, sizeof(banner), "Senket: %s!", SHIP_DEFS[sunkShip].name);
        } else if (ok && hit) {
          char cn[4];
          coordName(m.x, m.y, cn);
          snprintf(banner, sizeof(banner), "Treff pa %s!", cn);
        }
        if (ok) redrawBoardArea();
        // ply fra skytteren er autoritativ; turen avledes av ply
        if (ok) ply = (m.ply > ply ? m.ply : ply) + 1;
        bool over = ok && board.allSunk();
        uint8_t next = over ? 0 : turnOfPly(ply);
        // RESULT sendes ALLTID — også ved ugyldig skudd (hit=0), ellers deadlock.
        Message r = {MSG_RESULT, (uint8_t)myRole, m.player, m.x, m.y, (ok && hit) ? 1 : 0,
                     (ok && sunkShip != NO_SHIP) ? 1 : 0, sunkShip, next, {0}, {0}, gameRound, ply};
        if (ok && sunkShip != NO_SHIP) {
          Ship &s = board.ships[sunkShip];
          for (int i = 0; i < s.len; i++) { r.sx[i] = s.cx[i]; r.sy[i] = s.cy[i]; }
        }
        if (ok) { lastResult = r; hasLastResult = true; } else hasLastResult = false;
        turn = next; // avsender mottar ikke egen kringkasting
        sendMsg(r);
        if (over) {
          gameOver = true;
          winner = m.player;
          Message g = {MSG_GAMEOVER, (uint8_t)myRole, m.player, 0, 0, 0, 0, NO_SHIP, m.player, {0}, {0}, gameRound, ply};
          sendMsg(g);
          showGameOver();
        } else {
          redrawStatus();
        }
      }
      break;

    case MSG_RESULT:
      if (isAttack(myRole) && playerOf(myRole) == m.player) {
        bool inb = m.x >= 0 && m.x < GRID_N && m.y >= 0 && m.y < GRID_N;
        if (inb) {
          board.shot[m.y][m.x] = 1;
          if (m.hit) board.owner[m.y][m.x] = 1;  // treff-markering
        }
        char cn[4];
        if (inb) coordName(m.x, m.y, cn);
        if (inb && m.hit && m.sunk && m.ship < 5) {
          snprintf(banner, sizeof(banner), "Du senket %s!", SHIP_DEFS[m.ship].name);
          for (int i = 0; i < SHIP_DEFS[m.ship].len; i++) {
            if (m.sx[i] >= 0 && m.sx[i] < GRID_N && m.sy[i] >= 0 && m.sy[i] < GRID_N)
              board.sunkMark[m.sy[i]][m.sx[i]] = 1;
          }
        } else if (inb && m.hit) {
          snprintf(banner, sizeof(banner), "Treff pa %s!", cn);
        } else if (inb) {
          snprintf(banner, sizeof(banner), "Bom pa %s", cn);
        }
        pendX = pendY = -1;
        waitingShot = false;
        redrawBoardArea();
      }
      if (m.ply >= ply) { ply = m.ply; turn = (m.next == 0) ? 0 : turnOfPly(ply); }
      redrawStatus();
      break;

    case MSG_GAMEOVER:
      if (m.next != 1 && m.next != 2) break; // korrupt vinner: ignorer
      gameOver = true;
      winner = m.next;
      showGameOver();
      break;

    case MSG_RESET:
      break; // nullstilling skjedde i runde-sjekken over
  }
}

// ---------------- UI ----------------

// Ramme-/tema-farger: angrep = rød, forsvar = blå
uint16_t frameColor()  { return isAttack(myRole) ? tft.color565(200, 40, 40) : tft.color565(50, 130, 230); }
uint16_t statusBg()    { return isAttack(myRole) ? tft.color565(90, 15, 15) : tft.color565(12, 30, 80); }
const char *modeName() { return isAttack(myRole) ? "ANGREP" : "FORSVAR"; }

void drawFrame() {
  uint16_t c = frameColor();
  tft.drawRect(0, 0, 320, 240, c);
  tft.drawRect(1, 1, 318, 238, c);
}

void drawStatus(const char *txt) {
  tft.fillRect(0, 0, 320, 20, statusBg());
  tft.setTextDatum(TL_DATUM);
  bool big = strlen(txt) <= 21;   // størrelse 2 = 12 px/tegn; plass til ~21 før mode-merket
  tft.setTextSize(big ? 2 : 1);
  tft.setTextColor(TFT_YELLOW, statusBg());
  tft.drawString(txt, 4, big ? 2 : 6);
  // mode-merke øverst til høyre
  tft.setTextDatum(TR_DATUM);
  tft.setTextSize(1);
  tft.setTextColor(frameColor(), statusBg());
  tft.drawString(modeName(), 314, 6);
  tft.setTextDatum(TL_DATUM);
}

const char *statusText() {
  static char buf[48];
  if (gameOver) return "SPILLET ER OVER";
  bool bothPlaced = placed[1] && placed[2];
  if (!isAttack(myRole)) {
    if (!fleetReady) {
      bool all = true;
      for (int i = 0; i < 5; i++) if (!board.ships[i].placed) all = false;
      if (all) return "Alle skip ute - trykk KLAR";
      if (holding) {
        snprintf(buf, sizeof(buf), "Plukket opp %s - trykk/dra", SHIP_DEFS[selectedShip].name);
        return buf;
      }
      snprintf(buf, sizeof(buf), "Plasser %s (%d) %c",
               SHIP_DEFS[selectedShip].name, SHIP_DEFS[selectedShip].len, ROT_ARROW[rot]);
      return buf;
    }
    if (!bothPlaced) return "Venter pa motstander...";
    return "Din flate - forsvar den!";
  }
  if (!bothPlaced)              return "Venter pa motstander...";
  if (waitingShot)              return "Venter pa svar...";
  if (turn == playerOf(myRole)) return "DIN TUR - SKYT!";
  return "Motstander sin tur";
}

void redrawStatus() { drawStatus(statusText()); }

void drawLabels() {
  tft.setTextDatum(TC_DATUM);
  tft.setTextSize(1);
  tft.setTextColor(TFT_LIGHTGREY, TFT_BLACK);
  for (int x = 0; x < GRID_N; x++) {
    char c[2] = {(char)('A' + x), 0};
    tft.drawString(c, GRID_X + x * CELL + CELL / 2, 28);
  }
  tft.setTextDatum(MC_DATUM);
  for (int y = 0; y < GRID_N; y++) {
    char n[3];
    itoa(y + 1, n, 10);
    tft.drawString(n, 14, GRID_Y + y * CELL + CELL / 2);
  }
}

// Lys/mørk-variant av en 565-farge
uint16_t shade565(uint16_t c, float f) {
  int r = min(255, (int)(((c >> 11) & 31) * 8.2f * f));
  int g = min(255, (int)(((c >> 5) & 63) * 4.05f * f));
  int b = min(255, (int)((c & 31) * 8.2f * f));
  return tft.color565(r, g, b);
}

// Hver skip-type får egen skrogfarve
uint16_t shipHullColor(uint8_t idx, bool sunk) {
  if (sunk) return tft.color565(122, 32, 32);
  switch (idx) {
    case 0: return tft.color565(158, 166, 178);  // Carrier — lys stål
    case 1: return tft.color565(104, 110, 122);  // Battleship — mørk stål
    case 2: return tft.color565(148, 122, 88);   // Cruiser — tredekk
    case 3: return tft.color565(96, 134, 112);   // Submarine — grønn
    default: return tft.color565(176, 182, 192); // Destroyer — nesten hvit
  }
}

// Vanncelle med tekstur: dyp gradient + to bølgedasjer som "driver" med frame
void drawWaterCell(int gx, int gy) {
  int x = GRID_X + gx * CELL, y = GRID_Y + gy * CELL;
  // vannfargetone per rolle: angrep = fiolettaktig, forsvar = blått hav
  bool atk = isAttack(myRole);
  tft.fillRect(x + 1, y + 1, CELL - 2, CELL - 2, atk ? tft.color565(30, 24, 92) : tft.color565(13, 44, 112));
  tft.fillRect(x + 1, y + 1, CELL - 2, 4, atk ? tft.color565(48, 38, 130) : tft.color565(23, 64, 140));   // lysere topp
  tft.fillRect(x + 1, y + CELL - 5, CELL - 2, 4, atk ? tft.color565(20, 15, 66) : tft.color565(9, 32, 88)); // mørkere bunn
  uint16_t h = (uint16_t)(gx * 73 + gy * 151 + frame * 37);
  int dx1 = 3 + (h % 9),  dy1 = 5 + ((h >> 4) % 8);
  int dx2 = 4 + ((h >> 8) % 8), dy2 = 6 + ((h >> 12) % 7);
  uint16_t c = (h & 64) ? tft.color565(70, 140, 230) : tft.color565(40, 100, 190);
  tft.drawFastHLine(x + dx1, y + dy1, 5, c);
  tft.drawFastHLine(x + dx2, y + dy2, 4, tft.color565(28, 78, 160));
}

void drawCellBase(int gx, int gy) {
  if (board.shot[gy][gx] || (gx == pendX && gy == pendY)) {
    int x = GRID_X + gx * CELL, y = GRID_Y + gy * CELL;
    uint16_t c;
    if (gx == pendX && gy == pendY) c = TFT_YELLOW;
    else c = board.owner[gy][gx] >= 0 ? TFT_RED : TFT_WHITE;
    tft.fillRect(x + 1, y + 1, CELL - 2, CELL - 2, c);
  } else {
    drawWaterCell(gx, gy);
  }
}

// Tegn ett skip som skrog med tekstur: basefarge, skyggelegging, platesømmer,
// lys dekkstripe, baug-trekant etter rot, portholes på lengre skip.
void drawShipHull(uint8_t idx) {
  const Ship &s = board.ships[idx];
  if (!s.placed) return;
  int minX = 99, minY = 99;
  for (int i = 0; i < s.len; i++) {
    if (s.cx[i] < minX) minX = s.cx[i];
    if (s.cy[i] < minY) minY = s.cy[i];
  }
  int x = GRID_X + minX * CELL, y = GRID_Y + minY * CELL;
  uint16_t base = shipHullColor(idx, s.sunk);
  uint16_t light = shade565(base, 1.35f);
  uint16_t dark = shade565(base, 0.5f);
  if (s.rot % 2 == 0) {  // horisontal
    int w = s.len * CELL;
    tft.fillRoundRect(x + 1, y + 3, w - 2, CELL - 6, 5, base);
    for (int i = 0; i < CELL - 6; i += 4)                 // skyggelegging nedover
      tft.drawFastHLine(x + 4, y + CELL - 4 - i, w - 8, dark);
    for (int i = 1; i < s.len; i++)                        // platesømmer
      tft.drawFastVLine(x + i * CELL, y + 4, CELL - 8, dark);
    tft.fillRect(x + 3, y + CELL / 2 - 2, w - 6, 4, light); // dekkstripe
    if (s.len >= 4) {                                      // portholes
      tft.fillCircle(x + w / 3, y + CELL / 2, 2, TFT_BLACK);
      tft.fillCircle(x + 2 * w / 3, y + CELL / 2, 2, TFT_BLACK);
    }
    if (s.rot == 0)  // baug høyre
      tft.fillTriangle(x + w - 1, y + 2, x + w - 1, y + CELL - 3, x + w + 3, y + CELL / 2, base);
    else             // baug venstre
      tft.fillTriangle(x + 1, y + 2, x + 1, y + CELL - 3, x - 3, y + CELL / 2, base);
    tft.drawRoundRect(x + 1, y + 3, w - 2, CELL - 6, 5, shade565(base, 0.35f));
  } else {               // vertikal
    int h = s.len * CELL;
    tft.fillRoundRect(x + 3, y + 1, CELL - 6, h - 2, 5, base);
    for (int i = 0; i < CELL - 6; i += 4)
      tft.drawFastVLine(x + CELL - 4 - i, y + 4, h - 8, dark);
    for (int i = 1; i < s.len; i++)
      tft.drawFastHLine(x + 4, y + i * CELL, CELL - 8, dark);
    tft.fillRect(x + CELL / 2 - 2, y + 3, 4, h - 6, light);
    if (s.len >= 4) {
      tft.fillCircle(x + CELL / 2, y + h / 3, 2, TFT_BLACK);
      tft.fillCircle(x + CELL / 2, y + 2 * h / 3, 2, TFT_BLACK);
    }
    if (s.rot == 1)  // baug ned
      tft.fillTriangle(x + 2, y + h - 1, x + CELL - 3, y + h - 1, x + CELL / 2, y + h + 3, base);
    else             // baug opp
      tft.fillTriangle(x + 2, y + 1, x + CELL - 3, y + 1, x + CELL / 2, y - 3, base);
    tft.drawRoundRect(x + 3, y + 1, CELL - 6, h - 2, 5, shade565(base, 0.35f));
  }
  // treff-markeringer på celler som er skutt
  for (int i = 0; i < s.len; i++) {
    if (board.shot[s.cy[i]][s.cx[i]]) {
      int cx = GRID_X + s.cx[i] * CELL + CELL / 2;
      int cy = GRID_Y + s.cy[i] * CELL + CELL / 2;
      tft.fillCircle(cx, cy, 4, TFT_RED);
    }
  }
}

void drawBanner() {
  if (!banner[0]) return;
  tft.fillRect(SIDE_X, 24, SIDE_W, 34, TFT_BLACK);
  tft.setTextDatum(TL_DATUM);
  tft.setTextSize(1);
  tft.setTextColor(TFT_ORANGE, TFT_BLACK);
  // enkel ord-wrapping
  const char *p = banner;
  int line = 0;
  while (*p && line < 4) {
    char lineBuf[20];
    int n = 0;
    while (*p && n < 18) {
      if (*p == ' ' && n > 10) break;
      lineBuf[n++] = *p++;
    }
    lineBuf[n] = 0;
    while (*p == ' ') p++;
    tft.drawString(lineBuf, SIDE_X, 26 + line * 8);
    line++;
  }
}

void drawBoardArea() {
  for (int y = 0; y < GRID_N; y++)
    for (int x = 0; x < GRID_N; x++)
      drawCellBase(x, y);
  tft.drawRect(GRID_X, GRID_Y, GRID_N * CELL, GRID_N * CELL, TFT_DARKGREY);
  if (!isAttack(myRole)) {
    for (int i = 0; i < 5; i++) drawShipHull(i);
  } else {
    // senkede skip på angrepslag: oransje felter
    for (int y = 0; y < GRID_N; y++)
      for (int x = 0; x < GRID_N; x++)
        if (board.sunkMark[y][x])
          tft.fillRect(GRID_X + x * CELL + 1, GRID_Y + y * CELL + 1, CELL - 2, CELL - 2, TFT_ORANGE);
  }
  drawBanner();
}

void redrawBoardArea() { drawBoardArea(); }

void drawButton(int x, int y, int w, int h, const char *label, uint16_t color) {
  tft.fillRect(x, y, w, h, color);
  tft.drawRect(x, y, w, h, TFT_WHITE);
  tft.setTextDatum(MC_DATUM);
  tft.setTextSize(1);
  tft.setTextColor(TFT_BLACK, color);
  tft.drawString(label, x + w / 2, y + h / 2);
}

bool inButton(int px, int py, int x, int y, int w, int h) {
  return px >= x && px < x + w && py >= y && py < y + h;
}

// Skip-liste for plassering: 5 rader à 16px fra y=60 (under banner)
void drawShipList() {
  for (int i = 0; i < 5; i++) {
    int y = 60 + i * 16;
    bool placed = board.ships[i].placed;
    bool sel = (i == selectedShip) && !placed;
    tft.fillRect(SIDE_X, y, SIDE_W, 15, placed ? TFT_DARKGREY : (sel ? TFT_NAVY : TFT_BLACK));
    tft.drawRect(SIDE_X, y, SIDE_W, 15, sel ? TFT_YELLOW : TFT_DARKGREY);
    tft.setTextDatum(TL_DATUM);
    tft.setTextSize(1);
    tft.setTextColor(placed ? TFT_GREEN : TFT_WHITE, placed ? TFT_DARKGREY : (sel ? TFT_NAVY : TFT_BLACK));
    char buf[24];
    snprintf(buf, sizeof(buf), "%s%s %d", placed ? "v " : "", SHIP_DEFS[i].name, SHIP_DEFS[i].len);
    tft.drawString(buf, SIDE_X + 3, y + 4);
  }
}

bool allShipsPlaced() {
  for (int i = 0; i < 5; i++) if (!board.ships[i].placed) return false;
  return true;
}

void drawSidePanel() {
  tft.fillRect(SIDE_X, 24, SIDE_W, 216, TFT_BLACK);
  drawBanner();
  if (!isAttack(myRole) && !fleetReady) {
    drawShipList();
    char rbuf[2] = {ROT_ARROW[rot], 0};
    drawButton(SIDE_X, 144, SIDE_W, 20, rbuf, TFT_CYAN);
    drawButton(SIDE_X, 168, SIDE_W, 20, "Auto", TFT_GREEN);
    drawButton(SIDE_X, 192, SIDE_W, 20, "Tom", TFT_DARKGREY);
    // Klar nederst, aktiv når alle skip er ute
    drawButton(SIDE_X, 216, SIDE_W, 22, "KLAR", allShipsPlaced() ? TFT_ORANGE : TFT_DARKGREY);
  } else {
    bool armed = resetArmedUntil != 0;
    drawButton(SIDE_X, 216, SIDE_W, 22, armed ? "Sikker?" : "Ny", armed ? TFT_ORANGE : TFT_RED);
  }
}

void drawBoard() {
  tft.fillScreen(TFT_BLACK);
  drawLabels();
  drawBoardArea();
  drawSidePanel();
  redrawStatus();
  drawFrame();
}

// ---------------- Rollevelg ----------------

void showRoleSelect() {
  tft.fillScreen(TFT_BLACK);
  tft.setTextDatum(MC_DATUM);
  tft.setTextSize(2);
  tft.setTextColor(TFT_WHITE, TFT_BLACK);
  tft.drawString("VELG ROLLE", 160, 24);
  tft.setTextSize(1);
  drawButton(10, 50, 145, 75, "P1 Angrep", TFT_RED);
  drawButton(165, 50, 145, 75, "P1 Flate", TFT_SILVER);
  drawButton(10, 140, 145, 75, "P2 Angrep", TFT_RED);
  drawButton(165, 140, 145, 75, "P2 Flate", TFT_SILVER);
  drawButton(110, 220, 100, 18, "System", TFT_DARKGREY);
}

void handleRoleSelect(int px, int py) {
  Role r = ROLE_NONE;
  if      (inButton(px, py, 10, 50, 145, 75))  r = P1_ATTACK;
  else if (inButton(px, py, 165, 50, 145, 75)) r = P1_FLEET;
  else if (inButton(px, py, 10, 140, 145, 75)) r = P2_ATTACK;
  else if (inButton(px, py, 165, 140, 145, 75)) r = P2_FLEET;
  else if (inButton(px, py, 110, 220, 100, 18)) { systemMenu(); return; }
  if (r == ROLE_NONE) return;
  myRole = r;
  prefs.putUChar("role", (uint8_t)r);
  board.clear();
  drawBoard();
}

// ---------------- Touch ----------------

bool readTouch(int &px, int &py) {
  if (!ts.touched()) return false;
  TS_Point p = ts.getPoint();
  if (p.z < TOUCH_Z_MIN) return false;   // lett stylus-berøring gir støy — krev nok trykk
  px = constrain(map(p.x, calRawX1, calRawX2, calPx1, calPx2), 0, tft.width() - 1);
  py = constrain(map(p.y, calRawY1, calRawY2, calPy1, calPy2), 0, tft.height() - 1);
  return true;
}

bool gridCellAt(int px, int py, int &gx, int &gy) {
  if (px < GRID_X || px >= GRID_X + GRID_N * CELL) return false;
  if (py < GRID_Y || py >= GRID_Y + GRID_N * CELL) return false;
  gx = (px - GRID_X) / CELL;
  gy = (py - GRID_Y) / CELL;
  return true;
}

// Knapper/skipliste i flåtevisning. Returnerer true hvis noe ble håndtert.
// (Rutenettet håndteres av drag & drop i handleTouchDown/Move/Up.)
bool handleFleetButtons(int px, int py) {
  if (fleetReady) {
    if (inButton(px, py, SIDE_X, 216, SIDE_W, 22)) pressNy();
    return true;
  }
  // skipvalg
  if (px >= SIDE_X && px < SIDE_X + SIDE_W && py >= 60 && py < 140) {
    int i = (py - 60) / 16;
    if (i < 5 && !board.ships[i].placed) {
      selectedShip = i;
      drawSidePanel();
      redrawStatus();
    }
    return true;
  }
  if (inButton(px, py, SIDE_X, 144, SIDE_W, 20)) {   // rotasjon
    rot = (rot + 1) & 3;
    drawSidePanel();
    redrawStatus();
    return true;
  }
  if (inButton(px, py, SIDE_X, 168, SIDE_W, 20)) {   // Auto
    randomSeed(esp_random());
    board.placeRandom();
    selectedShip = 0;
    for (int i = 0; i < 5; i++) if (!board.ships[i].placed) { selectedShip = i; break; }
    drawBoard();
    return true;
  }
  if (inButton(px, py, SIDE_X, 192, SIDE_W, 20)) {   // Tøm
    board.clear();
    selectedShip = 0;
    drawBoard();
    return true;
  }
  if (inButton(px, py, SIDE_X, 216, SIDE_W, 22)) {   // Klar
    if (!allShipsPlaced()) return true;
    fleetReady = true;
    banner[0] = 0;
    placed[playerOf(myRole)] = true;   // avsender mottar ikke egen kringkasting
    if (placed[1] && placed[2] && turn == 0 && ply == 0) turn = 1;
    Message m = {MSG_PLACED, (uint8_t)myRole, playerOf(myRole), 0, 0, 0, 0, NO_SHIP, 0, {0}, {0}};
    sendMsg(m);
    drawBoard();
    return true;
  }
  return false;
}

// Ghost-preview mens du drar: gul om gyldig, rød om ugyldig
void drawDragGhost() {
  const Ship &s = board.ships[selectedShip];
  bool ok = board.canPlace(selectedShip, dragSX, dragSY, dragRot);
  uint16_t c = ok ? TFT_YELLOW : TFT_RED;
  for (int i = 0; i < s.len; i++) {
    int cx = dragSX + (dragRot == 0 ? 1 : dragRot == 2 ? -1 : 0) * i;
    int cy = dragSY + (dragRot == 1 ? 1 : dragRot == 3 ? -1 : 0) * i;
    if (cx < 0 || cx >= GRID_N || cy < 0 || cy >= GRID_N) continue;
    tft.drawRect(GRID_X + cx * CELL + 1, GRID_Y + cy * CELL + 1, CELL - 2, CELL - 2, c);
  }
}

void handleTouchDown(int px, int py) {
  if (myRole == ROLE_NONE) { handleRoleSelect(px, py); return; }
  if (py < 22) { menuPressCandidate = true; menuPressAt = millis(); return; }  // statuslinje: hold for meny
  if (gameOver)            { handleGameOverTouch(px, py); return; }
  if (isAttack(myRole))    { handleAttackTouch(px, py); return; }
  if (handleFleetButtons(px, py)) return;
  // start drag & drop på rutenettet
  int gx, gy;
  if (gridCellAt(px, py, gx, gy)) {
    dragActive = true;
    dragMoved = false;
    dragSX = dragCX = gx;
    dragSY = dragCY = gy;
    dragRot = rot;
    dragPickup = false;
    int8_t ownerIdx = board.owner[gy][gx];
    if (ownerIdx >= 0) {
      // trykk på plassert skip: plukk det opp (justering)
      dragPickup = true;
      holding = true;
      dragRot = board.ships[ownerIdx].rot;
      board.removeShip(ownerIdx);
      selectedShip = ownerIdx;
      drawBoard();
    }
  }
}

void handleTouchMove(int px, int py) {
  if (aimActive) { aimAt(px, py); return; }
  if (!dragActive) return;
  int gx, gy;
  if (!gridCellAt(px, py, gx, gy)) return;
  if (gx == dragCX && gy == dragCY) return;
  dragCX = gx;
  dragCY = gy;
  int dx = gx - dragSX, dy = gy - dragSY;
  if (max(abs(dx), abs(dy)) >= 1) {
    dragMoved = true;
    // dominerende drag-retning bestemmer rotasjon
    dragRot = abs(dx) >= abs(dy) ? (dx > 0 ? 0 : 2) : (dy > 0 ? 1 : 3);
  }
  drawBoard();
  drawDragGhost();
}

void handleTouchUp() {
  menuPressCandidate = false;
  if (aimActive) { handleAttackUp(); return; }
  if (!dragActive) return;
  dragActive = false;
  if (!dragMoved && dragPickup) {
    // rent trykk på skip: det blir liggende plukket opp i hånden
    drawBoard();
    return;
  }
  uint8_t useRot = dragMoved ? dragRot : rot;
  if (board.placeShip(selectedShip, dragSX, dragSY, useRot)) {
    rot = useRot;
    holding = false;
    for (int i = 0; i < 5; i++)
      if (!board.ships[i].placed) { selectedShip = i; break; }
  }
  drawBoard();
}

// En enkelt RESET nullstiller alle fire skjermer — krev to trykk innen RESET_CONFIRM_MS.
void pressNy() {
  if (resetArmedUntil != 0 && millis() < resetArmedUntil) {
    resetArmedUntil = 0;
    sendReset();
    return;
  }
  resetArmedUntil = millis() + RESET_CONFIRM_MS;
  if (resetArmedUntil == 0) resetArmedUntil = 1;
  drawSidePanel();
}

bool canShootNow() {
  return !gameOver && !waitingShot && placed[1] && placed[2] && turn == playerOf(myRole);
}

// Sikte-kors: rad/kolonne svakt markert, ruta grønn (ledig) eller rød (allerede skutt)
void drawAim() {
  char st[32];
  if (aimX < 0) {
    drawStatus("Slipp = avbryt");
    return;
  }
  uint16_t line = tft.color565(120, 110, 30);
  tft.drawRect(GRID_X, GRID_Y + aimY * CELL, GRID_N * CELL, CELL, line);
  tft.drawRect(GRID_X + aimX * CELL, GRID_Y, CELL, GRID_N * CELL, line);
  bool ok = !board.shot[aimY][aimX];
  uint16_t c = ok ? TFT_GREEN : TFT_RED;
  int x0 = GRID_X + aimX * CELL, y0 = GRID_Y + aimY * CELL;
  tft.drawRect(x0, y0, CELL, CELL, c);
  tft.drawRect(x0 + 1, y0 + 1, CELL - 2, CELL - 2, c);
  char cn[4];
  coordName(aimX, aimY, cn);
  snprintf(st, sizeof(st), ok ? "Sikt %s - loft" : "%s er skutt", cn);
  drawStatus(st);
}

void aimAt(int px, int py) {
  int gx, gy;
  int8_t nx = -1, ny = -1;
  if (gridCellAt(px, py, gx, gy)) { nx = gx; ny = gy; }
  if (nx == aimX && ny == aimY) return;
  aimX = nx; aimY = ny;
  drawBoardArea();
  drawAim();
}

void fireShot(int gx, int gy) {
  // Sett flagg FØR sending, slik at et raskt MSG_RESULT ikke overskrives.
  waitingShot = true;
  pendX = gx; pendY = gy;
  shotSentAt = millis(); shotTries = 0;
  char cn[4];
  coordName(gx, gy, cn);
  snprintf(banner, sizeof(banner), "Skyter %s...", cn);
  Message m = {MSG_SHOT, (uint8_t)myRole, playerOf(myRole), (int8_t)gx, (int8_t)gy, 0, 0, NO_SHIP, 0, {0}, {0}};
  sendMsg(m);
  drawBoardArea();
  redrawStatus();
}

// Stylus ned på angrepsskjermen: knapp, eller start sikting (skudd skjer først ved løft)
void handleAttackTouch(int px, int py) {
  if (inButton(px, py, SIDE_X, 216, SIDE_W, 22)) {   // Ny runde (to trykk)
    pressNy();
    return;
  }
  int gx, gy;
  if (!gridCellAt(px, py, gx, gy) || !canShootNow()) return;
  aimActive = true;
  aimX = aimY = -2;   // tving tegning
  aimAt(px, py);
}

void handleAttackUp() {
  aimActive = false;
  int8_t x = aimX, y = aimY;
  aimX = aimY = -1;
  if (x >= 0 && canShootNow() && !board.shot[y][x]) fireShot(x, y);
  else { drawBoardArea(); redrawStatus(); }
}

void showGameOver() {
  tft.fillScreen(TFT_BLACK);
  tft.setTextDatum(MC_DATUM);
  tft.setTextSize(2);
  tft.setTextColor(TFT_GREEN, TFT_BLACK);
  char buf[24];
  snprintf(buf, sizeof(buf), "SPILLER %d VINNER!", winner);
  tft.drawString(buf, 160, 90);
  drawButton(95, 150, 130, 50, "Ny runde", TFT_ORANGE);
}

void handleGameOverTouch(int px, int py) {
  if (inButton(px, py, 95, 150, 130, 50)) {
    sendReset();
  }
}

void sendReset() {
  resetGame();
  gameRound = (gameRound + 1) & 255;
  resetRepeats = 3;
  resetSentAt = millis();
  Message m = {MSG_RESET, (uint8_t)myRole, playerOf(myRole), 0, 0, 0, 0, NO_SHIP, 0, {0}, {0}, gameRound, ply};
  sendMsg(m);
}

void resetGame() {
  board.clear();
  placed[1] = placed[2] = false;
  turn = 0;
  waitingShot = false;
  gameOver = false;
  winner = 0;
  ply = 0;
  hasLastResult = false;
  shotTries = 0;
  pendX = pendY = -1;
  fleetReady = false;
  selectedShip = 0;
  rot = 0;
  holding = false;
  dragActive = false;
  aimActive = false;
  aimX = aimY = -1;
  resetArmedUntil = 0;
  banner[0] = 0;
  drawBoard();
}

// ---------------- Setup / loop ----------------

void setup() {
  Serial.begin(115200);
  tft.init();
  tft.setRotation(1);                 // landscape 320x240
  tft.fillScreen(TFT_BLACK);
  pinMode(TFT_BL, OUTPUT);
  digitalWrite(TFT_BL, HIGH);
  touchSPI.begin(TOUCH_CLK, TOUCH_MISO, TOUCH_MOSI, TOUCH_CS);
  ts.begin(touchSPI);
  ts.setRotation(1);

  prefs.begin("battleships", false);
  Serial.printf("cyd-battleships %s\n", FW_VERSION);

  // Touch-kalibrering: første oppstart (eller etter «Kalibrer») — trykk på to kryss med stylusen
  if (!loadCalibration()) calibrateTouch();

  rxQueue = xQueueCreate(32, sizeof(Message));
  if (!espnowBegin()) Serial.println("ESP-NOW init feilet");
  esp_now_register_recv_cb(onRecv);

  uint8_t r = prefs.getUChar("role", 0);
  if (r >= P1_ATTACK && r <= P2_FLEET) {
    myRole = (Role)r;
    board.clear();
    drawBoard();
  } else {
    showRoleSelect();
  }
}

void loop() {
  Message rx;
  while (rxQueue && xQueueReceive(rxQueue, &rx, 0) == pdTRUE) handleMessage(rx);

  int px, py;
  uint32_t now = millis();
  if (menuPressCandidate && wasTouched && now - menuPressAt >= MENU_HOLD_MS) {
    menuPressCandidate = false;
    systemMenu();
    wasTouched = false;
    return;
  }
  static uint32_t touchStart = 0, touchSeen = 0;
  static bool downSent = false;
  bool t = readTouch(px, py);
  if (t) {
    touchSeen = now;
    if (!wasTouched) { wasTouched = true; touchStart = now; downSent = false; }
    if (!downSent) {
      // vent til stylusen har satt seg: første målinger på resistiv touch er unøyaktige
      if (now - touchStart >= TOUCH_SETTLE_MS) { handleTouchDown(px, py); downSent = true; }
    } else {
      handleTouchMove(px, py);
    }
  } else if (wasTouched && now - touchSeen >= TOUCH_RELEASE_MS) {
    // korte kontaktbrudd midt i et drag ignoreres; først etter TOUCH_RELEASE_MS regnes det som løft
    if (downSent) handleTouchUp();
    wasTouched = false;
  }
  if (resetArmedUntil != 0 && now >= resetArmedUntil) {  // «Sikker?» utløp
    resetArmedUntil = 0;
    if (myRole != ROLE_NONE && !gameOver) drawSidePanel();
  }
  // pålitelighet: gjentatte RESET, retry av SHOT, periodisk SYNC
  if (resetRepeats > 0 && now - resetSentAt >= 250) {
    resetRepeats--;
    resetSentAt = now;
    Message m = {MSG_RESET, (uint8_t)myRole, playerOf(myRole), 0, 0, 0, 0, NO_SHIP, 0, {0}, {0}, gameRound, ply};
    sendMsg(m);
  }
  if (isAttack(myRole) && waitingShot && now - shotSentAt >= SHOT_RETRY_MS) {
    if (++shotTries > SHOT_MAX_TRIES) {
      waitingShot = false;
      pendX = pendY = -1;
      snprintf(banner, sizeof(banner), "Ingen svar - prov igjen");
      drawBoard();
    } else {
      shotSentAt = now;
      Message m = {MSG_SHOT, (uint8_t)myRole, playerOf(myRole), (int8_t)pendX, (int8_t)pendY, 0, 0, NO_SHIP, 0, {0}, {0}, gameRound, ply};
      sendMsg(m);
    }
  } else if (!isAttack(myRole) && myRole != ROLE_NONE && fleetReady && now - lastSyncAt >= SYNC_EVERY_MS) {
    lastSyncAt = now;
    Message m = {MSG_SYNC, (uint8_t)myRole, playerOf(myRole), 0, 0, 1, gameOver ? 1 : 0, NO_SHIP,
                 gameOver ? winner : turnOfPly(ply), {0}, {0}, gameRound, ply};
    sendMsg(m);
  }
  frame++;
  // vannets shimmer: oppdater rutenettet ca. 2x i sekundet (ikke mens du drar)
  if (myRole != ROLE_NONE && !gameOver && !dragActive && !aimActive && frame % 25 == 0) drawBoardArea();
  delay(20);
}
