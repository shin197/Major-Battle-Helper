import { getServices } from "./hijack"
import { messages } from "./api/messages"
import { room as roomApi } from "./api/room"

export const TOP_SECRET_CHANNEL_NAME = "\u{1F3B2}"

const STORAGE_KEY_PREFIX = "mbh_top_secret_seen_"
const MAX_PERSISTED_IDS = 100

let isInitialized = false
let trackedRoomId: string | null = null
let initialLoadComplete = false
let listenerStartedAt = 0
let processedMsgIds = new Set<string>()
const ensuredChannelRooms = new Set<string>()
const inFlightRevealOrPeek = new Set<string>()

export interface TopSecretPayload {
  v: 1
  command: string
  system: string
  charName: string
  iconUrl: string
  imageUrl: string | null
  color: string
  from: string
  to: string | null
  toName: string
  roll: any | null
  peekedByGm: boolean
  revealed: boolean
}

function generateShortId(length = 9): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-"
  let id = ""
  for (let i = 0; i < length; i++) {
    id += chars.charAt(Math.floor(Math.random() * chars.length))
  }
  return id
}

function convertHalfWidthText(str: string): string {
  return str
    .replace(/[\uFF01-\uFF5E]/g, (ch) =>
      String.fromCharCode(ch.charCodeAt(0) - 0xfee0)
    )
    .replace(/\u3000/g, " ")
}

function getTimestampMs(ts: any): number {
  if (!ts) return 0
  if (typeof ts === "number") return ts
  if (ts instanceof Date) return ts.getTime()
  if (typeof ts.toMillis === "function") return ts.toMillis()
  if (typeof ts.seconds === "number") {
    return ts.seconds * 1000 + Math.floor((ts.nanoseconds || 0) / 1e6)
  }
  return 0
}

function loadPersistedIds(roomId: string): Set<string> {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY_PREFIX + roomId)
    if (raw) {
      const arr = JSON.parse(raw)
      if (Array.isArray(arr)) return new Set(arr)
    }
  } catch { }
  return new Set<string>()
}

function persistProcessedId(roomId: string, msgId: string) {
  processedMsgIds.add(msgId)
  try {
    const arr = Array.from(processedMsgIds).slice(-MAX_PERSISTED_IDS)
    sessionStorage.setItem(STORAGE_KEY_PREFIX + roomId, JSON.stringify(arr))
  } catch { }
}

function findTopSecretGroup(room: any): { id: string; name: string; kind: string } | null {
  const groups = Array.isArray(room?.messageGroups) ? room.messageGroups : []
  return (
    groups.find(
      (g: any) => g && typeof g.name === "string" && g.name.trim() === TOP_SECRET_CHANNEL_NAME
    ) || null
  )
}

async function ensureTopSecretChannel(roomId: string, room: any) {
  if (!roomId || !room || ensuredChannelRooms.has(roomId)) return
  if (findTopSecretGroup(room)) {
    ensuredChannelRooms.add(roomId)
    return
  }

  ensuredChannelRooms.add(roomId)
  const newGroup = {
    id: generateShortId(9),
    name: TOP_SECRET_CHANNEL_NAME,
    kind: "public"
  }

  try {
    const { store, roomActions } = getServices()
    if (roomActions && typeof roomActions.addRoomMessageGroup === "function") {
      await store.dispatch(roomActions.addRoomMessageGroup(newGroup))
    } else {
      const currentGroups = Array.isArray(room.messageGroups) ? room.messageGroups : []
      await roomApi.updateRoom({ messageGroups: [...currentGroups, newGroup] })
    }
    console.log(`[TopSecret] '${TOP_SECRET_CHANNEL_NAME}' 전용 채널 자동 생성 완료`)
  } catch (err) {
    ensuredChannelRooms.delete(roomId)
    console.warn("[TopSecret] 전용 채널 생성 실패:", err)
  }
}

