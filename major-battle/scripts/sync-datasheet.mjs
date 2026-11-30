// major-battle/scripts/sync-datasheet.mjs
// 구글 데이터 시트에서 메이저배틀 도감(현재: 버프 도감)을 내려받아
// major-battle/data/*.generated.ts 파일로 변환합니다.

import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const MAJOR_DIR = path.resolve(__dirname, "..")
const CONFIG_PATH = path.join(MAJOR_DIR, "datasheet.config.json")
const DATA_DIR = path.join(MAJOR_DIR, "data")

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (token === "--url" && argv[i + 1]) {
      args.url = argv[++i]
    } else if (token === "--file" && argv[i + 1]) {
      args.file = argv[++i]
    } else if (token === "--gid" && argv[i + 1]) {
      args.gid = argv[++i]
    }
  }
  return args
}

function extractSpreadsheetId(urlOrId) {
  const raw = String(urlOrId || "").trim()
  if (!raw) return ""
  const match = raw.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/)
  if (match) return match[1]
  if (/^[a-zA-Z0-9-_]{20,}$/.test(raw)) return raw
  return ""
}

/**
 * RFC 4180 호환 CSV 파서 (셀 내부 줄바꿈, 이스케이프 따옴표 "" 처리)
 */
function parseCsv(csvText) {
  const text = csvText.replace(/^\uFEFF/, "")
  const rows = []
  let row = []
  let cell = ""
  let inQuotes = false

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        cell += ch
      }
      continue
    }

    if (ch === '"') {
      inQuotes = true
    } else if (ch === ",") {
      row.push(cell)
      cell = ""
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i++
      row.push(cell)
      rows.push(row)
      row = []
      cell = ""
    } else if (ch === "\n") {
      row.push(cell)
      rows.push(row)
      row = []
      cell = ""
    } else {
      cell += ch
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell)
    rows.push(row)
  }

  return rows
}

