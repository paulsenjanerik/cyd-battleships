# AGENTS.md — cyd-battleships

Arbeidsavtale for alle agenter som jobber i dette prosjektet (Mistral Vibe, Claude, …).
Prosjekteier skriver på norsk — svar og dokumentasjon på norsk.

## Hva prosjektet er

Battleship på 4× ESP32 2.8" CYD (ILI9341 320×240 + XPT2046 touch). 2 spillere × 2 skjermer:
**ANGREP** (rutenett du skyter fra) og **FORSVAR** (ditt eget brett). Alle 4 enheter kommuniserer
via ESP-NOW kringkasting. Det finnes også en nettleser-prototype som speiler samme logikk.

## Prosjektkart

```
cyd-battleships/
├── cyd-battleships.ino   # firmware: all UI, touch, ESP-NOW, spillflyt (én skisse, rolle valgt ved boot)
├── system.ino            # systemmeny: OTA (GitHub Releases), WiFi-oppsett (WiFiManager), kalibrering, bytt rolle
├── version.h             # FW_VERSION — "dev" i repoet, overskrives av CI ved tag vX.Y.Z
├── config.h              # CYD-pinner, rutenett (CELL/GRID_X/GRID_Y), touch, OTA_REPO
├── tft_setup/User_Setup.h # TFT_eSPI-oppsett for CYD (CI kopierer det inn i biblioteket)
├── tools/build.sh        # lokal bygging (+ USB-opplasting) med samme FQBN som CI
├── .github/workflows/firmware.yml # tester + bygging; tag v* => Release med cyd-battleships.bin + version.txt
├── protocol.h/.cpp       # ESP-NOW meldingsprotokoll (Message-struct, broadcast)
├── game.h/.cpp           # Board: skip, plassering, skyting, senket-logikk (C++)
├── prototype/            # nettleser-prototype (åpne index.html)
│   ├── game.js           # REN logikk + protokoll — SPEILER game.cpp/protocol.h
│   ├── app.js            # DOM/rendering (skjermer, drag&drop, bannere, maskinmotstander, poengtavle)
│   ├── ai.js             # datamaskin-motstander (lett/normal/vanskelig) — KUN prototype, ikke protokoll
│   ├── style.css         # tema: rødt angrep / blått forsvar, teksturer
│   └── index.html
├── tests/
│   └── run-tests.js      # hel test-suite: node tests/run-tests.js
└── README.md             # bruker-dokumentasjon
```

## gullregel: hold de to implementasjonene i sync

`prototype/game.js` og `game.h/.cpp` + `protocol.h` beskriver SAMME logikk og protokoll.
**Hver endring i spill-logikk eller meldingsformat må gjøres i begge** (JS først, så C++),
ellers divergerer prototype og firmware. UI-endringer (tegning, knapper, layout) gjøres
i `app.js`/`style.css` (prototype) og tilsvarende i `.ino` (firmware).

## Invariants (ikke bryt disse)

- Protokoll: `MSG_SHOT/RESULT/PLACED/GAMEOVER/RESET/SYNC` (se `protocol.h`). RESULT sendes ALLTID
  etter SHOT (også ved ugyldig skudd, hit=0) — ellers deadlocker angrepslaget i `waitingShot`.
- Pålitelighet (ESP-NOW broadcast har ingen ack): `round` (mod 256) + `ply` i alle meldinger,
  SHOT-retry (`SHOT_RETRY_MS`), duplikat-SHOT svares med samme RESULT, fleet sender SYNC-heartbeat
  (`SYNC_EVERY_MS`), RESET sendes 3×. Tur avledes alltid av `turnOfPly(ply)`.
- Avsender mottar ikke egen ESP-NOW-kringkasting — lokal game-over må settes selv.
- `waitingShot`/pending settes FØR sending av skudd.
- Regler: 10×10, A–J/1–10, skip Carrier 5/Battleship 4/Cruiser 3/Submarine 3/Destroyer 2,
  kun hor./vert., overlapp forbudt, touching LOV, annenhver tur, senket kunngjøres med navn.
