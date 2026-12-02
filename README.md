# Mouseterpiece Lab

以滑鼠移動、點擊、滾輪與停留資料即時繪製軌跡，再透過 Cloudflare Workers AI Img2Img 將軌跡轉譯成藝術作品。Express 後端保管供應商 API Key；瀏覽器不會直接呼叫 Cloudflare 或 Gemini。

## 環境需求

- Node.js 18 或更新版本（使用內建 `fetch`）
- Cloudflare Workers AI 帳號與 API Token
- Gemini 為選用供應商，需另外準備 Gemini API Key
- 初次載入頁面時，Tailwind CSS 與字型由 CDN 載入，需有網路連線

## 安裝與啟動

在專案根目錄執行：

```sh
npm install
```

若尚未有 `.env`，從範本建立：

```sh
cp .env.example .env
```

編輯 `.env` 填入服務憑證：

```env
PORT=3000
EXPORT_DIR=./exports
CF_ACCOUNT_ID=你的_Cloudflare_Account_ID
CF_API_TOKEN=你的_Cloudflare_API_Token
CF_MODELS=@cf/black-forest-labs/flux-2-klein-4b,@cf/black-forest-labs/flux-2-klein-9b,@cf/black-forest-labs/flux-2-dev
CF_DEFAULT_MODEL=@cf/black-forest-labs/flux-2-klein-4b
GEMINI_API_KEY=選填的_Gemini_API_Key
PUBLIC_MODE=false
TURNSTILE_SITE_KEY=
TURNSTILE_SECRET_KEY=
PUBLIC_HOSTNAME=your-public-hostname.example.com
PUBLIC_DAILY_GENERATION_LIMIT=5
PUBLIC_GENERATION_COOLDOWN_SECONDS=60
PUBLIC_GALLERY_ENABLED=false
```

預設的 `EXPORT_DIR=./exports` 會把結果存到 `server.js` 同層的 `exports` 資料夾；相對路徑以 `server.js` 所在目錄為基準，不受啟動伺服器時所在的終端機目錄影響。按下「下載實驗結果資料夾」時，Express 會在該路徑建立下一個編號資料夾，並將 PNG 與紀錄 JSON 一起寫入。若 `.env` 已存在，請只新增或更新 `EXPORT_DIR`；若要使用專案內的畫廊，請把它設為 `./exports`。從 Windows 複製來的 `.\exports` 也會在 macOS 自動正規化。不要覆蓋原有憑證。修改環境設定後需重新啟動伺服器。

啟動伺服器：

```sh
npm start
```

依終端機顯示的網址開啟應用程式，預設為 <http://localhost:3000>。`.env` 已列入 `.gitignore`，請勿提交 API Token 或 API Key。

### 公開體驗模式

若要讓任何人都能開啟網站、但不要求帳號登入，請先在 Cloudflare 建立 Turnstile widget，將網站網域加入允許清單，並在 `.env` 設定：

- `PUBLIC_MODE=true`
- `TURNSTILE_SITE_KEY` 與 `TURNSTILE_SECRET_KEY`：Turnstile widget 的 site key 與 secret key。Secret 只放在伺服器 `.env`。
- `PUBLIC_HOSTNAME`：對外使用的完整主機名稱，不含 `https://` 或路徑。
- `PUBLIC_DAILY_GENERATION_LIMIT`：全站每日生圖次數上限，預設 5；每次生成與每次迭代都計 1 次。次數在 UTC 午夜重設，額度狀態會保存在本機忽略檔案中。
- `PUBLIC_GENERATION_COOLDOWN_SECONDS`：同一訪客兩次生圖間隔，預設 60 秒；安全驗證每個 IP 每分鐘最多嘗試 10 次。
- `PUBLIC_GALLERY_ENABLED`：公開模式預設 `true`，以唯讀方式公開 `EXPORT_DIR` 中所有符合畫廊格式的作品與紀錄；設為 `false` 可隱藏畫廊。公開模式一律停用伺服器端匯出，訪客生成的圖片不會自動保存。公開畫廊會顯示作品圖片、提示詞與實驗參數，沒有逐件挑選功能。

公開模式會要求每次生圖先完成 Turnstile，並將伺服器綁定至 `127.0.0.1`。接著以 Cloudflare Tunnel 將對外主機名稱轉送到本機伺服器，例如 `http://127.0.0.1:3333`；不需在路由器開啟入站埠。電腦與伺服器必須保持運作。請勿把 Turnstile secret 或供應商 API 金鑰放到前端或提交至 Git。

