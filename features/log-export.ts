import { ccf } from "~core/isolated/ccfolia-api"
import { showToast } from "~utils/isolated/toast"

export interface ExportMessage {
  id: string
  text: string
  name: string
  type: string
  color: string
  iconUrl: string
  channel: string
  channelName: string
  diceResult: string
  roll?: {
    result: string
    critical: boolean
    fumble: boolean
    success: boolean
    failure: boolean
    secret: boolean
  } | null
  edited?: boolean
  createdAt: number
  to: string | null
  toName: string
  imageUrl: string | null
}

interface LogExportSettings {
  // 일반
  sessionTitle: string
  subtitle: string
  gmAndPlayers: string
  showChannelName: boolean
  showTimestamp: boolean
  showLogDate: boolean
  showImageUrl: boolean
  embedImages: boolean
  mergeConsecutive: boolean
  cleanBlankLines: boolean

  // 필터
  channels: Record<string, boolean>
  includeWhispers: boolean
  includeDice: boolean
  includeSystem: boolean
  excludedSpeakers: Record<string, boolean>
  excludedMsgIndices: Record<number, boolean>
  showExcludedInPreview: boolean
  dateRangeStart: string
  dateRangeEnd: string
  textFilterExclude: string

  // 내보내기
  exportFormat: "htmlFile" | "htmlCode" | "plainText"
}

let isOpen = false
let rawMessages: ExportMessage[] = []
let roomName = ""
let activeTab: "general" | "filter" | "export" = "general"
let previewDebounce: ReturnType<typeof setTimeout> | null = null
let _logExportBusy = false

// 이미지 Base64 캐시 (iconUrl/imageUrl → data:image/... URI)
let _imageBase64Cache: Record<string, string | null> = {}
let _embedAbortCtrl: { aborted: boolean } | null = null
let _embedProgress = { done: 0, total: 0, running: false }

function defaultSettings(defaultRoomName = ""): LogExportSettings {
  return {
    sessionTitle: defaultRoomName || "",
    subtitle: "",
    gmAndPlayers: "",
    showChannelName: true,
    showTimestamp: true,
    showLogDate: false,
    showImageUrl: true,
    embedImages: false, // 기본값 비활성화
    mergeConsecutive: false,
    cleanBlankLines: true,

    channels: {},
    includeWhispers: true,
    includeDice: true,
    includeSystem: true,
    excludedSpeakers: {},
    excludedMsgIndices: {},
    showExcludedInPreview: false,
    dateRangeStart: "",
    dateRangeEnd: "",
    textFilterExclude: "",

    exportFormat: "htmlFile"
  }
}

let settings: LogExportSettings = defaultSettings()

// ══════════════════════════════════════════════════════════════
// 유틸리티 & 데이터 분석
// ══════════════════════════════════════════════════════════════

function escapeHtml(str: string): string {
  if (!str) return ""
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
}

function formatTime(ts: number): string {
  if (!ts) return ""
  const d = new Date(ts)
  if (isNaN(d.getTime())) return ""
  return d.toLocaleString("ko-KR", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: true
  })
}

function formatIsoTime(ts: number): string {
  if (!ts) return ""
  const d = new Date(ts)
  if (isNaN(d.getTime())) return ""
  return d.toISOString()
}

function formatDateTime(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

function formatDateForInput(ts: number): string {
  if (!ts) return ""
  const d = new Date(ts)
  if (isNaN(d.getTime())) return ""
  const p = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

function isMain(msg: ExportMessage): boolean {
  if (!msg.channel) return true
  const cn = (msg.channelName || "").trim().toLowerCase()
  if (!cn) return true
  return cn === "main" || cn === "메인" || cn === "メイン" || msg.channel === "main"
}

function isWhisper(msg: ExportMessage): boolean {
  return !!(msg.to && msg.to !== "")
}

function isSystem(msg: ExportMessage): boolean {
  return msg.type === "system" || msg.name === "system" || !msg.name
}

function getChannelKey(msg: ExportMessage): string {
  if (isMain(msg)) return "__main__"
  return msg.channelName || msg.channel || "__other__"
}

function getChannelDisplayName(msg: ExportMessage): string {
  if (isMain(msg)) return "메인"
  const cn = (msg.channelName || "").trim()
  if (cn.toLowerCase() === "info" || msg.channel === "info") return "정보"
  if (cn.toLowerCase() === "other" || msg.channel === "other") return "잡담"
  return cn || msg.channel || "기타"
}

function cleanText(t: string): string {
  if (!t) return ""
  t = t.replace(/\r\n/g, "\n")
  if (!settings.cleanBlankLines) return t
  const lines = t.split("\n").map((l) => l.trimEnd())
  while (lines.length && !lines[0].trim()) lines.shift()
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop()
  const out: string[] = []
  let empty = 0
  for (const ln of lines) {
    if (!ln.trim()) {
      empty++
      if (empty <= 1) out.push("")
    } else {
      empty = 0
      out.push(ln)
    }
  }
  return out.join("\n")
}

// ── 이미지 Base64 변환 ──

function _fetchImageAsDataUri(url: string): Promise<string | null> {
  return new Promise((resolve) => {
    if (!url) {
      resolve(null)
      return
    }
    if (_imageBase64Cache[url] !== undefined) {
      resolve(_imageBase64Cache[url])
      return
    }

    fetch(url, { mode: "cors", credentials: "omit" })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return res.blob()
      })
      .then((blob) => {
        const reader = new FileReader()
        reader.onloadend = () => {
          const dataUri = reader.result as string
          _imageBase64Cache[url] = dataUri
          resolve(dataUri)
        }
        reader.onerror = () => {
          _imageBase64Cache[url] = null
          resolve(null)
        }
        reader.readAsDataURL(blob)
      })
      .catch(() => {
        const img = new Image()
        img.crossOrigin = "anonymous"
        img.onload = () => {
          try {
            const c = document.createElement("canvas")
            c.width = img.naturalWidth
            c.height = img.naturalHeight
            c.getContext("2d")?.drawImage(img, 0, 0)
            const dataUri = c.toDataURL("image/png")
            _imageBase64Cache[url] = dataUri
            resolve(dataUri)
          } catch {
            _imageBase64Cache[url] = null
            resolve(null)
          }
        }
        img.onerror = () => {
          _imageBase64Cache[url] = null
          resolve(null)
        }
        img.src = url
      })
  })
}

function _collectImageUrls(msgs: ExportMessage[]): string[] {
  const set = new Set<string>()
  for (const m of msgs) {
    if (m.iconUrl) set.add(m.iconUrl)
    if (m.imageUrl && settings.showImageUrl) set.add(m.imageUrl)
  }
  return Array.from(set)
}

function _startEmbedPreload() {
  if (_embedAbortCtrl) _embedAbortCtrl.aborted = true
  const ctrl = { aborted: false }
  _embedAbortCtrl = ctrl

  const urls = _collectImageUrls(rawMessages)
  const uncached = urls.filter((u) => _imageBase64Cache[u] === undefined)

  _embedProgress = {
    done: urls.length - uncached.length,
    total: urls.length,
    running: uncached.length > 0
  }
  _updateEmbedStatusUI()

  if (uncached.length === 0) return

  let idx = 0
  const concurrency = 4

  function next(): Promise<void> {
    if (ctrl.aborted || idx >= uncached.length) return Promise.resolve()
    const url = uncached[idx++]
    return _fetchImageAsDataUri(url).then(() => {
      if (ctrl.aborted) return
      _embedProgress.done++
      _updateEmbedStatusUI()
      return next()
    })
  }

  const workers: Promise<void>[] = []
  for (let w = 0; w < Math.min(concurrency, uncached.length); w++) {
    workers.push(next())
  }
  Promise.all(workers).then(() => {
    if (ctrl.aborted) return
    _embedProgress.running = false
    _updateEmbedStatusUI()
    schedulePreviewUpdate()
  })
}

function _updateEmbedStatusUI() {
  const el = document.getElementById("bwbr-led-embed-status")
  if (!el) return
  if (!settings.embedImages) {
    el.textContent = ""
    el.style.display = "none"
    return
  }
  el.style.display = "block"
  const p = _embedProgress
  if (p.total === 0) {
    el.textContent = "변환할 이미지가 없습니다."
    el.style.color = "#888"
  } else if (p.running) {
    el.textContent = `⏳ 이미지 변환 중... (${p.done}/${p.total})`
    el.style.color = "#64b5f6"
  } else {
    const failed = _collectImageUrls(rawMessages).filter((u) => _imageBase64Cache[u] === null).length
    if (failed > 0) {
      el.textContent = `✅ ${p.total - failed}/${p.total}개 완료 (${failed}개 실패 — 원본 URL 유지)`
      el.style.color = "#ffb74d"
    } else {
      el.textContent = `✅ ${p.total}개 이미지 모두 변환 완료`
      el.style.color = "#81c784"
    }
  }
}

