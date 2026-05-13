/**
 * index-articles.ts — MDX article indexer for nextjs-mdx-rag
 *
 * Reads all .mdx files from your content directories, strips MDX syntax,
 * chunks the text, embeds each chunk with Voyage AI, and stores in Postgres.
 *
 * Usage:
 *   npx tsx scripts/index-articles.ts
 *
 * Requires:
 *   POSTGRES_URL     — Neon/Supabase/any Postgres with pgvector
 *   VOYAGE_API_KEY   — from dashboard.voyageai.com (free tier: 3 RPM)
 *
 * Free tier note:
 *   Voyage free tier = 3 requests/minute. For 300 articles expect ~90 minutes.
 *   Add a payment method at dashboard.voyageai.com to remove the rate limit.
 */

import { sql } from '@vercel/postgres'
import fs from 'fs'
import path from 'path'
import matter from 'gray-matter'

// ── Configuration ─────────────────────────────────────────────────────────────

/**
 * Content directories to index.
 * dir: relative to project root
 * urlPrefix: the URL path your Next.js routing serves this content at
 * category: label used in the embedding context prefix
 */
const CONTENT_DIRS: Array<{ dir: string; urlPrefix: string; category: string }> = [
  { dir: 'content/articles', urlPrefix: '/blog',   category: 'Article' },
  { dir: 'content/blog',     urlPrefix: '/blog',   category: 'Article' },
  { dir: 'content/guides',   urlPrefix: '/guides', category: 'Guide'   },
  { dir: 'content/lists',    urlPrefix: '/lists',  category: 'List'    },
]

// Voyage AI free tier: 3 RPM, 10K TPM
// 22s between requests keeps us safely under 3 RPM
const BATCH_SIZE = 5          // chunks per API request (~5 × 450 tokens)
const REQUEST_DELAY_MS = 22000 // 22 seconds between requests on free tier

// Chunk settings
const CHUNK_SIZE = 1800   // characters per chunk
const CHUNK_OVERLAP = 200 // overlap between chunks (prevents context loss at boundaries)
const MIN_CHUNK_LENGTH = 100 // discard chunks shorter than this

// ── Text processing ───────────────────────────────────────────────────────────

/**
 * Strip MDX-specific syntax from article content.
 * Leaves plain prose that embeds cleanly.
 */
