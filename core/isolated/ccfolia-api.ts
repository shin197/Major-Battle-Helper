import type {
  BoardStructStoreData,
  BoardStructTemplate,
  BoardToken,
  CcfoliaCharacter,
  CcfTokenBundle,
  ContainerArrangeResult,
  ContainerLayoutConfig,
  ContainerPlacementResult,
  HoveredTokenHit,
  InfiniteBagExtConfig,
  InfiniteBagMode,
  InfiniteBagOutputType,
  ResolvedBoardStruct,
  SpawnCloneBundleResult,
  SpawnStructFromTemplateOptions,
  SpawnStructFromTemplateResult,
  TagQueryOptions,
  TokenOwnerObjectHit,
  TokenTagUpdateOp
} from "../../utils/types"

function uuid() {
  return `${Date.now()}_${Math.random().toString(36).slice(2)}`
}

// 공용 RPC 호출기
function ccfoliaRPC<T = any>(method: string, ...args: any[]): Promise<T> {
  const id = uuid()

  // 🚨 [추가] 발신 로그
  // console.log(`%c[RPC 📤] ${method} 호출 시도`, "color: #3b82f6", args)

  return new Promise<T>((resolve, reject) => {
    const timeoutMs =
      method === "app.openImagePicker"
        ? null
        : method === "messages.getExportData" ||
            method === "structs.spawnStructFromTemplate" ||
            method === "structs.deleteStructWithMode" ||
            method === "structs.saveStore" ||
            method === "structs.attachOverlayToTarget" ||
            method === "structs.setFloatingText" ||
            method === "structs.spawnCloneBundle" ||
            method === "structs.createInfiniteBagDeck"
          ? 30000
          : 5000

    const timer =
      timeoutMs !== null
        ? setTimeout(() => {
            window.removeEventListener("message", onMsg)
            reject(new Error(`ccfolia RPC timeout on method: ${method}`))
          }, timeoutMs)
        : null

    const onMsg = (ev: MessageEvent) => {
      if (ev.source !== window) return
      const data = ev.data
      if (!data || data.type !== "ccfolia:result" || data.id !== id) return

      if (timer !== null) clearTimeout(timer)
      window.removeEventListener("message", onMsg)
      if (data.ok) resolve(data.value as T)
      else reject(new Error(data.error))
    }

    window.addEventListener("message", onMsg)
    window.postMessage({ id, type: "ccfolia:call", method, args }, "*")
  })
}

/**
 * 다른 Content Scripts 에서 자유롭게 가져다 쓸 수 있는
 * 강력하게 타이핑된 API 래퍼입니다.
 */
