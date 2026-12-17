#include "protocol.h"
#include <WiFi.h>
#include <esp_now.h>
#include <esp_wifi.h>

static const uint8_t BCAST_MAC[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};

bool espnowBegin() {
  WiFi.mode(WIFI_STA);
  WiFi.disconnect();
  // Fast kanal på alle 4 enheter (ellers kan en enhet som nettopp var på WiFi ligge på en annen kanal)
  esp_wifi_set_promiscuous(true);
  esp_wifi_set_channel(ESPNOW_CHANNEL, WIFI_SECOND_CHAN_NONE);
  esp_wifi_set_promiscuous(false);
  if (esp_now_init() != ESP_OK) return false;
  esp_now_peer_info_t peer = {};
  memcpy(peer.peer_addr, BCAST_MAC, 6);
  peer.channel = 0;        // følger gjeldende WiFi-kanal (alle enheter samme)
  peer.encrypt = false;
  return esp_now_add_peer(&peer) == ESP_OK;
}

void espnowSend(const Message &m) {
  esp_now_send(BCAST_MAC, (const uint8_t *)&m, sizeof(m));
}
