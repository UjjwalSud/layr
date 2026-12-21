import type { Declaration, Inspection, SourceRule } from "../shared/types";
import { isSensitiveName, redactInspection, sanitizedElement, sensitiveValues } from "./privacy";
import { classifyDeclarations } from "./cascade";
import { captureAssets, capturePseudos } from "./media";
import { annotateVariableValues, captureVariables } from "./variables";
import { variableReferences } from "../shared/variables";
import { maskEscapes, resolveNested, splitSelectorList, UNLAYERED, type LayerRank } from "./selectors";
import { stylesheetOrigin } from "./origins";

export function declarations(style: CSSStyleDeclaration): Declaration[] {
  // CSSOM enumerates empty longhands for pending var() shorthands. Recover the
  // serialized shorthand through CSSOM itself, without interpreting its value.
  const properties = Array.from(style).filter((property) => property.startsWith("--") || style.getPropertyValue(property).trim());
  for (const match of style.cssText.matchAll(/(?:^|;)\s*([a-z-]+)\s*:/gi)) {
    const property = match[1];
    if (!property.startsWith("--") && !properties.includes(property) && variableReferences(style.getPropertyValue(property)).length) properties.push(property);
  }
  return properties.map((property) => ({
    property,
    value: isSensitiveName(property) ? "[redacted]" : style.getPropertyValue(property).trim(),
    important: style.getPropertyPriority(property) === "important",
  }));
}

export function uniqueSelector(element: Element): string {
  const root = element.getRootNode() as Document | ShadowRoot;
  const parts: string[] = [];
  let current: Element | null = element;
  while (current) {
    if (current.id) {
      const id = `#${CSS.escape(current.id)}`;
      if (root.querySelectorAll(id).length === 1) {
        parts.unshift(id);
        break;
      }
    }
    let part = CSS.escape(current.localName);
    const parent: Element | null = current.parentElement;
    const siblings = parent
      ? Array.from(parent.children).filter(
          (child) => child.localName === current!.localName,
        )
      : [];
    if (siblings.length > 1)
      part += `:nth-of-type(${siblings.indexOf(current) + 1})`;
    parts.unshift(part);
    const candidate = parts.join(" > ");
    if (root.querySelectorAll(candidate).length === 1) return candidate;
    current = parent;
  }
  return parts.join(" > ");
}

export function parentOf(element: Element): Element | null {
  const root = element.getRootNode();
  return element.parentElement || (root instanceof ShadowRoot ? root.host : null);
}

const inheritedProperty = (name: string) => name.startsWith("--") ||
  /^(color$|font($|-)|line-height$|letter-spacing$|word-spacing$|text-align$|text-indent$|text-transform$|white-space$|visibility$|cursor$|direction$|writing-mode$|list-style($|-)|border-collapse$|border-spacing$|orphans$|widows$|quotes$)/.test(name);

const STATES = /:(?:hover|focus-visible|focus-within|focus|active|disabled|checked|selected)(?![\w-])/g;

