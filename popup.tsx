import { useEffect, useRef, useState } from "react"

import { useStorage } from "@plasmohq/storage/hook"

import {
  AI_PROVIDER_GROUPS,
  DEFAULT_GM_CHARACTER_NAME,
  DEFAULT_GM_SYSTEM_PROMPT,
  DEFAULT_NPC_SYSTEM_PROMPT,
  getProviderGroup,
  LM_STUDIO_DEFAULT_ENDPOINT,
  resolveProviderAndModel,
  validateLocalEndpoint
} from "~utils/ai-models"
import type { AiProviderId } from "~utils/types"

// ==========================================
// 1. 간단한 마크다운 렌더러 (별도 라이브러리 없이 구현)
// ==========================================
function MarkdownText({ text }: { text: string }) {
  const renderLine = (line: string) => {
    const html = line
      .replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>")
      .replace(/\*(.*?)\*/g, "<em>$1</em>")
      .replace(
        /`(.*?)`/g,
        '<code style="background:rgba(0,0,0,0.08);padding:2px 4px;border-radius:4px;font-family:monospace;font-size:0.9em">$1</code>'
      )
    return <span dangerouslySetInnerHTML={{ __html: html }} />
  }

  // ✨ 수정된 부분: 정규식을 사용해 실제 줄바꿈(\n)과 문자열("\\n")을 모두 잡아냅니다.
  return (
    <div style={{ lineHeight: "1.5", fontSize: "12px", wordBreak: "keep-all" }}>
      {text.split(/\\n|\n/).map((line, i) => (
        <div key={i} style={{ minHeight: line ? "auto" : "0.5em" }}>
          {renderLine(line)}
        </div>
      ))}
    </div>
  )
}
// ==========================================
// 2. 호버 & 클릭(고정) 툴팁 아이콘 컴포넌트 (전체 창 기준 좌측 정렬)
// ==========================================
function InfoPopover({ text }: { text: string }) {
  const [isHovered, setIsHovered] = useState(false)
  const [isPinned, setIsPinned] = useState(false)
  const [rect, setRect] = useState<DOMRect | null>(null)
  const popoverRef = useRef<HTMLDivElement>(null)

  // 외부 클릭 시 고정 해제
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (
        popoverRef.current &&
        !popoverRef.current.contains(e.target as Node)
      ) {
        setIsPinned(false)
      }
    }
    if (isPinned) document.addEventListener("mousedown", handleClickOutside)
    return () => document.removeEventListener("mousedown", handleClickOutside)
  }, [isPinned])

  // 마우스를 올릴 때마다 현재 아이콘의 정확한 화면 좌표를 계산하여 저장합니다.
  const handleMouseEnter = (e: React.MouseEvent) => {
    setRect(e.currentTarget.getBoundingClientRect())
    setIsHovered(true)
  }

  const handleTogglePin = (e: React.MouseEvent) => {
    if (!isPinned) setRect(e.currentTarget.getBoundingClientRect())
    setIsPinned(!isPinned)
  }

  const show = isHovered || isPinned
  // 팝업창 상단 여유 공간이 150px 이하이면 말풍선이 아래로 열립니다.
  const isTop = rect ? rect.top >= 150 : true

  // ✨ 핵심 계산 로직
  // 팝업창의 기본 padding이 16px이므로, 말풍선이 화면 왼쪽 끝(16px 여백)에 딱 맞도록
  // 아이콘의 현재 위치(rect.left)만큼 반대로 당겨줍니다.
  const leftOffset = rect ? -(rect.left - 16) : 0

  // 말풍선 본체를 당긴 만큼, 꼬리는 다시 오른쪽으로 밀어서 아이콘 중앙(rect.width / 2)을 가리키게 합니다. (-4는 꼬리 크기의 절반)
  const tailLeft = rect ? rect.left - 16 + rect.width / 2 - 4 : 20

  return (
    <div
      ref={popoverRef}
      style={{
        position: "relative",
        display: "inline-flex",
        alignItems: "center"
      }}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={() => setIsHovered(false)}>
      <button
        onClick={handleTogglePin}
        style={{
          background: "none",
          border: "none",
          cursor: "pointer",
          padding: "0 4px",
          color: isPinned ? "#4A90E2" : "#999",
          fontSize: "14px",
          transition: "color 0.2s",
          display: "flex",
          alignItems: "center"
        }}
        title="설명 보기">
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round">
          <circle cx="12" cy="12" r="10"></circle>
          <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"></path>
          <line x1="12" y1="17" x2="12.01" y2="17"></line>
        </svg>
      </button>

      {show && rect && (
        <div
          style={{
            position: "absolute",
            ...(isTop
              ? { bottom: "calc(100% + 8px)" }
              : { top: "calc(100% + 8px)" }),
            // 계산된 오프셋을 적용하여 전체 창의 왼쪽 16px 여백에 딱 맞춥니다.
            left: `${leftOffset}px`,
            width: "308px", // 전체 너비(340px) - 양쪽 여백(32px)
            boxSizing: "border-box", // 패딩이 너비에 포함되도록 설정하여 삐져나가지 않게 함
            backgroundColor: "#2c3e50",
            color: "#ecf0f1",
            padding: "10px 12px",
            borderRadius: "8px",
            boxShadow: "0 4px 12px rgba(0,0,0,0.15)",
            zIndex: 100,
            cursor: "default"
          }}>
          {/* 말풍선 꼬리 */}
          <div
            style={{
              position: "absolute",
              ...(isTop ? { bottom: "-4px" } : { top: "-4px" }),
              // 꼬리는 정확히 원래의 아이콘(물음표) 중앙을 가리킵니다.
              left: `${tailLeft}px`,
              width: "8px",
              height: "8px",
              backgroundColor: "#2c3e50",
              transform: "rotate(45deg)"
            }}
          />
          <MarkdownText text={text} />
        </div>
      )}
    </div>
  )
}
// ==========================================
// 3. 개별 기능 토글 스위치 컴포넌트
// ==========================================
function FeatureToggle({
  id,
  label,
  description,
  onToggle,
  onSettingsClick
}: {
  id: string
  label: string
  description?: string
  onToggle: () => void
  onSettingsClick?: () => void
}) {
  const [enabled, setEnabled] = useStorage(`feature:${id}`, true)

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setEnabled(e.target.checked)
    onToggle() // 변경 사항 발생 알림
  }

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        padding: "12px 14px",
        borderBottom: "1px solid #f0f0f0",
        backgroundColor: enabled ? "#ffffff" : "#fafafa",
        transition: "background-color 0.2s"
      }}>
      <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
        <div
          style={{
            fontWeight: "600",
            fontSize: "14px",
            color: enabled ? "#2c3e50" : "#95a5a6",
            transition: "color 0.2s"
          }}>
          {label}
        </div>
        {description && <InfoPopover text={description} />}
      </div>

      {/* 설정 버튼 및 토글 스위치 영역 */}
      <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
        {onSettingsClick && (
          <button
            onClick={onSettingsClick}
            title="세부 설정"
            style={{
              background: "none",
              border: "none",
              cursor: "pointer",
              padding: "4px",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              color: "#64748b",
              borderRadius: "4px",
              transition: "background 0.2s"
            }}
            onMouseEnter={e => e.currentTarget.style.background = "#e2e8f0"}
            onMouseLeave={e => e.currentTarget.style.background = "none"}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="3"></circle>
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path>
            </svg>
          </button>
        )}

        {/* iOS 스타일 토글 스위치 */}
        <label
          style={{
            position: "relative",
            display: "inline-block",
            width: "44px",
            height: "24px",
            cursor: "pointer",
            flexShrink: 0
          }}>
          <input
            type="checkbox"
            checked={enabled}
            onChange={handleChange}
            style={{ opacity: 0, width: 0, height: 0 }}
          />
          <div
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              backgroundColor: enabled ? "#4A90E2" : "#cbd5e1",
              borderRadius: "24px",
              transition: "0.3s"
            }}>
            <div
              style={{
                position: "absolute",
                height: "20px",
                width: "20px",
                left: enabled ? "22px" : "2px",
                bottom: "2px",
                backgroundColor: "white",
                borderRadius: "50%",
                transition: "0.3s",
                boxShadow: "0 2px 4px rgba(0,0,0,0.2)"
              }}
            />
          </div>
        </label>
      </div>
    </div>
  )
}