這些應用程式端限制可降低濫用，但不能取代供應商帳戶的配額或使用限制；生圖失敗的請求也會占用每日額度。若要公開展示作品，請先整理 `EXPORT_DIR`，確認其中所有內容都可公開，再啟用畫廊。

## 專案結構

```text
.
├── public/
│   ├── index.html    # 畫布、互動控制、前端生圖流程
│   ├── gallery.html  # 畫廊頁面
│   ├── gallery.js    # 作品篩選與參數展示
│   └── prompts.json  # 各主題與畫風的 Prompt 描述
├── exports/          # 本機作品資料，每件作品一個編號資料夾（內容不納入 Git）
├── server.js         # Express 靜態服務、生圖與實驗資料匯出 API
├── .env.example      # 環境變數範本
├── .gitignore
├── package.json
└── package-lock.json
```

## UI 操作

1. 記錄預設為停止。點擊左側畫布讓它取得鍵盤焦點，再按 **Enter** 開始／停止記錄；也可使用工具列按鈕。即時參數 HUD 顯示統計與記錄起訖時間。
2. 記錄開始後，在畫布移動滑鼠、點擊、使用滾輪或停留。
3. 右側可調整軌跡映射、畫風與主題。自動產生的英文 Prompt 和中文摘要會同步更新。
4. 可直接編輯 Prompt；編輯後自動同步會暫停。按「重新同步數據」可捨棄手動修改並重新產生 Prompt。
5. 選擇生圖供應商；使用 Cloudflare 時再選擇模型，按「開始轉譯生圖」。生成結果可切換為畫布、AI 結果或左右對比。
6. 按「再次迭代轉譯」會把上一張生成圖片送回目前選取的供應商，並在提示詞中加入進一步精煉指示。
7. 「複製紀錄」可複製 JSON 紀錄；「下載實驗結果資料夾」會在 `EXPORT_DIR` 中建立編號資料夾，內含目前選取的 AI 圖片或軌跡 PNG，以及記錄 JSON。紀錄包含起訖時間、滑鼠統計、目前參數、Prompt、模型與各次生成歷程。
8. 從首頁右上方醒目的「作品畫廊」按鈕進入美術館頁面，可用風格和主題篩選作品，點選畫框查看轉譯過的作品參數。畫廊以酒紅展牆和金色畫框呈現，底部固定的原創幾何觀展人物、紅絨繩與版權文字會隨頁面捲動保持在前景；作品區保留底部空間，避免最後一排被前景遮住。
9. 「清除畫布」會重設軌跡、統計與本次記錄時間，不會刪除已生成作品。

## 畫布與 Prompt 參數

| 參數 | 範圍／選項 | 對畫布或生成結果的影響 |
| --- | --- | --- |
| 移動距離 → 色相 | 2,000–50,000 px | 移動距離累積到此值時，色相從起始色相映射到結束色相。距離門檻越小，色彩越快走完整段色相；此色彩也會映射成 Prompt 的主色調描述。 |
| 起始／結束色相 | 0–360° | 設定軌跡色彩漸變的兩端，並影響 Prompt 的色彩描述。 |
| 點擊門檻 | 5–100 次 | 點擊數達門檻後，Prompt 會把所選點擊意象描述為密集、繁忙的元素；未達門檻時以較含蓄的方式帶入。 |
| 點擊意象 | 星點、幾何碎片、繁複紋理、紙片與落葉 | 變更 Prompt 中與點擊及繁忙感相關的視覺意象。 |
| 滾輪煩躁閾值 | 50–300 | 單次滾動幅度達閾值，或在短時間內快速滾動且幅度超過閾值一半，會被歸為「煩躁、趕工」。較高閾值較不容易觸發此狀態。Prompt 依快速與慢速滾輪累積狀態選擇高張力、沉靜或平靜氛圍。 |
| 停留思考門檻 | 0.5–5.0 秒 | 游標停留達門檻後，畫布繪製思考光暈，並將該次停留計為一個熱點。Prompt 會據熱點加入柔和焦點意象。 |
| 藝術家畫風 | 下拉選單 | 決定 Prompt 中的媒材、筆觸與風格描述。 |
| 主題大分類 | 下拉選單 | 決定 Prompt 的主題，例如風景、肖像、靜物、建築或抽象構圖。 |
| Cloudflare 模型 | 由 `CF_MODELS` 設定 | 決定使用哪一個 Cloudflare Workers AI 圖像模型。下拉選單由後端讀取 `.env` 清單；`CF_DEFAULT_MODEL` 決定初始選取項目。 |