function resolveImgUrl(url: string): string {
  if (!url) return ""
  if (settings.embedImages && _imageBase64Cache[url]) {
    return _imageBase64Cache[url] as string
  }
  return url
}

function analyzeMessages(msgs: ExportMessage[]) {
  const channels = new Map<string, { label: string; count: number }>()
  const speakers = new Map<string, { count: number; color: string; iconUrl: string }>()
  let minTs = Infinity
  let maxTs = -Infinity

  for (const m of msgs) {
    if (!(m.text && m.text.trim()) && !m.imageUrl && !m.diceResult) continue

    const ck = getChannelKey(m)
    const cl = getChannelDisplayName(m)
    if (!channels.has(ck)) channels.set(ck, { label: cl, count: 0 })
    channels.get(ck)!.count++

    if (!isSystem(m)) {
      const sp = m.name || "(무명)"
      if (!speakers.has(sp)) {
        speakers.set(sp, { count: 0, color: m.color || "#e0e0e0", iconUrl: m.iconUrl || "" })
      }
      const sInfo = speakers.get(sp)!
      sInfo.count++
      if (!sInfo.iconUrl && m.iconUrl) sInfo.iconUrl = m.iconUrl
    }

    if (m.createdAt) {
      if (m.createdAt < minTs) minTs = m.createdAt
      if (m.createdAt > maxTs) maxTs = m.createdAt
    }
  }
  return {
    channels,
    speakers,
    minTs: minTs === Infinity ? 0 : minTs,
    maxTs: maxTs === -Infinity ? 0 : maxTs
  }
}

// ══════════════════════════════════════════════════════════════
// 메시지 필터링
// ══════════════════════════════════════════════════════════════

function filterMessages(msgs: ExportMessage[]): Array<ExportMessage & { _rawIdx: number }> {
  const startTs = settings.dateRangeStart ? new Date(settings.dateRangeStart).getTime() : 0
  const endTs = settings.dateRangeEnd ? new Date(settings.dateRangeEnd).getTime() + 59999 : Infinity
  const excludePatterns = settings.textFilterExclude
    ? settings.textFilterExclude
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean)
    : []

  const results: Array<ExportMessage & { _rawIdx: number }> = []
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i]
    if (settings.excludedMsgIndices[i]) continue
    if (!(m.text && m.text.trim()) && !m.imageUrl && !m.diceResult) continue

    const ck = getChannelKey(m)
    if (settings.channels[ck] === false) continue

    if (isWhisper(m) && !settings.includeWhispers) continue
    if (isSystem(m) && !settings.includeSystem) continue
    if (m.diceResult && !m.text?.trim() && !settings.includeDice) continue

    if (!isSystem(m) && settings.excludedSpeakers[m.name]) continue

    if (m.createdAt) {
      if (startTs && m.createdAt < startTs) continue
      if (endTs !== Infinity && m.createdAt > endTs) continue
    }

    if (excludePatterns.length > 0 && m.text) {
      let excluded = false
      for (const pat of excludePatterns) {
        if (m.text.includes(pat)) {
          excluded = true
          break
        }
      }
      if (excluded) continue
    }

    let copy: ExportMessage & { _rawIdx: number } = { ...m, _rawIdx: i }
    if (copy.text) copy.text = cleanText(copy.text)
    if (!settings.includeDice && copy.diceResult) copy.diceResult = ""

    results.push(copy)
  }
  return results
}

function getRollResultClass(msg: ExportMessage): string {
  const classes = ["roll-result"]
  if (msg.roll) {
    if (msg.roll.success) classes.push("success")
    if (msg.roll.failure) classes.push("failure")
    if (msg.roll.critical) classes.push("critical")
    if (msg.roll.fumble) classes.push("fumble")
  }
  if (classes.length === 1 && msg.diceResult) {
    const r = msg.diceResult
    if (/크리티컬|대성공|critical/i.test(r)) classes.push("critical")
    else if (/펌블|대실패|fumble/i.test(r)) classes.push("fumble")
    else if (/성공|success/i.test(r)) classes.push("success")
    else if (/실패|failure/i.test(r)) classes.push("failure")
  }
  return classes.join(" ")
}

// ══════════════════════════════════════════════════════════════
// 코코포리아 기본 스타일 HTML 생성 (로그 샘플 포맷)
// ══════════════════════════════════════════════════════════════

