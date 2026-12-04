import React from "react"

import { formatTagBracket, normalizeTagName } from "~utils/tag-utils"
import type {
  BoardStructInstance,
  BoardStructSchema,
  BoardStructStoreData,
  BoardToken,
  BoardTokenType,
  ContainerLayoutConfig,
  ResolvedBoardStruct,
  StructFieldDef
} from "~utils/types"

export const TOKEN_TYPE_LABELS: Record<BoardTokenType, string> = {
  roomCharacter: "캐릭터",
  roomItem: "스크린 패널",
  roomMarker: "마커 패널",
  roomDeck: "덱",
  roomDice: "주사위"
}

export const TOKEN_TYPE_COLORS: Record<BoardTokenType, string> = {
  roomCharacter: "#38bdf8",
  roomItem: "#a78bfa",
  roomMarker: "#f59e0b",
  roomDeck: "#34d399",
  roomDice: "#f472b6"
}

export const ALL_TOKEN_TYPES: BoardTokenType[] = [
  "roomCharacter",
  "roomItem",
  "roomMarker",
  "roomDeck",
  "roomDice"
]

export function tokenDisplayName(t: BoardToken): string {
  if (t.label) return t.label
  return `${TOKEN_TYPE_LABELS[t.type] || t.type} (${t.id.slice(0, 6)})`
}

export function hasAnyLayoutConfig(cfg?: ContainerLayoutConfig): boolean {
  if (!cfg) return false
  return Object.values(cfg).some((v) => v !== undefined)
}

