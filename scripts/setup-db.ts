/**
 * setup-db.ts — One-time database setup for nextjs-mdx-rag
 *
 * Creates the article_chunks table with a pgvector index for cosine similarity search.
 * Run once before indexing. Safe to re-run — uses IF NOT EXISTS.
 *
 * Usage:
 *   npx tsx scripts/setup-db.ts
 *
 * Requires:
 *   POSTGRES_URL in environment (or .env.local)
 *   pgvector extension available on your Postgres instance
 *   (Neon, Supabase, and most managed Postgres providers support pgvector)
 */

import { sql } from '@vercel/postgres'

async function setupDatabase() {
  console.log('Setting up database...')

  // Enable pgvector extension
  // Required for vector similarity search
  await sql`CREATE EXTENSION IF NOT EXISTS vector`
  console.log('✓ pgvector extension enabled')

  // Create the article_chunks table
  // Each row is one chunk of one article, with its embedding vector
  await sql`
    CREATE TABLE IF NOT EXISTS article_chunks (
      id          SERIAL PRIMARY KEY,
      slug        TEXT    NOT NULL,          -- article slug, e.g. "testosterone-blood-test"
      title       TEXT    NOT NULL,          -- article title from frontmatter
      category    TEXT,                      -- article category, e.g. "Article", "Guide"
      chunk_index INTEGER NOT NULL,          -- position of this chunk within the article
      content     TEXT    NOT NULL,          -- the actual text chunk
      embedding   vector(1024),             -- Voyage AI voyage-3 produces 1024-dim vectors
                                            -- change to vector(1536) for OpenAI text-embedding-3-small
      url         TEXT    NOT NULL,          -- full URL path, e.g. "/blog/testosterone-blood-test"
      created_at  TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    )
  `
  console.log('✓ article_chunks table created')

  // IVFFlat index for fast approximate nearest-neighbour search
  // lists=100 is appropriate for up to ~1M vectors
  // Increase lists for larger datasets
  await sql`
    CREATE INDEX IF NOT EXISTS article_chunks_embedding_idx
    ON article_chunks
    USING ivfflat (embedding vector_cosine_ops)
    WITH (lists = 100)
  `
  console.log('✓ vector similarity index created')

  // B-tree index for slug lookups (used when filtering by article)
  await sql`
    CREATE INDEX IF NOT EXISTS article_chunks_slug_idx
    ON article_chunks (slug)
  `
  console.log('✓ slug index created')

  console.log('\nDatabase setup complete. Ready to index articles.')
  console.log('Next step: npx tsx scripts/index-articles.ts')
}

setupDatabase().catch(err => {
  console.error('Setup failed:', err)
  process.exit(1)
})
