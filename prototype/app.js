// DOM-laget: tegner 4 simulerte CYD-skjermer (320x240) og kobler dem til game.js.

const CELL = 22, GRID_X = 14, GRID_Y = 16; // rutenettet fyller skjermhøyden; sidepanel x=240..317

const ROLE_LABEL = {
  [Role.P1_ATTACK]: "⚔ P1 · ANGREP", [Role.P1_FLEET]: "🛡 P1 · FORSVAR",
  [Role.P2_ATTACK]: "⚔ P2 · ANGREP", [Role.P2_FLEET]: "🛡 P2 · FORSVAR",
};

const bus = new Bus();
const screens = {};
const app = document.getElementById("app");

// To spiller-kolonner: P1 til venstre, P2 til høyre; angrep øverst, forsvar nederst
const columns = {};
for (const p of [1, 2]) {
  const col = document.createElement("div");
  col.className = "player-col";
  col.innerHTML = `<h3>SPILLER ${p}</h3>`;
  app.appendChild(col);
  columns[p] = col;
}

// ---- Rakettflyging: kun visuell/lyd-forsinkelse. Logikk og protokoll er uendret (RESULT sendes umiddelbart);
// skjermene "skjuler" resultatet til raketten treffer, slik at alle fire skjermer avslører treffet samtidig.
const SINK_MS = 2400;
let flight = null;            // { key, player, x, y, t0, end, ply, result }
let lastFinished = null;
const doneFlights = new Set();
let holdUntil = 0;            // game over-overlay venter til flyging/synking er ferdig
const sunkMap = { 1: {}, 2: {} }; // skytter -> skipId -> celler (angrepsskjermen lærer cellene først ved senking)

const flightActive = () => !!flight && Date.now() < flight.end;
const flightTime = (ply) => 1000 + ((ply * 37) % 5) * 100; // 1,0–1,4 s, lik på alle enheter
const affected = (s) => flightActive() &&
  (isAttack(s.role) ? playerOf(s.role) === flight.player : playerOf(s.role) !== flight.player);
const maskedHere = (s, x, y) => affected(s) && x === flight.x && y === flight.y;
const canFire = (s) => s.canShoot() && !flightActive();
const flightShotNew = (s) => affected(s) && s.board.shot[flight.y][flight.x];

function shipHits(s, i) {
  let h = s.board.ships[i].hits;
  if (!isAttack(s.role) && flightShotNew(s) && s.board.owner[flight.y][flight.x] === i) h--;
  return h;
}
function shipSunk(s, i) {
  if (isAttack(s.role)) return s.sunkShips.has(i) && !(affected(s) && flight.result?.sunk && flight.result.ship === i);
  return s.board.ships[i].sunk && !(flightShotNew(s) && s.board.owner[flight.y][flight.x] === i);
}
function isSunkCell(s, key) {
  if (!s.sunkCells.has(key)) return false;
  return !(affected(s) && flight.result?.sunk && flight.result.cells.some((c) => c.x + "," + c.y === key));
}

function spawnFx(s, cls, x, y, delay = 0, life = 800) {
  const e = document.createElement("div");
  e.className = "fx " + cls;
  e.style.left = (GRID_X + x * CELL + CELL / 2) + "px";
  e.style.top = (GRID_Y + y * CELL + CELL / 2) + "px";
  const show = () => {
    s.el.querySelector(".fxlayer").appendChild(e);
    setTimeout(() => e.remove(), life + 50);
  };
  if (delay > 0) setTimeout(show, delay); else show();
  return e;
}

function spawnRocket(s, x, y, T, ply) {
  const cx = GRID_X + x * CELL + CELL / 2, cy = GRID_Y + y * CELL + CELL / 2;
  const dx = ((ply * 53) % 7 - 3) * 14, dy = -(cy + 30);
  const e = spawnFx(s, "rocket", x, y, 0, T);
  e.style.setProperty("--dx", dx + "px");
  e.style.setProperty("--dy", dy + "px");
  e.style.setProperty("--rot", Math.atan2(dx, -dy) + "rad");
  e.style.animationDuration = T + "ms";
  e.innerHTML = '<i class="rt"></i><i class="rb"></i>';
}

function startFlight(m) {
  const key = `${m.round}:${m.ply}:${m.x},${m.y}`;
  if (doneFlights.has(key) || flight?.key === key) return; // SHOT-retry starter ikke ny flyging
  const T = flightTime(m.ply), t0 = Date.now();
  const f = flight = { key, player: m.player, x: m.x, y: m.y, t0, end: t0 + T, ply: m.ply, result: null };
  holdUntil = Math.max(holdUntil, f.end);
  for (const r of [m.player === 1 ? Role.P1_ATTACK : Role.P2_ATTACK, m.player === 1 ? Role.P2_FLEET : Role.P1_FLEET]) {
    if (screens[r]?.el) spawnRocket(screens[r], m.x, m.y, T, m.ply);
  }
  sfxLaunch(T);
  setTimeout(() => finishFlight(f), T);
  for (const s of Object.values(screens)) if (s.el) render(s);
}

