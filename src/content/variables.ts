import type { CSSVariable, Declaration, SourceRule, VariableDefinition } from "../shared/types";
import { variableReferences } from "../shared/variables";
import { isSensitiveName } from "./privacy";
import { compareLayers, compareRanks, specificity, UNLAYERED, type LayerRank } from "./selectors";

export interface VariableScope {
  element: Element;
  label: string;
  inline: Declaration[];
  rules: SourceRule[];
}
type Ranked = { definition: VariableDefinition; rank: number[] | null; important: boolean; inline: boolean; layer: LayerRank; order: number };
// Importance, then inline styles, then cascade layers, then specificity, then order.
const precedence = (a: Ranked, b: Ranked) => (Number(a.important) - Number(b.important)) || (Number(a.inline) - Number(b.inline)) ||
  compareLayers(a.layer, b.layer, a.important) || compareRanks(a.rank!, b.rank!) || (a.order - b.order);

export function captureVariables(computed: CSSStyleDeclaration, scopes: VariableScope[], complete: boolean,
  layerOf: (rule: SourceRule) => LayerRank = () => UNLAYERED, nonInherited: Set<string> = new Set()): CSSVariable[] {
  const names = new Set(Array.from(computed).filter((name) => name.startsWith("--")));
  const definitions = new Map<string, VariableDefinition[]>();
  const nearest = new Map<string, "known" | "unknown">();
  for (const [index, scope] of scopes.entries()) {
    const style = index === 0 ? computed : getComputedStyle(scope.element);
    const animated = style.animationName !== "none" || style.transitionDuration.split(",").some((part) => parseFloat(part) > 0);
    const candidates = scope.rules.flatMap((rule, order) => rule.declarations.map((item) => ({ item, rule, order, inline: false })));
    candidates.push(...scope.inline.map((item) => ({ item, rule: { selector: "element.style", origin: "Inline Style", context: [], declarations: scope.inline }, order: scope.rules.length, inline: true })));
    const grouped = new Map<string, Ranked[]>();
    for (const { item, rule, order, inline } of candidates) {
      const references = variableReferences(item.value);
      references.forEach(({ name }) => names.add(name));
      if (!item.property.startsWith("--")) continue;
      const name = item.property;
      names.add(name);
      const rank = inline ? [0, 0, 0] : specificity(rule.selector, scope.element);
      const definition: VariableDefinition = {
        value: item.value, important: item.important, selector: rule.selector, element: scope.label, inherited: index > 0,
        origin: rule.origin, context: rule.context, status: "candidate",
        // Inherited custom properties resolve dependencies on their defining
        // element. A child's later --base override must not rewrite that history.
        references: references.map((reference) => ({ ...reference, computedValue: isSensitiveName(reference.name) ? "[redacted]" : style.getPropertyValue(reference.name).trim() || null })),
      };
      const entries = grouped.get(name) || [];
      entries.push({ definition, rank, important: item.important, inline, layer: inline ? UNLAYERED : layerOf(rule), order });
      grouped.set(name, entries);
    }
    for (const [name, entries] of grouped) {
      // A registered non-inheriting property never reaches the selection from an ancestor.
      const uncertain = nearest.get(name) === "unknown" || !complete || animated || (index > 0 && nonInherited.has(name)) ||
        (!nearest.has(name) && style.getPropertyValue(name).trim() !== computed.getPropertyValue(name).trim()) ||
        entries.some(({ rank, definition }) => !rank || definition.context.some((heading) => /@import/.test(heading)) || /^(inherit|initial|unset|revert|revert-layer)$/i.test(definition.value.trim()));
      if (!uncertain) {
        const winner = entries.reduce((best, entry) => precedence(entry, best) >= 0 ? entry : best);
        entries.forEach(({ definition }) => { definition.status = !nearest.has(name) && definition === winner.definition ? "nearest" : "overridden"; });
      }
      if (!nearest.has(name)) nearest.set(name, uncertain ? "unknown" : "known");
      definitions.set(name, [...(definitions.get(name) || []), ...entries.map(({ definition }) => definition)]);
    }
  }
  return [...names].sort().map((name) => ({ name,
    computedValue: isSensitiveName(name) ? "[redacted]" : computed.getPropertyValue(name).trim() || null,
    definitions: definitions.get(name) || [],
  }));
}

export function annotateVariableValues(items: Declaration[], computed: CSSStyleDeclaration) {
  for (const item of items) {
    const references = variableReferences(item.value);
    if (!references.length && !item.property.startsWith("--")) continue;
    item.variableReferences = references;
    // Read the selected element's final value, even for overridden declarations;
    // this is not a hypothetical evaluation of that particular source rule.
    item.computedValue = isSensitiveName(item.property) ? "[redacted]" : computed.getPropertyValue(item.property).trim() || null;
  }
}
