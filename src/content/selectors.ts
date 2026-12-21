// Small, conservative selector helpers. CSS escapes (Tailwind's `.hover\:x`,
// `.w-1\/2`) are masked first so escaped punctuation is never mistaken for
// pseudo-classes, combinators or selector-list commas.
const ESCAPE = /\\(?:[0-9a-fA-F]{1,6}\s?|[^\n0-9a-fA-F])/g;
const MASK = "\uE000";

export function maskEscapes(selector: string): { masked: string; unmask: (text: string) => string } {
  const escapes: string[] = [];
  const masked = selector.replace(ESCAPE, (escape) => { escapes.push(escape); return MASK; });
  return { masked, unmask: (text) => { let index = 0; return text.replace(/\uE000/g, () => escapes[index++] ?? ""); } };
}

// Split a selector list on top-level commas, outside strings and parentheses.
export function splitSelectorList(selector: string): string[] {
  const { masked, unmask } = maskEscapes(selector);
  const parts: string[] = [];
  let depth = 0, quote = "", start = 0;
  for (let index = 0; index < masked.length; index++) {
    const char = masked[index];
    if (quote) { if (char === quote) quote = ""; continue; }
    if (char === '"' || char === "'") quote = char;
    else if (char === "(" || char === "[") depth++;
    else if (char === ")" || char === "]") depth--;
    else if (char === "," && depth === 0) { parts.push(masked.slice(start, index)); start = index + 1; }
  }
  parts.push(masked.slice(start));
  // Each part keeps its own escapes; unmask the whole list once, then re-split.
  const restored = unmask(parts.join("\uE001"));
  return restored.split("\uE001").map((part) => part.trim()).filter(Boolean);
}

// Resolve a nested selector (`&:hover`, `& > a`, `.child`) against its already
// resolved parent, using :is() semantics only when the parent is a list.
export function resolveNested(selector: string, parent: string): string {
  const parents = splitSelectorList(parent);
  const replacement = parents.length === 1 ? parents[0] : `:is(${parents.join(", ")})`;
  return splitSelectorList(selector).map((part) => {
    const { masked, unmask } = maskEscapes(part);
    const relative = masked.includes("&") ? masked : `& ${masked}`;
    // `replacement` contains no mask characters, so unmasking stays aligned.
    return unmask(relative.replace(/&/g, () => replacement.replace(/\uE000/g, "")));
  }).join(", ");
}

const SIMPLE_PSEUDO = /:(root|hover|focus-visible|focus-within|focus|active|disabled|enabled|checked|first-child|last-child|only-child|first-of-type|last-of-type|empty|visited|link|any-link|placeholder-shown|required|optional|invalid|valid|read-only|read-write|open|popover-open|target)(?![\w-])/g;

// Specificity of the most specific part that matches `element`, or null when a
// matching part uses syntax this small grammar cannot rank. Non-matching parts
// do not contribute to specificity, so their syntax is irrelevant.
export function specificity(selector: string, element: Element): number[] | null {
  let best: number[] | null = null;
  for (const part of splitSelectorList(selector)) {
    let matches = false;
    try { matches = element.matches(part); } catch { return null; }
    if (!matches) continue;
    let text = maskEscapes(part).masked.replace(/\uE000/g, "a");
    let attributes = 0, pseudos = 0;
    text = text.replace(/\[(?:[^\]"']|"[^"]*"|'[^']*')*\]/g, () => { attributes++; return ""; });
    text = text.replace(SIMPLE_PSEUDO, () => { pseudos++; return ""; });
    if (!/^[\w\s.#*>+~-]*$/.test(text)) return null;
    const rank = [(text.match(/#/g) || []).length, (text.match(/\./g) || []).length + attributes + pseudos,
      (text.replace(/[#.][\w-]+/g, "").match(/[a-zA-Z_][\w-]*/g) || []).length];
    if (!best || compareRanks(rank, best) > 0) best = rank;
  }
  return best;
}

export function compareRanks(a: number[], b: number[]): number {
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const x = a[index] ?? 0, y = b[index] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

// Cascade layer position: a path of indexes ending with Infinity for styles
// that are unlayered at that level. Unlayered beats layered for normal
// declarations; the order reverses for !important.
export type LayerRank = number[];
export const UNLAYERED: LayerRank = [Infinity];
export function compareLayers(a: LayerRank, b: LayerRank, important: boolean): number {
  const order = compareRanks(a, b);
  return important ? -order : order;
}