function finishFlight(f) {
  if (flight !== f) return;
  flight = null;
  doneFlights.add(f.key);
  lastFinished = f;
  if (f.result) impactEffects(f.result);
  for (const s of Object.values(screens)) render(s);
}

function onFlightMessage(m) {
  if (m.type === Msg.SHOT) startFlight(m);
  else if (m.type === Msg.RESULT) {
    if (flight && m.x === flight.x && m.y === flight.y && !flight.result) flight.result = m;
    else if (lastFinished && !lastFinished.result && m.x === lastFinished.x && m.y === lastFinished.y) {
      lastFinished.result = m; impactEffects(m); // RESULT kom etter flygetiden (pakketap)
    }
    if (m.sunk && m.ship < SHIPS.length) sunkMap[m.player][m.ship] = m.cells.map((c) => ({ ...c }));
  } else if (m.type === Msg.RESET) {
    flight = null; lastFinished = null; doneFlights.clear(); holdUntil = 0;
    sunkMap[1] = {}; sunkMap[2] = {};
  }
}

function cellClass(s, x, y) {
  const a = s.el?._aim;
  if (a) {
    if (x === a.x && y === a.y) return "cell " + (s.board.shot[y][x] ? cellBase(s, x, y).slice(5) + " " : "water ") + (a.ok ? "aim" : "aim-bad");
    if (x === a.x || y === a.y) return cellBase(s, x, y) + " aimline";
  }
  return cellBase(s, x, y);
}
function cellBase(s, x, y) {
  if (maskedHere(s, x, y)) return isAttack(s.role) ? "cell pending" : "cell water";
  if (x === s.pendX && y === s.pendY) return "cell pending";
  if (isSunkCell(s, x + "," + y)) return "cell sunk";
  if (s.board.shot[y][x]) return s.board.owner[y][x] >= 0 ? "cell hit" : "cell miss";
  return "cell water";
}

function buildScreen(role) {
  const s = new Screen(role, bus, { onUpdate: render });
  bus.register(s);
  screens[role] = s;

  const dev = document.createElement("div");
  dev.className = "device " + (isAttack(role) ? "attack" : "fleet");
  dev.innerHTML = `
    <div class="screen-label">${ROLE_LABEL[role]}</div>
<div class="viewport"><div class="scaler">
    <div class="screen">
      <div class="mode-badge">${isAttack(role) ? "ANGREP" : "FORSVAR"}</div>
      <div class="status"></div>
      <div class="labels"></div>
      <div class="grid"></div>
      <div class="ships"></div>
      <div class="marks"></div>
      <div class="fire"></div>
      <div class="ghosts"></div>
      <div class="fxlayer"></div>
      <div class="side"></div>
      <div class="flash"></div>
      <div class="overlay hidden"></div>
      <div class="gloss"></div>
    </div></div></div>`;
  // angrepsskjerm øverst, forsvarsskjerm nederst i spillerens kolonne
  const col = columns[playerOf(role)];
  if (isAttack(role)) col.insertBefore(dev, col.children[1] ?? null);
  else col.appendChild(dev);
  s.el = dev;

  // koordinatetiketter A-J / 1-10
  const labels = dev.querySelector(".labels");
  for (let x = 0; x < GRID_N; x++) {
    const l = document.createElement("div");
    l.className = "col-label";
    l.style.left = (GRID_X + x * CELL) + "px";
    l.textContent = String.fromCharCode(65 + x);
    labels.appendChild(l);
  }
  for (let y = 0; y < GRID_N; y++) {
    const l = document.createElement("div");
    l.className = "row-label";
    l.style.top = (GRID_Y + y * CELL) + "px";
    l.textContent = y + 1;
    labels.appendChild(l);
  }

  const grid = dev.querySelector(".grid");
  for (let y = 0; y < GRID_N; y++) {
    for (let x = 0; x < GRID_N; x++) {
      const c = document.createElement("div");
      c.dataset.x = x; c.dataset.y = y;
      // bølgeforskyvning slik at vannet "lever" i bølgemønster
      c.style.animationDelay = (((x * 3 + y * 7) % 10) * 0.35) + "s";
      grid.appendChild(c);
    }
  }

  // ---- Drag & drop ved plassering: dra fra startcelle i ønsket retning ----
  let drag = null; // { sx, sy, rot, moved }
  let aiming = false;
  const cellFromEvent = (e) => {
    const r = grid.getBoundingClientRect(); // skalert visning: del på faktisk celleavstand
    const x = Math.floor((e.clientX - r.left) / (r.width / GRID_N));
    const y = Math.floor((e.clientY - r.top) / (r.height / GRID_N));
    if (x < 0 || x >= GRID_N || y < 0 || y >= GRID_N) return null;
    return { x, y };
  };
  const inPlacement = () => !isAttack(role) && !s.fleetReady && !cpuRole(role);

  // ---- Sikt & skyt med stylus (angrep): ned = sikt, dra = juster, løft = skyt ----
  // Resistiv touch (XPT2046) gir unøyaktig første punkt, og har ingen hover — derfor skytes det
  // først ved løft, og du ser sikte-korset før du slipper. Slipp utenfor brettet = avbryt.
  const aimTo = (cell) => {
    const prev = s.el._aim;
    s.el._aim = cell ? { x: cell.x, y: cell.y, ok: !s.board.shot[cell.y][cell.x] } : null;
    if (prev?.x !== cell?.x || prev?.y !== cell?.y) render(s);
  };
  grid.addEventListener("pointerdown", (e) => {
    if (!isAttack(role) || cpuRole(role) || !canFire(s)) return;
    const cell = cellFromEvent(e);
    if (!cell) return;
    grid.setPointerCapture(e.pointerId);
    e.preventDefault();
    aiming = true;
    aimTo(cell);
  });
  grid.addEventListener("pointermove", (e) => {
    if (aiming) aimTo(cellFromEvent(e)); // utenfor brettet = intet mål
  });
  grid.addEventListener("pointerup", () => {
    if (!aiming) return;
    aiming = false;
    const a = s.el._aim;
    s.el._aim = null;
    if (a && a.ok && canFire(s)) s.shootAt(a.x, a.y);
    else render(s);
  });
  grid.addEventListener("pointercancel", () => { aiming = false; s.el._aim = null; render(s); });

  grid.addEventListener("pointerdown", (e) => {
    if (!inPlacement()) return;
    const cell = cellFromEvent(e);
    if (!cell) return;
    const ownerIdx = s.board.owner[cell.y][cell.x];
    if (ownerIdx >= 0) {
      // trykk på plassert skip: plukk det opp (setter også s.rot) og dra det direkte
      s.pickupAt(cell.x, cell.y);
      drag = { sx: cell.x, sy: cell.y, rot: s.rot, moved: false, pickup: true };
    } else {
      drag = { sx: cell.x, sy: cell.y, rot: s.rot, moved: false, pickup: false };
    }
    grid.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  grid.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const cell = cellFromEvent(e);
    if (!cell) return;
    const dx = cell.x - drag.sx, dy = cell.y - drag.sy;
    if (Math.max(Math.abs(dx), Math.abs(dy)) >= 1) {
      drag.moved = true;
      // dominerende drag-retning bestemmer rotasjon
      drag.rot = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 0 : 2) : (dy > 0 ? 1 : 3);
    }
    renderGhost(s, drag);
  });
  const endDrag = (e) => {
    if (!drag) return;
    clearGhost(s);
    if (!drag.moved) {
      if (!drag.pickup) s.placeAt(drag.sx, drag.sy);    // rent trykk på tom celle
      // ved rent trykk på skip: blir plukket opp (ligger i hånden)
    } else {
      s.tryPlace(drag.sx, drag.sy, drag.rot);           // drag & drop
    }
    drag = null;
  };
  grid.addEventListener("pointerup", endDrag);
  grid.addEventListener("pointercancel", () => { drag = null; clearGhost(s); });
  return s;
}