function generateExportHtml(forPreview = false): string {
  let filtered = filterMessages(rawMessages)

  let excludedSet: Set<number> | null = null
  if (forPreview && settings.showExcludedInPreview && Object.keys(settings.excludedMsgIndices).length > 0) {
    excludedSet = new Set(Object.keys(settings.excludedMsgIndices).map(Number))
    const saved = settings.excludedMsgIndices
    settings.excludedMsgIndices = {}
    filtered = filterMessages(rawMessages)
    settings.excludedMsgIndices = saved
  }

  const title = settings.sessionTitle || roomName || "세션 로그"
  const subtitle = settings.subtitle || ""
  const gmPlayers = settings.gmAndPlayers || ""
  const now = new Date()
  const exportDate = formatDateTime(now)

  // 고유 아바타 이미지 수집 → .avatar-image-N 클래스 매핑
  const avatarMap = new Map<string, number>()
  const avatarRules: string[] = []

  for (const m of filtered) {
    if (!isSystem(m) && m.iconUrl) {
      const resolved = resolveImgUrl(m.iconUrl)
      if (resolved && !avatarMap.has(resolved)) {
        const idx = avatarMap.size
        avatarMap.set(resolved, idx)
        avatarRules.push(
          `      .avatar-image-${idx} {\n        background-image: url("${resolved}");\n      }\n`
        )
      }
    }
  }

  // 연속 메시지 병합 그룹핑
  interface MessageGroup {
    type: "system" | "normal"
    items: Array<ExportMessage & { _rawIdx: number }>
    speaker?: string
    color?: string
    iconUrl?: string
    channel?: string
    channelKey?: string
    channelLabel?: string
    isWhisper?: boolean
    toName?: string
  }

  const groups: MessageGroup[] = []
  for (let i = 0; i < filtered.length; i++) {
    const m = filtered[i]
    const sys = isSystem(m)
    const wh = isWhisper(m)
    const ck = getChannelKey(m)
    const isExcl = !!(excludedSet && excludedSet.has(m._rawIdx))

    if (
      settings.mergeConsecutive &&
      !sys &&
      !isExcl &&
      groups.length > 0
    ) {
      const prev = groups[groups.length - 1]
      const prevLastExcl =
        excludedSet && prev.items.length > 0 && excludedSet.has(prev.items[prev.items.length - 1]._rawIdx)
      if (
        !prevLastExcl &&
        prev.type === "normal" &&
        prev.speaker === m.name &&
        prev.channelKey === ck &&
        prev.isWhisper === wh &&
        prev.toName === (m.toName || "") &&
        prev.iconUrl === (m.iconUrl || "")
      ) {
        prev.items.push(m)
        continue
      }
    }

    groups.push({
      type: sys ? "system" : "normal",
      items: [m],
      speaker: m.name,
      color: m.color || "#e0e0e0",
      iconUrl: m.iconUrl || "",
      channel: m.channel || "main",
      channelKey: ck,
      channelLabel: getChannelDisplayName(m),
      isWhisper: wh,
      toName: m.toName || ""
    })
  }

  // 메타 헤더 (부제 / GM·PL / 출력 일시가 설정된 경우에만 출력)
  let metaHtml = ""
  const metaParts: string[] = []
  if (subtitle) metaParts.push(`<div>${escapeHtml(subtitle)}</div>`)
  if (gmPlayers) metaParts.push(`<div style="white-space:pre-wrap">${escapeHtml(gmPlayers)}</div>`)
  if (settings.showLogDate) metaParts.push(`<div>출력 일시: ${exportDate}</div>`)
  if (metaParts.length > 0) {
    metaHtml = `\n      <div class="log-meta">${metaParts.join("")}</div>\n`
  }

  const bodyParts: string[] = []

  for (const g of groups) {
    if (g.type === "system") {
      const msg = g.items[0]
      const text = msg.text || ""
      const chAttr = msg.channel || "main"
      const chPrefix =
        settings.showChannelName && !isMain(msg)
          ? `<span class="channel-name">[${escapeHtml(g.channelLabel || "")}]</span> `
          : ""
      const idxAttr = forPreview && msg._rawIdx !== undefined ? ` data-msg-idx="${msg._rawIdx}"` : ""
      const exclClass = excludedSet && excludedSet.has(msg._rawIdx) ? " msg-excluded" : ""

      bodyParts.push(
        `      <article class="message system${exclClass}" data-channel="${escapeHtml(chAttr)}"${idxAttr}>\n` +
          `        <div class="message-text">${chPrefix}${escapeHtml(text)}</div>\n` +
          `      </article>\n`
      )
      continue
    }

    const firstMsg = g.items[0]
    const chAttr = firstMsg.channel || "main"
    const resolvedIcon = firstMsg.iconUrl ? resolveImgUrl(firstMsg.iconUrl) : ""
    const avatarIdx = resolvedIcon ? avatarMap.get(resolvedIcon) : undefined

    const avatarHtml =
      avatarIdx !== undefined
        ? `<span class="avatar avatar-image-${avatarIdx}" aria-hidden="true"></span>`
        : `<span class="avatar-spacer" aria-hidden="true"></span>`

    let speakerDisplay = g.speaker || ""
    if (g.isWhisper && g.toName) {
      speakerDisplay += ` → ${g.toName}`
    }

    const timeStr = settings.showTimestamp && firstMsg.createdAt ? formatTime(firstMsg.createdAt) : ""
    const isoStr = firstMsg.createdAt ? formatIsoTime(firstMsg.createdAt) : ""
    const timeHtml = timeStr
      ? `\n            <time class="timestamp" datetime="${escapeHtml(isoStr)}">${escapeHtml(timeStr)}</time>`
      : ""

    const anyEdited = g.items.some((item) => item.edited)
    const editedHtml = anyEdited ? `\n            <span class="edited">[편집 완료]</span>` : ""

    const channelHtml =
      settings.showChannelName && !isMain(firstMsg)
        ? `\n            <span class="channel-name">[${escapeHtml(g.channelLabel || "")}]</span>`
        : ""

    // 단일 메시지 vs 병합된 연속 메시지
    const isSingle = g.items.length === 1
    const singleIdxAttr =
      isSingle && forPreview && firstMsg._rawIdx !== undefined
        ? ` data-msg-idx="${firstMsg._rawIdx}"`
        : ""
    const singleExclClass =
      isSingle && excludedSet && excludedSet.has(firstMsg._rawIdx) ? " msg-excluded" : ""

    const contentParts: string[] = []
    for (let k = 0; k < g.items.length; k++) {
      const m = g.items[k]
      const itemIdxAttr =
        !isSingle && forPreview && m._rawIdx !== undefined ? ` data-msg-idx="${m._rawIdx}"` : ""
      const itemExclClass =
        !isSingle && excludedSet && excludedSet.has(m._rawIdx) ? " msg-excluded" : ""

      let itemInner = ""
      if (m.text) {
        itemInner += `          <div class="message-text">${escapeHtml(m.text)}</div>\n`
      }
      if (m.diceResult) {
        const rollCls = getRollResultClass(m)
        itemInner += `\n          <span class="${rollCls}">\n${escapeHtml(m.diceResult)}</span>\n`
      }
      if (m.imageUrl && settings.showImageUrl) {
        const imgSrc = escapeHtml(resolveImgUrl(m.imageUrl))
        itemInner += `\n          <img class="message-image" src="${imgSrc}" alt="첨부 이미지" loading="lazy" />\n`
      }

      if (!isSingle && (itemIdxAttr || itemExclClass)) {
        contentParts.push(
          `          <div class="merged-item${itemExclClass}"${itemIdxAttr}>\n${itemInner}          </div>\n`
        )
      } else {
        contentParts.push(itemInner)
      }
    }

    bodyParts.push(
      `      <article class="message${singleExclClass}" data-channel="${escapeHtml(chAttr)}"${singleIdxAttr}>\n\n` +
        `        ${avatarHtml}\n\n` +
        `        <div class="message-content">\n` +
        `          <div class="message-header">\n` +
        `            <span class="speaker" style="--speaker-color:${escapeHtml(g.color || "#e0e0e0")}">${escapeHtml(speakerDisplay)}</span>` +
        `${timeHtml}` +
        `${editedHtml}` +
        `${channelHtml}\n\n` +
        `          </div>\n` +
        `${contentParts.join("")}` +
        `        </div>\n` +
        `      </article>\n`
    )
  }

  const previewExtraCss = forPreview
    ? `
      [data-msg-idx] {
        cursor: pointer;
        transition: background-color 0.12s, opacity 0.12s;
      }
      [data-msg-idx]:hover {
        background-color: rgba(244, 67, 54, 0.08);
      }
      .msg-excluded {
        opacity: 0.35;
        text-decoration: line-through;
      }
      .msg-excluded:hover {
        background-color: rgba(76, 175, 80, 0.1) !important;
      }
`
    : ""

  const html = `<!DOCTYPE html>
<html lang="ko">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(title)}</title>
    <style>
      :root {
        color-scheme: dark;
        color: #eee;
        background: #121212;
      }

      * {
        box-sizing: border-box;
      }

      body {
        min-width: 280px;
        margin: 0;
        background: #121212;
      }

      .message-list {
        width: 100%;
        max-width: 960px;
        margin: 0 auto;
        padding: 0 24px 48px;
      }

      .log-title {
        margin: 24px 0;
        font-size: 24px;
      }

      .log-meta {
        margin: -12px 0 24px;
        color: #888;
        font-size: 13px;
        line-height: 1.6;
      }

      .message {
        display: grid;
        grid-template-columns: 40px minmax(0, 1fr);
        column-gap: 12px;
        padding: 16px 0;
        border-bottom: 1px solid #262626;
      }

      .message.system {
        display: block;
        padding-left: 52px;
        color: #888;
      }

      .avatar,
      .avatar-spacer {
        width: 40px;
        height: 40px;
      }

      .avatar {
        display: block;
        background-repeat: no-repeat;
        background-size: 100% 100%;
      }

${avatarRules.join("\n")}
      .speaker {
        color: var(--speaker-color);
        font-size: 14px;
        font-weight: bold;
      }

      .timestamp,
      .edited,
      .channel-name {
        color: #888;
        font-size: 12px;
      }

      .message-text,
      .roll-result {
        font-size: 16px;
        line-height: 1.6;
        overflow-wrap: anywhere;
        white-space: pre-wrap;
      }

      .roll-result {
        display: block;
        color: #888;
      }

      .roll-result.success,
      .roll-result.critical {
        color: #2196f3;
      }

      .roll-result.failure,
      .roll-result.fumble {
        color: #dc004e;
      }

      .message-image {
        max-width: 280px;
        max-height: 220px;
        border-radius: 4px;
        margin-top: 6px;
        display: block;
      }
${previewExtraCss}    </style>
  </head>
  <body>
    <main class="message-list">
      <h1 class="log-title">${escapeHtml(title)}</h1>${metaHtml}
${bodyParts.join("\n\n")}    </main>
  </body>
</html>`

  return html
}

// ══════════════════════════════════════════════════════════════
// TXT 생성
// ══════════════════════════════════════════════════════════════

function generateExportTxt(): string {
  const filtered = filterMessages(rawMessages)
  const title = settings.sessionTitle || roomName || "세션 로그"
  const lines: string[] = []

  lines.push(title)
  if (settings.subtitle) lines.push(settings.subtitle)
  if (settings.gmAndPlayers) lines.push(settings.gmAndPlayers)
  if (settings.showLogDate) lines.push(`출력 일시: ${formatDateTime(new Date())}`)
  lines.push("========================================")
  lines.push("")

  for (const m of filtered) {
    const chLabel =
      settings.showChannelName && !isMain(m) ? `[${getChannelDisplayName(m)}] ` : ""

    if (isSystem(m)) {
      lines.push(`${chLabel}${m.text || ""}`)
      lines.push("")
      continue
    }

    let speaker = m.name || ""
    if (isWhisper(m) && m.toName) {
      speaker += ` → ${m.toName}`
    }

    const metaParts: string[] = []
    if (settings.showTimestamp && m.createdAt) {
      metaParts.push(formatTime(m.createdAt))
    }
    if (m.edited) {
      metaParts.push("[편집 완료]")
    }
    if (settings.showChannelName && !isMain(m)) {
      metaParts.push(`[${getChannelDisplayName(m)}]`)
    }

    const headerLine =
      metaParts.length > 0 ? `${speaker} (${metaParts.join(" ")})` : speaker

    lines.push(headerLine)
    if (m.text) {
      lines.push(m.text)
    }
    if (m.diceResult) {
      lines.push(m.diceResult)
    }
    if (m.imageUrl && settings.showImageUrl) {
      lines.push(`[이미지: ${m.imageUrl}]`)
    }
    lines.push("")
  }

  return lines.join("\n")
}

