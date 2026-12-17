// Ren spill-logikk + protokoll for nettleser-prototypen.
// Speiler game.cpp / protocol.h i Arduino-skissen.
// Implementerer offisielle Battleship-regler:
//  - 10x10 rutenett, koordinater A-J (kolonner) / 1-10 (rader)
//  - 5 skip: Carrier 5, Battleship 4, Cruiser 3, Submarine 3, Destroyer 2
//  - Kun horisontal/vertikal plassering, aldri overlapp, aldri utenfor brettet
//    (skip KAN ligge inntil hverandre — offisielle regler)
//  - Annenhver tur, ett skudd om gangen
//  - Senket = alle ruter til skipet truffet; kunngjøres med skipets navn
//  - Først til å senke alle 5 motstanderens skip vinner

const GRID_N = 10;
const SHIPS = [
  { name: "Carrier",    len: 5 },
  { name: "Battleship", len: 4 },
  { name: "Cruiser",    len: 3 },
  { name: "Submarine",  len: 3 },
  { name: "Destroyer",  len: 2 },
];
const SHIP_CELLS = SHIPS.reduce((a, s) => a + s.len, 0); // 17
const NO_SHIP = 255;

// rot: 0=→, 1=↓, 2=←, 3=↑
const ROT_DX = [1, 0, -1, 0];
const ROT_DY = [0, 1, 0, -1];
const ROT_ARROW = ["→", "↓", "←", "↑"];

const coordName = (x, y) => String.fromCharCode(65 + x) + (y + 1); // (1,6) -> "B7"

const Role = { NONE: 0, P1_ATTACK: 1, P1_FLEET: 2, P2_ATTACK: 3, P2_FLEET: 4 };
// SYNC: fleet -> alle, periodisk heartbeat som leger tapte pakker (ESP-NOW broadcast har ingen ack):
//   hit = fleet er klar, sunk = spillet er over, next = tur (vinner ved sunk), ply = antall gyldige skudd
const Msg = { SHOT: 1, RESULT: 2, PLACED: 3, GAMEOVER: 4, RESET: 5, SYNC: 6 };
const MSG_NAME = ["", "SHOT", "RESULT", "PLACED", "GAMEOVER", "RESET", "SYNC"];
// Turen er alltid avledet av ply: P1 starter, annenhver. next=0 betyr spillet er over (ingen kan skyte).
const turnOfPly = (p) => (p % 2 === 0 ? 1 : 2);
const SHOT_RETRY_MS = 800;   // angrepslag sender SHOT på nytt hvis RESULT uteblir
const SHOT_MAX_TRIES = 6;
const SYNC_EVERY_MS = 2000;

const isAttack = (r) => r === Role.P1_ATTACK || r === Role.P2_ATTACK;
const playerOf = (r) => (r === Role.P1_ATTACK || r === Role.P1_FLEET) ? 1 : 2;
const opponentFleetOf = (p) => (p === 1 ? Role.P2_FLEET : Role.P1_FLEET);

