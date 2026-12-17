# cyd-battleships — 4× CYD, 2 spillere × 2 lag

Battleship på fire ESP32 2.8" CYD-er (ILI9341 320×240 + XPT2046 touch). Hver skjerm er et **lag**:

- **⚔ Angrepslag** (rødt tema): 10×10-rutenettet du skyter på motstanderen fra
- **🛡 Forsvarsslag** (blått tema): ditt eget brett med skipene dine og innkommende skudd

Spiller 1 har én skjerm av hver type, spiller 2 det samme. Alle fire enheter kobles sammen med
**ESP-NOW kringkasting** — ingen router eller WiFi-nett nødvendig. I prototypen vises spillerne
sidestilt: P1 venstre, P2 høyre, angrep øverst.

> **For agenter som skal jobbe her: les `AGENTS.md` først** — den beskriver prosjektkart,
> invariants og hva som må holdes i sync mellom prototype og firmware.

## Filstruktur

```
cyd-battleships/
├── cyd-battleships.ino   # firmware: UI, touch (inkl. drag&drop), ESP-NOW, spillflyt
├── system.ino            # systemmeny: OTA-oppdatering, WiFi-oppsett, kalibrering, bytt rolle
├── version.h             # FW_VERSION ("dev" lokalt; settes av GitHub Actions ved release)
├── config.h              # CYD-pinner, rutenett-geometri, touch, OTA-repo
├── tft_setup/User_Setup.h # TFT_eSPI-oppsett for CYD (kopieres inn i biblioteket i CI)
├── tools/build.sh        # lokal bygging/USB-opplasting med samme innstillinger som CI
├── .github/workflows/    # bygger firmware; tag vX.Y.Z => GitHub Release som CYD-ene henter
├── protocol.h/.cpp       # ESP-NOW meldingsprotokoll (broadcast til alle 4)
├── game.h/.cpp           # brettlogikk: skip, plassering, skyting, senket
├── prototype/            # nettleser-prototype — åpne index.html
│   ├── game.js           # ren logikk/protokoll (speiler game.cpp/protocol.h — hold i sync!)
│   ├── app.js            # DOM, drag&drop-plassering, bannere
│   ├── style.css         # tema (rødt angrep / blått forsvar), vannbølger, skips-teksturer
│   └── index.html
├── tests/run-tests.js    # node tests/run-tests.js — 16 testgrupper (inkl. 15 spill med 30 % pakketap)
├── AGENTS.md             # arbeidsavtale for agenter
└── README.md
```

## Regler (offisielle Battleship-regler)

- 10×10 rutenett, koordinater **A–J** (kolonner) / **1–10** (rader); skudd kalles som koordinat, f.eks. «B7»
- Flåte: **Carrier 5, Battleship 4, Cruiser 3, Submarine 3, Destroyer 2**
- Skip plasseres horisontalt eller vertikalt (4-vegs rotasjon), aldri diagonalt
- Ingen overlapp og ingenting utenfor brettet — **skip kan ligge inntil hverandre** (touching er lov)
- Spillerne skyter annenhver gang, ett skudd om gangen
- Ved treff: «Treff på B7!» — når alle ruter til et skip er truffet kunngjøres det: «Senket: Carrier!»
- Først til å senke alle motstanderens 5 skip vinner

## Kom i gang

### Prototype (med én gang)
Åpne `prototype/index.html` i en nettleser. Fire simulerte CYD-skjermer vises; høyre panel
viser ESP-NOW-trafikken live (tapte pakker markert). Kontrollene over skjermene:
- **Motstander**: «2 spillere» eller **🤖 Maskin** (lett / normal / vanskelig) — maskinen plasserer
  og skyter for P2, og forsvarsskjermen dens er uskarp (klikk på den for å kikke).
- **Auto-demo** spiller for deg (P1, og P2 når motstanderen ikke er maskinen).
- **Pakketap** 0–50 % (tester retry/SYNC), **Lyd**, **Vibrasjon**.
- **Poengtavle** (P1 – P2) teller seire; den og innstillingene lagres i nettleseren (↺ nullstiller).
- Seier/nederlag-skjermen viser treff/skudd og treffprosent for begge spillere.

`index.html?demo&loss=30` starter demo med 30 % tap direkte.

**Stylus** (som på den ekte CYD-en): på angrepsskjermen setter du stylusen ned for å sikte. Du kan dra
for å justere (sikte-kors over rad og kolonne viser ruta), og skuddet går først når du løfter. Slipper du
utenfor brettet, avbrytes skuddet. «Ny» midt i et spill må trykkes to ganger («Sikker?»), fordi den
nullstiller alle fire skjermer.

**AI-nivåer** (`prototype/ai.js`, bruker bare det angrepsskjermen faktisk vet): *lett* skyter tilfeldig
og følger opp treff halvparten av gangene (~62 skudd per spill), *normal* jakter i sjakkbrett-mønster og
følger linja etter treff (~52), *vanskelig* regner ut et sannsynlighetskart over alle lovlige plasseringer
av gjenværende skip (~45). Bare i prototypen, ikke i protokollen.