function renderGhost(s, drag) {
  const wrap = s.el.querySelector(".ghosts");
  wrap.innerHTML = "";
  const cells = s.preview(drag.sx, drag.sy, drag.rot);
  const len = SHIPS[s.selectedShip].len;
  for (let i = 0; i < len; i++) {
    const cx = drag.sx + [1, 0, -1, 0][drag.rot] * i;
    const cy = drag.sy + [0, 1, 0, -1][drag.rot] * i;
    if (cx < 0 || cx >= GRID_N || cy < 0 || cy >= GRID_N) continue;
    const g = document.createElement("div");
    const ok = cells !== null;
    g.className = "ghost" + (ok ? "" : " bad");
    g.style.left = (GRID_X + cx * CELL + 1) + "px";
    g.style.top = (GRID_Y + cy * CELL + 1) + "px";
    wrap.appendChild(g);
  }
}

function clearGhost(s) {
  s.el.querySelector(".ghosts").innerHTML = "";
}

// Dekk-detaljer per skip: tårn/brodekk som andel (0..1) av lengden fra hekk mot baug
const SHIP_FEATURES = [
  [["bridge", 0.7], ["turret", 0.25]],                       // Carrier
  [["turret", 0.2], ["turret", 0.42], ["bridge", 0.68]],     // Battleship
  [["turret", 0.25], ["bridge", 0.55], ["turret", 0.78]],    // Cruiser
  [["tower", 0.5]],                                          // Submarine
  [["bridge", 0.4], ["turret", 0.72]],                       // Destroyer
];

function startSink(s, i) {
  const dev = s.el;
  dev._sinkAt[i] = Date.now();
  holdUntil = Math.max(holdUntil, Date.now() + SINK_MS + 200);
  const cells = isAttack(s.role) ? (sunkMap[playerOf(s.role)][i] || []) : s.board.ships[i].cells;
  cells.forEach((c, k) => {
    spawnFx(s, "fx-boom big", c.x, c.y, k * 150, 750);
    spawnFx(s, "fx-bubble", c.x, c.y, 1500 + k * 120, 1100);
  });
  setTimeout(() => render(s), SINK_MS + 220);
}
const sinkActive = (dev, i) => dev._sinkAt?.[i] !== undefined && Date.now() - dev._sinkAt[i] < SINK_MS;