### 自動 Prompt 的行為

- Prompt 的文字模板放在 [`public/prompts.json`](./public/prompts.json)，主題和畫風用穩定 ID 對應到描述；前端選單的 `value` 必須與 JSON key 相同。可在該 JSON 為主題補充具體物件、構圖與辨識細節，或調整畫風的媒材與筆觸描述，不必修改 `server.js`。
- 自動 Prompt 會組合 JSON 中的主題、畫風、品質與滑鼠意象描述，以及即時色相、點擊、滾輪與停留資料。靜物範本明確指定物件種類、數量和擺放方式。
- 手動編輯 Prompt 後，畫布資料仍會繼續記錄，但不會覆寫使用者正在編輯的文字。
- 按「重新同步數據」會以目前累積數據和選項重新產生 Prompt，並恢復自動同步。
- 記錄開始與停止時間會以本機時區顯示，並以 ISO 8601 格式寫入匯出的 JSON；暫停再開始會另外記錄一段，保留整次實驗的起訖時間與各段時間。

## 生圖供應商與模型設定

### Cloudflare Workers AI（預設）

前端「選擇生圖模型來源」選擇 **Cloudflare Workers AI**，再從下方模型選單選擇模型。`.env` 中：

- `CF_ACCOUNT_ID`：Cloudflare Account ID
- `CF_API_TOKEN`：具備 Workers AI 使用權限的 API Token
- `CF_MODELS`：逗號分隔的模型 ID allowlist，會顯示在前端下拉選單
- `CF_DEFAULT_MODEL`：預設模型 ID，必須包含在 `CF_MODELS` 中

模型 endpoint 會依前端選項呼叫 `/ai/run/{modelId}`。目前範本預設列出可接收參考圖片、適合此專案 Img2Img/迭代流程的 FLUX.2：

- `@cf/black-forest-labs/flux-2-klein-4b`：快速蒸餾模型，固定 4 步。
- `@cf/black-forest-labs/flux-2-klein-9b`：較大的 Klein 版本，固定 4 步。
- `@cf/black-forest-labs/flux-2-dev`：高細節 FLUX.2，支援多張參考圖片。

這三種模型使用 **multipart/form-data**，不是舊版 SD Img2Img 使用的 JSON 整數陣列。後端將來源圖片以 `input_image_0` 欄位傳送；前端會先縮放至最大邊長 511 px，符合 FLUX.2 Klein 參考圖片小於 512×512 的限制。迭代時以上一張生成圖片作為下一次 `input_image_0`。

FLUX.2 Klein 固定 4 步，不接受 `steps` 或 `strength`；本專案不顯示無效的 Strength 滑桿。前端傳送 `guidance: 7.5`，模型依文字 Prompt 和參考圖片編輯。Cloudflare 回傳內容可能是包含 Base64 `image` 欄位的 JSON，或二進位圖片；後端會辨識兩種格式並轉成 Data URL，再交給前端顯示及迭代。

### Workers AI 圖像模型選項與相容性

| 模型 | 目前狀態／能力 | 適合本專案 |
| --- | --- | --- |
| `@cf/black-forest-labs/flux-2-klein-4b` | 現行；多參考圖生成/編輯，固定 4 步 | 是，預設 |
| `@cf/black-forest-labs/flux-2-klein-9b` | 現行；多參考圖生成/編輯，固定 4 步 | 是 |
| `@cf/black-forest-labs/flux-2-dev` | 現行；多參考圖生成/編輯 | 是 |
| `@cf/black-forest-labs/flux-1-schnell` | 現行文字生圖；只接受 Prompt 與 Steps，不接收參考圖 | 否，無法維持此專案的軌跡 Img2Img/迭代 |
| SDXL Base、SDXL Lightning、DreamShaper 8 LCM、SD v1.5 Inpainting | 官方頁面標示已於 2026-11-20 Deprecated | 不建議新專案使用 |
| Leonardo Lucid Origin、Phoenix | Workers AI 上的合作夥伴圖像模型，非開源模型 | 不列入預設 Img2Img 清單 |

Workers AI 模型目錄會變動；Cloudflare 頁面上的「開源模型」也可能受模型本身授權條款限制，請另查模型頁的 Terms/License。此專案的選單是 `.env` 中**自行配置的模型清單**，不是即時向 Cloudflare 查詢帳號可用模型。將相容的 Workers AI 模型 ID 加入 `CF_MODELS` 後，重新啟動伺服器即可在 UI 切換，無須改 `server.js`。

