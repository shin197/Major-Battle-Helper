import React, { useEffect, useMemo, useState } from "react"

import { ccf } from "~core/isolated/ccfolia-api"
import { resolveSubscriberExtConfig } from "~utils/extension-objects"
import { showToast } from "~utils/isolated/toast"
import type {
  BoardStructPartRef,
  BoardTokenType,
  CcfoliaCharacterFace,
  SubscriberMatchOp,
  SubscriberPatch,
  SubscriberRule
} from "~utils/types"

import {
  SingleTokenHeaderBar,
  type SpecializedObjectEditorProps
} from "./shared-ui"
import { VariableTargetControl } from "./VariableTargetControl"

function extractFirstRef(val: any): BoardStructPartRef | null {
  if (!val) return null
  const arr = Array.isArray(val) ? val : [val]
  return arr.find((r): r is BoardStructPartRef => !!r && !!r.tokenId) || null
}

function genRuleId(): string {
  return `rule_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
}

const MATCH_OP_LABELS: Array<{ op: SubscriberMatchOp; label: string }> = [
  { op: "eq", label: "= 같음" },
  { op: "neq", label: "≠ 다름" },
  { op: "lt", label: "< 미만" },
  { op: "lte", label: "≤ 이하" },
  { op: "gt", label: "> 초과" },
  { op: "gte", label: "≥ 이상" },
  { op: "between", label: "a ~ b 범위" },
  { op: "contains", label: "문자열 포함" }
]

interface PatchFieldsEditorProps {
  tokenType: BoardTokenType
  patch: SubscriberPatch
  characterFaces?: CcfoliaCharacterFace[]
  disabled?: boolean
  onPickImage: () => Promise<string | null>
  onChange: (next: SubscriberPatch) => void
}

function PatchFieldsEditor({
  tokenType,
  patch,
  characterFaces = [],
  disabled,
  onPickImage,
  onChange
}: PatchFieldsEditorProps) {
  const handlePickImage = async () => {
    try {
      const url = await onPickImage()
      if (url) {
        onChange({ ...patch, imageUrl: url })
      }
    } catch {
      showToast("이미지 선택기를 열지 못했습니다.")
    }
  }

  const matchedFace = useMemo(
    () =>
      patch.imageUrl
        ? characterFaces.find((f) => f && f.iconUrl === patch.imageUrl) || null
        : null,
    [characterFaces, patch.imageUrl]
  )

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
      {/* 캐릭터 표정 차분 선택 (roomCharacter 전용) */}
      {tokenType === "roomCharacter" && characterFaces.length > 0 && (
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: "6px",
            alignItems: "center",
            padding: "5px 7px",
            borderRadius: "6px",
            background: "rgba(56, 189, 248, 0.08)",
            border: "1px solid rgba(56, 189, 248, 0.22)"
          }}
        >
          <span style={{ fontSize: "11px", fontWeight: 700, color: "#7dd3fc" }}>
            표정 선택:
          </span>
          <select
            className="mb-st-select"
            style={{ minWidth: "150px" }}
            disabled={disabled}
            value={matchedFace ? matchedFace.iconUrl : ""}
            onChange={(e) => {
              const url = e.target.value
              if (url) {
                onChange({ ...patch, imageUrl: url })
              }
            }}
          >
            <option value="">
              {patch.imageUrl && !matchedFace
                ? "(직접 지정된 이미지 사용 중)"
                : "-- 캐릭터 표정 선택 --"}
            </option>
            {characterFaces.map((face, i) => (
              <option key={`${face.label}_${i}`} value={face.iconUrl}>
                {face.label || `표정 ${i + 1}`}
              </option>
            ))}
          </select>

          <div style={{ display: "flex", flexWrap: "wrap", gap: "4px" }}>
            {characterFaces.map((face, i) => {
              const selected = patch.imageUrl === face.iconUrl
              return (
                <button
                  key={`${face.label}_chip_${i}`}
                  type="button"
                  className="mb-st-btn"
                  style={{
                    padding: "2px 7px",
                    fontSize: "11px",
                    gap: "4px",
                    borderColor: selected ? "#38bdf8" : undefined,
                    background: selected ? "rgba(56,189,248,.22)" : undefined
                  }}
                  disabled={disabled}
                  onClick={() => onChange({ ...patch, imageUrl: face.iconUrl })}
                >
                  {face.iconUrl && (
                    <img
                      src={face.iconUrl}
                      alt=""
                      style={{
                        width: "14px",
                        height: "14px",
                        borderRadius: "3px",
                        objectFit: "cover"
                      }}
                    />
                  )}
                  <span>{face.label || `표정 ${i + 1}`}</span>
                </button>
              )
            })}
          </div>
        </div>
      )}

      {/* 이미지 URL + 미리보기 */}
      <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
        {patch.imageUrl ? (
          <img
            className="mb-st-thumb"
            src={patch.imageUrl}
            alt="미리보기"
            style={{ flexShrink: 0, objectFit: "contain" }}
          />
        ) : (
          <div
            className="mb-st-thumb"
            style={{
              flexShrink: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: "10px",
              color: "#64748b"
            }}
          >
            유지
          </div>
        )}
        <input
          className="mb-st-input"
          style={{ flex: 1 }}
          disabled={disabled}
          value={patch.imageUrl ?? ""}
          onChange={(e) => {
            const v = e.target.value
            const next = { ...patch }
            if (v.trim() === "") delete next.imageUrl
            else next.imageUrl = v
            onChange(next)
          }}
          placeholder={
            tokenType === "roomCharacter"
              ? "변경할 캐릭터 이미지/표정 URL (비워두면 유지)..."
              : "변경할 이미지 URL (비워두면 유지)..."
          }
        />
        <button
          type="button"
          className="mb-st-btn"
          disabled={disabled}
          onClick={() => void handlePickImage()}
        >
          이미지 선택
        </button>
        {patch.imageUrl && (
          <button
            type="button"
            className="mb-st-btn"
            style={{ padding: "4px 8px", fontSize: "11px" }}
            disabled={disabled}
            onClick={() => {
              const next = { ...patch }
              delete next.imageUrl
              onChange(next)
            }}
          >
            비우기
          </button>
        )}
      </div>

      {/* 텍스트 / 라벨 */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: tokenType === "roomItem" ? "135px 1fr" : "1fr",
          gap: "6px"
        }}
      >
        {tokenType === "roomItem" && (
          <select
            className="mb-st-select"
            disabled={disabled}
            value={patch.textTarget || "memo"}
            onChange={(e) =>
              onChange({
                ...patch,
                textTarget: e.target.value === "ownerName" ? "ownerName" : "memo"
              })
            }
          >
            <option value="memo">설명란 (태그 보존)</option>
            <option value="ownerName">중앙 라벨 문구</option>
          </select>
        )}
        <input
          className="mb-st-input"
          disabled={disabled}
          value={patch.text ?? ""}
          onChange={(e) => {
            const v = e.target.value
            const next = { ...patch }
            if (v === "" && patch.text === undefined) return
            next.text = v
            onChange(next)
          }}
          placeholder={
            patch.text === undefined
              ? "변경할 텍스트 (미지정 시 유지)"
              : "빈 문자열로 비우려면 그대로 두거나 [초기화] 클릭"
          }
        />
      </div>

      {/* 각도, 색상, 표시 여부 */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" }}>
        <label style={{ display: "flex", alignItems: "center", gap: "4px", fontSize: "11px", color: "#cbd5e1" }}>
          각도(°):
          <input
            type="number"
            className="mb-st-input"
            style={{ width: "68px" }}
            disabled={disabled}
            value={patch.angle !== undefined ? String(patch.angle) : ""}
            placeholder="유지"
            onChange={(e) => {
              const raw = e.target.value.trim()
              const next = { ...patch }
              if (raw === "") {
                delete next.angle
              } else {
                const n = Number(raw)
                if (Number.isFinite(n)) next.angle = n
              }
              onChange(next)
            }}
          />
        </label>

        {(tokenType === "roomMarker" || tokenType === "roomCharacter") && (
          <label style={{ display: "flex", alignItems: "center", gap: "4px", fontSize: "11px", color: "#cbd5e1" }}>
            색상:
            <input
              type="text"
              className="mb-st-input"
              style={{ width: "84px" }}
              disabled={disabled}
              value={patch.color ?? ""}
              placeholder="#ffffff"
              onChange={(e) => {
                const v = e.target.value.trim()
                const next = { ...patch }
                if (!v) delete next.color
                else next.color = v
                onChange(next)
              }}
            />
          </label>
        )}

        {(tokenType === "roomItem" || tokenType === "roomCharacter") && (
          <label style={{ display: "flex", alignItems: "center", gap: "4px", fontSize: "11px", color: "#cbd5e1" }}>
            표시 상태:
            <select
              className="mb-st-select"
              disabled={disabled}
              value={
                patch.active === true
                  ? "true"
                  : patch.active === false
                    ? "false"
                    : ""
              }
              onChange={(e) => {
                const v = e.target.value
                const next = { ...patch }
                if (v === "true") next.active = true
                else if (v === "false") next.active = false
                else delete next.active
                onChange(next)
              }}
            >
              <option value="">유지</option>
              <option value="true">보드에 표시</option>
              <option value="false">숨기기</option>
            </select>
          </label>
        )}

        {patch.text !== undefined && (
          <button
            type="button"
            className="mb-st-btn"
            style={{ padding: "2px 6px", fontSize: "10.5px" }}
            disabled={disabled}
            onClick={() => {
              const next = { ...patch }
              delete next.text
              onChange(next)
            }}
          >
            텍스트 미변경으로 리셋
          </button>
        )}
      </div>
    </div>
  )
}

export function SubscriberEditorPanel(props: SpecializedObjectEditorProps) {
  const {
    struct,
    allTokensWithHidden,
    isSaving,
    onUpdateDraft,
    onRequestBoardPick,
    onPickImage,
    onBulkManipulate,
    onSaveAsTemplate,
    onDeleteObject
  } = props

  const panelRef = useMemo(() => extractFirstRef(struct.parts?.panel), [struct.parts])
  const liveToken = useMemo(
    () => (panelRef?.tokenId ? allTokensWithHidden.find((t) => t.id === panelRef.tokenId) || null : null),
    [allTokensWithHidden, panelRef?.tokenId]
  )
  const tokenType: BoardTokenType = liveToken?.type || panelRef?.tokenType || "roomItem"

  const [characterFaces, setCharacterFaces] = useState<CcfoliaCharacterFace[]>([])

  useEffect(() => {
    let active = true
    if (tokenType !== "roomCharacter" || !panelRef?.tokenId) {
      setCharacterFaces([])
      return
    }
    ccf.characters
      .getById(panelRef.tokenId)
      .then((ch) => {
        if (!active) return
        const faces = Array.isArray(ch?.faces)
          ? ch.faces.filter((f) => f && (f.iconUrl || f.label))
          : []
        setCharacterFaces(faces)
      })
      .catch(() => {
        if (active) setCharacterFaces([])
      })
    return () => {
      active = false
    }
  }, [tokenType, panelRef?.tokenId])

  const pickImageFn = useMemo(
    () => onPickImage || (() => ccf.app.openImagePicker()),
    [onPickImage]
  )

  const cfg = useMemo(() => resolveSubscriberExtConfig(struct.extConfig), [struct.extConfig])

  const updateConfig = (nextPartial: Record<string, any>) => {
    onUpdateDraft((s) => ({
      ...s,
      extConfig: {
        ...(s.extConfig || {}),
        ...nextPartial
      },
      updatedAt: Date.now()
    }))
  }

  const handleUpdateRule = (idx: number, updater: (r: SubscriberRule) => SubscriberRule) => {
    const nextRules = cfg.rules.map((r, i) => (i === idx ? updater(r) : r))
    updateConfig({ rules: nextRules })
  }

  const handleMoveRule = (idx: number, dir: -1 | 1) => {
    const targetIdx = idx + dir
    if (targetIdx < 0 || targetIdx >= cfg.rules.length) return
    const nextRules = [...cfg.rules]
    const tmp = nextRules[idx]
    nextRules[idx] = nextRules[targetIdx]
    nextRules[targetIdx] = tmp
    updateConfig({ rules: nextRules })
  }

  const handleAddRule = () => {
    const newRule: SubscriberRule = {
      id: genRuleId(),
      op: "eq",
      expected: String(cfg.rules.length),
      patch: {
        imageUrl: liveToken?.imageUrl || undefined
      }
    }
    updateConfig({ rules: [...cfg.rules, newRule] })
  }

  const handleDeleteRule = (idx: number) => {
    updateConfig({ rules: cfg.rules.filter((_, i) => i !== idx) })
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px", minWidth: 0 }}>
      <SingleTokenHeaderBar
        struct={struct}
        liveToken={liveToken}
        tokenRef={panelRef}
        fallbackTokenType={tokenType}
        metaText={
          liveToken
            ? `좌표 (${Math.round(liveToken.x)}, ${Math.round(liveToken.y)}) · 조건 ${cfg.rules.length}개`
            : "장면 외 / 숨김"
        }
        isSaving={isSaving}
        onRename={(nextName) =>
          onUpdateDraft((s) => ({ ...s, name: nextName, updatedAt: Date.now() }))
        }
        onSelectToken={
          liveToken ? () => void onBulkManipulate([liveToken], "select", true) : undefined
        }
        onSaveAsTemplate={() => void onSaveAsTemplate()}
        onUnlink={() => void onDeleteObject("unlink_only")}
      />

      <VariableTargetControl
        title={"\u{1F4E1} 관측할 대상 변수 / 속성"}
        accentColor="#fb7185"
        target={cfg.target}
        allowTokenField={true}
        showValueType={true}
        allTokens={allTokensWithHidden}
        disabled={isSaving}
        onRequestBoardPick={onRequestBoardPick}
        onChange={(nextTarget) => updateConfig({ target: nextTarget })}
      />

      {/* 조건별 상태 분기 (Switch) */}
      <div className="mb-st-card" style={{ borderColor: "rgba(251,113,133,.35)", gap: "8px" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <span style={{ fontSize: "12.5px", fontWeight: 700, color: "#fb7185" }}>
            조건 분기 목록 (위에서부터 첫 일치 항목 적용)
          </span>
          <button
            type="button"
            className="mb-st-btn mb-st-btn-primary"
            disabled={isSaving}
            onClick={handleAddRule}
          >
            + 조건 추가
          </button>
        </div>

        {cfg.rules.length === 0 ? (
          <div style={{ fontSize: "11.5px", color: "#94a3b8" }}>
            등록된 조건 분기가 없습니다. [+ 조건 추가]를 눌러 값에 따른 이미지·텍스트 변화를 지정하세요.
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            {cfg.rules.map((rule, idx) => (
              <div
                key={rule.id || idx}
                style={{
                  padding: "8px",
                  borderRadius: "6px",
                  background: "rgba(15,23,42,.55)",
                  border: "1px solid rgba(255,255,255,.1)",
                  display: "flex",
                  flexDirection: "column",
                  gap: "6px"
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                  <span className="mb-st-badge">#{idx + 1}</span>
                  <select
                    className="mb-st-select"
                    disabled={isSaving}
                    value={rule.op}
                    onChange={(e) =>
                      handleUpdateRule(idx, (r) => ({
                        ...r,
                        op: e.target.value as SubscriberMatchOp
                      }))
                    }
                  >
                    {MATCH_OP_LABELS.map((item) => (
                      <option key={item.op} value={item.op}>
                        {item.label}
                      </option>
                    ))}
                  </select>

                  <input
                    className="mb-st-input"
                    style={{ width: rule.op === "between" ? "76px" : "120px" }}
                    disabled={isSaving}
                    value={rule.expected}
                    onChange={(e) =>
                      handleUpdateRule(idx, (r) => ({ ...r, expected: e.target.value }))
                    }
                    placeholder={rule.op === "between" ? "최소" : "비교값"}
                  />

                  {rule.op === "between" && (
                    <>
                      <span style={{ fontSize: "11px", color: "#94a3b8" }}>~</span>
                      <input
                        className="mb-st-input"
                        style={{ width: "76px" }}
                        disabled={isSaving}
                        value={rule.expectedMax ?? ""}
                        onChange={(e) =>
                          handleUpdateRule(idx, (r) => ({ ...r, expectedMax: e.target.value }))
                        }
                        placeholder="최대"
                      />
                    </>
                  )}

                  <div style={{ marginLeft: "auto", display: "flex", gap: "4px" }}>
                    <button
                      type="button"
                      className="mb-st-btn"
                      style={{ padding: "2px 6px" }}
                      disabled={isSaving || idx === 0}
                      onClick={() => handleMoveRule(idx, -1)}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="mb-st-btn"
                      style={{ padding: "2px 6px" }}
                      disabled={isSaving || idx === cfg.rules.length - 1}
                      onClick={() => handleMoveRule(idx, 1)}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      className="mb-st-btn"
                      style={{ padding: "2px 6px", color: "#fca5a5" }}
                      disabled={isSaving}
                      onClick={() => handleDeleteRule(idx)}
                    >
                      삭제
                    </button>
                  </div>
                </div>

                <PatchFieldsEditor
                  tokenType={tokenType}
                  patch={rule.patch || {}}
                  characterFaces={characterFaces}
                  disabled={isSaving}
                  onPickImage={pickImageFn}
                  onChange={(nextPatch) =>
                    handleUpdateRule(idx, (r) => ({ ...r, patch: nextPatch }))
                  }
                />
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Default 상태 */}
      <div className="mb-st-card" style={{ gap: "6px" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <span style={{ fontSize: "12px", fontWeight: 700, color: "#cbd5e1" }}>
            기본 상태 (어떤 조건에도 해당하지 않을 때)
          </span>
          {cfg.defaultPatch && (
            <button
              type="button"
              className="mb-st-btn"
              style={{ padding: "2px 7px", fontSize: "11px" }}
              disabled={isSaving}
              onClick={() => updateConfig({ defaultPatch: undefined })}
            >
              기본 상태 비우기
            </button>
          )}
        </div>
        <PatchFieldsEditor
          tokenType={tokenType}
          patch={cfg.defaultPatch || {}}
          characterFaces={characterFaces}
          disabled={isSaving}
          onPickImage={pickImageFn}
          onChange={(nextDefault) =>
            updateConfig({
              defaultPatch: Object.keys(nextDefault).length > 0 ? nextDefault : undefined
            })
          }
        />
      </div>
    </div>
  )
}