export function cleanLayoutConfig(cfg: ContainerLayoutConfig): ContainerLayoutConfig | undefined {
  const out: ContainerLayoutConfig = {}
  if (typeof cfg.maxItems === "number" && Number.isFinite(cfg.maxItems) && cfg.maxItems > 0) {
    out.maxItems = Math.floor(cfg.maxItems)
  }
  const setNonNeg = (
    key: "offsetTop" | "offsetLeft" | "offsetRight" | "offsetBottom" | "gapX" | "gapY"
  ) => {
    const v = cfg[key]
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) {
      out[key] = v
    }
  }
  setNonNeg("offsetTop")
  setNonNeg("offsetLeft")
  setNonNeg("offsetRight")
  setNonNeg("offsetBottom")
  setNonNeg("gapX")
  setNonNeg("gapY")
  if (cfg.flow === "row" || cfg.flow === "col") out.flow = cfg.flow
  if (cfg.overflowPolicy === "reject" || cfg.overflowPolicy === "adjacent") {
    out.overflowPolicy = cfg.overflowPolicy
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export function formatContainerLayoutSummary(cfg?: ContainerLayoutConfig): string {
  if (!cfg || !hasAnyLayoutConfig(cfg)) return "기본값 (무제한 · 여백 0 · 가로)"
  const parts: string[] = []
  if (cfg.maxItems && cfg.maxItems > 0) parts.push(`최대 ${cfg.maxItems}`)
  const margins = [
    cfg.offsetTop ? `상${cfg.offsetTop}` : "",
    cfg.offsetLeft ? `좌${cfg.offsetLeft}` : "",
    cfg.offsetRight ? `우${cfg.offsetRight}` : "",
    cfg.offsetBottom ? `하${cfg.offsetBottom}` : ""
  ].filter(Boolean)
  if (margins.length > 0) parts.push(`여백 ${margins.join("/")}`)
  if (cfg.gapX || cfg.gapY) parts.push(`간격 ${cfg.gapX ?? 0}×${cfg.gapY ?? 0}`)
  if (cfg.flow === "col") parts.push("세로 우선")
  if (cfg.overflowPolicy === "adjacent") parts.push("바깥 인접배치")
  return parts.length > 0 ? parts.join(" · ") : "기본값 (무제한 · 여백 0 · 가로)"
}

export interface ContainerLayoutEditorProps {
  value?: ContainerLayoutConfig
  fallback?: ContainerLayoutConfig
  disabled?: boolean
  onChange: (next: ContainerLayoutConfig | undefined) => void
  onReset?: () => void
}

export function ContainerLayoutEditor({
  value,
  fallback,
  disabled,
  onChange,
  onReset
}: ContainerLayoutEditorProps) {
  const cur = value || {}
  const updateNum = (
    key: "maxItems" | "offsetTop" | "offsetLeft" | "offsetRight" | "offsetBottom" | "gapX" | "gapY",
    raw: string
  ) => {
    const trimmed = raw.trim()
    const next: ContainerLayoutConfig = { ...cur }
    if (trimmed === "") {
      delete next[key]
    } else {
      const parsed = Number(trimmed)
      if (!Number.isFinite(parsed) || parsed < 0) return
      next[key] = key === "maxItems" ? Math.floor(parsed) : parsed
    }
    onChange(cleanLayoutConfig(next))
  }

  const updateStr = (key: "flow" | "overflowPolicy", val: string) => {
    const next: ContainerLayoutConfig = { ...cur }
    if (!val) {
      delete next[key]
    } else if (key === "flow") {
      next.flow = val as "row" | "col"
    } else {
      next.overflowPolicy = val as "reject" | "adjacent"
    }
    onChange(cleanLayoutConfig(next))
  }

  const labelStyle: React.CSSProperties = {
    display: "block",
    fontSize: "10.5px",
    color: "#94a3b8",
    marginBottom: "3px"
  }
  const inputStyle: React.CSSProperties = {
    width: "100%",
    fontSize: "12px",
    padding: "4px 6px"
  }

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "8px",
        padding: "8px 10px",
        borderRadius: "6px",
        background: "rgba(15,23,42,.55)",
        border: "1px solid rgba(96,165,250,.25)"
      }}
    >
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1.2fr", gap: "8px" }}>
        <div>
          <label style={labelStyle}>최대 수용 개수 (0=무제한)</label>
          <input
            type="number"
            min={0}
            step={1}
            className="mb-st-input"
            style={inputStyle}
            disabled={disabled}
            value={cur.maxItems ?? ""}
            placeholder={fallback?.maxItems ? `기본 ${fallback.maxItems}` : "무제한"}
            onChange={(e) => updateNum("maxItems", e.target.value)}
          />
        </div>
        <div>
          <label style={labelStyle}>채움 진행 방향 (0° 기준)</label>
          <select
            className="mb-st-select"
            style={inputStyle}
            disabled={disabled}
            value={cur.flow ?? ""}
            onChange={(e) => updateStr("flow", e.target.value)}
          >
            <option value="">
              {fallback?.flow
                ? `스키마 기본 (${fallback.flow === "col" ? "세로" : "가로"})`
                : "가로 우선 (행 → 열)"}
            </option>
            <option value="row">가로 우선 (행 → 열)</option>
            <option value="col">세로 우선 (열 → 행)</option>
          </select>
        </div>
        <div>
          <label style={labelStyle}>공간/개수 초과 정책</label>
          <select
            className="mb-st-select"
            style={inputStyle}
            disabled={disabled}
            value={cur.overflowPolicy ?? ""}
            onChange={(e) => updateStr("overflowPolicy", e.target.value)}
          >
            <option value="">
              {fallback?.overflowPolicy
                ? `스키마 기본 (${fallback.overflowPolicy === "adjacent" ? "바깥 인접" : "거부"})`
                : "거부 (배치 안 함 / 제자리 복귀)"}
            </option>
            <option value="reject">거부 (배치 안 함 / 제자리 복귀)</option>
            <option value="adjacent">컨테이너 바깥 인접 배치</option>
          </select>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(6, 1fr)", gap: "6px" }}>
        <div>
          <label style={labelStyle}>상단 여백</label>
          <input
            type="number"
            min={0}
            step={0.5}
            className="mb-st-input"
            style={inputStyle}
            disabled={disabled}
            value={cur.offsetTop ?? ""}
            placeholder={String(fallback?.offsetTop ?? 0)}
            onChange={(e) => updateNum("offsetTop", e.target.value)}
          />
        </div>
        <div>
          <label style={labelStyle}>좌측 여백</label>
          <input
            type="number"
            min={0}
            step={0.5}
            className="mb-st-input"
            style={inputStyle}
            disabled={disabled}
            value={cur.offsetLeft ?? ""}
            placeholder={String(fallback?.offsetLeft ?? 0)}
            onChange={(e) => updateNum("offsetLeft", e.target.value)}
          />
        </div>
        <div>
          <label style={labelStyle}>우측 여백</label>
          <input
            type="number"
            min={0}
            step={0.5}
            className="mb-st-input"
            style={inputStyle}
            disabled={disabled}
            value={cur.offsetRight ?? ""}
            placeholder={String(fallback?.offsetRight ?? 0)}
            onChange={(e) => updateNum("offsetRight", e.target.value)}
          />
        </div>
        <div>
          <label style={labelStyle}>하단 여백</label>
          <input
            type="number"
            min={0}
            step={0.5}
            className="mb-st-input"
            style={inputStyle}
            disabled={disabled}
            value={cur.offsetBottom ?? ""}
            placeholder={String(fallback?.offsetBottom ?? 0)}
            onChange={(e) => updateNum("offsetBottom", e.target.value)}
          />
        </div>
        <div>
          <label style={labelStyle}>가로 간격</label>
          <input
            type="number"
            min={0}
            step={0.5}
            className="mb-st-input"
            style={inputStyle}
            disabled={disabled}
            value={cur.gapX ?? ""}
            placeholder={String(fallback?.gapX ?? 0)}
            onChange={(e) => updateNum("gapX", e.target.value)}
          />
        </div>
        <div>
          <label style={labelStyle}>세로 간격</label>
          <input
            type="number"
            min={0}
            step={0.5}
            className="mb-st-input"
            style={inputStyle}
            disabled={disabled}
            value={cur.gapY ?? ""}
            placeholder={String(fallback?.gapY ?? 0)}
            onChange={(e) => updateNum("gapY", e.target.value)}
          />
        </div>
      </div>

      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
        <span style={{ fontSize: "10.5px", color: "#64748b" }}>
          💡 단위: 그리드 칸 (소수점 가능, 예: 헤더 비우기 상단 여백 <code>1</code> · 90° 단위 회전 자동 보정)
        </span>
        {onReset && hasAnyLayoutConfig(value) && !disabled && (
          <button
            type="button"
            className="mb-st-btn"
            style={{ padding: "2px 7px", fontSize: "10.5px" }}
            onClick={onReset}
          >
            초기화
          </button>
        )}
      </div>
    </div>
  )
}