// ══════════════════════════════════════════════════════════════
// 다이얼로그 UI 스타일 및 렌더링
// ══════════════════════════════════════════════════════════════

function getDialogStyles(): string {
  return `
#bwbr-led-overlay{position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.65);display:flex;align-items:center;justify-content:center;font-family:'Noto Sans KR','Malgun Gothic',-apple-system,sans-serif;color:#e0e0e0;animation:bwbr-led-fadein .18s ease}
@keyframes bwbr-led-fadein{from{opacity:0}to{opacity:1}}
#bwbr-led-dialog{width:92vw;max-width:1280px;height:86vh;max-height:860px;background:#1e1e1e;border-radius:12px;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 24px 80px rgba(0,0,0,.7),0 0 1px rgba(255,255,255,.1)}
.bwbr-led-header{display:flex;align-items:center;justify-content:space-between;padding:12px 20px;background:#161616;border-bottom:1px solid rgba(255,255,255,.08);flex-shrink:0}
.bwbr-led-header-title{font-size:15px;font-weight:700;color:#90caf9;display:flex;align-items:center;gap:8px}
.bwbr-led-close{background:none;border:none;color:#888;font-size:20px;cursor:pointer;padding:4px 8px;border-radius:6px;line-height:1}
.bwbr-led-close:hover{background:rgba(255,255,255,.08);color:#fff}
.bwbr-led-body{display:flex;flex:1;overflow:hidden}
.bwbr-led-sidebar{width:380px;min-width:320px;background:#191919;border-right:1px solid rgba(255,255,255,.08);display:flex;flex-direction:column;flex-shrink:0}
.bwbr-led-tabs{display:flex;border-bottom:1px solid rgba(255,255,255,.08);background:#151515;flex-shrink:0}
.bwbr-led-tab{flex:1;padding:10px 4px;text-align:center;font-size:12px;font-weight:600;color:#888;background:none;border:none;border-bottom:2px solid transparent;cursor:pointer;transition:all .15s}
.bwbr-led-tab:hover{color:#bbb;background:rgba(255,255,255,.02)}
.bwbr-led-tab.active{color:#90caf9;border-bottom-color:#90caf9;background:rgba(144,202,249,.04)}
.bwbr-led-panel{flex:1;overflow-y:auto;padding:16px;display:none}
.bwbr-led-panel.active{display:block}
.bwbr-led-panel::-webkit-scrollbar{width:5px}
.bwbr-led-panel::-webkit-scrollbar-thumb{background:rgba(255,255,255,.15);border-radius:3px}
.bwbr-led-section{margin-bottom:18px}
.bwbr-led-section-title{font-size:11px;font-weight:700;color:#90caf9;text-transform:uppercase;letter-spacing:.5px;margin-bottom:8px;display:flex;align-items:center;gap:6px}
.bwbr-led-field{margin-bottom:10px}
.bwbr-led-label{display:block;font-size:12px;color:#bbb;margin-bottom:4px}
.bwbr-led-sublabel{font-size:11px;color:#777;margin-top:2px}
.bwbr-led-input,.bwbr-led-textarea,.bwbr-led-select{width:100%;padding:7px 10px;background:#262626;border:1px solid rgba(255,255,255,.12);border-radius:6px;color:#e0e0e0;font-size:13px;font-family:inherit;outline:none;transition:border-color .15s}
.bwbr-led-input:focus,.bwbr-led-textarea:focus,.bwbr-led-select:focus{border-color:#90caf9}
.bwbr-led-textarea{resize:vertical;min-height:54px}
.bwbr-led-toggle{display:flex;align-items:center;justify-content:space-between;padding:6px 0;cursor:pointer;user-select:none}
.bwbr-led-toggle-label{font-size:12.5px;color:#ccc;flex:1;padding-right:8px}
.bwbr-led-switch{position:relative;width:36px;height:20px;flex-shrink:0}
.bwbr-led-switch input{opacity:0;width:0;height:0}
.bwbr-led-slider{position:absolute;inset:0;background:#444;border-radius:10px;transition:.2s;cursor:pointer}
.bwbr-led-slider:before{content:'';position:absolute;width:16px;height:16px;left:2px;bottom:2px;background:#fff;border-radius:50%;transition:.2s}
.bwbr-led-switch input:checked+.bwbr-led-slider{background:#2196f3}
.bwbr-led-switch input:checked+.bwbr-led-slider:before{transform:translateX(16px)}
.bwbr-led-chip-list{display:flex;flex-wrap:wrap;gap:6px;margin-top:4px}
.bwbr-led-chip{display:inline-flex;align-items:center;gap:5px;padding:4px 10px;border-radius:16px;font-size:12px;cursor:pointer;user-select:none;border:1px solid rgba(255,255,255,.15);background:rgba(255,255,255,.06);color:#ccc;transition:all .15s}
.bwbr-led-chip.active{background:rgba(33,150,243,.2);border-color:#2196f3;color:#90caf9}
.bwbr-led-chip.excluded{background:rgba(244,67,54,.12);border-color:rgba(244,67,54,.4);color:#ef9a9a;text-decoration:line-through;opacity:.7}
.bwbr-led-chip-dot{width:8px;height:8px;border-radius:50%;flex-shrink:0}
.bwbr-led-chip-count{font-size:10px;color:#888}
.bwbr-led-preview{flex:1;display:flex;flex-direction:column;background:#111;overflow:hidden}
.bwbr-led-preview-bar{display:flex;align-items:center;justify-content:space-between;padding:8px 16px;background:#161616;border-bottom:1px solid rgba(255,255,255,.06);font-size:12px;color:#888;flex-shrink:0}
.bwbr-led-preview-frame{flex:1;border:none;width:100%;height:100%;background:#121212}
.bwbr-led-footer{display:flex;align-items:center;justify-content:space-between;padding:10px 20px;background:#161616;border-top:1px solid rgba(255,255,255,.08);flex-shrink:0;gap:10px}
.bwbr-led-footer-info{font-size:12px;color:#888}
.bwbr-led-footer-actions{display:flex;gap:8px;align-items:center}
.bwbr-led-btn{padding:8px 18px;border-radius:6px;font-size:13px;font-weight:600;font-family:inherit;cursor:pointer;border:1px solid transparent;transition:all .15s;display:inline-flex;align-items:center;gap:6px}
.bwbr-led-btn-primary{background:#2196f3;color:#fff}
.bwbr-led-btn-primary:hover{background:#1976d2}
.bwbr-led-btn-txt{background:#2e7d32;color:#fff}
.bwbr-led-btn-txt:hover{background:#1b5e20}
.bwbr-led-btn-secondary{background:rgba(255,255,255,.06);color:#ccc;border-color:rgba(255,255,255,.12)}
.bwbr-led-btn-secondary:hover{background:rgba(255,255,255,.1);color:#fff}
.bwbr-led-export-option{display:flex;align-items:flex-start;gap:12px;padding:12px;border-radius:8px;border:1px solid rgba(255,255,255,.08);margin-bottom:8px;cursor:pointer;transition:all .15s}
.bwbr-led-export-option:hover{background:rgba(255,255,255,.03);border-color:rgba(255,255,255,.15)}
.bwbr-led-export-option.selected{background:rgba(33,150,243,.08);border-color:#2196f3}
.bwbr-led-export-radio{margin-top:2px;accent-color:#2196f3}
.bwbr-led-export-title{font-size:13px;font-weight:600;color:#e0e0e0}
.bwbr-led-export-desc{font-size:11px;color:#888;margin-top:2px}
.bwbr-led-btn-group-sm{display:flex;gap:4px;margin-bottom:6px}
.bwbr-led-btn-xs{padding:2px 8px;font-size:11px;border-radius:4px;background:rgba(255,255,255,.06);color:#aaa;border:1px solid rgba(255,255,255,.1);cursor:pointer;font-family:inherit}
.bwbr-led-btn-xs:hover{background:rgba(255,255,255,.12);color:#fff}
@media (max-width:800px){
  #bwbr-led-dialog{width:98vw;height:94vh}
  .bwbr-led-body{flex-direction:column}
  .bwbr-led-sidebar{width:100%;min-width:0;max-height:48vh;border-right:none;border-bottom:1px solid rgba(255,255,255,.08)}
}
`
}