class Board {
  constructor() { this.clear(); }
  clear() {
    this.ships = SHIPS.map((d) => ({ ...d, rot: 0, cells: [], hits: 0, sunk: false, placed: false }));
    this.owner = Array.from({ length: GRID_N }, () => Array(GRID_N).fill(-1));
    this.shot = Array.from({ length: GRID_N }, () => Array(GRID_N).fill(0));
  }
  // Tørr-kjøring for ghost-preview ved drag & drop
  canPlace(idx, x, y, rot) {
    const s = this.ships[idx];
    if (!s || s.placed) return false;
    rot &= 3; // kun 0-3; diagonal finnes ikke
    for (let i = 0; i < s.len; i++) {
      const cx = x + ROT_DX[rot] * i;
      const cy = y + ROT_DY[rot] * i;
      if (cx < 0 || cx >= GRID_N || cy < 0 || cy >= GRID_N) return false;
      if (this.owner[cy][cx] !== -1) return false;
    }
    return true;
  }
  // Celler skipet ville okkupert (for ghost), eller null hvis ugyldig
  previewCells(idx, x, y, rot) {
    if (!this.canPlace(idx, x, y, rot)) return null;
    rot &= 3;
    const cells = [];
    for (let i = 0; i < this.ships[idx].len; i++) {
      cells.push({ x: x + ROT_DX[rot] * i, y: y + ROT_DY[rot] * i });
    }
    return cells;
  }
  // rot 0..3. Returnerer false ved overlapp eller utenfor brettet.
  placeShip(idx, x, y, rot) {
    const cells = this.previewCells(idx, x, y, rot);
    if (!cells) return false;
    const s = this.ships[idx];
    cells.forEach((c) => { this.owner[c.y][c.x] = idx; });
    s.cells = cells;
    s.rot = rot & 3;
    s.placed = true;
    return true;
  }
  // Fjerner et plassert skip fra brettet (plukk opp for å justere)
  removeShip(idx) {
    const s = this.ships[idx];
    if (!s || !s.placed) return false;
    for (const c of s.cells) this.owner[c.y][c.x] = -1;
    s.cells = [];
    s.placed = false;
    s.hits = 0;
    s.sunk = false;
    return true;
  }
  placeRandom(rand = Math.random) {
    this.clear();
    for (let idx = 0; idx < SHIPS.length; idx++) {
      const s = this.ships[idx];
      let ok = false;
      for (let t = 0; t < 300 && !ok; t++) {
        const rot = Math.floor(rand() * 4) % 2; // kun horisontal/vertikal
        const x = Math.floor(rand() * GRID_N);
        const y = Math.floor(rand() * GRID_N);
        ok = this.placeShip(idx, x, y, rot);
      }
      if (!ok) return false;
    }
    return true;
  }
  // Returnerer { ok, hit, sunk, ship } — ship = NO_SHIP hvis ingen senket.
  shoot(x, y) {
    if (x < 0 || x >= GRID_N || y < 0 || y >= GRID_N) return { ok: false, hit: false, sunk: false, ship: NO_SHIP };
    if (this.shot[y][x]) return { ok: false, hit: false, sunk: false, ship: NO_SHIP };
    this.shot[y][x] = 1;
    const idx = this.owner[y][x];
    if (idx === -1) return { ok: true, hit: false, sunk: false, ship: NO_SHIP };
    const s = this.ships[idx];
    s.hits++;
    if (s.hits >= s.len && !s.sunk) {
      s.sunk = true;
      return { ok: true, hit: true, sunk: true, ship: idx };
    }
    return { ok: true, hit: true, sunk: false, ship: NO_SHIP };
  }
  allSunk() { return this.ships.every((s) => s.sunk); }
}

// Simulerer ESP-NOW kringkasting: alle peers mottar, unntatt avsender.
// loss = sannsynlighet (0..1) for at en mottaker mister pakken (pakketap-simulering).
class Bus {
  constructor(rand = Math.random) { this.peers = []; this.log = []; this.onSend = null; this.loss = 0; this.rand = rand; }
  register(screen) { this.peers.push(screen); }
  send(msg, fromRole) {
    const full = {
      type: msg.type, fromRole,
      player: msg.player || 0,
      x: msg.x ?? -1, y: msg.y ?? -1,
      hit: msg.hit || 0, next: msg.next || 0,
      sunk: msg.sunk || 0, ship: msg.ship ?? NO_SHIP,
      cells: msg.cells || [],
      ply: msg.ply || 0, round: msg.round || 0,
      dropped: 0,
    };
    const targets = [];
    for (const p of this.peers) {
      if (p.role === fromRole) continue;
      if (this.loss > 0 && this.rand() < this.loss) full.dropped++;
      else targets.push(p);
    }
    this.log.push(full);
    this.onSend?.(full);
    for (const p of targets) p.onMessage({ ...full, cells: full.cells.map((c) => ({ ...c })) });
  }
}

// Én skjerm med samme tilstandsmaskin som i .ino-filen.
class Screen {
  constructor(role, bus, hooks = {}) {
    this.role = role;
    this.bus = bus;
    this.hooks = hooks;
    this.board = new Board();
    this.placed = { 1: false, 2: false };
    this.turn = 0;
    this.waitingShot = false;
    this.gameOver = false;
    this.winner = 0;
    this.fleetReady = false;
    this.pendX = -1; this.pendY = -1;
    // Manuell plassering
    this.selectedShip = 0;
    this.rot = 0;
    this.heldShip = -1; // skip som er plukket opp og ennå ikke lagt ned
    // Angrepslag: senkede celler + banner
    this.sunkCells = new Set(); this.sunkShips = new Set();
    this.banner = "";
    this.round = 0;          // økes ved hver RESET; gammel runde ignoreres, ny runde nullstiller
    this.ply = 0;            // antall gyldige skudd så langt (ordner RESULT/SYNC)
    this.lastResult = null;  // fleet: siste RESULT, sendes på nytt ved duplikat-SHOT
    this.shotSentAt = 0; this.shotTries = 0;
    this.lastSyncAt = 0;
    this.resetRepeats = 0; this.resetSentAt = 0;
    this.stats = { shots: 0, hits: 0 };
  }