function sourceRules(element: Element, ancestors: Element[], computed: CSSStyleDeclaration, ancestorsComplete: boolean) {
  const rules: SourceRule[] = [];
  const stateRules: SourceRule[] = [];
  const inactiveRules: SourceRule[] = [];
  const inaccessible = new Set<string>();
  // Conditions that leave the cascade unresolvable.
  let incomplete = false;
  const registered = new Set<string>();
  const targets = [element, ...ancestors];
  const matched = new Map(targets.map((target) => [target, [] as SourceRule[]]));
  const visited = new Set<CSSStyleSheet>();
  let examined = 0;
  let currentRoot: Document | ShadowRoot;
  // Cascade layers are ordered per tree scope by first declaration, nested
  // layers within their parent. Keys are `${scope}|a.b`.
  let scope = 0, anonymous = 0;
  const layerIndex = new Map<string, number>();
  const layerChildren = new Map<string, number>();
  const ruleLayers = new WeakMap<SourceRule, { scope: number; path: string[] }>();
  function declareLayer(parent: string[], name: string): string[] {
    const path = [...parent];
    for (const segment of name.trim() ? name.split(".").map((part) => part.trim()) : [`\u0000${anonymous++}`]) {
      const parentKey = `${scope}|${path.join(".")}`;
      path.push(segment);
      const key = `${scope}|${path.join(".")}`;
      if (layerIndex.has(key)) continue;
      const index = layerChildren.get(parentKey) ?? 0;
      layerChildren.set(parentKey, index + 1);
      layerIndex.set(key, index);
    }
    return path;
  }
  const layerOf = (rule: SourceRule): LayerRank => {
    const layer = ruleLayers.get(rule);
    if (!layer?.path.length) return UNLAYERED;
    return [...layer.path.map((_, index) => layerIndex.get(`${layer.scope}|${layer.path.slice(0, index + 1).join(".")}`) ?? 0), Infinity];
  };
  function walk(
    list: CSSRuleList,
    origin: string,
    context: string[],
    parentSelector?: string,
    applicable = true,
    layer: string[] = [],
  ) {
    for (const rule of Array.from(list)) {
      if (++examined > 50000) {
        incomplete = true;
        return;
      }
      const kind = rule.constructor.name;
      if (kind === "CSSPropertyRule") {
        const property = rule as unknown as { name: string; inherits: boolean };
        if (!property.inherits) registered.add(property.name);
        continue;
      }
      if (kind === "CSSLayerStatementRule") {
        for (const name of (rule as unknown as { nameList: string[] }).nameList) declareLayer(layer, name);
        continue;
      }
      if (rule instanceof CSSImportRule) {
        const layerName = (rule as CSSImportRule & { layerName?: string | null }).layerName;
        if (rule.styleSheet)
          sheet(rule.styleSheet, [...context, `@import ${rule.href}${layerName != null ? ` layer${layerName ? `(${layerName})` : ""}` : ""}${rule.media.length ? ` ${rule.media.mediaText}` : ""}${rule.supportsText ? ` supports(${rule.supportsText})` : ""}`], applicable &&
            (!rule.media.length || matchMedia(rule.media.mediaText).matches) && (!rule.supportsText || CSS.supports(rule.supportsText)),
            layerName != null ? declareLayer(layer, layerName) : layer);
        continue;
      }
      const active = applicable && (!(rule instanceof CSSMediaRule) || matchMedia(rule.conditionText).matches) &&
        (!(rule instanceof CSSSupportsRule) || CSS.supports(rule.conditionText));
      // Declarations directly inside a nested group rule (`.a { @media … { color: red } }`).
      const nestedDeclarations = kind === "CSSNestedDeclarations";
      if (rule instanceof CSSStyleRule || nestedDeclarations) {
        if (nestedDeclarations && !parentSelector) continue;
        let selectorText: string;
        try {
          selectorText = nestedDeclarations ? parentSelector! :
            parentSelector ? resolveNested((rule as CSSStyleRule).selectorText, parentSelector) : (rule as CSSStyleRule).selectorText;
        } catch {
          incomplete = true;
          continue;
        }
        const style = (rule as CSSStyleRule).style;
        const record = (entry: SourceRule) => { ruleLayers.set(entry, { scope, path: layer }); return entry; };
        try {
          // Only generalize simple, non-functional state selectors. Rewriting
          // :not(), :is() or attribute strings would invent matches. Escapes are
          // masked so `.hover\:underline` is not read as a :hover selector.
          for (const selector of splitSelectorList(selectorText)) {
            const { masked, unmask } = maskEscapes(selector);
            const states = masked.match(STATES) || [];
            const pseudo = masked.match(/::?(before|after)\s*$/)?.[1];
            if ((!states.length && !pseudo) || /[()[\]]/.test(masked)) continue;
            const base = masked.replace(/::?(before|after)\s*$/, "");
            const structural = unmask(base.replace(STATES, ":is(*)").trim()) || "*";
            if (element.getRootNode() !== currentRoot || !element.matches(structural)) continue;
            const current = unmask(base.trim()) || "*";
            let stateActive = false;
            try { stateActive = element.matches(current); } catch { /* :selected is not a standard CSS pseudo-class. */ }
            stateRules.push({ selector: selector.trim(), origin, context, declarations: declarations(style),
              active: active && stateActive, states: [...new Set(states)], ...(pseudo ? { pseudo: `::${pseudo}` } : {}) });
          }
          for (const target of targets) {
            if (target.getRootNode() !== currentRoot || !target.matches(selectorText)) continue;
            const items = declarations(style).filter((item) => target === element || inheritedProperty(item.property));
            if (items.length && (active || target === element)) (active ? matched.get(target)! : inactiveRules).push(record({
              selector: selectorText,
              origin,
              context,
              declarations: items,
              ...(!active ? { active: false } : {}),
            }));
          }
        } catch {
          incomplete = true;
        }
        if (rule instanceof CSSStyleRule && rule.cssRules?.length)
          walk(rule.cssRules, origin, context, selectorText, active, layer);
      } else if ("cssRules" in rule) {
        const heading = rule.cssText.slice(0, rule.cssText.indexOf("{")).trim();
        if (
          rule instanceof CSSMediaRule ||
          rule instanceof CSSSupportsRule ||
          kind === "CSSLayerBlockRule"
        ) {
          walk(
            (rule as CSSGroupingRule).cssRules,
            origin,
            [...context, heading],
            parentSelector,
            active,
            kind === "CSSLayerBlockRule" ? declareLayer(layer, (rule as unknown as { name: string }).name) : layer,
          );
        } else if (!kind.includes("Keyframes")) {
          // @container/@scope depend on the element and are skipped; @page and
          // @starting-style never change an element's settled cascade.
          if (!/^@(page|starting-style|font-feature-values)\b/.test(heading)) incomplete = true;
        }
      }
    }
  }
  function sheet(stylesheet: CSSStyleSheet, context: string[] = [], applicable = true, layer: string[] = []) {
    if (visited.has(stylesheet)) return;
    visited.add(stylesheet);
    const origin = stylesheetOrigin(stylesheet);
    try {
      const conditions = stylesheet.media.length ? [...context, `@media ${stylesheet.media.mediaText}`] : context;
      walk(stylesheet.cssRules, origin, stylesheet.disabled ? [...conditions, "Stylesheet disabled"] : conditions, undefined,
        applicable && !stylesheet.disabled && (!stylesheet.media.length || matchMedia(stylesheet.media.mediaText).matches), layer);
    } catch {
      inaccessible.add(origin);
    }
  }
  for (const root of new Set(targets.map((target) => target.getRootNode() as Document | ShadowRoot))) {
    currentRoot = root;
    scope++;
    visited.clear();
    [...root.styleSheets, ...root.adoptedStyleSheets].forEach((stylesheet) => sheet(stylesheet));
  }
  rules.push(...matched.get(element)!);
  const inherited = ancestors.map((ancestor) => ({
    element: uniqueSelector(ancestor),
    inline: "style" in ancestor ? declarations((ancestor as HTMLElement).style).filter((item) => inheritedProperty(item.property)) : [],
    rules: matched.get(ancestor)!,
  })).filter((entry) => entry.inline.length || entry.rules.length);
  const complete = !inaccessible.size && !incomplete;
  const variables = captureVariables(computed, targets.map((target) => ({ element: target, label: uniqueSelector(target),
    inline: "style" in target ? declarations((target as HTMLElement | SVGElement).style) : [], rules: matched.get(target)!,
  })), complete && ancestorsComplete && !(element.getRootNode() instanceof ShadowRoot), layerOf, registered);
  return { rules, stateRules, inactiveRules, inherited, variables, inaccessible: [...inaccessible], complete, layerOf };
}