function el(
  tag: string,
  attrs?: Record<string, any>,
  children?: Array<HTMLElement | string | null | undefined>
): any {
  const e = document.createElement(tag)
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "className") e.className = v
      else if (k === "textContent") e.textContent = v
      else if (k === "innerHTML") e.innerHTML = v
      else if (k.startsWith("on") && typeof v === "function") {
        e.addEventListener(k.slice(2).toLowerCase(), v)
      } else if (k === "style" && typeof v === "object") {
        Object.assign(e.style, v)
      } else {
        e.setAttribute(k, v)
      }
    }
  }
  if (children) {
    for (const c of children) {
      if (typeof c === "string") e.appendChild(document.createTextNode(c))
      else if (c) e.appendChild(c)
    }
  }
  return e
}

function makeToggle(label: string, checked: boolean, onChange: (v: boolean) => void) {
  const inp = el("input", { type: "checkbox" }) as HTMLInputElement
  inp.checked = checked
  inp.addEventListener("change", () => onChange(inp.checked))
  const sw = el("label", { className: "bwbr-led-switch" }, [
    inp,
    el("span", { className: "bwbr-led-slider" })
  ])
  return el(
    "div",
    {
      className: "bwbr-led-toggle",
      onClick: (e: MouseEvent) => {
        if (e.target !== inp && !sw.contains(e.target as Node)) {
          inp.checked = !inp.checked
          inp.dispatchEvent(new Event("change"))
        }
      }
    },
    [el("span", { className: "bwbr-led-toggle-label", textContent: label }), sw]
  )
}

function makeSection(title: string, children: HTMLElement[]) {
  return el("div", { className: "bwbr-led-section" }, [
    el("div", { className: "bwbr-led-section-title", textContent: title }),
    ...children
  ])
}

// ── 탭 1: 일반 ──
function buildGeneralPanel(): HTMLElement {
  const panel = el("div", { className: "bwbr-led-panel", "data-tab": "general" })

  const titleInput = el("input", {
    className: "bwbr-led-input",
    type: "text",
    value: settings.sessionTitle,
    placeholder: roomName || "세션 제목을 입력하세요"
  }) as HTMLInputElement
  titleInput.addEventListener("input", () => {
    settings.sessionTitle = titleInput.value
    schedulePreviewUpdate()
  })

  const subInput = el("input", {
    className: "bwbr-led-input",
    type: "text",
    value: settings.subtitle,
    placeholder: "부제 (선택 사항)"
  }) as HTMLInputElement
  subInput.addEventListener("input", () => {
    settings.subtitle = subInput.value
    schedulePreviewUpdate()
  })

  const gmInput = el("textarea", {
    className: "bwbr-led-textarea",
    placeholder: "예: GM: 홍길동 / PL: 김철수, 이영희",
    rows: "2"
  }) as HTMLTextAreaElement
  gmInput.value = settings.gmAndPlayers
  gmInput.addEventListener("input", () => {
    settings.gmAndPlayers = gmInput.value
    schedulePreviewUpdate()
  })

  panel.appendChild(
    makeSection("📝 세션 정보", [
      el("div", { className: "bwbr-led-field" }, [
        el("label", { className: "bwbr-led-label", textContent: "세션 제목" }),
        titleInput
      ]),
      el("div", { className: "bwbr-led-field" }, [
        el("label", { className: "bwbr-led-label", textContent: "부제" }),
        subInput
      ]),
      el("div", { className: "bwbr-led-field" }, [
        el("label", { className: "bwbr-led-label", textContent: "GM 및 플레이어 표시" }),
        gmInput
      ])
    ])
  )

  const embedStatusEl = el("div", {
    id: "bwbr-led-embed-status",
    style: {
      fontSize: "11px",
      padding: "2px 0 4px 0",
      display: settings.embedImages ? "block" : "none"
    }
  })

  panel.appendChild(
    makeSection("👁️ 표시 항목", [
      makeToggle("탭 이름 출력", settings.showChannelName, (v) => {
        settings.showChannelName = v
        schedulePreviewUpdate()
      }),
      makeToggle("타임스탬프 표시", settings.showTimestamp, (v) => {
        settings.showTimestamp = v
        schedulePreviewUpdate()
      }),
      makeToggle("로그 출력 일시 표시", settings.showLogDate, (v) => {
        settings.showLogDate = v
        schedulePreviewUpdate()
      }),
      makeToggle("첨부 이미지 표시", settings.showImageUrl, (v) => {
        settings.showImageUrl = v
        schedulePreviewUpdate()
      }),
      makeToggle("이미지 임베드 (Base64)", settings.embedImages, (v) => {
        settings.embedImages = v
        if (v) {
          _startEmbedPreload()
        } else {
          if (_embedAbortCtrl) _embedAbortCtrl.aborted = true
          _updateEmbedStatusUI()
          schedulePreviewUpdate()
        }
      }),
      embedStatusEl,
      el("div", {
        className: "bwbr-led-sublabel",
        textContent:
          "활성화하면 프로필 아이콘과 첨부 이미지를 파일 내부에 직접 포함하여 오프라인에서도 표시됩니다. (파일 크기 증가)",
        style: { marginTop: "-2px", marginBottom: "6px" }
      })
    ])
  )

  panel.appendChild(
    makeSection("🔧 메시지 정리", [
      makeToggle("같은 캐릭터의 연속 메시지 통합", settings.mergeConsecutive, (v) => {
        settings.mergeConsecutive = v
        schedulePreviewUpdate()
      }),
      makeToggle("줄바꿈 정리 (빈 줄 축소)", settings.cleanBlankLines, (v) => {
        settings.cleanBlankLines = v
        schedulePreviewUpdate()
      })
    ])
  )

  return panel
}