### Firmware på CYD-ene — første gang (USB, én og én)

Alle fire får **samme firmware**; rollen velges på skjermen. Første opplasting må skje med USB,
fordi den også legger inn partisjonstabellen som gjør OTA mulig.

1. Arduino IDE → **Verktøy**:
   - Kort: **ESP32 Dev Module** (ESP32-kjerne **2.0.17**)
   - **Partition Scheme: «Minimal SPIFFS (1.9MB APP with OTA/190KB SPIFFS)»** ← viktig! Med feil
     partisjon kan OTA ikke fungere før du flasher på nytt med USB.
   - Biblioteker: `TFT_eSPI` 2.5.43 (CYD-oppsett, se `tft_setup/User_Setup.h`), `XPT2046_Touchscreen` 1.4,
     `WiFiManager` 2.0.17 (tzapu).
2. Koble til én CYD, velg porten, **Last opp**. (Eller: `tools/build.sh COM5`.)
3. Første oppstart på enheten:
   1. **Kalibrering**: trykk midt i de to gule kryssene med stylusen, test at prikkene havner der du
      tegner, trykk **OK**. (Lagres på enheten; kan gjøres på nytt fra systemmenyen.)
   2. **Velg rolle**: `P1 Angrep`, `P1 Flate`, `P2 Angrep` eller `P2 Flate`. Merk enheten fysisk!
4. Gjenta for de tre andre. Spillet starter når begge forsvarsskjermene har trykket **KLAR**.

### Systemmeny

**Hold stylusen på statuslinja øverst i 1,5 s** (eller trykk **System** på rollevalg-skjermen):

| Knapp | Hva den gjør |
|---|---|
| Se etter oppdatering | Kobler til WiFi, sjekker siste GitHub Release, viser versjon og spør før den installerer |
| Opplasting fra IDE | Venter på trådløs opplasting fra Arduino IDE (nettverksport `cyd-p1-angrep` osv.) |
| Kalibrer touch | Ny kalibrering med stylusen |
| WiFi-oppsett | Enheten lager WiFi-nettet **CYD-Battleships**; koble til med mobilen og velg hjemmenettet |
| Bytt rolle | Glemmer rollen og viser rollevalg etter omstart |

Alt som bruker WiFi avsluttes med omstart (ESP-NOW må tilbake på fast kanal). Bruk menyen mellom spill.

### Oppdatering over luften (OTA)

**Første gang per enhet:** systemmeny → **WiFi-oppsett** → koble mobilen til «CYD-Battleships» →
velg hjemmenettet og skriv passordet. Nettverket lagres i enheten (aldri i koden eller på GitHub).

**Gi ut en ny versjon** (fra PC-en):
```bash
git commit -am "Beskrivelse av endringen"
git tag v1.0.1
git push && git push --tags
```
GitHub Actions kjører testene, bygger firmware og lager en Release med `cyd-battleships.bin` og
`version.txt` (se fanen *Actions* / *Releases* på GitHub). Deretter på hver CYD: systemmeny →
**Se etter oppdatering** → **Oppdater**. Tar ca. ett minutt; feiler den, beholdes gammel versjon.

Lokalt bygde versjoner heter `dev`, så de tilbyr alltid oppdatering til siste release.

> **Sikkerhet:** nedlastingen bruker HTTPS uten sertifikatsjekk (`setInsecure`). Det er greit på et
> hjemmenett, men i teorien kan noen med kontroll over nettverket ditt gi enheten falsk firmware.
> Repoet må være **offentlig** for at enhetene skal kunne laste ned releaser uten passord.

### Tester
```bash
node tests/run-tests.js
```

## Slik spilles det

1. Hvert forsvarsslag: velg skip i listen, deretter **dra på rutenettet** fra startcelle i ønsket
   retning — drag-retningen bestemmer rotasjonen, med ghost-preview (gul = gyldig, rød = ugyldig).
   Et enkelt trykk på tom celle plasserer med valgt retning fra rotknappen.
   **Justering**: trykk på et plassert skip for å plukke det opp, deretter trykk/dra for å legge
   det ned på nytt sted eller i ny retning. **Auto** = tilfeldig, **Tøm** = fjern alle.
   **KLAR** låses opp når alle 5 skip ligger ute (og ingen ligger i hånden).
2. Når begge er klare starter spiller 1. På angrepslaget ditt: sett stylusen ned for å sikte (dra for å
   justere), og **løft for å skyte**. Slipp utenfor brettet for å avbryte.
3. Motstanderens forsvarsslag registrerer treff/bom, kunngjør senkede skip med navn, og sender
   resultat tilbake — alle 4 skjermer oppdateres og turen går videre.
4. **Ny** (trykk to ganger: «Sikker?») / **Ny runde** nullstiller alle 4.

## Meldingsprotokoll (ESP-NOW broadcast)

