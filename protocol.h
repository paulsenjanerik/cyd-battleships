#pragma once
#include <Arduino.h>

// Roller: 2 spillere x 2 lag (angrep / egen flåte)
enum Role : uint8_t {
  ROLE_NONE = 0,
  P1_ATTACK = 1,
  P1_FLEET  = 2,
  P2_ATTACK = 3,
  P2_FLEET  = 4
};

// SYNC: fleet -> alle, periodisk heartbeat som leger tapte pakker (ESP-NOW broadcast har ingen ack):
//   hit = fleet er klar, sunk = spillet er over, next = tur (vinner ved sunk), ply = antall gyldige skudd
enum MsgType : uint8_t {
  MSG_SHOT     = 1,  // attack -> alle: skudd på (x,y) fra spiller
  MSG_RESULT   = 2,  // fleet  -> alle: treff/bom + neste spiller sin tur
  MSG_PLACED   = 3,  // fleet  -> alle: spiller ferdig med plassering
  MSG_GAMEOVER = 4,  // fleet  -> alle: vinner (i 'next')
  MSG_RESET    = 5,  // hvem som helst -> alle: nullstill og start på nytt (sendes flere ganger)
  MSG_SYNC     = 6   // fleet  -> alle: heartbeat med full tilstand (ply/turn/gameOver)
};

// Turen er alltid avledet av ply: P1 starter, annenhver. next=0 betyr spillet er over.
inline uint8_t turnOfPly(uint8_t ply) { return (ply % 2 == 0) ? 1 : 2; }

#define SHOT_RETRY_MS   800
#define SHOT_MAX_TRIES  6
#define SYNC_EVERY_MS   2000
#define ESPNOW_CHANNEL  1     // alle enheter må bruke samme kanal

struct __attribute__((packed)) Message {
  uint8_t type;
  uint8_t fromRole;
  uint8_t player;   // 1 eller 2 — spiller meldingen gjelder
  int8_t  x, y;     // MSG_SHOT / MSG_RESULT
  uint8_t hit;      // MSG_RESULT/SYNC: 1 = treff / fleet klar
  uint8_t sunk;     // MSG_RESULT/SYNC: 1 = skipet ble senket / spillet over
  uint8_t ship;     // MSG_RESULT: skip-indeks (SHIP_DEFS)
  uint8_t next;     // MSG_RESULT: neste spiller (0 ved game over). MSG_GAMEOVER: vinner. SYNC: tur/vinner
  int8_t  sx[5];    // MSG_RESULT ved senket: skipets celler
  int8_t  sy[5];
  uint8_t round;    // runde (mod 256); økes ved hver RESET
  uint8_t ply;      // antall gyldige skudd så langt (autoritativ tur-beregning)
};

bool espnowBegin();                       // WiFi STA + broadcast-peer
void espnowSend(const Message &m);        // kringkasting til alle 4 enheter

inline bool   isAttack(Role r)                 { return r == P1_ATTACK || r == P2_ATTACK; }
inline uint8_t playerOf(Role r)                { return (r == P1_ATTACK || r == P1_FLEET) ? 1 : 2; }
inline Role   opponentFleetOf(uint8_t player)  { return player == 1 ? P2_FLEET : P1_FLEET; }
