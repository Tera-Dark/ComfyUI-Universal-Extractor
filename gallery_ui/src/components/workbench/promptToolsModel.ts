export type PromptWeightTarget = "comfy" | "nai" | "plain" | "anima";

export interface ParsedWeightedTag {
  text: string;
  weight: number | null;
  isArtist: boolean;
}

export interface CleanPromptResult {
  output: string;
  beforeCount: number;
  afterCount: number;
  removedCount: number;
}

export function splitPromptTags(raw: string): string[] {
  const input = String(raw || "");
  if (!input.trim()) return [];

  const tokens: string[] = [];
  let buf = "";
  let roundDepth = 0;
  let curlyDepth = 0;
  let squareDepth = 0;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (ch === "\\" && i + 1 < input.length) {
      buf += ch + input[i + 1];
      i += 1;
      continue;
    }
    if (ch === "(") roundDepth += 1;
    else if (ch === ")" && roundDepth > 0) roundDepth -= 1;
    else if (ch === "{") curlyDepth += 1;
    else if (ch === "}" && curlyDepth > 0) curlyDepth -= 1;
    else if (ch === "[") squareDepth += 1;
    else if (ch === "]" && squareDepth > 0) squareDepth -= 1;

    const atTopLevel = roundDepth === 0 && curlyDepth === 0 && squareDepth === 0;
    if (atTopLevel && (ch === "," || ch === "\n" || ch === "\r")) {
      const cleaned = buf.replace(/\s+/g, " ").trim();
      if (cleaned) tokens.push(cleaned);
      buf = "";
      continue;
    }
    buf += ch;
  }

  const tail = buf.replace(/\s+/g, " ").trim();
  if (tail) tokens.push(tail);
  return tokens;
}

export function cleanAndDedupePrompt(raw: string): CleanPromptResult {
  const tokens = splitPromptTags(raw);
  const seen = new Set<string>();
  const unique: string[] = [];

  for (const token of tokens) {
    const normalizedKey = token.toLowerCase();
    if (seen.has(normalizedKey)) continue;
    seen.add(normalizedKey);
    unique.push(token);
  }

  return {
    output: unique.join(", "),
    beforeCount: tokens.length,
    afterCount: unique.length,
    removedCount: Math.max(0, tokens.length - unique.length),
  };
}

const isArtistToken = (text: string): boolean => {
  const trimmed = text.trim();
  return /^@/.test(trimmed) || /^artist:\s*/i.test(trimmed) || /^by\s+/i.test(trimmed);
};

export function parseWeightedTag(rawTag: string): ParsedWeightedTag {
  let current = rawTag.replace(/\s+/g, " ").trim();
  if (!current) {
    return { text: "", weight: null, isArtist: false };
  }

  // NovelAI weight format: 1.25::tag:: or 1.25::tag
  const naiMatch = current.match(/^(\d+(?:\.\d+)?)::(.+?)(?:::)?$/);
  if (naiMatch) {
    const num = Number(naiMatch[1]);
    const inner = naiMatch[2].replace(/\s+/g, " ").trim();
    return {
      text: inner,
      weight: Number.isFinite(num) ? Math.round(num * 100) / 100 : null,
      isArtist: isArtistToken(inner),
    };
  }

  let factor = 1.0;
  let hasImplicitWrappers = false;

  while (current.length > 2) {
    const first = current[0];
    const last = current[current.length - 1];
    if (first === "(" && last === ")") {
      const inner = current.slice(1, -1).trim();
      const comfyMatch = inner.match(/^(.+?):(\d+(?:\.\d+)?)$/);
      if (comfyMatch && !inner.includes("(") && !inner.includes(")")) {
        const num = Number(comfyMatch[2]);
        const text = comfyMatch[1].replace(/\s+/g, " ").trim();
        return {
          text,
          weight: Number.isFinite(num) ? Math.round(num * 100) / 100 : null,
          isArtist: isArtistToken(text),
        };
      }
      factor *= 1.1;
      hasImplicitWrappers = true;
      current = inner;
      continue;
    }
    if (first === "{" && last === "}") {
      factor *= 1.05;
      hasImplicitWrappers = true;
      current = current.slice(1, -1).trim();
      continue;
    }
    if (first === "[" && last === "]") {
      factor *= 0.95;
      hasImplicitWrappers = true;
      current = current.slice(1, -1).trim();
      continue;
    }
    break;
  }

  const trailingWeightMatch = current.match(/^(.+?):(\d+(?:\.\d+)?)$/);
  if (trailingWeightMatch && hasImplicitWrappers) {
    const num = Number(trailingWeightMatch[2]);
    const text = trailingWeightMatch[1].replace(/\s+/g, " ").trim();
    return {
      text,
      weight: Number.isFinite(num) ? Math.round(num * 100) / 100 : null,
      isArtist: isArtistToken(text),
    };
  }

  const roundedFactor = Math.round(factor * 100) / 100;
  return {
    text: current,
    weight: hasImplicitWrappers && Math.abs(roundedFactor - 1) >= 0.005 ? roundedFactor : null,
    isArtist: isArtistToken(current),
  };
}

const formatAnimaArtist = (rawText: string): string => {
  const cleaned = rawText
    .replace(/^\s*@+/, "")
    .replace(/^\s*artist:\s*/i, "")
    .replace(/^\s*by\s+/i, "")
    .replace(/\\\(/g, "(")
    .replace(/\\\)/g, ")")
    .trim();

  const bracketMatch = cleaned.match(/^(.+?)_\((.+)\)$/) ?? cleaned.match(/^(.+?)\((.+)\)$/);
  if (bracketMatch) {
    const outer = bracketMatch[1].replace(/_+$/g, "").replace(/_/g, " ").replace(/\s+/g, " ").trim();
    const inner = bracketMatch[2].replace(/_/g, " ").replace(/\s+/g, " ").trim();
    return `@${outer} \\(${inner}\\)`;
  }

  return `@${cleaned.replace(/_/g, " ").replace(/\s+/g, " ").trim()}`;
};

export function convertPromptWeights(raw: string, target: PromptWeightTarget): string {
  const tokens = splitPromptTags(raw);
  const converted: string[] = [];

  for (const token of tokens) {
    const parsed = parseWeightedTag(token);
    if (!parsed.text) continue;
    const weight = parsed.weight !== null && Math.abs(parsed.weight - 1) >= 0.005
      ? Number(parsed.weight.toFixed(2))
      : null;

    if (target === "plain") {
      converted.push(parsed.text);
    } else if (target === "comfy") {
      converted.push(weight !== null ? `(${parsed.text}:${weight})` : parsed.text);
    } else if (target === "nai") {
      converted.push(weight !== null ? `${weight}::${parsed.text}::` : parsed.text);
    } else if (target === "anima") {
      converted.push(parsed.isArtist ? formatAnimaArtist(parsed.text) : parsed.text);
    }
  }

  return converted.join(", ");
}

export function extractArtistTags(raw: string): string[] {
  const tokens = splitPromptTags(raw);
  const seen = new Set<string>();
  const artists: string[] = [];

  for (const token of tokens) {
    const parsed = parseWeightedTag(token);
    if (!parsed.text || !parsed.isArtist) continue;
    const stripped = parsed.text
      .replace(/^\s*@+/, "")
      .replace(/^\s*artist:\s*/i, "")
      .replace(/^\s*by\s+/i, "")
      .replace(/\\\(/g, "(")
      .replace(/\\\)/g, ")")
      .replace(/_/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!stripped) continue;
    const key = stripped.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    artists.push(stripped);
  }

  return artists;
}