> **Status:** protokoll v2 (felter `ply`/`round`, `MSG_SYNC`, retry) finnes i både prototypen
> (`game.js`) og firmware (`protocol.h`/`.ino`). ESP-NOW bruker fast kanal 1 (`ESPNOW_CHANNEL`).

| Type | Innhold |
|------|---------|
| `MSG_SHOT` | skudd på (x,y) fra spiller `player` |
| `MSG_RESULT` | treff/bom, `sunk`+`ship`+skipets celler ved senket, `next` = neste spiller (0 = spillet er over), `ply` = skuddnummer — turen er alltid avledet av `ply` (P1 starter, annenhver). **Sendes alltid etter SHOT**; ugyldig skudd gir `hit=0` og beholder turen |
| `MSG_PLACED` | spiller ferdig med plassering |
| `MSG_GAMEOVER` | vinner i `next` |
| `MSG_RESET` | start ny runde (sendes 3×; `round` økes) |
| `MSG_SYNC` | fleet → alle hvert 2. s: `hit`=klar, `sunk`=game over, `next`=tur/vinner, `ply` — leger tapte pakker |

Alle meldinger har `round` (runde-nummer, mod 256) og `ply`. Ny runde i en melding = mottaker
mistet RESET og nullstiller seg; gammel runde ignoreres. Angrepslaget sender SHOT på nytt hvis
RESULT uteblir (800 ms, maks 6 forsøk); forsvarslaget svarer da med samme RESULT (ikke falsk «bom»).
Meldinger med ugyldig type/spiller ignoreres, og koordinater utenfor brettet skriver aldri på brettet.

Viktige invariants (se AGENTS.md): avsender mottar ikke egen kringkasting (sett lokal
state selv); `waitingShot` settes før sending.

## Grafikk/tekstur

- **Vann**: dypvannsgradient med bølgedasjer som driver sakte (CSS-animasjon i prototypen,
  `frame`-basert shimmer ~2×/sek på CYD). Farge skiller tema: angrep = fiolettaktig, forsvar = blått.
- **Skip**: egen skrogfarve per type (lys/mørk stål, tredekk, grønn ubåt, hvit destroyer) med
  platedekk, sømmer, skyggelegging, portholes og baug i riktig retning. Senkede skip blir mørkerøde.
- Treff = rød prikk, bom = hvit prikk, senket celle = oransje på angrepslaget.
- Skjermramme + statusfelt + mode-merke skiller angrep (rødt) fra forsvar (blått).

## Justering

- Touch-kalibrering: `TS_MINX/MAXX/MINY/MAXY` i `config.h`.
- Rutenett: `CELL`, `GRID_X`, `GRID_Y` i `config.h` (prototypen har samme konstanter øverst i `app.js`).
- Vann-shimmer på CYD: `frame % 25` i `loop()` i `.ino` (øk ved flimmer).

## Kjente begrensninger

- Firmware er ikke kompilert i dette miljøet (ingen arduino-cli) — første opplasting på CYD
  kan trenge små justeringer (touch-kalibrering mest sannsynlig).
- DOM-laget i prototypen er syntakssjekket og logikk-testet, men ikke klikktestet i nettleser.


## Visuelt (prototype)

Tur-indikator (grønn/rød puls), treff-eksplosjon og bom-ringer, skjermristing og rødt blink ved treff/senking, dekk-detaljer på skip, flåteliste med treff-pips, fargede bannere og nytt seier/nederlag-overlay. Kun i prototypen (CSS/app.js) — ikke portet til .ino ennå.

### Rakettflyging, brann og synking (prototype)

- **Flytid 1,0–1,4 s** (avledet av `ply`, lik på alle skjermer): raketten flyr inn på angreps- og forsvarsskjermen, og treffet avsløres først når den lander. Dette er kun visuelt/lyd — RESULT sendes fortsatt umiddelbart, og skyting er sperret i UI mens raketten er i luften.
- **Lyd** (oppskytning, plystring, smell/plask, dypt rumle ved senking) og **vibrasjon** (`navigator.vibrate` på mobil: kort puls ved treff, lang mønster ved senking). Egne avkryssingsbokser.
- **Brann**: flammer og røyk vokser med skaden på skipet (brannen sprer seg ved >= 50 %); ved senking kommer serie av eksplosjoner, skipet krenger og synker, og et rykende vrak blir liggende. Angrepsskjermen viser brann på treffene og senkesekvens når RESULT med cellene kommer.
- Ligger i `app.js`/`style.css`; `game.js` er uendret. Ikke portet til .ino.

### Layout (prototype)

Rutenettet har prioritet: 22 px celler (`CELL=22, GRID_X=14, GRID_Y=16` i `app.js`), kun kort tekst/ikoner i sidepanelet (status, skip-piller, 🎯 treff/skudd), og de fire skjermene skaleres automatisk til å fylle vinduet. ESP-NOW-loggen er skjult bak **Logg**-knappen. **Firmware (`config.h`) bruker fortsatt CELL=18 — oppdater til 22/14/16 og sidepanel ved x=240 når UI-et portes.**
