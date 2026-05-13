/**
 * rag.ts — Vector similarity search for nextjs-mdx-rag
 *
 * Provides searchArticles() and formatContext() helpers.
 * Import these in your API route to retrieve relevant content before calling your LLM.
 *
 * Usage:
 *   import { searchArticles, formatContext } from '@/lib/rag'
 *
 *   const chunks = await searchArticles(userMessage, 4)
 *   const context = formatContext(chunks)
 *   // Prepend context to your system prompt
 */

import { sql } from '@vercel/postgres'

export interface ArticleChunk {
  slug: string
  title: string
  category: string | null
  content: string
  url: string
  similarity: number
}

/**
 * Embed a query string using Voyage AI.
 * Uses input_type: 'query' (asymmetric search — optimised for question-to-document matching).
 */
async function getQueryEmbedding(query: string): Promise<number[]> {
  const res = await fetch('https://api.voyageai.com/v1/embeddings', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${process.env.VOYAGE_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: 'voyage-3',
      input: [query],
      input_type: 'query', // asymmetric: query vs document
    }),
  })

  if (!res.ok) {
    throw new Error(`Voyage API error: ${res.status} ${await res.text()}`)
  }

  const data = await res.json()
  return data.data[0].embedding
}

/**
 * Search for the most relevant article chunks for a given query.
 *
 * @param query     - The user's question or message
 * @param topK      - Number of chunks to return (default: 4)
 * @param minScore  - Minimum similarity threshold (default: 0.3, range 0-1)
 * @returns         - Array of relevant chunks sorted by similarity (highest first)
 */
export async function searchArticles(
  query: string,
  topK = 4,
  minScore = 0.3
): Promise<ArticleChunk[]> {
  if (!query.trim()) return []

  const embedding = await getQueryEmbedding(query)
  const embeddingStr = '[' + embedding.join(',') + ']'

  const result = await sql<ArticleChunk & { similarity: number }>`
    SELECT
      slug,
      title,
      category,
      content,
      url,
      1 - (embedding <=> ${embeddingStr}::vector) AS similarity
    FROM article_chunks
    ORDER BY embedding <=> ${embeddingStr}::vector
    LIMIT ${topK * 2}
  `

  // Filter by minimum similarity score and deduplicate by slug
  // (avoid showing multiple chunks from the same article)
  const seen = new Set<string>()
  return result.rows
    .filter(row => row.similarity >= minScore)
    .filter(row => {
      if (seen.has(row.slug)) return false
      seen.add(row.slug)
      return true
    })
    .slice(0, topK)
}

/**
 * Format retrieved chunks into a context string for injection into a system prompt.
 *
 * @param chunks - Results from searchArticles()
 * @returns      - Formatted context string ready to prepend to your system prompt
 */
export function formatContext(chunks: ArticleChunk[]): string {
  if (chunks.length === 0) return ''

  const sections = chunks.map(chunk =>
    `Article: ${chunk.title}
URL: ${chunk.url}
---
${chunk.content}`
  )

  return `RELEVANT CONTENT FROM YOUR SITE:
The following excerpts are from your published articles. Use this content to answer the user's question accurately. Always link back to the source article when relevant.

${sections.join('\n\n')}

---`
}
