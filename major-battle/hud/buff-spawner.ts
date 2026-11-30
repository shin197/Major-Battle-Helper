import { ccf } from "~core/isolated/ccfolia-api"
import { registerUndoParticipant } from "~core/plugin-hooks"
import type { BuffCatalogEntry, BuffCategory } from "~major-battle/data/buffs.generated"
import { assertRoomOwner } from "~major-battle/room-state"
import { beginCommandRecord, commitCommandRecord } from "~utils/command-history"
import { getGridCoordinateFromMouse } from "~utils/mouse-tracker"

export interface BuffSpawnOptions {
  /** 보드 드래그 앤 드롭 시 마우스 좌표 (미지정 시 x:0, y:0 고정 생성) */
  dropClientPoint?: { clientX: number; clientY: number } | null
}

export const BUFF_CATEGORY_COLORS: Record<BuffCategory, string> = {
  버프: "#2563eb",
  디버프: "#dc2626",
  상태: "#d97706",
  스탯: "#059669",
  패시브: "#7c3aed"
}

const DEFAULT_BUFF_WIDTH = 2
const DEFAULT_BUFF_HEIGHT = 2
const DEFAULT_BUFF_Z = 2

let activeCommandSpawnedIds: string[] | null = null
let spawnerUndoRegistered = false

/**
 * 간략화된 버프 토큰 메모 포맷:
 * [가려짐]
 * 아군들이 대상으로 지정 할 수 없습니다.
 * 아군을 대상으로 할 수 없습니다.
 * [#디버프]
 */
export function buildBuffTooltipText(entry: BuffCatalogEntry): string {
  const lines: string[] = [`[${entry.name}]`]
  if (entry.effect.trim()) {
    lines.push(entry.effect.trim())
  }
  lines.push(`[#${entry.category}]`)
  return lines.join("\n")
}

export async function spawnBuffToken(
  entry: BuffCatalogEntry,
  options?: BuffSpawnOptions
): Promise<string> {
  await assertRoomOwner()

  const imageUrl = entry.imageUrl?.trim() || ""
  if (!imageUrl) {
    throw new Error(`'${entry.name}' 항목에는 이미지가 없습니다.`)
  }

  const coords = options?.dropClientPoint
    ? (() => {
        const g = getGridCoordinateFromMouse(
          options.dropClientPoint.clientX,
          options.dropClientPoint.clientY
        )
        return {
          x: Math.round(g.x - 1),
          y: Math.round(g.y - 1)
        }
      })()
    : { x: 0, y: 0 }

  const memoText = buildBuffTooltipText(entry)

  beginCommandRecord(`[HUD 버프 생성] ${entry.name}`)

  try {
    const createdId = await ccf.tokens.create("roomItem", {
      memo: memoText,
      x: coords.x,
      y: coords.y,
      width: DEFAULT_BUFF_WIDTH,
      height: DEFAULT_BUFF_HEIGHT,
      z: DEFAULT_BUFF_Z,
      freezed: true,
      locked: false,
      visible: true,
      closed: false,
      imageUrl,
      coverImageUrl: imageUrl
    })

    if (createdId) {
      // 네이티브 addRoomItem 액션이 z/freezed/좌표를 기본값으로 덮어쓰지 않도록 보장 패치
      await ccf.tokens.patch(createdId, {
        x: coords.x,
        y: coords.y,
        width: DEFAULT_BUFF_WIDTH,
        height: DEFAULT_BUFF_HEIGHT,
        z: DEFAULT_BUFF_Z,
        freezed: true
      })

      if (activeCommandSpawnedIds) {
        activeCommandSpawnedIds.push(createdId)
      }
    }

    return createdId || ""
  } finally {
    commitCommandRecord()
  }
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
        } catch (err) {
          console.warn("[MajorBattle] 버프 토큰 Undo 삭제 실패:", err)
        }
      }
    }
  })
}
