import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";

export interface QueryInput {
  category: string;
  name: string;
  /** The saved description, or the doc's appearance notes when there isn't one. */
  description: string;
  aliases: string[];
  /** A few paragraphs from the docs that mention the entry, for context. */
  excerpts: string[];
}

/** Writes image search queries for an entry; tests use a fake. */
export interface QueryWriter {
  write(input: QueryInput): Promise<string[]>;
}

const QuerySchema = z.object({
  queries: z.array(z.string()).describe("Three different image search queries, most promising first."),
});

const SYSTEM = `You write web image search queries to find artwork for a game master's homebrew Dungeons & Dragons campaign. The images go into a virtual tabletop.

Search engines don't know the campaign's invented names, so describe what the thing looks like instead of naming it. Use the description first; use the doc excerpts only for visual details the description lacks. Keep each query short (3 to 8 words) and concrete.

Shape the queries for the category:
- portrait: one character or creature, e.g. "female half-orc warrior portrait fantasy art"
- creature: the kind of creature, e.g. "sea hag fantasy illustration"
- scene: the place as a backdrop, e.g. "floating fortress above city fantasy landscape"
- battlemap: a top-down map, e.g. "flooded crypt battle map top down"
- item: the object on its own, e.g. "amber orb with silver rings fantasy item art"

Make the three queries meaningfully different (for example, vary the key visual detail or the art-style word), not rewordings of each other.

Describe a character through their role, build, features, clothing and mood, and keep the art-style words neutral ("character art", "illustration", "concept art", "portrait painting"). Don't use flattering or glamour words such as "beautiful", "stunning", "gorgeous", "attractive", "sexy" or "seductive": they pull search results toward pin-up images. Don't add details that aren't in the description, like armor or battle damage, just to make a query more specific.`;

export class ClaudeQueryWriter implements QueryWriter {
  private readonly client: Anthropic;
  private readonly model: string;

  constructor(options: { model: string; client?: Anthropic }) {
    this.client = options.client ?? new Anthropic();
    this.model = options.model;
  }

  async write(input: QueryInput): Promise<string[]> {
    const fallback = this.model.includes("haiku")
      ? {}
      : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const };
    const otherNames = input.aliases.filter((a) => a !== input.name);
    const message = [
      `Category: ${input.category}`,
      `Name: ${input.name}${otherNames.length ? ` (also called ${otherNames.join(", ")})` : ""}`,
      `Description: ${input.description || "(none written yet)"}`,
      input.excerpts.length ? `From the campaign notes:\n${input.excerpts.map((e) => `- ${e}`).join("\n")}` : "",
    ]
      .filter(Boolean)
      .join("\n");

    const response = await this.client.beta.messages.parse({
      model: this.model,
      max_tokens: 4000,
      ...fallback,
      // A short, simple task: low effort keeps it fast and cheap.
      output_config: { effort: "low", format: betaZodOutputFormat(QuerySchema) },
      system: SYSTEM,
      messages: [{ role: "user", content: message }],
    });
    if (response.stop_reason === "refusal") throw new Error("Claude declined to write queries for this entry.");
    const queries = (response.parsed_output?.queries ?? []).map((q) => q.trim()).filter(Boolean).slice(0, 3);
    if (queries.length === 0) throw new Error("Claude didn't return any search queries.");
    return queries;
  }
}
