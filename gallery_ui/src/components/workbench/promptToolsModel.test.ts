import { describe, expect, it } from "vitest";
import {
  cleanAndDedupePrompt,
  convertPromptWeights,
  extractArtistTags,
  parseWeightedTag,
  splitPromptTags,
} from "./promptToolsModel";

describe("promptToolsModel", () => {
  it("splits comma and newline prompts without breaking nested wrappers", () => {
    const raw = "masterpiece, (best quality, detailed:1.2),\n@wlop,  {glowing eyes} ";
    expect(splitPromptTags(raw)).toEqual([
      "masterpiece",
      "(best quality, detailed:1.2)",
      "@wlop",
      "{glowing eyes}",
    ]);
  });

  it("cleans whitespace and deduplicates case-insensitively", () => {
    const result = cleanAndDedupePrompt("Masterpiece,  solo , masterpiece,  1girl,   SOLO ");
    expect(result).toEqual({
      output: "Masterpiece, solo, 1girl",
      beforeCount: 5,
      afterCount: 3,
      removedCount: 2,
    });
  });

  it("parses ComfyUI, NovelAI, and bracketed weights accurately", () => {
    expect(parseWeightedTag("1.2::masterpiece::")).toEqual({ text: "masterpiece", weight: 1.2, isArtist: false });
    expect(parseWeightedTag("(best quality:1.35)")).toEqual({ text: "best quality", weight: 1.35, isArtist: false });
    expect(parseWeightedTag("((@ask))")).toEqual({ text: "@ask", weight: 1.21, isArtist: true });
    expect(parseWeightedTag("[blurry]")).toEqual({ text: "blurry", weight: 0.95, isArtist: false });
  });

  it("converts weights cleanly between ComfyUI, NAI, plain, and Anima formats", () => {
    const mixed = "1.2::masterpiece::, (detailed eyes:1.15), artist:wlop_(style), solo";
    expect(convertPromptWeights(mixed, "comfy")).toBe(
      "(masterpiece:1.2), (detailed eyes:1.15), artist:wlop_(style), solo",
    );
    expect(convertPromptWeights(mixed, "nai")).toBe(
      "1.2::masterpiece::, 1.15::detailed eyes::, artist:wlop_(style), solo",
    );
    expect(convertPromptWeights(mixed, "plain")).toBe(
      "masterpiece, detailed eyes, artist:wlop_(style), solo",
    );
    expect(convertPromptWeights(mixed, "anima")).toBe(
      "masterpiece, detailed eyes, @wlop \\(style\\), solo",
    );
  });

  it("extracts unique normalized artist names from diverse syntaxes", () => {
    const prompt = "1.2::@WLOP::, (artist:mika_pikazo:1.1), by cutesexyrobutts, @wlop \\(old\\), solo";
    expect(extractArtistTags(prompt)).toEqual([
      "WLOP",
      "mika pikazo",
      "cutesexyrobutts",
      "wlop (old)",
    ]);
  });
});
