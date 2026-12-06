import { z } from "zod";

export const CATEGORIES = ["portrait", "creature", "scene", "battlemap", "item"] as const;
export type Category = (typeof CATEGORIES)[number];

/**
 * What Claude returns for one batch. Ids are short labels from the prompt:
 * "c123" for a chunk, "e45" for an existing entity, "n1" for a new entity
 * defined in this same response. The code validates every label.
 */
export const ExtractionSchema = z.object({
  new_entities: z
    .array(
      z.object({
        key: z.string().describe('Label for this new entity, "n1", "n2", ... unique within this response.'),
        category: z.enum(CATEGORIES),
        name: z.string().describe("The fullest proper name the notes use, or a short descriptive name."),
        aliases: z.array(z.string()).describe("Other names, titles or spellings the notes use for it."),
      }),
    )
    .describe("Things that need an image and aren't in the existing entity list."),
  mentions: z
    .array(
      z.object({
        chunk: z.string().describe('Label of a line to extract from, e.g. "c123". Never a context line.'),
        entity: z.string().describe('"e45" for an existing entity or "n1" for a new one.'),
        surface_text: z.string().describe("The exact words used for it in that line."),
        appearance_notes: z
          .string()
          .describe("What that line says about how it looks, copied closely from the text. Empty if nothing."),
      }),
    )
    .describe("Every place a labeled line refers to an entity."),
  versions: z
    .array(
      z.object({
        entity: z.string(),
        version_of: z.string(),
        reason: z.string().describe("Short quote or paraphrase from the notes."),
      }),
    )
    .describe("Pairs that are different forms, ages, disguises or states of the same thing. Same category only."),
  battlemap_links: z
    .array(
      z.object({
        scene: z.string(),
        battlemap: z.string(),
        reason: z.string(),
      }),
    )
    .describe("Battlemap spots that are inside or part of a scene."),
});

export type ExtractionOutput = z.infer<typeof ExtractionSchema>;