  send(msg) {
    this.bus.send({ round: this.round, ply: this.ply, ...msg }, this.role);
  }

  onMessage(m) {
    if (!(m.type >= 1 && m.type <= 6)) return;
    if (m.type !== Msg.RESET && m.type !== Msg.SYNC && m.player !== 1 && m.player !== 2) return;
    // runde-sjekk (mod 256): ny runde = vi har gått glipp av RESET; gammel runde = forsinket pakke
    const d = (m.round - this.round + 256) % 256;
    if (d >= 128) return;
    if (d > 0) { this.reset(); this.round = m.round; }
    switch (m.type) {
      case Msg.PLACED:
        this.placed[m.player] = true;
        if (this.placed[1] && this.placed[2] && this.turn === 0 && this.ply === 0) this.turn = 1;
        break;
      case Msg.SYNC:
        if (m.player !== 1 && m.player !== 2) return;
        if (m.hit) this.placed[m.player] = true;
        if (this.placed[1] && this.placed[2] && this.turn === 0 && this.ply === 0) this.turn = 1;
        if (m.ply > this.ply) { this.ply = m.ply; this.turn = m.sunk ? 0 : turnOfPly(m.ply); }
        if (m.sunk && !this.gameOver && (m.next === 1 || m.next === 2)) { this.gameOver = true; this.winner = m.next; }
        break;
      case Msg.SHOT:
        if (this.role === opponentFleetOf(m.player)) {
          const lr = this.lastResult;
          const resendOver = () => {
            if (this.gameOver) this.send({ type: Msg.GAMEOVER, player: this.winner, next: this.winner });
          };
          if (lr && lr.player === m.player && lr.x === m.x && lr.y === m.y) {
            this.send(lr); // duplikat (retry): svar med samme RESULT, ikke "bom"
            resendOver();
            break;
          }
          const turnNow = this.gameOver ? 0 : turnOfPly(this.ply);
          const inb = m.x >= 0 && m.x < GRID_N && m.y >= 0 && m.y < GRID_N;
          if (inb && this.board.shot[m.y][m.x]) {
            // allerede skutt (angriper ga opp etter tapte RESULT): svar med sannheten, ikke "bom"
            const idx = this.board.owner[m.y][m.x];
            const sunkNow = idx >= 0 && this.board.ships[idx].sunk;
            this.send({
              type: Msg.RESULT, player: m.player, x: m.x, y: m.y, hit: idx >= 0 ? 1 : 0,
              sunk: sunkNow ? 1 : 0, ship: sunkNow ? idx : NO_SHIP,
              cells: sunkNow ? this.board.ships[idx].cells : [], next: turnNow, ply: this.ply,
            });
            resendOver();
            break;
          }
          if (this.gameOver) {
            // spillet er over: nye skudd teller ikke, men skytteren får vite det (GAMEOVER kan ha gått tapt)
            this.send({ type: Msg.RESULT, player: m.player, x: m.x, y: m.y, hit: 0, sunk: 0, ship: NO_SHIP, next: turnNow, ply: this.ply });
            resendOver();
            break;
          }
          const r = this.board.shoot(m.x, m.y);
          if (r.ok && r.sunk) this.banner = `Senket: ${SHIPS[r.ship].name}!`;
          else if (r.ok && r.hit) this.banner = `Treff på ${coordName(m.x, m.y)}!`;
          // RESULT sendes ALLTID — også ved ugyldig skudd (hit=0), ellers blir
          // angrepslaget stående i waitingShot. Ugyldig skudd endrer ikke turen.
          const over = r.ok && this.board.allSunk();
          const cells = r.ok && r.sunk ? this.board.ships[r.ship].cells : [];
          // ply fra skytteren er autoritativ (fleet kan ha mistet forrige RESULT)
          if (r.ok) this.ply = Math.max(this.ply, m.ply) + 1;
          // siste skudd: turen blir hos skytteren, så motstanderen ikke kan skyte før GAMEOVER har kommet frem
          const next = over ? 0 : turnOfPly(this.ply);
          const res = {
            type: Msg.RESULT, player: m.player, x: m.x, y: m.y,
            hit: r.ok && r.hit ? 1 : 0, sunk: r.ok && r.sunk ? 1 : 0, ship: r.ship,
            cells, next, ply: this.ply,
          };
          this.lastResult = r.ok ? res : null;
          this.turn = next; // avsender mottar ikke egen kringkasting
          this.send(res);
          if (over) {
            // Avsender mottar ikke egen kringkasting — sett lokal game-over selv.
            this.gameOver = true;
            this.winner = m.player;
            this.send({ type: Msg.GAMEOVER, player: m.player, next: m.player });
          }
        }
        break;
      case Msg.RESULT:
        if (isAttack(this.role) && playerOf(this.role) === m.player) {
          const inb = m.x >= 0 && m.x < GRID_N && m.y >= 0 && m.y < GRID_N;
          const fresh = inb && !this.board.shot[m.y][m.x];
          if (inb) {
            this.board.shot[m.y][m.x] = 1;
            if (m.hit) this.board.owner[m.y][m.x] = 1; // treff-markering
          }
          if (fresh) { this.stats.shots++; if (m.hit) this.stats.hits++; }
          if (inb && m.hit) {
            if (m.sunk && m.ship < SHIPS.length) {
              for (const c of m.cells) this.sunkCells.add(c.x + "," + c.y);
              this.sunkShips.add(m.ship);
              this.banner = `Du senket ${SHIPS[m.ship].name}!`;
            } else {
              this.banner = `Treff på ${coordName(m.x, m.y)}!`;
            }
          } else if (inb) {
            this.banner = `Bom på ${coordName(m.x, m.y)}`;
          }
          this.pendX = this.pendY = -1;
          this.waitingShot = false;
        }
        if (m.ply >= this.ply) { this.ply = m.ply; this.turn = m.next === 0 ? 0 : turnOfPly(m.ply); }
        break;
      case Msg.GAMEOVER:
        if (m.next !== 1 && m.next !== 2) return; // korrupt vinner: ignorer (ellers "Spiller 0 vinner")
        this.gameOver = true;
        this.winner = m.next;
        break;
      case Msg.RESET:
        break; // nullstilling skjedde i runde-sjekken over
    }
    this.hooks.onUpdate?.(this, m);
  }

