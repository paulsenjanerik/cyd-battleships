#include "game.h"

const ShipDef SHIP_DEFS[5] = {
  {"Carrier", 5}, {"Battleship", 4}, {"Cruiser", 3}, {"Submarine", 3}, {"Destroyer", 2}
};

static const int8_t ROT_DX[4] = {1, 0, -1, 0};
static const int8_t ROT_DY[4] = {0, 1, 0, -1};

void Board::clear() {
  for (int i = 0; i < 5; i++) {
    ships[i].len = SHIP_DEFS[i].len;
    ships[i].rot = 0;
    ships[i].hits = 0;
    ships[i].sunk = false;
    ships[i].placed = false;
  }
  for (int y = 0; y < GRID_N; y++)
    for (int x = 0; x < GRID_N; x++) {
      owner[y][x] = -1;
      shot[y][x] = 0;
      sunkMark[y][x] = 0;
    }
}

bool Board::canPlace(uint8_t idx, int x, int y, uint8_t rot) const {
  if (idx >= 5) return false;
  const Ship &s = ships[idx];
  if (s.placed) return false;
  rot &= 3;
  for (int i = 0; i < s.len; i++) {
    int cx = x + ROT_DX[rot] * i;
    int cy = y + ROT_DY[rot] * i;
    if (cx < 0 || cx >= GRID_N || cy < 0 || cy >= GRID_N) return false;
    if (owner[cy][cx] != -1) return false;
  }
  return true;
}

bool Board::placeShip(uint8_t idx, int x, int y, uint8_t rot) {
  if (!canPlace(idx, x, y, rot)) return false;
  Ship &s = ships[idx];
  rot &= 3;
  for (int i = 0; i < s.len; i++) {
    int cx = x + ROT_DX[rot] * i;
    int cy = y + ROT_DY[rot] * i;
    owner[cy][cx] = idx;
    s.cx[i] = cx;
    s.cy[i] = cy;
  }
  s.rot = rot;
  s.placed = true;
  return true;
}

bool Board::removeShip(uint8_t idx) {
  if (idx >= 5) return false;
  Ship &s = ships[idx];
  if (!s.placed) return false;
  for (int i = 0; i < s.len; i++) owner[s.cy[i]][s.cx[i]] = -1;
  s.placed = false;
  s.hits = 0;
  s.sunk = false;
  return true;
}

bool Board::placeRandom() {
  clear();
  for (uint8_t idx = 0; idx < 5; idx++) {
    bool ok = false;
    for (int t = 0; t < 300 && !ok; t++) {
      uint8_t rot = random(0, 2);          // kun horisontal/vertikal
      int x = random(0, GRID_N);
      int y = random(0, GRID_N);
      ok = placeShip(idx, x, y, rot);
    }
    if (!ok) return false;
  }
  return true;
}

bool Board::shoot(int x, int y, bool &hit, uint8_t &sunkShip) {
  sunkShip = NO_SHIP;
  if (x < 0 || x >= GRID_N || y < 0 || y >= GRID_N) return false;
  if (shot[y][x]) return false;
  shot[y][x] = 1;
  int8_t idx = owner[y][x];
  if (idx < 0) { hit = false; return true; }
  Ship &s = ships[idx];
  s.hits++;
  hit = true;
  if (s.hits >= s.len && !s.sunk) {
    s.sunk = true;
    sunkShip = idx;
  }
  return true;
}

bool Board::allSunk() const {
  for (int i = 0; i < 5; i++)
    if (!ships[i].sunk) return false;
  return true;
}