// Short element label for the DOM path: tag#id.class.class
const label = (element: Element) => `${element.localName}${element.id ? `#${element.id}` : ""}${Array.from(element.classList).slice(0, 2).map((name) => `.${name}`).join("")}`.slice(0, 160);

// The destination of a link element, resolved against the page URL. Redacted
// with the rest of the inspection (query values, credentials).
function linkOf(element: Element): { link?: string } {
  if (element instanceof HTMLAnchorElement || element instanceof HTMLAreaElement)
    return element.hasAttribute("href") ? { link: element.href } : {};
  if (element instanceof SVGAElement) {
    const href = element.href.baseVal;
    if (!href) return {};
    try { return { link: new URL(href, element.baseURI).href }; } catch { return { link: href }; }
  }
  return {};
}

export function capture(element: Element): Inspection {
  const computed = getComputedStyle(element);
  const rect = element.getBoundingClientRect();
  let subtreeTruncated = false;
  const safe = sanitizedElement(element, () => { subtreeTruncated = true; });
  if (element.parentElement?.closest("[contenteditable]:not([contenteditable=false]), textarea, select")) {
    safe.textContent = "[redacted]";
    if (safe.hasAttribute("value")) safe.setAttribute("value", "[redacted]");
  }
  const html = safe.outerHTML;
  const root = element.getRootNode();
  const ancestors: Element[] = [];
  for (let parent = parentOf(element); parent; parent = parentOf(parent)) ancestors.push(parent);
  const { complete, layerOf, ...source } = sourceRules(element, ancestors.slice(0, 20), computed, ancestors.length <= 20);
  const inline = "style" in element ? declarations((element as HTMLElement | SVGElement).style) : [];
  // Truncated HTML or a deep ancestor chain don't affect the element's own cascade.
  classifyDeclarations(element, inline, source.rules, complete && !(root instanceof ShadowRoot), layerOf);
  for (const items of [inline, ...source.rules.map((rule) => rule.declarations), ...source.inactiveRules.map((rule) => rule.declarations),
    ...source.inherited.flatMap((ancestor) => [ancestor.inline, ...ancestor.rules.map((rule) => rule.declarations)])]) annotateVariableValues(items, computed);
  return redactInspection({
    ...captureAssets(element, computed),
    pseudos: capturePseudos(element),
    states: Object.fromEntries([":hover", ":focus", ":focus-visible", ":focus-within", ":active", ":disabled", ":checked"].map((state) => [state, element.matches(state)]).concat(
      element instanceof HTMLOptionElement ? [["selected", element.selected]] : [])),
    hoverState: {
      hovered: element.matches(":hover"),
      focusWithin: element.matches(":focus-within"),
      expanded: element.getAttribute("aria-expanded"),
      state: element.getAttribute("data-state"),
    },
    tag: element.localName,
    ...linkOf(element),
    text: (safe.textContent ?? "").trim().slice(0, 2000),
    id: element.id,
    classes: Array.from(element.classList),
    attributes: Array.from(safe.attributes, (attr): [string, string] => [
      attr.name,
      attr.value,
    ]),
    html: html.slice(0, 60000),
    htmlTruncated: subtreeTruncated || html.length > 60000,
    selector: uniqueSelector(element),
    scope:
      root instanceof ShadowRoot
        ? `Shadow root of ${uniqueSelector(root.host)} (selector is unique within this root)`
        : "Document",
    computed: Object.fromEntries(
      Array.from(computed, (property) => [
        property,
        computed.getPropertyValue(property).trim(),
      ]),
    ),
    inline,
    ...source,
    path: [...ancestors].reverse().concat(element).map(label).join(" > "),
    rect: { width: rect.width, height: rect.height, x: rect.x, y: rect.y },
    capturedAt: new Date().toISOString(),
  }, [...sensitiveValues(element), ...Array.from(computed).filter((name) => name.startsWith("--") && isSensitiveName(name))
    .map((name) => computed.getPropertyValue(name).trim()).filter((value) => value.length >= 4)]);
}
