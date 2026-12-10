# ULDP — Ultra-Low-Latency Datagram Protocol

**ULDP** は、UDP 上で動作する **超低遅延・高信頼（順序保証・選択的再送・軽量フロー制御）・超軽量（低スペック MCU 対応）** の C99 通信プロトコル実装です。
IoT センサー、ロボット制御（1 kHz 制御ループ）、テレメトリ、ドローン・エッジデバイス間通信など、**パケットロス環境でも p99 遅延を極限まで抑えたい用途**向けに設計されています。

詳細な仕様は [docs/PROTOCOL_SPEC.md](docs/PROTOCOL_SPEC.md) を参照してください。

---

## 主な特徴

- **固定 16 バイト・4 バイト整列ワイヤーヘッダ**
  - 16 bit Session ID、16 bit Seq / Ack、**32 bit SACK ビットマップ**、8 bit 受信ウィンドウ (`Rwnd`)、16 bit ペイロード長、**CRC-16-CCITT** をわずか 16 バイトに集約。
  - ペイロードは常に 16 バイト境界から開始し、厳格アライメント MCU（Cortex-M0 / RISC-V）や DMA に適合。
- **1-RTT 選択的即時再送（SACK Fast Retransmit）**
  - 全 DATA/ACK フレームに 32 bit SACK ビットマップを常時埋め込み（追加ヘッダ 0 バイト）。
  - 順序外パケット受信時は即座に SACK を返送し、送信側は欠損パケット**のみ**を RTO タイムアウトを待たずに選択再送。
- **動的メモリ確保（`malloc`/`free`）完全ゼロ・コンパイル時固定 RAM**
  - `uldp_conn_t` は単一のフラット構造体（スタックまたは静的 `.bss` に配置可能）。
  - O(1) ビットマスク参照の固定リングバッファで、リアルタイム制御向けの決定論的実行時間を実現。
  - **Ultra-Tiny MCU 構成**（`WINDOW=8, MAX_PAYLOAD=256`）では **1 接続あたり 4,616 バイト（4.51 KB）**、コードサイズ **約 8.3 KB**（`-Os`, `.data=0, .bss=0`）。
- **ゼロコピー志向 API**
  - TX: `uldp_tx_alloc()` → スロットへ直接シリアライズ → `uldp_tx_commit()`（初回送信・再送ともにペイロードコピーゼロ）。
  - RX: `uldp_rx_peek()` → スロットを直接読み出し → `uldp_rx_consume()`。
- **浮動小数点（FPU）不要・OS 非依存コア**
  - コア実装（`src/uldp.c`）は標準 C99 の `<stdint.h>`, `<stdbool.h>`, `<stddef.h>`, `<string.h>` のみ使用。
  - RFC 6298 準拠の SRTT/RTTVAR/RTO 推定と軽量 AIMD 輻輳制御をすべて整数ビットシフト演算のみで実装。
  - Linux / POSIX 向けにノンブロッキング UDP アダプタ（`src/uldp_udp.c`, `IPTOS_LOWDELAY` + `poll()` イベント駆動）を同梱。

---

## 実測ベンチマーク結果

GCC 13.3 (`-O2 -std=c99`) / Linux x86_64 での実測値（`make bench` / `make test-mcu`）：

### 1. メモリ・コードサイズ
| プロファイル | RAM (`sizeof(uldp_conn_t)`) | コードサイズ (`.text`) | 動的確保 (`malloc`) |
| :--- | :---: | :---: | :---: |
| **Ultra-Tiny MCU** (`WINDOW=8, PAYLOAD=256, TINY_CRC`) | **4,616 B (4.51 KB)** | **8,502 B** (`-Os`) | **0 B** |
| **Linux / LAN Default** (`WINDOW=16, PAYLOAD=1200`) | **39,256 B (38.34 KB)** | **11,889 B** (`-O2`) | **0 B** |

### 2. CPU プロトコル処理オーバーヘッド（ゼロコピー TX + CRC-16 + RX デコード）
| ペイロード長 | 処理時間 / パケット | スループット |
| :--- | :---: | :---: |
| **32 B**（センサー / ロボット制御フレーム） | **367.8 ns** | **2.72 Mpps** |
| **256 B** | **1,957.0 ns** | **511.0 Kpps** |
| **1,024 B** | **7,432.7 ns** | **134.5 Kpps** |

