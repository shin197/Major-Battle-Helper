import {
  evaluateSubscriberCondition,
  resolveDialExtConfig,
  resolveRecorderExtConfig,
  resolveSubscriberExtConfig
} from "~utils/extension-objects"
import { addTagsToText, extractTagsFromText } from "~utils/tag-utils"
import type {
  BoardTokenType,
  MutableVarTarget,
  SubscriberPatch,
  SubscriberVarTarget
} from "~utils/types"

import { characters } from "./api/characters"
import { room } from "./api/room"

const POS_EPSILON = 0.001

export interface SyncTokenSnapView {
  id: string
  type: BoardTokenType
  angle: number
  active: boolean
  owner: string | null
  ownerName: string | null
  imageUrl: string
  color: string
  memo?: string
  text?: string
}

export interface ParsedMutationValue {
  kind: "number" | "string"
  numValue: number | null
  strValue: string
}

function clampNumber(val: number, min?: number, max?: number): number {
  let out = val
  if (typeof min === "number" && Number.isFinite(min) && out < min) out = min
  if (typeof max === "number" && Number.isFinite(max) && out > max) out = max
  return Math.round(out * 10000) / 10000
}

type VariableSourceReader = (
  state: any,
  roomId: string,
  target: SubscriberVarTarget | MutableVarTarget,
  snaps?: Map<string, SyncTokenSnapView>
) => string | number | null

// 추후 확장 오브젝트 속성(예: 데크 매수, 트레이 적재 수 등) 관측 소스를 쉽게 추가할 수 있는 리더 레지스트리
const VARIABLE_SOURCE_READERS: Record<string, VariableSourceReader> = {
  room_variable: (state, roomId, target) => {
    if (!target.label) return null
    const vars: Array<{ label: string; value: string }> =
      state?.entities?.rooms?.entities?.[roomId]?.variables || []
    const hit = vars.find((v) => v && v.label === target.label)
    return hit ? hit.value : null
  },

  character_status: (state, _roomId, target) => {
    if (!target.characterId || !target.label) return null
    const ch = state?.entities?.roomCharacters?.entities?.[target.characterId]
    if (!ch || !Array.isArray(ch.status)) return null
    const hit = ch.status.find((s: any) => s && s.label === target.label)
    if (!hit) return null
    return target.statusField === "max" ? hit.max : hit.value
  },

  character_param: (state, _roomId, target) => {
    if (!target.characterId || !target.label) return null
    const ch = state?.entities?.roomCharacters?.entities?.[target.characterId]
    if (!ch || !Array.isArray(ch.params)) return null
    const hit = ch.params.find((p: any) => p && p.label === target.label)
    return hit ? hit.value : null
  },

  token_field: (_state, _roomId, target, snaps) => {
    const subTarget = target as SubscriberVarTarget
    if (!subTarget.tokenId || !snaps) return null
    const snap = snaps.get(subTarget.tokenId)
    if (!snap) return null
    // 코코포리아 UI상 마커의 '메모'는 내부 필드 text, 스크린/캐릭터의 '메모'는 memo
    if (snap.type === "roomMarker") return snap.text ?? ""
    if (snap.type === "roomCharacter") return snap.memo ?? ""
    return subTarget.tokenField === "ownerName" ? snap.ownerName ?? "" : snap.memo ?? ""
  }
}

export function readVariableValueFromState(
  state: any,
  roomId: string,
  target: SubscriberVarTarget | MutableVarTarget | undefined,
  snaps?: Map<string, SyncTokenSnapView>
): string | number | null {
  if (!target) return null
  const reader = VARIABLE_SOURCE_READERS[target.source]
  return reader ? reader(state, roomId, target, snaps) : null
}

export function computeRecorderNextValue(
  currentRaw: string | number | null,
  rawInputText: string,
  extConfig?: Record<string, any>
): ParsedMutationValue | null {
  const cfg = resolveRecorderExtConfig(extConfig)
  const trimmed = (rawInputText || "").trim()
  if (!trimmed) return null

  const compactSignMatch = /^([+-])\s*(\d+(?:\.\d+)?)$/.exec(trimmed)
  const isDeltaInput = !!compactSignMatch

  if (cfg.writeMode === "delta" || (cfg.writeMode === "auto" && isDeltaInput)) {
    const deltaNum = compactSignMatch
      ? Number(`${compactSignMatch[1]}${compactSignMatch[2]}`)
      : Number(trimmed)
    if (!Number.isFinite(deltaNum)) return null
    const baseNum =
      currentRaw !== null && currentRaw !== undefined && String(currentRaw).trim() !== ""
        ? Number(currentRaw)
        : 0
    const safeBase = Number.isFinite(baseNum) ? baseNum : 0
    const next = clampNumber(safeBase + deltaNum, cfg.min, cfg.max)
    return {
      kind: "number",
      numValue: next,
      strValue: String(next)
    }
  }

  const asNum = Number(trimmed)
  if (Number.isFinite(asNum)) {
    const next = clampNumber(asNum, cfg.min, cfg.max)
    return {
      kind: "number",
      numValue: next,
      strValue: String(next)
    }
  }

  return {
    kind: "string",
    numValue: null,
    strValue: trimmed
  }
}

