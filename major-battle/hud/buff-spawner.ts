import { ccf } from "~core/isolated/ccfolia-api"
import { registerUndoParticipant } from "~core/plugin-hooks"
import type { BuffCatalogEntry, BuffCategory } from "~major-battle/data/buffs.generated"
import { assertRoomOwner } from "~major-battle/room-state"
import { beginCommandRecord, commitCommandRecord } from "~utils/command-history"
import { getBoardElement, getGridCoordinateFromMouse } from "~utils/mouse-tracker"

export interface BuffSpawnOptions {
  /** 보드 드래그 앤 드롭 시 마우스 좌표 (미지정 시 x:0, y:0 고정 생성) */
  dropClientPoint?: { clientX: number; clientY: number } | null
  /** true일 경우 스크린 토큰(roomItem), false(기본값)일 경우 마커 패널(roomMarker)로 생성 */
  asScreenToken?: boolean
}

export const BUFF_CATEGORY_COLORS: Record<BuffCategory, string> = {
  버프: "#2563eb",
  디버프: "#dc2626",
  상태: "#d97706",
  스탯: "#7c3aed",
  패시브: "#16a34a"
}

const DEFAULT_BUFF_WIDTH = 2
const DEFAULT_BUFF_HEIGHT = 2
const DEFAULT_BUFF_Z = 2
const GRID_PX = 24

let activeCommandSpawnedIds: string[] | null = null
let spawnerUndoRegistered = false

/**
 * 실제 코코포리아 테이블 보드 컨테이너와 현재 줌 배율(scale)을 찾습니다.
 * MUI 팝오버/툴팁 내부의 transform: scale 요소가 오탐지되는 것을 방지합니다.
 */
export function getAccurateBoardZoomInfo(): {
  element: HTMLElement | null
  scale: number
} {
  let boardEl: HTMLElement | null = null

  const anyDraggable = document.querySelector<HTMLElement>(
    '[aria-roledescription="draggable"]'
  )
  if (anyDraggable) {
    boardEl = anyDraggable.closest<HTMLElement>('div[style*="scale"]')
  }

  if (!boardEl) {
    const candidates = Array.from(
      document.querySelectorAll<HTMLElement>('#root div[style*="scale"]')
    )
    for (const el of candidates) {
      if (
        el.closest(".MuiPopover-root, .MuiTooltip-popper, .MuiDialog-root, header")
      ) {
        continue
      }
      if (el.children.length > 0) {
        boardEl = el
        break
      }
    }
  }

  if (!boardEl) {
    boardEl = getBoardElement()
  }

  if (!boardEl) {
    return { element: null, scale: 1 }
  }

  const scaleMatch = boardEl.style.transform.match(/scale\(([^)]+)\)/)
  const parsedScale = scaleMatch ? parseFloat(scaleMatch[1]) : 1
  const scale =
    Number.isFinite(parsedScale) && parsedScale > 0 ? parsedScale : 1

  return { element: boardEl, scale }
}

/**
 * 마우스 포인터 위치에 2×2 토큰의 중심이 오도록 보드 그리드 좌상단(x, y)을 정밀 계산합니다.
 */
export function resolveDropGridCoordinates(
  clientX: number,
  clientY: number
): { x: number; y: number } {
  const { element, scale } = getAccurateBoardZoomInfo()
  if (element) {
    const rect = element.getBoundingClientRect()
    const boardPixelX = (clientX - rect.left) / scale
    const boardPixelY = (clientY - rect.top) / scale
    return {
      x: Math.round(boardPixelX / GRID_PX - DEFAULT_BUFF_WIDTH / 2),
      y: Math.round(boardPixelY / GRID_PX - DEFAULT_BUFF_HEIGHT / 2)
    }
  }

  const fallback = getGridCoordinateFromMouse(clientX, clientY)
  return {
    x: Math.round(fallback.x - 1),
    y: Math.round(fallback.y - 1)
  }
}

/**
 * 간략화된 버프 토큰 텍스트 포맷:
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
    ? resolveDropGridCoordinates(
        options.dropClientPoint.clientX,
        options.dropClientPoint.clientY
      )
    : { x: 0, y: 0 }

  const formattedText = buildBuffTooltipText(entry)
  const useScreenToken = Boolean(options?.asScreenToken)

  beginCommandRecord(`[HUD 버프 생성] ${entry.name}`)

  try {
    let createdId = ""

    if (useScreenToken) {
      createdId = await ccf.tokens.create("roomItem", {
        memo: formattedText,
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
        try {
          await ccf.tokens.patch(createdId, {
            x: coords.x,
            y: coords.y,
            width: DEFAULT_BUFF_WIDTH,
            height: DEFAULT_BUFF_HEIGHT,
            z: DEFAULT_BUFF_Z,
            freezed: true
          })
        } catch {
          // ignore transient patch race
        }
      }
    } else {
      // 기본값: 마커 패널 (roomMarker)
      createdId = await ccf.tokens.create("roomMarker", {
        text: formattedText,
        x: coords.x,
        y: coords.y,
        width: DEFAULT_BUFF_WIDTH,
        height: DEFAULT_BUFF_HEIGHT,
        z: DEFAULT_BUFF_Z,
        freezed: true,
        locked: false,
        imageUrl
      })

      if (createdId) {
        try {
          await ccf.tokens.patch(createdId, {
            x: coords.x,
            y: coords.y,
            width: DEFAULT_BUFF_WIDTH,
            height: DEFAULT_BUFF_HEIGHT,
            z: DEFAULT_BUFF_Z,
            freezed: true,
            imageUrl,
            text: formattedText
          })
        } catch {
          // ignore transient patch race
        }
      }
    }

    if (createdId && activeCommandSpawnedIds) {
      activeCommandSpawnedIds.push(createdId)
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
