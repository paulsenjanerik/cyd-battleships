// system.ino — systemmeny, touch-kalibrering, WiFi-oppsett og OTA-oppdatering.
// Arduino slår sammen alle .ino-filer i mappa, så globale fra cyd-battleships.ino er tilgjengelige her.
// Systemmenyen åpnes ved å holde stylusen på statuslinja (øverst) i MENU_HOLD_MS,
// eller med «System»-knappen på rollevalg-skjermen.
//
// Alt som bruker WiFi (oppdatering, WiFi-oppsett, lokal opplasting) avsluttes med omstart:
// ESP-NOW må tilbake på fast kanal, og det er enklest og sikrest med en ren oppstart.
// Tekst på skjermen er ASCII (innebygd font har ikke æøå).

// ---------------- Små tegnehjelpere ----------------

void sysScreen(const char *title) {
  tft.fillScreen(TFT_BLACK);
  tft.drawRect(0, 0, 320, 240, TFT_DARKGREY);
  tft.setTextDatum(MC_DATUM);
  tft.setTextSize(2);
  tft.setTextColor(TFT_WHITE, TFT_BLACK);
  tft.drawString(title, 160, 16);
  tft.setTextSize(1);
}

void sysLineC(int y, const char *txt, uint16_t color) {
  tft.setTextDatum(MC_DATUM);
  tft.setTextSize(1);
  tft.setTextColor(color, TFT_BLACK);
  tft.drawString(txt, 160, y);
}

void sysLine(int y, const char *txt) { sysLineC(y, txt, TFT_LIGHTGREY); }

void drawProgress(uint32_t cur, uint32_t total) {
  static uint32_t lastPct = 999;
  uint32_t pct = total ? (cur * 100) / total : 0;
  if (pct == lastPct) return;
  lastPct = pct;
  tft.drawRect(20, 140, 280, 20, TFT_WHITE);
  tft.fillRect(22, 142, (276 * pct) / 100, 16, TFT_GREEN);
  char buf[8];
  snprintf(buf, sizeof(buf), "%u %%", (unsigned)pct);
  tft.fillRect(130, 166, 60, 12, TFT_BLACK);
  sysLineC(172, buf, TFT_WHITE);
}

void drawCross(int x, int y, uint16_t c) {
  tft.drawFastHLine(x - 10, y, 21, c);
  tft.drawFastVLine(x, y - 10, 21, c);
  tft.drawCircle(x, y, 4, c);
}

// ---------------- Blokkerende touch-hjelpere (meny/kalibrering) ----------------

void waitRelease() {
  uint32_t last = millis();
  while (millis() - last < TOUCH_RELEASE_MS + 20) {
    if (ts.touched()) last = millis();
    delay(5);
  }
}

// Ikke-blokkerende: true hvis stylusen nettopp trykket (venter til den løftes)
bool pollTap(int &px, int &py) {
  int x, y;
  if (!readTouch(x, y)) return false;
  delay(TOUCH_SETTLE_MS);
  if (!readTouch(x, y)) return false;
  px = x; py = y;
  waitRelease();
  return true;
}

// Venter på et trykk. timeoutMs = 0: vent for alltid. false ved timeout.
bool waitTap(int &px, int &py, uint32_t timeoutMs) {
  waitRelease();
  uint32_t t0 = millis();
  while (!timeoutMs || millis() - t0 < timeoutMs) {
    if (pollTap(px, py)) return true;
    delay(10);
  }
  return false;
}

// Ja/nei-spørsmål med to knapper nederst. true = venstre (ja).
bool askYesNo(const char *yes, const char *no) {
  drawButton(20, 190, 130, 36, yes, TFT_GREEN);
  drawButton(170, 190, 130, 36, no, TFT_LIGHTGREY);
  int x, y;
  while (waitTap(x, y, 120000)) {
    if (inButton(x, y, 20, 190, 130, 36)) return true;
    if (inButton(x, y, 170, 190, 130, 36)) return false;
  }
  return false;
}

// ---------------- Touch-kalibrering ----------------

bool loadCalibration() {
  int16_t x1 = prefs.getShort("calx1", INT16_MIN);
  if (x1 == INT16_MIN) return false;
  calRawX1 = x1;
  calRawX2 = prefs.getShort("calx2", TS_MAXX);
  calRawY1 = prefs.getShort("caly1", TS_MINY);
  calRawY2 = prefs.getShort("caly2", TS_MAXY);
  calPx1 = CAL_X1; calPx2 = CAL_X2; calPy1 = CAL_Y1; calPy2 = CAL_Y2;
  return true;
}