function trackSinks(s) {
  const dev = s.el;
  dev._sinkAt ??= {};
  const now = new Set();
  for (let i = 0; i < SHIPS.length; i++) if (shipSunk(s, i)) now.add(i);
  for (const i of now) if (dev._sunkSet && !dev._sunkSet.has(i)) startSink(s, i);
  for (const i of Object.keys(dev._sinkAt)) if (!now.has(+i)) delete dev._sinkAt[i];
  dev._sunkSet = now;
}

// Brann: flammer/røyk pr. celle. Intensitet (0..1) vokser med skade på skipet.
function wantedFire(s) {
  const dev = s.el, w = new Map();
  const add = (x, y, f, smolder = false) => w.set(x + "," + y, { x, y, f, smolder });
  if (isAttack(s.role)) {
    const sunkCells = new Set();
    for (let i = 0; i < SHIPS.length; i++) {
      if (!shipSunk(s, i)) continue;
      for (const c of sunkMap[playerOf(s.role)][i] || []) {
        sunkCells.add(c.x + "," + c.y);
        add(c.x, c.y, sinkActive(dev, i) ? 1 : 0.3, !sinkActive(dev, i));
      }
    }
    for (let y = 0; y < GRID_N; y++) for (let x = 0; x < GRID_N; x++) {
      if (s.board.shot[y][x] && s.board.owner[y][x] >= 0 && !maskedHere(s, x, y) && !sunkCells.has(x + "," + y)) add(x, y, 0.45);
    }
  } else {
    s.board.ships.forEach((ship, i) => {
      if (!ship.placed) return;
      const hits = shipHits(s, i), sunk = shipSunk(s, i), d = hits / ship.len;
      for (const c of ship.cells) {
        const shot = s.board.shot[c.y][c.x] && !maskedHere(s, c.x, c.y);
        if (sunk) add(c.x, c.y, sinkActive(dev, i) ? 1 : 0.3, !sinkActive(dev, i));
        else if (hits > 0 && shot) add(c.x, c.y, 0.4 + 0.6 * d);
        else if (hits > 0 && d >= 0.5) add(c.x, c.y, (d - 0.3) * 0.7); // brannen sprer seg
      }
    });
  }
  return w;
}

function renderFire(s) {
  const layer = s.el.querySelector(".fire");
  const have = s.el._fires ??= new Map();
  const want = wantedFire(s);
  for (const [k, v] of want) {
    let e = have.get(k);
    if (!e) {
      e = document.createElement("div");
      e.style.left = (GRID_X + v.x * CELL + CELL / 2) + "px";
      e.style.top = (GRID_Y + v.y * CELL + CELL / 2 + 4) + "px";
      e.style.setProperty("--d", "-" + ((v.x * 5 + v.y * 3) % 7) * 0.13 + "s");
      layer.appendChild(e);
      have.set(k, e);
    }
    e.className = "flame" + (v.smolder ? " smolder" : "");
    e.style.setProperty("--f", v.f);
  }
  for (const [k, e] of have) if (!want.has(k)) { e.remove(); have.delete(k); }
}

function renderShips(s) {
  const wrap = s.el.querySelector(".ships");
  wrap.innerHTML = "";
  if (isAttack(s.role)) return; // angrepslag kjenner ikke motstanderens skip
  s.board.ships.forEach((ship, idx) => {
    if (!ship.placed) return;
    let minX = 99, minY = 99;
    for (const c of ship.cells) { minX = Math.min(minX, c.x); minY = Math.min(minY, c.y); }
    const d = document.createElement("div");
    const sunk = shipSunk(s, idx), sinking = sunk && sinkActive(s.el, idx);
    const dmg = shipHits(s, idx) / ship.len;
    d.className = `ship ship-${idx} rot${ship.rot}` + (sinking ? " sinking" : sunk ? " sunk" : "") +
      (!sunk && dmg > 0 ? (dmg >= 0.75 ? " dmg3" : dmg >= 0.5 ? " dmg2" : " dmg1") : "");
    if (sinking) d.style.animationDelay = -(Date.now() - s.el._sinkAt[idx]) + "ms";
    d.style.left = (GRID_X + minX * CELL) + "px";
    d.style.top = (GRID_Y + minY * CELL) + "px";
    const L = ship.len * CELL, horiz = ship.rot % 2 === 0;
    if (horiz) d.style.width = L + "px"; else d.style.height = L + "px";
    for (const [kind, f] of SHIP_FEATURES[idx]) {
      const fromStern = (ship.rot === 0 || ship.rot === 1) ? f : 1 - f; // baug til høyre/ned for rot 0/1
      const p = fromStern * L;
      const e = document.createElement("i");
      e.className = "feat " + kind;
      e.style.left = (horiz ? p : CELL / 2) + "px";
      e.style.top = (horiz ? CELL / 2 : p) + "px";
      d.appendChild(e);
    }
    wrap.appendChild(d);
  });
}

