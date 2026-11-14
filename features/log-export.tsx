import React, { useEffect, useMemo, useRef, useState } from "react"
import { createRoot, type Root } from "react-dom/client"

import { ccf } from "~core/isolated/ccfolia-api"
import { showToast } from "~utils/isolated/toast"

// ══════════════════════════════════════════════════════════════
// 타입 정의
// ══════════════════════════════════════════════════════════════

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

type ExportFormat = "htmlFile" | "txtFile" | "jsonFile" | "mdFile"
type TabKey = "general" | "filter" | "export"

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
  exportFormat: ExportFormat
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

interface EmbedProgress {
  done: number
  total: number
  running: boolean
  failed: number
}

// 이미지 Base64 캐시 (iconUrl → data:image/... URI)
const _imageBase64Cache: Record<string, string | null> = {}

function createDefaultSettings(
  defaultRoomName = "",
  minTs = 0,
  maxTs = 0,
  channelKeys: string[] = []
): LogExportSettings {
  const channels: Record<string, boolean> = {}
  for (const k of channelKeys) channels[k] = true

  return {
    sessionTitle: defaultRoomName || "",
    subtitle: "",
    gmAndPlayers: "",
    showChannelName: true,
    showTimestamp: true,
    embedImages: false,
    mergeConsecutive: false,
    cleanBlankLines: true,
    channels,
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
  const ch = (msg.channel || "").trim().toLowerCase()
  if (ch === "main" || ch === "메인" || ch === "メイン") {
    return "메인"
  }
  if (ch === "info" || ch === "정보" || ch === "情報") {
    return "정보"
  }
  if (ch === "other" || ch === "잡담" || ch === "雑談") {
    return "잡담"
  }
  if (!ch) {
    const cn = (msg.channelName || "").trim().toLowerCase()
    if (cn === "main" || cn === "메인" || cn === "メイン") return "메인"
    if (cn === "info" || cn === "정보" || cn === "情報") return "정보"
    if (cn === "other" || cn === "잡담" || cn === "雑談") return "잡담"
    return (msg.channelName || "").trim() || "메인"
  }

  return (msg.channelName || "").trim() || (msg.channel || "").trim()
}

function cleanText(t: string, cleanBlankLines: boolean): string {
  if (!t) return ""
  t = t.replace(/\r\n/g, "\n")
  if (!cleanBlankLines) return t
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

function fetchImageAsDataUri(url: string): Promise<string | null> {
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

function collectImageUrls(msgs: ExportMessage[]): string[] {
  const set = new Set<string>()
  for (const m of msgs) {
    if (m.iconUrl) set.add(m.iconUrl)
  }
  return Array.from(set)
}

function resolveImgUrl(url: string, embedImages: boolean): string {
  if (!url) return ""
  if (embedImages && _imageBase64Cache[url]) {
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
// 메시지 필터링 & 그룹핑 & 포맷별 출력 생성
// ══════════════════════════════════════════════════════════════

function filterMessages(
  msgs: ExportMessage[],
  settings: LogExportSettings,
  ignoreExcludedIndices = false
): Array<ExportMessage & { _rawIdx: number }> {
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
    if (!ignoreExcludedIndices && settings.excludedMsgIndices[i]) continue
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
    if (copy.text) copy.text = cleanText(copy.text, settings.cleanBlankLines)
    if (copy.diceResult) {
      copy.diceResult = settings.includeDice ? copy.diceResult.replace(/^[\r\n]+|[\r\n]+$/g, "") : ""
    }
    results.push(copy)
  }
  return results
}

function groupMessages(
  filtered: Array<ExportMessage & { _rawIdx: number }>,
  mergeConsecutive: boolean,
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

    if (mergeConsecutive && !isExcl && groups.length > 0) {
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

function generateExportHtml(
  rawMessages: ExportMessage[],
  roomName: string,
  settings: LogExportSettings,
  forPreview = false
): string {
  let excludedSet: Set<number> | null = null
  const hasExcluded = Object.keys(settings.excludedMsgIndices).length > 0
  const showExcl = forPreview && settings.showExcludedInPreview && hasExcluded

  if (showExcl) {
    excludedSet = new Set(Object.keys(settings.excludedMsgIndices).map(Number))
  }
  const filtered = filterMessages(rawMessages, settings, showExcl)

  const title = settings.sessionTitle || roomName || "세션 로그"
  const subtitle = settings.subtitle || ""
  const gmPlayers = settings.gmAndPlayers || ""

  const avatarMap = new Map<string, number>()
  const avatarRules: string[] = []
  for (const m of filtered) {
    if (!isSystem(m) && m.iconUrl) {
      const resolved = resolveImgUrl(m.iconUrl, settings.embedImages)
      if (resolved && !avatarMap.has(resolved)) {
        const idx = avatarMap.size
        avatarMap.set(resolved, idx)
        avatarRules.push(
          `      .avatar-image-${idx} {\n        background-image: url("${resolved}");\n      }\n`
        )
      }
    }
  }

  const groups = groupMessages(filtered, settings.mergeConsecutive, excludedSet)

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
        settings.showChannelName
          ? `<span class="channel-name">[${escapeHtml(g.channelLabel || "")}]</span>\n`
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
    const resolvedIcon = firstMsg.iconUrl
      ? resolveImgUrl(firstMsg.iconUrl, settings.embedImages)
      : ""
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
      settings.showChannelName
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

  return `<!DOCTYPE html>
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
}

function generateExportTxt(
  rawMessages: ExportMessage[],
  roomName: string,
  settings: LogExportSettings
): string {
  const filtered = filterMessages(rawMessages, settings)
  const groups = groupMessages(filtered, settings.mergeConsecutive, null)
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
      const timePart =
        settings.showTimestamp && firstSys.createdAt ? `(${formatTime(firstSys.createdAt)})` : ""
      const chPart =
        settings.showChannelName ? `[${g.channelLabel || ""}]` : ""
      const headerParts = ["system", timePart, chPart].filter(Boolean).join(" ")
      const headerLine = `${headerParts} :`
      lines.push(headerLine)
      for (const m of g.items) {
        if (m.text) lines.push(m.text)
      }
      lines.push("")
      continue
    }

    const firstMsg = g.items[0]
    let speaker = g.speaker || ""
    if (g.isWhisper && g.toName) {
      speaker += ` → ${g.toName}`
    }
    const timePart =
      settings.showTimestamp && firstMsg.createdAt ? `(${formatTime(firstMsg.createdAt)})` : ""
    const chPart =
      settings.showChannelName ? `[${g.channelLabel || ""}]` : ""
    const headerParts = [speaker, timePart, chPart].filter(Boolean).join(" ")
    const headerLine = `${headerParts} :`
    lines.push(headerLine)
    for (const m of g.items) {
      if (m.text) lines.push(m.text)
      if (m.diceResult) lines.push(m.diceResult)
    }
    lines.push("")
  }
  return lines.join("\n")
}

function generateExportJson(
  rawMessages: ExportMessage[],
  roomName: string,
  settings: LogExportSettings
): string {
  const filtered = filterMessages(rawMessages, settings)
  const groups = groupMessages(filtered, settings.mergeConsecutive, null, true)
  const title = settings.sessionTitle || roomName || "세션 로그"

  // 이미지 고유 ID 매핑 및 Base64 참조 딕셔너리 구축 (중복 저장 방지)
  const imageMap = new Map<string, string>() // rawUrl -> id
  const imagesDict: Record<string, string> = {}
  let imgCounter = 0

  function getImageId(rawUrl: string): string {
    if (!imageMap.has(rawUrl)) {
      let key = `img_${imgCounter++}`
      try {
        const urlObj = new URL(rawUrl)
        const pathSegments = urlObj.pathname.split("/").filter(Boolean)
        const last = pathSegments[pathSegments.length - 1]
        if (last && last.length >= 8 && /^[a-zA-Z0-9_-]+$/.test(last)) {
          key = last
        }
      } catch {
        // fallback to img_{n}
      }
      imageMap.set(rawUrl, key)
    }
    return imageMap.get(rawUrl)!
  }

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

    let iconImage: string | undefined = undefined
    let iconUrl: string | undefined = undefined

    if (firstMsg.iconUrl) {
      if (settings.embedImages) {
        const id = getImageId(firstMsg.iconUrl)
        iconImage = id
        const resolved = resolveImgUrl(firstMsg.iconUrl, true)
        if (resolved && resolved.startsWith("data:")) {
          imagesDict[id] = resolved
        }
      } else {
        iconUrl = firstMsg.iconUrl
      }
    }

    return {
      type: "normal",
      speaker: g.speaker || "",
      to: firstMsg.to || undefined,
      toName: g.toName || undefined,
      color: g.color || "#e0e0e0",
      ...(settings.embedImages ? { iconImage } : { iconUrl }),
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
    messages: messagesOut,
    ...(settings.embedImages && Object.keys(imagesDict).length > 0 ? { images: imagesDict } : {})
  }
  return JSON.stringify(payload, null, 2)
}

function generateExportMd(
  rawMessages: ExportMessage[],
  roomName: string,
  settings: LogExportSettings
): string {
  const filtered = filterMessages(rawMessages, settings)
  const groups = groupMessages(filtered, settings.mergeConsecutive, null)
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
        settings.showChannelName ? `*[${g.channelLabel || ""}]* ` : ""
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
    const timePart =
      settings.showTimestamp && firstMsg.createdAt ? `*(${formatTime(firstMsg.createdAt)})*` : ""
    const chPart =
      settings.showChannelName ? `*[${g.channelLabel || ""}]*` : ""
    const headerParts = [`**${speaker}**`, timePart, chPart].filter(Boolean).join(" ")
    const headerLine = `${headerParts} :`
    lines.push(headerLine)
    for (const m of g.items) {
      if (m.text) lines.push(m.text)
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
// 스타일 정의
// ══════════════════════════════════════════════════════════════

const DIALOG_STYLES = `
#mb-led-overlay,#mb-led-overlay *{box-sizing:border-box}
#mb-led-overlay{position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.65);display:flex;align-items:center;justify-content:center;font-family:'Noto Sans KR','Malgun Gothic',-apple-system,sans-serif;color:#e0e0e0;animation:mb-led-fadein .18s ease}
@keyframes mb-led-fadein{from{opacity:0}to{opacity:1}}
#mb-led-dialog{width:92vw;max-width:1280px;height:86vh;max-height:860px;background:#1e1e1e;border-radius:12px;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 24px 80px rgba(0,0,0,.7),0 0 1px rgba(255,255,255,.1)}
.mb-led-header{display:flex;align-items:center;justify-content:space-between;padding:12px 20px;background:#161616;border-bottom:1px solid rgba(255,255,255,.08);flex-shrink:0}
.mb-led-header-title{font-size:15px;font-weight:700;color:#90caf9;display:flex;align-items:center;gap:8px}
.mb-led-close{background:none;border:none;color:#888;font-size:20px;cursor:pointer;padding:4px 8px;border-radius:6px;line-height:1}
.mb-led-close:hover{background:rgba(255,255,255,.08);color:#fff}
.mb-led-body{display:flex;flex:1;overflow:hidden}
.mb-led-sidebar{width:380px;min-width:320px;background:#191919;border-right:1px solid rgba(255,255,255,.08);display:flex;flex-direction:column;flex-shrink:0}
.mb-led-tabs{display:flex;border-bottom:1px solid rgba(255,255,255,.08);background:#151515;flex-shrink:0}
.mb-led-tab{flex:1;padding:10px 4px;text-align:center;font-size:12px;font-weight:600;color:#888;background:none;border:none;border-bottom:2px solid transparent;cursor:pointer;transition:all .15s}
.mb-led-tab:hover{color:#bbb;background:rgba(255,255,255,.02)}
.mb-led-tab.active{color:#90caf9;border-bottom-color:#90caf9;background:rgba(144,202,249,.04)}
.mb-led-panel{flex:1;overflow-y:auto;overflow-x:hidden;padding:16px}
.mb-led-panel::-webkit-scrollbar{width:5px}
.mb-led-panel::-webkit-scrollbar-thumb{background:rgba(255,255,255,.15);border-radius:3px}
.mb-led-section{margin-bottom:18px}
.mb-led-section-title{font-size:11px;font-weight:700;color:#90caf9;text-transform:uppercase;letter-spacing:.5px;margin-bottom:8px;display:flex;align-items:center;gap:6px}
.mb-led-field{margin-bottom:10px}
.mb-led-label{display:block;font-size:12px;color:#bbb;margin-bottom:4px}
.mb-led-sublabel{font-size:11px;color:#777;margin-top:2px}
.mb-led-input,.mb-led-textarea,.mb-led-select{box-sizing:border-box;width:100%;max-width:100%;padding:7px 10px;background:#262626;border:1px solid rgba(255,255,255,.12);border-radius:6px;color:#e0e0e0;font-size:13px;font-family:inherit;outline:none;transition:border-color .15s}
.mb-led-input:focus,.mb-led-textarea:focus,.mb-led-select:focus{border-color:#90caf9}
.mb-led-textarea{resize:vertical;min-height:54px}
.mb-led-toggle{display:flex;align-items:center;justify-content:space-between;padding:6px 0;cursor:pointer;user-select:none}
.mb-led-toggle-label{font-size:12.5px;color:#ccc;flex:1;padding-right:8px}
.mb-led-switch{position:relative;width:36px;height:20px;flex-shrink:0}
.mb-led-switch input{opacity:0;width:0;height:0}
.mb-led-slider{position:absolute;inset:0;background:#444;border-radius:10px;transition:.2s;cursor:pointer}
.mb-led-slider:before{content:'';position:absolute;width:16px;height:16px;left:2px;bottom:2px;background:#fff;border-radius:50%;transition:.2s}
.mb-led-switch input:checked+.mb-led-slider{background:#2196f3}
.mb-led-switch input:checked+.mb-led-slider:before{transform:translateX(16px)}
.mb-led-chip-list{display:flex;flex-wrap:wrap;gap:6px;margin-top:4px}
.mb-led-chip{display:inline-flex;align-items:center;gap:5px;padding:4px 10px;border-radius:16px;font-size:12px;cursor:pointer;user-select:none;border:1px solid rgba(255,255,255,.15);background:rgba(255,255,255,.06);color:#ccc;transition:all .15s}
.mb-led-chip.active{background:rgba(33,150,243,.2);border-color:#2196f3;color:#90caf9}
.mb-led-chip.excluded{background:rgba(244,67,54,.12);border-color:rgba(244,67,54,.4);color:#ef9a9a;text-decoration:line-through;opacity:.7}
.mb-led-chip-dot{width:8px;height:8px;border-radius:50%;flex-shrink:0}
.mb-led-chip-count{font-size:10px;color:#888}
.mb-led-preview{flex:1;display:flex;flex-direction:column;background:#111;overflow:hidden}
.mb-led-preview-frame{flex:1;border:none;width:100%;height:100%;background:#121212}
.mb-led-footer{display:flex;align-items:center;justify-content:space-between;padding:10px 20px;background:#161616;border-top:1px solid rgba(255,255,255,.08);flex-shrink:0;gap:10px}
.mb-led-footer-left{display:flex;align-items:center;gap:10px}
.mb-led-footer-info{font-size:12px;color:#888}
.mb-led-footer-actions{display:flex;gap:8px;align-items:center}
.mb-led-btn{padding:8px 18px;border-radius:6px;font-size:13px;font-weight:600;font-family:inherit;cursor:pointer;border:1px solid transparent;transition:all .15s;display:inline-flex;align-items:center;gap:6px}
.mb-led-btn-primary{background:#2196f3;color:#fff}
.mb-led-btn-primary:hover{background:#1976d2}
.mb-led-btn-txt{background:#2e7d32;color:#fff}
.mb-led-btn-txt:hover{background:#1b5e20}
.mb-led-btn-json{background:#ef6c00;color:#fff}
.mb-led-btn-json:hover{background:#e65100}
.mb-led-btn-md{background:#7b1fa2;color:#fff}
.mb-led-btn-md:hover{background:#6a1b9a}
.mb-led-btn-secondary{background:rgba(255,255,255,.06);color:#ccc;border-color:rgba(255,255,255,.12)}
.mb-led-btn-secondary:hover{background:rgba(255,255,255,.1);color:#fff}
.mb-led-export-option{display:flex;align-items:flex-start;gap:12px;padding:12px;border-radius:8px;border:1px solid rgba(255,255,255,.08);margin-bottom:8px;cursor:pointer;transition:all .15s}
.mb-led-export-option:hover{background:rgba(255,255,255,.03);border-color:rgba(255,255,255,.15)}
.mb-led-export-option.selected{background:rgba(33,150,243,.08);border-color:#2196f3}
.mb-led-export-option.selected-txt{background:rgba(46,125,50,.15);border-color:#4caf50}
.mb-led-export-option.selected-txt .mb-led-export-title{color:#81c784}
.mb-led-export-radio{margin-top:2px;accent-color:#2196f3}
.mb-led-export-option.selected-txt .mb-led-export-radio{accent-color:#4caf50}
.mb-led-export-option.selected-json{background:rgba(239,108,0,.15);border-color:#ff9800}
.mb-led-export-option.selected-json .mb-led-export-title{color:#ffb74d}
.mb-led-export-option.selected-json .mb-led-export-radio{accent-color:#ff9800}
.mb-led-export-option.selected-md{background:rgba(123,31,162,.18);border-color:#ab47bc}
.mb-led-export-option.selected-md .mb-led-export-title{color:#ce93d8}
.mb-led-export-option.selected-md .mb-led-export-radio{accent-color:#ab47bc}
.mb-led-export-title{font-size:13px;font-weight:600;color:#e0e0e0}
.mb-led-export-desc{font-size:11px;color:#888;margin-top:2px}
.mb-led-btn-group-sm{display:flex;gap:4px;margin-bottom:6px}
.mb-led-btn-xs{padding:2px 8px;font-size:11px;border-radius:4px;background:rgba(255,255,255,.06);color:#aaa;border:1px solid rgba(255,255,255,.1);cursor:pointer;font-family:inherit}
.mb-led-btn-xs:hover{background:rgba(255,255,255,.12);color:#fff}
@media (max-width:800px){
  #mb-led-dialog{width:98vw;height:94vh}
  .mb-led-body{flex-direction:column}
  .mb-led-sidebar{width:100%;min-width:0;max-height:48vh;border-right:none;border-bottom:1px solid rgba(255,255,255,.08)}
}
`

// ══════════════════════════════════════════════════════════════
// 재사용 UI 서브 컴포넌트 (.tsx)
// ══════════════════════════════════════════════════════════════

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <div className="mb-led-section">
    <div className="mb-led-section-title">{title}</div>
    {children}
  </div>
)

const ToggleSwitch: React.FC<{
  label: string
  checked: boolean
  onChange: (checked: boolean) => void
}> = ({ label, checked, onChange }) => (
  <div className="mb-led-toggle" onClick={() => onChange(!checked)}>
    <span className="mb-led-toggle-label">{label}</span>
    <label className="mb-led-switch" onClick={(e) => e.stopPropagation()}>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="mb-led-slider" />
    </label>
  </div>
)

// ── 탭 1: 일반 탭 ──
const GeneralTabPanel: React.FC<{
  settings: LogExportSettings
  roomName: string
  embedProgress: EmbedProgress
  onUpdate: <K extends keyof LogExportSettings>(key: K, val: LogExportSettings[K]) => void
}> = ({ settings, roomName, embedProgress, onUpdate }) => {
  const renderEmbedStatus = () => {
    if (!settings.embedImages) return null
    if (embedProgress.total === 0) {
      return (
        <div style={{ fontSize: 11, padding: "2px 0 4px 0", color: "#888" }}>
          변환할 이미지가 없습니다.
        </div>
      )
    }
    if (embedProgress.running) {
      return (
        <div style={{ fontSize: 11, padding: "2px 0 4px 0", color: "#64b5f6" }}>
          ⏳ 이미지 변환 중... ({embedProgress.done}/{embedProgress.total})
        </div>
      )
    }
    if (embedProgress.failed > 0) {
      return (
        <div style={{ fontSize: 11, padding: "2px 0 4px 0", color: "#ffb74d" }}>
          ✅ {embedProgress.total - embedProgress.failed}/{embedProgress.total}개 완료 (
          {embedProgress.failed}개 실패 — 원본 URL 유지)
        </div>
      )
    }
    return (
      <div style={{ fontSize: 11, padding: "2px 0 4px 0", color: "#81c784" }}>
        ✅ {embedProgress.total}개 이미지 모두 변환 완료
      </div>
    )
  }

  return (
    <div className="mb-led-panel">
      <Section title="📝 세션 정보">
        <div className="mb-led-field">
          <label className="mb-led-label">세션 제목</label>
          <input
            className="mb-led-input"
            type="text"
            value={settings.sessionTitle}
            placeholder={roomName || "세션 제목을 입력하세요"}
            onChange={(e) => onUpdate("sessionTitle", e.target.value)}
          />
        </div>
        <div className="mb-led-field">
          <label className="mb-led-label">부제</label>
          <input
            className="mb-led-input"
            type="text"
            value={settings.subtitle}
            placeholder="부제 (선택 사항)"
            onChange={(e) => onUpdate("subtitle", e.target.value)}
          />
        </div>
        <div className="mb-led-field">
          <label className="mb-led-label">GM 및 플레이어 표시</label>
          <textarea
            className="mb-led-textarea"
            rows={2}
            value={settings.gmAndPlayers}
            placeholder="예: GM: 홍길동 / PL: 김철수, 이영희"
            onChange={(e) => onUpdate("gmAndPlayers", e.target.value)}
          />
        </div>
      </Section>

      <Section title="👁️ 표시 항목">
        <ToggleSwitch
          label="탭 이름 출력"
          checked={settings.showChannelName}
          onChange={(v) => onUpdate("showChannelName", v)}
        />
        <ToggleSwitch
          label="타임스탬프 표시"
          checked={settings.showTimestamp}
          onChange={(v) => onUpdate("showTimestamp", v)}
        />
        <ToggleSwitch
          label="이미지 임베드 (Base64)"
          checked={settings.embedImages}
          onChange={(v) => onUpdate("embedImages", v)}
        />
        {renderEmbedStatus()}
        <div className="mb-led-sublabel" style={{ marginTop: -2, marginBottom: 6 }}>
          활성화하면 프로필 아이콘을 파일 내부에 직접 포함하여 오프라인에서도 표시됩니다. (파일 크기
          증가)
        </div>
      </Section>

      <Section title="🔧 메시지 정리">
        <ToggleSwitch
          label="같은 캐릭터의 연속 메시지 통합"
          checked={settings.mergeConsecutive}
          onChange={(v) => onUpdate("mergeConsecutive", v)}
        />
        <ToggleSwitch
          label="줄바꿈 정리 (빈 줄 축소)"
          checked={settings.cleanBlankLines}
          onChange={(v) => onUpdate("cleanBlankLines", v)}
        />
      </Section>
    </div>
  )
}

// ── 탭 2: 필터 탭 ──
const FilterTabPanel: React.FC<{
  settings: LogExportSettings
  analysis: ReturnType<typeof analyzeMessages>
  onUpdate: <K extends keyof LogExportSettings>(key: K, val: LogExportSettings[K]) => void
}> = ({ settings, analysis, onUpdate }) => {
  const defaultStartStr = analysis.minTs ? formatDateForInput(analysis.minTs) : ""
  const defaultEndStr = analysis.maxTs ? formatDateForInput(analysis.maxTs) : ""
  const exclCount = Object.keys(settings.excludedMsgIndices).length

  const setAllChannels = (mode: "all" | "none" | "main") => {
    const next: Record<string, boolean> = {}
    analysis.channels.forEach((_, k) => {
      next[k] = mode === "all" ? true : mode === "none" ? false : k === "__main__"
    })
    onUpdate("channels", next)
  }

  const toggleChannel = (key: string) => {
    const active = settings.channels[key] !== false
    onUpdate("channels", { ...settings.channels, [key]: !active })
  }

  const setAllSpeakers = (includeAll: boolean) => {
    if (includeAll) {
      onUpdate("excludedSpeakers", {})
    } else {
      const next: Record<string, boolean> = {}
      analysis.speakers.forEach((_, name) => {
        next[name] = true
      })
      onUpdate("excludedSpeakers", next)
    }
  }

  const toggleSpeaker = (name: string) => {
    const next = { ...settings.excludedSpeakers }
    if (next[name]) delete next[name]
    else next[name] = true
    onUpdate("excludedSpeakers", next)
  }

  return (
    <div className="mb-led-panel">
      <Section title="📑 채널(탭) 선택">
        <div className="mb-led-btn-group-sm">
          <button className="mb-led-btn-xs" onClick={() => setAllChannels("all")}>
            전체 선택
          </button>
          <button className="mb-led-btn-xs" onClick={() => setAllChannels("none")}>
            전체 해제
          </button>
          <button className="mb-led-btn-xs" onClick={() => setAllChannels("main")}>
            메인만
          </button>
        </div>
        <div className="mb-led-chip-list">
          {Array.from(analysis.channels.entries()).map(([key, info]) => {
            const active = settings.channels[key] !== false
            return (
              <span
                key={key}
                className={`mb-led-chip${active ? " active" : ""}`}
                onClick={() => toggleChannel(key)}>
                <span>{info.label}</span>
                <span className="mb-led-chip-count">({info.count})</span>
              </span>
            )
          })}
        </div>
      </Section>

      <Section title="📨 메시지 유형">
        <ToggleSwitch
          label="귓속말(비밀 메시지) 포함"
          checked={settings.includeWhispers}
          onChange={(v) => onUpdate("includeWhispers", v)}
        />
        <ToggleSwitch
          label="주사위 결과 포함"
          checked={settings.includeDice}
          onChange={(v) => onUpdate("includeDice", v)}
        />
        <ToggleSwitch
          label="시스템 메시지 포함"
          checked={settings.includeSystem}
          onChange={(v) => onUpdate("includeSystem", v)}
        />
      </Section>

      <Section title="👤 캐릭터 필터 (클릭하여 제외/포함)">
        <div className="mb-led-btn-group-sm">
          <button className="mb-led-btn-xs" onClick={() => setAllSpeakers(true)}>
            전체 포함
          </button>
          <button className="mb-led-btn-xs" onClick={() => setAllSpeakers(false)}>
            전체 제외
          </button>
        </div>
        <div className="mb-led-chip-list">
          {Array.from(analysis.speakers.entries()).map(([name, info]) => {
            const excluded = !!settings.excludedSpeakers[name]
            return (
              <span
                key={name}
                className={`mb-led-chip ${excluded ? "excluded" : "active"}`}
                onClick={() => toggleSpeaker(name)}>
                <span className="mb-led-chip-dot" style={{ background: info.color }} />
                <span>{name}</span>
                <span className="mb-led-chip-count">({info.count})</span>
              </span>
            )
          })}
        </div>
      </Section>

      <Section title="📅 시간 범위">
        <div className="mb-led-btn-group-sm">
          <button
            className="mb-led-btn-xs"
            onClick={() => {
              onUpdate("dateRangeStart", defaultStartStr)
              onUpdate("dateRangeEnd", defaultEndStr)
            }}>
            초기화
          </button>
        </div>
        <div className="mb-led-field">
          <label className="mb-led-label">시작 시간</label>
          <input
            className="mb-led-input"
            type="datetime-local"
            style={{ marginBottom: 6 }}
            value={settings.dateRangeStart}
            onChange={(e) => onUpdate("dateRangeStart", e.target.value)}
          />
        </div>
        <div className="mb-led-field">
          <label className="mb-led-label">종료 시간</label>
          <input
            className="mb-led-input"
            type="datetime-local"
            value={settings.dateRangeEnd}
            onChange={(e) => onUpdate("dateRangeEnd", e.target.value)}
          />
        </div>
      </Section>

      <Section title="🔍 텍스트 제외 필터">
        <div className="mb-led-field">
          <textarea
            className="mb-led-textarea"
            rows={3}
            placeholder={"제외할 텍스트 패턴 (한 줄에 하나씩)\n포함된 메시지가 숨겨집니다."}
            value={settings.textFilterExclude}
            onChange={(e) => onUpdate("textFilterExclude", e.target.value)}
          />
          <div className="mb-led-sublabel">입력한 문구가 포함된 메시지를 제외합니다.</div>
        </div>
      </Section>

      <Section title="✂️ 개별 메시지 제외">
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            marginBottom: 6
          }}>
          <span style={{ fontSize: 12, color: exclCount > 0 ? "#ef9a9a" : "#aaa" }}>
            {exclCount}개 제외됨
          </span>
          <button className="mb-led-btn-xs" onClick={() => onUpdate("excludedMsgIndices", {})}>
            전체 복원
          </button>
        </div>
        <ToggleSwitch
          label="제외된 메시지를 미리보기에 표시 (취소선)"
          checked={settings.showExcludedInPreview}
          onChange={(v) => onUpdate("showExcludedInPreview", v)}
        />
        <div className="mb-led-sublabel">
          미리보기에서 메시지를 클릭하면 개별적으로 제외하거나 복원할 수 있습니다.
        </div>
      </Section>
    </div>
  )
}

// ── 탭 3: 내보내기 탭 ──
const EXPORT_FORMAT_DEFS: Array<{
  key: ExportFormat
  icon: string
  title: string
  desc: string
  selectedClass: string
  btnClass: string
}> = [
    {
      key: "htmlFile",
      icon: "📄",
      title: "HTML 파일 다운로드",
      desc: "코코포리아 기본 스타일의 독립 실행 가능한 .html 파일로 저장합니다.",
      selectedClass: "selected",
      btnClass: "mb-led-btn-primary"
    },
    {
      key: "txtFile",
      icon: "📄",
      title: "TXT 파일로 다운로드",
      desc: "메시지 정리 옵션이 반영된 일반 텍스트(.txt) 파일로 저장합니다.",
      selectedClass: "selected-txt",
      btnClass: "mb-led-btn-txt"
    },
    {
      key: "jsonFile",
      icon: "🗂️",
      title: "JSON 파일로 다운로드",
      desc: "메시지 데이터와 속성(색상, 시간, 주사위 정보 등)을 구조화된 .json 파일로 저장합니다.",
      selectedClass: "selected-json",
      btnClass: "mb-led-btn-json"
    },
    {
      key: "mdFile",
      icon: "📓",
      title: "MD 파일로 다운로드",
      desc: "노션, 옵시디언, 블로그 등에 바로 활용할 수 있는 마크다운(.md) 파일로 저장합니다.",
      selectedClass: "selected-md",
      btnClass: "mb-led-btn-md"
    }
  ]

const ExportTabPanel: React.FC<{
  settings: LogExportSettings
  totalValid: number
  filteredCount: number
  exclCount: number
  sizeStr: string
  onSelectFormat: (fmt: ExportFormat) => void
}> = ({ settings, totalValid, filteredCount, exclCount, sizeStr, onSelectFormat }) => (
  <div className="mb-led-panel">
    <Section title="📦 내보내기 형식">
      <div>
        {EXPORT_FORMAT_DEFS.map((f) => {
          const selected = settings.exportFormat === f.key
          return (
            <div
              key={f.key}
              className={`mb-led-export-option${selected ? " " + f.selectedClass : ""}`}
              onClick={() => onSelectFormat(f.key)}>
              <input
                type="radio"
                name="mb-export-fmt"
                className="mb-led-export-radio"
                checked={selected}
                readOnly
              />
              <div>
                <div className="mb-led-export-title">
                  {f.icon} {f.title}
                </div>
                <div className="mb-led-export-desc">{f.desc}</div>
              </div>
            </div>
          )
        })}
      </div>
    </Section>

    <Section title="📊 내보내기 요약">
      <div
        style={{
          padding: 12,
          background: "rgba(255,255,255,.03)",
          borderRadius: 8,
          fontSize: 12,
          lineHeight: 1.8,
          color: "#aaa"
        }}>
        전체 메시지: <b>{totalValid}</b>건<br />
        필터 후 출력: <b>{filteredCount}</b>건<br />
        제외된 메시지: <b>{totalValid - filteredCount}</b>건
        {exclCount > 0 ? ` (개별 클릭 제외: ${exclCount}건)` : ""}
        <br />
        예상 파일 크기: <b>{sizeStr}</b>
      </div>
    </Section>
  </div>
)

// ══════════════════════════════════════════════════════════════
// 메인 다이얼로그 컴포넌트
// ══════════════════════════════════════════════════════════════

const LogExportModal: React.FC<{
  rawMessages: ExportMessage[]
  roomName: string
  onClose: () => void
}> = ({ rawMessages, roomName, onClose }) => {
  const analysis = useMemo(() => analyzeMessages(rawMessages), [rawMessages])
  const channelKeys = useMemo(() => Array.from(analysis.channels.keys()), [analysis])

  const [activeTab, setActiveTab] = useState<TabKey>("general")
  const [settings, setSettings] = useState<LogExportSettings>(() =>
    createDefaultSettings(roomName, analysis.minTs, analysis.maxTs, channelKeys)
  )
  const [debouncedSettings, setDebouncedSettings] = useState<LogExportSettings>(settings)
  const [refreshTick, setRefreshTick] = useState(0)

  const [embedProgress, setEmbedProgress] = useState<EmbedProgress>({
    done: 0,
    total: 0,
    running: false,
    failed: 0
  })

  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const embedAbortRef = useRef<{ aborted: boolean } | null>(null)

  const updateSetting = <K extends keyof LogExportSettings>(
    key: K,
    val: LogExportSettings[K]
  ) => {
    setSettings((prev) => ({ ...prev, [key]: val }))
  }

  // 입력 디바운싱 (미리보기 갱신 최적화)
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSettings(settings)
    }, 150)
    return () => clearTimeout(timer)
  }, [settings])

  // 이미지 Base64 임베드 프리로드
  useEffect(() => {
    if (!settings.embedImages) {
      if (embedAbortRef.current) embedAbortRef.current.aborted = true
      return
    }
    if (embedAbortRef.current) embedAbortRef.current.aborted = true
    const ctrl = { aborted: false }
    embedAbortRef.current = ctrl

    const urls = collectImageUrls(rawMessages)
    const uncached = urls.filter((u) => _imageBase64Cache[u] === undefined)
    const countFailed = () => urls.filter((u) => _imageBase64Cache[u] === null).length

    setEmbedProgress({
      done: urls.length - uncached.length,
      total: urls.length,
      running: uncached.length > 0,
      failed: countFailed()
    })

    if (uncached.length === 0) return

    let idx = 0
    const concurrency = 4
    function next(): Promise<void> {
      if (ctrl.aborted || idx >= uncached.length) return Promise.resolve()
      const url = uncached[idx++]
      return fetchImageAsDataUri(url).then(() => {
        if (ctrl.aborted) return
        setEmbedProgress((prev) => ({
          ...prev,
          done: prev.done + 1,
          failed: countFailed()
        }))
        return next()
      })
    }

    const workers: Promise<void>[] = []
    for (let w = 0; w < Math.min(concurrency, uncached.length); w++) {
      workers.push(next())
    }
    Promise.all(workers).then(() => {
      if (ctrl.aborted) return
      setEmbedProgress((prev) => ({
        ...prev,
        running: false,
        failed: countFailed()
      }))
      setRefreshTick((t) => t + 1)
    })

    return () => {
      ctrl.aborted = true
    }
  }, [settings.embedImages, rawMessages])

  // 통계 및 미리보기 데이터 계산
  const previewStats = useMemo(() => {
    const totalValid = rawMessages.filter(
      (m) => (m.text && m.text.trim()) || m.diceResult
    ).length
    const filtered = filterMessages(rawMessages, debouncedSettings)
    const exclCount = Object.keys(debouncedSettings.excludedMsgIndices).length
    const previewHtml = generateExportHtml(rawMessages, roomName, debouncedSettings, true)

    const outContent =
      debouncedSettings.exportFormat === "txtFile"
        ? generateExportTxt(rawMessages, roomName, debouncedSettings)
        : debouncedSettings.exportFormat === "jsonFile"
          ? generateExportJson(rawMessages, roomName, debouncedSettings)
          : debouncedSettings.exportFormat === "mdFile"
            ? generateExportMd(rawMessages, roomName, debouncedSettings)
            : previewHtml

    const byteSize = new Blob([outContent]).size
    const sizeStr =
      byteSize > 1048576
        ? (byteSize / 1048576).toFixed(1) + " MB"
        : (byteSize / 1024).toFixed(1) + " KB"

    return {
      totalValid,
      filteredCount: filtered.length,
      exclCount,
      previewHtml,
      sizeStr
    }
  }, [rawMessages, roomName, debouncedSettings, refreshTick])

  // iframe 미리보기 렌더링 및 메시지 클릭 제외 이벤트 바인딩
  useEffect(() => {
    const iframe = iframeRef.current
    if (!iframe) return

    let prevScrollTop = 0
    try {
      const prevDoc = iframe.contentDocument || iframe.contentWindow?.document
      if (prevDoc?.documentElement) {
        prevScrollTop = prevDoc.documentElement.scrollTop || prevDoc.body?.scrollTop || 0
      }
    } catch {
      // ignore
    }

    const doc = iframe.contentDocument || iframe.contentWindow?.document
    if (!doc) return

    doc.open()
    doc.write(previewStats.previewHtml)
    doc.close()

    if (prevScrollTop > 0) {
      try {
        doc.documentElement.scrollTop = prevScrollTop
        if (doc.body) doc.body.scrollTop = prevScrollTop
      } catch {
        // ignore
      }
    }

    const handlePreviewClick = (e: MouseEvent) => {
      const target = (e.target as HTMLElement).closest?.("[data-msg-idx]") as HTMLElement | null
      if (!target) return
      const idx = parseInt(target.getAttribute("data-msg-idx") || "", 10)
      if (isNaN(idx)) return

      setSettings((prev) => {
        const nextExcl = { ...prev.excludedMsgIndices }
        if (nextExcl[idx]) delete nextExcl[idx]
        else nextExcl[idx] = true
        const updated = { ...prev, excludedMsgIndices: nextExcl }
        setDebouncedSettings(updated)
        return updated
      })
    }

    doc.addEventListener("click", handlePreviewClick)
    return () => {
      doc.removeEventListener("click", handlePreviewClick)
    }
  }, [previewStats.previewHtml])

  const handleReset = () => {
    if (embedAbortRef.current) embedAbortRef.current.aborted = true
    const resetState = createDefaultSettings(roomName, analysis.minTs, analysis.maxTs, channelKeys)
    setSettings(resetState)
    setDebouncedSettings(resetState)
  }

  const handleExecuteExport = () => {
    const safeTitle = (settings.sessionTitle || roomName || "cocofolia")
      .replace(/[\\/:*?"<>|]/g, "_")
      .trim()

    switch (settings.exportFormat) {
      case "htmlFile": {
        const html = generateExportHtml(rawMessages, roomName, settings, false)
        const filename = `${safeTitle}_html_log.html`
        downloadFile(filename, html, "text/html")
        showToast(`✅ ${filename} 다운로드 완료!`)
        break
      }
      case "txtFile": {
        const txt = generateExportTxt(rawMessages, roomName, settings)
        const filename = `${safeTitle}_log.txt`
        downloadFile(filename, txt, "text/plain")
        showToast(`✅ ${filename} 다운로드 완료!`)
        break
      }
      case "jsonFile": {
        const json = generateExportJson(rawMessages, roomName, settings)
        const filename = `${safeTitle}_log.json`
        downloadFile(filename, json, "application/json")
        showToast(`✅ ${filename} 다운로드 완료!`)
        break
      }
      case "mdFile": {
        const md = generateExportMd(rawMessages, roomName, settings)
        const filename = `${safeTitle}_log.md`
        downloadFile(filename, md, "text/markdown")
        showToast(`✅ ${filename} 다운로드 완료!`)
        break
      }
    }
  }

  const currentFormatDef =
    EXPORT_FORMAT_DEFS.find((f) => f.key === settings.exportFormat) || EXPORT_FORMAT_DEFS[0]

  return (
    <div id="mb-led-overlay">
      <style>{DIALOG_STYLES}</style>
      {/* 바깥 영역(overlay)을 클릭해도 닫히지 않으며, 우측 상단의 ✕ 버튼을 누를 때만 닫힙니다 */}
      <div id="mb-led-dialog">
        {/* Header */}
        <div className="mb-led-header">
          <div className="mb-led-header-title">
            <span>📜</span>
            <span>더 나은 로그 출력</span>
          </div>
          <button className="mb-led-close" title="닫기" onClick={onClose}>
            ✕
          </button>
        </div>

        {/* Body */}
        <div className="mb-led-body">
          {/* Sidebar */}
          <div className="mb-led-sidebar">
            <div className="mb-led-tabs">
              {(
                [
                  { key: "general", label: "일반" },
                  { key: "filter", label: "필터" },
                  { key: "export", label: "내보내기" }
                ] as const
              ).map((tab) => (
                <button
                  key={tab.key}
                  className={`mb-led-tab${activeTab === tab.key ? " active" : ""}`}
                  onClick={() => setActiveTab(tab.key)}>
                  {tab.label}
                </button>
              ))}
            </div>

            {activeTab === "general" && (
              <GeneralTabPanel
                settings={settings}
                roomName={roomName}
                embedProgress={embedProgress}
                onUpdate={updateSetting}
              />
            )}
            {activeTab === "filter" && (
              <FilterTabPanel
                settings={settings}
                analysis={analysis}
                onUpdate={updateSetting}
              />
            )}
            {activeTab === "export" && (
              <ExportTabPanel
                settings={settings}
                totalValid={previewStats.totalValid}
                filteredCount={previewStats.filteredCount}
                exclCount={previewStats.exclCount}
                sizeStr={previewStats.sizeStr}
                onSelectFormat={(fmt) => {
                  const next = { ...settings, exportFormat: fmt }
                  setSettings(next)
                  setDebouncedSettings(next)
                }}
              />
            )}
          </div>

          {/* Preview */}
          <div className="mb-led-preview">
            <iframe
              ref={iframeRef}
              className="mb-led-preview-frame"
              sandbox="allow-same-origin"
            />
          </div>
        </div>

        {/* Footer */}
        <div className="mb-led-footer">
          <div className="mb-led-footer-left">
            <span className="mb-led-footer-info">
              미리보기: {previewStats.filteredCount} / {previewStats.totalValid}건
              {previewStats.exclCount > 0
                ? ` (클릭 제외: ${previewStats.exclCount}건)`
                : " (메시지 클릭으로 개별 제외)"}
            </span>
            <button
              className="mb-led-btn-xs"
              onClick={() => {
                setDebouncedSettings(settings)
                setRefreshTick((t) => t + 1)
              }}>
              🔄 새로고침
            </button>
          </div>

          <div className="mb-led-footer-actions">
            <button className="mb-led-btn mb-led-btn-secondary" onClick={handleReset}>
              초기화
            </button>
            <button
              className={`mb-led-btn ${currentFormatDef.btnClass}`}
              onClick={handleExecuteExport}>
              {currentFormatDef.icon} {currentFormatDef.title}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

// ══════════════════════════════════════════════════════════════
// 다이얼로그 마운트 / 언마운트 & 코코포리아 메뉴 주입
// ══════════════════════════════════════════════════════════════

let _dialogRoot: Root | null = null
let _dialogHostEl: HTMLElement | null = null
let _logExportBusy = false

export function openLogExportDialog(msgs: ExportMessage[], rName: string) {
  closeLogExportDialog()

  const host = document.createElement("div")
  host.id = "mb-led-root-host"
  document.body.appendChild(host)
  _dialogHostEl = host
  _dialogRoot = createRoot(host)
  _dialogRoot.render(
    <LogExportModal
      rawMessages={msgs || []}
      roomName={rName || ""}
      onClose={closeLogExportDialog}
    />
  )
}

export function closeLogExportDialog() {
  if (_dialogRoot) {
    _dialogRoot.unmount()
    _dialogRoot = null
  }
  if (_dialogHostEl) {
    _dialogHostEl.remove()
    _dialogHostEl = null
  }
}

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
      if (logItem.parentElement?.querySelector?.(".mb-export-log-item")) return

      const exportItem = logItem.cloneNode(false) as HTMLElement
      exportItem.className = logItem.className
      exportItem.removeAttribute("id")
      exportItem.classList.add("mb-export-log-item")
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