void saveCalibration() {
  prefs.putShort("calx1", calRawX1);
  prefs.putShort("calx2", calRawX2);
  prefs.putShort("caly1", calRawY1);
  prefs.putShort("caly2", calRawY2);
}

// Vent på trykk, la stylusen sette seg, og ta snitt av rå-målinger
bool readRawAvg(int &rx, int &ry) {
  for (;;) {
    if (ts.touched() && ts.getPoint().z >= TOUCH_Z_MIN) break;
    delay(5);
  }
  delay(80);
  long sx = 0, sy = 0;
  int n = 0;
  for (int i = 0; i < 40 && n < 16; i++) {
    TS_Point p = ts.getPoint();
    if (p.z >= TOUCH_Z_MIN) { sx += p.x; sy += p.y; n++; }
    delay(8);
  }
  waitRelease();
  if (n < 8) return false;
  rx = sx / n;
  ry = sy / n;
  return true;
}

void calibrateTouch() {
  for (;;) {
    sysScreen("KALIBRERING");
    sysLine(100, "Trykk midt i det gule krysset");
    sysLine(114, "med stylusen (to kryss)");
    drawCross(CAL_X1, CAL_Y1, TFT_YELLOW);
    waitRelease();
    int rx1, ry1, rx2, ry2;
    if (!readRawAvg(rx1, ry1)) continue;
    drawCross(CAL_X1, CAL_Y1, TFT_DARKGREY);
    drawCross(CAL_X2, CAL_Y2, TFT_YELLOW);
    if (!readRawAvg(rx2, ry2)) continue;
    Serial.printf("Kalibrering raa: (%d,%d) (%d,%d)\n", rx1, ry1, rx2, ry2);
    if (abs(rx2 - rx1) < 800 || abs(ry2 - ry1) < 800) {
      sysLineC(140, "Ugyldig maling - prov igjen", TFT_RED);
      delay(1500);
      continue;
    }
    calRawX1 = rx1; calRawX2 = rx2; calRawY1 = ry1; calRawY2 = ry2;
    calPx1 = CAL_X1; calPx2 = CAL_X2; calPy1 = CAL_Y1; calPy2 = CAL_Y2;

    // Test: tegn med stylusen, bekreft med OK. Uten OK innen 25 s: kalibrer på nytt.
    sysScreen("TEST");
    sysLine(40, "Tegn med stylusen - treffer prikkene?");
    sysLine(54, "OK = lagre   Igjen = kalibrer pa nytt");
    drawButton(10, 196, 90, 36, "Igjen", TFT_ORANGE);
    drawButton(220, 196, 90, 36, "OK", TFT_GREEN);
    waitRelease();
    uint32_t t0 = millis();
    bool redo = true;
    while (millis() - t0 < 25000) {
      int x, y;
      if (readTouch(x, y)) {
        if (inButton(x, y, 220, 196, 90, 36)) { waitRelease(); redo = false; break; }
        if (inButton(x, y, 10, 196, 90, 36))  { waitRelease(); break; }
        tft.fillCircle(x, y, 2, TFT_CYAN);
      }
      delay(5);
    }
    if (!redo) { saveCalibration(); return; }
  }
}

// ---------------- WiFi ----------------

const char *hostName() {
  switch (myRole) {
    case P1_ATTACK: return "cyd-p1-angrep";
    case P1_FLEET:  return "cyd-p1-forsvar";
    case P2_ATTACK: return "cyd-p2-angrep";
    case P2_FLEET:  return "cyd-p2-forsvar";
    default:        return "cyd-battleships";
  }
}

// Kobler til lagret WiFi (satt opp via WiFi-oppsett). ESP-NOW slås av — omstart etterpå.
bool wifiConnect(uint32_t timeoutMs) {
  esp_now_deinit();
  WiFi.mode(WIFI_STA);
  WiFi.setHostname(hostName());
  WiFi.begin();
  uint32_t t0 = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - t0 < timeoutMs) delay(200);
  return WiFi.status() == WL_CONNECTED;
}