官方資料：[Workers AI 模型目錄](https://developers.cloudflare.com/workers-ai/models/)、[FLUX.2 Klein 4B](https://developers.cloudflare.com/workers-ai/models/flux-2-klein-4b/)、[FLUX.2 Klein 4B multipart 用法與參考圖限制](https://developers.cloudflare.com/changelog/post/2026-01-15-flux-2-klein-4b-workers-ai/)、[FLUX.2 Klein 9B](https://developers.cloudflare.com/workers-ai/models/flux-2-klein-9b/)、[FLUX.2 Dev](https://developers.cloudflare.com/workers-ai/models/flux-2-dev/)、[FLUX.1 Schnell](https://developers.cloudflare.com/workers-ai/models/flux-1-schnell/).

### Gemini（選用）

在供應商選單選擇 **Gemini Img2Img**，並在 `.env` 設定 `GEMINI_API_KEY`。目前 Gemini 模型名稱 `gemini-3.1-flash-image` 及其 API 呼叫設定在 [server.js](./server.js)。

Gemini 使用輸入圖片與文字指示生成圖片；目前不使用 Cloudflare 的 Strength、Steps 或 Guidance 參數。未設定 `GEMINI_API_KEY` 時，後端會回傳設定錯誤，不會改用其他供應商。

## API 介面

### `GET /api/gallery`

掃描 `EXPORT_DIR` 內的數字資料夾，回傳作品圖片網址與畫廊展示所需的整理後參數。畫廊將風格、主題、模型、互動數據和 Prompt 轉成易讀欄位，不直接顯示原始 JSON。

### `GET /api/gallery/:folderName/:fileName`

讀取編號資料夾中的 PNG 圖片。路徑只接受數字資料夾與專案產生的圖片命名格式。

### `POST /api/export`

接收目前實驗紀錄和 PNG Data URL，並在 `EXPORT_DIR` 中建立編號資料夾。編號從 `01` 開始，以現有數字資料夾的最大編號加一；例如已有 `19` 就建立 `20`。資料夾內包含：

- `mouseterpiece_ai_passN.png` 或 `mouseterpiece_trajectory.png`：沿用畫作原有命名。
- `mouseterpiece_record_<timestamp>.json`：匯出的參數、記錄時間、Prompt 與生成歷程。

若未設定 `EXPORT_DIR`，預設使用專案根目錄的 `exports`。路徑無法寫入或圖片格式錯誤時，API 會回傳明確錯誤訊息。匯出路徑是伺服器端路徑；使用本機 `npm start` 時，就是本機電腦上的設定路徑。`exports/` 的生成內容已列入 `.gitignore`。

`POST /api/generate` 接受 JSON：

```json
{
  "provider": "cloudflare",
  "modelId": "@cf/black-forest-labs/flux-2-klein-4b",
  "imageBase64": "data:image/png;base64,...",
  "prompt": "A serene landscape...",
  "negativePrompt": "",
  "guidance": 7.5
}
```

`modelId` 必須在 `CF_MODELS` 清單中；未提供時使用 `CF_DEFAULT_MODEL`。Cloudflare FLUX.2 會把圖片作為 multipart `input_image_0` 參考圖傳遞；`strength` 和 `steps` 不適用於 Klein。

成功時回傳：

```json
{
  "imageUrl": "data:image/png;base64,..."
}
```

後端使用 `express.json({ limit: '10mb' })`；輸入可以是 Data URL 或純 Base64。未設定供應商憑證、輸入不合法、上游 API 錯誤或請求過大時，會回傳適當 HTTP 狀態碼及 JSON 錯誤訊息。

## 驗證範圍與注意事項

- 前端 HTML/JavaScript 語法、靜態頁面載入、API 輸入驗證及缺少 Cloudflare 設定時的錯誤回應已做本機檢查。
- 舊的 SD v1.5 Img2Img 請求曾回傳 HTTP 403，這不能證明目前 FLUX.2 模型在該帳號可用。是否有權限仍需使用目前選定模型實際呼叫確認；若回傳 403，請檢查 Cloudflare 帳號/Workers AI 權限或改用已設定 API Key 的 Gemini。
- 真正的圖片生成仍需有效供應商憑證與可用額度；本次無法驗證成功生成品質。
- 若頁面無法載入樣式或字型，請確認瀏覽器可連線到 Tailwind CSS 與 Google Fonts CDN。
