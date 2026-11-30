import { ccf } from "~core/isolated/ccfolia-api"
import { getUndoParticipants } from "~core/plugin-hooks"
import { showToast } from "~utils/isolated/toast"
import type { CcfoliaCharacter } from "~utils/types"

export interface CharSnapshot {
  status: Record<string, number>
  params: Record<string, string>
  initiative: number
}

export interface ParticipantSnapshotEntry {
  hookId: string
  snapshot: unknown
}

export interface CommandHistoryEntry {
  commandLine: string
  characters: Map<string, CharSnapshot>
  systemMessageIds: string[]
  participantSnapshots: ParticipantSnapshotEntry[]
}

interface CommandHistoryState {
  undoStack: CommandHistoryEntry[]
  activeEntry: CommandHistoryEntry | null
}

const MAX_UNDO_STACK = 10
const HISTORY_STATE_KEY = Symbol.for("mbh.commandHistory.v1")

function getHistoryState(): CommandHistoryState {
  const g = globalThis as Record<symbol, CommandHistoryState | undefined>
  if (!g[HISTORY_STATE_KEY]) {
    g[HISTORY_STATE_KEY] = {
      undoStack: [],
      activeEntry: null
    }
  }
  return g[HISTORY_STATE_KEY]!
}

/**
 * 명령어 실행 전 롤백 기록 세션을 시작합니다.
 */
export function beginCommandRecord(commandLine: string) {
  const state = getHistoryState()
  const trimmed = commandLine.trim()
  const participantSnapshots: ParticipantSnapshotEntry[] = []

  for (const participant of getUndoParticipants()) {
    try {
      const snapshot = participant.capture(trimmed)
      if (snapshot !== undefined) {
        participantSnapshots.push({ hookId: participant.id, snapshot })
      }
    } catch (err) {
      console.warn(
        `[BattleHelper] Undo capture failed for '${participant.id}':`,
        err
      )
    }
  }

  state.activeEntry = {
    commandLine: trimmed,
    characters: new Map<string, CharSnapshot>(),
    systemMessageIds: [],
    participantSnapshots
  }
}

/**
 * 캐릭터의 변경 전 상태를 스냅샷으로 저장합니다.
 * 한 명령어 내에서 동일한 캐릭터가 여러 번 패치되더라도 최초 1회(원본 상태)만 기록합니다.
 */
export function recordCharacterBeforePatch(char: CcfoliaCharacter) {
  const { activeEntry } = getHistoryState()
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
  const { activeEntry } = getHistoryState()
  if (!activeEntry || typeof msgId !== "string" || !msgId) return
  activeEntry.systemMessageIds.push(msgId)
}

/**
 * 명령어 실행이 끝난 후 변경 사항이 있으면 스택에 확정 저장합니다.
 */
export function commitCommandRecord() {
  const state = getHistoryState()
  const activeEntry = state.activeEntry
  if (!activeEntry) return

  const participants = getUndoParticipants()
  const hasParticipantChanges = activeEntry.participantSnapshots.some((ps) => {
    const hook = participants.find((h) => h.id === ps.hookId)
    return hook?.hasChanged ? hook.hasChanged(ps.snapshot) : false
  })

  if (
    activeEntry.characters.size > 0 ||
    activeEntry.systemMessageIds.length > 0 ||
    hasParticipantChanges
  ) {
    state.undoStack.push(activeEntry)
    if (state.undoStack.length > MAX_UNDO_STACK) {
      state.undoStack.shift()
    }
  }
  state.activeEntry = null
}

/**
 * 직전에 실행한 명령어를 롤백(/z, /ㅋ)합니다.
 */
export async function handleUndoCommand() {
  const state = getHistoryState()
  const entry = state.undoStack.pop()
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

    // 3. 등록된 플러그인 Undo 참여자 상태 복원
    const participants = getUndoParticipants()
    for (const ps of entry.participantSnapshots) {
      const hook = participants.find((h) => h.id === ps.hookId)
      if (!hook) continue
      try {
        await hook.restore(ps.snapshot, entry.commandLine)
      } catch (err) {
        console.warn(
          `[BattleHelper] Undo restore failed for '${ps.hookId}':`,
          err
        )
      }
    }

    showToast(`↩️ 직전 명령어를 되돌렸습니다: ${entry.commandLine}`)
  } catch (err) {
    console.error("[BattleHelper] Undo failed:", err)
    showToast("❌ 명령어 롤백 중 오류가 발생했습니다.")
  }
}
