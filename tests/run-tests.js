// Konsolidert test-suite for cyd-battleships. Kjøres med: node tests/run-tests.js
// Tester ren spill-logikk + protokoll (prototype/game.js), som speiler firmware.
const path = require("path");
const G = require(path.join(__dirname, "..", "prototype", "game.js"));
const { Role, Msg, Bus, Screen, Board, SHIPS, SHIP_CELLS, NO_SHIP, coordName, GRID_N } = G;

let passed = 0;
// Deterministisk PRNG (Math.imul unngår presisjonstap som gir korte sykluser i enkel LCG)
function mulberry32(a) {
  return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function ok(name) { passed++; console.log("  OK:", name); }
function eq(a, b, msg) { if (a !== b) throw new Error(`${msg}: forventet ${b}, fikk ${a}`); }
function falsy(fn, msg) { if (fn()) throw new Error(msg); } // sjekker at uttrykk er false

// ---------- 1. Koordinater ----------
eq(coordName(0, 0), "A1", "coord A1");
eq(coordName(1, 6), "B7", "coord B7");
eq(coordName(9, 9), "J10", "coord J10");
eq(coordName(4, 9), "E10", "coord E10");
ok("koordinater A-J/1-10");

// ---------- 2. Plasseringsregler (offisielle) ----------
{
  const b = new Board();
  if (!b.placeShip(0, 0, 0, 0)) throw new Error("Carrier (0,0) skal gå");
  falsy(() => b.placeShip(1, 3, 0, 0), "overlapp skal avvises");
  falsy(() => b.placeShip(1, 8, 0, 0), "utenfor høyre kant skal avvises");
  falsy(() => b.placeShip(1, 2, 2, 3), "utenfor topp skal avvises");
  falsy(() => b.placeShip(0, 0, 5, 0), "allerede plassert skip skal avvises");
  if (!b.placeShip(1, 5, 0, 1)) throw new Error("touching er LOV");
  if (!b.placeShip(2, 6, 0, 0)) throw new Error("Cruiser (6,0) skal gå");
  falsy(() => b.placeShip(3, 7, 0, 0), "overlapp med Cruiser skal avvises");
  if (!b.placeShip(3, 9, 5, 2)) throw new Error("rot2 skal gå");
  eq(b.owner[5][7], 3, "rot2 celle (7,5)");
  b.placeShip(4, 0, 9, 4); // rot maskeres til 0
  ok("plasseringsregler (overlapp/bounds avvises, touching lov, 4-vegs rot)");
}

// ---------- 3. Per-skip senket ----------
{
  const b = new Board();
  b.placeShip(4, 0, 0, 0);
  b.placeShip(0, 0, 3, 0);
  let r = b.shoot(0, 0);
  if (!r.ok || !r.hit || r.sunk) throw new Error("første treff skal ikke senke");
  r = b.shoot(1, 0);
  if (!r.ok || !r.hit || !r.sunk || r.ship !== 4) throw new Error("destroyer skal senkes, ship=4");
  if (!b.ships[4].sunk || b.ships[0].sunk) throw new Error("kun destroyer senket");
  if (b.allSunk()) throw new Error("allSunk skal være false");
  r = b.shoot(5, 5);
  if (!r.ok || r.hit) throw new Error("bom skal rapporteres");
  falsy(() => b.shoot(0, 0).ok, "dobbelt skudd skal avvises");
  ok("per-skip senket + bom + dobbelt skudd");
}

// ---------- 4. Plukk opp / juster ----------
{
  const b = new Board();
  b.placeShip(0, 2, 2, 0);
  if (!b.removeShip(0)) throw new Error("removeShip skal lykkes");
  if (b.ships[0].placed) throw new Error("placed skal være false");
  for (let x = 0; x < GRID_N; x++) eq(b.owner[2][x], -1, "owner cleared");
  falsy(() => b.removeShip(0), "removeShip på ikke-plassert skal feile");

  const bus = new Bus();
  const f = new Screen(Role.P1_FLEET, bus);
  bus.register(f);
  f.tryPlace(0, 0, 0);
  eq(f.pickupAt(2, 0), 0, "pickupAt på skip");
  if (f.board.ships[0].placed) throw new Error("skip fjernet fra brettet");
  eq(f.heldShip, 0, "heldShip satt");
  f.confirmFleet();
  if (f.fleetReady) throw new Error("KLAR låst mens i hånden");
  if (!f.tryPlace(5, 5, 1)) throw new Error("legg ned på nytt sted");
  eq(f.board.ships[0].rot, 1, "ny rotasjon");
  eq(f.heldShip, -1, "heldShip tømt");
  eq(f.pickupAt(9, 9), -1, "pickup på vann gir -1");
  ok("plukk opp + justering");
}

// ---------- 5. Drag & drop (preview/tryPlace) ----------
{
  const b = new Board();
  if (!b.canPlace(0, 0, 0, 0)) throw new Error("canPlace true");
  b.placeShip(0, 0, 0, 0);
  if (b.canPlace(1, 3, 0, 0)) throw new Error("canPlace overlapp false");
  const pv = b.previewCells(1, 5, 5, 1);
  if (!pv || pv.length !== 4 || pv[3].y !== 8) throw new Error("previewCells nedover");
  if (b.previewCells(1, 5, 8, 1) !== null) throw new Error("preview utenfor = null");

  const bus = new Bus();
  const f = new Screen(Role.P1_FLEET, bus);
  bus.register(f);
  if (!f.tryPlace(2, 2, 1)) throw new Error("drag ned skal plassere");
  eq(f.board.ships[0].rot, 1, "rot fra drag");
  f.selectShip(1);
  if (!f.tryPlace(0, 8, 0)) throw new Error("drag høyre skal plassere");
  f.selectShip(2);
  if (f.tryPlace(8, 8, 0)) throw new Error("drop utenfor brettet avvises");
  if (f.board.ships[2].placed) throw new Error("ugyldig drop ikke placed");
  ok("drag & drop (retning->rotasjon, ghost-preview)");
}

// ---------- 6. QA: meldingsflyt ----------
{
  const bus = new Bus();
  const screens = [Role.P1_ATTACK, Role.P1_FLEET, Role.P2_ATTACK, Role.P2_FLEET].map(r => new Screen(r, bus));
  for (const s of screens) bus.register(s);
  const byRole = Object.fromEntries(screens.map(s => [s.role, s]));
  const f1 = byRole[Role.P1_FLEET], f2 = byRole[Role.P2_FLEET], a1 = byRole[Role.P1_ATTACK];
  f1.placeAuto(); f2.placeAuto();
  f1.confirmFleet(); f2.confirmFleet();
  eq(a1.turn, 1, "P1 starter");
  a1.shootAt(3, 3);
  if (a1.waitingShot) throw new Error("waitingShot tømmes ved RESULT");
  // ugyldig skudd (utenfor brettet) skal få RESULT hit=0 og ikke flytte turen
  a1.waitingShot = true;
  const before = bus.log.length;
  const turnBefore = byRole[Role.P2_FLEET].turn;
  bus.send({ type: Msg.SHOT, player: 1, x: -1, y: 5, round: 0 }, Role.P1_ATTACK);
  const res = bus.log.slice(before).filter(m => m.type === Msg.RESULT);
  if (res.length !== 1 || res[0].hit !== 0) throw new Error("ugyldig skudd gir RESULT hit=0");
  eq(res[0].next, turnBefore, "ugyldig skudd endrer ikke turen");
  a1.onMessage({ ...res[0] });
  if (a1.waitingShot) throw new Error("DEADLOCK: waitingShot fortsatt satt");
  // skudd på celle som allerede er skutt: svar med sannheten (treff forblir treff)
  const hitCell = f2.board.ships[0].cells[0];
  bus.send({ type: Msg.SHOT, player: 1, x: hitCell.x, y: hitCell.y, round: 0 }, Role.P1_ATTACK);
  bus.send({ type: Msg.SHOT, player: 1, x: 0, y: 0, round: 0 }, Role.P1_ATTACK);
  bus.send({ type: Msg.SHOT, player: 1, x: hitCell.x, y: hitCell.y, round: 0 }, Role.P1_ATTACK);
  const again = bus.log.filter(m => m.type === Msg.RESULT && m.x === hitCell.x && m.y === hitCell.y).pop();
  eq(again.hit, 1, "gjentatt skudd på treff gir fortsatt treff");
  ok("QA: ugyldig/dobbelt skudd låser ikke skytter, beholder turen og lyver ikke");
}
{
  // retry-duplikat av SISTE skudd gir samme RESULT (ikke falsk bom)
  const bus = new Bus();
  const f2 = new Screen(Role.P2_FLEET, bus);
  bus.register(f2);
  bus.register(new Screen(Role.P1_ATTACK, bus));
  f2.board.placeShip(4, 0, 0, 0);
  bus.send({ type: Msg.SHOT, player: 1, x: 0, y: 0 }, Role.P1_ATTACK);
  bus.send({ type: Msg.SHOT, player: 1, x: 0, y: 0 }, Role.P1_ATTACK);
  const rs = bus.log.filter(m => m.type === Msg.RESULT);
  eq(rs.length, 2, "to RESULT");
  eq(rs[1].hit, 1, "retry beholder treff");
  eq(rs[1].ply, rs[0].ply, "retry endrer ikke ply");
  ok("QA: SHOT-retry replayer samme RESULT");
}
{
  // ugyldige meldinger skal ikke krasje eller endre state
  const bus = new Bus();
  const a = new Screen(Role.P1_ATTACK, bus);
  for (const m of [
    { type: 99, player: 1 }, { type: Msg.PLACED, player: 0 }, { type: Msg.PLACED, player: 200 },
    { type: Msg.RESULT, player: 1, x: -1, y: 77, hit: 1, sunk: 1, ship: 255, cells: [], next: 2, ply: 1, round: 0 },
  ]) a.onMessage({ x: -1, y: -1, hit: 0, sunk: 0, ship: NO_SHIP, next: 0, cells: [], ply: 0, round: 0, ...m });
  eq(a.placed[1], false, "player 0/200 ignoreres");
  eq(a.board.shot.flat().reduce((s, v) => s + v, 0), 0, "OOB RESULT skriver ikke på brettet");
  eq(a.waitingShot, false, "waitingShot ok");
  ok("QA: ugyldige/korrupte meldinger ignoreres trygt");
}
{
  // Auto/Tøm etter plukk opp skal ikke etterlate heldShip
  const f = new Screen(Role.P1_FLEET, new Bus());
  f.placeAuto();
  f.pickupAt(f.board.ships[0].cells[0].x, f.board.ships[0].cells[0].y);
  f.placeAuto();
  eq(f.heldShip, -1, "heldShip nullstilt av Auto");
  f.pickupAt(f.board.ships[2].cells[0].x, f.board.ships[2].cells[0].y);
  f.clearPlacement();
  eq(f.heldShip, -1, "heldShip nullstilt av Tøm");
  ok("QA: heldShip nullstilles av Auto/Tøm");
}
{
  const bus = new Bus();
  const screens = [Role.P1_ATTACK, Role.P1_FLEET, Role.P2_ATTACK, Role.P2_FLEET].map(r => new Screen(r, bus));
  for (const s of screens) bus.register(s);
  const byRole = Object.fromEntries(screens.map(s => [s.role, s]));
  const f1 = byRole[Role.P1_FLEET], f2 = byRole[Role.P2_FLEET], a1 = byRole[Role.P1_ATTACK];
  f1.placeAuto(); f2.placeAuto();
  f1.confirmFleet(); f2.confirmFleet();
  eq(f1.turn, 1, "avsender-fleet setter egen turn");
  a1.shootAt(9, 9);
  eq(f1.turn, 2, "turn følger med på forsvarsskjermen");
  eq(byRole[Role.P2_ATTACK].turn, 2, "andre angrepslag får turn");
  ok("QA: turn synkroniseres på alle 4 skjermer");
}
{
  const bus = new Bus();
  const f2 = new Screen(Role.P2_FLEET, bus);
  bus.register(f2);
  bus.register(new Screen(Role.P1_ATTACK, bus));
  f2.board.placeShip(4, 0, 0, 0);
  bus.send({ type: Msg.SHOT, player: 1, x: 0, y: 0 }, Role.P1_ATTACK);
  if (!/Treff på A1/.test(f2.banner)) throw new Error("flåte-banner treff: " + f2.banner);
  bus.send({ type: Msg.SHOT, player: 1, x: 1, y: 0 }, Role.P1_ATTACK);
  if (!/Senket: Destroyer/.test(f2.banner)) throw new Error("flåte-banner senket: " + f2.banner);
  ok("QA: bannere ved treff/senket");
}

// ---------- 7. Full-spill simuleringer (flere seeds) ----------
for (let game = 0; game < 20; game++) {
  const bus = new Bus();
  const screens = [Role.P1_ATTACK, Role.P1_FLEET, Role.P2_ATTACK, Role.P2_FLEET].map(r => new Screen(r, bus));
  for (const s of screens) bus.register(s);
  const byRole = Object.fromEntries(screens.map(s => [s.role, s]));
  let seed = 1000 + game * 77;
  const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  byRole[Role.P1_FLEET].placeAuto();
  byRole[Role.P2_FLEET].placeAuto();
  byRole[Role.P1_FLEET].confirmFleet();
  byRole[Role.P2_FLEET].confirmFleet();
  let shots = 0;
  while (!byRole[Role.P1_ATTACK].gameOver && shots < 200) {
    const p = byRole[Role.P1_ATTACK].turn;
    const atk = p === 1 ? byRole[Role.P1_ATTACK] : byRole[Role.P2_ATTACK];
    if (!atk.canShoot()) throw new Error(`game ${game}: STUCK ved skudd ${shots}`);
    let x, y, t = 0;
    do { x = Math.floor(rand() * GRID_N); y = Math.floor(rand() * GRID_N); } while (atk.board.shot[y][x] && ++t < 500);
    atk.shootAt(x, y);
    shots++;
  }
  if (!screens.every(s => s.gameOver)) throw new Error(`game ${game}: ikke alle gameOver`);
  const w = byRole[Role.P1_ATTACK].winner;
  const loser = byRole[w === 1 ? Role.P2_FLEET : Role.P1_FLEET];
  const loserSunk = bus.log.filter(m => m.type === Msg.RESULT && m.sunk && m.player === w).length;
  eq(loserSunk, 5, `game ${game}: 5 senket hos taper`);
  for (const m of bus.log) if (m.type === Msg.RESULT && m.sunk) eq(m.cells.length, SHIPS[m.ship].len, "senket-celler");
  if (!loser.board.allSunk()) throw new Error(`game ${game}: taper allSunk`);
  if (!screens.every(s => s.winner === w)) throw new Error(`game ${game}: vinner-konsistens`);
  const atkW = byRole[w === 1 ? Role.P1_ATTACK : Role.P2_ATTACK];
  eq(atkW.sunkCells.size, SHIP_CELLS, "17 senkede celler hos vinner");
  byRole[Role.P1_ATTACK].sendReset();
  if (!screens.every(s => !s.gameOver && s.turn === 0 && s.board.ships.every(x => x.hits === 0)))
    throw new Error(`game ${game}: reset feil`);
}
ok("20 full-spill simuleringer (tur-synk, senket, gameOver, reset)");

// ---------- 8. Full-spill med 30 % pakketap (retry + SYNC + runde-heling) ----------
for (let game = 0; game < 15; game++) {
  let seed = 4242 + game * 31;
  const rand = mulberry32(seed);
  const bus = new Bus(rand);
  bus.loss = 0.3;
  const screens = [Role.P1_ATTACK, Role.P1_FLEET, Role.P2_ATTACK, Role.P2_FLEET].map(r => new Screen(r, bus));
  for (const s of screens) bus.register(s);
  const byRole = Object.fromEntries(screens.map(s => [s.role, s]));
  byRole[Role.P1_FLEET].placeAuto(rand); byRole[Role.P2_FLEET].placeAuto(rand);
  byRole[Role.P1_FLEET].confirmFleet(); byRole[Role.P2_FLEET].confirmFleet();
  let now = 1000, steps = 0;
  while (!screens.every(s => s.gameOver) && steps++ < 20000) {
    now += 100;
    for (const s of screens) s.tick(now);
    for (const atk of [byRole[Role.P1_ATTACK], byRole[Role.P2_ATTACK]]) {
      if (!atk.canShoot()) continue;
      let x, y;
      do { x = Math.floor(rand() * GRID_N); y = Math.floor(rand() * GRID_N); } while (atk.board.shot[y][x]);
      atk.shootAt(x, y, now);
    }
  }
  if (!screens.every(s => s.gameOver)) throw new Error(`lossy game ${game}: ikke ferdig etter ${steps} steg`);
  const w = byRole[Role.P1_ATTACK].winner;
  if (!screens.every(s => s.winner === w)) throw new Error(`lossy game ${game}: vinner-konsistens`);
  // Reset med tap: ny runde skal spre seg via runde-nummer selv om RESET mistes
  byRole[Role.P1_ATTACK].sendReset(now);
  for (let i = 0; i < 6; i++) { now += 250; for (const s of screens) s.tick(now); }
  bus.loss = 0;
  byRole[Role.P1_FLEET].placeAuto(); byRole[Role.P2_FLEET].placeAuto();
  byRole[Role.P1_FLEET].confirmFleet(); byRole[Role.P2_FLEET].confirmFleet();
  if (screens.some(s => s.gameOver || s.round !== byRole[Role.P1_ATTACK].round))
    throw new Error(`lossy game ${game}: runde ikke synkronisert etter reset`);
}
ok("15 full-spill med 30 % pakketap (retry, SYNC, runde-heling)");

// ---------- 8. Runde-håndtering (wrap 255->0, gammel runde kastes) ----------
{
  const bus = new Bus();
  const screens = [Role.P1_ATTACK, Role.P1_FLEET, Role.P2_ATTACK, Role.P2_FLEET].map(r => new Screen(r, bus));
  for (const s of screens) bus.register(s);
  for (const s of screens) s.round = 255;
  screens[0].sendReset();
  for (const s of screens) {
    eq(s.round, 0, "round skal wrappe 255->0");
    if (s.gameOver || s.fleetReady || s.turn !== 0) throw new Error("reset ved wrap");
  }
  const a = screens[0];
  a.round = 5;
  bus.send({ type: Msg.SHOT, player: 1, x: 4, y: 4, round: 0, ply: 0 }, Role.P1_ATTACK);
  eq(a.round, 5, "gammel runde skal ikke endre round");
  ok("runde-wrap 255->0 og gammel-runde-kast");
}

// ---------- 9. GAMEOVER med ugyldig vinner ignoreres ----------
{
  const a = new Screen(Role.P1_ATTACK, new Bus());
  const base = { x: -1, y: -1, hit: 0, sunk: 0, ship: NO_SHIP, cells: [], ply: 0, round: 0 };
  a.onMessage({ ...base, type: Msg.GAMEOVER, player: 1, next: 0 });
  a.onMessage({ ...base, type: Msg.GAMEOVER, player: 2, next: 7 });
  eq(a.gameOver, false, "GAMEOVER med next=0/7 ignoreres");
  a.onMessage({ ...base, type: Msg.GAMEOVER, player: 2, next: 2 });
  eq(a.winner, 2, "gyldig GAMEOVER godtas");
  ok("QA: GAMEOVER med ugyldig vinner ignoreres");
}

// ---------- 10. Datamaskin-motstander (prototype/ai.js) ----------
{
  const AI = require(path.join(__dirname, "..", "prototype", "ai.js"));
  const avg = {};
  for (const lvl of Object.keys(AI.AI_LEVELS)) {
    const rand = mulberry32(7);
    let tot = 0;
    const N = 40;
    for (let g = 0; g < N; g++) {
      const target = new Board(); target.placeRandom(rand);
      // angrepslagets syn: kun egne skudd/treff + senkede skip (samme som Screen)
      const view = { board: new Board(), sunkCells: new Set(), sunkShips: new Set() };
      let n = 0;
      while (!target.allSunk()) {
        const t = AI.aiPickShot(view, lvl, rand);
        if (!t || view.board.shot[t.y][t.x]) throw new Error(`AI ${lvl}: ugyldig/dobbelt skudd`);
        const r = target.shoot(t.x, t.y);
        n++;
        view.board.shot[t.y][t.x] = 1;
        if (r.hit) view.board.owner[t.y][t.x] = 1;
        if (r.sunk) { view.sunkShips.add(r.ship); for (const c of target.ships[r.ship].cells) view.sunkCells.add(c.x + "," + c.y); }
        if (n > 100) throw new Error(`AI ${lvl}: over 100 skudd`);
      }
      tot += n;
    }
    avg[lvl] = tot / N;
  }
  if (!(avg.hard < avg.normal && avg.normal < avg.easy)) throw new Error("AI-nivåer ikke rangert: " + JSON.stringify(avg));
  if (avg.hard > 52) throw new Error("hard AI for svak: " + avg.hard);
  // AI som spiller hele spill via protokollen (begge sider), inkl. pakketap
  for (let game = 0; game < 5; game++) {
    const rand = mulberry32(900 + game);
    const bus = new Bus(rand); bus.loss = 0.2;
    const screens = [Role.P1_ATTACK, Role.P1_FLEET, Role.P2_ATTACK, Role.P2_FLEET].map(r => new Screen(r, bus));
    for (const s of screens) bus.register(s);
    const by = Object.fromEntries(screens.map(s => [s.role, s]));
    by[Role.P1_FLEET].placeAuto(rand); by[Role.P2_FLEET].placeAuto(rand);
    by[Role.P1_FLEET].confirmFleet(); by[Role.P2_FLEET].confirmFleet();
    let now = 0, steps = 0;
    while (!screens.every(s => s.gameOver) && steps++ < 20000) {
      now += 100;
      for (const s of screens) s.tick(now);
      for (const [r, lvl] of [[Role.P1_ATTACK, "hard"], [Role.P2_ATTACK, "easy"]]) {
        const a = by[r];
        if (a.canShoot()) { const t = AI.aiPickShot(a, lvl, rand); if (t) a.shootAt(t.x, t.y, now); }
      }
    }
    if (!screens.every(s => s.gameOver)) throw new Error(`AI-spill ${game}: ikke ferdig`);
  }
  ok(`AI: gyldige skudd, nivåer rangert (lett ${avg.easy.toFixed(0)} / normal ${avg.normal.toFixed(0)} / vanskelig ${avg.hard.toFixed(0)} skudd), hele spill via protokoll`);
}

console.log(`\nALLE TESTER BESTÅTT (${passed} grupper)`);

