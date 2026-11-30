import { ccf } from "~core/isolated/ccfolia-api"
import { registerUndoParticipant } from "~core/plugin-hooks"
import type { BuffCatalogEntry, BuffCategory } from "~major-battle/data/buffs.generated"
import { assertRoomOwner } from "~major-battle/room-state"
import {
  beginCommandRecord,
  commitCommandRecord,
  recordSystemMessage
} from "~utils/command-history"
import { getGridCoordinateFromMouse } from "~utils/mouse-tracker"

export type BuffTokenKindOption = "auto" | "roomItem" | "roomMarker"

export interface BuffSpawnOptions {
  tokenKind?: BuffTokenKindOption
  gridSize?: number
  stackCount?: number
  targetCharacterId?: string | null
  dropClientPoint?: { clientX: number; clientY: number } | null
  announceChat?: boolean
  locked?: boolean
}

export interface SpawnedBuffRecord {
  tokenId: string
  tokenType: "roomItem" | "roomMarker"
  buffName: string
  category: BuffCategory
  stackCount: number
  targetCharacterName?: string
  createdAt: number
}

export const BUFF_CATEGORY_COLORS: Record<BuffCategory, string> = {
  버프: "#2563eb",
  디버프: "#dc2626",
  상태: "#d97706",
  스탯: "#059669",
  패시브: "#7c3aed"
}

const GRID_PX = 24
const MAX_RECENT_SPAWNS = 20

let recentSpawns: SpawnedBuffRecord[] = []
const listeners = new Set<() => void>()
let activeCommandSpawnedIds: string[] | null = null
let spawnerUndoRegistered = false

function notifyListeners(): void {
  for (const fn of listeners) {
    try {
      fn()
    } catch {
      // ignore listener errors
    }
  }
}

