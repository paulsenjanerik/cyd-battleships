#pragma once
#include <Arduino.h>

// ---- CYD (ESP32 2.8" ILI9341 + XPT2046 touch) pinout ----
// TFT_eSPI User_Setup.h er allerede konfigurert for CYD.
#define TFT_CS    15
#define TFT_DC     2
#define TFT_RST   -1
#define TFT_BL    21
#define TOUCH_CS  33
#define TOUCH_IRQ 36

// ---- Spillbrett (landscape 320x240) ----
#define GRID_N     10          // 10x10 ruter
#define CELL       18          // pikselstørrelse per rute
#define GRID_X     30          // rutenettets hjørne (plass til rademerker)
#define GRID_Y     40          // plass til kolonnemerker over
#define SIDE_X     222         // sidepanel
#define SIDE_W     90

// ---- Touch-kalibrering XPT2046 (rotasjon 1). Juster ved behov. ----
#define TS_MINX  300
#define TS_MAXX  3850
#define TS_MINY  350
#define TS_MAXY  3750

// ---- Touch-SPI: på CYD sitter XPT2046 på egen buss (ikke TFT-bussen 12/13/14) ----
#define TOUCH_CLK  25
#define TOUCH_MOSI 32
#define TOUCH_MISO 39
// Må være bussen TFT_eSPI IKKE bruker. Med USE_HSPI_PORT i User_Setup.h: VSPI (standard CYD-oppsett).
// Bruker TFT_eSPI VSPI (ingen USE_HSPI_PORT): sett HSPI her.
#define TOUCH_SPI_BUS VSPI   // User_Setup.h har USE_HSPI_PORT -> TFT bruker HSPI, touch VSPI (RNT CYD-oppsett)

// ---- Stylus / resistiv touch ----
#define TOUCH_Z_MIN       400   // minste trykk (XPT2046 z) — lavere = mer følsom, mer støy
#define TOUCH_SETTLE_MS    30   // vent etter berøring før første punkt brukes
#define TOUCH_RELEASE_MS   60   // så lenge kontakten må være borte før det regnes som løft
#define RESET_CONFIRM_MS 3000   // «Ny» må trykkes to ganger innen denne tiden
#define MENU_HOLD_MS     1500   // hold stylusen på statuslinja så lenge for systemmenyen

// ---- Kalibrering: skjermpunktene du trykker på (hjørner, litt inn fra kanten) ----
#define CAL_X1  20
#define CAL_Y1  20
#define CAL_X2 300
#define CAL_Y2 220

// ---- OTA-oppdatering fra GitHub Releases ----
// Enheten henter https://github.com/<OTA_REPO>/releases/latest/download/<fil>
#define OTA_REPO      "paulsenjanerik/cyd-battleships"
#define OTA_BIN_NAME  "cyd-battleships.bin"
#define OTA_VER_NAME  "version.txt"
#define WIFI_AP_NAME  "CYD-Battleships"   // WiFi-oppsett: koble mobilen til dette nettet
