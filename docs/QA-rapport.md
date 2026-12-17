# QA-rapport — cyd-battleships

Dato: 2026-12-12. Utført av: Mistral Vibe (etter endringer fra Copilot).
Omfang: hele prosjektet — firmware (`*.ino`, `*.h/.cpp`), prototype (`prototype/`), tester, dokumentasjon.

## Verifisert OK

| Sjekk | Resultat |
|---|---|
| `node tests/run-tests.js` | **14/14 grupper OK** (regler, plassering, per-skip senket, plukk-opp, drag&drop, deadlock, retry, korrupte meldinger, heldShip, tur-synk, bannere, 20 full-spill, 15 spill ved 30 % pakketap, runde-wrap) |
| `node --check` på all JS | OK |
| Brace/parens-balanse i `.ino` | OK (diff=1 er kjent `#if/#else`-falsk-positiv) |
| SHIPS-paritet JS ↔ C++ | OK — samme navn/lengder (Carrier 5 … Destroyer 2) |
| Protokoll-paritet JS ↔ C++ | OK etter porting — Msg 1–6 (inkl. SYNC), `round`/`ply`, `turnOfPly`, retry/SYNC/reset-repeats i begge |
| Layout prototype (v2) | Internt konsistent — CSS-overrides nederst i `style.css` matcher `app.js`-konstantene (CELL 22, grid 14/16, sidepanel 240) |
| `tick()` kalles periodisk | Ja — `app.js` hver 250 ms; `.ino` hver loop |
| Rundefelle (255→0 wrap, gammel runde kastes) | Testet og OK (nytt testgruppe) |

## Funn

| # | Alvorlighet | Område | Funn | Status |
|---|---|---|---|---|
| 1 | **Kritisk (fikset)** | Firmware vs prototype | Copilots pålitelighetslag (SYNC/round/ply/retry/duplikat-håndtering) fantes **kun i prototypen** — brudd på AGENTS.md-synkronisering. ESP-NOW-broadcast har ingen ack, så dette er nødvendig på hardware. | **Fikset**: portet til `protocol.h` (MSG_SYNC, round/ply-felter) og `.ino` (runde-sjekk, retry i loop, SYNC-heartbeat, sendReset×3, duplikat-replay). **Ikke kompilert** — ingen toolchain her. |
| 2 | Risiko | Firmware | `.ino` er aldri kompilert i dette miljøet. Sjekk spesielt ved første bygging: `sizeof(Message)` (packed, nå 22 byte), esp_now-callback-signatur (håndtert med `#if defined(ESP_ARDUINO_VERSION_MAJOR)`), touch-kalibrering `TS_MINX/MAXX/MINY/MAXY`, shimmer `frame % 25`. | Åpen — verifiser på CYD |
| 3 | Lav | Prototype | `Bus.send` teller `dropped` på delt logg-objekt etter logging — kosmetisk artefakt i loggen ved pakketap. | Akseptert (kun logg) |
| 4 | Lav | Firmware | `SHIP_CELLS` i `config.h` er ikke lenger i bruk (allSunk sjekker per-skip). | Vurder å fjerne ved neste rydding |
| 5 | Info | Layout | Prototype bruker CELL=22/grid 14,16/sidepanel 240; firmware CELL=18/grid 30,40/sidepanel 222. Kun visuelt — ulik pikseltetthet er forventet. | Dokumenter i AGENTS.md ved neste oppdatering |
| 6 | Info | Prototype (animasjon) | Rakett-flyging maskerer resultat visuelt, men logikken går videre umiddelbart; motstanderens angrepsskjerm kan skyte mens raketten fortsatt flyr (`canFire` blokkerer kun berørte skjermer). Visuelt uproblematisk. | Akseptert |
| 7 | OK | Protokoll-robusthet | Ugyldig type/player kastes; `len != sizeof(Message)` kastes i firmware; ugyldig skudd får alltid RESULT (ingen deadlock); duplikat-SHOT replayer samme RESULT. | Testet |

## Testdekning

`tests/run-tests.js` — 14 grupper: koordinater, plasseringsregler (overlapp/bounds/touching-lov/4-vegs rot), per-skip senket, plukk-opp/justering, drag&drop, meldingsflyt/deadlock, retry, korrupte meldinger, tur-synkronisering, bannere, runde-wrap, 20 deterministiske full-spill, 15 full-spill med 30 % tilfeldig pakketap.

## Anbefalinger før første hardware-test

1. Kompiler `.ino` (Arduino IDE/CLI, ESP32 core 2.x eller 3.x) — fiks eventuelle småfeil.
2. Flash 4 CYD-er, velg rolle, kjør samme manuelle sjekker som i prototypen: plasser → KLAR → skyt → senk → ny runde.
3. Test med pakketap i praksis: slå av én CYD midt i spillet og se at SYNC/retry leger det.
4. Mål strøm med USB-måler under spill (forvent ~560 mA snitt, peaks ~1,4 A).
5. Juster `TS_MIN*` ved touch-avvik; vurder `frame % 50` hvis shimmer flimrer.