// ==========================================
// 4. AI 세부 설정 컴포넌트
// ==========================================
function AiSettingsView({ onBack }: { onBack: () => void }) {
  const [apiKeys, setApiKeys] = useState<Record<string, string>>({})
  const [systemPrompt, setSystemPrompt] = useState(DEFAULT_NPC_SYSTEM_PROMPT)
  const [gmSystemPrompt, setGmSystemPrompt] = useState(DEFAULT_GM_SYSTEM_PROMPT)
  const [gmCharacterName, setGmCharacterName] = useState(DEFAULT_GM_CHARACTER_NAME)
  const [promptTab, setPromptTab] = useState<"npc" | "gm">("npc")
  const [provider, setProvider] = useState<AiProviderId>("openai")
  const [model, setModel] = useState("gpt-5.4-mini")
  const [localEndpoint, setLocalEndpoint] = useState(LM_STUDIO_DEFAULT_ENDPOINT)
  const [localModel, setLocalModel] = useState("")
  const [fetchedLocalModels, setFetchedLocalModels] = useState<string[]>([])
  const [localStatus, setLocalStatus] = useState<{ ok: boolean; msg: string } | null>(null)
  const [isFetchingLocal, setIsFetchingLocal] = useState(false)
  const [historyCount, setHistoryCount] = useState(30)
  const [geminiSafetyOff, setGeminiSafetyOff] = useState(true)

  const [backup, setBackup] = useState<any>(null)

  const fetchLocalModels = (endpointInput: string, silent = false) => {
    const check = validateLocalEndpoint(endpointInput)
    if (!check.ok) {
      if (!silent) setLocalStatus({ ok: false, msg: check.error })
      return
    }

    if (!silent) {
      setIsFetchingLocal(true)
      setLocalStatus(null)
    }

    chrome.runtime.sendMessage(
      {
        type: "AI_FETCH_LOCAL_MODELS",
        payload: {
          localEndpoint: check.baseUrl,
          apiKey: apiKeys["local"] || ""
        }
      },
      (res) => {
        if (!silent) setIsFetchingLocal(false)
        if (chrome.runtime.lastError) {
          if (!silent) {
            setLocalStatus({
              ok: false,
              msg: chrome.runtime.lastError.message || "연결 확인 실패"
            })
          }
          return
        }
        if (!res?.ok) {
          if (!silent) {
            setLocalStatus({ ok: false, msg: res?.error || "모델 조회 실패" })
          }
          return
        }

        const list: string[] = Array.isArray(res.models) ? res.models : []
        setFetchedLocalModels(list)
        if (!silent && res.normalizedEndpoint) {
          setLocalEndpoint(res.normalizedEndpoint)
        }
        if (list.length > 0) {
          setLocalModel((prev) => (prev ? prev : list[0]))
        }
        if (!silent) {
          setLocalStatus({
            ok: true,
            msg:
              list.length > 0
                ? `연결 성공 (${list.length}개 모델 확인됨)`
                : "서버 연결됨 (로드된 모델 없음)"
          })
        }
      }
    )
  }

  useEffect(() => {
    chrome.storage.local.get("ai_settings_global", (res) => {
      const data = res["ai_settings_global"]
      if (data) {
        const keys = data.apiKeys || {}
        if (data.apiKey && !keys["openai"]) {
          keys["openai"] = data.apiKey
        }
        const prompt = data.systemPrompt || DEFAULT_NPC_SYSTEM_PROMPT
        const gmPrompt = data.gmSystemPrompt || DEFAULT_GM_SYSTEM_PROMPT
        const gmCharName =
          data.gmCharacterName !== undefined
            ? data.gmCharacterName
            : DEFAULT_GM_CHARACTER_NAME
        const resolved = resolveProviderAndModel(data)
        const cloudModel =
          resolved.provider === "local"
            ? data.model || "gpt-5.4-mini"
            : resolved.model
        const savedLocalEndpoint =
          data.localEndpoint || LM_STUDIO_DEFAULT_ENDPOINT
        const savedLocalModel = data.localModel || ""
        const hc = data.historyCount ?? 30
        const safetyOff = data.geminiSafetyOff ?? true

        setApiKeys(keys)
        setSystemPrompt(prompt)
        setGmSystemPrompt(gmPrompt)
        setGmCharacterName(gmCharName)
        setProvider(resolved.provider)
        setModel(cloudModel)
        setLocalEndpoint(savedLocalEndpoint)
        setLocalModel(savedLocalModel)
        setHistoryCount(hc)
        setGeminiSafetyOff(safetyOff)

        setBackup({
          apiKeys: keys,
          systemPrompt: prompt,
          gmSystemPrompt: gmPrompt,
          gmCharacterName: gmCharName,
          provider: resolved.provider,
          model: cloudModel,
          localEndpoint: savedLocalEndpoint,
          localModel: savedLocalModel,
          historyCount: hc,
          geminiSafetyOff: safetyOff
        })

        if (resolved.provider === "local") {
          fetchLocalModels(savedLocalEndpoint, true)
        }
      } else {
        setBackup({
          apiKeys: {},
          systemPrompt: DEFAULT_NPC_SYSTEM_PROMPT,
          gmSystemPrompt: DEFAULT_GM_SYSTEM_PROMPT,
          gmCharacterName: DEFAULT_GM_CHARACTER_NAME,
          provider: "openai" as AiProviderId,
          model: "gpt-5.4-mini",
          localEndpoint: LM_STUDIO_DEFAULT_ENDPOINT,
          localModel: "",
          historyCount: 30,
          geminiSafetyOff: true
        })
      }
    })
  }, [])

  useEffect(() => {
    if (backup !== null) {
      chrome.storage.local.set({
        ai_settings_global: {
          apiKeys,
          provider,
          model,
          localEndpoint,
          localModel,
          systemPrompt,
          gmSystemPrompt,
          gmCharacterName,
          historyCount,
          geminiSafetyOff,
          apiKey: apiKeys["openai"] || ""
        }
      })
    }
  }, [
    apiKeys,
    provider,
    model,
    localEndpoint,
    localModel,
    systemPrompt,
    gmSystemPrompt,
    gmCharacterName,
    historyCount,
    geminiSafetyOff,
    backup
  ])

  const handleCancel = () => {
    if (backup) {
      setApiKeys(backup.apiKeys)
      setSystemPrompt(backup.systemPrompt)
      setGmSystemPrompt(backup.gmSystemPrompt ?? DEFAULT_GM_SYSTEM_PROMPT)
      setGmCharacterName(
        backup.gmCharacterName !== undefined
          ? backup.gmCharacterName
          : DEFAULT_GM_CHARACTER_NAME
      )
      setProvider(backup.provider)
      setModel(backup.model)
      setLocalEndpoint(backup.localEndpoint || LM_STUDIO_DEFAULT_ENDPOINT)
      setLocalModel(backup.localModel || "")
      setLocalStatus(null)
      setHistoryCount(backup.historyCount)
      setGeminiSafetyOff(backup.geminiSafetyOff ?? true)
    }
  }

  const handleResetToDefault = () => {
    if (!confirm("NPC/GM 시스템 프롬프트와 옵션을 모두 기본값으로 초기화하시겠습니까?")) return
    setSystemPrompt(DEFAULT_NPC_SYSTEM_PROMPT)
    setGmSystemPrompt(DEFAULT_GM_SYSTEM_PROMPT)
    setGmCharacterName(DEFAULT_GM_CHARACTER_NAME)
    setLocalEndpoint(LM_STUDIO_DEFAULT_ENDPOINT)
    setLocalStatus(null)
    setHistoryCount(30)
    setGeminiSafetyOff(true)
  }

  const handleResetCurrentPrompt = () => {
    const modeLabel = promptTab === "npc" ? "NPC 모드" : "GM 모드"
    if (!confirm(`${modeLabel} 시스템 프롬프트를 기본값으로 복원하시겠습니까?`)) return
    if (promptTab === "npc") {
      setSystemPrompt(DEFAULT_NPC_SYSTEM_PROMPT)
    } else {
      setGmSystemPrompt(DEFAULT_GM_SYSTEM_PROMPT)
    }
  }

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = (ev) => {
      const text = ev.target?.result
      if (typeof text === "string") {
        if (promptTab === "npc") {
          setSystemPrompt(text)
        } else {
          setGmSystemPrompt(text)
        }
      }
    }
    reader.readAsText(file)
    e.target.value = ""
  }

  const currentGroup = getProviderGroup(provider)
  const localEndpointCheck = validateLocalEndpoint(localEndpoint)

  const handleProviderChange = (newProvider: AiProviderId) => {
    setProvider(newProvider)
    setLocalStatus(null)
    if (newProvider === "local") {
      fetchLocalModels(localEndpoint, true)
    } else {
      setModel(getProviderGroup(newProvider).defaultModel)
    }
  }

  const handleApiKeyChange = (val: string) => {
    setApiKeys((prev) => ({ ...prev, [provider]: val }))
  }

  const activePromptValue = promptTab === "npc" ? systemPrompt : gmSystemPrompt
  const handleActivePromptChange = (val: string) => {
    if (promptTab === "npc") {
      setSystemPrompt(val)
    } else {
      setGmSystemPrompt(val)
    }
  }

  return (
    <div style={{ padding: "16px", display: "flex", flexDirection: "column", height: "100%" }}>
      {/* 뒤로가기 헤더 */}
      <div style={{ display: "flex", alignItems: "center", marginBottom: "16px" }}>
        <button
          onClick={onBack}
          style={{
            background: "none", border: "none", cursor: "pointer",
            fontSize: "16px", color: "#64748b", padding: "0 8px 0 0"
          }}
        >
          ← 뒤로
        </button>
        <h3 style={{ margin: 0, fontSize: "16px", fontWeight: "600", color: "#1e293b" }}>
          AI 채팅 설정 (NPC / GM)
        </h3>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
        {/* 1단 메뉴: 프로바이더 & 메시지 수 */}
        <div style={{ display: "flex", gap: "10px" }}>
          <div style={{ flex: 1 }}>
            <label style={{ display: "block", fontSize: "13px", fontWeight: "600", marginBottom: "6px" }}>
              AI 제공자 (프로바이더)
            </label>
            <select
              value={provider}
              onChange={(e) => handleProviderChange(e.target.value as AiProviderId)}
              style={{ width: "100%", padding: "8px", borderRadius: "6px", border: "1px solid #cbd5e1", boxSizing: "border-box" }}
            >
              {AI_PROVIDER_GROUPS.map((g) => (
                <option key={g.id} value={g.id}>{g.name}</option>
              ))}
            </select>
          </div>
          <div style={{ width: "86px" }}>
            <label style={{ display: "block", fontSize: "13px", fontWeight: "600", marginBottom: "6px" }}>
              메시지 수
            </label>
            <input
              type="number"
              min={1}
              max={100}
              value={historyCount}
              onChange={(e) => setHistoryCount(Number(e.target.value))}
              style={{ width: "100%", padding: "8px", borderRadius: "6px", border: "1px solid #cbd5e1", boxSizing: "border-box" }}
            />
          </div>
        </div>

        {provider === "local" ? (
          <>
            {/* 로컬 AI 엔드포인트 (LM Studio 프리셋) */}
            <div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px" }}>
                <label style={{ fontSize: "13px", fontWeight: "600" }}>
                  로컬 엔드포인트
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setLocalEndpoint(LM_STUDIO_DEFAULT_ENDPOINT)
                    setLocalStatus(null)
                  }}
                  style={{
                    background: "#f1f5f9",
                    border: "1px solid #cbd5e1",
                    borderRadius: "4px",
                    fontSize: "11px",
                    color: "#334155",
                    cursor: "pointer",
                    padding: "2px 6px"
                  }}
                  title="LM Studio 기본 주소(http://127.0.0.1:1234/v1)로 설정"
                >
                  LM Studio 프리셋
                </button>
              </div>
              <input
                type="text"
                value={localEndpoint}
                onChange={(e) => {
                  setLocalEndpoint(e.target.value)
                  setLocalStatus(null)
                }}
                placeholder={LM_STUDIO_DEFAULT_ENDPOINT}
                style={{
                  width: "100%",
                  padding: "8px",
                  borderRadius: "6px",
                  border: `1px solid ${localEndpointCheck.ok ? "#cbd5e1" : "#ef4444"}`,
                  boxSizing: "border-box"
                }}
              />
              <div
                style={{
                  fontSize: "11px",
                  color: localEndpointCheck.ok ? "#64748b" : "#ef4444",
                  marginTop: "4px",
                  lineHeight: "1.35"
                }}
              >
                {localEndpointCheck.ok
                  ? "localhost / 127.0.0.1 만 지원 · LM Studio에서 CORS 허용 필요"
                  : localEndpointCheck.error}
              </div>
            </div>

            {/* 로컬 모델 선택 / 불러오기 */}
            <div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px" }}>
                <label style={{ fontSize: "13px", fontWeight: "600" }}>
                  로컬 모델
                </label>
                <button
                  type="button"
                  disabled={isFetchingLocal || !localEndpointCheck.ok}
                  onClick={() => fetchLocalModels(localEndpoint, false)}
                  style={{
                    background: "none",
                    border: "none",
                    fontSize: "12px",
                    color: isFetchingLocal || !localEndpointCheck.ok ? "#94a3b8" : "#2563eb",
                    cursor: isFetchingLocal || !localEndpointCheck.ok ? "default" : "pointer",
                    textDecoration: "underline",
                    padding: 0
                  }}
                >
                  {isFetchingLocal ? "조회 중..." : "모델 불러오기"}
                </button>
              </div>

              {fetchedLocalModels.length > 0 && (
                <select
                  value={fetchedLocalModels.includes(localModel) ? localModel : ""}
                  onChange={(e) => {
                    if (e.target.value) setLocalModel(e.target.value)
                  }}
                  style={{
                    width: "100%",
                    padding: "8px",
                    borderRadius: "6px",
                    border: "1px solid #cbd5e1",
                    boxSizing: "border-box",
                    marginBottom: "6px"
                  }}
                >
                  {!fetchedLocalModels.includes(localModel) && (
                    <option value="">불러온 모델 목록에서 선택...</option>
                  )}
                  {fetchedLocalModels.map((id) => (
                    <option key={id} value={id}>
                      {id}
                    </option>
                  ))}
                </select>
              )}

              <input
                type="text"
                value={localModel}
                onChange={(e) => setLocalModel(e.target.value)}
                placeholder="비워두면 로드된 첫 번째 모델 자동 사용"
                style={{
                  width: "100%",
                  padding: "8px",
                  borderRadius: "6px",
                  border: "1px solid #cbd5e1",
                  boxSizing: "border-box"
                }}
              />

              {localStatus && (
                <div
                  style={{
                    fontSize: "11px",
                    color: localStatus.ok ? "#059669" : "#ef4444",
                    marginTop: "4px",
                    lineHeight: "1.35"
                  }}
                >
                  {localStatus.ok ? `✅ ${localStatus.msg}` : `❌ ${localStatus.msg}`}
                </div>
              )}
            </div>
          </>
        ) : (
          <>
            {/* 2단 메뉴: 선택된 프로바이더의 세부 모델 */}
            <div>
              <label style={{ display: "block", fontSize: "13px", fontWeight: "600", marginBottom: "6px" }}>
                세부 모델 선택
              </label>
              <select
                value={model}
                onChange={(e) => setModel(e.target.value)}
                style={{ width: "100%", padding: "8px", borderRadius: "6px", border: "1px solid #cbd5e1", boxSizing: "border-box" }}
              >
                {currentGroup.models.map((m) => (
                  <option key={m.id} value={m.id}>{m.name}</option>
                ))}
              </select>
            </div>

            {/* 선택된 프로바이더의 API 키 */}
            <div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px" }}>
                <label style={{ fontSize: "13px", fontWeight: "600" }}>
                  {currentGroup.name} API 키
                </label>
                <button
                  onClick={() => {
                    if (confirm("모든 제공자의 API 키를 삭제하시겠습니까?")) setApiKeys({})
                  }}
                  style={{ background: "none", border: "none", fontSize: "12px", color: "#ef4444", cursor: "pointer", textDecoration: "underline", padding: 0 }}
                >
                  키 전체 삭제
                </button>
              </div>
              <input
                type="password"
                value={apiKeys[provider] || ""}
                onChange={(e) => handleApiKeyChange(e.target.value)}
                placeholder={`${currentGroup.name} API Key (${currentGroup.keyPlaceholder})`}
                style={{ width: "100%", padding: "8px", borderRadius: "6px", border: "1px solid #cbd5e1", boxSizing: "border-box" }}
              />
            </div>
          </>
        )}

        {/* GM 역할 캐릭터 이름 지정 */}
        <div>
          <label style={{ display: "block", fontSize: "13px", fontWeight: "600", marginBottom: "6px" }}>
            GM 역할 캐릭터 이름
          </label>
          <input
            type="text"
            value={gmCharacterName}
            onChange={(e) => setGmCharacterName(e.target.value)}
            placeholder="예: GM (쉼표로 여러 개 등록 가능: GM, KP)"
            style={{ width: "100%", padding: "8px", borderRadius: "6px", border: "1px solid #cbd5e1", boxSizing: "border-box" }}
          />
          <div style={{ fontSize: "11px", color: "#64748b", marginTop: "4px", lineHeight: "1.35" }}>
            현재 발화 캐릭터가 위 이름과 일치하면 GM 모드로 동작합니다. (쉼표로 구분해 여러 이름 지정 가능)
          </div>
        </div>

        {/* 시스템 프롬프트 (NPC 모드 / GM 모드 탭 분리) */}
        <div>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px" }}>
            <label style={{ fontSize: "13px", fontWeight: "600" }}>
              시스템 프롬프트
            </label>
            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <button
                type="button"
                onClick={handleResetCurrentPrompt}
                style={{
                  background: "none",
                  border: "none",
                  fontSize: "11px",
                  color: "#64748b",
                  cursor: "pointer",
                  textDecoration: "underline",
                  padding: 0
                }}
                title="현재 선택된 모드의 프롬프트만 기본값으로 되돌립니다"
              >
                현재 탭 기본값
              </button>
              <label
                style={{ cursor: "pointer", display: "flex", alignItems: "center", color: "#64748b" }}
                title={`${promptTab === "npc" ? "NPC" : "GM"} 프롬프트 파일 업로드 (.txt, .md)`}
              >
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
                  <polyline points="17 8 12 3 7 8"></polyline>
                  <line x1="12" y1="3" x2="12" y2="15"></line>
                </svg>
                <input type="file" accept=".txt,.md" style={{ display: "none" }} onChange={handleFileUpload} />
              </label>
            </div>
          </div>

          <div
            style={{
              display: "flex",
              backgroundColor: "#f1f5f9",
              padding: "3px",
              borderRadius: "6px",
              marginBottom: "8px",
              gap: "4px"
            }}
          >
            <button
              type="button"
              onClick={() => setPromptTab("npc")}
              style={{
                flex: 1,
                padding: "6px 8px",
                fontSize: "12px",
                fontWeight: promptTab === "npc" ? "600" : "500",
                borderRadius: "4px",
                border: "none",
                cursor: "pointer",
                backgroundColor: promptTab === "npc" ? "#ffffff" : "transparent",
                color: promptTab === "npc" ? "#0f172a" : "#64748b",
                boxShadow: promptTab === "npc" ? "0 1px 2px rgba(0,0,0,0.08)" : "none",
                transition: "all 0.15s"
              }}
            >
              NPC 모드
            </button>
            <button
              type="button"
              onClick={() => setPromptTab("gm")}
              style={{
                flex: 1,
                padding: "6px 8px",
                fontSize: "12px",
                fontWeight: promptTab === "gm" ? "600" : "500",
                borderRadius: "4px",
                border: "none",
                cursor: "pointer",
                backgroundColor: promptTab === "gm" ? "#ffffff" : "transparent",
                color: promptTab === "gm" ? "#0f172a" : "#64748b",
                boxShadow: promptTab === "gm" ? "0 1px 2px rgba(0,0,0,0.08)" : "none",
                transition: "all 0.15s"
              }}
            >
              GM 모드
            </button>
          </div>

          <textarea
            value={activePromptValue}
            onChange={(e) => handleActivePromptChange(e.target.value)}
            placeholder={
              promptTab === "npc"
                ? "NPC 연기 시 AI에게 부여할 역할, 대사 형식, 제약 조건 등을 적어주세요."
                : "GM 진행 시 AI에게 부여할 장면 묘사 방식, 판정 원칙, 문체 등을 적어주세요."
            }
            style={{ width: "100%", height: "150px", padding: "8px", borderRadius: "6px", border: "1px solid #cbd5e1", boxSizing: "border-box", resize: "none" }}
          />
        </div>

        <div style={{ display: "flex", justifyContent: "space-between", marginTop: "4px" }}>
          <button
            onClick={handleResetToDefault}
            style={{ padding: "8px 12px", borderRadius: "6px", border: "1px solid #ef4444", color: "#ef4444", background: "none", cursor: "pointer", fontSize: "13px" }}
          >
            전체 초기화
          </button>
          <button
            onClick={handleCancel}
            style={{ padding: "8px 16px", borderRadius: "6px", border: "1px solid #cbd5e1", color: "#64748b", background: "none", cursor: "pointer", fontSize: "13px", fontWeight: "600", transition: "background 0.2s" }}
          >
            취소 (되돌리기)
          </button>
        </div>
      </div>
    </div>
  )
}

