import { ccf } from "~core/isolated/ccfolia-api"
import { showToast } from "~utils/isolated/toast"
import type { CcfoliaCharacter } from "~utils/types"

export interface CharSnapshot {
  status: Record<string, number>
  params: Record<string, string>
  initiative: number
}

export interface CommandHistoryEntry {
  commandLine: string
  characters: Map<string, CharSnapshot>
  systemMessageIds: string[]
}

const MAX_UNDO_STACK = 10
const undoStack: CommandHistoryEntry[] = []
let activeEntry: CommandHistoryEntry | null = null

/**
 * 명령어 실행 전 롤백 기록 세션을 시작합니다.
 */
export function beginCommandRecord(commandLine: string) {
  activeEntry = {
    commandLine: commandLine.trim(),
    characters: new Map<string, CharSnapshot>(),
    systemMessageIds: []
  }
}

/**
 * 캐릭터의 변경 전 상태를 스냅샷으로 저장합니다.
 * 한 명령어 내에서 동일한 캐릭터가 여러 번 패치되더라도 최초 1회(원본 상태)만 기록합니다.
 */
export function recordCharacterBeforePatch(char: CcfoliaCharacter) {
  if (!activeEntry || !char || !char.name) return
  if (activeEntry.characters.has(char.name)) return

  const statusMap: Record<string, number> = {}
  for (const s of char.status || []) {
    statusMap[s.label] = s.value
  }

  const paramsMap: Record<string, string> = {}
  for (const p of char.params || []) {
    paramsMap[p.label] = p.value
  }

  activeEntry.characters.set(char.name, {
    status: statusMap,
    params: paramsMap,
    initiative: char.initiative ?? 0
  })
}

/**
 * 명령어 실행 중 전송된 시스템 메시지 ID를 기록합니다. (롤백 시 함께 삭제)
 */
export function recordSystemMessage(msgId: string | false | void) {
  if (!activeEntry || typeof msgId !== "string" || !msgId) return
  activeEntry.systemMessageIds.push(msgId)
}

/**
 * 명령어 실행이 끝난 후 변경 사항이 있으면 스택에 확정 저장합니다.
 */
export function commitCommandRecord() {
  if (!activeEntry) return
  if (
    activeEntry.characters.size > 0 ||
    activeEntry.systemMessageIds.length > 0
  ) {
    undoStack.push(activeEntry)
    if (undoStack.length > MAX_UNDO_STACK) {
      undoStack.shift()
    }
  }
  activeEntry = null
}

/**
 * 직전에 실행한 명령어를 롤백(/z, /ㅋ)합니다.
 */
export async function handleUndoCommand() {
  const entry = undoStack.pop()
  if (!entry) {
    showToast("❗ 되돌릴 이전 명령어 기록이 없습니다.")
    return
  }

  try {
    // 1. 캐릭터 스테이터스/파라미터/이니셔티브 복원
    for (const [charName, snap] of entry.characters.entries()) {
      await ccf.patchCharacter(charName, {
        status: snap.status,
        params: snap.params,
        initiative: snap.initiative
      })
    }

    // 2. 해당 명령어가 출력했던 시스템 메시지 삭제
    for (const msgId of entry.systemMessageIds) {
      try {
        const domItem = document.querySelector(
          `.MuiListItem-root[data-msg-id="${msgId}"]`
        ) as HTMLElement | null
        if (domItem) {
          domItem.style.display = "none"
        }
        await ccf.messages.clearForDelete(msgId)
        await ccf.messages.delete(msgId)
      } catch (e) {
        // 메시지 삭제 실패 시 무시하고 진행
      }
    }

    showToast(`↩️ 직전 명령어를 되돌렸습니다: ${entry.commandLine}`)
  } catch (err) {
    console.error("[BattleHelper] Undo failed:", err)
    showToast("❌ 명령어 롤백 중 오류가 발생했습니다.")
  }
}
