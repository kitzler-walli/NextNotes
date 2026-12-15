import { icon, type IconName } from "./icons";

type Attrs = Record<string, string | number | boolean | undefined | null>;
type Child = Node | string | null | undefined | false;

/** Tiny hyperscript helper - keeps the imperative UI modules readable
 * without pulling a framework into the portable main bundle. Attributes
 * starting with "on" are NOT supported on purpose: listeners are wired
 * explicitly by the caller so they stay greppable. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
	const el = document.createElement(tag);
	for (const [key, value] of Object.entries(attrs)) {
		if (value === undefined || value === null || value === false) {
			continue;
		}
		if (key === "class") {
			el.className = String(value);
		} else if (key === "text") {
			el.textContent = String(value);
		} else {
			el.setAttribute(key, value === true ? "" : String(value));
		}
	}
	for (const child of children) {
		if (child === null || child === undefined || child === false) {
			continue;
		}
		el.append(child);
	}
	return el;
}

/** A borderless icon-only button in the style of Nextcloud's tertiary
 * NcButton - `label` becomes both its tooltip and its accessible name. */
export function iconButton(name: IconName, label: string, className = ""): HTMLButtonElement {
	const button = h("button", { type: "button", class: `nn-icon-btn ${className}`.trim(), title: label, "aria-label": label });
	button.appendChild(icon(name));
	return button;
}
