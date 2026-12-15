/**
 * Provider fallback keeps structured output (plans/bugs/01).
 *
 * Two fake chat models stand in for two providers: the primary answers with
 * text that is not JSON (so its structured parse throws, like a rate limit or
 * a bad answer would), and the fallback answers with a valid outline. The real
 * `getChatModel` is mocked, so no key, database, or network is touched.
 *
 * Before the fix, `withFallbacks()` ran first and returned a
 * `RunnableWithFallbacks`, which has no `withStructuredOutput`, so every node
 * threw a TypeError and failed soft (an empty outline here).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { FakeListChatModel } from "@langchain/core/utils/testing";
import type { FieldReportState } from "@/agent/state";

const VALID_OUTLINE = {
  learningObjectives: ["Objective A", "Objective B", "Objective C"],
  sections: [{ heading: "Section", summary: "A section.", tiesToObjective: 1 }],
};

const models: Record<string, FakeListChatModel> = {};

vi.mock("@/agent/llm", () => ({
  getChatModel: vi.fn(async (opts: { provider?: string } = {}) => {
    const model = models[opts.provider ?? "primary"];
    if (!model) throw new Error(`no fake for ${opts.provider}`);
    return model;
  }),
}));

function fake(response: string): FakeListChatModel {
  return new FakeListChatModel({ responses: [response] });
}

function makeState(): FieldReportState {
  return {
    reportId: "fallback-test",
    location: {
      name: "Test Plaza",
      gps: { lat: 19.43, lng: -99.13 },
      capturedAt: "2026-12-14T12:00:00Z",
    },
    rawInput: { transcript: "A short capture transcript.", imageRefs: [] },
    targetAudience: "general",
    research: {
      facts: [{ claim: "The plaza is old.", source: "operator narration" }],
      relatedCourses: [],
    },
    revisionHistory: [],
    flaggedForHumanReview: false,
    webSearchCallCount: 0,
  } as unknown as FieldReportState;
}

describe("buildStructuredModelWithFallback", () => {
  beforeEach(() => {
    vi.resetModules();
    for (const key of Object.keys(models)) delete models[key];
  });
  afterEach(() => {
    delete process.env.FIELD_REPORTER_FALLBACK_PROVIDERS;
  });

  it("documents the old bug: a withFallbacks() chain has no withStructuredOutput", () => {
    const chained = fake("{}").withFallbacks([fake("{}")]);
    expect("withStructuredOutput" in chained).toBe(false);
  });

  it("returns the fallback's parsed output when the primary fails", async () => {
    process.env.FIELD_REPORTER_FALLBACK_PROVIDERS = "anthropic";
    models.primary = fake("this is not JSON");
    models.anthropic = fake(JSON.stringify(VALID_OUTLINE));
    const primarySpy = vi.spyOn(models.primary, "invoke");
    const fallbackSpy = vi.spyOn(models.anthropic, "invoke");

    const { buildStructuredModelWithFallback } = await import("@/agent/with-fallback");
    const { OutlineSchema } = await import("@/agent/schemas");
    const model = await buildStructuredModelWithFallback({}, OutlineSchema, {
      name: "draft_outline",
    });

    expect(await model.invoke([["human", "hi"]])).toEqual(VALID_OUTLINE);
    expect(primarySpy).toHaveBeenCalledTimes(1);
    expect(fallbackSpy).toHaveBeenCalledTimes(1);
  });

  it("does not call the fallback when the primary succeeds", async () => {
    process.env.FIELD_REPORTER_FALLBACK_PROVIDERS = "anthropic";
    models.primary = fake(JSON.stringify(VALID_OUTLINE));
    models.anthropic = fake(JSON.stringify({ ...VALID_OUTLINE, sections: [] }));
    const fallbackSpy = vi.spyOn(models.anthropic, "invoke");

    const { buildStructuredModelWithFallback } = await import("@/agent/with-fallback");
    const { OutlineSchema } = await import("@/agent/schemas");
    const model = await buildStructuredModelWithFallback({}, OutlineSchema, {
      name: "draft_outline",
    });

    expect(await model.invoke([["human", "hi"]])).toEqual(VALID_OUTLINE);
    expect(fallbackSpy).not.toHaveBeenCalled();
  });

  it("works with no chain configured", async () => {
    models.primary = fake(JSON.stringify(VALID_OUTLINE));
    const { buildStructuredModelWithFallback } = await import("@/agent/with-fallback");
    const { OutlineSchema } = await import("@/agent/schemas");
    const model = await buildStructuredModelWithFallback({}, OutlineSchema, {
      name: "draft_outline",
    });
    expect(await model.invoke([["human", "hi"]])).toEqual(VALID_OUTLINE);
  });

  it("the outline node gets a real outline (not the fail-soft empty one) through the chain", async () => {
    process.env.FIELD_REPORTER_FALLBACK_PROVIDERS = "anthropic";
    models.primary = fake("rate limited");
    models.anthropic = fake(JSON.stringify(VALID_OUTLINE));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const { outline } = await import("@/agent/nodes/outline");
    const update = await outline(makeState());

    expect(update.outline).toEqual(VALID_OUTLINE);
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});