// ── 탭 2: 필터 ──
function buildFilterPanel(analysis: ReturnType<typeof analyzeMessages>): HTMLElement {
  const panel = el("div", { className: "bwbr-led-panel", "data-tab": "filter" })

  // 채널 필터
  const channelChips = el("div", { className: "bwbr-led-chip-list" })
  const chBtnAll = el("button", {
    className: "bwbr-led-btn-xs",
    textContent: "전체 선택",
    onClick: () => {
      analysis.channels.forEach((_, k) => {
        settings.channels[k] = true
      })
      refreshChannelChips()
      schedulePreviewUpdate()
    }
  })
  const chBtnNone = el("button", {
    className: "bwbr-led-btn-xs",
    textContent: "전체 해제",
    onClick: () => {
      analysis.channels.forEach((_, k) => {
        settings.channels[k] = false
      })
      refreshChannelChips()
      schedulePreviewUpdate()
    }
  })
  const chBtnMain = el("button", {
    className: "bwbr-led-btn-xs",
    textContent: "메인만",
    onClick: () => {
      analysis.channels.forEach((_, k) => {
        settings.channels[k] = k === "__main__"
      })
      refreshChannelChips()
      schedulePreviewUpdate()
    }
  })

  function refreshChannelChips() {
    channelChips.innerHTML = ""
    analysis.channels.forEach((info, key) => {
      const active = settings.channels[key] !== false
      const chip = el(
        "span",
        {
          className: "bwbr-led-chip" + (active ? " active" : ""),
          onClick: () => {
            settings.channels[key] = !active
            refreshChannelChips()
            schedulePreviewUpdate()
          }
        },
        [
          el("span", { textContent: info.label }),
          el("span", { className: "bwbr-led-chip-count", textContent: `(${info.count})` })
        ]
      )
      channelChips.appendChild(chip)
    })
  }
  refreshChannelChips()

  panel.appendChild(
    makeSection("📑 채널(탭) 선택", [
      el("div", { className: "bwbr-led-btn-group-sm" }, [chBtnAll, chBtnNone, chBtnMain]),
      channelChips
    ])
  )

  panel.appendChild(
    makeSection("📨 메시지 유형", [
      makeToggle("귓속말(비밀 메시지) 포함", settings.includeWhispers, (v) => {
        settings.includeWhispers = v
        schedulePreviewUpdate()
      }),
      makeToggle("주사위 결과 포함", settings.includeDice, (v) => {
        settings.includeDice = v
        schedulePreviewUpdate()
      }),
      makeToggle("시스템 메시지 포함", settings.includeSystem, (v) => {
        settings.includeSystem = v
        schedulePreviewUpdate()
      })
    ])
  )

  // 캐릭터별 필터
  const speakerChips = el("div", { className: "bwbr-led-chip-list" })
  const spBtnAll = el("button", {
    className: "bwbr-led-btn-xs",
    textContent: "전체 포함",
    onClick: () => {
      settings.excludedSpeakers = {}
      refreshSpeakerChips()
      schedulePreviewUpdate()
    }
  })
  const spBtnNone = el("button", {
    className: "bwbr-led-btn-xs",
    textContent: "전체 제외",
    onClick: () => {
      analysis.speakers.forEach((_, name) => {
        settings.excludedSpeakers[name] = true
      })
      refreshSpeakerChips()
      schedulePreviewUpdate()
    }
  })

  function refreshSpeakerChips() {
    speakerChips.innerHTML = ""
    analysis.speakers.forEach((info, name) => {
      const excluded = !!settings.excludedSpeakers[name]
      const chip = el(
        "span",
        {
          className: "bwbr-led-chip" + (excluded ? " excluded" : " active"),
          onClick: () => {
            if (excluded) delete settings.excludedSpeakers[name]
            else settings.excludedSpeakers[name] = true
            refreshSpeakerChips()
            schedulePreviewUpdate()
          }
        },
        [
          el("span", { className: "bwbr-led-chip-dot", style: { background: info.color } }),
          el("span", { textContent: name }),
          el("span", { className: "bwbr-led-chip-count", textContent: `(${info.count})` })
        ]
      )
      speakerChips.appendChild(chip)
    })
  }
  refreshSpeakerChips()

  panel.appendChild(
    makeSection("👤 캐릭터 필터 (클릭하여 제외/포함)", [
      el("div", { className: "bwbr-led-btn-group-sm" }, [spBtnAll, spBtnNone]),
      speakerChips
    ])
  )

  // 시간 범위 필터
  const startInput = el("input", {
    className: "bwbr-led-input",
    type: "datetime-local",
    value: settings.dateRangeStart,
    style: { marginBottom: "6px" }
  }) as HTMLInputElement
  const endInput = el("input", {
    className: "bwbr-led-input",
    type: "datetime-local",
    value: settings.dateRangeEnd
  }) as HTMLInputElement

  if (analysis.minTs) startInput.placeholder = formatDateForInput(analysis.minTs)
  if (analysis.maxTs) endInput.placeholder = formatDateForInput(analysis.maxTs)

  startInput.addEventListener("change", () => {
    settings.dateRangeStart = startInput.value
    schedulePreviewUpdate()
  })
  endInput.addEventListener("change", () => {
    settings.dateRangeEnd = endInput.value
    schedulePreviewUpdate()
  })

  const resetDateBtn = el("button", {
    className: "bwbr-led-btn-xs",
    textContent: "초기화",
    onClick: () => {
      settings.dateRangeStart = ""
      settings.dateRangeEnd = ""
      startInput.value = ""
      endInput.value = ""
      schedulePreviewUpdate()
    }
  })

  panel.appendChild(
    makeSection("📅 시간 범위", [
      el("div", { className: "bwbr-led-btn-group-sm" }, [resetDateBtn]),
      el("div", { className: "bwbr-led-field" }, [
        el("label", { className: "bwbr-led-label", textContent: "시작 시간" }),
        startInput
      ]),
      el("div", { className: "bwbr-led-field" }, [
        el("label", { className: "bwbr-led-label", textContent: "종료 시간" }),
        endInput
      ])
    ])
  )

  // 텍스트 제외 필터
  const exText = el("textarea", {
    className: "bwbr-led-textarea",
    placeholder: "제외할 텍스트 패턴 (한 줄에 하나씩)\n포함된 메시지가 숨겨집니다.",
    rows: "3"
  }) as HTMLTextAreaElement
  exText.value = settings.textFilterExclude
  exText.addEventListener("input", () => {
    settings.textFilterExclude = exText.value
    schedulePreviewUpdate()
  })

  panel.appendChild(
    makeSection("🔍 텍스트 제외 필터", [
      el("div", { className: "bwbr-led-field" }, [
        exText,
        el("div", {
          className: "bwbr-led-sublabel",
          textContent: "입력한 문구가 포함된 메시지를 제외합니다."
        })
      ])
    ])
  )

  // 개별 메시지 선택 제외
  const exclCountSpan = el("span", {
    id: "bwbr-led-excl-count",
    textContent: "0개 제외됨",
    style: { fontSize: "12px", color: "#aaa" }
  })
  const resetExclBtn = el("button", {
    className: "bwbr-led-btn-xs",
    textContent: "전체 복원",
    onClick: () => {
      settings.excludedMsgIndices = {}
      updateExcludedCountUI()
      schedulePreviewUpdate()
    }
  })

  panel.appendChild(
    makeSection("✂️ 개별 메시지 제외", [
      el(
        "div",
        {
          style: {
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            marginBottom: "6px"
          }
        },
        [exclCountSpan, resetExclBtn]
      ),
      makeToggle("제외된 메시지를 미리보기에 표시 (취소선)", settings.showExcludedInPreview, (v) => {
        settings.showExcludedInPreview = v
        schedulePreviewUpdate()
      }),
      el("div", {
        className: "bwbr-led-sublabel",
        textContent: "미리보기에서 메시지를 클릭하면 개별적으로 제외하거나 복원할 수 있습니다."
      })
    ])
  )

  return panel
}

// ── 탭 3: 내보내기 ──
function buildExportPanel(): HTMLElement {
  const panel = el("div", { className: "bwbr-led-panel", "data-tab": "export" })

  const formats: Array<{ key: LogExportSettings["exportFormat"]; icon: string; title: string; desc: string }> = [
    {
      key: "htmlFile",
      icon: "📄",
      title: "HTML 파일 다운로드",
      desc: "코코포리아 기본 스타일의 독립 실행 가능한 .html 파일로 저장합니다."
    },
    {
      key: "htmlCode",
      icon: "📋",
      title: "HTML 코드 복사",
      desc: "생성된 HTML 소스코드를 클립보드에 복사합니다."
    },
    {
      key: "plainText",
      icon: "📝",
      title: "서식 있는 텍스트 복사",
      desc: "리치 텍스트(서식 포함)로 클립보드에 복사합니다. Google Docs, Word, 노션 등에 붙여넣기할 수 있습니다."
    }
  ]

  const optionsContainer = el("div")

  function renderOptions() {
    optionsContainer.innerHTML = ""
    for (const f of formats) {
      const selected = settings.exportFormat === f.key
      const radio = el("input", {
        type: "radio",
        name: "bwbr-export-fmt",
        className: "bwbr-led-export-radio"
      }) as HTMLInputElement
      radio.checked = selected
      const opt = el(
        "div",
        {
          className: "bwbr-led-export-option" + (selected ? " selected" : ""),
          onClick: () => {
            settings.exportFormat = f.key
            renderOptions()
            updateExportButtonLabel()
          }
        },
        [
          radio,
          el("div", {}, [
            el("div", { className: "bwbr-led-export-title", textContent: `${f.icon} ${f.title}` }),
            el("div", { className: "bwbr-led-export-desc", textContent: f.desc })
          ])
        ]
      )
      optionsContainer.appendChild(opt)
    }
  }
  renderOptions()

  panel.appendChild(makeSection("📦 HTML / 클립보드 내보내기 형식", [optionsContainer]))

  const statsDiv = el("div", {
    id: "bwbr-led-export-stats",
    style: {
      padding: "12px",
      background: "rgba(255,255,255,.03)",
      borderRadius: "8px",
      fontSize: "12px",
      lineHeight: "1.8",
      color: "#aaa"
    }
  })
  panel.appendChild(makeSection("📊 내보내기 요약", [statsDiv]))

  const bigExportBtn = el("button", {
    className: "bwbr-led-btn bwbr-led-btn-primary",
    id: "bwbr-led-big-export",
    style: { width: "100%", justifyContent: "center", padding: "12px", fontSize: "14px", marginTop: "8px" },
    onClick: () => executeExport()
  })
  panel.appendChild(bigExportBtn)

  const bigTxtExportBtn = el("button", {
    className: "bwbr-led-btn bwbr-led-btn-txt",
    style: { width: "100%", justifyContent: "center", padding: "12px", fontSize: "14px", marginTop: "8px" },
    textContent: "📄 TXT 파일로 추출 (.txt)",
    onClick: () => executeTxtExport()
  })
  panel.appendChild(bigTxtExportBtn)

  return panel
}

// ══════════════════════════════════════════════════════════════
// 미리보기 & 내보내기 실행
// ══════════════════════════════════════════════════════════════

let previewFrame: HTMLIFrameElement | null = null
let previewCountSpan: HTMLElement | null = null