export interface StructTagsCardProps {
  struct: BoardStructInstance
  isSaving: boolean
  onAddTags: (rawInput: string) => Promise<void>
  onRemoveTag: (tag: string) => Promise<void>
}

export function StructTagsCard({
  struct,
  isSaving,
  onAddTags,
  onRemoveTag
}: StructTagsCardProps) {
  const [tagInput, setTagInput] = React.useState("")

  const submit = async () => {
    const trimmed = tagInput.trim()
    if (!trimmed) return
    await onAddTags(trimmed)
    setTagInput("")
  }

  return (
    <div className="mb-st-card" style={{ padding: "10px 12px" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "8px",
          flexWrap: "wrap"
        }}
      >
        <span style={{ fontSize: "12.5px", fontWeight: 700, color: "#93c5fd" }}>
          🏷️ 오브젝트 태그 (소속 토큰 자동 동기화)
        </span>
        <span style={{ fontSize: "11px", color: "#94a3b8" }}>
          추가·제거 시 소속 토큰(<code>memo</code> / <code>text</code> / <code>@tags</code>)에 자동 반영
        </span>
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", gap: "5px", alignItems: "center" }}>
        {(struct.tags || []).length === 0 ? (
          <span style={{ fontSize: "11.5px", color: "#64748b" }}>부여된 태그 없음</span>
        ) : (
          (struct.tags || []).map((rawTg) => {
            const tg = normalizeTagName(rawTg) || rawTg
            return (
              <span
                key={tg}
                className="mb-st-badge"
                style={{
                  background: "rgba(56,189,248,.18)",
                  border: "1px solid rgba(56,189,248,.45)",
                  color: "#bae6fd",
                  gap: "5px"
                }}
                title={formatTagBracket(tg)}
              >
                <span>{tg}</span>
                <button
                  type="button"
                  onClick={() => void onRemoveTag(tg)}
                  title={`오브젝트와 소속 토큰에서 '${tg}' 제거`}
                  style={{
                    background: "none",
                    border: "none",
                    color: "#fca5a5",
                    cursor: "pointer",
                    padding: "0 2px",
                    fontSize: "12px",
                    lineHeight: 1
                  }}
                >
                  ×
                </button>
              </span>
            )
          })
        )}
      </div>

      <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
        <input
          className="mb-st-input"
          style={{ flex: 1, fontSize: "12px", padding: "5px 8px" }}
          value={tagInput}
          onChange={(e) => setTagInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && tagInput.trim()) {
              e.preventDefault()
              void submit()
            }
          }}
          placeholder="#태그 입력 후 Enter (예: #지형, #아군)"
        />
        <button
          type="button"
          className="mb-st-btn mb-st-btn-primary"
          style={{ padding: "5px 10px", fontSize: "12px" }}
          disabled={isSaving || !tagInput.trim()}
          onClick={() => void submit()}
        >
          + 태그 추가
        </button>
      </div>
    </div>
  )
}

