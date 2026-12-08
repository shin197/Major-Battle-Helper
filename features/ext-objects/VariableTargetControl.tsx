import React, { useCallback, useEffect, useMemo, useState } from "react"

import { ccf } from "~core/isolated/ccfolia-api"
import { showToast } from "~utils/isolated/toast"
import type {
  BoardToken,
  BoardTokenType,
  CcfoliaCharacter,
  MutableVarTarget,
  SubscriberValueType,
  SubscriberVarTarget
} from "~utils/types"

import { shortTokenOptionLabel } from "./shared-ui"

type TokenFieldKey = "memo" | "text" | "ownerName"

const TOKEN_FIELD_OPTIONS_BY_TYPE: Partial<
  Record<BoardTokenType, Array<{ value: TokenFieldKey; label: string }>>
> = {
  roomItem: [
    { value: "memo", label: "메모" },
    { value: "ownerName", label: "라벨 문구" }
  ],
  roomMarker: [{ value: "text", label: "메모" }],
  roomCharacter: [{ value: "memo", label: "메모" }]
}

function getFieldOptionsForToken(tokenType?: BoardTokenType) {
  if (!tokenType) return []
  return TOKEN_FIELD_OPTIONS_BY_TYPE[tokenType] || []
}

function resolveLogicalTokenField(
  tokenType: BoardTokenType,
  preferred?: TokenFieldKey
): TokenFieldKey {
  const options = getFieldOptionsForToken(tokenType)
  if (preferred && options.some((opt) => opt.value === preferred)) {
    return preferred
  }
  return options[0]?.value || "memo"
}

export interface VariableTargetControlProps {
  title: string
  accentColor?: string
  target: SubscriberVarTarget | MutableVarTarget
  allowTokenField?: boolean
  showValueType?: boolean
  allTokens?: BoardToken[]
  disabled?: boolean
  onChange: (next: any) => void
  onRequestBoardPick?: (label: string, onPick: (picked: BoardToken) => void) => void
}

