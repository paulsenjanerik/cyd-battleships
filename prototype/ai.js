// Datamaskin-motstander for prototypen (kun prototype — ikke en del av protokollen/firmware).
// Bruker KUN det et angrepslag faktisk vet: egne skudd, treff/bom, senkede celler og skip.
//
// Nivåer:
//   easy   — tilfeldige skudd; følger opp et treff bare av og til
//   normal — jakt/mål: sjakkbrett-mønster, ved treff fortsetter den langs linja
//   hard   — sannsynlighetstetthet: teller alle lovlige plasseringer av gjenværende skip

const AI_LEVELS = { easy: "Lett", normal: "Normal", hard: "Vanskelig" };

function aiView(s) {
  const shot = s.board.shot, owner = s.board.owner, sunk = s.sunkCells;
  const inb = (x, y) => x >= 0 && x < GRID_N && y >= 0 && y < GRID_N;
  const isHit = (x, y) => shot[y][x] && owner[y][x] >= 0;
  const open = []; // treff som ikke tilhører et senket skip ennå
  for (let y = 0; y < GRID_N; y++) for (let x = 0; x < GRID_N; x++) {
    if (isHit(x, y) && !sunk.has(x + "," + y)) open.push({ x, y });
  }
  const free = (x, y) => inb(x, y) && !shot[y][x];
  const remaining = SHIPS.map((d, i) => i).filter((i) => !s.sunkShips.has(i)).map((i) => SHIPS[i].len);
  return { shot, sunk, inb, isHit, open, free, remaining };
}

const pickRandom = (arr, rand) => arr[Math.floor(rand() * arr.length)];
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

function freeCells(v, filter = () => true) {
  const out = [];
  for (let y = 0; y < GRID_N; y++) for (let x = 0; x < GRID_N; x++) if (v.free(x, y) && filter(x, y)) out.push({ x, y });
  return out;
}

function neighbours(v, cells) {
  const out = [];
  for (const c of cells) for (const [dx, dy] of DIRS) if (v.free(c.x + dx, c.y + dy)) out.push({ x: c.x + dx, y: c.y + dy });
  return out;
}

// Mål-modus: forleng linjer av ≥2 åpne treff før vi prøver naboer
function targetCells(v) {
  const key = (x, y) => x + "," + y;
  const openSet = new Set(v.open.map((c) => key(c.x, c.y)));
  const ends = [];
  for (const c of v.open) {
    for (const [dx, dy] of [[1, 0], [0, 1]]) {
      if (!openSet.has(key(c.x + dx, c.y + dy))) continue;
      if (openSet.has(key(c.x - dx, c.y - dy))) continue; // ikke start på linja
      let ex = c.x, ey = c.y;
      while (openSet.has(key(ex + dx, ey + dy))) { ex += dx; ey += dy; }
      if (v.free(ex + dx, ey + dy)) ends.push({ x: ex + dx, y: ey + dy });
      if (v.free(c.x - dx, c.y - dy)) ends.push({ x: c.x - dx, y: c.y - dy });
    }
  }
  return ends.length ? ends : neighbours(v, v.open);
}

function pickEasy(v, rand) {
  if (v.open.length && rand() < 0.5) {
    const n = neighbours(v, v.open);
    if (n.length) return pickRandom(n, rand);
  }
  return pickRandom(freeCells(v), rand);
}

function pickNormal(v, rand) {
  if (v.open.length) {
    const t = targetCells(v);
    if (t.length) return pickRandom(t, rand);
  }
  const minLen = Math.min(...v.remaining, 2);
  const parity = freeCells(v, (x, y) => (x + y) % minLen === 0);
  return pickRandom(parity.length ? parity : freeCells(v), rand);
}

// Tetthetskart: hvor mange lovlige plasseringer av gjenværende skip dekker hver celle?
// Med åpne treff teller kun plasseringer som går gjennom treffene (sterkt vektet).
function densityMap(v) {
  const score = Array.from({ length: GRID_N }, () => Array(GRID_N).fill(0));
  const blocked = (x, y) => !v.inb(x, y) || (v.shot[y][x] && !v.isHit(x, y)) || v.sunk.has(x + "," + y);
  const hunting = v.open.length > 0;
  for (const len of v.remaining) {
    for (let y = 0; y < GRID_N; y++) for (let x = 0; x < GRID_N; x++) {
      for (const [dx, dy] of [[1, 0], [0, 1]]) {
        let ok = true, hits = 0;
        for (let i = 0; i < len && ok; i++) {
          const cx = x + dx * i, cy = y + dy * i;
          if (blocked(cx, cy)) ok = false;
          else if (v.isHit(cx, cy)) hits++;
        }
        if (!ok || (hunting && hits === 0)) continue;
        const w = hunting ? Math.pow(30, hits) : 1;
        for (let i = 0; i < len; i++) {
          const cx = x + dx * i, cy = y + dy * i;
          if (!v.shot[cy][cx]) score[cy][cx] += w;
        }
      }
    }
  }
  return score;
}

function pickHard(v, rand) {
  const score = densityMap(v);
  let best = -1, cand = [];
  for (let y = 0; y < GRID_N; y++) for (let x = 0; x < GRID_N; x++) {
    if (!v.free(x, y)) continue;
    const sc = score[y][x];
    if (sc > best) { best = sc; cand = [{ x, y }]; }
    else if (sc === best) cand.push({ x, y });
  }
  return cand.length ? pickRandom(cand, rand) : null;
}

// s: et angrepslag (Screen) — returnerer {x, y} eller null hvis brettet er fullt
function aiPickShot(s, level = "normal", rand = Math.random) {
  const v = aiView(s);
  if (!freeCells(v).length) return null;
  if (level === "easy") return pickEasy(v, rand);
  if (level === "hard") return pickHard(v, rand) ?? pickNormal(v, rand);
  return pickNormal(v, rand);
}

if (typeof module !== "undefined") {
  // Node (tester): hent konstanter fra game.js
  ({ GRID_N, SHIPS } = require("./game.js")); // eslint-disable-line no-global-assign
  module.exports = { AI_LEVELS, aiPickShot, densityMap, aiView };
}
