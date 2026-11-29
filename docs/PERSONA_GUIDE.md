# 靈魂工程與客製指南（Persona Guide）

這份文件解析為什麼 `line-soul-bot` 的回覆不像一般 AI 機器人，並教你如何快速調校出一個在群組裡「自然到像真朋友」的專屬夥伴。

---

## 1. 為什麼一般 AI 機器人聽起來很假？

實戰調校後，我們發現讓 LINE 聊天機器人「一秒露餡」的 5 個致命問題，並把它們全部固化在 [`src/persona-engine.ts`](../src/persona-engine.ts) 的底層引擎中：

1. **一問一長篇＋Markdown 符號**：真人在 LINE 不會回你 `### 總結` 或 `**重點**`，而是分 1～3 則短句連發。引擎強制使用 `|||` 拆分短泡泡並由 `formatForLine()` 過濾殘餘 Markdown。
2. **毫秒級秒回**：系統會依字數自動補足 `1.8～4.5 秒` 的自然打字停頓（`TYPING_DELAY_ENABLED`），大幅消弭機械感。
3. **油膩的假裝很熟（記憶幻覺）**：沒有明確約束時，LLM 很愛亂編「你上次不是說喜歡吃拉麵嗎？」。引擎明確禁止腦補未出現的共同經歷，改以「自然分寸的好奇提問」延續話題。
4. **過度熱情與驚嘆號轟炸**：滿屏「太棒了！哈哈！✨🎉」讓人疲乏。每個模板都細緻定義了情緒克制度與符號禁忌。
5. **不知道自己長什麼樣**：透過自動看懂自己的 LINE 頭像（還記得上一張換掉的頭像）與狀態消息，當群友突然誇獎「欸你換頭像了」時，機器人真的接得上話！

---

## 2. 5 套內建模板選擇建議

| 模板 ID | 建議場景 | 泡泡節奏 | 預設溫度 | 關鍵詞 |
| :--- | :--- | :--- | :---: | :--- |
| `lazy-friend` | 日常閒聊群、生活陪伴 | `short-burst`（1~3 短泡） | `0.72` | 文靜、慵懶、細心、微吐槽 |
| `sharp-buddy` | 死黨群、實驗室／同學群 | `short-burst`（1~3 短泡） | `0.76` | 反應快、毒舌但靠譜、直球 |
| `calm-partner` | 專案群、讀書會、揪團討論 | `balanced`（1~2 泡） | `0.55` | 先講結論、俐落、去客服腔 |
| `midnight-radio` | 一對一傾訴、安靜小圈圈 | `short-burst`（1~3 短泡） | `0.74` | 溫柔傾聽、不說教、不灌雞湯 |
| `custom` | 完全自創角色 | `balanced` | `0.70` | 乾淨骨架、自由發揮 |

---

## 3. 快速微調範例（`config/persona.ts`）

你不需要重寫整個 Prompt——只要挑一個最接近的 `preset`，再覆寫想改的 2～3 個欄位即可：

```ts
export const USER_PERSONA_CONFIG = definePersona({
  preset: 'sharp-buddy',
  name: '學長',
  triggerKeywords: ['學長', '@bot', '/ai'],
  defaultStatusMessage: 'Paper 寫完了沒。',
  backgroundLore: '平常泡在實驗室伺服器機房旁邊喝美式咖啡，最愛看學弟妹 debug。',
  tools: {
    weather: true,
    news: true,
    twStocks: true,
    usStocks: true,
    twWatchlist: ['0050', '2330'],
    usWatchlist: ['NVDA', 'TSM', 'VOO'],
  },
  extraRules: [
    '聊到系統設計、分散式系統或論文寫作時，可以用資工圈自然的口語精準給建議，不要講官話。',
  ],
});
```

修改後執行：

```bash
npm run check && npm run deploy
```

約 10 秒即生效，不需要重建資料庫。

---

## 4. 免重部署的即時微調（LINE 私聊管理指令）

日常換外觀或狀態完全不用碰程式碼：
1. 在 **LINE Official Account Manager** 換新頭像後，最多 15 分鐘內自動看圖同步（或私聊輸入 `/sync-profile` 立刻觸發）。
2. 修改 LINE 官方帳號狀態消息後，私聊輸入 `/set-status 你的新狀態消息`（上限 20 字）即可即時更新記憶。
3. 輸入 `/persona` 可隨時確認線上跑的是哪一份靈魂設定與功能開關。