### 3. Linux UDP ループバック実測（実ソケット通信）
- **64 B テレメトリ往復遅延（RTT, N=5,000）**: `min = 16 µs` / **`p50 = 16 µs`** / `p95 = 17 µs` / **`p99 = 41 µs`** / `max = 70 µs`
- **1,024 B 信頼性ストリーミング（N=20,000）**: **53,094 msg/s（434.9 Mbps グッドプット）**

### 4. 5% パケットロス・2 ms RTT 無線リンクでの 1 kHz テレメトリ遅延比較（N=1,000）
| 方式 | p50 | p95 | p99 | max | Fast Retx | RTO Retx |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **ULDP SACK Fast-Retx (`thresh=1`)** | **1.0 ms** | **4.0 ms** | **7.0 ms** | **9.0 ms** | 56 | **0** |
| **ULDP SACK Fast-Retx (`thresh=2`)** | **1.0 ms** | **5.0 ms** | **6.0 ms** | **10.0 ms** | 54 | **0** |
| 従来型 RTO ベースライン（min RTO 200 ms） | 11.0 ms | 388.0 ms | 399.0 ms | 401.0 ms | 0 | 52 |

→ 5% ロス環境でも **RTO タイムアウトゼロ** で回復し、**p99 テールレイテンシを約 57 倍改善**（399 ms → 7.0 ms）。

---

## ESP32 ⇄ サーバー（上り大量・下り軽量）最適化

ESP32 からサーバーへのデータ量が多い構成（センサー連続送信・音声・高速テレメトリ等）に合わせ、以下を実装しています。

1. **非対称 TX/RX バッファ（RAM 55% 削減）** ([uldp_config.h](include/uldp_config.h))
   - **ESP 側**: `ULDP_TX_WINDOW_SIZE=16, ULDP_TX_MAX_PAYLOAD=1024` / `ULDP_RX_WINDOW_SIZE=4, ULDP_RX_MAX_PAYLOAD=128` → **17.27 KB / 接続**（対称構成 38.34 KB から 55% 削減しつつ 16 スロット上りパイプラインを維持）
   - **サーバー側**: `ULDP_TX_WINDOW_SIZE=4, ULDP_TX_MAX_PAYLOAD=128` / `ULDP_RX_WINDOW_SIZE=16, ULDP_RX_MAX_PAYLOAD=1024` → **16.91 KB / ESP**（32 台同時接続でも約 540 KB、`malloc` ゼロ）
   - `SYN` / `SYN_ACK` 時に互いの受信上限を自動ネゴシエーションし、別プロファイル同士でもそのまま安全に通信できます。
2. **Wi-Fi 半二重向け 4:1 ACK コアレッシング（逆方向通信量 75% 削減）**
   - `uldp_config_server_uplink_rx()` は正常受信時に 4 パケットに 1 回（または最大 1.5 ms）に ACK を集約し、Wi-Fi エアタイム競合を削減します。
   - **パケットロス（順序外受信）や `ULDP_FLAG_FAST` 指定時は遅延 0 µs で即時 SACK** を返すため、低遅延な選択再送は維持されます。
3. **ESP32 専用 lwIP アダプタ & 再起動自動復帰**
   - [uldp_esp.h](include/uldp_esp.h) / [uldp_esp.c](src/uldp_esp.c): `esp_timer_get_time()`（1 µs 精度）+ lwIP ノンブロッキング UDP + `IPTOS_LOWDELAY`。
   - **重要**: ESP32 側で `esp_wifi_set_ps(WIFI_PS_NONE)`（Arduino なら `WiFi.setSleep(false)`）を設定することで、100〜300 ms のモデムスリープ遅延スパイクを排除できます。
   - サーバー側（[esp_multi_server.c](examples/esp_multi_server.c)）は `allow_reconnect = true` により、ESP が電源断・WDT リセットで再起動しても即座に再接続を受け入れます。

### 実測（異種非対称プロファイル間クロス UDP テスト: `make test-esp-asym`）
- **ESP 側 (`TX=16×1024B, RX=4×128B`)**: `17.27 KB RAM` / 3,000 × 1,000 B 上り送信（**458.7 Mbps**）+ 30 件のサーバー制御コマンド受信 + 再起動後自動再接続 PASS
- **サーバー側 (`TX=4×128B, RX=16×1024B`)**: `16.91 KB RAM` / 純 ACK 数 774 回（**ACK 集約比 3.88:1**）

---

## ディレクトリ構成

