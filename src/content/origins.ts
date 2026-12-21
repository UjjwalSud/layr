// Name the source of a stylesheet. Dev servers and CSS-in-JS libraries inject
// <style> elements; their attributes and source comments identify the file.
const cache = new WeakMap<CSSStyleSheet, string>();
const SOURCE_URL = /\/\*[#@]\s*sourceURL=(\S+?)\s*\*\/\s*$/;
const INLINE_MAP = /\/\*[#@]\s*sourceMappingURL=data:application\/json;(?:charset=[^;,]+;)?base64,([A-Za-z0-9+/=]+)\s*\*\/\s*$/;

function mappedSources(encoded: string): string | null {
  // Inline maps carry the whole original source; skip unusually large ones.
  if (encoded.length > 4_000_000) return null;
  try {
    const map = JSON.parse(atob(encoded)) as { sources?: unknown; sourceRoot?: unknown };
    const root = typeof map.sourceRoot === "string" ? map.sourceRoot : "";
    const sources = Array.isArray(map.sources) ? map.sources.filter((source): source is string => typeof source === "string" && !!source) : [];
    if (!sources.length) return null;
    const first = `${root}${sources[0]}`;
    return sources.length > 1 ? `${first} (+${sources.length - 1} more)` : first;
  } catch {
    return null;
  }
}

function styleElementOrigin(owner: Element): string {
  const vite = owner.getAttribute("data-vite-dev-id");
  if (vite) return vite;
  const text = owner.localName === "style" ? owner.textContent ?? "" : "";
  // Source comments are emitted at the end of the injected CSS.
  const tail = text.length > 4_100_000 ? text.slice(-4_100_000) : text;
  const sourceURL = SOURCE_URL.exec(tail)?.[1];
  if (sourceURL) return sourceURL;
  const map = INLINE_MAP.exec(tail)?.[1];
  const mapped = map ? mappedSources(map) : null;
  if (mapped) return mapped;
  if (owner.hasAttribute("data-styled")) return "styled-components <style>";
  const emotion = owner.getAttribute("data-emotion");
  if (emotion !== null) return `emotion <style>${emotion ? ` (${emotion.split(" ")[0]})` : ""}`;
  return "Inline <style>";
}

export function stylesheetOrigin(stylesheet: CSSStyleSheet): string {
  if (stylesheet.href) return stylesheet.href;
  const cached = cache.get(stylesheet);
  if (cached) return cached;
  const owner = stylesheet.ownerNode;
  const origin = !owner ? "Constructed stylesheet" : owner instanceof Element ? styleElementOrigin(owner) : "Inline <style>";
  cache.set(stylesheet, origin);
  return origin;
}
