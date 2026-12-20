/** Something that can go inside an element. false, null and undefined are skipped, so `ok && child` works. */
export type Child = Node | string | number | false | null | undefined;

/** Attributes for an element. false, null and undefined leave the attribute off; true turns it on with no value. */
export type Attrs = Record<string, string | number | boolean | null | undefined>;

/**
 * Make an element. Strings become text, never markup, so whatever a user typed
 * cannot become part of the page. Attributes that run code (onclick and the
 * like) are refused: events are wired up with listeners instead.
 */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) setAttr(element, name, value);
  for (const child of children) {
    if (child === false || child === null || child === undefined) continue;
    element.append(typeof child === "number" ? String(child) : child);
  }
  return element;
}

/** Set, change or remove an attribute, touching the page only if it would change. */
export function setAttr(element: Element, name: string, value: Attrs[string]): void {
  if (/^on/i.test(name)) throw new Error(`refusing to set ${name}: add a listener instead`);
  if (value === false || value === null || value === undefined) {
    if (element.hasAttribute(name)) element.removeAttribute(name);
    return;
  }
  const text = value === true ? "" : String(value);
  if (element.getAttribute(name) !== text) element.setAttribute(name, text);
}

/** Replace what a node says, touching the page only if it would change. */
export function setText(node: Node, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}
