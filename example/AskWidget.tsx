'use client'

/**
 * AskWidget.tsx — Drop-in AI chat widget for Next.js content sites
 *
 * Features:
 * - Floating pill button (bottom right on desktop, bottom centre on mobile)
 * - Slide-up chat panel
 * - Quick-start topic tiles on open
 * - Session-based question counter with email gate
 * - Typing indicator
 * - Renders markdown responses
 * - "Powered by Claude" badge
 *
 * Usage:
 *   import { AskWidget } from '@/components/AskWidget'
 *   // Add to your root layout:
 *   <AskWidget
 *     config={widgetConfig}
 *     apiEndpoint="/api/chat"
 *   />
 *
 * Customise widgetConfig to match your brand (see AskWidgetConfig type below).
 *
 * Dependencies:
 *   npm install marked
 */

import { useState, useRef, useEffect, useCallback } from 'react'
import { marked } from 'marked'

// ── Types ─────────────────────────────────────────────────────────────────────

export interface QuickTile {
  label: string
  prompt: string
  icon?: React.ReactNode
}

export interface AskWidgetConfig {
  /** Widget title shown in the header */
  title: string
  /** Subtitle shown below title */
  subtitle?: string
  /** URL for the assistant's avatar image */
  avatarUrl?: string
  /** Brand accent colour (used for gradient, borders, buttons) */
  accentColor?: string
  /** Darker shade of accent for gradient end */
  accentColorDark?: string
  /** Input placeholder text */
  inputPlaceholder?: string
  /** Quick-start topic tiles shown before first message */
  quickTiles?: QuickTile[]
  /** Number of free questions before email gate (default: 10) */
  freeQuestions?: number
  /** Email gate headline */
  emailGateTitle?: string
  /** Email gate description */
  emailGateDescription?: string
  /** Email capture API endpoint (optional) */
  emailEndpoint?: string
  /** Footer disclaimer text */
  disclaimer?: string
}

interface Message {
  role: 'user' | 'assistant'
  content: string
}

// ── Session helpers ───────────────────────────────────────────────────────────

function getSessionId(): string {
  if (typeof window === 'undefined') return 'ssr'
  let id = sessionStorage.getItem('widget_session')
  if (!id) {
    id = Math.random().toString(36).slice(2) + Date.now().toString(36)
    sessionStorage.setItem('widget_session', id)
  }
  return id
}

function getQuestionCount(): number {
  if (typeof window === 'undefined') return 0
  return parseInt(sessionStorage.getItem('widget_count') || '0', 10)
}

function incrementQuestionCount(): number {
  const count = getQuestionCount() + 1
  sessionStorage.setItem('widget_count', count.toString())
  return count
}

// ── Component ─────────────────────────────────────────────────────────────────

interface AskWidgetProps {
  config: AskWidgetConfig
  apiEndpoint?: string
}

