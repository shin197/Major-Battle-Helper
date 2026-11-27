import { getServices } from "~core/main/hijack"
import type { CcfoliaCharacter } from "~utils/types"

export interface ResourceCost {
  label: string
  amount: number
}

const ACTION_BLOCK_REGEX = /【([^】]+)】/g
const CONSUME_TAIL_REGEX = /^(.+?)\s*소모$/u
const NUM_FIRST_COST_REGEX = /^(\d+(?:\.\d+)?)\s*(.+)$/u
const LABEL_FIRST_COST_REGEX = /^([^\d,，、/:=]+?)\s+(\d+(?:\.\d+)?)$/u

/**
 * 단일 세그먼트 문자열에서 자원 소모 항목(수치 + 라벨)을 파싱합니다.
 * 예: "1 MP" -> { label: "MP", amount: 1 }
 *     "2 신성" -> { label: "신성", amount: 2 }
 */
function parseSingleResourceSegment(
  rawSegment: string,
  allowLabelFirst = false
): ResourceCost | null {
  const seg = rawSegment.trim()
  if (!seg) return null

  // "사거리: 전체", "DC=5" 같은 속성 표기는 제외
  if (/[:=：]/.test(seg)) return null

  const numFirst = NUM_FIRST_COST_REGEX.exec(seg)
  if (numFirst) {
    const amount = Number(numFirst[1])
    const label = numFirst[2].trim()
    if (Number.isFinite(amount) && amount > 0 && label) {
      return { label, amount }
    }
  }

  if (allowLabelFirst) {
    const labelFirst = LABEL_FIRST_COST_REGEX.exec(seg)
    if (labelFirst) {
      const label = labelFirst[1].trim()
      const amount = Number(labelFirst[2])
      if (Number.isFinite(amount) && amount > 0 && label) {
        return { label, amount }
      }
    }
  }

  return null
}

/**
 * 메시지 본문에서 【...】 액션 선언 블록들을 찾아
 * '소모' 앞에 명시된 자원 목록을 추출 및 합산합니다.
 *
 * 지원 예시:
 * - 【일반 액션】 -> []
 * - 【보조 액션, 1 MP 소모】 -> [{ label: "MP", amount: 1 }]
 * - 【자유 액션, 3 DEF, 1 EX 소모】 -> [{ label: "DEF", amount: 3 }, { label: "EX", amount: 1 }]
 * - 【공격, 3 HP, 1 MP, 2 신성 소모, 사거리: 전체】 -> [{ label: "HP", amount: 3 }, { label: "MP", amount: 1 }, { label: "신성", amount: 2 }]
 */
export function parseActionResourceCosts(text: string): ResourceCost[] {
  if (!text || !text.includes("【") || !text.includes("소모")) {
    return []
  }

  const costMap = new Map<string, number>()
  ACTION_BLOCK_REGEX.lastIndex = 0

  let blockMatch: RegExpExecArray | null
  while ((blockMatch = ACTION_BLOCK_REGEX.exec(text)) !== null) {
    const blockContent = blockMatch[1]
    if (!blockContent || !blockContent.includes("소모")) continue

    const segments = blockContent
      .split(/[,，、]/)
      .map((s) => s.trim())
      .filter(Boolean)

    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i]
      const tailMatch = CONSUME_TAIL_REGEX.exec(seg)
      if (!tailMatch) continue

      const tailResourceText = tailMatch[1].trim()
      const tailCost = parseSingleResourceSegment(tailResourceText, true)
      if (!tailCost) continue

      const groupCosts: ResourceCost[] = [tailCost]

      // 직전 쉼표 구간들을 거슬러 올라가며 연속된 자원 항목(예: "3 HP, 1 MP") 수집
      for (let j = i - 1; j >= 0; j--) {
        const prevSeg = segments[j]
        // 이전 세그먼트 자체가 또 다른 "... 소모"로 끝난다면 별도 그룹이므로 중단
        if (CONSUME_TAIL_REGEX.test(prevSeg)) break

        const prevCost = parseSingleResourceSegment(prevSeg, false)
        if (!prevCost) break

        groupCosts.unshift(prevCost)
      }

      for (const item of groupCosts) {
        costMap.set(item.label, (costMap.get(item.label) ?? 0) + item.amount)
      }
    }
  }

  return Array.from(costMap.entries()).map(([label, amount]) => ({
    label,
    amount
  }))
}

