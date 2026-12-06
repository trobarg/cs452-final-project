import type { Paragraph } from "./chunker.ts";

/** A stored, non-removed chunk, as far as the diff needs it. */
export interface LiveChunk {
  id: number;
  content_hash: string;
  occurrence: number;
  position: number;
  heading_path: string;
}

export interface ChunkDiff {
  /** Chunks still in the doc. `moved` is true if their position or heading changed. */
  unchanged: { id: number; position: number; headingPath: string; moved: boolean }[];
  /** Paragraphs with no matching chunk: to be inserted and extracted. */
  added: Paragraph[];
  /** Chunks whose paragraph is gone: to be marked removed. */
  removedIds: number[];
}

/**
 * Matches paragraphs to stored chunks by (content hash, occurrence). Text is
 * the identity: an edited paragraph is a removal plus an addition, and a
 * paragraph that only moved is unchanged.
 */
export function diffChunks(live: LiveChunk[], paragraphs: Paragraph[]): ChunkDiff {
  const byKey = new Map<string, LiveChunk>();
  for (const chunk of live) byKey.set(`${chunk.content_hash}:${chunk.occurrence}`, chunk);

  const unchanged: ChunkDiff["unchanged"] = [];
  const added: Paragraph[] = [];
  for (const p of paragraphs) {
    const key = `${p.hash}:${p.occurrence}`;
    const match = byKey.get(key);
    if (match) {
      byKey.delete(key);
      unchanged.push({
        id: match.id,
        position: p.position,
        headingPath: p.headingPath,
        moved: match.position !== p.position || match.heading_path !== p.headingPath,
      });
    } else {
      added.push(p);
    }
  }
  return { unchanged, added, removedIds: [...byKey.values()].map((c) => c.id) };
}
