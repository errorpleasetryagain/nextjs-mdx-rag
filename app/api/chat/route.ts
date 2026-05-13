/**
 * app/api/chat/route.ts — RAG-powered chat API route for Next.js
 *
 * Drop this into your Next.js 14 App Router project.
 *
 * Features:
 * - RAG retrieval: fetches relevant article chunks for every message
 * - Claude Haiku responses (swap model as needed)
 * - Session-based rate limiting (10 questions/day per session, in-memory)
 * - IP-based rate limiting via Upstash Redis (optional)
 * - Input validation and sanitisation
 * - Graceful degradation: RAG failure falls back to base knowledge
 *
 * Required env vars:
 *   ANTHROPIC_API_KEY
 *   VOYAGE_API_KEY
 *   POSTGRES_URL
 *
 * Optional env vars:
 *   CHAT_RATE_LIMIT_REQUESTS  (default: 10)
 *   UPSTASH_REDIS_REST_URL    (IP rate limiting)
 *   UPSTASH_REDIS_REST_TOKEN  (IP rate limiting)
 */

import Anthropic from '@anthropic-ai/sdk'
import { NextRequest, NextResponse } from 'next/server'
import { searchArticles, formatContext } from '@/lib/rag'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

// ── Session rate limiting (in-memory, UX gate) ────────────────────────────────

const sessionCounts = new Map<string, { count: number; resetAt: number }>()
const RATE_LIMIT = parseInt(process.env.CHAT_RATE_LIMIT_REQUESTS || '10', 10)
const DAY_MS = 24 * 60 * 60 * 1000

// ── System prompt ─────────────────────────────────────────────────────────────
// Customise this for your site. The RAG context is prepended at runtime.

const SYSTEM_PROMPT = `You are a helpful AI assistant for this website. You answer questions based on the site's published content.

GUIDELINES:
- Answer from the provided article context when available
- If the context doesn't cover the question, answer from general knowledge but say so
- Keep answers focused: 150-300 words unless a longer answer is genuinely needed
- Always end with a practical next step
- Link to specific articles from the context when relevant
- Never diagnose or replace professional advice

IMPORTANT: If someone asks about a serious health concern, always recommend they consult a professional.`

// ── Route handler ─────────────────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  if (!process.env.ANTHROPIC_API_KEY) {
    return NextResponse.json({ error: 'Service not configured.' }, { status: 503 })
  }

  // Optional: IP rate limiting via Upstash Redis
  // Uncomment and install @upstash/ratelimit + @upstash/redis to enable
  /*
  try {
    const { Ratelimit } = await import('@upstash/ratelimit')
    const { Redis } = await import('@upstash/redis')
    if (process.env.UPSTASH_REDIS_REST_URL) {
      const ratelimit = new Ratelimit({
        redis: Redis.fromEnv(),
        limiter: Ratelimit.slidingWindow(50, '1 h'),
      })
      const ip = req.headers.get('x-forwarded-for')?.split(',')[0] || '127.0.0.1'
      const { success } = await ratelimit.limit(ip)
      if (!success) {
        return NextResponse.json({ error: 'Too many requests.' }, { status: 429 })
      }
    }
  } catch { }
  */

  try {
    let body: { messages?: unknown; sessionId?: unknown }
    try {
      body = await req.json()
    } catch {
      return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
    }

    if (!Array.isArray(body.messages)) {
      return NextResponse.json({ error: 'Invalid messages format' }, { status: 400 })
    }

    const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''

    // Validate messages — only user/assistant roles, string content, max 2000 chars each
    const messages = body.messages
      .slice(-10) // limit history to last 10 messages
      .filter((msg: unknown): msg is { role: string; content: string } => {
        if (typeof msg !== 'object' || msg === null) return false
        const m = msg as Record<string, unknown>
        return (
          (m.role === 'user' || m.role === 'assistant') &&
          typeof m.content === 'string' &&
          m.content.length > 0 &&
          m.content.length <= 2000
        )
      })

    if (messages.length === 0) {
      return NextResponse.json({ error: 'No valid messages provided' }, { status: 400 })
    }

    // Session rate limiting
    const now = Date.now()
    const existing = sessionCounts.get(sessionId)

    if (existing) {
      if (now < existing.resetAt && existing.count >= RATE_LIMIT) {
        return NextResponse.json(
          { error: 'SESSION_LIMIT', message: `You have used your ${RATE_LIMIT} free questions for today.` },
          { status: 429 }
        )
      }
      if (now >= existing.resetAt) {
        sessionCounts.set(sessionId, { count: 1, resetAt: now + DAY_MS })
      } else {
        existing.count++
      }
    } else {
      sessionCounts.set(sessionId, { count: 1, resetAt: now + DAY_MS })
    }

    // Clean up expired sessions periodically
    if (sessionCounts.size > 10000) {
      for (const [key, val] of sessionCounts.entries()) {
        if (now > val.resetAt) sessionCounts.delete(key)
      }
    }

    // RAG: retrieve relevant content for the latest user message
    const latestUserMessage = [...messages].reverse().find(m => m.role === 'user')?.content || ''
    let contextString = ''

    try {
      const relevantChunks = await searchArticles(latestUserMessage, 4)
      const goodChunks = relevantChunks.filter(c => c.similarity > 0.3)
      if (goodChunks.length > 0) {
        contextString = formatContext(goodChunks)
      }
    } catch (ragError) {
      // RAG failure is non-fatal — degrade gracefully to base knowledge
      console.error('RAG search failed:', ragError)
    }

    const systemPrompt = contextString
      ? `${contextString}\n\n${SYSTEM_PROMPT}`
      : SYSTEM_PROMPT

    const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })

    // 25-second timeout (Vercel Hobby limit is 10s, Pro is 30s)
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 25000)

    let response
    try {
      response = await client.messages.create({
        model: 'claude-haiku-4-5-20251001', // fast + cheap for chat
        max_tokens: 500,
        system: systemPrompt,
        messages: messages.map(m => ({
          role: m.role as 'user' | 'assistant',
          content: m.content,
        })),
      })
    } finally {
      clearTimeout(timeout)
    }

    const text = response.content[0].type === 'text' ? response.content[0].text : ''
    return NextResponse.json({ message: text })

  } catch (error: unknown) {
    console.error('Chat API error:', error)

    // Handle Anthropic overload
    if (
      typeof error === 'object' && error !== null &&
      'status' in error && (error as { status: number }).status === 529
    ) {
      return NextResponse.json(
        { error: 'Service temporarily at capacity. Try again shortly.' },
        { status: 503 }
      )
    }

    return NextResponse.json({ error: 'Something went wrong. Try again.' }, { status: 500 })
  }
}
