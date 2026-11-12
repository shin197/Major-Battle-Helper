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
  exportFormat: "htmlFile" | "txtFile" | "jsonFile" | "mdFile"
}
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
let isOpen = false
let rawMessages: ExportMessage[] = []
let roomName = ""
let activeTab: "general" | "filter" | "export" = "general"
let previewDebounce: ReturnType<typeof setTimeout> | null = null
let _logExportBusy = false
// 이미지 Base64 캐시 (iconUrl → data:image/... URI)
let _imageBase64Cache: Record<string, string | null> = {}
let _embedAbortCtrl: { aborted: boolean } | null = null
let _embedProgress = { done: 0, total: 0, running: false }
function defaultSettings(defaultRoomName = "", minTs = 0, maxTs = 0): LogExportSettings {
  return {
    sessionTitle: defaultRoomName || "",
    subtitle: "",
    gmAndPlayers: "",
    showChannelName: true,
    showTimestamp: true,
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
    dateRangeStart: minTs ? formatDateForInput(minTs) : "",
    dateRangeEnd: maxTs ? formatDateForInput(maxTs) : "",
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
    if (!(m.text && m.text.trim()) && !m.diceResult) continue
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
// 메시지 필터링 & 그룹핑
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
    if (!(m.text && m.text.trim()) && !m.diceResult) continue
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
    const copy: ExportMessage & { _rawIdx: number } = { ...m, _rawIdx: i }
    if (copy.text) copy.text = cleanText(copy.text)
    if (copy.diceResult) {
      copy.diceResult = settings.includeDice ? copy.diceResult.replace(/^[\r\n]+|[\r\n]+$/g, "") : ""
    }
    results.push(copy)
  }
  return results
}
function groupMessages(
  filtered: Array<ExportMessage & { _rawIdx: number }>,
  excludedSet: Set<number> | null = null,
  stopMergeAfterDice = false
): MessageGroup[] {
  const groups: MessageGroup[] = []
  for (let i = 0; i < filtered.length; i++) {
    const m = filtered[i]
    const sys = isSystem(m)
    const wh = isWhisper(m)
    const ck = getChannelKey(m)
    const isExcl = !!(excludedSet && excludedSet.has(m._rawIdx))
    if (settings.mergeConsecutive && !isExcl && groups.length > 0) {
      const prev = groups[groups.length - 1]
      const prevLast = prev.items[prev.items.length - 1]
      const prevLastExcl = excludedSet && prevLast && excludedSet.has(prevLast._rawIdx)
      if (!prevLastExcl && sys && prev.type === "system" && prev.channelKey === ck) {
        prev.items.push(m)
        continue
      }
      const prevHasDice = !!(prevLast?.diceResult || prevLast?.roll)
      if (
        !prevLastExcl &&
        !sys &&
        !(stopMergeAfterDice && prevHasDice) &&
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
  return groups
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
  if (
    forPreview &&
    settings.showExcludedInPreview &&
    Object.keys(settings.excludedMsgIndices).length > 0
  ) {
    excludedSet = new Set(Object.keys(settings.excludedMsgIndices).map(Number))
    const saved = settings.excludedMsgIndices
    settings.excludedMsgIndices = {}
    filtered = filterMessages(rawMessages)
    settings.excludedMsgIndices = saved
  }
  const title = settings.sessionTitle || roomName || "세션 로그"
  const subtitle = settings.subtitle || ""
  const gmPlayers = settings.gmAndPlayers || ""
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
  const groups = groupMessages(filtered, excludedSet)
  // 메타 헤더 (부제 / GM·PL이 설정된 경우에만 출력)
  let metaHtml = ""
  const metaParts: string[] = []
  if (subtitle) metaParts.push(`<div>${escapeHtml(subtitle)}</div>`)
  if (gmPlayers) metaParts.push(`<div style="white-space:pre-wrap">${escapeHtml(gmPlayers)}</div>`)
  if (metaParts.length > 0) {
    metaHtml = `\n      <div class="log-meta">${metaParts.join("")}</div>\n`
  }
  const bodyParts: string[] = []
  for (const g of groups) {
    if (g.type === "system") {
      const firstSys = g.items[0]
      const chAttr = firstSys.channel || "main"
      const chPrefix =
        settings.showChannelName && !isMain(firstSys)
          ? `<span class="channel-name">[${escapeHtml(g.channelLabel || "")}]</span> `
          : ""
      const isSingleSys = g.items.length === 1
      if (isSingleSys || !forPreview) {
        const mergedText = g.items
          .map((it) => it.text || "")
          .filter(Boolean)
          .join("\n")
        const idxAttr =
          isSingleSys && forPreview && firstSys._rawIdx !== undefined
            ? ` data-msg-idx="${firstSys._rawIdx}"`
            : ""
        const exclClass =
          isSingleSys && excludedSet && excludedSet.has(firstSys._rawIdx) ? " msg-excluded" : ""
        bodyParts.push(
          `      <article class="message system${exclClass}" data-channel="${escapeHtml(chAttr)}"${idxAttr}>\n` +
            `        <div class="message-text">${chPrefix}${escapeHtml(mergedText)}</div>\n` +
            `      </article>\n`
        )
      } else {
        const sysLinesHtml = g.items
          .map((it, idx) => {
            const itIdxAttr = it._rawIdx !== undefined ? ` data-msg-idx="${it._rawIdx}"` : ""
            const itExcl = excludedSet && excludedSet.has(it._rawIdx) ? " msg-excluded" : ""
            const prefix = idx === 0 ? chPrefix : ""
            return `        <div class="message-text${itExcl}"${itIdxAttr}>${prefix}${escapeHtml(it.text || "")}</div>`
          })
          .join("\n")
        bodyParts.push(
          `      <article class="message system" data-channel="${escapeHtml(chAttr)}">\n` +
            `${sysLinesHtml}\n` +
            `      </article>\n`
        )
      }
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
    const timeStr =
      settings.showTimestamp && firstMsg.createdAt ? formatTime(firstMsg.createdAt) : ""
    const isoStr = firstMsg.createdAt ? formatIsoTime(firstMsg.createdAt) : ""
    const timeHtml = timeStr
      ? `\n            <time class="timestamp" datetime="${escapeHtml(isoStr)}">${escapeHtml(timeStr)}</time>`
      : ""
    const channelHtml =
      settings.showChannelName && !isMain(firstMsg)
        ? `\n            <span class="channel-name">[${escapeHtml(g.channelLabel || "")}]</span>`
        : ""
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
        itemInner += `          <span class="${rollCls}">${escapeHtml(m.diceResult)}</span>\n`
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
// TXT 생성 (메시지 정리 옵션 및 화자 콜론 포맷 적용)
// ══════════════════════════════════════════════════════════════
function generateExportTxt(): string {
  const filtered = filterMessages(rawMessages)
  const groups = groupMessages(filtered, null)
  const title = settings.sessionTitle || roomName || "세션 로그"
  const lines: string[] = []
  lines.push(title)
  if (settings.subtitle) lines.push(settings.subtitle)
  if (settings.gmAndPlayers) lines.push(settings.gmAndPlayers)
  lines.push("========================================")
  lines.push("")
  for (const g of groups) {
    if (g.type === "system") {
      const firstSys = g.items[0]
      const chLabel =
        settings.showChannelName && !isMain(firstSys) ? `[${g.channelLabel || ""}] ` : ""
      const mergedSysText = g.items
        .map((m, idx) => `${idx === 0 ? chLabel : ""}${m.text || ""}`)
        .filter(Boolean)
        .join("\n")
      lines.push(mergedSysText)
      lines.push("")
      continue
    }
    const firstMsg = g.items[0]
    let speaker = g.speaker || ""
    if (g.isWhisper && g.toName) {
      speaker += ` → ${g.toName}`
    }
    const metaParts: string[] = []
    if (settings.showTimestamp && firstMsg.createdAt) {
      metaParts.push(formatTime(firstMsg.createdAt))
    }
    if (settings.showChannelName && !isMain(firstMsg)) {
      metaParts.push(`[${g.channelLabel || ""}]`)
    }
    const headerLine =
      metaParts.length > 0 ? `${speaker} (${metaParts.join(" ")}) :` : `${speaker} :`
    lines.push(headerLine)
    for (const m of g.items) {
      if (m.text) {
        lines.push(m.text)
      }
      if (m.diceResult) {
        lines.push(m.diceResult)
      }
    }
    lines.push("")
  }
  return lines.join("\n")
}
// ══════════════════════════════════════════════════════════════
// JSON 생성
// ══════════════════════════════════════════════════════════════
function generateExportJson(): string {
  const filtered = filterMessages(rawMessages)
  const groups = groupMessages(filtered, null, true)
  const title = settings.sessionTitle || roomName || "세션 로그"
  const messagesOut = groups.map((g) => {
    if (g.type === "system") {
      const m = g.items[0]
      const texts = g.items.map((it) => it.text).filter(Boolean)
      return {
        type: "system",
        channel: m.channel || "main",
        channelName: g.channelLabel || "메인",
        createdAt: m.createdAt || 0,
        timestamp: settings.showTimestamp && m.createdAt ? formatTime(m.createdAt) : undefined,
        text: texts.join("\n")
      }
    }
    const firstMsg = g.items[0]
    const texts = g.items.map((m) => m.text).filter(Boolean)
    const diceResults = g.items.map((m) => m.diceResult).filter(Boolean)
    const rollObj = g.items.find((m) => m.roll)?.roll || undefined
    return {
      type: "normal",
      speaker: g.speaker || "",
      to: firstMsg.to || undefined,
      toName: g.toName || undefined,
      color: g.color || "#e0e0e0",
      iconUrl: firstMsg.iconUrl ? resolveImgUrl(firstMsg.iconUrl) : "",
      channel: firstMsg.channel || "main",
      channelName: g.channelLabel || "메인",
      createdAt: firstMsg.createdAt || 0,
      timestamp:
        settings.showTimestamp && firstMsg.createdAt ? formatTime(firstMsg.createdAt) : undefined,
      text: texts.join("\n"),
      diceResult: diceResults.length > 0 ? diceResults.join("\n") : undefined,
      roll: rollObj
    }
  })
  const payload: Record<string, any> = {
    title,
    ...(settings.subtitle ? { subtitle: settings.subtitle } : {}),
    ...(settings.gmAndPlayers ? { gmAndPlayers: settings.gmAndPlayers } : {}),
    messageCount: messagesOut.length,
    messages: messagesOut
  }
  return JSON.stringify(payload, null, 2)
}
// ══════════════════════════════════════════════════════════════
// 마크다운 (.md) 생성
// ══════════════════════════════════════════════════════════════
function generateExportMd(): string {
  const filtered = filterMessages(rawMessages)
  const groups = groupMessages(filtered, null)
  const title = settings.sessionTitle || roomName || "세션 로그"
  const lines: string[] = []
  lines.push(`# ${title}`)
  if (settings.subtitle) lines.push(`### ${settings.subtitle}`)
  if (settings.gmAndPlayers) lines.push(settings.gmAndPlayers)
  lines.push("")
  lines.push("---")
  lines.push("")
  for (const g of groups) {
    if (g.type === "system") {
      const firstSys = g.items[0]
      const chLabel =
        settings.showChannelName && !isMain(firstSys) ? `*[${g.channelLabel || ""}]* ` : ""
      const mergedSysText = g.items
        .map((m) => m.text || "")
        .filter(Boolean)
        .join("\n")
      const sysLines = mergedSysText.split("\n")
      sysLines.forEach((ln, idx) => {
        lines.push(`> ${idx === 0 ? chLabel : ""}${ln}`)
      })
      lines.push("")
      continue
    }
    const firstMsg = g.items[0]
    let speaker = g.speaker || ""
    if (g.isWhisper && g.toName) {
      speaker += ` → ${g.toName}`
    }
    const metaParts: string[] = []
    if (settings.showTimestamp && firstMsg.createdAt) {
      metaParts.push(formatTime(firstMsg.createdAt))
    }
    if (settings.showChannelName && !isMain(firstMsg)) {
      metaParts.push(`[${g.channelLabel || ""}]`)
    }
    const headerLine =
      metaParts.length > 0
        ? `**${speaker}** *(${metaParts.join(" ")})* :`
        : `**${speaker}** :`
    lines.push(headerLine)
    for (const m of g.items) {
      if (m.text) {
        lines.push(m.text)
      }
      if (m.diceResult) {
        const dLines = m.diceResult.split("\n")
        for (const dl of dLines) {
          lines.push(`\`${dl}\``)
        }
      }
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
#bwbr-led-overlay,#bwbr-led-overlay *{box-sizing:border-box}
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
.bwbr-led-panel{flex:1;overflow-y:auto;overflow-x:hidden;padding:16px;display:none}
.bwbr-led-panel.active{display:block}
.bwbr-led-panel::-webkit-scrollbar{width:5px}
.bwbr-led-panel::-webkit-scrollbar-thumb{background:rgba(255,255,255,.15);border-radius:3px}
.bwbr-led-section{margin-bottom:18px}
.bwbr-led-section-title{font-size:11px;font-weight:700;color:#90caf9;text-transform:uppercase;letter-spacing:.5px;margin-bottom:8px;display:flex;align-items:center;gap:6px}
.bwbr-led-field{margin-bottom:10px}
.bwbr-led-label{display:block;font-size:12px;color:#bbb;margin-bottom:4px}
.bwbr-led-sublabel{font-size:11px;color:#777;margin-top:2px}
.bwbr-led-input,.bwbr-led-textarea,.bwbr-led-select{box-sizing:border-box;width:100%;max-width:100%;padding:7px 10px;background:#262626;border:1px solid rgba(255,255,255,.12);border-radius:6px;color:#e0e0e0;font-size:13px;font-family:inherit;outline:none;transition:border-color .15s}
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
.bwbr-led-preview-frame{flex:1;border:none;width:100%;height:100%;background:#121212}
.bwbr-led-footer{display:flex;align-items:center;justify-content:space-between;padding:10px 20px;background:#161616;border-top:1px solid rgba(255,255,255,.08);flex-shrink:0;gap:10px}
.bwbr-led-footer-left{display:flex;align-items:center;gap:10px}
.bwbr-led-footer-info{font-size:12px;color:#888}
.bwbr-led-footer-actions{display:flex;gap:8px;align-items:center}
.bwbr-led-btn{padding:8px 18px;border-radius:6px;font-size:13px;font-weight:600;font-family:inherit;cursor:pointer;border:1px solid transparent;transition:all .15s;display:inline-flex;align-items:center;gap:6px}
.bwbr-led-btn-primary{background:#2196f3;color:#fff}
.bwbr-led-btn-primary:hover{background:#1976d2}
.bwbr-led-btn-txt{background:#2e7d32;color:#fff}
.bwbr-led-btn-txt:hover{background:#1b5e20}
.bwbr-led-btn-json{background:#ef6c00;color:#fff}
.bwbr-led-btn-json:hover{background:#e65100}
.bwbr-led-btn-md{background:#7b1fa2;color:#fff}
.bwbr-led-btn-md:hover{background:#6a1b9a}
.bwbr-led-btn-secondary{background:rgba(255,255,255,.06);color:#ccc;border-color:rgba(255,255,255,.12)}
.bwbr-led-btn-secondary:hover{background:rgba(255,255,255,.1);color:#fff}
.bwbr-led-export-option{display:flex;align-items:flex-start;gap:12px;padding:12px;border-radius:8px;border:1px solid rgba(255,255,255,.08);margin-bottom:8px;cursor:pointer;transition:all .15s}
.bwbr-led-export-option:hover{background:rgba(255,255,255,.03);border-color:rgba(255,255,255,.15)}
.bwbr-led-export-option.selected{background:rgba(33,150,243,.08);border-color:#2196f3}
.bwbr-led-export-option.selected-txt{background:rgba(46,125,50,.15);border-color:#4caf50}
.bwbr-led-export-option.selected-txt .bwbr-led-export-title{color:#81c784}
.bwbr-led-export-radio{margin-top:2px;accent-color:#2196f3}
.bwbr-led-export-option.selected-txt .bwbr-led-export-radio{accent-color:#4caf50}
.bwbr-led-export-option.selected-json{background:rgba(239,108,0,.15);border-color:#ff9800}
.bwbr-led-export-option.selected-json .bwbr-led-export-title{color:#ffb74d}
.bwbr-led-export-option.selected-json .bwbr-led-export-radio{accent-color:#ff9800}
.bwbr-led-export-option.selected-md{background:rgba(123,31,162,.18);border-color:#ab47bc}
.bwbr-led-export-option.selected-md .bwbr-led-export-title{color:#ce93d8}
.bwbr-led-export-option.selected-md .bwbr-led-export-radio{accent-color:#ab47bc}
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
          "활성화하면 프로필 아이콘을 파일 내부에 직접 포함하여 오프라인에서도 표시됩니다. (파일 크기 증가)",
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
  // 시간 범위 필터 (기본값: 첫 메시지 시간 ~ 마지막 메시지 시간)
  const defaultStartStr = analysis.minTs ? formatDateForInput(analysis.minTs) : ""
  const defaultEndStr = analysis.maxTs ? formatDateForInput(analysis.maxTs) : ""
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
  startInput.value = settings.dateRangeStart
  endInput.value = settings.dateRangeEnd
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
      settings.dateRangeStart = defaultStartStr
      settings.dateRangeEnd = defaultEndStr
      startInput.value = defaultStartStr
      endInput.value = defaultEndStr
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
  const formats: Array<{
    key: LogExportSettings["exportFormat"]
    icon: string
    title: string
    desc: string
  }> = [
      {
        key: "htmlFile",
        icon: "📄",
        title: "HTML 파일 다운로드",
        desc: "코코포리아 기본 스타일의 독립 실행 가능한 .html 파일로 저장합니다."
      },
      {
        key: "txtFile",
        icon: "📄",
        title: "TXT 파일로 다운로드",
        desc: "메시지 정리 옵션이 반영된 일반 텍스트(.txt) 파일로 저장합니다."
      },
      {
        key: "jsonFile",
        icon: "🗂️",
        title: "JSON 파일로 다운로드",
        desc: "메시지 데이터와 속성(색상, 시간, 주사위 정보 등)을 구조화된 .json 파일로 저장합니다."
      },
      {
        key: "mdFile",
        icon: "📓",
        title: "MD 파일로 다운로드",
        desc: "노션, 옵시디언, 블로그 등에 바로 활용할 수 있는 마크다운(.md) 파일로 저장합니다."
      }
    ]
  const optionsContainer = el("div")
  function renderOptions() {
    optionsContainer.innerHTML = ""
    for (const f of formats) {
      const selected = settings.exportFormat === f.key
      const isTxt = f.key === "txtFile"
      const selectedClass = selected
        ? f.key === "txtFile"
          ? " selected-txt"
          : f.key === "jsonFile"
            ? " selected-json"
            : f.key === "mdFile"
              ? " selected-md"
              : " selected"
        : ""
      const radio = el("input", {
        type: "radio",
        name: "bwbr-export-fmt",
        className: "bwbr-led-export-radio"
      }) as HTMLInputElement
      radio.checked = selected
      const opt = el(
        "div",
        {
          className: "bwbr-led-export-option" + selectedClass,
          onClick: () => {
            settings.exportFormat = f.key
            renderOptions()
            updateExportButtonLabel()
            updatePreview()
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
  panel.appendChild(makeSection("📦 내보내기 형식", [optionsContainer]))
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
  return panel
}
// ══════════════════════════════════════════════════════════════
// 미리보기 & 내보내기 실행
// ══════════════════════════════════════════════════════════════
let previewFrame: HTMLIFrameElement | null = null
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
    (m) => (m.text && m.text.trim()) || m.diceResult
  ).length
  const exclCount = Object.keys(settings.excludedMsgIndices).length
  const footerInfo = document.getElementById("bwbr-led-footer-info")
  if (footerInfo) {
    footerInfo.textContent =
      `미리보기: ${filtered.length} / ${totalValid}건` +
      (exclCount > 0 ? ` (클릭 제외: ${exclCount}건)` : " (메시지 클릭으로 개별 제외)")
  }
  const statsDiv = document.getElementById("bwbr-led-export-stats")
  if (statsDiv) {
    const outContent =
      settings.exportFormat === "txtFile"
        ? generateExportTxt()
        : settings.exportFormat === "jsonFile"
          ? generateExportJson()
          : settings.exportFormat === "mdFile"
            ? generateExportMd()
            : html
    const byteSize = new Blob([outContent]).size
    const sizeStr =
      byteSize > 1048576
        ? (byteSize / 1048576).toFixed(1) + " MB"
        : (byteSize / 1024).toFixed(1) + " KB"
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
    txtFile: "📄 TXT 파일로 다운로드",
    jsonFile: "🗂️ JSON 파일로 다운로드",
    mdFile: "📓 MD 파일로 다운로드"
  }
  const text = labels[settings.exportFormat] || "📥 내보내기"
  const footerBtn = document.getElementById("bwbr-led-footer-export")
  if (footerBtn) {
    footerBtn.textContent = text
    const isTxt = settings.exportFormat === "txtFile"
    footerBtn.classList.toggle("bwbr-led-btn-txt", isTxt)
    footerBtn.classList.toggle("bwbr-led-btn-primary", settings.exportFormat === "htmlFile")
    footerBtn.classList.toggle("bwbr-led-btn-txt", settings.exportFormat === "txtFile")
    footerBtn.classList.toggle("bwbr-led-btn-json", settings.exportFormat === "jsonFile")
    footerBtn.classList.toggle("bwbr-led-btn-md", settings.exportFormat === "mdFile")
  }
}
function getSafeFilenameTitle(): string {
  return (settings.sessionTitle || roomName || "cocofolia")
    .replace(/[\\/:*?"<>|]/g, "_")
    .trim()
}
function executeExport() {
  const safeTitle = getSafeFilenameTitle()
  switch (settings.exportFormat) {
    case "htmlFile": {
      const html = generateExportHtml(false)
      const filename = `${safeTitle}_html_log.html`
      downloadFile(filename, html, "text/html")
      showToast(`✅ ${filename} 다운로드 완료!`)
      break
    }
    case "txtFile": {
      const txt = generateExportTxt()
      const filename = `${safeTitle}_log.txt`
      downloadFile(filename, txt, "text/plain")
      showToast(`✅ ${filename} 다운로드 완료!`)
      break
    }
    case "jsonFile": {
      const json = generateExportJson()
      const filename = `${safeTitle}_log.json`
      downloadFile(filename, json, "application/json")
      showToast(`✅ ${filename} 다운로드 완료!`)
      break
    }
    case "mdFile": {
      const md = generateExportMd()
      const filename = `${safeTitle}_log.md`
      downloadFile(filename, md, "text/markdown")
      showToast(`✅ ${filename} 다운로드 완료!`)
      break
    }
  }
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

// ══════════════════════════════════════════════════════════════
// 다이얼로그 열기 / 닫기
// ══════════════════════════════════════════════════════════════
export function openLogExportDialog(msgs: ExportMessage[], rName: string) {
  if (isOpen) closeLogExportDialog()
  isOpen = true
  rawMessages = msgs || []
  roomName = rName || ""
  const analysis = analyzeMessages(rawMessages)
  settings = defaultSettings(roomName, analysis.minTs, analysis.maxTs)
  analysis.channels.forEach((_, key) => {
    settings.channels[key] = true
  })
  let styleEl = document.getElementById("bwbr-led-style") as HTMLStyleElement | null
  if (!styleEl) {
    styleEl = document.createElement("style")
    styleEl.id = "bwbr-led-style"
    document.head.appendChild(styleEl)
  }
  styleEl.textContent = getDialogStyles()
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
  // Sidebar Tabs (일반 / 필터 / 내보내기)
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
  // Preview (상단 바 제거 → 하단 푸터로 이동)
  previewFrame = el("iframe", {
    className: "bwbr-led-preview-frame",
    sandbox: "allow-same-origin"
  }) as HTMLIFrameElement
  const previewArea = el("div", { className: "bwbr-led-preview" }, [previewFrame])
  const body = el("div", { className: "bwbr-led-body" }, [sidebar, previewArea])
  // Footer (좌측: 미리보기 건수 + 새로고침 버튼 / 우측: 초기화 + 내보내기 버튼)
  const footerInfo = el("span", {
    className: "bwbr-led-footer-info",
    id: "bwbr-led-footer-info",
    textContent: "미리보기 로딩..."
  })
  const refreshBtn = el("button", {
    className: "bwbr-led-btn-xs",
    textContent: "🔄 새로고침",
    onClick: () => updatePreview()
  })
  const footerLeft = el("div", { className: "bwbr-led-footer-left" }, [footerInfo, refreshBtn])
  const resetBtn = el("button", {
    className: "bwbr-led-btn bwbr-led-btn-secondary",
    textContent: "초기화",
    onClick: () => {
      if (_embedAbortCtrl) _embedAbortCtrl.aborted = true
      settings = defaultSettings(roomName, analysis.minTs, analysis.maxTs)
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
  const exportBtn = el("button", {
    className: "bwbr-led-btn bwbr-led-btn-primary",
    id: "bwbr-led-footer-export",
    textContent: "📄 HTML 파일 다운로드",
    onClick: () => executeExport()
  })
  const footer = el("div", { className: "bwbr-led-footer" }, [
    footerLeft,
    el("div", { className: "bwbr-led-footer-actions" }, [resetBtn, exportBtn])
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