// Eget WiFi-nett for oppsett fra mobil (WiFiManager). Lagrer nettverket i enheten — aldri i koden.
bool wifiPortal() {
  esp_now_deinit();
  sysScreen("WIFI-OPPSETT");
  sysLine(56, "1. Koble mobilen til WiFi-nettet:");
  sysLineC(76, WIFI_AP_NAME, TFT_YELLOW);
  sysLine(100, "2. Siden apner seg (ellers: 192.168.4.1)");
  sysLine(116, "3. Velg hjemmenettet og skriv passord");
  sysLineC(150, "Avbrytes automatisk etter 3 minutter", TFT_DARKGREY);
  WiFiManager wm;
  wm.setConfigPortalTimeout(180);
  wm.setHostname(hostName());
  bool ok = wm.startConfigPortal(WIFI_AP_NAME);
  sysScreen("WIFI-OPPSETT");
  sysLineC(110, ok ? "Tilkoblet og lagret!" : "Ikke satt opp", ok ? TFT_GREEN : TFT_RED);
  delay(1500);
  return ok;
}

// Kobler til, og tilbyr WiFi-oppsett hvis det ikke går
bool ensureWifi() {
  sysScreen("WIFI");
  sysLine(110, "Kobler til WiFi...");
  if (wifiConnect(15000)) return true;
  sysScreen("WIFI");
  sysLineC(90, "Fant ikke lagret WiFi-nett.", TFT_ORANGE);
  sysLine(106, "Sette opp WiFi fra mobilen na?");
  if (!askYesNo("Sett opp", "Avbryt")) return false;
  return wifiPortal();
}

void restartNow(const char *why) {
  sysScreen("OMSTART");
  sysLine(110, why);
  delay(1500);
  ESP.restart();
}

// ---------------- OTA fra GitHub Releases ----------------

String releaseUrl(const char *file) {
  return String("https://github.com/") + OTA_REPO + "/releases/latest/download/" + file;
}

// Liten tekstfil (version.txt). NB: setInsecure = TLS uten sertifikatsjekk (se README).
String httpGetText(const String &url) {
  WiFiClientSecure client;
  client.setInsecure();
  HTTPClient http;
  http.setFollowRedirects(HTTPC_FORCE_FOLLOW_REDIRECTS);
  http.setTimeout(15000);
  if (!http.begin(client, url)) return "";
  int code = http.GET();
  String body = code == 200 ? http.getString() : "";
  http.end();
  Serial.printf("GET %s -> %d\n", url.c_str(), code);
  body.trim();
  return body.length() <= 32 ? body : "";
}

void otaFromGitHub() {
  if (!ensureWifi()) { restartNow("Ingen WiFi - avbrutt"); return; }
  sysScreen("OPPDATERING");
  sysLine(100, "Sjekker GitHub...");
  String latest = httpGetText(releaseUrl(OTA_VER_NAME));
  sysScreen("OPPDATERING");
  char buf[64];
  snprintf(buf, sizeof(buf), "Installert: %s", FW_VERSION);
  sysLine(70, buf);
  if (latest.length() == 0) {
    sysLineC(100, "Fant ingen release paa GitHub", TFT_RED);
    sysLineC(116, OTA_REPO, TFT_DARKGREY);
    delay(3500);
    restartNow("Avbrutt");
    return;
  }
  snprintf(buf, sizeof(buf), "Siste release: %s", latest.c_str());
  sysLineC(86, buf, TFT_YELLOW);
  if (latest == FW_VERSION) sysLineC(110, "Du har allerede nyeste versjon.", TFT_GREEN);
  else sysLine(110, "Installer na? (tar ca. 1 minutt)");
  if (!askYesNo(latest == FW_VERSION ? "Installer likevel" : "Oppdater", "Avbryt")) {
    restartNow("Avbrutt");
    return;
  }

  sysScreen("OPPDATERER");
  sysLineC(100, "Laster ned - ikke slaa av!", TFT_ORANGE);
  WiFiClientSecure client;
  client.setInsecure();
  httpUpdate.setFollowRedirects(HTTPC_FORCE_FOLLOW_REDIRECTS);
  httpUpdate.rebootOnUpdate(false);
  httpUpdate.onProgress([](int cur, int total) { drawProgress(cur, total); });
  t_httpUpdate_return r = httpUpdate.update(client, releaseUrl(OTA_BIN_NAME));
  if (r == HTTP_UPDATE_OK) {
    restartNow("Oppdatert! Starter pa nytt...");
  } else {
    sysScreen("FEIL");
    sysLineC(100, "Oppdateringen feilet:", TFT_RED);
    sysLine(118, httpUpdate.getLastErrorString().c_str());
    Serial.printf("OTA-feil %d: %s\n", httpUpdate.getLastError(), httpUpdate.getLastErrorString().c_str());
    delay(5000);
    restartNow("Gammel versjon beholdes");
  }
}

