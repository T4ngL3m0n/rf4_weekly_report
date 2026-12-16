# RF4 週榜紀錄

定時抓取 [Russian Fishing 4 官網](https://rf4game.com)的週榜，存進 Google Sheets，並提供可搜尋的網頁。

官網每種魚只顯示前 5 名，被擠下去的紀錄就看不到了。這個專案會把抓取時看到的每一筆都留下來，方便回頭查哪些魚餌、地點上過榜。

整套跑在 Google Apps Script 上，不需要自己的伺服器。本專案為非官方工具，與遊戲官方無關。

## 功能

- 每 10 分鐘抓取 11 個區域：GL、RU、DE、US、FR、CN、PL、KR、JP、EN、ID
- 依魚種、魚餌、玩家、地點、時間篩選，可只看目前在榜或達 trophy 的紀錄
- 魚餌與魚種統計
- 「冠軍重量」分頁：查各魚種的 trophy 與藍冠重量
- 魚名、地圖名、區域名中英切換，支援深色模式與手機
- 自動清除舊資料，預設保留 4 週（含本週）

## 檔案

| 路徑 | 內容 |
|---|---|
| `apps_script/Config.gs` | 所有可調整的設定 |
| `apps_script/Scraper.gs` | 抓取與解析官網頁面 |
| `apps_script/Main.gs` | `setup`、`poll`、`pruneOldWeeks` 與 Sheet 存取 |
| `apps_script/WebApp.gs` | 網頁的後端 |
| `apps_script/ReadCache.gs` | 網頁資料的伺服器快取 |
| `apps_script/Index.html`、`Client.html` | 網頁介面與前端邏輯 |
| `apps_script/FishData.html`、`MapData.html` | 由 CSV 產生，請勿手動修改 |
| `rf4_冠_重量_中英.csv` | 魚種中英文名稱、trophy 與藍冠重量 |
| `rf4_地圖_中英.csv` | 地圖中英文名稱與排列順序 |
| `tools/build_game_data.py` | 從 CSV 產生 `FishData.html`、`MapData.html` |
| `tests/` | 測試 |
| `CHANGELOG.md` | 更新紀錄 |

## 安裝

1. 建立一份 Google 試算表，開啟「擴充功能 → Apps Script」。
2. 把 `apps_script/` 的檔案全部加進專案，檔名要一致（編輯器會自動加上副檔名）。
3. 執行一次 `setup` 並完成授權。它會替 GL 以外的每個區域各建一份試算表，並建立排程。
4. 執行一次 `poll`，確認執行記錄出現 `poll ok`。
5. 「部署 → 新增部署作業 → 網頁應用程式」，執行身分選自己，存取權依需求設定。

## 更新

- 覆蓋有變動的檔案。改到網頁或 `WebApp.gs` 時，要在「管理部署作業」選「新版本」才會生效。
- 改了 `POLL_INTERVAL_MINUTES` 或 `PRUNE_HOUR` 後，要重新執行 `setup`。

## 常用設定（`Config.gs`）

| 設定 | 預設 | 說明 |
|---|---|---|
| `REGIONS` | 11 區 | 要抓取的區域 |
| `POLL_INTERVAL_MINUTES` | 10 | 抓取間隔，只能是 1、5、10、15、30 |
| `RETENTION_WEEKS` | 4 | 保留週數（含本週），最少 2。刪除後無法復原 |
| `PRUNE_HOUR` | 4 | 每天清除舊資料的時段（台北時間需配合專案時區設定） |

## 更新魚種或地圖資料

編輯 CSV 後重新產生，再把兩個 `.html` 貼回 Apps Script：

```bash
python3 tools/build_game_data.py
```

## 測試

Node 測試不需要安裝套件，Python 測試需要 `pytest`：

```bash
node --test tests/
python3 -m pytest tests
```

## 疑難排解

每次抓取的結果都記在主試算表的 `runs` 分頁。

| 狀況 | 可能原因 |
|---|---|
| `fetch failed (HTTP 302)` 或 `(challenge page)` | 官網的防機器人驗證沒通過，程式下次會重新驗證 |
| `fetch failed (HTTP 5xx)` | 官網本身有問題 |
| 「執行項目」裡沒有 `poll` | 觸發條件不見了，重新執行 `setup` |

## 授權

[Apache License 2.0](LICENSE)