function stripMdx(content: string): string {
  return content
    .replace(/<[A-Z][^>]*\/>/g, '')          // self-closing JSX: <Component />
    .replace(/<[A-Z][^>]*>[\s\S]*?<\/[A-Z][^>]*>/g, '') // JSX blocks: <Component>...</Component>
    .replace(/import\s+.*from\s+['"][^'"]+['"]/g, '')    // import statements
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1') // markdown links: keep text, drop URL
    .replace(/!\[[^\]]*\]\([^)]+\)/g, '')    // images: drop entirely
    .replace(/^---[\s\S]*?---\n/m, '')       // frontmatter
    .replace(/<!--[\s\S]*?-->/g, '')         // HTML comments
    .replace(/#{1,6}\s/g, '')                // heading markers
    .replace(/\*\*([^*]+)\*\*/g, '$1')       // bold
    .replace(/\*([^*]+)\*/g, '$1')           // italic
    .replace(/`{1,3}[^`]*`{1,3}/g, '')      // inline code + code blocks
    .replace(/\n{3,}/g, '\n\n')             // collapse excess blank lines
    .trim()
}

/**
 * Split text into overlapping chunks.
 * Overlap prevents information loss at chunk boundaries.
 */
function chunkText(
  text: string,
  chunkSize = CHUNK_SIZE,
  overlap = CHUNK_OVERLAP
): string[] {
  const chunks: string[] = []
  let start = 0

  while (start < text.length) {
    const end = Math.min(start + chunkSize, text.length)
    const chunk = text.slice(start, end).trim()
    if (chunk.length >= MIN_CHUNK_LENGTH) {
      chunks.push(chunk)
    }
    if (end === text.length) break
    start = end - overlap
  }

  return chunks
}

// ── Voyage AI embedding ───────────────────────────────────────────────────────

/**
 * Embed a batch of text chunks using Voyage AI.
 * Retries on rate limit (429) with exponential backoff.
 */
async function embedChunks(chunks: string[], retries = 4): Promise<number[][]> {
  for (let attempt = 0; attempt < retries; attempt++) {
    const res = await fetch('https://api.voyageai.com/v1/embeddings', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${process.env.VOYAGE_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'voyage-3',    // 1024-dimensional embeddings, strong retrieval quality
        input: chunks,
        input_type: 'document',
      }),
    })

    if (res.ok) {
      const data = await res.json()
      return data.data.map((d: { embedding: number[] }) => d.embedding)
    }

    if (res.status === 429) {
      const waitMs = REQUEST_DELAY_MS * (attempt + 1)
      console.log(`    Rate limited — waiting ${waitMs / 1000}s (retry ${attempt + 1}/${retries})...`)
      await new Promise(r => setTimeout(r, waitMs))
      continue
    }

    const errorText = await res.text()
    throw new Error(`Voyage API error ${res.status}: ${errorText}`)
  }

  throw new Error('Voyage API: max retries exceeded')
}

// ── Main indexer ──────────────────────────────────────────────────────────────

async function indexArticles() {
  if (!process.env.VOYAGE_API_KEY) {
    console.error('ERROR: VOYAGE_API_KEY not set')
    process.exit(1)
  }
  if (!process.env.POSTGRES_URL) {
    console.error('ERROR: POSTGRES_URL not set')
    process.exit(1)
  }

  // Collect all MDX files across configured content directories
  const allFiles: Array<{
    filePath: string
    slug: string
    url: string
    category: string
  }> = []

  for (const { dir, urlPrefix, category } of CONTENT_DIRS) {
    const fullDir = path.join(process.cwd(), dir)
    if (!fs.existsSync(fullDir)) continue

    const files = fs.readdirSync(fullDir).filter(f => f.endsWith('.mdx'))
    for (const file of files) {
      const slug = file.replace('.mdx', '')
      allFiles.push({
        filePath: path.join(fullDir, file),
        slug,
        url: `${urlPrefix}/${slug}`,
        category,
      })
    }
  }

  if (allFiles.length === 0) {
    console.error('No MDX files found. Check CONTENT_DIRS configuration.')
    process.exit(1)
  }

  // Estimate time on free tier
  const estimatedMinutes = Math.ceil(
    (allFiles.length * 3.5) / BATCH_SIZE * (REQUEST_DELAY_MS / 1000) / 60
  )
  console.log(`Indexing ${allFiles.length} articles...`)
  console.log(`Chunk size: ${CHUNK_SIZE} chars | Batch size: ${BATCH_SIZE} | Delay: ${REQUEST_DELAY_MS / 1000}s`)
  console.log(`Estimated time on Voyage free tier (3 RPM): ~${estimatedMinutes} minutes`)
  console.log(`Tip: add a payment method at dashboard.voyageai.com to run faster.\n`)

  // Clear existing index
  console.log('Clearing existing index...')
  await sql`DELETE FROM article_chunks`

  let totalChunks = 0
  let requestCount = 0

  for (let a = 0; a < allFiles.length; a++) {
    const { filePath, slug, url, category } = allFiles[a]
    const rawContent = fs.readFileSync(filePath, 'utf-8')
    const { data: frontmatter, content } = matter(rawContent)

    const title = (frontmatter.title as string) || slug
    const articleCategory = (frontmatter.category as string) || category

    // Strip MDX and prepend context (improves retrieval quality)
    const cleanContent = stripMdx(content)
    const enrichedContent = `Title: ${title}\nCategory: ${articleCategory}\n\n${cleanContent}`
    const chunks = chunkText(enrichedContent)

    process.stdout.write(`  [${a + 1}/${allFiles.length}] ${slug}: ${chunks.length} chunks`)

    for (let i = 0; i < chunks.length; i += BATCH_SIZE) {
      const batch = chunks.slice(i, i + BATCH_SIZE)

      // Rate limiting delay (skip before first request)
      if (requestCount > 0) {
        await new Promise(r => setTimeout(r, REQUEST_DELAY_MS))
      }

      const embeddings = await embedChunks(batch)
      requestCount++

      // Store each chunk with its embedding
      for (let j = 0; j < batch.length; j++) {
        const embeddingStr = '[' + embeddings[j].join(',') + ']'

        await sql`
          INSERT INTO article_chunks
            (slug, title, category, chunk_index, content, embedding, url)
          VALUES (
            ${slug},
            ${title},
            ${articleCategory},
            ${i + j},
            ${batch[j]},
            ${embeddingStr}::vector,
            ${url}
          )
        `
      }

      totalChunks += batch.length
    }

    process.stdout.write(` ✓\n`)
  }

  console.log(`\n✅ Indexing complete.`)
  console.log(`   ${totalChunks} chunks from ${allFiles.length} articles stored in Postgres.`)
  console.log(`   Verify: SELECT COUNT(*) FROM article_chunks;`)
}

indexArticles().catch(err => {
  console.error('Indexing failed:', err)
  process.exit(1)
})