// ---------------- Lokal opplasting fra Arduino IDE (nettverksport) ----------------

void localOta() {
  if (!ensureWifi()) { restartNow("Ingen WiFi - avbrutt"); return; }
  ArduinoOTA.setHostname(hostName());
  ArduinoOTA.onStart([]() {
    sysScreen("MOTTAR");
    sysLineC(100, "Firmware fra Arduino IDE...", TFT_ORANGE);
  });
  ArduinoOTA.onProgress([](unsigned int cur, unsigned int total) { drawProgress(cur, total); });
  ArduinoOTA.onEnd([]() { sysLineC(200, "Ferdig - starter pa nytt", TFT_GREEN); });
  ArduinoOTA.onError([](ota_error_t e) { sysLineC(200, "Feil under opplasting", TFT_RED); });
  ArduinoOTA.begin();

  sysScreen("LOKAL OPPLASTING");
  sysLine(60, "Arduino IDE: Verktoy > Port > nettverksport:");
  char buf[64];
  snprintf(buf, sizeof(buf), "%s  (%s)", hostName(), WiFi.localIP().toString().c_str());
  sysLineC(80, buf, TFT_YELLOW);
  sysLine(104, "Last opp som vanlig. Enheten starter");
  sysLine(118, "pa nytt automatisk nar den er ferdig.");
  drawButton(110, 190, 100, 36, "Avbryt", TFT_LIGHTGREY);
  waitRelease();
  for (;;) {
    ArduinoOTA.handle();   // ved vellykket opplasting starter ArduinoOTA enheten på nytt selv
    int x, y;
    if (pollTap(x, y) && inButton(x, y, 110, 190, 100, 36)) break;
    delay(5);
  }
  restartNow("Avbrutt");
}

// ---------------- Systemmeny ----------------

const char *roleLabel() {
  switch (myRole) {
    case P1_ATTACK: return "P1 Angrep";
    case P1_FLEET:  return "P1 Forsvar";
    case P2_ATTACK: return "P2 Angrep";
    case P2_FLEET:  return "P2 Forsvar";
    default:        return "ingen";
  }
}

void systemMenu() {
  for (;;) {
    sysScreen("SYSTEM");
    char info[64];
    snprintf(info, sizeof(info), "Versjon %s  -  Rolle: %s", FW_VERSION, roleLabel());
    sysLine(36, info);
    drawButton(10, 50, 145, 44, "Se etter oppdatering", TFT_GREEN);
    drawButton(165, 50, 145, 44, "Opplasting fra IDE", TFT_CYAN);
    drawButton(10, 102, 145, 44, "Kalibrer touch", TFT_YELLOW);
    drawButton(165, 102, 145, 44, "WiFi-oppsett", TFT_SKYBLUE);
    drawButton(10, 154, 145, 44, "Bytt rolle", TFT_ORANGE);
    drawButton(165, 154, 145, 44, "Tilbake", TFT_LIGHTGREY);
    sysLineC(220, WiFi.macAddress().c_str(), TFT_DARKGREY);

    int x, y;
    if (!waitTap(x, y, 60000)) break;                         // ingen trykk på 1 min: tilbake
    if (inButton(x, y, 10, 50, 145, 44))   otaFromGitHub();   // starter på nytt
    else if (inButton(x, y, 165, 50, 145, 44)) localOta();   // starter på nytt
    else if (inButton(x, y, 10, 102, 145, 44)) calibrateTouch();
    else if (inButton(x, y, 165, 102, 145, 44)) { wifiPortal(); restartNow("WiFi-oppsett ferdig"); }
    else if (inButton(x, y, 10, 154, 145, 44)) {
      sysScreen("BYTT ROLLE");
      sysLine(100, "Glemme rollen og velge pa nytt?");
      if (askYesNo("Ja", "Nei")) { prefs.remove("role"); restartNow("Velg ny rolle etter omstart"); }
    }
    else if (inButton(x, y, 165, 154, 145, 44)) break;
  }
  waitRelease();
  if (myRole == ROLE_NONE) showRoleSelect();
  else if (gameOver) showGameOver();
  else drawBoard();
}