export interface DeleteObjectFooterCardProps {
  objectLabel: string
  tokenCount: number
  isSaving: boolean
  onUnlinkOnly: () => Promise<void>
  onDeleteWithTokens: () => Promise<void>
}

export function DeleteObjectFooterCard({
  objectLabel,
  tokenCount,
  isSaving,
  onUnlinkOnly,
  onDeleteWithTokens
}: DeleteObjectFooterCardProps) {
  return (
    <div
      className="mb-st-card"
      style={{
        marginTop: "4px",
        padding: "10px 12px",
        background: "rgba(239,68,68,.05)",
        borderColor: "rgba(239,68,68,.22)"
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "10px",
          flexWrap: "wrap"
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
          <span style={{ fontSize: "12px", fontWeight: 700, color: "#fecaca" }}>
            정리 및 삭제
          </span>
          <span style={{ fontSize: "11px", color: "#94a3b8" }}>
            보드 위의 토큰은 그대로 남기고 {objectLabel} 설정만 해제하거나, 토큰까지 한꺼번에 지울 수 있습니다.
          </span>
        </div>

        <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
          <button
            type="button"
            className="mb-st-btn"
            style={{ borderColor: "rgba(251,191,36,.4)", color: "#fde68a" }}
            disabled={isSaving}
            onClick={() => void onUnlinkOnly()}
          >
            🔓 {objectLabel} 연결만 해제 (토큰 유지)
          </button>
          {tokenCount > 0 && (
            <button
              type="button"
              className="mb-st-btn mb-st-btn-danger"
              disabled={isSaving}
              onClick={() => void onDeleteWithTokens()}
            >
              🗑️ 소속 토큰({tokenCount}개)까지 삭제
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

export interface SpecializedObjectEditorProps {
  struct: BoardStructInstance
  schema: BoardStructSchema | null
  resolved: ResolvedBoardStruct | undefined
  storeData: BoardStructStoreData
  allTokens: BoardToken[]
  allTokensWithHidden: BoardToken[]
  tokenOwnerMap: Map<
    string,
    { struct: BoardStructInstance; schema: BoardStructSchema | null; field: StructFieldDef }
  >
  isSaving: boolean
  arrangingKey: string | null
  onUpdateDraft: (
    updater: (s: BoardStructInstance) => BoardStructInstance,
    reResolve?: boolean
  ) => void
  onTransferAndBindTokens: (
    fieldKey: string,
    tokens: BoardToken[],
    mode: "append" | "replace"
  ) => void
  onRequestBoardPick: (label: string, onPick: (picked: BoardToken) => void) => void
  onArrangeContainer: (field: StructFieldDef, itemIndex: number) => Promise<void>
  onBulkManipulate: (
    targets: BoardToken[],
    action: "select" | "show" | "hide" | "lock" | "unlock" | "freeze" | "unfreeze" | "delete",
    closeModalOnSelect?: boolean
  ) => Promise<void>
  onSaveAsTemplate: () => Promise<void>
  onAddStructTags: (rawInput: string) => Promise<void>
  onRemoveStructTag: (tag: string) => Promise<void>
  onDeleteObject: (mode: "unlink_only" | "delete_tokens") => Promise<void>
}