function normalizeNewlines(str) {
  return String(str ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .trim()
}

function normalizeBoolean(val) {
  const s = String(val ?? "")
    .trim()
    .toUpperCase()
  return s === "TRUE" || s === "1" || s === "YES" || s === "Y" || s === "O"
}

function normalizeBuffCategory(rawCategory) {
  const s = String(rawCategory ?? "").trim()
  if (s === "버프" || s === "디버프" || s === "상태" || s === "부담") {
    return s
  }
  if (!s) return "상태"
  return s
}

async function fetchSheetCsv({ spreadsheetId, gid, title, localFile }) {
  if (localFile) {
    const absPath = path.resolve(process.cwd(), localFile)
    if (!fs.existsSync(absPath)) {
      throw new Error(`로컬 CSV 파일을 찾을 수 없습니다: ${absPath}`)
    }
    return {
      csvText: fs.readFileSync(absPath, "utf8"),
      sourceLabel: `local:${absPath}`
    }
  }

  const urls = []
  if (gid) {
    urls.push(
      `https://docs.google.com/spreadsheets/d/${spreadsheetId}/export?format=csv&gid=${encodeURIComponent(gid)}`
    )
    urls.push(
      `https://docs.google.com/spreadsheets/d/${spreadsheetId}/gviz/tq?tqx=out:csv&gid=${encodeURIComponent(gid)}`
    )
  }
  if (title) {
    urls.push(
      `https://docs.google.com/spreadsheets/d/${spreadsheetId}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(title)}`
    )
  }

  const errors = []
  for (const url of urls) {
    try {
      const res = await fetch(url, {
        redirect: "follow",
        headers: {
          "User-Agent": "major-battle-helper-sync/1.0"
        }
      })
      if (!res.ok) {
        errors.push(`${res.status} ${res.statusText} (${url})`)
        continue
      }
      const text = await res.text()
      const trimmed = text.trimStart()
      if (trimmed.startsWith("<!DOCTYPE") || trimmed.startsWith("<html")) {
        errors.push(`HTML 로그인/권한 페이지가 반환됨 (${url})`)
        continue
      }
      return { csvText: text, sourceLabel: url }
    } catch (err) {
      errors.push(`${err.message} (${url})`)
    }
  }

  throw new Error(
    [
      "구글 시트에서 CSV를 가져오지 못했습니다. 시트가 '링크가 있는 모든 사용자 보기 가능'으로 공개되어 있는지 확인해주세요.",
      ...errors.map((e) => `  - ${e}`)
    ].join("\n")
  )
}

function parseBuffCatalog(rows) {
  let headerIdx = -1
  const colIndex = {
    name: -1,
    category: -1,
    stackable: -1,
    effect: -1,
    note: -1,
    imageUrl: -1
  }

  for (let r = 0; r < Math.min(rows.length, 20); r++) {
    const cells = rows[r].map((c) => c.trim())
    const nameIdx = cells.indexOf("이름")
    const catIdx = cells.indexOf("분류")
    const effIdx = cells.indexOf("효과")
    if (nameIdx !== -1 && catIdx !== -1 && effIdx !== -1) {
      headerIdx = r
      colIndex.name = nameIdx
      colIndex.category = catIdx
      colIndex.stackable = cells.indexOf("중첩")
      colIndex.effect = effIdx
      colIndex.note = cells.indexOf("설명")
      colIndex.imageUrl = cells.indexOf("이미지")
      break
    }
  }

  if (headerIdx === -1) {
    throw new Error(
      "버프 도감 헤더 행('이름', '분류', '효과')을 찾지 못했습니다."
    )
  }

  const items = []
  const seenNames = new Map()
  let skippedEmpty = 0
  let skippedTemplate = 0

  for (let r = headerIdx + 1; r < rows.length; r++) {
    const row = rows[r]
    const name = normalizeNewlines(row[colIndex.name])
    if (!name) {
      skippedEmpty++
      continue
    }
    if (name === "버프 이름") {
      skippedTemplate++
      continue
    }

    const category = normalizeBuffCategory(row[colIndex.category])
    const stackable =
      colIndex.stackable !== -1
        ? normalizeBoolean(row[colIndex.stackable])
        : false
    const effect = normalizeNewlines(row[colIndex.effect])
    const note =
      colIndex.note !== -1 ? normalizeNewlines(row[colIndex.note]) : ""
    const imageUrl =
      colIndex.imageUrl !== -1 ? String(row[colIndex.imageUrl] ?? "").trim() : ""

    const entry = {
      name,
      category,
      stackable,
      effect,
      ...(note ? { note } : {}),
      ...(imageUrl ? { imageUrl } : {})
    }

    if (seenNames.has(name)) {
      const prevIdx = seenNames.get(name)
      console.warn(
        `⚠️ 중복된 버프 이름 '${name}' 발견 (${r + 1}행) — 최신 행으로 덮어씁니다.`
      )
      items[prevIdx] = entry
    } else {
      seenNames.set(name, items.length)
      items.push(entry)
    }
  }

  return { items, skippedEmpty, skippedTemplate }
}

function generateBuffsTs({ items, spreadsheetId, gid }) {
  const categories = Array.from(new Set(items.map((item) => item.category)))
  const knownOrder = ["버프", "디버프", "상태", "부담"]
  const orderedCats = [
    ...knownOrder.filter((c) => categories.includes(c)),
    ...categories.filter((c) => !knownOrder.includes(c))
  ]
  const categoryUnion =
    orderedCats.length > 0
      ? orderedCats.map((c) => JSON.stringify(c)).join(" | ")
      : '"버프" | "디버프" | "상태" | "부담"'

  const syncedAt = new Date().toISOString()

  return `// ⚠️ 자동 생성 파일 (pnpm sync:sheet / major-battle/scripts/sync-datasheet.mjs)
// 직접 수정하지 마세요. 데이터 시트 변경 시 'pnpm sync:sheet'를 다시 실행하세요.
// Source: spreadsheetId=${spreadsheetId}, gid=${gid}, syncedAt=${syncedAt}, count=${items.length}

export type BuffCategory = ${categoryUnion}

export interface BuffCatalogEntry {
  name: string
  category: BuffCategory
  stackable: boolean
  effect: string
  note?: string
  imageUrl?: string
}

export const BUFF_CATALOG: readonly BuffCatalogEntry[] = ${JSON.stringify(items, null, 2)} as const

export const BUFF_CATALOG_BY_NAME: ReadonlyMap<string, BuffCatalogEntry> = new Map(
  BUFF_CATALOG.map((entry) => [entry.name, entry])
)

export function getBuffCatalogEntry(name: string): BuffCatalogEntry | undefined {
  return BUFF_CATALOG_BY_NAME.get(name.trim())
}
`
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!fs.existsSync(CONFIG_PATH)) {
    throw new Error(`설정 파일이 없습니다: ${CONFIG_PATH}`)
  }

  const config = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"))
  const spreadsheetId = extractSpreadsheetId(args.url || config.spreadsheetUrl)
  const buffSheetCfg = config.sheets?.buffs || {}
  const gid = args.gid || buffSheetCfg.gid || ""
  const title = buffSheetCfg.title || "버프 도감"

  if (!args.file && !spreadsheetId) {
    throw new Error(
      "datasheet.config.json의 spreadsheetUrl에서 Spreadsheet ID를 추출하지 못했습니다."
    )
  }

  console.log(`📥 [sync:sheet] '${title}' 데이터를 불러오는 중...`)
  const { csvText } = await fetchSheetCsv({
    spreadsheetId,
    gid,
    title,
    localFile: args.file
  })

  const rows = parseCsv(csvText)
  const { items, skippedEmpty, skippedTemplate } = parseBuffCatalog(rows)

  if (items.length === 0) {
    throw new Error("파싱된 버프 도감 항목이 0개입니다. 시트 형식을 확인하세요.")
  }

  fs.mkdirSync(DATA_DIR, { recursive: true })
  const outPath = path.join(DATA_DIR, "buffs.generated.ts")
  const tsContent = generateBuffsTs({
    items,
    spreadsheetId: spreadsheetId || "local-csv",
    gid: gid || title
  })
  fs.writeFileSync(outPath, tsContent, "utf8")

  const countsByCat = items.reduce((acc, item) => {
    acc[item.category] = (acc[item.category] || 0) + 1
    return acc
  }, {})

  console.log(
    `✅ [sync:sheet] ${path.relative(process.cwd(), outPath)} 생성 완료 (${items.length}개 항목)`
  )
  console.log(`   분류별 현황: ${JSON.stringify(countsByCat)}`)
  console.log(
    `   제외된 행: 템플릿 ${skippedTemplate}건, 빈 행 ${skippedEmpty}건`
  )
}

main().catch((err) => {
  console.error(`❌ [sync:sheet] 실패:\n${err.message}`)
  process.exit(1)
})