// Nye merker (treff/bom) får animasjon; resten tegnes rolig
function renderMarks(s) {
  const wrap = s.el.querySelector(".marks");
  wrap.innerHTML = "";
  const seen = s.el._seenMarks ??= new Set();
  let total = 0;
  for (let y = 0; y < GRID_N; y++) {
    for (let x = 0; x < GRID_N; x++) {
      if (!s.board.shot[y][x] || maskedHere(s, x, y)) continue;
      total++;
      const key = x + "," + y;
      const fresh = !seen.has(key);
      seen.add(key);
      const hit = s.board.owner[y][x] >= 0;
      const m = document.createElement("div");
      m.className = "mark " + (hit ? "mark-hit" : "mark-miss") + (fresh ? " fresh" : "");
      m.style.left = (GRID_X + x * CELL + CELL / 2) + "px";
      m.style.top = (GRID_Y + y * CELL + CELL / 2) + "px";
      wrap.appendChild(m);
      if (fresh) spawnFx(s, hit ? "fx-boom" : "fx-ripple", x, y, 0, hit ? 650 : 850);
    }
  }
  if (total === 0) seen.clear();
}

const bannerKind = (t) => /senket/i.test(t) ? "b-sunk" : /treff/i.test(t) ? "b-hit" : /bom/i.test(t) ? "b-miss" : "b-info";

const RESET_CONFIRM_MS = 3000; // «Ny» må trykkes to ganger innen 3 s

function renderSide(s) {
  const side = s.el.querySelector(".side");
  side.innerHTML = "";
  const shownBanner = flightActive() ? "" : s.banner;
  if (shownBanner) {
    const b = document.createElement("div");
    b.className = "banner " + bannerKind(shownBanner) + (s.el._banner !== shownBanner ? " pop" : "");
    b.textContent = shownBanner;
    s.el._banner = shownBanner;
    side.appendChild(b);
  } else s.el._banner = "";
  const mkBtn = (label, cls, fn, disabled = false) => {
    const b = document.createElement("button");
    b.textContent = label;
    b.className = "btn " + cls;
    b.disabled = disabled;
    b.addEventListener("click", fn);
    side.appendChild(b);
    return b;
  };
  if (!isAttack(s.role) && !s.fleetReady) {
    // skipvalg
    SHIPS.forEach((def, i) => {
      const ship = s.board.ships[i];
      const b = mkBtn(`${ship.placed ? "✓ " : ""}${def.name} ${def.len}`,
        ship.placed ? "btn-done" : (i === s.selectedShip ? "btn-selected" : "btn-ship"),
        () => s.selectShip(i), ship.placed);
      b.classList.add("ship-opt");
    });
    mkBtn(ROT_ARROW[s.rot], "btn-blue", () => s.rotate());
    mkBtn("Auto", "btn-green", () => s.placeAuto());
    mkBtn("Tøm", "btn-grey", () => s.clearPlacement());
    mkBtn("KLAR", "btn-orange klar", () => s.confirmFleet(), !s.allShipsPlaced());
  } else {
    if (s.placed[1] && s.placed[2]) {
      // flåtestatus: angrep = motstanderens skip (senket/ikke), forsvar = egne skip
      const list = document.createElement("div");
      list.className = "fleetlist";
      SHIPS.forEach((def, i) => {
        const sunk = shipSunk(s, i);
        const row = document.createElement("div");
        row.className = "frow" + (sunk ? " sunk" : "");
        const hits = !isAttack(s.role) ? shipHits(s, i) : 0;
        row.innerHTML = `<span class="fname">${def.name}</span><span class="pips">` +
          Array.from({ length: def.len }, (_, k) => `<u class="${sunk || k < hits ? "x" : ""}"></u>`).join("") + `</span>`;
        list.appendChild(row);
      });
      side.appendChild(list);
    }
    if (isAttack(s.role) && s.placed[1] && s.placed[2]) {
      const st = document.createElement("div");
      st.className = "stats";
      const masked = flightShotNew(s) && isAttack(s.role);
      const shots = s.stats.shots - (masked ? 1 : 0), hitsN = s.stats.hits - (masked && flight.result?.hit ? 1 : 0);
      st.textContent = `🎯 ${hitsN}/${shots}`;
      side.appendChild(st);
    }
    const armed = s.el._resetArmed > Date.now();
    mkBtn(armed ? "Sikker?" : "Ny", "btn-red" + (armed ? " armed" : ""), () => {
      if (s.el._resetArmed > Date.now()) { s.el._resetArmed = 0; s.sendReset(); return; }
      s.el._resetArmed = Date.now() + RESET_CONFIRM_MS;
      render(s);
      setTimeout(() => render(s), RESET_CONFIRM_MS + 20);
    });
  }
}

function restartAnim(el, cls) {
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
}

const SHORT_STATUS = [
  [/^Du skyter.*/, "Du skyter ⚔"], [/^Under ild.*/, "Under ild!"], [/^Plukket opp.*/, "Legg ned skipet"],
  [/^Alle skip ute.*/, "Trykk KLAR"], [/^Plasser (\w+) \((\d)\) (.)/, "$1 $2 $3"],
  [/^Venter p.*/, "Venter…"], [/^SPILLET ER OVER/, "Slutt"], [/^DIN TUR.*/, "DIN TUR!"],
];
const shortStatus = (t) => SHORT_STATUS.reduce((a, [re, to]) => a.replace(re, to), t);

