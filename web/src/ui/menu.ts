import { h } from "./dom";
import { icon, type IconName } from "./icons";
import { t } from "../i18n";

export interface MenuAction {
	label: string;
	icon?: IconName;
	danger?: boolean;
	/** Renders a checkmark and exposes the item as a checked menuitemcheckbox. */
	checked?: boolean;
	/** Opening a submenu replaces the menu's content with these items plus a Back row. */
	submenu?: () => MenuEntry[];
	/** Re-render in place instead of closing after selection - for toggles
	 * (e.g. display settings) where changing several in a row is normal. */
	keepOpen?: boolean;
	/** Nesting level, for tree-shaped lists (e.g. notebooks in "Move to…"). */
	indent?: number;
	onSelect?: () => void;
}

export type MenuEntry = MenuAction | "separator";

let openMenu: { close: () => void } | null = null;

/** Opens a popover menu anchored to `anchor` - Nextcloud's NcActions look
 * (rounded card, 34px icon rows), positioned in the viewport with
 * `position: fixed` so it can never be clipped by a scrolling column, and
 * flipped/shifted to stay on screen. Only one menu is ever open at a time. */
export function showMenu(anchor: HTMLElement, entries: () => MenuEntry[], options: { align?: "start" | "end" } = {}): void {
	const wasOpenForThisAnchor = anchor.getAttribute("aria-expanded") === "true";
	openMenu?.close();
	if (wasOpenForThisAnchor) {
		return;
	}

	const popover = h("div", { class: "nn-menu", role: "menu" });
	document.body.appendChild(popover);

	let inSubmenu = false;

	function goBack(): void {
		render(entries(), false);
		position();
		popover.querySelector<HTMLButtonElement>(".nn-menu__item")?.focus();
	}

	function render(list: MenuEntry[], isSubmenu: boolean): void {
		inSubmenu = isSubmenu;
		popover.replaceChildren();
		if (isSubmenu) {
			const back = h("button", { type: "button", class: "nn-menu__item nn-menu__item--back", role: "menuitem" }, icon("back"), h("span", { text: t("Back") }));
			back.addEventListener("click", (event) => {
				event.stopPropagation();
				goBack();
			});
			popover.appendChild(back);
		}
		for (const entry of list) {
			if (entry === "separator") {
				popover.appendChild(h("div", { class: "nn-menu__separator", role: "separator" }));
				continue;
			}
			const item = h(
				"button",
				{
					type: "button",
					class: `nn-menu__item${entry.danger ? " nn-menu__item--danger" : ""}`,
					role: entry.checked === undefined ? "menuitem" : "menuitemcheckbox",
					"aria-checked": entry.checked === undefined ? undefined : String(entry.checked),
					"aria-haspopup": entry.submenu ? "menu" : undefined,
				},
				entry.icon ? icon(entry.icon) : h("span", { class: "nn-menu__icon-spacer" }),
				h("span", { class: "nn-menu__label", text: entry.label }),
				entry.submenu ? icon("chevronRight") : entry.checked ? icon("check") : null,
			);
			item.dataset.hasSubmenu = entry.submenu ? "true" : "";
			if (entry.indent) {
				item.style.paddingInlineStart = `calc(var(--nn-menu-item-padding, 8px) + ${entry.indent * 16}px)`;
			}
			item.addEventListener("click", (event) => {
				event.stopPropagation();
				if (entry.submenu) {
					render(entry.submenu(), true);
					position();
					// First real item, skipping the Back row.
					popover.querySelectorAll<HTMLButtonElement>(".nn-menu__item")[1]?.focus();
					return;
				}
				if (entry.keepOpen) {
					const index = Array.from(popover.querySelectorAll(".nn-menu__item")).indexOf(item);
					entry.onSelect?.();
					render(isSubmenu ? list : entries(), isSubmenu);
					popover.querySelectorAll<HTMLButtonElement>(".nn-menu__item")[index]?.focus();
					return;
				}
				// Focus goes back to the button that opened the menu, so an
				// action that opens a dialog can return focus there after.
				close();
				anchor.focus({ preventScroll: true });
				entry.onSelect?.();
			});
			popover.appendChild(item);
		}
	}

	function position(): void {
		const rect = anchor.getBoundingClientRect();
		const menuRect = popover.getBoundingClientRect();
		const margin = 8;
		let top = rect.bottom + 4;
		if (top + menuRect.height > window.innerHeight - margin) {
			top = Math.max(margin, rect.top - menuRect.height - 4);
		}
		let left = options.align === "start" ? rect.left : rect.right - menuRect.width;
		left = Math.min(Math.max(margin, left), window.innerWidth - menuRect.width - margin);
		popover.style.top = `${Math.round(top)}px`;
		popover.style.left = `${Math.round(left)}px`;
	}

	function onPointerDown(event: PointerEvent): void {
		if (!popover.contains(event.target as Node) && !anchor.contains(event.target as Node)) {
			close();
		}
	}

	function onKeyDown(event: KeyboardEvent): void {
		if (event.key === "Escape") {
			event.preventDefault();
			close();
			anchor.focus();
			return;
		}
		if (event.key === "Tab") {
			// Put focus back on the trigger *before* the browser's own Tab
			// handling runs, so Tab continues from there - the popover lives
			// at the end of <body>, and tabbing out of it would otherwise
			// wrap around to the top of the page.
			close();
			anchor.focus({ preventScroll: true });
			return;
		}
		const items = Array.from(popover.querySelectorAll<HTMLButtonElement>(".nn-menu__item"));
		const focused = document.activeElement as HTMLButtonElement;
		const index = items.indexOf(focused);
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			const next = event.key === "ArrowDown" ? (index + 1) % items.length : (index - 1 + items.length) % items.length;
			items[next]?.focus();
		} else if (event.key === "Home" || event.key === "End") {
			event.preventDefault();
			items[event.key === "Home" ? 0 : items.length - 1]?.focus();
		} else if (event.key === "ArrowRight" && focused?.dataset.hasSubmenu === "true") {
			event.preventDefault();
			focused.click();
		} else if (event.key === "ArrowLeft" && inSubmenu) {
			event.preventDefault();
			goBack();
		}
	}

	function close(): void {
		popover.remove();
		anchor.setAttribute("aria-expanded", "false");
		anchor.classList.remove("is-open");
		document.removeEventListener("pointerdown", onPointerDown, true);
		document.removeEventListener("keydown", onKeyDown, true);
		window.removeEventListener("resize", close);
		if (openMenu?.close === close) {
			openMenu = null;
		}
	}

	render(entries(), false);
	position();
	anchor.setAttribute("aria-expanded", "true");
	anchor.classList.add("is-open");
	document.addEventListener("pointerdown", onPointerDown, true);
	document.addEventListener("keydown", onKeyDown, true);
	window.addEventListener("resize", close);
	openMenu = { close };
	popover.querySelector<HTMLButtonElement>(".nn-menu__item")?.focus({ preventScroll: true });
}

export function closeAnyMenu(): void {
	openMenu?.close();
}