export const ccf = {
  getReduxState: () => ccfoliaRPC<any>("getReduxState"),
  // ccf.characters
  characters: {
    getCharacters: (filterType: "all" | "active" | "mine" | "status" = "all") =>
      ccfoliaRPC<CcfoliaCharacter[]>("characters.getCharacters", filterType),
    getByName: (namePart: string) =>
      ccfoliaRPC<CcfoliaCharacter | undefined>(
        "characters.getByName",
        namePart
      ),
    getById: (charId: string) =>
      ccfoliaRPC<CcfoliaCharacter | undefined>("characters.getById", charId),
    setStatus: (namePart: string, labelPart: string, valueDiff: number) =>
      ccfoliaRPC<void>("characters.setStatus", namePart, labelPart, valueDiff),
    setParam: (namePart: string, labelPart: string, newValue: string) =>
      ccfoliaRPC<void>("characters.setParam", namePart, labelPart, newValue),
    toggleProp: (namePart: string, prop: "active" | "invisible" | "secret") =>
      ccfoliaRPC<void>("characters.toggleProp", namePart, prop),
    setCommands: (namePart: string, newCommands: string) =>
      ccfoliaRPC<void>("characters.setCommands", namePart, newCommands),
    setFace: (namePart: string, face: string) =>
      ccfoliaRPC<void>("characters.setFace", namePart, face),
    patch: (
      namePart: string,
      updates: {
        status?: Record<string, number>
        params?: Record<string, string>
      }
    ) => ccfoliaRPC<void>("characters.patch", namePart, updates),
    delete: (charId: string) => ccfoliaRPC<void>("characters.delete", charId),
    create: (data?: any, sourceName?: string) => ccfoliaRPC<string>("characters.create", data, sourceName),
    update: (charId: string, payload: any) => ccfoliaRPC<void>("characters.update", charId, payload)
  },
  getCharacters: (filterType: "all" | "active" | "mine" | "status" = "all") =>
    ccfoliaRPC<CcfoliaCharacter[]>("characters.getCharacters", filterType),

  getCharacterByName: (namePart: string) =>
    ccfoliaRPC<CcfoliaCharacter | undefined>("characters.getByName", namePart),

  getCharacterById: (charId: string) =>
    ccfoliaRPC<CcfoliaCharacter | undefined>("characters.getById", charId),

  setCharacterStatus: (
    namePart: string,
    labelPart: string,
    valueDiff: number
  ) => ccfoliaRPC<void>("characters.setStatus", namePart, labelPart, valueDiff),

  setCharacterParam: (namePart: string, labelPart: string, newValue: string) =>
    ccfoliaRPC<void>("characters.setParam", namePart, labelPart, newValue),

  toggleCharacterProp: (
    namePart: string,
    prop: "active" | "invisible" | "secret" | "hideStatus"
  ) => ccfoliaRPC<void>("characters.toggleProp", namePart, prop),

  toggleCharacterPropById: (
    id: string,
    prop: "active" | "invisible" | "secret" | "hideStatus"
  ) => ccfoliaRPC<void>("characters.togglePropById", id, prop),

  setCharacterCommands: async (namePart: string, newCommands: string) =>
    ccfoliaRPC<void>("characters.setCommands", namePart, newCommands),

  setCharacterFace: async (namePart: string, face: string) =>
    ccfoliaRPC<void>("characters.setFace", namePart, face),

  patchCharacter: async (
    namePart: string,
    updates: {
      initiative?: number
      status?: Record<string, number>
      params?: Record<string, string>
    }
  ) => ccfoliaRPC<void>("characters.patch", namePart, updates),

  createCharacrer: async (data?: any) =>
    ccfoliaRPC<void>("characters.create", data),

  updateCharacter: async (id: string, payload: any) =>
    ccfoliaRPC<void>("characters.update", id, payload),

  deleteCharacter: async (id: string) =>
    ccfoliaRPC<void>("characters.delete", id),

  // ccf.tokens

  tokens: {
    // 중첩된 객체도 문자열 "items.getAll" 형태로 호출
    getAll: () => ccfoliaRPC<any[]>("tokens.getAll"),
    getById: (itemId: string) => ccfoliaRPC<any>("tokens.getById", itemId),
    patch: (tokenId: string, updates: Record<string, any>) =>
      ccfoliaRPC<void>("tokens.patch", tokenId, updates),
    patchBulk: (
      updates: Array<{ id: string; _type: string; data: Record<string, any> }>
    ) => ccfoliaRPC("tokens.patchBulk", updates),
    create: (type: string, payload: any) =>
      ccfoliaRPC<string>("tokens.create", type, payload),
    createRoomItem: (payload: any) => ccfoliaRPC<string>("tokens.createRoomItem", payload),
    delete: (tokenId: string) => ccfoliaRPC<void>("tokens.delete", tokenId),
    convertPanels: (tokenIds: string[], targetType: "roomItem" | "roomMarker") =>
      ccfoliaRPC<{
        convertedCount: number
        skippedClosedCount: number
        createdIds: string[]
        targetType: "roomItem" | "roomMarker"
      }>("tokens.convertPanels", tokenIds, targetType),
    toggleInspector: () => ccfoliaRPC<void>("tokens.toggleInspector"),
    setSelectedObjects: (
      objects: Array<{ selectType: string; id: string }>,
      skipBulkSync?: boolean
    ) => ccfoliaRPC<void>("tokens.setSelectedObjects", objects, skipBulkSync)
  },
  getAllTokens: () => ccfoliaRPC<any[]>("tokens.getAll"),
  setSelectedObjects: (
    objects: Array<{ selectType: string; id: string }>,
    skipBulkSync?: boolean
  ) => ccfoliaRPC<void>("tokens.setSelectedObjects", objects, skipBulkSync),
  deleteSelectedObjectsWithUndo: () => ccfoliaRPC<boolean>("tokens.deleteSelectedObjectsWithUndo"),
  patchToken: (tokenId: string, updates: Record<string, any>) =>
    ccfoliaRPC<void>("tokens.patch", tokenId, updates),
  patchBulkTokens: (
    updates: Array<{ id: string; _type: string; data: Record<string, any> }>
  ) => ccfoliaRPC("tokens.patchBulk", updates),
  getTokenById: (itemId: string) => ccfoliaRPC<any>("tokens.getById", itemId),
  createToken: (type: string, payload: any) =>
    ccfoliaRPC<string>("tokens.create", type, payload),
  deleteToken: (tokenId: string) => ccfoliaRPC<void>("tokens.delete", tokenId),

  menus: {
    getOpenMenuInfo: () => ccfoliaRPC<any>("menus.getOpenMenuInfo")
  },
  getOpenMenuInfo: () => ccfoliaRPC<any>("menus.getOpenMenuInfo"),

  decks: {
    create: (
      deckPayload: Record<string, any>,
      items: Array<any>,
      customItemsMap?: Record<string, { imageUrl: string; memo: string }>
    ) => ccfoliaRPC<string>("decks.create", deckPayload, items, customItemsMap),
    getById: (deckId: string) => ccfoliaRPC<any>("decks.getById", deckId),
    update: (deckId: string, updates: Record<string, any>) =>
      ccfoliaRPC<void>("decks.update", deckId, updates),
    extractCard: (deckId: string, itemId: string, isClosed: boolean) =>
      ccfoliaRPC<string>("decks.extractCard", deckId, itemId, isClosed)
  },

  // ccf.app
  app: {
    openImagePicker: () => ccfoliaRPC<string | null>("app.openImagePicker"),
    stateMutate: (updates: Record<string, any>) => ccfoliaRPC<void>("app.stateMutate", updates)
  },

  // ccf.messages
  messages: {
    getAll: () => ccfoliaRPC<any[]>("messages.getAll"),
    getExportData: () => ccfoliaRPC<{ roomId: string; roomName: string; messages: any[] }>("messages.getExportData"),
    getRecentMessages: (limit: number) => ccfoliaRPC<any[]>("messages.getRecentMessages", limit),
    delete: (messageId: string) => ccfoliaRPC<void>("messages.delete", messageId),
    edit: (messageId: string, newText: string) => ccfoliaRPC<void>("messages.edit", messageId, newText),
    clearForDelete: (messageId: string) => ccfoliaRPC<void>("messages.clearForDelete", messageId),
    sendSystemMessage: (text: string, channel?: { channel: string; channelName: string }) =>
      ccfoliaRPC<string | false>("messages.sendSystemMessage", text, channel),
    sendMessageAsChar: (text: string, charName: string, iconUrl?: string, color?: string) =>
      ccfoliaRPC<void>("messages.sendMessageAsChar", text, charName, iconUrl, color),
    sendDiceAsChar: (notation: string, label: string, charName: string) =>
      ccfoliaRPC<void>("messages.sendDiceAsChar", notation, label, charName)
  },

  // ccf.members
  members: {
    getAll: () => ccfoliaRPC<any[]>("members.getAll"),
    getById: (id: string) => ccfoliaRPC<any>("members.getById", id),
    getByDisplayName: (displayName: string) => ccfoliaRPC<any>("members.getByDisplayName", displayName),
    getByRole: (minRole: "owner" | "subowner" | "player" | "audience" | "denied") =>
      ccfoliaRPC<any[]>("members.getByRole", minRole)
  },

  // ccf.diceTokens
  diceTokens: {
    getAll: () => ccfoliaRPC<any[]>("diceTokens.getAll"),
    create: (data: any) => ccfoliaRPC<void>("diceTokens.create", data),
    delete: (diceId: string) => ccfoliaRPC<void>("diceTokens.delete", diceId),
    update: (diceId: string, item: any) => ccfoliaRPC<void>("diceTokens.update", diceId, item),
    updateAnnounce: (diceId: string, item: any) => ccfoliaRPC<void>("diceTokens.updateAnnounce", diceId, item),
    roll: (diceId: string) => ccfoliaRPC<void>("diceTokens.roll", diceId),
    rollSilent: (diceId: string) => ccfoliaRPC<void>("diceTokens.rollSilent", diceId),
    rollSilentWithOptions: (diceId: string, options: { faces: number, closed: boolean }) => ccfoliaRPC<void>("diceTokens.rollSilentWithOptions", diceId, options)
  },

  // ccf.room
  room: {
    updateRoom: (payload: Record<string, any>) => ccfoliaRPC<void>("room.updateRoom", payload),
    getAllVariables: () => ccfoliaRPC<Array<{ label: string; value: string }>>("room.getAllVariables"),
    getVariableByLabel: (label: string) => ccfoliaRPC<{ label: string; value: string } | undefined>("room.getVariableByLabel", label),
    setVariable: (label: string, value: string) => ccfoliaRPC<void>("room.setVariable", label, value),
    deleteVariable: (label: string) => ccfoliaRPC<void>("room.deleteVariable", label)
  },

  // ccf.ai
  ai: {
    getContext: (
      systemPrompt: string,
      options?: { isGm?: boolean; characterNameOverride?: string }
    ) =>
      ccfoliaRPC<{ finalSystemPrompt: string; activeCharacterName: string }>(
        "ai.getContext",
        systemPrompt,
        options
      )
  },

  // ccf.notes
  notes: {
    getAll: () => ccfoliaRPC<any[]>("notes.getAllNotes"),
    getById: (noteId: string) => ccfoliaRPC<any>("notes.getById", noteId),
    getByName: (name: string) => ccfoliaRPC<any>("notes.getByName", name),
    search: (keyword: string) => ccfoliaRPC<any[]>("notes.search", keyword),
    searchTitle: (keyword: string) => ccfoliaRPC<any[]>("notes.searchTitle", keyword),
    addRoomNote: () => ccfoliaRPC<void>("notes.addRoomNote"),
    updateRoomNote: (noteId: string, item: Record<string, any>) => ccfoliaRPC<void>("notes.updateRoomNote", noteId, item),
    deleteRoomNote: (noteId: string) => ccfoliaRPC<void>("notes.deleteRoomNote", noteId),
    upsert: (name: string, text: string, options?: { secret?: boolean }) =>
      ccfoliaRPC<string | null>("notes.upsertRoomNote", name, text, options)
  },

  // ccf.topSecret
  topSecret: {
    peek: (messageId: string) =>
      ccfoliaRPC<{
        ok: boolean
        charName?: string
        command?: string
        roll?: any
        error?: string
      }>("topSecret.peek", messageId),
    reveal: (messageId: string) =>
      ccfoliaRPC<{
        ok: boolean
        charName?: string
        command?: string
        roll?: any
        error?: string
      }>("topSecret.reveal", messageId)
  },

  // ccf.structs
  structs: {
    getNormalizedTokens: (includeHidden?: boolean) => ccfoliaRPC<BoardToken[]>("structs.getNormalizedTokens", includeHidden),
    loadStore: () => ccfoliaRPC<BoardStructStoreData>("structs.loadStore"),
    saveStore: (data: BoardStructStoreData) => ccfoliaRPC<boolean>("structs.saveStore", data),
    resolveAll: (overrideData?: BoardStructStoreData) =>
      ccfoliaRPC<ResolvedBoardStruct[]>("structs.resolveAll", overrideData),
    resolveStruct: (structId: string) =>
      ccfoliaRPC<ResolvedBoardStruct | null>("structs.resolveStruct", structId),
    getStructOwnedTokenIds: (structId: string, overrideData?: BoardStructStoreData) =>
      ccfoliaRPC<string[]>("structs.getStructOwnedTokenIds", structId, overrideData),
    findTokensByTags: (
      query: TagQueryOptions,
      options?: { includeHidden?: boolean; requireAnyTag?: boolean }
    ) => ccfoliaRPC<BoardToken[]>("structs.findTokensByTags", query, options),
    findStructsByTags: (
      query: TagQueryOptions,
      options?: { requireAnyTag?: boolean }
    ) => ccfoliaRPC<ResolvedBoardStruct[]>("structs.findStructsByTags", query, options),
    updateTokensTags: (ops: TokenTagUpdateOp[]) =>
      ccfoliaRPC<{ updatedCount: number }>("structs.updateTokensTags", ops),
    syncStructTagsToTokens: (
      structId: string,
      options: {
        tagsToAdd?: string[]
        tagsToRemove?: string[]
        targetTokenIds?: string[]
      }
    ) => ccfoliaRPC<{ updatedCount: number }>("structs.syncStructTagsToTokens", structId, options),
    placeInContainer: (
      structId: string,
      fieldKey: string,
      tokenId: string,
      options?: { itemIndex?: number; layoutOverride?: ContainerLayoutConfig }
    ) =>
      ccfoliaRPC<ContainerPlacementResult>(
        "structs.placeInContainer",
        structId,
        fieldKey,
        tokenId,
        options
      ),
    arrangeContainer: (
      structId: string,
      fieldKey: string,
      options?: { itemIndex?: number; layoutOverride?: ContainerLayoutConfig }
    ) =>
      ccfoliaRPC<ContainerArrangeResult>(
        "structs.arrangeContainer",
        structId,
        fieldKey,
        options
      ),
    saveStructAsTemplate: (structId: string, templateName?: string) =>
      ccfoliaRPC<BoardStructTemplate>(
        "structs.saveStructAsTemplate",
        structId,
        templateName
      ),
    spawnStructFromTemplate: (
      templateId: string,
      options: SpawnStructFromTemplateOptions
    ) =>
      ccfoliaRPC<SpawnStructFromTemplateResult>(
        "structs.spawnStructFromTemplate",
        templateId,
        options
      ),
    findOwnerObjectsOfToken: (tokenId: string) =>
      ccfoliaRPC<TokenOwnerObjectHit[]>("structs.findOwnerObjectsOfToken", tokenId),
    deleteStructWithMode: (
      structId: string,
      mode?: "unlink_only" | "delete_tokens"
    ) =>
      ccfoliaRPC<{ deletedStructIds: string[]; deletedTokenCount: number }>(
        "structs.deleteStructWithMode",
        structId,
        mode
      ),
    attachOverlayToTarget: (
      overlayStructId: string,
      targetTokenId: string | null
    ) =>
      ccfoliaRPC<{ attached: boolean; targetId: string | null; reason?: string }>(
        "structs.attachOverlayToTarget",
        overlayStructId,
        targetTokenId
      ),
    applyOverlayOffset: (
      overlayStructId: string,
      offsetX: number,
      offsetY: number
    ) =>
      ccfoliaRPC<{ moved: boolean }>(
        "structs.applyOverlayOffset",
        overlayStructId,
        offsetX,
        offsetY
      ),
    setFloatingText: (
      structId: string,
      text: string | null
    ) =>
      ccfoliaRPC<{ ok: boolean; ownerName: string | null; reason?: string }>(
        "structs.setFloatingText",
        structId,
        text
      ),
    prepareCloneBundle: (seedTokenIds: string[]) =>
      ccfoliaRPC<CcfTokenBundle>("structs.prepareCloneBundle", seedTokenIds),
    spawnCloneBundle: (bundle: CcfTokenBundle, origin: { x: number; y: number }) =>
      ccfoliaRPC<SpawnCloneBundleResult>("structs.spawnCloneBundle", bundle, origin),
    createInfiniteBagDeck: (params: {
      sourceTokenId?: string
      spawnNew?: {
        x: number
        y: number
        width: number
        height: number
        imageUrl: string
        memo?: string
        coverImageUrl?: string | null
      }
      mode?: InfiniteBagMode
      outputType?: InfiniteBagOutputType
      extraTemplates?: Array<{ imageUrl: string; memo?: string }>
    }) =>
      ccfoliaRPC<{
        deckId: string
        width: number
        height: number
        imageUrl: string
        coverImageUrl: string | null
        label: string
        extConfig: InfiniteBagExtConfig
      }>("structs.createInfiniteBagDeck", params),
    reconcileInfiniteBag: (structId: string, overrideExtConfig?: Record<string, any>) =>
      ccfoliaRPC<{ updated: boolean; cardCount: number }>(
        "structs.reconcileInfiniteBag",
        structId,
        overrideExtConfig
      ),
    getTokenAtPoint: (clientX: number, clientY: number) =>
      ccfoliaRPC<HoveredTokenHit | null>("structs.getTokenAtPoint", clientX, clientY)
  }
}