function schedulePreviewUpdate() {
  if (previewDebounce) clearTimeout(previewDebounce)
  previewDebounce = setTimeout(updatePreview, 180)
}

function updateExcludedCountUI() {
  const cnt = Object.keys(settings.excludedMsgIndices).length
  const elCnt = document.getElementById("bwbr-led-excl-count")
  if (elCnt) {
    elCnt.textContent = `${cnt}개 제외됨`
    elCnt.style.color = cnt > 0 ? "#ef9a9a" : "#aaa"
  }
}

function updatePreview() {
  if (!previewFrame) return

  let prevScrollTop = 0
  try {
    const prevDoc = previewFrame.contentDocument || previewFrame.contentWindow?.document
    if (prevDoc?.documentElement) {
      prevScrollTop = prevDoc.documentElement.scrollTop || prevDoc.body?.scrollTop || 0
    }
  } catch {
    // ignore
  }

  const html = generateExportHtml(true)
  const doc = previewFrame.contentDocument || previewFrame.contentWindow?.document
  if (doc) {
    doc.open()
    doc.write(html)
    doc.close()

    if (prevScrollTop > 0) {
      try {
        doc.documentElement.scrollTop = prevScrollTop
        if (doc.body) doc.body.scrollTop = prevScrollTop
      } catch {
        // ignore
      }
    }

    doc.addEventListener("click", (e: MouseEvent) => {
      const target = (e.target as HTMLElement).closest?.("[data-msg-idx]") as HTMLElement | null
      if (!target) return
      const idx = parseInt(target.getAttribute("data-msg-idx") || "", 10)
      if (isNaN(idx)) return
      if (settings.excludedMsgIndices[idx]) {
        delete settings.excludedMsgIndices[idx]
      } else {
        settings.excludedMsgIndices[idx] = true
      }
      updateExcludedCountUI()
      updatePreview()
    })
  }

  const filtered = filterMessages(rawMessages)
  const totalValid = rawMessages.filter(
    (m) => (m.text && m.text.trim()) || m.imageUrl || m.diceResult
  ).length
  const exclCount = Object.keys(settings.excludedMsgIndices).length

  if (previewCountSpan) {
    previewCountSpan.textContent =
      `미리보기: ${filtered.length} / ${totalValid}건` +
      (exclCount > 0 ? ` (클릭 제외: ${exclCount}건)` : " (메시지 클릭으로 개별 제외)")
  }
  const footerInfo = document.getElementById("bwbr-led-footer-info")
  if (footerInfo) {
    footerInfo.textContent = `출력 대상: ${filtered.length}건 (전체 ${totalValid}건 중)`
  }

  const statsDiv = document.getElementById("bwbr-led-export-stats")
  if (statsDiv) {
    const htmlSize = new Blob([html]).size
    const sizeStr =
      htmlSize > 1048576
        ? (htmlSize / 1048576).toFixed(1) + " MB"
        : (htmlSize / 1024).toFixed(1) + " KB"
    statsDiv.innerHTML =
      `전체 메시지: <b>${totalValid}</b>건<br>` +
      `필터 후 출력: <b>${filtered.length}</b>건<br>` +
      `제외된 메시지: <b>${totalValid - filtered.length}</b>건` +
      (exclCount > 0 ? ` (개별 클릭 제외: ${exclCount}건)` : "") +
      `<br>예상 파일 크기: <b>${sizeStr}</b>`
  }

  updateExportButtonLabel()
}

function updateExportButtonLabel() {
  const labels: Record<LogExportSettings["exportFormat"], string> = {
    htmlFile: "📄 HTML 파일 다운로드",
    htmlCode: "📋 HTML 코드 복사",
    plainText: "📝 서식 있는 텍스트 복사"
  }
  const text = labels[settings.exportFormat] || "📥 내보내기"
  const footerBtn = document.getElementById("bwbr-led-footer-export")
  const bigBtn = document.getElementById("bwbr-led-big-export")
  if (footerBtn) footerBtn.textContent = text
  if (bigBtn) bigBtn.textContent = text
}

function getSafeFilenameTitle(): string {
  return (settings.sessionTitle || roomName || "cocofolia")
    .replace(/[\\/:*?"<>|]/g, "_")
    .trim()
}

function executeExport() {
  const html = generateExportHtml(false)
  const safeTitle = getSafeFilenameTitle()

  switch (settings.exportFormat) {
    case "htmlFile": {
      const filename = `${safeTitle}_html_log.html`
      downloadFile(filename, html, "text/html")
      showToast(`✅ ${filename} 다운로드 완료!`)
      break
    }
    case "htmlCode": {
      copyToClipboard(html).then((ok) => {
        showToast(ok ? "✅ HTML 코드가 클립보드에 복사되었습니다!" : "❌ 클립보드 복사 실패")
      })
      break
    }
    case "plainText": {
      copyRichHtml(html).then((ok) => {
        showToast(
          ok
            ? "✅ 서식 있는 텍스트가 복사되었습니다! (문서에 바로 붙여넣기 가능)"
            : "❌ 클립보드 복사 실패"
        )
      })
      break
    }
  }
}

function executeTxtExport() {
  const txt = generateExportTxt()
  const safeTitle = getSafeFilenameTitle()
  const filename = `${safeTitle}_log.txt`
  downloadFile(filename, txt, "text/plain")
  showToast(`✅ ${filename} 다운로드 완료!`)
}

function downloadFile(filename: string, content: string, mimeType: string) {
  const blob = new Blob(["\uFEFF" + content], { type: mimeType + ";charset=utf-8" })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  setTimeout(() => {
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
  }, 200)
}

function copyToClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    return navigator.clipboard
      .writeText(text)
      .then(() => true)
      .catch(() => fallbackCopy(text))
  }
  return Promise.resolve(fallbackCopy(text))
}

function fallbackCopy(text: string): boolean {
  try {
    const ta = document.createElement("textarea")
    ta.value = text
    ta.style.cssText = "position:fixed;left:-9999px"
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand("copy")
    document.body.removeChild(ta)
    return ok
  } catch {
    return false
  }
}

function copyRichHtml(fullHtml: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const iframe = document.createElement("iframe")
      iframe.style.cssText = "position:fixed;left:-9999px;top:0;width:800px;height:600px;opacity:0"
      document.body.appendChild(iframe)

      const iDoc = iframe.contentDocument || iframe.contentWindow?.document
      if (!iDoc) {
        document.body.removeChild(iframe)
        resolve(false)
        return
      }
      iDoc.open()
      iDoc.write(fullHtml)
      iDoc.close()

      setTimeout(() => {
        try {
          if (navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
            const bodyContent = iDoc.querySelector(".message-list")?.outerHTML || iDoc.body.innerHTML
            const styleEl = iDoc.querySelector("style")
            const styleText = styleEl ? `<style>${styleEl.textContent}</style>` : ""
            const richClipHtml = styleText + bodyContent
            const plainText = iDoc.body.innerText || ""

            const htmlBlob = new Blob([richClipHtml], { type: "text/html" })
            const textBlob = new Blob([plainText], { type: "text/plain" })
            const item = new ClipboardItem({ "text/html": htmlBlob, "text/plain": textBlob })

            navigator.clipboard
              .write([item])
              .then(() => {
                document.body.removeChild(iframe)
                resolve(true)
              })
              .catch(() => {
                const ok = selectAndCopyFromIframe(iDoc)
                document.body.removeChild(iframe)
                resolve(ok)
              })
          } else {
            const ok = selectAndCopyFromIframe(iDoc)
            document.body.removeChild(iframe)
            resolve(ok)
          }
        } catch {
          document.body.removeChild(iframe)
          resolve(false)
        }
      }, 100)
    } catch {
      resolve(false)
    }
  })
}

function selectAndCopyFromIframe(iDoc: Document): boolean {
  try {
    const range = iDoc.createRange()
    range.selectNodeContents(iDoc.body)
    const sel = iDoc.getSelection()
    if (!sel) return false
    sel.removeAllRanges()
    sel.addRange(range)
    const ok = iDoc.execCommand("copy")
    sel.removeAllRanges()
    return ok
  } catch {
    return false
  }
}

// ══════════════════════════════════════════════════════════════
// 다이얼로그 열기 / 닫기
// ══════════════════════════════════════════════════════════════