export function subscribeRecentBuffSpawns(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getRecentBuffSpawns(): readonly SpawnedBuffRecord[] {
  return recentSpawns
}

function sanitizeTagToken(raw: string): string {
  return raw.replace(/[\[\]#\s]+/g, "_").replace(/^_+|_+$/g, "")
}

export function buildBuffTooltipText(
  entry: BuffCatalogEntry,
  options?: { stackCount?: number; targetCharacterName?: string }
): string {
  const stackCount =
    entry.stackable && options?.stackCount && options.stackCount > 1
      ? Math.floor(options.stackCount)
      : 1

  const lines: string[] = []
  lines.push(
    `[${entry.category}] ${entry.name}${stackCount > 1 ? ` ×${stackCount}` : ""}`
  )

  if (options?.targetCharacterName) {
    lines.push(`대상: ${options.targetCharacterName}`)
  }

  if (entry.effect.trim()) {
    lines.push("")
    lines.push(entry.effect.trim())
  }

  if (entry.note?.trim()) {
    lines.push("")
    lines.push(`※ ${entry.note.trim()}`)
  }

  const tags = [
    `[#${sanitizeTagToken(entry.category)}]`,
    `[#${sanitizeTagToken(entry.name)}]`
  ]
  if (options?.targetCharacterName) {
    const cleanTarget = sanitizeTagToken(options.targetCharacterName)
    if (cleanTarget) tags.push(`[#${cleanTarget}]`)
  }

  lines.push("")
  lines.push(tags.join(" "))
  return lines.join("\n")
}

function isOccupiedAtGrid(
  occupiedRects: Array<{ x: number; y: number; w: number; h: number }>,
  x: number,
  y: number,
  size: number
): boolean {
  for (const r of occupiedRects) {
    const separated =
      x + size <= r.x ||
      r.x + r.w <= x ||
      y + size <= r.y ||
      r.y + r.h <= y
    if (!separated) return true
  }
  return false
}

async function resolveSpawnCoordinates(
  gridSize: number,
  targetCharacterId?: string | null,
  targetCharacterName?: string,
  dropClientPoint?: { clientX: number; clientY: number } | null
): Promise<{ x: number; y: number }> {
  if (dropClientPoint) {
    const g = getGridCoordinateFromMouse(
      dropClientPoint.clientX,
      dropClientPoint.clientY
    )
    return {
      x: Math.round(g.x - Math.floor(gridSize / 2)),
      y: Math.round(g.y - Math.floor(gridSize / 2))
    }
  }

  const allTokens = (await ccf.tokens.getAll()) || []
  const occupiedRects: Array<{ x: number; y: number; w: number; h: number }> = []

  for (const t of allTokens) {
    if (!t || (t._type !== "roomItem" && t._type !== "roomMarker")) continue
    if (t.visible === false || t.active === false) continue
    const tx = typeof t.x === "number" ? t.x : 0
    const ty = typeof t.y === "number" ? t.y : 0
    const tw = typeof t.width === "number" && t.width > 0 ? t.width : 2
    const th = typeof t.height === "number" && t.height > 0 ? t.height : 2
    occupiedRects.push({ x: tx, y: ty, w: tw, h: th })
  }

  if (targetCharacterId || targetCharacterName) {
    const charToken = allTokens.find((t) => {
      if (!t || t._type !== "roomCharacter" || t.active === false) return false
      if (targetCharacterId && (t._id === targetCharacterId || t.id === targetCharacterId)) {
        return true
      }
      if (targetCharacterName && String(t.name || "").trim() === targetCharacterName) {
        return true
      }
      return false
    })

    if (charToken) {
      const charLeft = Math.round((Number(charToken.x) || 0) / GRID_PX)
      const charTop = Math.round((Number(charToken.y) || 0) / GRID_PX)
      const charSize =
        typeof charToken.size === "number" && charToken.size > 0
          ? charToken.size
          : 4

      // 캐릭터 우측 열 → 상단 행 → 좌측 열 순으로 빈 슬롯 탐색
      const candidates: Array<{ x: number; y: number }> = []
      for (let col = 0; col < 3; col++) {
        for (let row = 0; row < 4; row++) {
          candidates.push({
            x: charLeft + charSize + col * gridSize,
            y: charTop + row * gridSize
          })
        }
      }
      for (let col = 0; col < 4; col++) {
        candidates.push({
          x: charLeft + col * gridSize,
          y: charTop - gridSize
        })
      }

      for (const cand of candidates) {
        if (!isOccupiedAtGrid(occupiedRects, cand.x, cand.y, gridSize)) {
          return cand
        }
      }

      return { x: charLeft + charSize, y: charTop }
    }
  }

  // 기본 폴백: 현재 화면 중앙 그리드 주변의 빈 슬롯 탐색
  const center = getGridCoordinateFromMouse(
    window.innerWidth / 2,
    window.innerHeight / 2
  )
  const baseX = Math.round(center.x - Math.floor(gridSize / 2))
  const baseY = Math.round(center.y - Math.floor(gridSize / 2))

  for (let idx = 0; idx < 12; idx++) {
    const candX = baseX + (idx % 4) * gridSize
    const candY = baseY + Math.floor(idx / 4) * gridSize
    if (!isOccupiedAtGrid(occupiedRects, candX, candY, gridSize)) {
      return { x: candX, y: candY }
    }
  }

  return { x: baseX, y: baseY }
}

export async function spawnBuffToken(
  entry: BuffCatalogEntry,
  options?: BuffSpawnOptions
): Promise<SpawnedBuffRecord> {
  await assertRoomOwner()

  const gridSize = Math.min(6, Math.max(1, Math.round(options?.gridSize ?? 2)))
  const rawStack = Math.min(99, Math.max(1, Math.round(options?.stackCount ?? 1)))
  const stackCount = entry.stackable ? rawStack : 1
  const kindOpt = options?.tokenKind || "auto"

  let targetCharName: string | undefined
  if (options?.targetCharacterId) {
    const targetChar = await ccf.characters.getById(options.targetCharacterId)
    if (targetChar?.name) {
      targetCharName = targetChar.name
    }
  }

  const hasImage = Boolean(entry.imageUrl && entry.imageUrl.trim())
  const resolvedType: "roomItem" | "roomMarker" =
    kindOpt === "roomItem"
      ? "roomItem"
      : kindOpt === "roomMarker"
        ? "roomMarker"
        : hasImage
          ? "roomItem"
          : "roomMarker"

  const coords = await resolveSpawnCoordinates(
    gridSize,
    options?.targetCharacterId,
    targetCharName,
    options?.dropClientPoint
  )

  const tooltipText = buildBuffTooltipText(entry, {
    stackCount,
    targetCharacterName: targetCharName
  })

  beginCommandRecord(
    `[HUD 버프 생성] ${entry.name}${targetCharName ? ` → ${targetCharName}` : ""}`
  )

  try {
    let createdId = ""
    if (resolvedType === "roomItem") {
      createdId = await ccf.tokens.create("roomItem", {
        memo: tooltipText,
        x: coords.x,
        y: coords.y,
        width: gridSize,
        height: gridSize,
        locked: Boolean(options?.locked),
        visible: true,
        closed: false,
        imageUrl: entry.imageUrl?.trim() || "",
        coverImageUrl: entry.imageUrl?.trim() || ""
      })
    } else {
      createdId = await ccf.tokens.create("roomMarker", {
        text: tooltipText,
        x: coords.x,
        y: coords.y,
        width: gridSize,
        height: gridSize,
        locked: Boolean(options?.locked),
        color: BUFF_CATEGORY_COLORS[entry.category] || "#374151",
        imageUrl: entry.imageUrl?.trim() || ""
      })
    }

    if (createdId && activeCommandSpawnedIds) {
      activeCommandSpawnedIds.push(createdId)
    }

    if (options?.announceChat) {
      const targetPrefix = targetCharName ? `[${targetCharName}]에게 ` : ""
      const stackSuffix = stackCount > 1 ? ` ×${stackCount}` : ""
      const msgText = `✨ ${targetPrefix}[${entry.category}: ${entry.name}${stackSuffix}] 토큰이 생성되었습니다.`
      const msgId = await ccf.messages.sendSystemMessage(msgText)
      recordSystemMessage(msgId)
    }

    const record: SpawnedBuffRecord = {
      tokenId: createdId || "",
      tokenType: resolvedType,
      buffName: entry.name,
      category: entry.category,
      stackCount,
      targetCharacterName: targetCharName,
      createdAt: Date.now()
    }

    if (record.tokenId) {
      recentSpawns = [record, ...recentSpawns].slice(0, MAX_RECENT_SPAWNS)
      notifyListeners()
    }

    return record
  } finally {
    commitCommandRecord()
  }
}

export async function removeSpawnedBuffToken(tokenId: string): Promise<void> {
  if (!tokenId) return
  await assertRoomOwner()
  await ccf.tokens.delete(tokenId)
  recentSpawns = recentSpawns.filter((item) => item.tokenId !== tokenId)
  notifyListeners()
}

export function registerBuffSpawnerUndoHook(): void {
  if (spawnerUndoRegistered) return
  spawnerUndoRegistered = true

  registerUndoParticipant<{ tokenIds: string[] }>({
    id: "major-battle:buff-spawner",
    capture: () => {
      const tokenIds: string[] = []
      activeCommandSpawnedIds = tokenIds
      return { tokenIds }
    },
    hasChanged: (snapshot) => {
      if (activeCommandSpawnedIds === snapshot.tokenIds) {
        activeCommandSpawnedIds = null
      }
      return snapshot.tokenIds.length > 0
    },
    restore: async (snapshot) => {
      for (const id of snapshot.tokenIds) {
        try {
          await ccf.tokens.delete(id)
          recentSpawns = recentSpawns.filter((r) => r.tokenId !== id)
        } catch (err) {
          console.warn("[MajorBattle] 버프 토큰 Undo 삭제 실패:", err)
        }
      }
      notifyListeners()
    }
  })
}