function getTimestampMs(val: any): number {
  if (!val) return 0
  if (typeof val === "number") return val
  if (typeof val.toMillis === "function") return val.toMillis()
  if (typeof val.seconds === "number") {
    return val.seconds * 1000 + Math.floor((val.nanoseconds || 0) / 1e6)
  }
  if (val instanceof Date) return val.getTime()
  if (typeof val === "string") return new Date(val).getTime() || 0
  return 0
}

const SESSION_STORAGE_PREFIX = "mbh:processedActionCostMsgs:"
const MAX_STORED_IDS = 100

function loadPersistedIds(roomId: string): Set<string> {
  try {
    const raw = window.sessionStorage.getItem(SESSION_STORAGE_PREFIX + roomId)
    if (!raw) return new Set()
    const arr = JSON.parse(raw)
    return Array.isArray(arr) ? new Set(arr) : new Set()
  } catch {
    return new Set()
  }
}

function persistProcessedId(roomId: string, msgId: string, set: Set<string>) {
  set.add(msgId)
  try {
    const arr = Array.from(set).slice(-MAX_STORED_IDS)
    window.sessionStorage.setItem(
      SESSION_STORAGE_PREFIX + roomId,
      JSON.stringify(arr)
    )
  } catch {
    // sessionStorage 접근 불가 시 무시
  }
}

function findSpeakerCharacter(
  state: any,
  msg: any
): CcfoliaCharacter | undefined {
  const speakerName = msg?.name?.trim()
  if (!speakerName) return undefined

  const rc = state.entities?.roomCharacters
  if (!rc?.ids || !rc?.entities) return undefined

  const candidates: CcfoliaCharacter[] = rc.ids
    .map((id: string) => rc.entities[id])
    .filter(
      (c: CcfoliaCharacter | undefined) => c && c.name?.trim() === speakerName
    )

  if (candidates.length === 0) return undefined
  if (candidates.length === 1) return candidates[0]

  if (msg.iconUrl) {
    const activeIconMatch = candidates.find(
      (c) => c.active && c.iconUrl === msg.iconUrl
    )
    if (activeIconMatch) return activeIconMatch
  }

  const activeMatch = candidates.find((c) => c.active)
  if (activeMatch) return activeMatch

  if (msg.iconUrl) {
    const iconMatch = candidates.find((c) => c.iconUrl === msg.iconUrl)
    if (iconMatch) return iconMatch
  }

  return candidates[0]
}

// 동일 캐릭터가 연속으로 빠르게 액션을 선언할 때 Firestore 쓰기 경합을 방지하는 직렬화 체인
const characterUpdateQueues = new Map<string, Promise<void>>()
// 직전 비동기 쓰기가 Redux에 반영되기 전 연속 차감이 들어올 경우를 대비한 단기 상태 캐시
const recentCharacterStatusCache = new Map<
  string,
  {
    baseUpdatedAtMs: number
    expiresAt: number
    status: Array<{ label: string; value: number; max: number }>
  }
>()

async function deductCharacterStatus(
  charId: string,
  costs: ResourceCost[]
): Promise<void> {
  const prevTask = characterUpdateQueues.get(charId) ?? Promise.resolve()

  const nextTask = prevTask
    .catch(() => {})
    .then(async () => {
      const { store, fsTools, db, roomId } = getServices()
      const { setDoc, doc, collection } = fsTools

      const state = store.getState()
      const target: CcfoliaCharacter | undefined =
        state.entities?.roomCharacters?.entities?.[charId]
      if (!target || !Array.isArray(target.status) || target.status.length === 0) {
        return
      }

      const now = Date.now()
      const cached = recentCharacterStatusCache.get(charId)
      const targetUpdatedAtMs = getTimestampMs(target.updatedAt)
      // 단기 캐시 유효시간(2초) 이내이면서 아직 Redux 엔티티가 갱신되기 전이면 직전 계산 결과를 이어받음
      const useCached =
        !!cached &&
        now < cached.expiresAt &&
        targetUpdatedAtMs <= cached.baseUpdatedAtMs

      const currentStatusList = useCached ? cached!.status : target.status
      const newStatus = currentStatusList.map((s) => ({ ...s }))
      const appliedLogs: string[] = []

      for (const cost of costs) {
        const costLabel = cost.label.trim()
        // 1순위: 정확히 일치, 2순위: 영문 대소문자 무시 일치
        let targetIdx = newStatus.findIndex((s) => s.label.trim() === costLabel)
        if (targetIdx === -1) {
          const lower = costLabel.toLowerCase()
          targetIdx = newStatus.findIndex(
            (s) => s.label.trim().toLowerCase() === lower
          )
        }

        if (targetIdx !== -1) {
          const prevVal = Number(newStatus[targetIdx].value) || 0
          // 차감 결과가 0 이하(음수)가 되더라도 그대로 차감
          newStatus[targetIdx].value = prevVal - cost.amount
          appliedLogs.push(`${newStatus[targetIdx].label} -${cost.amount}`)
        }
      }

      if (appliedLogs.length === 0) return

      recentCharacterStatusCache.set(charId, {
        baseUpdatedAtMs: targetUpdatedAtMs,
        expiresAt: now + 2000,
        status: newStatus
      })

      const targetRef = doc(collection(db, "rooms", roomId, "characters"), charId)
      await setDoc(
        targetRef,
        { status: newStatus, updatedAt: now },
        { merge: true }
      )
      console.log(
        `[Major-Battle] ⚡ ${target.name} 액션 자원 차감 완료:`,
        appliedLogs.join(", ")
      )
    })

  characterUpdateQueues.set(charId, nextTask)
  return nextTask
}