async function processTopSecretTrigger(
  msgId: string,
  msg: any,
  innerCommand: string,
  diceBotSystem: string
) {
  try {
    const { diceBotApi } = getServices()

    // 다이스봇 커맨드 패턴 검증 함수가 확보된 경우, 주사위를 굴리지 않고 유효성만 사전 확인
    if (diceBotApi?.getDiceBotCommandPattern) {
      try {
        const pattern = await diceBotApi.getDiceBotCommandPattern(diceBotSystem || "")
        if (pattern && !pattern.test(innerCommand)) {
          return
        }
      } catch {
        // 패턴 조회 실패 시에는 봉인 진행 (공개/확인 시점에 sendDiceBotCommand가 최종 판정)
      }
    }

    // 1. 전용 채널의 원본 ss... 메시지 삭제
    await messages.clearForDelete(msgId).catch(() => { })
    await messages.delete(msgId).catch(() => { })

    // 2. main 채널에 블라인드 봉인 시스템 메시지 작성 (말풍선 미발생)
    const charName = msg.name || "익명"
    const sealedText = "[탑 시크릿 다이스]"
    const topSecretMeta: TopSecretPayload = {
      v: 1,
      command: innerCommand,
      system: diceBotSystem || "",
      charName,
      iconUrl: msg.iconUrl || "",
      imageUrl: msg.imageUrl ?? (msg.iconUrl || null),
      color: msg.color || "#e0e0e0",
      from: msg.from || "system",
      to: msg.to ?? null,
      toName: msg.toName || "",
      roll: null,
      peekedByGm: false,
      revealed: false
    }

    await messages._sendDirectMessage(sealedText, {
      type: "system",
      name: "system",
      color: "#888888",
      iconUrl: null,
      imageUrl: null,
      channel: "main",
      channelName: "main",
      extend: {
        topSecret: topSecretMeta
      }
    })
  } catch (err) {
    console.error("[TopSecret] 트리거 처리 실패:", err)
  }
}