- Protokoll v2 (`ply`, `round`, `MSG_SYNC`, SHOT-retry) finnes i både `prototype/game.js` og firmware.
- ESP-NOW-mottak (`onRecv`) kjører i WiFi-tasken: den skal KUN legge meldingen i `rxQueue`.
  All behandling/tegning skjer i `loop()` — aldri tegn på TFT fra callbacken.
- OTA krever partisjonsskjema `min_spiffs` (FQBN `esp32:esp32:esp32:PartitionScheme=min_spiffs`) både
  lokalt og i CI. Ingen WiFi-passord eller nøkler i repoet (repoet er offentlig; WiFi lagres via WiFiManager).
- Alt som slår på WiFi (system.ino) avsluttes med `ESP.restart()` — ESP-NOW forutsetter fast kanal.
- Turen er avledet av `ply` (P1 starter, annenhver); `next=0` i RESULT = spillet er over.
- `MSG_RESULT` ved senket må inneholde alle skipets celler (`sx/sy` / `cells`).
- **Inndata er stylus på resistiv touch (XPT2046)** — ingen hover, unøyaktig første punkt, korte kontaktbrudd.
  Derfor: angrep sikter ved ned/dra og skyter FØRST ved løft (slipp utenfor brettet = avbryt); «Ny» krever
  to trykk innen 3 s; ikke bruk `:hover` som eneste hint i prototypen. Firmware: `TOUCH_Z_MIN`,
  `TOUCH_SETTLE_MS`, `TOUCH_RELEASE_MS` i `config.h`.

## Slik tester du

```bash
node tests/run-tests.js     # 16 grupper: regler, QA, drag&drop, plukk-opp, korrupte meldinger, 20 full-spill + 15 med 30 % pakketap, GAMEOVER-validering, AI
node --check prototype/game.js && node --check prototype/app.js && node --check prototype/ai.js
```

Firmware **kompileres** med arduino-cli fra Arduino IDE (`tools/build.sh`, eller GitHub Actions ved push).
Kompilering ≠ testet på maskinvare — si ifra eksplisitt om noe kun er kompilert. ESP32-kjerne 2.0.17;
biblioteker: TFT_eSPI 2.5.43 (CYD-oppsett i `tft_setup/User_Setup.h`, med `USE_HSPI_PORT`),
XPT2046_Touchscreen 1.4, WiFiManager 2.0.17. Endrer du bibliotek/kjerne: oppdater workflowen også.

## Konvensjoner

- Norske navn i UI/kommentarer der det er bruker Synlig; engelsk i kodevariabler er OK.
- Små, målrettede endringer. Ikke refaktorer det som fungerer.
- Nye meldetyper/felter i `Message` må oppdateres i både `protocol.h` (packed struct!)
  og `game.js` `Bus.send`, og tests må utvides.
- Ikke slett `tests/` eller invariantene over ved «rydding».

## Kjente begrensninger / risiko ved første CYD-opplasting

- Touch-kalibrering `TS_MINX/MAXX/MINY/MAXY` i `config.h` kan trenge justering (stylus avslører avvik tydelig).
- Touch går på egen SPI-buss (`TOUCH_SPI_BUS` = VSPI, pinner 25/32/39) fordi TFT bruker HSPI
  (`USE_HSPI_PORT`). Reagerer ikke touch i det hele tatt → sjekk dette først.
- Kalibrering: to punkter, håndterer speilvendte akser men IKKE byttede akser (x↔y).
- `SPI_FREQUENCY 55 MHz` i User_Setup.h: gir skjermen striper/støy, prøv 27 MHz.
- Vann-shimmer (`frame % 25` i `loop()`) kan flimre på treg SPI — øk terskelen ved behov.
- Firmware kompilerer, men har ennå ikke kjørt på en CYD.


- Prototypen bruker nå CELL=22/GRID_X=14/GRID_Y=16 (sidepanel x=240); `config.h` har fortsatt 18/30/40 og må oppdateres ved firmware-port.
