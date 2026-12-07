import { ccf } from "~core/isolated/ccfolia-api"
import { findItemIdFromDom } from "~utils/main/token"
import { generateRandomId } from "~utils/utils"

import { getServices } from "../hijack"
import {
  beginProgrammaticTokenCreateScope,
  markProgrammaticTokenCreated
} from "../sync-expectations"
import { structs } from "./structs"

function stripUndefinedFields(obj: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {}
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v
  }
  return out
}

function isSameFieldValue(a: any, b: any): boolean {
  if (a === b) return true
  if (typeof a === "number" && typeof b === "number" && Math.abs(a - b) < 1e-6) return true
  if (a != null && b != null && typeof a === "object" && typeof b === "object") {
    try {
      return JSON.stringify(a) === JSON.stringify(b)
    } catch {
      return false
    }
  }
  return false
}

function pickChangedFields(existing: any, updates: Record<string, any>): Record<string, any> | null {
  if (!existing) return updates
  const diff: Record<string, any> = {}
  let count = 0
  for (const [k, v] of Object.entries(updates)) {
    if (v === undefined || k === "_type") continue
    if (!isSameFieldValue(existing[k], v)) {
      diff[k] = v
      count++
    }
  }
  return count > 0 ? diff : null
}

let lastHoveredTokenId: string | null = null

