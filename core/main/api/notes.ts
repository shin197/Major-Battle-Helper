import { getServices } from "../hijack"

export const notes = {
  addRoomNote: async () => {
    const { store, noteActions, roomId } = getServices()
    if (!noteActions || typeof noteActions.addRoomNote !== "function") {
      console.warn("[BattleHelper] addRoomNote action not found.")
      return
    }

    const state = store.getState()
    const uid = state.app?.state?.uid || state.app?.user?.uid || ""

    await store.dispatch(noteActions.addRoomNote(roomId, uid))
  },

  updateRoomNote: async (noteId: string, item: Record<string, any>) => {
    const { store, noteActions, fsTools, db, roomId } = getServices()
    const existing = store.getState().entities?.roomNotes?.entities?.[noteId]
    if (existing) {
      const allUnchanged = Object.entries(item).every(
        ([k, v]) => v === undefined || existing[k] === v
      )
      if (allUnchanged) return
    }

    if (fsTools?.setDoc && fsTools?.doc && fsTools?.collection && db && roomId) {
      try {
        const noteRef = fsTools.doc(fsTools.collection(db, "rooms", roomId, "notes"), noteId)
        await fsTools.setDoc(noteRef, { ...item, updatedAt: Date.now() }, { merge: true })
        return
      } catch (err) {
        console.warn("[BattleHelper] updateRoomNote setDoc 실패, noteActions 폴백 시도:", err)
      }
    }

    if (!noteActions || typeof noteActions.updateRoomNote !== "function") {
      console.warn("[BattleHelper] updateRoomNote action not found.")
      return
    }

    await store.dispatch(noteActions.updateRoomNote(roomId, noteId, item))
  },

  deleteRoomNote: async (noteId: string) => {
    const { store, noteActions, roomId } = getServices()
    if (!noteActions || typeof noteActions.deleteRoomNote !== "function") {
      console.warn("[BattleHelper] deleteRoomNote action not found.")
      return
    }

    await store.dispatch(noteActions.deleteRoomNote(roomId, noteId))
  },

  getAllNotes: () => {
    const { store, roomId } = getServices()
    const state = store.getState()
    const notesDict = state.entities?.roomNotes?.entities || {}
    return Object.values(notesDict)
  },

  getById: (noteId: string) => {
    const { store } = getServices()
    const state = store.getState()
    return state.entities?.roomNotes?.entities?.[noteId]
  },

  getByName: (name: string) => {
    const notesArray = notes.getAllNotes() as any[]
    return notesArray.find(note => note.name === name)
  },

  search: (keyword: string) => {
    const notesArray = notes.getAllNotes() as any[]
    const lowerKeyword = keyword.toLowerCase()
    return notesArray.filter(note =>
      (note.name && note.name.toLowerCase().includes(lowerKeyword)) ||
      (note.text && note.text.toLowerCase().includes(lowerKeyword))
    )
  },

  searchTitle: (keyword: string) => {
    const notesArray = notes.getAllNotes() as any[]
    const lowerKeyword = keyword.toLowerCase()
    return notesArray.filter(note =>
      (note.name && note.name.toLowerCase().includes(lowerKeyword))
    )
  },

  upsertRoomNote: async (
    name: string,
    text: string,
    options?: { secret?: boolean }
  ): Promise<string | null> => {
    const { store, fsTools, db, roomId } = getServices()
    if (!roomId) throw new Error("방에 접속해 있지 않습니다.")

    const trimmedName = name.trim()
    const notesDict = store.getState().entities?.roomNotes?.entities || {}
    let existingId: string | null = null
    for (const [id, note] of Object.entries<any>(notesDict)) {
      if (!note) continue
      if (String(note.name || "").trim() === trimmedName) {
        existingId = note._id || note.id || id
        break
      }
    }

    const updatePayload: Record<string, any> = {
      name: trimmedName,
      text
    }
    if (typeof options?.secret === "boolean") {
      updatePayload.secret = options.secret
    }

    if (existingId) {
      await notes.updateRoomNote(existingId, updatePayload)
      return existingId
    }

    const beforeIds = new Set(Object.keys(notesDict))
    await notes.addRoomNote()

    let createdNoteId: string | null = null
    for (let attempt = 0; attempt < 20; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      const currentDict = store.getState().entities?.roomNotes?.entities || {}
      for (const [id, note] of Object.entries<any>(currentDict)) {
        if (!beforeIds.has(id)) {
          createdNoteId = note?._id || note?.id || id
          break
        }
      }
      if (createdNoteId) break
    }

    if (createdNoteId) {
      await notes.updateRoomNote(createdNoteId, updatePayload)
      return createdNoteId
    }

    if (fsTools?.addDoc && fsTools?.collection && db) {
      const state = store.getState()
      const uid = state.app?.state?.uid || state.app?.user?.uid || ""
      const now = Date.now()
      const docRef = await fsTools.addDoc(fsTools.collection(db, "rooms", roomId, "notes"), {
        name: trimmedName,
        text,
        secret: options?.secret ?? true,
        owner: uid,
        createdAt: now,
        updatedAt: now
      })
      return docRef?.id || null
    }

    throw new Error(`시나리오 텍스트(${trimmedName}) 노트를 생성하지 못했습니다.`)
  }
}
