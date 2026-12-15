import { describe, expect, it } from "vitest";
import { annotatedImageAttributeConfig } from "./annotatedImageSchema.js";

/** A minimal stand-in for the DOM element parseHTML receives - only
 * getAttribute() is ever called on it (see AttributeElement in
 * annotatedImageSchema.ts). */
function fakeElement(attrs: Record<string, string>) {
	return {
		getAttribute: (name: string): string | null => attrs[name] ?? null,
	};
}

describe("annotatedImageAttributeConfig", () => {
	const config = annotatedImageAttributeConfig();

	describe("src", () => {
		it("parses data-src", () => {
			expect(config.src.parseHTML(fakeElement({ "data-src": "/assets/pic.png" }))).toBe("/assets/pic.png");
		});

		it("defaults to an empty string when the attribute is missing", () => {
			expect(config.src.parseHTML(fakeElement({}))).toBe("");
		});

		it("renders back to data-src", () => {
			expect(config.src.renderHTML({ src: "/assets/pic.png" })).toEqual({ "data-src": "/assets/pic.png" });
		});
	});

	describe("intrinsicWidth / intrinsicHeight", () => {
		it("parses numeric strings to numbers", () => {
			expect(config.intrinsicWidth.parseHTML(fakeElement({ "data-intrinsic-width": "300" }))).toBe(300);
			expect(config.intrinsicHeight.parseHTML(fakeElement({ "data-intrinsic-height": "200" }))).toBe(200);
		});

		it("defaults to 0 when the attribute is missing", () => {
			expect(config.intrinsicWidth.parseHTML(fakeElement({}))).toBe(0);
		});

		it("round-trips through renderHTML", () => {
			expect(config.intrinsicWidth.renderHTML({ intrinsicWidth: 300 })).toEqual({ "data-intrinsic-width": 300 });
		});
	});

	describe("shapesRef", () => {
		it("parses a present data-shapes-ref", () => {
			expect(config.shapesRef.parseHTML(fakeElement({ "data-shapes-ref": "abc123" }))).toBe("abc123");
		});

		it("treats a missing or empty attribute as null", () => {
			expect(config.shapesRef.parseHTML(fakeElement({}))).toBeNull();
			expect(config.shapesRef.parseHTML(fakeElement({ "data-shapes-ref": "" }))).toBeNull();
		});

		it("renders null back to an empty string, not the literal 'null'", () => {
			expect(config.shapesRef.renderHTML({ shapesRef: null })).toEqual({ "data-shapes-ref": "" });
		});
	});

	describe("displayWidth", () => {
		it("parses a numeric data-display-width", () => {
			expect(config.displayWidth.parseHTML(fakeElement({ "data-display-width": "150" }))).toBe(150);
		});

		it("treats a missing or empty attribute as null (natural size)", () => {
			expect(config.displayWidth.parseHTML(fakeElement({}))).toBeNull();
			expect(config.displayWidth.parseHTML(fakeElement({ "data-display-width": "" }))).toBeNull();
		});

		it("parses a literal \"0\" string to the number 0, not null", () => {
			// Guards the `raw ? Number(raw) : null` ternary: only the
			// *empty string* is falsy here, not the string "0" (which is
			// a non-empty, truthy string in JS) - so this attribute only
			// ever falls back to null when it's genuinely absent/empty,
			// never merely because the stored value happens to be zero.
			expect(config.displayWidth.parseHTML(fakeElement({ "data-display-width": "0" }))).toBe(0);
		});

		it("renders a number back to data-display-width", () => {
			expect(config.displayWidth.renderHTML({ displayWidth: 150 })).toEqual({ "data-display-width": 150 });
		});

		it("renders null back to an empty string", () => {
			expect(config.displayWidth.renderHTML({ displayWidth: null })).toEqual({ "data-display-width": "" });
		});
	});
});
