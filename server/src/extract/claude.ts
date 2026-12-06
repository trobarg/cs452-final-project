import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { EXTRACTION_SYSTEM_PROMPT } from "./prompt.ts";
import { ExtractionSchema, type ExtractionOutput } from "./schema.ts";

export interface ExtractionUsage {
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
}

/** The one thing the extraction service needs from a model. Tests supply a fake. */
export interface EntityExtractor {
  extract(userMessage: string): Promise<{ output: ExtractionOutput; usage: ExtractionUsage }>;
}

export class ExtractionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExtractionError";
  }
}

/**
 * Calls Claude with a structured-output schema. The server-side fallback is
 * on: if a safety classifier declines the request (possible with notes full of
 * undead and demons), the API reruns it on a fallback model instead of failing.
 */
export class ClaudeExtractor implements EntityExtractor {
  private readonly client: Anthropic;
  private readonly model: string;

  constructor(options: { model: string; client?: Anthropic }) {
    // With no explicit key, the SDK reads ANTHROPIC_API_KEY from the environment.
    this.client = options.client ?? new Anthropic();
    this.model = options.model;
  }

  async extract(userMessage: string) {
    // Haiku has no server-side refusal fallback; the other current models do.
    const fallback = this.model.includes("haiku")
      ? {}
      : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const };
    const response = await this.client.beta.messages.parse({
      model: this.model,
      max_tokens: 16000,
      ...fallback,
      output_config: { effort: "medium", format: betaZodOutputFormat(ExtractionSchema) },
      system: [{ type: "text", text: EXTRACTION_SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: userMessage }],
    });

    if (response.stop_reason === "refusal") {
      throw new ExtractionError(`Claude declined this batch${response.stop_details?.category ? ` (${response.stop_details.category})` : ""}.`);
    }
    if (response.stop_reason === "max_tokens") {
      throw new ExtractionError("Claude's answer for this batch was cut off; the batch is too large.");
    }
    if (!response.parsed_output) {
      throw new ExtractionError("Claude's answer didn't match the expected format.");
    }
    return {
      output: response.parsed_output,
      usage: {
        inputTokens: response.usage.input_tokens + (response.usage.cache_creation_input_tokens ?? 0),
        cacheReadTokens: response.usage.cache_read_input_tokens ?? 0,
        outputTokens: response.usage.output_tokens,
      },
    };
  }
}