export function computeDialNextValue(
  currentRaw: string | number | null,
  prevAngle: number,
  curAngle: number,
  extConfig?: Record<string, any>
): { nextValue: number; baseAngle: number } | null {
  const cfg = resolveDialExtConfig(extConfig)
  const signedDelta = ((((curAngle - prevAngle) % 360) + 540) % 360) - 180
  if (Math.abs(signedDelta) < POS_EPSILON) return null

  const dir = signedDelta > 0 ? 1 : -1
  const baseNum =
    currentRaw !== null && currentRaw !== undefined && String(currentRaw).trim() !== ""
      ? Number(currentRaw)
      : 0
  const safeBase = Number.isFinite(baseNum) ? baseNum : 0
  let next = Math.round((safeBase + dir * cfg.step) * 10000) / 10000

  if (
    cfg.wrap &&
    typeof cfg.min === "number" &&
    typeof cfg.max === "number" &&
    cfg.max > cfg.min
  ) {
    if (next > cfg.max) next = cfg.min
    else if (next < cfg.min) next = cfg.max
  } else {
    next = clampNumber(next, cfg.min, cfg.max)
  }

  return {
    nextValue: next,
    baseAngle: cfg.baseAngle
  }
}

export async function writeMutableVariableTarget(
  state: any,
  target: MutableVarTarget,
  val: ParsedMutationValue
): Promise<boolean> {
  if (!target.label) return false

  if (target.source === "room_variable") {
    await room.setVariable(target.label, val.strValue)
    return true
  }

  if (!target.characterId) return false
  const ch = state?.entities?.roomCharacters?.entities?.[target.characterId]
  if (!ch) return false

  if (target.source === "character_status") {
    if (val.numValue === null || !Number.isFinite(val.numValue)) {
      return false
    }
    const field = target.statusField === "max" ? "max" : "value"
    const prevList = Array.isArray(ch.status) ? ch.status : []
    let found = false
    const nextStatus = prevList.map((s: any) => {
      if (s && s.label === target.label) {
        found = true
        return { ...s, [field]: val.numValue }
      }
      return s
    })
    if (!found) {
      nextStatus.push({
        label: target.label,
        value: val.numValue,
        max: val.numValue
      })
    }
    await characters.update(target.characterId, { status: nextStatus })
    return true
  }

  if (target.source === "character_param") {
    const prevParams = Array.isArray(ch.params) ? ch.params : []
    let found = false
    const nextParams = prevParams.map((p: any) => {
      if (p && p.label === target.label) {
        found = true
        return { ...p, value: val.strValue }
      }
      return p
    })
    if (!found) {
      nextParams.push({
        label: target.label,
        value: val.strValue
      })
    }
    await characters.update(target.characterId, { params: nextParams })
    return true
  }

  return false
}

export function computeSubscriberTokenDiff(
  snap: SyncTokenSnapView,
  actualValue: string | number | null,
  extConfig?: Record<string, any>
): Record<string, any> | null {
  const cfg = resolveSubscriberExtConfig(extConfig)
  if (
    cfg.target.source !== "token_field" &&
    !cfg.target.label
  ) {
    return null
  }
  if (cfg.target.source === "token_field" && !cfg.target.tokenId) {
    return null
  }

  let matchedPatch: SubscriberPatch | undefined = undefined
  for (const rule of cfg.rules) {
    if (!rule) continue
    if (
      evaluateSubscriberCondition(
        actualValue,
        rule.op,
        rule.expected,
        cfg.target.valueType || "auto",
        rule.expectedMax
      )
    ) {
      matchedPatch = rule.patch
      break
    }
  }

  if (!matchedPatch) {
    matchedPatch = cfg.defaultPatch
  }
  if (!matchedPatch) return null

  const diff: Record<string, any> = {}

  if (typeof matchedPatch.imageUrl === "string" && matchedPatch.imageUrl.trim().length > 0) {
    const desiredImg = matchedPatch.imageUrl.trim()
    if (snap.imageUrl !== desiredImg) {
      if (snap.type === "roomCharacter") {
        diff.iconUrl = desiredImg
      } else {
        diff.imageUrl = desiredImg
      }
    }
  }

  if (typeof matchedPatch.text === "string") {
    if (snap.type === "roomItem") {
      if (matchedPatch.textTarget === "ownerName") {
        const desiredOwnerName = matchedPatch.text.trim() || null
        if (snap.owner !== null || (snap.ownerName ?? null) !== desiredOwnerName) {
          diff.owner = null
          diff.ownerName = desiredOwnerName
        }
      } else {
        const existingTags = extractTagsFromText(snap.memo || "")
        const nextMemo =
          existingTags.length > 0
            ? addTagsToText(matchedPatch.text, existingTags)
            : matchedPatch.text
        if ((snap.memo ?? "") !== nextMemo) {
          diff.memo = nextMemo
        }
      }
    } else if (snap.type === "roomMarker") {
      const existingTags = extractTagsFromText(snap.text || "")
      const nextText =
        existingTags.length > 0
          ? addTagsToText(matchedPatch.text, existingTags)
          : matchedPatch.text
      if ((snap.text ?? "") !== nextText) {
        diff.text = nextText
      }
    } else if (snap.type === "roomCharacter") {
      if ((snap.memo ?? "") !== matchedPatch.text) {
        diff.memo = matchedPatch.text
      }
    }
  }

  if (
    typeof matchedPatch.color === "string" &&
    matchedPatch.color.trim().length > 0 &&
    (snap.type === "roomMarker" || snap.type === "roomCharacter")
  ) {
    const desiredColor = matchedPatch.color.trim()
    if (snap.color !== desiredColor) {
      diff.color = desiredColor
    }
  }

  if (
    typeof matchedPatch.active === "boolean" &&
    (snap.type === "roomItem" || snap.type === "roomCharacter")
  ) {
    if (snap.active !== matchedPatch.active) {
      diff.active = matchedPatch.active
    }
  }

  return Object.keys(diff).length > 0 ? diff : null
}