export function VariableTargetControl(props: VariableTargetControlProps) {
  const {
    title,
    accentColor = "#38bdf8",
    target,
    allowTokenField = false,
    showValueType = false,
    allTokens = [],
    disabled = false,
    onChange,
    onRequestBoardPick
  } = props

  const [roomVars, setRoomVars] = useState<Array<{ label: string; value: string }>>([])
  const [characters, setCharacters] = useState<CcfoliaCharacter[]>([])

  const refreshSources = useCallback(async () => {
    try {
      const [vars, chars] = await Promise.all([
        ccf.room.getAllVariables().catch(() => []),
        ccf.characters.getCharacters("all").catch(() => [])
      ])
      setRoomVars(Array.isArray(vars) ? vars : [])
      setCharacters(Array.isArray(chars) ? chars : [])
    } catch {
      // ignore
    }
  }, [])

  useEffect(() => {
    void refreshSources()
  }, [refreshSources])

  const selectedCharacter = useMemo(
    () => characters.find((c) => c._id === target.characterId) || null,
    [characters, target.characterId]
  )

  const currentPreview = useMemo(() => {
    if (target.source === "room_variable") {
      if (!target.label) return "미지정"
      const hit = roomVars.find((v) => v.label === target.label)
      return hit ? `'${hit.value}'` : "(아직 생성되지 않은 방 변수 — 첫 기록 시 자동 생성)"
    }
    if (target.source === "character_status") {
      if (!selectedCharacter || !target.label) return "미지정"
      const hit = (selectedCharacter.status || []).find((s) => s.label === target.label)
      if (!hit) return "(해당 캐릭터에 아직 없는 스테이터스)"
      return target.statusField === "max" ? `max = ${hit.max}` : `${hit.value} / ${hit.max}`
    }
    if (target.source === "character_param") {
      if (!selectedCharacter || !target.label) return "미지정"
      const hit = (selectedCharacter.params || []).find((p) => p.label === target.label)
      return hit ? `'${hit.value}'` : "(해당 캐릭터에 아직 없는 파라미터)"
    }
    if (target.source === "token_field") {
      const subT = target as SubscriberVarTarget
      const tk = allTokens.find((t) => t.id === subT.tokenId)
      if (!tk) return "미지정"
      const resolvedField = resolveLogicalTokenField(tk.type, subT.tokenField)
      if (resolvedField === "text") return `'${tk.text || ""}'`
      if (resolvedField === "ownerName") return `'${tk.ownerName || ""}'`
      return `'${tk.memo || ""}'`
    }
    return "미지정"
  }, [target, roomVars, selectedCharacter, allTokens])

  const subTarget = target as SubscriberVarTarget
  const fieldTargetTokens = useMemo(
    () => allTokens.filter((tk) => getFieldOptionsForToken(tk.type).length > 0),
    [allTokens]
  )
  const selectedFieldToken = useMemo(
    () => fieldTargetTokens.find((tk) => tk.id === subTarget.tokenId) || null,
    [fieldTargetTokens, subTarget.tokenId]
  )
  const selectedTokenFieldOptions = useMemo(
    () => getFieldOptionsForToken(selectedFieldToken?.type),
    [selectedFieldToken?.type]
  )
  const effectiveTokenField = selectedFieldToken
    ? resolveLogicalTokenField(selectedFieldToken.type, subTarget.tokenField)
    : subTarget.tokenField || "memo"

  return (
    <div
      className="mb-st-card"
      style={{ borderColor: `${accentColor}55`, gap: "8px" }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
        <span style={{ fontSize: "12.5px", fontWeight: 700, color: accentColor }}>
          {title}
        </span>
        <button
          type="button"
          className="mb-st-btn"
          style={{ padding: "2px 7px", fontSize: "11px" }}
          disabled={disabled}
          onClick={() => void refreshSources()}
        >
          ↻ 변수 목록 새로고침
        </button>
      </div>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: showValueType ? "1fr 130px" : "1fr",
          gap: "8px"
        }}
      >
        <div>
          <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
            대상 종류
          </label>
          <select
            className="mb-st-select"
            style={{ width: "100%" }}
            disabled={disabled}
            value={target.source}
            onChange={(e) => {
              const nextSource = e.target.value as SubscriberVarTarget["source"]
              onChange({
                ...target,
                source: nextSource,
                ...(nextSource === "character_status" || nextSource === "character_param"
                  ? { characterId: target.characterId || characters[0]?._id || "" }
                  : {})
              })
            }}
          >
            <option value="room_variable">방 공유 변수 (room.variables)</option>
            <option value="character_status">캐릭터 스테이터스 (숫자)</option>
            <option value="character_param">캐릭터 파라미터 (문자열)</option>
            {allowTokenField && (
              <option value="token_field">다른 토큰의 메모 / 라벨</option>
            )}
          </select>
        </div>

        {showValueType && (
          <div>
            <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
              비교 타입
            </label>
            <select
              className="mb-st-select"
              style={{ width: "100%" }}
              disabled={disabled}
              value={subTarget.valueType || "auto"}
              onChange={(e) =>
                onChange({
                  ...target,
                  valueType: e.target.value as SubscriberValueType
                })
              }
            >
              <option value="auto">자동 (숫자 우선)</option>
              <option value="number">숫자 전용</option>
              <option value="string">문자열 전용</option>
            </select>
          </div>
        )}
      </div>

      {target.source === "room_variable" && (
        <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
          <div>
            <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
              방 변수 이름 (예: clock_1, 라운드, 경보단계)
            </label>
            <input
              className="mb-st-input"
              style={{ width: "100%" }}
              disabled={disabled}
              value={target.label || ""}
              onChange={(e) => onChange({ ...target, label: e.target.value })}
              placeholder="방 변수 이름 입력..."
            />
          </div>
          {roomVars.length > 0 && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: "4px" }}>
              {roomVars.map((v) => (
                <button
                  key={v.label}
                  type="button"
                  className="mb-st-btn"
                  style={{
                    padding: "2px 7px",
                    fontSize: "11px",
                    borderColor: target.label === v.label ? accentColor : undefined
                  }}
                  disabled={disabled}
                  onClick={() => onChange({ ...target, label: v.label })}
                >
                  {v.label} ({v.value})
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {(target.source === "character_status" || target.source === "character_param") && (
        <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: target.source === "character_status" ? "1fr 110px" : "1fr",
              gap: "8px"
            }}
          >
            <div>
              <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
                대상 캐릭터
              </label>
              <div style={{ display: "flex", gap: "4px" }}>
                <select
                  className="mb-st-select"
                  style={{ flex: 1 }}
                  disabled={disabled}
                  value={target.characterId || ""}
                  onChange={(e) => onChange({ ...target, characterId: e.target.value })}
                >
                  <option value="">-- 캐릭터 선택 --</option>
                  {characters.map((ch) => (
                    <option key={ch._id} value={ch._id}>
                      {ch.name || `(이름 없음: ${ch._id.slice(0, 6)})`}
                    </option>
                  ))}
                </select>
                {onRequestBoardPick && (
                  <button
                    type="button"
                    className="mb-st-btn"
                    disabled={disabled}
                    onClick={() =>
                      onRequestBoardPick("대상 캐릭터 토큰을 클릭하세요", (picked) => {
                        if (picked.type === "roomCharacter") {
                          onChange({ ...target, characterId: picked.id })
                        }
                      })
                    }
                  >
                    보드 선택
                  </button>
                )}
              </div>
            </div>

            {target.source === "character_status" && (
              <div>
                <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
                  스테이터스 항목
                </label>
                <select
                  className="mb-st-select"
                  style={{ width: "100%" }}
                  disabled={disabled}
                  value={target.statusField || "value"}
                  onChange={(e) =>
                    onChange({
                      ...target,
                      statusField: e.target.value === "max" ? "max" : "value"
                    })
                  }
                >
                  <option value="value">현재값 (value)</option>
                  <option value="max">최댓값 (max)</option>
                </select>
              </div>
            )}
          </div>

          <div>
            <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
              {target.source === "character_status" ? "스테이터스 라벨 (예: HP, MP)" : "파라미터 라벨"}
            </label>
            <input
              className="mb-st-input"
              style={{ width: "100%" }}
              disabled={disabled}
              value={target.label || ""}
              onChange={(e) => onChange({ ...target, label: e.target.value })}
              placeholder="라벨명 입력..."
            />
          </div>

          {selectedCharacter && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: "4px" }}>
              {(target.source === "character_status"
                ? selectedCharacter.status || []
                : selectedCharacter.params || []
              ).map((item: any) => (
                <button
                  key={item.label}
                  type="button"
                  className="mb-st-btn"
                  style={{
                    padding: "2px 7px",
                    fontSize: "11px",
                    borderColor: target.label === item.label ? accentColor : undefined
                  }}
                  disabled={disabled}
                  onClick={() => onChange({ ...target, label: item.label })}
                >
                  {item.label} ({item.value})
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {allowTokenField && target.source === "token_field" && (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 130px", gap: "8px" }}>
          <div>
            <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
              관측할 토큰
            </label>
            <div style={{ display: "flex", gap: "4px" }}>
              <select
                className="mb-st-select"
                style={{ flex: 1 }}
                disabled={disabled}
                value={subTarget.tokenId || ""}
                onChange={(e) => {
                  const nextId = e.target.value
                  const nextToken = fieldTargetTokens.find((t) => t.id === nextId)
                  onChange({
                    ...target,
                    tokenId: nextId,
                    tokenField: nextToken
                      ? resolveLogicalTokenField(nextToken.type, subTarget.tokenField)
                      : "memo"
                  })
                }}
              >
                <option value="">-- 토큰 선택 (스크린·마커·캐릭터) --</option>
                {fieldTargetTokens.map((tk) => (
                  <option key={tk.id} value={tk.id}>
                    {shortTokenOptionLabel(tk)}
                  </option>
                ))}
              </select>
              {onRequestBoardPick && (
                <button
                  type="button"
                  className="mb-st-btn"
                  disabled={disabled}
                  onClick={() =>
                    onRequestBoardPick("관측할 토큰(스크린/마커/캐릭터)을 클릭하세요", (picked) => {
                      if (getFieldOptionsForToken(picked.type).length === 0) {
                        showToast("메모 또는 라벨을 가진 스크린·마커·캐릭터 토큰만 관측할 수 있습니다.")
                        return
                      }
                      onChange({
                        ...target,
                        tokenId: picked.id,
                        tokenField: resolveLogicalTokenField(picked.type, subTarget.tokenField)
                      })
                    })
                  }
                >
                  보드 선택
                </button>
              )}
            </div>
          </div>

          <div>
            <label style={{ display: "block", fontSize: "11px", color: "#94a3b8", marginBottom: "3px" }}>
              관측 필드
            </label>
            <select
              className="mb-st-select"
              style={{ width: "100%" }}
              disabled={disabled || !selectedFieldToken || selectedTokenFieldOptions.length <= 1}
              value={effectiveTokenField}
              onChange={(e) =>
                onChange({
                  ...target,
                  tokenField: e.target.value as TokenFieldKey
                })
              }
            >
              {!selectedFieldToken ? (
                <option value="memo">토큰을 먼저 선택</option>
              ) : (
                selectedTokenFieldOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))
              )}
            </select>
          </div>
        </div>
      )}

      <div style={{ fontSize: "11px", color: "#94a3b8" }}>
        현재 읽힌 값: <strong style={{ color: "#e2e8f0" }}>{currentPreview}</strong>
      </div>
    </div>
  )
}