export const tokens = {
  setSelectedObjects: (
    objects: Array<{ selectType: string; id: string }>,
    skipBulkSync = false
  ) => {
    const { store, appActions } = getServices()
    if (!appActions || typeof appActions.appStateMutate !== "function") {
      console.warn("[BattleHelper] appStateMutate를 찾을 수 없어 Redux 동기화를 건너뜁니다.")
      return
    }

    store.dispatch(
      appActions.appStateMutate((state: any) => {
        state.selectedObjects = objects
      })
    )

    if (!skipBulkSync) {
      window.dispatchEvent(
        new CustomEvent("mbh:sync-bulk-selection", {
          detail: { objects }
        })
      )
    }
  },

  deleteSelectedObjectsWithUndo: async () => {
    const { store, roomActions } = getServices()
    if (!roomActions || typeof roomActions.deleteObjectsWithUndo !== "function") {
      console.warn("[BattleHelper] deleteObjectsWithUndo를 찾을 수 없습니다.")
      return false
    }

    const state = store.getState()
    const selectedObjects = state.app?.state?.selectedObjects || []
    if (selectedObjects.length === 0) return false

    await store.dispatch(roomActions.deleteObjectsWithUndo(selectedObjects))
    return true
  },

  getAll: () => {
    const { store, roomId } = getServices()
    const state = store.getState()

    const roomItems = state.entities.roomItems
    const roomDecks = state.entities.roomDecks
    const roomDices = state.entities.roomDices
    const roomCharacters = state.entities.roomCharacters

    // 💡 1. 마커 원본 객체를 가져옵니다.
    const rawMarkers = state.entities.rooms.entities[roomId].markers || {}

    // 💡 2. Object.entries를 이용해 키(id)와 값(marker)을 분리한 뒤 합쳐줍니다.
    const roomMarkers = Object.entries(rawMarkers).map(
      ([id, marker]: [string, any]) => ({
        ...marker,
        id: id, // 누락된 id를 객체 내부에 강제 주입
        _type: "roomMarker"
      })
    )

    const tokens = [
      ...(roomItems
        ? roomItems.ids.map((id: string) => ({
          ...roomItems.entities[id],
          _type: "roomItem"
        }))
        : []),
      ...(roomDecks
        ? roomDecks.ids.map((id: string) => ({
          ...roomDecks.entities[id],
          _type: "roomDeck"
        }))
        : []),
      ...(roomDices
        ? roomDices.ids.map((id: string) => ({
          ...roomDices.entities[id],
          _type: "roomDice"
        }))
        : []),
      ...(roomCharacters
        ? roomCharacters.ids.map((id: string) => ({
          ...roomCharacters.entities[id],
          _type: "roomCharacter"
        }))
        : []),

      // 마커는 위에서 이미 매핑했으므로 바로 전개(...) 합니다.
      ...roomMarkers
    ]

    return tokens
  },

  getById: (itemId: string) => {
    const { store } = getServices()
    const state = store.getState()
    const roomId = state.app.state.roomId

    const roomItems = state.entities.roomItems?.entities
    if (roomItems?.[itemId]) return { ...roomItems[itemId], _type: "roomItem" }

    const roomDecks = state.entities.roomDecks?.entities
    if (roomDecks?.[itemId]) return { ...roomDecks[itemId], _type: "roomDeck" }

    const roomDices = state.entities.roomDices?.entities
    if (roomDices?.[itemId]) return { ...roomDices[itemId], _type: "roomDice" }

    const roomCharacters = state.entities.roomCharacters?.entities
    if (roomCharacters?.[itemId])
      return { ...roomCharacters[itemId], _type: "roomCharacter" }

    // 💡 3. 개별 조회 시에도 id를 찾아서 넣어줍니다.
    const roomMarkers = state.entities.rooms?.entities[roomId]?.markers
    if (roomMarkers?.[itemId]) {
      return {
        ...roomMarkers[itemId],
        id: itemId,
        _type: "roomMarker"
      }
    }

    return null
  },

  patch: async (tokenId: string, updates: Record<string, any>) => {
    const { fsTools, db, roomId } = getServices()
    const { setDoc, doc, collection } = fsTools

    // 토큰 종류 파악
    const target = tokens.getById(tokenId)
    if (!target) throw new Error(`토큰 '${tokenId}'를 찾을 수 없습니다.`)

    const changed = pickChangedFields(target, updates)
    if (!changed) return

    const type = target._type
    const payload = { ...changed, updatedAt: Date.now() }

    // 타입에 따라 Firestore 저장 경로 분기
    if (type === "roomMarker") {
      // 마커: 방 문서(rooms/roomId) 내부의 markers 객체에 접근
      const roomRef = doc(collection(db, "rooms"), roomId)

      // merge: true 를 사용하면 markers 객체 내의 특정 ID만 깊은 병합(Deep Merge)됩니다.
      await setDoc(
        roomRef,
        { markers: { [tokenId]: payload } },
        { merge: true }
      )
      // console.log(`[API] 마커 패널(${tokenId}) 패치 완료:`, updates)
    } else {
      // 그 외: 각각의 서브 컬렉션(items, characters 등)에 독립된 문서로 존재
      let colName = ""
      if (type === "roomItem") colName = "items"
      else if (type === "roomCharacter") colName = "characters"
      else if (type === "roomDice") colName = "dices"
      else if (type === "roomDeck") colName = "decks"
      else throw new Error(`지원하지 않는 토큰 타입: ${type}`)

      const tokenRef = doc(collection(db, "rooms", roomId, colName), tokenId)
      await setDoc(tokenRef, payload, { merge: true })
      // console.log(`[API] ${type}(${tokenId}) 패치 완료:`, updates)
    }
  },

  patchBulk: async (
    updates: Array<{ id: string; _type: string; data: Record<string, any> }>
  ) => {
    const { fsTools, db, roomId } = getServices()
    const { writeBatch, doc, collection } = fsTools

    if (!writeBatch)
      throw new Error(
        "writeBatch 함수를 찾을 수 없습니다. (hijack.ts 확인 필요)"
      )

    if (!updates || updates.length === 0) return

    const meaningfulUpdates: Array<{ id: string; _type: string; data: Record<string, any> }> = []
    for (const item of updates) {
      const existing = tokens.getById(item.id)
      const changed = pickChangedFields(existing, item.data)
      if (changed) {
        meaningfulUpdates.push({
          id: item.id,
          _type: existing?._type || item._type,
          data: changed
        })
      }
    }
    if (meaningfulUpdates.length === 0) return

    // 1. 빈 상자(Batch)를 만듭니다.
    const batch = writeBatch(db)
    const roomRef = doc(collection(db, "rooms"), roomId)

    // 2. 실제로 값이 달라진 토큰들만 상자에 담습니다.
    meaningfulUpdates.forEach(({ id, _type, data }) => {
      const payload = { ...data, updatedAt: Date.now() }

      if (_type === "roomMarker") {
        // 마커는 방 문서의 객체 안에 병합
        batch.set(roomRef, { markers: { [id]: payload } }, { merge: true })
      } else {
        // 일반 토큰은 각자의 컬렉션에 병합
        let colName = ""
        if (_type === "roomItem") colName = "items"
        else if (_type === "roomCharacter") colName = "characters"
        else if (_type === "roomDice") colName = "dices"
        else if (_type === "roomDeck") colName = "decks"

        if (colName) {
          const tokenRef = doc(collection(db, "rooms", roomId, colName), id)
          batch.set(tokenRef, payload, { merge: true })
        }
      }
    })

    // 3. 실제 변경분이 있을 때만 단 한 번 전송합니다.
    await batch.commit()
    // console.log(`[API] 🚀 ${updates.length}개 토큰 일괄(Batch) 업데이트 완료!`)
  },

  /**
   * 토큰 생성 (스크린 패널, 마커 등)
   */
  create: async (
    type: "roomItem" | "roomMarker",
    payload: Record<string, any>
  ) => {
    const { fsTools, db, roomId, store, roomItemActions, roomActions } =
      getServices()
    const { setDoc, doc, collection } = fsTools
    const state = store.getState()
    const owner = state.app.state.uid

    const newId = generateRandomId()

    // 💡 1. 공통 템플릿 (절대 누락되면 안 되는 값들)
    let baseTemplate: any = {
      name: "",
      locked: false,
      width: 2,
      height: 2,
      z: 0,
      order: 0, // 👈 렌더링에 필수적인 정렬 값
      owner,
      createdAt: Date.now(),
      updatedAt: Date.now()
    }

    if (type === "roomItem") {
      // 1. 탈취한 모듈 안에서 정확한 함수(addRoomItem) 찾기
      let addRoomItemFn: Function | null = null

      if (roomItemActions) {
        if (typeof roomItemActions.addRoomItem === "function") {
          addRoomItemFn = roomItemActions.addRoomItem
        } else {
          // 이름이 맹글링(Mangling)된 경우를 대비해 값 탐색
          addRoomItemFn = Object.values(roomItemActions).find(
            (fn: any) =>
              typeof fn === "function" &&
              (fn.toString().includes('"update-item"') ||
                fn.toString().includes("getMaxZIndex"))
          ) as Function
        }
      }

      if (addRoomItemFn) {
        const prevIds = store.getState().entities.roomItems?.ids || []
        const endItemScope = beginProgrammaticTokenCreateScope()
        let createdId: string | undefined = undefined
        try {
          await store.dispatch(addRoomItemFn(payload))
          for (let i = 0; i < 10; i++) {
            const newIds = store.getState().entities.roomItems?.ids || []
            createdId = newIds.find((id: string) => !prevIds.includes(id))
            if (createdId) break
            await new Promise((r) => setTimeout(r, 50))
          }
          markProgrammaticTokenCreated(createdId)
        } finally {
          endItemScope()
        }

        if (createdId && payload.z !== undefined) {
          // 코코포리아 네이티브 로직이 z값을 덮어씌웠을 수 있으므로 잠시 대기 후 패치
          setTimeout(() => {
            tokens.patch(createdId as string, { z: payload.z }).catch(() => { })
          }, 0)
        }

        console.log("[API] 원본 함수를 이용해 스크린 패널(roomItem) 생성 완료!")
        return createdId
      }
    } else if (type === "roomMarker") {
      baseTemplate = {
        ...baseTemplate,
        freezed: false,
        text: "",
        imageUrl: null,
        angle: 0,
        clickAction: null
      }
    }

    // 💡 3. 기본값 위에 사용자가 입력한 payload를 덮어씌움
    const newPayload = {
      ...baseTemplate,
      ...payload
    }

    // --- 이후 Firestore 저장 로직은 기존과 동일 ---
    if (type === "roomMarker") {
      let addMarkerFn: Function | null = null

      // 1. 탈취한 모듈에서 함수 찾기 시도
      if (roomActions) {
        if (typeof roomActions.addRoomMarker === "function") {
          addMarkerFn = roomActions.addRoomMarker
        } else {
          addMarkerFn = Object.values(roomActions).find(
            (fn: any) =>
              typeof fn === "function" &&
              fn.toString().includes('"update-marker"')
          ) as Function
        }
      }

      // 2-A. 탈취 성공: 원본 Redux Thunk로 Dispatch
      if (addMarkerFn) {
        const prevMarkers = Object.keys(store.getState().entities.rooms?.entities[roomId]?.markers || {})
        const endMarkerScope = beginProgrammaticTokenCreateScope()
        let createdId: string | undefined = undefined
        try {
          await store.dispatch(addMarkerFn(payload))
          for (let i = 0; i < 10; i++) {
            const newMarkers = Object.keys(store.getState().entities.rooms?.entities[roomId]?.markers || {})
            createdId = newMarkers.find((id: string) => !prevMarkers.includes(id))
            if (createdId) break
            await new Promise((r) => setTimeout(r, 50))
          }
          markProgrammaticTokenCreated(createdId)
        } finally {
          endMarkerScope()
        }

        if (createdId && payload.z !== undefined) {
          // 확실한 적용을 위해 추가 딜레이 (불필요한 _type 필드 오염 제거)
          setTimeout(() => {
            tokens.patch(createdId as string, { z: payload.z }).catch(() => { })
          }, 0)
        }

        console.log("[API] 원본 함수를 이용해 마커 패널 생성 완료!")
        return createdId
      }
      // 2-B. 탈취 실패: 수동(Fallback)으로 직접 계산해서 Firestore에 밀어넣기
      else {
        console.log(
          "[API] 원본 마커 생성 함수 탐색 실패. Fallback(수동 생성)을 시도합니다."
        )
        const { setDoc, doc, collection } = fsTools

        // 기존 마커들을 뒤져서 가장 높은 Z-index 계산 (getMaxZIndexInMarkers 흉내)
        const rawMarkers = state.entities.rooms.entities[roomId].markers || {}
        const markersArray = Object.values(rawMarkers) as any[]
        const maxZ = markersArray.reduce((max, m) => Math.max(max, m.z || 0), 0)

        // 💡 원본 코드에서 발견한 방식 그대로 ID 생성!
        const newMarkerId = Date.now().toString(16)
        markProgrammaticTokenCreated(newMarkerId)

        const baseTemplate = {
          text: "",
          imageUrl: null,
          angle: 0,
          clickAction: null,
          locked: false,
          freezed: false,
          z: payload.z ?? maxZ,
          owner,
          createdAt: Date.now(),
          updatedAt: Date.now()
        }

        const newPayload = { ...baseTemplate, ...payload }

        const roomRef = doc(collection(db, "rooms"), roomId)
        await setDoc(
          roomRef,
          { markers: { [newMarkerId]: newPayload } },
          { merge: true }
        )

        console.log(`[API] 마커 패널(${newMarkerId}) 수동 생성 완료`)
        return newMarkerId
      }
    } else {
      let colName = ""
      if (type === "roomItem") colName = "items"
      else if (type === "roomDice") colName = "dices"
      else if (type === "roomDeck") colName = "decks"
      else throw new Error(`지원하지 않는 토큰 생성 타입: ${type}`)

      markProgrammaticTokenCreated(newId)
      const tokenRef = doc(collection(db, "rooms", roomId, colName), newId)
      await setDoc(tokenRef, newPayload)
      console.log(`[API] ${type}(${newId}) 생성 완료`)
    }

    return newId
  },

  /**
   * RoomItem 직접 생성 (addDoc/setDoc 수동 호출)
   */
  createRoomItem: async (payload: Record<string, any>) => {
    const { fsTools, db, roomId, store } = getServices()
    const { setDoc, doc, collection } = fsTools
    const state = store.getState()
    const owner = state.app.state.uid

    const newId = generateRandomId()

    const roomItems = state.entities.roomItems?.entities || {}
    const itemsArray = Object.values(roomItems) as any[]
    const maxZ = itemsArray.reduce((max, item) => Math.max(max, item.z || 0), 0)
    const maxOrder = itemsArray.reduce((max, item) => Math.max(max, item.order || 0), 0)

    const baseTemplate = {
      name: "",
      locked: false,
      width: 4,
      height: 4,
      x: -1,
      y: -1,
      z: maxZ,
      order: maxOrder + 1,
      owner,
      createdAt: Date.now(),
      updatedAt: Date.now()
    }

    const newPayload = { ...baseTemplate, ...payload }

    markProgrammaticTokenCreated(newId)
    const tokenRef = doc(collection(db, "rooms", roomId, "items"), newId)
    await setDoc(tokenRef, newPayload)
    console.log(`[API] roomItem(${newId}) 수동 생성 완료`)

    return newId
  },

  delete: async (tokenId: string) => {
    const { fsTools, db, roomId, store, roomItemActions, roomActions } =
      getServices()
    const { doc, collection, deleteDoc } = fsTools

    const target = tokens.getById(tokenId)
    if (!target) throw new Error(`토큰 '${tokenId}'를 찾을 수 없습니다.`)

    const type = target._type

    // ==========================================
    // 1. 룸 아이템(스크린 패널) 삭제 로직
    // ==========================================
    if (type === "roomItem") {
      let deleteRoomItemFn: Function | null = null

      if (roomItemActions) {
        if (typeof roomItemActions.deleteRoomItem === "function") {
          deleteRoomItemFn = roomItemActions.deleteRoomItem
        } else {
          // 난독화 대비 폴백 탐색
          deleteRoomItemFn = Object.values(roomItemActions).find(
            (fn: any) =>
              typeof fn === "function" &&
              (fn.toString().includes('"delete-item"') ||
                fn.toString().includes('"remove-item"'))
          ) as Function
        }
      }

      if (deleteRoomItemFn) {
        await store.dispatch(deleteRoomItemFn(roomId, tokenId))
        console.log(
          `[API] 원본 함수를 이용해 스크린 패널(${tokenId}) 삭제 완료!`
        )
        return
      }

      // 원본 함수를 못 찾았을 경우 최후의 수단으로 Firestore 문서 직접 삭제 (roomItem은 이게 안전합니다)
      if (!deleteDoc)
        throw new Error("deleteDoc 함수를 찾을 수 없습니다. (hijack.ts 확인)")
      // const tokenRef = doc(collection(db, "rooms", roomId, "items"), tokenId)
      // await deleteDoc(tokenRef)
      console.log(
        `[API] Firestore 직접 접근으로 스크린 패널(${tokenId}) 삭제 완료`
      )
      console.log(`[API] Firestore 삭제 실패`)
    }

    // ==========================================
    // 2. 룸 마커 삭제 로직 (가장 주의해야 할 부분)
    // ==========================================
    else if (type === "roomMarker") {
      let deleteRoomMarkerFn: Function | null = null

      if (roomActions) {
        if (typeof roomActions.deleteRoomMarker === "function") {
          deleteRoomMarkerFn = roomActions.deleteRoomMarker
        } else {
          // 난독화 대비 폴백 탐색
          deleteRoomMarkerFn = Object.values(roomActions).find(
            (fn: any) =>
              typeof fn === "function" &&
              (fn.toString().includes('"delete-marker"') ||
                fn.toString().includes('"remove-marker"'))
          ) as Function
        }
      }

      if (deleteRoomMarkerFn) {
        await store.dispatch(deleteRoomMarkerFn(roomId, tokenId))
        console.log(`[API] 원본 함수를 이용해 마커 패널(${tokenId}) 삭제 완료!`)
        return
      } else {
        // ❌ 절대 null 덮어씌우기를 하지 않습니다.
        throw new Error(
          "❗ 안전한 마커 삭제 함수(deleteRoomMarker)를 찾지 못해 마커 삭제를 중단합니다."
        )
      }
    }

    // ==========================================
    // 3. 그 외 토큰 (캐릭터, 주사위, 덱) 삭제 로직
    // ==========================================
    else {
      if (!deleteDoc)
        throw new Error("deleteDoc 함수를 찾을 수 없습니다. (hijack.ts 확인)")

      let colName = ""
      if (type === "roomCharacter") {
        console.warn(
          "캐릭터 토큰은 직접 삭제할 수 없습니다. ccfolia API를 사용하세요."
        )
        return
        // ccf.characters.delete(ccf.characters.) // ccfolia의 캐릭터 삭제 함수는 단순히 Firestore 문서를 삭제하는 게 아니라 관련된 참조들까지 싹 정리해줍니다. (예: 채팅창에서 캐릭터 이름이 사라지는 등)
      } else if (type === "roomDice") colName = "dices"
      else if (type === "roomDeck") colName = "decks"

      const tokenRef = doc(collection(db, "rooms", roomId, colName), tokenId)
      await deleteDoc(tokenRef)
      console.log(`[API] ${type}(${tokenId}) 삭제 완료`)
    }
  },

  /**
   * 스크린 패널(roomItem) <-> 마커 패널(roomMarker) 상호 전환
   * - closed === true인 스크린 패널은 전환 대상에서 제외합니다.
   * - 마커 text <-> 스크린 memo로 대응하며, x/y/z/width/height/locked/freezed/imageUrl/angle/clickAction을 보존합니다.
   */
  convertPanels: async (
    tokenIds: string[],
    targetType: "roomItem" | "roomMarker"
  ): Promise<{
    convertedCount: number
    skippedClosedCount: number
    createdIds: string[]
    targetType: "roomItem" | "roomMarker"
  }> => {
    const uniqueIds = Array.from(new Set((tokenIds || []).filter(Boolean)))
    if (uniqueIds.length === 0) {
      return { convertedCount: 0, skippedClosedCount: 0, createdIds: [], targetType }
    }

    const postPatchUpdates: Array<{ id: string; _type: string; data: Record<string, any> }> = []
    const conversions: Array<{
      oldId: string
      newId: string
      newType: "roomItem" | "roomMarker"
      label?: string
      imageUrl?: string
    }> = []
    const createdIds: string[] = []
    let skippedClosedCount = 0

    for (const oldId of uniqueIds) {
      const raw = tokens.getById(oldId)
      if (!raw) continue
      if (raw._type !== "roomItem" && raw._type !== "roomMarker") continue
      if (raw._type === targetType) continue
      if (raw.closed === true) {
        skippedClosedCount++
        continue
      }

      const clonedClickAction =
        raw.clickAction !== undefined && raw.clickAction !== null
          ? JSON.parse(JSON.stringify(raw.clickAction))
          : null

      const commonFields = {
        x: typeof raw.x === "number" ? raw.x : 0,
        y: typeof raw.y === "number" ? raw.y : 0,
        z: typeof raw.z === "number" ? raw.z : 0,
        width: typeof raw.width === "number" && raw.width > 0 ? raw.width : 2,
        height: typeof raw.height === "number" && raw.height > 0 ? raw.height : 2,
        locked: Boolean(raw.locked),
        freezed: Boolean(raw.freezed),
        angle: typeof raw.angle === "number" ? raw.angle : 0,
        imageUrl: typeof raw.imageUrl === "string" ? raw.imageUrl : null,
        clickAction: clonedClickAction
      }

      const payload =
        targetType === "roomMarker"
          ? stripUndefinedFields({
              ...commonFields,
              text: typeof raw.memo === "string" ? raw.memo : ""
            })
          : stripUndefinedFields({
              ...commonFields,
              memo: typeof raw.text === "string" ? raw.text : "",
              type: "object",
              active: true,
              closed: false,
              withoutOwner: false
            })

      const newId = await tokens.create(targetType, payload)
      if (!newId) continue

      createdIds.push(newId)
      postPatchUpdates.push({
        id: newId,
        _type: targetType,
        data: payload
      })

      const nextLabel =
        targetType === "roomMarker"
          ? String(payload.text || "").trim()
          : String(payload.memo || "").trim()
      conversions.push({
        oldId,
        newId,
        newType: targetType,
        label: nextLabel,
        imageUrl: typeof payload.imageUrl === "string" ? payload.imageUrl : undefined
      })
    }

    if (conversions.length === 0) {
      return { convertedCount: 0, skippedClosedCount, createdIds: [], targetType }
    }

    // 코코포리아 내장 addRoomItem/addRoomMarker가 덮어쓴 속성(angle, locked, freezed, clickAction, z 등)을 최종 보정
    await new Promise((r) => setTimeout(r, 30))
    if (postPatchUpdates.length > 0) {
      await tokens.patchBulk(postPatchUpdates)
    }

    // 기존 토큰 삭제 전에 구조체 참조를 새 토큰 ID/타입으로 이관하여 자동 삭제 방지
    try {
      await structs.migrateConvertedTokens(conversions)
    } catch (err) {
      console.warn("[API] 패널 전환 구조체 참조 이관 실패:", err)
    }

    // 새 토큰이 정상 생성된 항목에 한해서만 기존 토큰 삭제
    for (const conv of conversions) {
      try {
        await tokens.delete(conv.oldId)
      } catch (err) {
        console.warn(`[API] 패널 전환 후 기존 토큰(${conv.oldId}) 삭제 실패:`, err)
      }
    }

    tokens.setSelectedObjects([])

    return {
      convertedCount: conversions.length,
      skippedClosedCount,
      createdIds,
      targetType
    }
  },

  /**
   * 마우스 호버링 토큰 인스펙터 (토글)
   */
  toggleInspector: () => {
    if ((window as any).__CCFOLIA_TOKEN_INSPECTOR_ACTIVE) {
      // 끄기
      document.removeEventListener("mousemove", tokenHoverHandler)
      document.removeEventListener("click", tokenClickHandler)
        ; (window as any).__CCFOLIA_TOKEN_INSPECTOR_ACTIVE = false
      console.log("%c[API] 🕵️‍♂️ 토큰 인스펙터 OFF", "color: gray")
    } else {
      // 켜기
      document.addEventListener("mousemove", tokenHoverHandler)
      document.addEventListener("click", tokenClickHandler)
        ; (window as any).__CCFOLIA_TOKEN_INSPECTOR_ACTIVE = true
      console.log(
        "%c[API] 🕵️‍♂️ 토큰 인스펙터 ON - 캐릭터/다이스/덱/아이템 위에 마우스를 올리세요.",
        "color: #006400"
      )
    }
  }
}
const tokenHoverHandler = (e: MouseEvent) => {
  const target = e.target as HTMLElement
  const itemId = findItemIdFromDom(target)

  if (itemId && itemId !== lastHoveredTokenId) {
    lastHoveredTokenId = itemId
    const token = tokens.getById(itemId)

    if (token) {
      console.log(
        `%c[Found Token] ${token.name || "No Name"} (${itemId})`,
        "color: #006400",
        token
      )

      // 시각적 피드백
      target.style.outline = "2px solid #00ff0d"
      setTimeout(() => (target.style.outline = ""), 500)
    }
  }
}

const tokenClickHandler = (e: MouseEvent) => {
  // 클릭 시 해당 토큰 정보 고정 출력 (Deep copy)
  const target = e.target as HTMLElement
  const itemId = findItemIdFromDom(target)
  if (itemId) {
    const token = tokens.getById(itemId)
    if (token) {
      console.log(
        `%c[Clicked Token] ${itemId}`,
        "color: #005c8e; font-weight:bold;",
        JSON.parse(JSON.stringify(token))
      )
    }
  }
}