function render(s) {
  const dev = s.el;
  const aim = dev._aim;
  dev.querySelector(".status").textContent = flightActive()
    ? `🚀 ${coordName(flight.x, flight.y)}…`
    : aim ? (aim.ok ? `🎯 ${coordName(aim.x, aim.y)} — løft` : `${coordName(aim.x, aim.y)} skutt`)
    : shortStatus(s.statusText());
  const grid = dev.querySelector(".grid");
  for (const c of grid.children) {
    const x = +c.dataset.x, y = +c.dataset.y;
    const st = cellBase(s, x, y), cls = cellClass(s, x, y);
    const changed = c.dataset.st !== st;
    c.dataset.st = st;
    c.className = cls + (changed && st !== "cell water" && st !== "cell pending" ? " fresh" : "");
  }
  trackSinks(s);
  renderShips(s);
  renderMarks(s);
  renderFire(s);
  renderSide(s);

  // turindikator: grønn puls når det er din tur å skyte / rød varsling når du er under ild
  const atk = isAttack(s.role);
  const inFlight = flightActive();
  const bothPlaced = s.placed[1] && s.placed[2];
  dev.classList.toggle("active", atk && !s.gameOver && canFire(s));
  dev.classList.toggle("waiting", atk && !s.gameOver && bothPlaced && (s.waitingShot || (inFlight && affected(s))));
  dev.classList.toggle("underfire", !atk && !s.gameOver && bothPlaced && !inFlight && s.turn !== playerOf(s.role));
  dev.classList.toggle("incoming", !atk && inFlight && affected(s));
  grid.classList.toggle("armed", atk && canFire(s));

  // effekter: skjermristing + blink når skip senkes / egen flåte treffes
  const sunkCount = SHIPS.reduce((a, _, i) => a + (shipSunk(s, i) ? 1 : 0), 0);
  const hitCount = atk ? 0 : s.board.shot.flat().reduce((a, v) => a + v, 0) - (flightShotNew(s) ? 1 : 0);
  const scr = dev.querySelector(".screen");
  if (dev._sunkCount !== undefined && sunkCount > dev._sunkCount) restartAnim(scr, "shake");
  else if (dev._hitCount !== undefined && hitCount > dev._hitCount) restartAnim(scr, "jolt");
  if (dev._hitCount !== undefined && hitCount > dev._hitCount) restartAnim(dev.querySelector(".flash"), "go");
  dev._sunkCount = sunkCount; dev._hitCount = hitCount;

  const ov = dev.querySelector(".overlay");
  if (s.gameOver && !inFlight && Date.now() >= holdUntil) {
    const won = s.winner === playerOf(s.role);
    if (!ov.classList.contains("hidden")) return; // allerede tegnet — ikke restart animasjonen
    ov.className = "overlay " + (won ? "win" : "lose");
    const me = playerOf(s.role);
    ov.innerHTML = `<div class="go-title">${won ? "SEIER!" : "NEDERLAG"}</div>
      <div class="go-sub">Spiller ${s.winner} vinner</div>
      <div class="go-stats">${statLine("Du", me)}<br>${statLine("Motstander", 3 - me)}</div>`;
    const b = document.createElement("button");
    b.textContent = "Ny runde";
    b.className = "btn btn-orange";
    b.addEventListener("click", () => s.sendReset());
    ov.appendChild(b);
  } else {
    ov.className = "overlay hidden";
    ov.innerHTML = "";
  }
}

// Treffprosent for en spiller (fra spillerens angrepsskjerm)
function statLine(who, p) {
  const st = screens[p === 1 ? Role.P1_ATTACK : Role.P2_ATTACK].stats;
  const pct = st.shots ? Math.round((100 * st.hits) / st.shots) : 0;
  return `${who}: ${st.hits}/${st.shots} treff · ${pct} %`;
}

function renderLog() {
  const logEl = document.getElementById("log");
  logEl.innerHTML = bus.log.slice(-40).reverse().map((m) => {
    let extra = "";
    if (m.type === Msg.SHOT || m.type === Msg.RESULT) {
      extra = ` ${coordName(m.x, m.y)}`;
      if (m.type === Msg.RESULT) extra += m.hit ? " TREFF" : " BOM";
      if (m.sunk) extra += ` — SENKET ${SHIPS[m.ship].name}!`;
    }
    const next = m.type === Msg.RESULT ? ` → tur P${m.next}` : m.type === Msg.GAMEOVER ? ` → vinner P${m.next}` : "";
    const lost = m.dropped ? ` <span class="lost">✗ tapt ×${m.dropped}</span>` : "";
    const cls = m.type === Msg.SYNC ? "sync" : "";
    return `<div class="${cls}"><b>${MSG_NAME[m.type]}</b> ${ROLE_LABEL[m.fromRole]}${extra}${next} <small>r${m.round} #${m.ply}</small>${lost}</div>`;
  }).join("");
}