  // Kalles jevnlig (app: hvert 250 ms). Retry av SHOT + periodisk SYNC fra fleet.
  tick(now) {
    if (this.resetRepeats > 0 && now - this.resetSentAt >= 250) {
      this.resetRepeats--;
      this.resetSentAt = now;
      this.send({ type: Msg.RESET, player: playerOf(this.role) });
    }
    if (isAttack(this.role)) {
      if (this.waitingShot && now - this.shotSentAt >= SHOT_RETRY_MS) {
        if (++this.shotTries > SHOT_MAX_TRIES) {
          this.waitingShot = false;
          this.pendX = this.pendY = -1;
          this.banner = "Ingen svar — prøv igjen";
        } else {
          this.shotSentAt = now;
          this.send({ type: Msg.SHOT, player: playerOf(this.role), x: this.pendX, y: this.pendY });
        }
        this.hooks.onUpdate?.(this);
      }
    } else if (this.fleetReady && now - this.lastSyncAt >= SYNC_EVERY_MS) {
      this.lastSyncAt = now;
      this.send({
        type: Msg.SYNC, player: playerOf(this.role), hit: 1, sunk: this.gameOver ? 1 : 0,
        next: this.gameOver ? this.winner : turnOfPly(this.ply),
      });
    }
  }


  // ---- Plassering (kun flåte) ----
  selectShip(i) {
    if (isAttack(this.role) || this.fleetReady) return;
    if (i >= 0 && i < SHIPS.length && !this.board.ships[i].placed) {
      this.selectedShip = i;
      this.hooks.onUpdate?.(this);
    }
  }
  rotate() {
    this.rot = (this.rot + 1) % 4;
    this.hooks.onUpdate?.(this);
  }
  placeAt(x, y) {
    return this.tryPlace(x, y, this.rot);
  }
  // Plasser valgt skip med eksplisitt rotasjon (brukes av drag & drop)
  tryPlace(x, y, rot) {
    if (isAttack(this.role) || this.fleetReady) return false;
    if (!this.board.placeShip(this.selectedShip, x, y, rot)) return false;
    this.rot = rot & 3;
    this.heldShip = -1;
    // gå til neste ikke-plasserte skip
    const next = this.board.ships.findIndex((s) => !s.placed);
    this.selectedShip = next === -1 ? this.selectedShip : next;
    this.hooks.onUpdate?.(this);
    return true;
  }
  // Ghost-preview for gjeldende valgte skip
  preview(x, y, rot) {
    if (isAttack(this.role) || this.fleetReady) return null;
    return this.board.previewCells(this.selectedShip, x, y, rot);
  }