let trackedRoomId: string | null = null
let initialLoadComplete = false
let listenerStartedAt = 0
let processedMsgIds = new Set<string>()

/**
 * Redux Store 상태 변경 시 새로 도착한 액션 선언 메시지를 감지하여 자원을 자동 차감합니다.
 */
export function handleActionCostFromState(currentState: any) {
  if (process.env.PLASMO_PUBLIC_MAJOR_BATTLE === "false") return

  const roomId: string | undefined = currentState.app?.state?.roomId
  if (!roomId) return

  const messagesState = currentState.entities?.roomMessages
  const messagesEntity = messagesState?.entities
  const messageIds: string[] | undefined = messagesState?.ids
  if (!messagesEntity || !Array.isArray(messageIds)) return

  // 방에 처음 진입했거나 다른 방으로 이동한 경우 초기화
  if (trackedRoomId !== roomId) {
    trackedRoomId = roomId
    listenerStartedAt = Date.now()
    processedMsgIds = loadPersistedIds(roomId)

    if (messageIds.length > 0) {
      for (const existingId of messageIds) {
        processedMsgIds.add(existingId)
      }
      initialLoadComplete = true
    } else {
      initialLoadComplete = false
    }
    return
  }

  // 진입 시점에 아직 메시지 목록이 비어 있다가 첫 스냅샷이 도착한 경우
  if (!initialLoadComplete) {
    if (messageIds.length === 0) return
    initialLoadComplete = true

    // 여러 메시지가 한꺼번에 로드되었거나 과거에 작성된 메시지라면 기존 히스토리로 간주하여 시드만 수행
    const onlyMsg = messageIds.length === 1 ? messagesEntity[messageIds[0]] : null
    const onlyMsgCreatedAt = onlyMsg ? getTimestampMs(onlyMsg.createdAt) : 0
    const isHistoricalLoad =
      messageIds.length > 1 ||
      (onlyMsgCreatedAt > 0 && onlyMsgCreatedAt < listenerStartedAt - 5000)

    if (isHistoricalLoad) {
      for (const existingId of messageIds) {
        processedMsgIds.add(existingId)
      }
      return
    }
  }

  const recentIds = messageIds.slice(-10)
  for (const msgId of recentIds) {
    if (processedMsgIds.has(msgId)) continue

    const msg = messagesEntity[msgId]
    if (!msg) continue

    // 삭제된 메시지나 시스템 메시지는 기록만 남기고 무시
    if (msg.removed === true || msg.type === "system" || msg.name === "system") {
      processedMsgIds.add(msgId)
      continue
    }

    // 리스너 가동 이전에 작성된 과거 메시지가 페이지네이션 등으로 로드된 경우 무시
    const createdAtMs = getTimestampMs(msg.createdAt)
    if (createdAtMs > 0 && createdAtMs < listenerStartedAt - 5000) {
      processedMsgIds.add(msgId)
      continue
    }

    persistProcessedId(roomId, msgId, processedMsgIds)

    const costs = parseActionResourceCosts(msg.text || "")
    if (costs.length === 0) continue

    const speakerChar = findSpeakerCharacter(currentState, msg)
    const charId = speakerChar?._id || speakerChar?.id
    if (!charId) continue

    void deductCharacterStatus(charId, costs)
  }
}