```text
uldp/
├── include/
│   ├── uldp_config.h          # コンパイル時サイズ設定（対称 / 非対称 TX・RX 設定）
│   ├── uldp.h                 # OS 非依存・malloc 不要のコア C99 API
│   ├── uldp_udp.h             # POSIX/Linux ノンブロッキング UDP アダプタ
│   └── uldp_esp.h             # ESP32（ESP-IDF / Arduino-ESP32）lwIP UDP アダプタ
├── src/
│   ├── uldp_crc.h             # 高速 CRC-16-CCITT（512B / 32B ニブルテーブル切替）
│   ├── uldp_wire.h            # エンディアン・アライメント安全な 16B ヘッダコーデック
│   ├── uldp.c                 # コアプロトコルエンジン本体
│   ├── uldp_udp.c             # POSIX UDP ソケット・単調増加クロック実装
│   └── uldp_esp.c             # ESP32 lwIP ソケット・esp_timer 実装
├── esp/components/uldp/
│   └── CMakeLists.txt         # ESP-IDF コンポーネント定義（非対称 ESP プロファイル済み）
├── tests/
│   ├── test_unit.c            # ユニット & カオステスト（15%ロス・順序逆転・重複・ビット破損）
│   ├── test_udp_integration.c # 実 Linux UDP ソケット統合テスト
│   └── test_esp_asym_peer.c   # ESP ⇄ Server 異種非対称プロファイル間実 UDP 相互接続テスト
├── bench/
│   └── bench_uldp.c           # CPU / RTT / スループット / ロス回復ベンチマーク
├── examples/
│   ├── esp_multi_server.c     # 複数 ESP32 同時収容 Linux UDP サーバー（malloc ゼロ）
│   ├── esp32_idf/             # ESP-IDF 上り大量送信 + 制御コマンド受信サンプル
│   ├── esp32_arduino/         # Arduino-ESP32 スケッチサンプル
│   ├── telemetry_server.c     # 1 kHz テレメトリ受信サンプル
│   └── telemetry_client.c     # 1 kHz ゼロコピー送信サンプル
├── docs/
│   └── PROTOCOL_SPEC.md       # RFC 風プロトコル仕様書
└── Makefile
```

---

## ビルド・テスト・ベンチマーク

```bash
# 全ターゲットのビルド（esp_multi_server 含む）
make all

# ユニット・カオステスト + 実 UDP 統合テスト実行
make test

# ESP ⇄ Server 非対称プロファイル間（別バイナリ同士）の実 UDP 相互接続テスト
make test-esp-asym

# AddressSanitizer + UndefinedBehaviorSanitizer でメモリ安全性を検証
make test-san

# 低スペック MCU 構成（4.5 KB RAM / 32B CRC テーブル / -Os）でテスト＆サイズ計測
make test-mcu

# レイテンシ・スループット・ロス回復ベンチマーク実行
make bench
```

### マルチ ESP サーバー起動例

```bash
./build/esp_multi_server 9000
```

---

## クイックスタート（C99 ゼロコピー API）

```c
#include "uldp.h"
#include "uldp_udp.h"

uldp_udp_t  udp;
uldp_conn_t conn; /* スタックまたは静的領域に配置（malloc 不要） */
uldp_config_t cfg;

uldp_config_low_latency(&cfg);
uldp_udp_open_client(&udp, "192.168.1.10", 9000);
uldp_init(&conn, &cfg, uldp_udp_send_cb, &udp);

/* 1-RTT 接続（事前共有セッションなら uldp_open_static() で 0-RTT も可） */
uldp_connect(&conn, 0x2026, 1, uldp_now_us());
while (uldp_get_state(&conn) != ULDP_STATE_ESTABLISHED) {
    uldp_udp_step(&udp, &conn, 2000);
}

/* ゼロコピー送信 */
uint8_t *slot = uldp_tx_alloc(&conn, 64, NULL);
if (slot) {
    /* slot へ直接センサー値を書き込み */
    slot[0] = 0x42;
    uldp_tx_commit(&conn, 64, ULDP_FLAG_FAST, uldp_now_us());
}

/* ゼロコピー受信 */
uint16_t rx_len = 0;
const uint8_t *rx = uldp_rx_peek(&conn, &rx_len, NULL);
if (rx) {
    /* rx[0..rx_len-1] を直接参照して処理 */
    uldp_rx_consume(&conn);
}
```