export function openLogExportDialog(msgs: ExportMessage[], rName: string) {
  if (isOpen) closeLogExportDialog()
  isOpen = true

  rawMessages = msgs || []
  roomName = rName || ""
  settings = defaultSettings(roomName)

  const analysis = analyzeMessages(rawMessages)
  analysis.channels.forEach((_, key) => {
    settings.channels[key] = true
  })

  if (!document.getElementById("bwbr-led-style")) {
    const styleEl = document.createElement("style")
    styleEl.id = "bwbr-led-style"
    styleEl.textContent = getDialogStyles()
    document.head.appendChild(styleEl)
  }

  const overlay = el("div", { id: "bwbr-led-overlay" })
  // ⚠️ 바깥 영역(overlay)을 클릭해도 닫히지 않도록 이벤트 핸들러를 등록하지 않습니다.
  // 오직 우측 상단의 ✕ 버튼을 클릭할 때만 닫힙니다.

  const dialog = el("div", { id: "bwbr-led-dialog" })

  // Header
  const closeBtn = el("button", {
    className: "bwbr-led-close",
    textContent: "✕",
    title: "닫기",
    onClick: closeLogExportDialog
  })
  const header = el("div", { className: "bwbr-led-header" }, [
    el("div", { className: "bwbr-led-header-title" }, [
      el("span", { textContent: "📜" }),
      el("span", { textContent: "더 나은 로그 출력" })
    ]),
    closeBtn
  ])

  // Sidebar Tabs (스타일 탭 제거 → 일반 / 필터 / 내보내기)
  const tabDefs: Array<{ key: "general" | "filter" | "export"; label: string }> = [
    { key: "general", label: "일반" },
    { key: "filter", label: "필터" },
    { key: "export", label: "내보내기" }
  ]

  const tabsBar = el("div", { className: "bwbr-led-tabs" })
  const panels: Record<string, HTMLElement> = {
    general: buildGeneralPanel(),
    filter: buildFilterPanel(analysis),
    export: buildExportPanel()
  }

  const tabBtns: Record<string, HTMLElement> = {}
  for (const td of tabDefs) {
    const btn = el("button", {
      className: "bwbr-led-tab" + (td.key === "general" ? " active" : ""),
      textContent: td.label,
      onClick: () => switchTab(td.key)
    })
    tabBtns[td.key] = btn
    tabsBar.appendChild(btn)
  }

  function switchTab(key: "general" | "filter" | "export") {
    activeTab = key
    for (const k of Object.keys(tabBtns)) {
      tabBtns[k].classList.toggle("active", k === key)
      panels[k].classList.toggle("active", k === key)
    }
  }

  panels.general.classList.add("active")
  activeTab = "general"

  const sidebar = el("div", { className: "bwbr-led-sidebar" }, [
    tabsBar,
    panels.general,
    panels.filter,
    panels.export
  ])

  // Preview
  previewCountSpan = el("span", { textContent: "미리보기 로딩..." })
  const refreshBtn = el("button", {
    className: "bwbr-led-btn-xs",
    textContent: "🔄 새로고침",
    onClick: () => updatePreview()
  })
  const previewBar = el("div", { className: "bwbr-led-preview-bar" }, [previewCountSpan, refreshBtn])
  previewFrame = el("iframe", {
    className: "bwbr-led-preview-frame",
    sandbox: "allow-same-origin"
  }) as HTMLIFrameElement

  const previewArea = el("div", { className: "bwbr-led-preview" }, [previewBar, previewFrame])
  const body = el("div", { className: "bwbr-led-body" }, [sidebar, previewArea])

  // Footer
  const footerInfo = el("span", { className: "bwbr-led-footer-info", id: "bwbr-led-footer-info" })
  const resetBtn = el("button", {
    className: "bwbr-led-btn bwbr-led-btn-secondary",
    textContent: "초기화",
    onClick: () => {
      if (_embedAbortCtrl) _embedAbortCtrl.aborted = true
      settings = defaultSettings(roomName)
      analysis.channels.forEach((_, key) => {
        settings.channels[key] = true
      })
      const newGeneral = buildGeneralPanel()
      const newFilter = buildFilterPanel(analysis)
      const newExport = buildExportPanel()
      sidebar.replaceChild(newGeneral, panels.general)
      sidebar.replaceChild(newFilter, panels.filter)
      sidebar.replaceChild(newExport, panels.export)
      panels.general = newGeneral
      panels.filter = newFilter
      panels.export = newExport
      switchTab(activeTab)
      updatePreview()
    }
  })

  const txtExportBtn = el("button", {
    className: "bwbr-led-btn bwbr-led-btn-txt",
    textContent: "📄 TXT 파일 다운로드",
    onClick: () => executeTxtExport()
  })

  const exportBtn = el("button", {
    className: "bwbr-led-btn bwbr-led-btn-primary",
    id: "bwbr-led-footer-export",
    textContent: "📄 HTML 파일 다운로드",
    onClick: () => executeExport()
  })

  const footer = el("div", { className: "bwbr-led-footer" }, [
    footerInfo,
    el("div", { className: "bwbr-led-footer-actions" }, [resetBtn, txtExportBtn, exportBtn])
  ])

  dialog.appendChild(header)
  dialog.appendChild(body)
  dialog.appendChild(footer)
  overlay.appendChild(dialog)
  document.body.appendChild(overlay)

  requestAnimationFrame(() => updatePreview())
}

export function closeLogExportDialog() {
  isOpen = false
  if (previewDebounce) clearTimeout(previewDebounce)
  if (_embedAbortCtrl) _embedAbortCtrl.aborted = true
  previewFrame = null
  previewCountSpan = null
  const overlay = document.getElementById("bwbr-led-overlay")
  if (overlay) overlay.remove()
}

// ══════════════════════════════════════════════════════════════
// 코코포리아 톱니바퀴 메뉴에 "더 나은 로그 출력" 주입
// ══════════════════════════════════════════════════════════════

async function startLogExport() {
  if (_logExportBusy) return
  _logExportBusy = true
  showToast("📜 로그 데이터를 가져오는 중...")

  try {
    const data = await ccf.messages.getExportData()
    const msgs = data?.messages || []
    const rName = data?.roomName || ""
    showToast(`📜 ${msgs.length}건의 로그를 불러왔습니다.`)
    openLogExportDialog(msgs, rName)
  } catch (err: any) {
    console.error("[LogExport] 로그 추출 실패:", err)
    showToast("❌ 로그 추출 실패: " + (err?.message || "알 수 없는 오류"))
  } finally {
    _logExportBusy = false
  }
}

function tryInjectExportMenuItem(container: HTMLElement) {
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const items = container.querySelectorAll('li[role="menuitem"], li.MuiMenuItem-root')
      let logItem: HTMLElement | null = null
      for (const item of Array.from(items)) {
        const text = (item.textContent || "").trim()
        if (
          text.includes("ログ出力") ||
          text.includes("ログを出力") ||
          text === "로그 출력" ||
          text.toLowerCase().includes("log")
        ) {
          logItem = item as HTMLElement
          break
        }
      }
      if (!logItem) return
      if (logItem.parentElement?.querySelector?.(".bwbr-export-log-item")) return

      const exportItem = logItem.cloneNode(false) as HTMLElement
      exportItem.className = logItem.className
      exportItem.removeAttribute("id")
      exportItem.classList.add("bwbr-export-log-item")
      exportItem.setAttribute("role", "menuitem")
      exportItem.setAttribute("tabindex", "-1")
      exportItem.textContent = "더 나은 로그 출력"
      exportItem.style.color = "#90caf9"

      exportItem.addEventListener("mouseenter", () => {
        exportItem.style.backgroundColor = "rgba(144,202,249,0.08)"
      })
      exportItem.addEventListener("mouseleave", () => {
        exportItem.style.backgroundColor = ""
      })

      exportItem.addEventListener("click", (e) => {
        e.preventDefault()
        e.stopPropagation()
        const backdrop = container.querySelector(
          '.MuiBackdrop-root, [class*="Backdrop"]'
        ) as HTMLElement | null
        if (backdrop) backdrop.click()
        else container.style.display = "none"
        startLogExport()
      })

      logItem.insertAdjacentElement("afterend", exportItem)
    })
  )
}

export function initLogExport() {
  const bodyObserver = new MutationObserver((mutations) => {
    for (const m of mutations) {
      for (const node of Array.from(m.addedNodes)) {
        if (node.nodeType !== 1) continue
        const elNode = node as HTMLElement
        if (
          elNode.getAttribute?.("role") === "presentation" ||
          elNode.classList?.contains?.("MuiModal-root") ||
          elNode.classList?.contains?.("MuiPopover-root")
        ) {
          tryInjectExportMenuItem(elNode)
        }
      }
    }
  })
  bodyObserver.observe(document.body, { childList: true })
}