  // Plukk opp et plassert skip ved å trykke på det (for å justere det)
  pickupAt(x, y) {
    if (isAttack(this.role) || this.fleetReady) return -1;
    const idx = this.board.owner[y][x];
    if (idx < 0) return -1;
    const rot = this.board.ships[idx].rot;
    this.board.removeShip(idx);
    this.selectedShip = idx;
    this.rot = rot;
    this.heldShip = idx;
    this.hooks.onUpdate?.(this);
    return idx;
  }
  placeAuto(rand = Math.random) {
    this.board.placeRandom(rand);
    this.heldShip = -1;
    const next = this.board.ships.findIndex((s) => !s.placed);
    if (next !== -1) this.selectedShip = next;
    this.hooks.onUpdate?.(this);
  }
  clearPlacement() {
    this.board.clear();
    this.selectedShip = 0;
    this.heldShip = -1;
    this.hooks.onUpdate?.(this);
  }
  allShipsPlaced() { return this.board.ships.every((s) => s.placed); }
  confirmFleet() {
    if (!this.allShipsPlaced() || this.heldShip >= 0 || this.fleetReady) return;
    this.fleetReady = true;
    this.banner = "";
    this.placed[playerOf(this.role)] = true;
    if (this.placed[1] && this.placed[2] && this.turn === 0 && this.ply === 0) this.turn = 1;
    this.send({ type: Msg.PLACED, player: playerOf(this.role) });
    this.hooks.onUpdate?.(this);
  }

  // ---- Skyting (kun angrep) ----
  canShoot() {
    return !this.gameOver && isAttack(this.role) &&
      this.placed[1] && this.placed[2] &&
      this.turn === playerOf(this.role) && !this.waitingShot;
  }
  shootAt(x, y, now = Date.now()) {
    if (!this.canShoot() || this.board.shot[y][x]) return false;
    // Sett flagg FØR sending: bussen kan levere RESULT synkront tilbake.
    this.waitingShot = true;
    this.pendX = x; this.pendY = y;
    this.shotSentAt = now; this.shotTries = 0;
    this.banner = `Skyter ${coordName(x, y)}...`;
    this.send({ type: Msg.SHOT, player: playerOf(this.role), x, y });
    this.hooks.onUpdate?.(this);
    return true;
  }

  sendReset(now = Date.now()) {
    this.reset();
    this.round = (this.round + 1) & 255;
    this.resetRepeats = 3; this.resetSentAt = now; // RESET sendes flere ganger (broadcast uten ack)
    this.send({ type: Msg.RESET, player: playerOf(this.role) });
    this.hooks.onUpdate?.(this);
  }
  reset() {
    this.board.clear();
    this.placed = { 1: false, 2: false };
    this.turn = 0;
    this.ply = 0;
    this.lastResult = null;
    this.stats = { shots: 0, hits: 0 };
    this.waitingShot = false;
    this.gameOver = false;
    this.winner = 0;
    this.fleetReady = false;
    this.pendX = this.pendY = -1;
    this.selectedShip = 0;
    this.rot = 0;
    this.heldShip = -1;
    this.sunkCells = new Set(); this.sunkShips = new Set();
    this.banner = "";
    this.hooks.onUpdate?.(this);
  }

  statusText() {
    if (this.gameOver) return "SPILLET ER OVER";
    const bothPlaced = this.placed[1] && this.placed[2];
    if (!isAttack(this.role)) {
      if (!this.fleetReady) {
        if (this.allShipsPlaced()) return "Alle skip ute — trykk KLAR";
        if (this.heldShip >= 0)
          return `Plukket opp ${SHIPS[this.heldShip].name} — trykk/dra for å legge ned`;
        const s = SHIPS[this.selectedShip];
        return `Plasser ${s.name} (${s.len}) ${ROT_ARROW[this.rot]}`;
      }
      if (!bothPlaced) return "Venter på motstander...";
      return this.turn === playerOf(this.role) ? "Du skyter — se angrepsskjermen" : "Under ild — forsvar flåten!";
    }
    if (!bothPlaced) return "Venter på motstander...";
    if (this.waitingShot) return "Venter på svar...";
    if (this.turn === playerOf(this.role)) return "DIN TUR — SKYT!";
    return "Motstander sin tur";
  }
}

if (typeof module !== "undefined") {
  module.exports = {
    GRID_N, SHIPS, SHIP_CELLS, NO_SHIP, ROT_ARROW, coordName,
    Role, Msg, MSG_NAME, isAttack, playerOf, opponentFleetOf,
    Board, Bus, Screen,
  };
}