function handleTopSecretFromState(currentState: any) {
  const myUid =
    currentState.app?.user?.uid || currentState.app?.state?.uid || null
  const roomId: string | undefined = currentState.app?.state?.roomId
  if (!myUid || !roomId) return

  const room = currentState.entities?.rooms?.entities?.[roomId]
  if (!room || room.owner !== myUid) return

  // 방장(GM) 접속 시 '🎲' 채널이 없으면 자동 생성
  void ensureTopSecretChannel(roomId, room)

  const messagesState = currentState.entities?.roomMessages
  const messagesEntity = messagesState?.entities
  const messageIds: string[] | undefined = messagesState?.ids
  if (!messagesEntity || !Array.isArray(messageIds)) return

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

  if (!initialLoadComplete) {
    if (messageIds.length === 0) return
    initialLoadComplete = true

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

  const secretGroup = findTopSecretGroup(room)
  const recentIds = messageIds.slice(-10)

  for (const msgId of recentIds) {
    if (processedMsgIds.has(msgId)) continue

    const msg = messagesEntity[msgId]
    if (!msg) continue

    if (
      msg.removed === true ||
      msg.type === "system" ||
      msg.name === "system" ||
      msg.extend?.topSecret
    ) {
      processedMsgIds.add(msgId)
      continue
    }

    const createdAtMs = getTimestampMs(msg.createdAt)
    if (createdAtMs > 0 && createdAtMs < listenerStartedAt - 5000) {
      processedMsgIds.add(msgId)
      continue
    }

    const isSecretChannel =
      (secretGroup && msg.channel === secretGroup.id) ||
      (typeof msg.channelName === "string" &&
        msg.channelName.trim() === TOP_SECRET_CHANNEL_NAME)

    if (!isSecretChannel) {
      processedMsgIds.add(msgId)
      continue
    }

    persistProcessedId(roomId, msgId)

    const rawText = typeof msg.text === "string" ? msg.text : ""
    const halfText = convertHalfWidthText(rawText).trim()
    if (!/^ss/i.test(halfText)) continue

    const innerCommand = halfText.slice(2).trim()
    if (!innerCommand) continue

    void processTopSecretTrigger(
      msgId,
      msg,
      innerCommand,
      room.diceBotSystem || ""
    )
  }
}

function getGmSealedMessageContext(messageId: string) {
  const { store, fsTools, db, roomId, diceBotApi } = getServices()
  const state = store.getState()
  const myUid = state.app?.user?.uid || state.app?.state?.uid || null
  const room = state.entities?.rooms?.entities?.[roomId]

  if (!myUid || !room || room.owner !== myUid) {
    return { error: "GM(방장)만 탑 시크릿 다이스를 확인하거나 공개할 수 있습니다." }
  }

  const msg = state.entities?.roomMessages?.entities?.[messageId]
  const ts = msg?.extend?.topSecret as TopSecretPayload | undefined
  if (!msg || !ts) {
    return { error: "탑 시크릿 다이스 데이터를 찾을 수 없습니다." }
  }

  return { store, fsTools, db, roomId, room, msg, ts, diceBotApi }
}

export const topSecret = {
  /**
   * GM 전용 확인: 아직 굴리지 않았으면 이때 1회 판정해 extend.topSecret.roll에만 저장하고,
   * 플레이어에게 보이지 않는 상태에서 GM에게만 결과를 반환합니다.
   */
  peek: async (messageId: string) => {
    if (inFlightRevealOrPeek.has(messageId)) {
      return { ok: false, error: "이미 처리 중입니다." }
    }

    const ctx = getGmSealedMessageContext(messageId)
    if ("error" in ctx) {
      return { ok: false, error: ctx.error }
    }

    const { fsTools, db, roomId, room, msg, ts, diceBotApi } = ctx
    inFlightRevealOrPeek.add(messageId)

    try {
      let roll = ts.roll
      if (!roll) {
        if (!diceBotApi?.sendDiceBotCommand) {
          return { ok: false, error: "코코포리아 다이스봇 API를 찾지 못했습니다." }
        }
        const system = ts.system || room.diceBotSystem || ""
        roll = await diceBotApi.sendDiceBotCommand(system, ts.command)
        if (!roll) {
          return { ok: false, error: `유효하지 않은 다이스 명령어입니다: ${ts.command}` }
        }

        const msgRef = fsTools.doc(
          fsTools.collection(db, "rooms", roomId, "messages"),
          messageId
        )
        await fsTools.setDoc(
          msgRef,
          {
            extend: {
              ...(msg.extend || {}),
              topSecret: {
                ...ts,
                roll,
                peekedByGm: true
              }
            }
          },
          { merge: true }
        )
      }

      return {
        ok: true,
        charName: ts.charName,
        command: ts.command,
        roll
      }
    } catch (err: any) {
      return { ok: false, error: err?.message || "GM 확인 중 오류가 발생했습니다." }
    } finally {
      inFlightRevealOrPeek.delete(messageId)
    }
  },

  /**
   * 전체 공개: 기존에 GM 확인으로 저장된 roll이 있으면 재사용하고, 없으면 이 시점에 판정한 뒤
   * type: "text" + extend.roll (secret: false) 로 메시지를 변환해 전원에게 공개합니다.
   */
  reveal: async (messageId: string) => {
    if (inFlightRevealOrPeek.has(messageId)) {
      return { ok: false, error: "이미 처리 중입니다." }
    }

    const ctx = getGmSealedMessageContext(messageId)
    if ("error" in ctx) {
      return { ok: false, error: ctx.error }
    }

    const { fsTools, db, roomId, room, msg, ts, diceBotApi } = ctx
    if (ts.revealed) {
      return {
        ok: true,
        charName: ts.charName,
        command: ts.command,
        roll: ts.roll
      }
    }

    inFlightRevealOrPeek.add(messageId)

    try {
      let roll = ts.roll
      if (!roll) {
        if (!diceBotApi?.sendDiceBotCommand) {
          return { ok: false, error: "코코포리아 다이스봇 API를 찾지 못했습니다." }
        }
        const system = ts.system || room.diceBotSystem || ""
        roll = await diceBotApi.sendDiceBotCommand(system, ts.command)
        if (!roll) {
          return { ok: false, error: `유효하지 않은 다이스 명령어입니다: ${ts.command}` }
        }
      }

      const revealedRoll = {
        ...roll,
        secret: false,
        skin: roll.skin ?? {}
      }

      const msgRef = fsTools.doc(
        fsTools.collection(db, "rooms", roomId, "messages"),
        messageId
      )

      const nextExtend: Record<string, any> = {
        ...(msg.extend || {}),
        roll: revealedRoll
      }
      delete nextExtend.topSecret

      const updatedFields = {
        text: ts.command,
        type: "text",
        name: ts.charName || "익명",
        iconUrl: ts.iconUrl || "",
        imageUrl: ts.imageUrl ?? (ts.iconUrl || null),
        color: ts.color || "#e0e0e0",
        from: ts.from || msg.from || "system",
        to: ts.to ?? null,
        toName: ts.toName || "",
        extend: nextExtend,
        updatedAt: Date.now()
      }

      if (typeof fsTools.updateDoc === "function") {
        await fsTools.updateDoc(msgRef, updatedFields)
      } else {
        const fullDoc = {
          ...msg,
          ...updatedFields
        }
        delete fullDoc.id
        delete fullDoc._id
        await fsTools.setDoc(msgRef, fullDoc)
      }

      setTimeout(() => {
        document.dispatchEvent(new CustomEvent("mb-retag-messages"))
      }, 150)

      return {
        ok: true,
        charName: ts.charName,
        command: ts.command,
        roll: revealedRoll
      }
    } catch (err: any) {
      return { ok: false, error: err?.message || "결과 공개 중 오류가 발생했습니다." }
    } finally {
      inFlightRevealOrPeek.delete(messageId)
    }
  }
}

export function initTopSecretDice() {
  if (isInitialized) return

  const start = () => {
    const store = window.__MY_REDUX
    if (!store) {
      setTimeout(start, 200)
      return
    }
    if (isInitialized) return
    isInitialized = true

    try {
      handleTopSecretFromState(store.getState())
    } catch { }

    store.subscribe(() => {
      try {
        handleTopSecretFromState(store.getState())
      } catch (err) {
        console.error("[TopSecret] 상태 감시 오류:", err)
      }
    })

    console.log("%c[TopSecret] 🎲 탑 시크릿 다이스 감시 가동", "color: #a78bfa")
  }

  start()
}