// ==========================================
// 5. 메인 팝업 앱
// ==========================================
export default function IndexPopup() {
  const [hasChanged, setHasChanged] = useState(false)
  const [showAiSettings, setShowAiSettings] = useState(false)

  const handleSettingsChange = () => {
    setHasChanged(true)
  }

  if (showAiSettings) {
    return (
      <div style={{ width: "340px", fontFamily: "Pretendard, -apple-system, BlinkMacSystemFont, system-ui, sans-serif", backgroundColor: "#fff", minHeight: "450px" }}>
        <AiSettingsView onBack={() => setShowAiSettings(false)} />
      </div>
    )
  }

  return (
    <div
      style={{
        width: "340px",
        fontFamily:
          "Pretendard, -apple-system, BlinkMacSystemFont, system-ui, sans-serif",
        backgroundColor: "#fff"
      }}>
      {/* 헤더 */}
      <div
        style={{
          padding: "16px",
          backgroundColor: "#f8fafc",
          borderBottom: "1px solid #e2e8f0",
          display: "flex",
          alignItems: "center",
          gap: "8px"
        }}>
        <span style={{ fontSize: "20px" }}>
          {process.env.PLASMO_PUBLIC_MAJOR_BATTLE === "true" ? "📡" : "❤️"}
        </span>
        <h2
          style={{
            margin: 0,
            fontSize: "16px",
            fontWeight: "700",
            color: "#1e293b"
          }}>
          {process.env.PLASMO_PUBLIC_MAJOR_BATTLE === "true"
            ? "Major Battle Helper"
            : "CCFolia LOVER"}
        </h2>
      </div>

      {/* 설정 목록 */}
      <div style={{ display: "flex", flexDirection: "column" }}>
        {process.env.PLASMO_PUBLIC_MAJOR_BATTLE === "true" && (
          <FeatureToggle
            id="major-battle"
            label="메이저배틀 모드"
            description={
              "**메이저배틀** 룰에 맞춘 주사위 판정 봇 기능을 활성화합니다.\n\n`{S}`: 지난 주사위의 성공도\n`{S.#}`: 지난 주사위 판정의 성공한 개체수\n`/battle`: 전투 초기화 명령어\n`/dmg [*캐릭터*] **피해량** x**횟수** **타입**`: 데미지 주기\n(피해 타입 예시: 충격, 관통, 방사)\n`/u [**캐릭터**] **유닛 수**`: 유닛 수 설정\n(유닛 수 앞에 +/-가 붙으면 증감 모드)"
            }
            onToggle={handleSettingsChange}
          />
        )}
        <FeatureToggle
          id="bulk-drag"
          label="다중 토큰 제어"
          description={
            "휠 클릭 드래그로 토큰을 다중 선택합니다.\n현재 복사와 삭제는 스크린 패널과 마커 패널에만 적용됩니다.\n\n* `Ctrl+휠 드래그`: 선택 범위 추가\n* `Shift+휠 드래그`: 선택 범위 제외\n* `Ctrl+C`: 복사\n* `Delete`: 삭제"
          }
          onToggle={handleSettingsChange}
        />
        <FeatureToggle
          id="struct-manager"
          label="보드 구조체 & 룰 자동화"
          description={
            "보드 위의 토큰들을 묶어 관리하는 **구조체**, 꼬리표를 붙이는 **태그**, 조건에 따라 자동으로 동작하는 **트리거** 엔진을 켭니다.\n\n* 코코포리아 상단 헤더에 **구조체 관리(🧩)** 버튼 표시\n* 토큰 다중 선택 우클릭 메뉴에 **'구조체로 등록...'** 추가\n* 태그 시스템 및 규칙 자동화 트리거 활성화"
          }
          onToggle={handleSettingsChange}
        />
        <FeatureToggle
          id="alt-click"
          label="향상된 마우스 액션"
          description={
            "`Ctrl + 좌클릭`: 핑\n`Alt + 좌클릭`: 캐릭터 토큰 클릭시 채팅창에 해당 캐릭터의 이름이 `[캐릭터]`로 입력됩니다.\n`E (토큰 위에서)`: 이미지가 확대됩니다."
          }
          onToggle={handleSettingsChange}
        />
        <FeatureToggle
          id="clipboard"
          label="커스텀 클립보드"
          description={
            "**스크린 패널**, **마커 패널** 을 클립보드에서 직접 붙여넣을 수 있게 확장합니다."
          }
          onToggle={handleSettingsChange}
        />
        <FeatureToggle
          id="slot-shortcuts"
          label="매크로 슬롯 단축키"
          description={
            "채팅창을 활성화 시킨 상태에서 활성화된 캐릭터를 빠르게 전환합니다.\n\n* `Ctrl + 숫자키(1~0)`: 해당 숫자 슬롯에 캐릭터 저장\n* `Alt + 숫자키(1~0)`: 저장된 슬롯의 캐릭터로 전환"
          }
          onToggle={handleSettingsChange}
        />
        <FeatureToggle
          id="log-pager"
          label="채팅 로그 페이저"
          description={
            "채팅 로그 창 하단에 **페이지 넘기기(Pagination)** 버튼을 추가하여 과거 로그를 쉽게 탐색합니다."
          }
          onToggle={handleSettingsChange}
        />
        <FeatureToggle
          id="chat-input"
          label="채팅창 기능 향상"
          description={
            "채팅창의 사용성을 대폭 올립니다.\n\n* `Ctrl+Enter`: 수식 자동 계산\n+: 덧셈, -:뺄셈, *:곱셈, /:나눗셈\n\\:나눗셈(올림), %: 나머지\n`{변수.max}`: 스테이터스의 최대값\n* `위/아래 방향키`: 입력 히스토리 탐색\n* 괄호 등 기호 자동 완성\n* `/g` 또는 `/ㅎ` **[내용]**: 코코포리아 시스템 메시지 전송\n* 채팅 메시지 위에 마우스를 올려 **삭제 버튼** 표시\n* `/stat` **[캐릭터]** **스테이터스**(=, +, -)**수치**, ...: 스탯 변경\n* `/cap`: 활성화된 캐릭터들의 스테이터스 상한제한\n(최대값이 0인건 처리하지 않음)"
          }
          onToggle={handleSettingsChange}
        />
        <FeatureToggle
          id="more-menu"
          label="향상된 메뉴"
          description={
            "편집창에서, 토큰을 우클릭 했을 때 더 많은 옵션을 지원합니다."
          }
          onToggle={handleSettingsChange}
        />
        <FeatureToggle
          id="face-button"
          label="표정 변경 버튼"
          description={
            "캐릭터의 표정을 바꾸는 버튼을 추가합니다."
          }
          onToggle={handleSettingsChange}
        />
        <FeatureToggle
          id="home-history"
          label="홈 방문 기록"
          description={
            "코코포리아 홈(/home)에 최근 방문했던 방 목록을 표시합니다."
          }
          onToggle={handleSettingsChange}
        />
        <FeatureToggle
          id="ai-chat"
          label="AI NPC / GM 보조"
          description={
            "우측 설정 버튼을 눌러 API 키, GM 캐릭터 이름, NPC/GM 시스템 프롬프트를 설정하면 채팅 입력창에서 NPC 대사 또는 GM 진행 서술을 제안받을 수 있습니다."
          }
          onToggle={handleSettingsChange}
          onSettingsClick={() => setShowAiSettings(true)}
        />
      </div>

      {hasChanged && (
        <div
          style={{
            margin: "16px",
            padding: "12px",
            fontSize: "13px",
            color: "#047857",
            backgroundColor: "#d1fae5",
            border: "1px solid #10b981",
            borderRadius: "8px",
            display: "flex",
            alignItems: "center",
            gap: "8px",
            animation: "fadeIn 0.3s ease-in-out"
          }}>
          <span>💡</span>
          <span style={{ lineHeight: "1.4" }}>
            설정이 변경되었습니다. <br />
            코코포리아 화면을 <b>새로고침(F5)</b> 하시면 적용됩니다.
          </span>
        </div>
      )}

      <style>{`
        @keyframes fadeIn {
          from { opacity: 0; transform: translateY(-5px); }
          to { opacity: 1; transform: translateY(0); }
        }
      `}</style>
    </div>
  )
}
