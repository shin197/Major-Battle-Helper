import type { CcfoliaCharacter } from "~utils/types"

export interface VarExpandContext {
  character: CcfoliaCharacter | null
  rawText: string
}

export interface VarExpanderHook {
  id: string
  /** 실행 우선순위 (낮을수록 먼저 실행, 기본값 100) */
  order?: number
  expand: (text: string, ctx: VarExpandContext) => string
}

export interface ChatCommandContext {
  character: CcfoliaCharacter | null
  commandLine: string
  rawInput: string
}

export interface ChatCommandHook {
  id: string
  pattern: RegExp
  /** 실행 우선순위 (낮을수록 먼저 실행, 기본값 100) */
  order?: number
  /** false를 반환하면 명령을 소비하지 않고 다음 훅/기본 처리로 넘깁니다. */
  handler: (
    ctx: ChatCommandContext
  ) => Promise<boolean | void> | boolean | void
}

export interface UndoParticipantHook<T = unknown> {
  id: string
  /** beginCommandRecord() 시점에 외부 상태를 동기 스냅샷으로 캡처합니다. */
  capture: (commandLine: string) => T | undefined
  /** commitCommandRecord() 시점에 캐릭터/메시지 외 변경 사항이 있었는지 판별합니다. */
  hasChanged?: (beforeSnapshot: T) => boolean
  /** handleUndoCommand() 시점에 캡처된 스냅샷으로 복원합니다. */
  restore: (snapshot: T, commandLine: string) => Promise<void> | void
}

export interface AiContextInput {
  isGm: boolean
  activeCharacterName: string
  roomId: string
}

export interface AiContextProviderHook {
  id: string
  /** 실행 우선순위 (낮을수록 먼저 실행, 기본값 100) */
  order?: number
  provide: (
    input: AiContextInput
  ) => Promise<string | null | undefined> | string | null | undefined
}

interface PluginHookRegistry {
  varExpanders: VarExpanderHook[]
  chatCommands: ChatCommandHook[]
  undoParticipants: UndoParticipantHook<any>[]
  aiContextProviders: AiContextProviderHook[]
}

/**
 * 동일한 World 내 서로 다른 content script 번들(예: contents/isolated.ts 와
 * major-battle/contents/isolated.ts)이 하나의 훅 레지스트리를 공유하도록
 * globalThis 심볼에 레지스트리를 저장합니다.
 */
const HOOK_REGISTRY_KEY = Symbol.for("mbh.pluginHooks.v1")

function getRegistry(): PluginHookRegistry {
  const g = globalThis as Record<symbol, PluginHookRegistry | undefined>
  if (!g[HOOK_REGISTRY_KEY]) {
    g[HOOK_REGISTRY_KEY] = {
      varExpanders: [],
      chatCommands: [],
      undoParticipants: [],
      aiContextProviders: []
    }
  }
  return g[HOOK_REGISTRY_KEY]!
}

function upsertHook<T extends { id: string; order?: number }>(
  list: T[],
  hook: T
): void {
  const idx = list.findIndex((item) => item.id === hook.id)
  if (idx >= 0) {
    list[idx] = hook
  } else {
    list.push(hook)
  }
  list.sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
}

export function registerVarExpander(hook: VarExpanderHook): void {
  upsertHook(getRegistry().varExpanders, hook)
}

export function registerChatCommand(hook: ChatCommandHook): void {
  upsertHook(getRegistry().chatCommands, hook)
}

export function registerUndoParticipant<T = unknown>(
  hook: UndoParticipantHook<T>
): void {
  const list = getRegistry().undoParticipants
  const idx = list.findIndex((item) => item.id === hook.id)
  if (idx >= 0) {
    list[idx] = hook
  } else {
    list.push(hook)
  }
}

export function registerAiContextProvider(hook: AiContextProviderHook): void {
  upsertHook(getRegistry().aiContextProviders, hook)
}

export function getVarExpanders(): readonly VarExpanderHook[] {
  return getRegistry().varExpanders
}

export function getChatCommands(): readonly ChatCommandHook[] {
  return getRegistry().chatCommands
}

export function getUndoParticipants(): readonly UndoParticipantHook<any>[] {
  return getRegistry().undoParticipants
}

export function getAiContextProviders(): readonly AiContextProviderHook[] {
  return getRegistry().aiContextProviders
}
