import type { Declaration, SourceRule } from "../shared/types";
import { compareLayers, compareRanks, specificity, UNLAYERED, type LayerRank } from "./selectors";

// Specificity covers type/class/id/attribute selectors, escapes and simple
// pseudo-classes. Cascade layers are ordered by first declaration. Advanced
// selectors, incomplete CSSOM, imports and animations stay unclassified.
export function classifyDeclarations(element: Element, inline: Declaration[], rules: SourceRule[], complete: boolean,
  layerOf: (rule: SourceRule) => LayerRank = () => UNLAYERED) {
  const computed = getComputedStyle(element);
  const animated = computed.animationName !== "none" ||
    computed.transitionDuration.split(",").some((duration) => parseFloat(duration) > 0);
  const candidates = rules.flatMap((rule, order) => rule.declarations.map((item) => ({
    item, rank: specificity(rule.selector, element), layer: layerOf(rule), order, inline: 0,
  })));
  candidates.push(...inline.map((item) => ({ item, rank: [0, 0, 0] as number[] | null, layer: UNLAYERED, order: rules.length, inline: 1 })));
  const uncertain = !complete || animated || rules.some((rule) => rule.context.some((heading) => /@import/.test(heading)));
  const probe = document.createElement("div").style;
  const names = Array.from(computed);
  const entries = candidates.map((candidate) => {
    probe.cssText = "";
    probe.setProperty(candidate.item.property, candidate.item.value);
    // Pending var() shorthands expose empty longhands in CSSOM. "initial"
    // reveals the affected property names without resolving a page variable.
    if (!candidate.item.property.startsWith("--") && /\bvar\(/i.test(candidate.item.value)) probe.setProperty(candidate.item.property, "initial");
    const affected = candidate.item.property.startsWith("--") ? [candidate.item.property] :
      names.filter((name) => !!probe.getPropertyValue(name));
    candidate.item.status = "unknown";
    return { ...candidate, affected };
  });
  if (uncertain || candidates.some(({ item }) => item.property === "all" ||
      /(^|-)(inline|block)(-|$)/.test(item.property) ||
      /\b(revert|revert-layer)\b/.test(item.value))) return;
  type Entry = typeof entries[number];
  // Importance, then element-attached (inline) styles, then layers, then
  // specificity, then source order.
  const precedence = (a: Entry, b: Entry) =>
    (Number(a.item.important) - Number(b.item.important)) || (a.inline - b.inline) ||
    compareLayers(a.layer, b.layer, a.item.important) || compareRanks(a.rank!, b.rank!) || (a.order - b.order);
  const winners = new Map<string, Entry>();
  const unknown = new Set<string>();
  for (const entry of entries) {
    for (const property of entry.affected) {
      if (!entry.rank) { unknown.add(property); continue; }
      const previous = winners.get(property);
      if (!previous || precedence(entry, previous) >= 0) winners.set(property, entry);
    }
  }
  for (const entry of entries) {
    if (!entry.rank || !entry.affected.length || entry.affected.some((key) => unknown.has(key))) continue;
    const wins = entry.affected.filter((key) => winners.get(key) === entry).length;
    entry.item.status = wins === entry.affected.length ? "active" : wins === 0 ? "overridden" : "unknown";
  }
}
