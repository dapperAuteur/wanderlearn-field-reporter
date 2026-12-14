/**
 * Build a structured-output model for a field-reporter node, with a
 * provider-fallback chain.
 *
 * When `FIELD_REPORTER_FALLBACK_PROVIDERS` is set (comma-separated provider
 * names, e.g. `openrouter,anthropic`), the primary model (chosen per run from
 * the capture form's picker) gets a fallback chain: if it throws (rate limit,
 * 5xx, quota wall, unparseable output), each fallback is tried in order.
 * Anthropic / Google appear here as the paid emergency tier that catches a
 * free-tier wall during a demo.
 *
 * **Order matters.** In LangChain JS, `model.withFallbacks([...])` returns a
 * `RunnableWithFallbacks`, which is not a chat model and has no
 * `withStructuredOutput`. The old builder chained first and cast the result to
 * `BaseChatModel`, so with the env var set every node's
 * `.withStructuredOutput(...)` call threw and the node failed soft (empty
 * research and outline, a failed draft, a failing critique) while the run
 * looked healthy (plans/bugs/01). Structured output is now applied to the
 * primary and to every fallback first, and the structured runnables are
 * chained. Same fix as the WitUS Triage Agent's `agent/with-fallback.ts`.
 *
 * **Operator A/B comparison.** The PRD's per-run picker exists so the operator
 * can compare draft quality between providers. Leave the env var **unset** on
 * developer workstations and during comparison runs — that gives a clean
 * pinned-to-one-provider experience the rubric scores can trust. Set the env
 * var on the deployed instance, where reliability beats comparison purity.
 */
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { BaseLanguageModelInput } from "@langchain/core/language_models/base";
import type { Runnable } from "@langchain/core/runnables";
import type { InteropZodType } from "@langchain/core/utils/types";
import { getEnv } from "@/lib/env";
import { getChatModel, type ChatModelOptions } from "./llm";
import {
  FIELD_REPORTER_PROVIDERS,
  type LlmProvider,
} from "./llm-config";

const VALID_PROVIDERS: ReadonlySet<LlmProvider> = new Set(
  FIELD_REPORTER_PROVIDERS,
);

/**
 * Parse `FIELD_REPORTER_FALLBACK_PROVIDERS` into a list of provider names.
 * Unknown entries are dropped (with a console.warn) so a stale env value
 * never prevents the primary call from running.
 */
export function parseFallbackProviders(
  raw: string | undefined,
): LlmProvider[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((p) => p.trim().toLowerCase())
    .filter((p): p is LlmProvider => {
      if (!p) return false;
      if (!VALID_PROVIDERS.has(p as LlmProvider)) {
        console.warn(
          `[field-reporter] FIELD_REPORTER_FALLBACK_PROVIDERS: dropping unknown provider "${p}"`,
        );
        return false;
      }
      return true;
    });
}

/** The structured-output options every node passes (`name` = tool name). */
export interface StructuredOutputOptions {
  name: string;
}

/**
 * Build the structured-output runnable for the chosen provider. With no
 * fallback chain configured this is `primary.withStructuredOutput(schema,
 * options)`, which preserves the operator A/B comparison case. With a chain,
 * each provider's model gets `withStructuredOutput` first and the results are
 * chained, so the output stays parsed whichever provider answers.
 */
export async function buildStructuredModelWithFallback<
  RunOutput extends Record<string, unknown>,
>(
  options: ChatModelOptions,
  schema: InteropZodType<RunOutput>,
  structuredOptions: StructuredOutputOptions,
): Promise<Runnable<BaseLanguageModelInput, RunOutput>> {
  const structured = (model: BaseChatModel) =>
    model.withStructuredOutput<RunOutput>(schema, structuredOptions);

  const primary = structured(await getChatModel(options));
  const chain = parseFallbackProviders(
    getEnv().FIELD_REPORTER_FALLBACK_PROVIDERS,
  );
  if (chain.length === 0) return primary;

  const fallbacks = await Promise.all(
    chain.map(async (provider) =>
      structured(await getChatModel({ ...options, provider })),
    ),
  );
  return primary.withFallbacks(fallbacks);
}