// ---- Lyd (WebAudio) og vibrasjon ----
let soundOn = false, vibrateOn = true, actx = null;
const ac = () => (actx ??= new (window.AudioContext || window.webkitAudioContext)());
function beep(freq, dur = 0.12, type = "square", delay = 0) {
  sfxTone({ f0: freq, f1: freq, dur, type, gain: 0.06, delay });
}
function sfxTone({ f0, f1, dur, type = "sine", gain = 0.1, delay = 0 }) {
  if (!soundOn) return;
  const c = ac(), t = c.currentTime + delay;
  const o = c.createOscillator(), g = c.createGain();
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + dur);
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(c.destination);
  o.start(t); o.stop(t + dur);
}
function sfxNoise({ dur = 0.4, type = "lowpass", f0 = 800, f1 = null, gain = 0.3, delay = 0 }) {
  if (!soundOn) return;
  const c = ac(), t = c.currentTime + delay;
  const buf = c.createBuffer(1, Math.ceil(c.sampleRate * dur), c.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  const src = c.createBufferSource(); src.buffer = buf;
  const flt = c.createBiquadFilter(); flt.type = type;
  flt.frequency.setValueAtTime(f0, t);
  if (f1) flt.frequency.exponentialRampToValueAtTime(f1, t + dur);
  const g = c.createGain();
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(flt).connect(g).connect(c.destination);
  src.start(t);
}
function sfxLaunch(T) {
  sfxNoise({ dur: 0.45, type: "bandpass", f0: 300, f1: 3000, gain: 0.12 });
  sfxTone({ f0: 1500, f1: 600, dur: T / 1000, gain: 0.03, delay: 0.1 }); // plystring under flyvningen
}
const boom = (delay = 0, gain = 0.5) => {
  sfxNoise({ dur: 0.6, f0: 900, f1: 60, gain, delay });
  sfxTone({ f0: 110, f1: 35, dur: 0.5, gain: gain * 0.8, delay });
};
function haptic(m) {
  if (vibrateOn) navigator.vibrate?.(m.sunk ? [90, 40, 90, 40, 300] : m.hit ? [70] : [15]);
}
function impactEffects(m) {
  if (m.sunk) {
    boom(0, 0.6); boom(0.25, 0.45); boom(0.55, 0.4); boom(0.9, 0.35);
    sfxNoise({ dur: 1.8, f0: 200, f1: 40, gain: 0.4, delay: 0.2 });
    sfxTone({ f0: 140, f1: 35, dur: 2, type: "sawtooth", gain: 0.05, delay: 0.3 }); // skrogknirking
  } else if (m.hit) boom();
  else sfxNoise({ dur: 0.5, type: "highpass", f0: 1500, f1: 4000, gain: 0.18 });
  haptic(m);
}
function soundFor(m) {
  if (m.type === Msg.GAMEOVER) {
    const wait = Math.max(0, holdUntil - Date.now()) + 400;
    setTimeout(() => [523, 659, 784, 1047].forEach((f, i) => beep(f, 0.2, "triangle", i * 0.18)), wait);
  }
}

bus.onSend = (m) => { onFlightMessage(m); renderLog(); soundFor(m); countWin(m); };

// ---- Kontrollpanel: pakketap, auto-demo, lyd ----
const lossInput = document.getElementById("loss");
const lossLabel = document.getElementById("loss-label");
lossInput.addEventListener("input", () => {
  bus.loss = lossInput.value / 100;
  lossLabel.textContent = lossInput.value + " %";
});
document.getElementById("sound").addEventListener("change", (e) => { soundOn = e.target.checked; saveSettings(); });
document.getElementById("vibrate").addEventListener("change", (e) => { vibrateOn = e.target.checked; saveSettings(); });
lossInput.addEventListener("change", saveSettings);

// ---- Innstillinger + poengtavle lagres i nettleseren (localStorage) ----
const store = {
  get(k, def) { try { return JSON.parse(localStorage.getItem("cydbs." + k)) ?? def; } catch { return def; } },
  set(k, v) { try { localStorage.setItem("cydbs." + k, JSON.stringify(v)); } catch { /* privat modus o.l. */ } },
};
function saveSettings() {
  store.set("settings", { sound: soundOn, vibrate: vibrateOn, loss: +lossInput.value, opponent });
}

const score = store.get("score", { 1: 0, 2: 0 });
const scoredRounds = new Set();
function renderScore() {
  document.getElementById("score1").textContent = score[1];
  document.getElementById("score2").textContent = score[2];
}
function countWin(m) {
  // GAMEOVER kan sendes flere ganger (retry/duplikat) — tell kun én gang per runde
  if (m.type === Msg.RESET) { scoredRounds.delete(m.round); return; }
  if (m.type !== Msg.GAMEOVER || (m.next !== 1 && m.next !== 2) || scoredRounds.has(m.round)) return;
  scoredRounds.add(m.round);
  score[m.next]++;
  store.set("score", score);
  setTimeout(renderScore, Math.max(0, holdUntil - Date.now())); // ikke avslør før raketten har truffet
}
document.getElementById("scorereset").addEventListener("click", () => {
  score[1] = score[2] = 0; store.set("score", score); renderScore();
});

// ---- Maskinmotstander: P2 plasserer og skyter selv (ai.js) ----
let opponent = "human";
const cpuOn = () => opponent !== "human";
const cpuRole = (r) => cpuOn() && playerOf(r) === 2;
let cpuFireAt = 0;
function cpuStep(now) {
  if (!cpuOn()) return;
  const f = screens[Role.P2_FLEET], a = screens[Role.P2_ATTACK];
  if (!f.fleetReady && !f.gameOver) { f.placeAuto(); f.confirmFleet(); }
  if (!canFire(a)) { cpuFireAt = 0; return; }
  if (!cpuFireAt) cpuFireAt = now + 500 + Math.random() * 700; // "tenketid" etter at raketten har landet
  else if (now >= cpuFireAt) {
    cpuFireAt = 0;
    const t = aiPickShot(a, opponent);
    if (t) a.shootAt(t.x, t.y);
  }
}
function applyOpponent() {
  const col = columns[2];
  col.classList.toggle("cpu", cpuOn());
  col.classList.remove("peek");
  col.querySelector("h3").textContent = cpuOn() ? `SPILLER 2 · 🤖 MASKIN (${AI_LEVELS[opponent]})` : "SPILLER 2";
}
const opponentSel = document.getElementById("opponent");
opponentSel.addEventListener("change", () => {
  opponent = opponentSel.value;
  applyOpponent();
  saveSettings();
  screens[Role.P1_ATTACK].sendReset(); // nytt oppsett = ny runde
});
document.getElementById("newall").addEventListener("click", () => screens[Role.P1_ATTACK].sendReset());

let demoTimer = null;
const demoBtn = document.getElementById("demo");
demoBtn.addEventListener("click", () => {
  if (demoTimer) { clearInterval(demoTimer); demoTimer = null; demoBtn.textContent = "▶ Auto-demo"; return; }
  demoBtn.textContent = "⏸ Stopp demo";
  demoTimer = setInterval(() => {
    for (const r of [Role.P1_FLEET, Role.P2_FLEET]) {
      if (cpuRole(r)) continue; // maskinen styrer seg selv
      const f = screens[r];
      if (!f.fleetReady && !f.gameOver) { if (!f.allShipsPlaced()) f.placeAuto(); f.confirmFleet(); }
    }
    for (const r of [Role.P1_ATTACK, Role.P2_ATTACK]) {
      if (cpuRole(r)) continue;
      const a = screens[r];
      if (canFire(a)) { const t = aiPickShot(a, cpuOn() ? opponent : "normal"); if (t) a.shootAt(t.x, t.y); }
    }
    if (screens[Role.P1_ATTACK].gameOver) { clearInterval(demoTimer); demoTimer = null; demoBtn.textContent = "▶ Auto-demo"; }
  }, 350);
});

// Skalerer de fire skjermene opp så de fyller vinduet (2x2)
function fit() {
  const top = document.querySelector(".top").offsetHeight;
  const availH = window.innerHeight - top - 24, availW = window.innerWidth - 24 - 22;
  const kH = (availH - 22 - 2 * 18 - 6) / (2 * 244), kW = availW / (2 * 324);
  document.documentElement.style.setProperty("--k", Math.max(0.6, Math.min(kH, kW, 2.6)).toFixed(3));
}
window.addEventListener("resize", fit);
document.getElementById("logbtn").addEventListener("click", () => document.body.classList.toggle("show-log"));

// Retry/SYNC-klokke (tilsvarer loop() i firmware)
setInterval(() => {
  const now = Date.now();
  for (const s of Object.values(screens)) s.tick(now);
  cpuStep(now);
}, 250);
buildScreen(Role.P1_ATTACK);
buildScreen(Role.P1_FLEET);
buildScreen(Role.P2_ATTACK);
buildScreen(Role.P2_FLEET);
// Maskinens forsvarsskjerm er skjult (ellers ser du skipene dens) — klikk for å kikke
screens[Role.P2_FLEET].el.addEventListener("click", () => { if (cpuOn()) columns[2].classList.toggle("peek"); });

// Gjenopprett lagrede innstillinger
{
  const st = store.get("settings", {});
  soundOn = !!st.sound; document.getElementById("sound").checked = soundOn;
  vibrateOn = st.vibrate ?? true; document.getElementById("vibrate").checked = vibrateOn;
  if (st.loss) { lossInput.value = st.loss; bus.loss = st.loss / 100; lossLabel.textContent = st.loss + " %"; }
  if (st.opponent in AI_LEVELS) { opponent = st.opponent; opponentSel.value = opponent; }
  applyOpponent();
}
for (const s of Object.values(screens)) render(s);
renderLog();
renderScore();
fit();

// ?demo[&loss=30] starter auto-demo direkte (nyttig for rask visuell sjekk)
{
  const q = new URLSearchParams(location.search);
  if (q.has("loss")) { lossInput.value = q.get("loss"); lossInput.dispatchEvent(new Event("input")); }
  if (q.has("demo")) demoBtn.click();
}