export function AskWidget({
  config,
  apiEndpoint = '/api/chat',
}: AskWidgetProps) {
  const {
    title,
    subtitle,
    avatarUrl,
    accentColor = '#2563eb',
    accentColorDark = '#1e40af',
    inputPlaceholder = 'Ask anything...',
    quickTiles = [],
    freeQuestions = 10,
    emailGateTitle = `You've used your ${freeQuestions} free questions`,
    emailGateDescription = 'Drop your email to keep going.',
    emailEndpoint,
    disclaimer,
  } = config

  const gradient = `linear-gradient(135deg, ${accentColor} 0%, ${accentColorDark} 100%)`

  const [open, setOpen] = useState(false)
  const [messages, setMessages] = useState<Message[]>([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [questionCount, setQuestionCount] = useState(0)
  const [showEmailGate, setShowEmailGate] = useState(false)
  const [email, setEmail] = useState('')
  const [emailSubmitted, setEmailSubmitted] = useState(false)
  const [emailLoading, setEmailLoading] = useState(false)
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => { setQuestionCount(getQuestionCount()) }, [])
  useEffect(() => { messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' }) }, [messages, loading])
  useEffect(() => {
    if (open && messages.length > 0) {
      setTimeout(() => inputRef.current?.focus(), 300)
    }
  }, [open, messages.length])

  const sendMessage = useCallback(async (content: string) => {
    if (!content.trim() || loading) return

    const newCount = incrementQuestionCount()
    setQuestionCount(newCount)

    const userMessage: Message = { role: 'user', content: content.trim() }
    const updatedMessages = [...messages, userMessage]
    setMessages(updatedMessages)
    setInput('')
    setLoading(true)

    try {
      const res = await fetch(apiEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: updatedMessages, sessionId: getSessionId() }),
      })

      const data = await res.json()

      if (data.error === 'SESSION_LIMIT') {
        setShowEmailGate(true)
        setLoading(false)
        return
      }

      setMessages(prev => [...prev, {
        role: 'assistant',
        content: data.message || 'Something went wrong. Try again.',
      }])

      if (newCount >= freeQuestions && !emailSubmitted) {
        setTimeout(() => setShowEmailGate(true), 1200)
      }
    } catch {
      setMessages(prev => [...prev, {
        role: 'assistant',
        content: 'Connection issue. Please try again.',
      }])
    } finally {
      setLoading(false)
    }
  }, [loading, messages, emailSubmitted, freeQuestions, apiEndpoint])

  const handleEmailSubmit = async () => {
    if (!email || !email.includes('@')) return
    setEmailLoading(true)

    if (emailEndpoint) {
      await fetch(emailEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      })
    }

    setEmailSubmitted(true)
    setEmailLoading(false)
    setShowEmailGate(false)
    sessionStorage.setItem('widget_count', '0')
    setQuestionCount(0)
    setMessages(prev => [...prev, {
      role: 'assistant',
      content: "You're in. Your questions continue — what do you want to know?",
    }])
  }

  const questionsLeft = Math.max(0, freeQuestions - questionCount)
  const showingTiles = messages.length === 0

  return (
    <>
      <style>{`
        .ask-widget-fab {
          position: fixed; z-index: 40;
          bottom: max(64px, env(safe-area-inset-bottom, 0px) + 56px);
          right: 24px;
        }
        @media (max-width: 767px) {
          .ask-widget-fab {
            bottom: calc(env(safe-area-inset-bottom, 0px) + 56px);
            left: 50%; right: auto;
            transform: translateX(-50%);
          }
        }
        @keyframes widget-entrance {
          from { opacity: 0; transform: translateY(12px) scale(0.92); }
          to   { opacity: 1; transform: translateY(0) scale(1); }
        }
        .ask-widget-fab { animation: widget-entrance 0.55s cubic-bezier(0.16,1,0.3,1) 1.2s both; }
      `}</style>

      {/* Floating button */}
      <button
        onClick={() => setOpen(true)}
        className={`ask-widget-fab flex items-center gap-2.5 rounded-full shadow-lg text-white transition-all duration-200 hover:shadow-xl hover:scale-105 ${
          open ? 'opacity-0 pointer-events-none' : 'opacity-100'
        }`}
        style={{ background: gradient, padding: '10px 18px', border: '1px solid rgba(255,255,255,0.12)' }}
        aria-label={`${title} — AI chat`}
      >
        {avatarUrl && (
          <img src={avatarUrl} alt="" className="w-7 h-7 rounded-full object-cover" />
        )}
        <span style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.2 }}>
          <span style={{ fontSize: '13px', fontWeight: 700 }}>{title}</span>
          {subtitle && (
            <span style={{ fontSize: '9px', opacity: 0.75 }}>Powered by Claude</span>
          )}
        </span>
      </button>

      {/* Chat panel */}
      <div
        className={`fixed bottom-0 right-0 z-50 flex flex-col transition-all duration-[350ms] ease-[cubic-bezier(0.16,1,0.3,1)] ${
          open ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-full pointer-events-none'
        }`}
        style={{
          width: 'min(420px, 100vw)',
          height: 'min(680px, 100dvh)',
          borderRadius: '20px 20px 0 0',
          boxShadow: '0 -8px 60px rgba(0,0,0,0.18)',
          background: '#FAFAF8',
          border: '1px solid #e2d9cc',
          borderBottom: 'none',
        }}
      >
        {/* Header */}
        <div
          className="flex items-center gap-3 px-5 py-4 rounded-t-[20px] flex-shrink-0"
          style={{ background: gradient }}
        >
          {avatarUrl && (
            <img src={avatarUrl} alt="" className="w-10 h-10 rounded-full object-cover ring-2 ring-white/20" />
          )}
          <div className="flex-1">
            <p className="text-white font-semibold text-sm">{title}</p>
            {subtitle && <p className="text-white/70 text-xs">{subtitle}</p>}
            <p style={{ fontSize: '9px', color: 'rgba(255,255,255,0.6)', marginTop: '2px' }}>
              Powered by Claude
            </p>
          </div>

          {questionCount > 0 && !emailSubmitted && (
            <div className="flex-shrink-0 text-center mr-1">
              <p className="text-white/60 text-[10px] mb-1">
                {questionsLeft > 0 ? `${questionsLeft} left` : 'Join for more'}
              </p>
              <div className="flex gap-0.5 justify-center">
                {Array.from({ length: freeQuestions }).map((_, i) => (
                  <div key={i} className="w-1.5 h-1.5 rounded-full"
                    style={{ background: i < questionCount ? 'rgba(255,255,255,0.25)' : 'rgba(255,255,255,0.8)' }}
                  />
                ))}
              </div>
            </div>
          )}

          <button
            onClick={() => setOpen(false)}
            className="w-7 h-7 rounded-full flex items-center justify-center text-white/60 hover:text-white hover:bg-white/10 transition-colors"
            aria-label="Close"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
            </svg>
          </button>
        </div>

        {/* Messages */}
        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
          {showingTiles && quickTiles.length > 0 && (
            <div>
              <p className="text-center text-sm font-semibold text-[#1a1a1a] mb-3">
                What do you want to know?
              </p>
              <div className="grid grid-cols-2 gap-2">
                {quickTiles.map(tile => (
                  <button
                    key={tile.label}
                    onClick={() => sendMessage(tile.prompt)}
                    className="flex items-center gap-2 p-3 rounded-xl border border-[#e2d9cc] bg-white hover:shadow-sm transition-all text-left text-xs font-semibold text-[#1a1a1a]"
                  >
                    {tile.icon && <span style={{ color: accentColor }}>{tile.icon}</span>}
                    {tile.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((msg, i) => (
            <div key={i} className={`flex gap-2.5 ${msg.role === 'user' ? 'flex-row-reverse' : 'flex-row'}`}>
              {msg.role === 'assistant' && avatarUrl && (
                <img src={avatarUrl} alt="" className="w-7 h-7 rounded-full object-cover flex-shrink-0 mt-0.5" />
              )}
              {msg.role === 'user' ? (
                <div className="max-w-[80%] px-4 py-2.5 text-sm text-white"
                  style={{ background: gradient, borderRadius: '18px 18px 4px 18px' }}>
                  {msg.content}
                </div>
              ) : (
                <div className="max-w-[80%] px-4 py-2.5 bg-white border border-[#e2d9cc]"
                  style={{ borderRadius: '18px 18px 18px 4px' }}>
                  <div className="prose prose-sm max-w-none text-[#0F0E0C]"
                    dangerouslySetInnerHTML={{ __html: marked(msg.content) as string }}
                  />
                </div>
              )}
            </div>
          ))}

          {loading && (
            <div className="flex gap-2.5">
              {avatarUrl && <img src={avatarUrl} alt="" className="w-7 h-7 rounded-full object-cover flex-shrink-0 mt-0.5" />}
              <div className="flex items-center gap-1 px-4 py-3 bg-white border border-[#e2d9cc]"
                style={{ borderRadius: '18px 18px 18px 4px' }}>
                {[0, 150, 300].map(delay => (
                  <span key={delay} className="w-1.5 h-1.5 rounded-full animate-bounce"
                    style={{ background: accentColor, animationDelay: `${delay}ms` }} />
                ))}
              </div>
            </div>
          )}

          {showEmailGate && !emailSubmitted && (
            <div className="mx-1 p-4 rounded-2xl border-2 bg-white shadow-lg"
              style={{ borderColor: accentColor }}>
              <p className="text-base font-semibold text-[#1a1a1a] mb-1">{emailGateTitle}</p>
              <p className="text-xs text-[#666] mb-3">{emailGateDescription}</p>
              <input
                type="email" value={email} onChange={e => setEmail(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && handleEmailSubmit()}
                placeholder="your@email.com"
                className="w-full px-3 py-2.5 rounded-xl border border-[#e2d9cc] text-sm mb-2 focus:outline-none"
                autoFocus
              />
              <button
                onClick={handleEmailSubmit}
                disabled={emailLoading || !email.includes('@')}
                className="w-full py-2.5 rounded-xl text-white text-sm font-semibold disabled:opacity-50"
                style={{ background: gradient }}
              >
                {emailLoading ? 'Saving...' : 'Continue →'}
              </button>
              <p className="text-center text-[10px] text-[#bbb] mt-2">Unsubscribe any time.</p>
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>

        {/* Input */}
        <div className="flex-shrink-0 px-4 py-3 border-t border-[#e2d9cc] bg-white">
          <div className="flex gap-2 items-center">
            <input
              ref={inputRef}
              type="text" value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey && !showEmailGate) {
                  e.preventDefault()
                  sendMessage(input)
                }
              }}
              disabled={loading || (showEmailGate && !emailSubmitted)}
              placeholder={showEmailGate && !emailSubmitted ? 'Enter your email above...' : inputPlaceholder}
              className="flex-1 px-4 py-2.5 rounded-full border border-[#e2d9cc] text-sm bg-[#FAFAF8] focus:outline-none disabled:opacity-40"
            />
            <button
              onClick={() => sendMessage(input)}
              disabled={!input.trim() || loading || (showEmailGate && !emailSubmitted)}
              className="w-9 h-9 rounded-full flex items-center justify-center flex-shrink-0 disabled:opacity-30"
              style={{ background: gradient }}
              aria-label="Send"
            >
              <svg className="w-4 h-4 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 12h14M12 5l7 7-7 7" />
              </svg>
            </button>
          </div>
          {disclaimer && (
            <p className="text-center text-[9px] text-[#ccc] mt-1.5">{disclaimer}</p>
          )}
        </div>
      </div>
    </>
  )
}
