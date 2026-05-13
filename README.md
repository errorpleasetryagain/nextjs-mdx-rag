# nextjs-mdx-rag

A complete RAG (Retrieval-Augmented Generation) pipeline for Next.js sites with MDX content. Chunks your articles, embeds them with Voyage AI, stores them in Neon Postgres with pgvector, and searches them at query time to give your AI chat accurate, source-grounded answers.

Built for [Male Optimal](https://maleoptimal.co.uk) — a men's health site with 300+ MDX articles powering an AI chat assistant.

> **Works with the Claude API, Claude Haiku, GPT-4o, and any LLM with a chat endpoint.** Drop-in replacement for any Next.js + MDX project.

---

## What it does

Without RAG, an AI chat widget on your content site answers from general training knowledge. It doesn't know what's in your articles, can't link to your pages, and confidently says things that contradict your content.

With this pipeline:
- Every article is chunked, embedded, and stored in a vector database
- At query time, the most relevant chunks are retrieved and injected into the system prompt
- The AI answers from your actual content and links back to specific articles
- Answers improve as you publish more content

---

## Stack

| Layer | Technology | Why |
|-------|-----------|-----|
| Embeddings | [Voyage AI](https://www.voyageai.com) `voyage-3` | Best retrieval quality for content sites. Free tier: 3 RPM / 50M tokens/month |
| Vector store | [Neon Postgres](https://neon.tech) + pgvector | Serverless, free tier, integrates directly with Vercel |
| ORM | `@vercel/postgres` | Zero-config on Vercel, reads env vars automatically |
| Runtime | Next.js 14 App Router API route | Streaming-ready, edge-compatible |
| AI model | Anthropic Claude Haiku | Fast, cheap, good at following persona instructions |

You can swap Voyage for OpenAI embeddings or Cohere, and swap Neon for Supabase or any Postgres instance with pgvector.

---

## Quick start

### 1. Clone and install

```bash
git clone https://github.com/YOUR_USERNAME/nextjs-mdx-rag
cd nextjs-mdx-rag
npm install
```

### 2. Set environment variables

```bash
# .env.local
POSTGRES_URL="postgresql://user:pass@host/db?sslmode=require"
VOYAGE_API_KEY="pa-..."
ANTHROPIC_API_KEY="sk-ant-..."
```

Get a free Voyage API key at [dashboard.voyageai.com](https://dashboard.voyageai.com).
Get a free Neon Postgres database at [neon.tech](https://neon.tech) — connect it to your Vercel project and the env vars are added automatically.

### 3. Set up the database

```bash
npx tsx scripts/setup-db.ts
```

This creates the `article_chunks` table with a pgvector index. Run once.

### 4. Index your articles

```bash
npx tsx scripts/index-articles.ts
```

This reads all `.mdx` files from your `content/` directory, strips MDX syntax, chunks them at 1800 chars with 200-char overlap, embeds each chunk with Voyage AI, and stores everything in Postgres.

**Free tier timing:** Voyage free tier is 3 requests/minute. For 300 articles (~900 chunks) expect about 90 minutes. Add a payment method at dashboard.voyageai.com to remove the rate limit.

### 5. Add the API route

Copy `app/api/chat/route.ts` to your project. It handles:
- RAG retrieval on every message
- Claude Haiku response generation
- Session-based rate limiting (10 questions/day per session)
- Input validation and sanitisation

### 6. Add the search helper

Copy `lib/rag.ts` to your project. This is the vector similarity search function that `route.ts` calls.

---

## File structure

```
nextjs-mdx-rag/
├── scripts/
│   ├── setup-db.ts          ← run once: creates table + pgvector index
│   └── index-articles.ts    ← run to index/re-index all MDX content
├── lib/
│   └── rag.ts               ← searchArticles() + formatContext() helpers
├── app/api/chat/
│   └── route.ts             ← Next.js API route: RAG + Claude
└── example/
    └── AskWidget.tsx        ← drop-in React chat widget (optional)
```

---

## How the chunking works

Each MDX file is processed like this:

1. **Strip MDX** — remove JSX component tags, image syntax, frontmatter
2. **Enrich** — prepend `Title: [title]\nCategory: [category]\n\n` so the embedding carries context
3. **Chunk** — split at 1800 characters with 200-char overlap (prevents context loss at boundaries)
4. **Embed** — send batches of 5 chunks to Voyage AI `voyage-3` model
5. **Store** — insert each chunk with its 1024-dimensional embedding vector

At search time, the query is embedded with the same model and the top-N most similar chunks are retrieved via cosine similarity.

```typescript
// Search: find the 4 most relevant chunks for a query
const chunks = await searchArticles("what supplements help testosterone?", 4)

// Result: array of { slug, title, content, url, similarity }
// similarity: 0.0 (unrelated) → 1.0 (identical)
// Chunks with similarity < 0.3 are filtered out as noise
```

---

## Customising the content directories

Edit `CONTENT_DIRS` in `scripts/index-articles.ts`:

```typescript
const CONTENT_DIRS = [
  { dir: 'content/articles', urlPrefix: '/blog', category: 'Article' },
  { dir: 'content/guides',   urlPrefix: '/guides', category: 'Guide' },
  { dir: 'content/posts',    urlPrefix: '/posts', category: 'Post' },
]
```

---

## Re-indexing after publishing new content

Just run the indexer again:

```bash
npx tsx scripts/index-articles.ts
```

It clears the table and re-indexes everything. For large sites on the free tier, run it overnight.

---

## Verifying the index

In your Neon console (or any Postgres client):

```sql
-- How many chunks are indexed?
SELECT COUNT(*) FROM article_chunks;

-- Which articles are indexed?
SELECT slug, COUNT(*) as chunks FROM article_chunks GROUP BY slug ORDER BY chunks DESC;

-- Test a similarity search
SELECT slug, title, similarity
FROM (
  SELECT slug, title,
    1 - (embedding <=> '[YOUR_QUERY_VECTOR]'::vector) as similarity
  FROM article_chunks
  ORDER BY embedding <=> '[YOUR_QUERY_VECTOR]'::vector
  LIMIT 5
) sub
WHERE similarity > 0.3;
```

---

## Rate limiting

The API route includes two layers of rate limiting:

**Session rate limit** (in-memory, UX gate):
- 10 questions per session per day
- Tracked via `sessionId` sent from the client
- When hit, returns `{ error: 'SESSION_LIMIT' }` — handle this in your UI to show an email gate or paywall

**IP rate limit** (via Upstash Redis, optional):
- Prevents abuse at the infrastructure level
- Gracefully skipped if Upstash is not configured
- Set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` to enable

---

## Swapping the embedding provider

Replace the `embedChunks()` function in `scripts/index-articles.ts` and the `getEmbedding()` function in `lib/rag.ts`:

**OpenAI:**
```typescript
const res = await fetch('https://api.openai.com/v1/embeddings', {
  headers: { 'Authorization': `Bearer ${process.env.OPENAI_API_KEY}` },
  body: JSON.stringify({ model: 'text-embedding-3-small', input: chunks })
})
// Change vector(1024) to vector(1536) in setup-db.ts
```

**Cohere:**
```typescript
const res = await fetch('https://api.cohere.ai/v1/embed', {
  headers: { 'Authorization': `Bearer ${process.env.COHERE_API_KEY}` },
  body: JSON.stringify({ model: 'embed-english-v3.0', texts: chunks, input_type: 'search_document' })
})
```

---

## Swapping the AI model

In `app/api/chat/route.ts`, change the model name:

```typescript
// Claude Haiku (fast, cheap, great for chat)
model: 'claude-haiku-4-5-20251001'

// Claude Sonnet (smarter, slower, more expensive)
model: 'claude-sonnet-4-6'

// OpenAI GPT-4o mini
// Replace the Anthropic client with the OpenAI SDK
```

---

## Using with Claude Code / AI agents

The indexer script works as a Claude Code task:

```bash
claudex "Run npx tsx scripts/index-articles.ts to index all MDX content for RAG search"
```

Or add it to your `AUDIT-PROMPT.md` (see [nextjs-content-audit](https://github.com/errorpleasetryagain/nextjs-content-audit)):

```bash
# Verify RAG index is current
npx tsx scripts/index-articles.ts --check-only
```

---

## Licence

MIT.

---

## Built by

[Male Optimal](https://maleoptimal.co.uk) — evidence-based men's health. The RAG pipeline powers the Ask Seb AI chat on the site.

If this saves you time, a star helps others find it.
