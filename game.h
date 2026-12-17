#pragma once
#include <Arduino.h>
#include "config.h"

// Offisielle Battleship-regler: 5 skip, kun horisontal/vertikal plassering,
// aldri overlapp (skip KAN ligge inntil hverandre), senket = alle ruter truffet.
struct ShipDef { const char *name; uint8_t len; };
extern const ShipDef SHIP_DEFS[5];
#define NO_SHIP 255

struct Ship {
  uint8_t len;
  uint8_t rot;          // 0=->, 1=ned, 2=<-, 3=opp
  int8_t  cx[5], cy[5]; // celler
  uint8_t hits;
  bool    sunk;
  bool    placed;
};

struct Board {
  Ship    ships[5];
  int8_t  owner[GRID_N][GRID_N];  // -1 = vann, ellers skip-indeks
  uint8_t shot[GRID_N][GRID_N];
  uint8_t sunkMark[GRID_N][GRID_N];  // attack: celler til senkede skip

  void clear();
  bool canPlace(uint8_t idx, int x, int y, uint8_t rot) const;  // tørr-kjøring (ghost-preview)
  bool placeShip(uint8_t idx, int x, int y, uint8_t rot);
  bool removeShip(uint8_t idx);  // plukk opp plassert skip (for å justere det)
  bool placeRandom();
  // sunkShip settes til skip-indeks hvis et skip ble senket, ellers NO_SHIP
  bool shoot(int x, int y, bool &hit, uint8_t &sunkShip);
  bool allSunk() const;
};

// Koordinat à la "B7": kolonne A-J, rad 1-10
inline void coordName(int x, int y, char *buf) {
  buf[0] = 'A' + x;
  if (y + 1 >= 10) { buf[1] = '0' + (y + 1) / 10; buf[2] = '0' + (y + 1) % 10; buf[3] = 0; }
  else { buf[1] = '0' + (y + 1); buf[2] = 0; }
}
