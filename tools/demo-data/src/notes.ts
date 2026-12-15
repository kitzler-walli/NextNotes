import type { JSONContent } from "@tiptap/core";
import type { AnnotationShape } from "@nextnotes/shared";
import { floorPlan, lake, type DemoImage } from "./images.js";

/**
 * The demo's notebooks and notes, in English and German. Everything is
 * invented: no real people, addresses or data.
 */
export type Lang = "en" | "de";

export interface DemoAttachment {
	filename: string;
	mimeType: string;
	text: string;
}

/** What a note's document refers to; turned into real URLs/ids by whoever
 * stores the note (the app bundle, or a server). */
export interface AssetRefs {
	image(image: DemoImage): string;
	attachment(file: DemoAttachment): string;
	/** The id of the stored drawing, as annotatedImage.shapesRef wants it. */
	shapes(key: string, shapes: AnnotationShape[]): string;
}

export interface DemoNote {
	key: string;
	folder: string;
	pinned?: boolean;
	/** Last edited this long ago. */
	ageHours: number;
	build(refs: AssetRefs): JSONContent;
}

type Inline = string | JSONContent;

const text = (value: string, ...marks: string[]): JSONContent => ({ type: "text", text: value, ...(marks.length ? { marks: marks.map((type) => ({ type })) } : {}) });
const inline = (parts: Inline[]): JSONContent[] => parts.map((part) => (typeof part === "string" ? text(part) : part));
const b = (value: string) => text(value, "bold");
const i = (value: string) => text(value, "italic");
const p = (...parts: Inline[]): JSONContent => ({ type: "paragraph", content: inline(parts) });
const h = (level: 1 | 2 | 3, value: string): JSONContent => ({ type: "heading", attrs: { level }, content: [text(value)] });
const ul = (...items: Inline[][]): JSONContent => ({ type: "bulletList", content: items.map((item) => ({ type: "listItem", content: [p(...item)] })) });
const ol = (...items: Inline[][]): JSONContent => ({ type: "orderedList", attrs: { start: 1 }, content: items.map((item) => ({ type: "listItem", content: [p(...item)] })) });
const tasks = (...items: [boolean, string][]): JSONContent => ({
	type: "taskList",
	content: items.map(([checked, value]) => ({ type: "taskItem", attrs: { checked }, content: [p(value)] })),
});
const table = (header: string[], ...rows: string[][]): JSONContent => ({
	type: "table",
	content: [
		{ type: "tableRow", content: header.map((cell) => ({ type: "tableHeader", attrs: { colspan: 1, rowspan: 1 }, content: [p(b(cell))] })) },
		...rows.map((row) => ({ type: "tableRow", content: row.map((cell) => ({ type: "tableCell", attrs: { colspan: 1, rowspan: 1 }, content: [p(cell)] })) })),
	],
});
const doc = (...content: JSONContent[]): JSONContent => ({ type: "doc", content });
const image = (refs: AssetRefs, picture: DemoImage, displayWidth: number | null, shapesRef: string | null = null): JSONContent => ({
	type: "annotatedImage",
	attrs: { src: refs.image(picture), intrinsicWidth: picture.width, intrinsicHeight: picture.height, shapesRef, displayWidth },
});
const attachment = (refs: AssetRefs, file: DemoAttachment): JSONContent => ({
	type: "fileAttachment",
	attrs: { src: refs.attachment(file), filename: file.filename, size: new TextEncoder().encode(file.text).length },
});

const RED = "#d93025";
const BLUE = "#1a73e8";
const GREEN = "#188038";

function label(id: string, x: number, y: number, width: number, content: string, color: string): AnnotationShape {
	return { id, type: "text", x, y, width, height: 0.07, content, fontSize: 0.026, color, background: "#ffffff", backgroundOpacity: 0.92, borderColor: color, borderWidth: 0.002, textAlign: "center" };
}

function floorPlanShapes(lang: Lang): AnnotationShape[] {
	const t = (en: string, de: string) => (lang === "de" ? de : en);
	return [
		{ id: "island", type: "rect", x1: 0.26, y1: 0.3, x2: 0.44, y2: 0.45, color: RED, width: 0.004, dash: "dashed", fill: RED, fillOpacity: 0.12 },
		label("l1", 0.17, 0.47, 0.36, t("<strong>New island</strong> 2.0 × 1.0 m", "<strong>Neue Kochinsel</strong> 2,0 × 1,0 m"), RED),
		{ id: "wall", type: "line", x1: 0.583, y1: 0.12, x2: 0.583, y2: 0.5, color: BLUE, width: 0.006, dash: "dotted" },
		{ id: "a1", type: "arrow", x1: 0.74, y1: 0.6, x2: 0.6, y2: 0.4, color: BLUE, width: 0.004, endHead: "triangle" },
		label("l2", 0.66, 0.6, 0.27, t("Remove this wall?", "Diese Wand entfernen?"), BLUE),
		{ id: "win", type: "ellipse", x1: 0.15, y1: 0.06, x2: 0.39, y2: 0.14, color: GREEN, width: 0.004 },
		{ id: "a2", type: "arrow", x1: 0.5, y1: 0.19, x2: 0.39, y2: 0.12, color: GREEN, width: 0.004, endHead: "triangle" },
		label("l3", 0.45, 0.16, 0.22, t("New window", "Neues Fenster"), GREEN),
	];
}

function lakeShapes(lang: Lang): AnnotationShape[] {
	const t = (en: string, de: string) => (lang === "de" ? de : en);
	return [
		{
			id: "route",
			type: "freehand",
			color: RED,
			width: 0.005,
			dash: "dashed",
			points: [
				[0.1, 0.7, 0.5],
				[0.16, 0.64, 0.5],
				[0.22, 0.6, 0.5],
				[0.28, 0.52, 0.5],
				[0.33, 0.42, 0.5],
				[0.37, 0.33, 0.5],
				[0.39, 0.26, 0.5],
			],
		},
		label("summit", 0.41, 0.13, 0.2, t("Summit, 2 h 30", "Gipfel, 2 h 30"), RED),
		{ id: "hut", type: "arrow", x1: 0.72, y1: 0.5, x2: 0.84, y2: 0.62, color: BLUE, width: 0.004, endHead: "triangle" },
		label("hutl", 0.6, 0.42, 0.2, t("Boat rental", "Bootsverleih"), BLUE),
	];
}

export function notebooks(lang: Lang): string[] {
	return lang === "de"
		? ["/Notes/Arbeit", "/Notes/Arbeit/Projekte", "/Notes/Zuhause", "/Notes/Reisen", "/Notes/Privat", "/Notes/Privat/Rezepte"]
		: ["/Notes/Work", "/Notes/Work/Projects", "/Notes/Home", "/Notes/Travel", "/Notes/Personal", "/Notes/Personal/Recipes"];
}

/** `where`: inside the apps' demo mode, or as sample notes on a real server. */
export function notes(lang: Lang, where: "demo" | "server" = "demo"): DemoNote[] {
	const de = lang === "de";
	const demo = where === "demo";
	const [work, projects, home, travel, personal, recipes] = notebooks(lang);
	const packing: DemoAttachment = de
		? { filename: "Packliste.txt", mimeType: "text/plain", text: "Packliste Seewochenende\n\n- Wanderschuhe\n- Regenjacke\n- Badesachen\n- Stirnlampe\n- Erste-Hilfe-Set\n- Kartenspiel\n" }
		: { filename: "Packing list.txt", mimeType: "text/plain", text: "Packing list: weekend at the lake\n\n- Hiking boots\n- Rain jacket\n- Swimwear\n- Head torch\n- First-aid kit\n- Deck of cards\n" };
	const budget: DemoAttachment = de
		? { filename: "Kostenplan.csv", mimeType: "text/csv", text: "Posten;Angebot;Budget\nKüchenmöbel;6400;7000\nElektrik;1850;2000\nFliesen;1200;1500\nMaler;900;1000\n" }
		: { filename: "Budget.csv", mimeType: "text/csv", text: "Item,Quote,Budget\nCabinets,6400,7000\nElectrics,1850,2000\nTiles,1200,1500\nPainting,900,1000\n" };

	return [
		{
			key: "welcome",
			folder: "/Notes",
			pinned: true,
			ageHours: 1,
			build: () =>
				doc(
					h(1, de ? "Willkommen bei NextNotes" : "Welcome to NextNotes"),
					p(
						demo
							? de
								? "Das ist die Demo: Beispielnotizen, die nur auf diesem Gerät liegen. Probieren Sie alles aus. Beim Verlassen der Demo wird alles zurückgesetzt."
								: "This is the demo: sample notes that live only on this device. Try everything. Leaving the demo resets it."
							: de
								? "Ein paar Beispielnotizen zum Ausprobieren. Jede Notiz ist eine Datei in Ihrer Nextcloud."
								: "A few sample notes to try things out. Every note is a file in your Nextcloud.",
					),
					h(2, de ? "Was NextNotes kann" : "What NextNotes does"),
					ul(
						[b(de ? "Formatierter Text" : "Rich text"), de ? ": Überschriften, Listen, Tabellen, Aufgaben" : ": headings, lists, tables, checklists"],
						[b(de ? "Bilder mit Anmerkungen" : "Annotated images"), de ? ": Pfeile, Formen, Text und Freihand direkt auf dem Bild" : ": arrows, shapes, text and freehand right on the picture"],
						[b(de ? "Dateianhänge" : "File attachments"), de ? ": öffnen sich in der Vorschau" : ": open in Quick Look"],
						[b(de ? "Notizbücher" : "Notebooks"), de ? ", auch ineinander verschachtelt" : ", nested as deep as you like"],
						[b(de ? "Offline arbeiten" : "Works offline"), de ? ": Änderungen werden abgeglichen, sobald der Server erreichbar ist" : ": changes sync when your server is reachable again"],
					),
					h(2, de ? "Zum Ausprobieren" : "Things to try"),
					tasks(
						[true, de ? "Diese Notiz öffnen" : "Open this note"],
						[false, de ? "Eine neue Notiz anlegen" : "Create a new note"],
						[false, de ? "Im Grundriss unter „Zuhause“ etwas einzeichnen" : "Draw on the floor plan in “Home”"],
						[false, de ? "Eine Notiz in ein anderes Notizbuch verschieben" : "Move a note to another notebook"],
					),
					...(demo ? [p(i(de ? "Mit einem eigenen Nextcloud-Server liegen Ihre Notizen als Dateien in Ihrer Nextcloud." : "With your own Nextcloud server, your notes are files in your Nextcloud."))] : []),
				),
		},
		{
			key: "kitchen",
			folder: home,
			pinned: true,
			ageHours: 5,
			build: (refs) =>
				doc(
					h(1, de ? "Küchenumbau" : "Kitchen renovation"),
					p(de ? "Stand nach dem Termin mit dem Planer. Offene Punkte sind im Grundriss markiert." : "Where things stand after the meeting with the planner. Open questions are marked on the floor plan."),
					image(refs, floorPlan, 760, refs.shapes("floor-plan", floorPlanShapes(lang))),
					h(2, de ? "Nächste Schritte" : "Next steps"),
					tasks(
						[true, de ? "Angebot Küchenmöbel einholen" : "Get the quote for the cabinets"],
						[true, de ? "Statiker wegen der Wand fragen" : "Ask the structural engineer about the wall"],
						[false, de ? "Fliesen aussuchen" : "Choose the tiles"],
						[false, de ? "Termin mit dem Elektriker" : "Book the electrician"],
					),
					h(2, de ? "Kosten" : "Costs"),
					table(
						de ? ["Posten", "Angebot", "Budget"] : ["Item", "Quote", "Budget"],
						de ? ["Küchenmöbel", "6.400 €", "7.000 €"] : ["Cabinets", "€6,400", "€7,000"],
						de ? ["Elektrik", "1.850 €", "2.000 €"] : ["Electrics", "€1,850", "€2,000"],
						de ? ["Fliesen", "1.200 €", "1.500 €"] : ["Tiles", "€1,200", "€1,500"],
					),
					attachment(refs, budget),
				),
		},
		{
			key: "lake",
			folder: travel,
			ageHours: 26,
			build: (refs) =>
				doc(
					h(1, de ? "Wochenende am See" : "Weekend at the lake"),
					p(de ? "Zwei Nächte in der Hütte, Samstag die große Runde auf den Gipfel." : "Two nights at the cabin, the long loop to the summit on Saturday."),
					image(refs, lake, 760, refs.shapes("lake", lakeShapes(lang))),
					h(2, de ? "Plan" : "Plan"),
					ol(
						[b(de ? "Freitag" : "Friday"), de ? ": Anreise, einkaufen, Abendessen am Steg" : ": arrive, shop for food, dinner on the jetty"],
						[b(de ? "Samstag" : "Saturday"), de ? ": Gipfeltour, Start um 7:30" : ": summit hike, start at 7:30"],
						[b(de ? "Sonntag" : "Sunday"), de ? ": Boot ausleihen, Heimfahrt am Nachmittag" : ": rent a boat, drive home in the afternoon"],
					),
					h(2, de ? "Mitnehmen" : "Bring"),
					attachment(refs, packing),
				),
		},
		{
			key: "weekly",
			folder: work,
			ageHours: 3,
			build: () =>
				doc(
					h(1, de ? "Wochenrückblick KW 50" : "Weekly review, week 50"),
					h(2, de ? "Erledigt" : "Done"),
					tasks([true, de ? "Angebot für den Relaunch verschickt" : "Sent the proposal for the relaunch"], [true, de ? "Newsletter-Entwurf freigegeben" : "Approved the newsletter draft"], [true, de ? "Rechnungen November geprüft" : "Checked the November invoices"]),
					h(2, de ? "Nächste Woche" : "Next week"),
					tasks([false, de ? "Workshop-Agenda fertigstellen" : "Finish the workshop agenda"], [false, de ? "Feedback zum Styleguide einarbeiten" : "Work in the style guide feedback"], [false, de ? "Urlaubsplanung im Team abstimmen" : "Agree on holiday cover with the team"]),
					h(2, de ? "Zahlen" : "Numbers"),
					table(de ? ["Kennzahl", "Diese Woche", "Vorwoche"] : ["Metric", "This week", "Last week"], de ? ["Neue Anfragen", "14", "9"] : ["New enquiries", "14", "9"], de ? ["Offene Tickets", "6", "11"] : ["Open tickets", "6", "11"]),
				),
		},
		{
			key: "relaunch",
			folder: projects,
			ageHours: 50,
			build: () =>
				doc(
					h(1, de ? "Besprechung: Website-Relaunch" : "Meeting notes: website relaunch"),
					p(i(de ? "Teilnehmende: Projektteam, Design, Redaktion" : "Attendees: project team, design, editorial")),
					h(2, de ? "Entscheidungen" : "Decisions"),
					ul(
						[de ? "Start am " : "Launch on ", b(de ? "2. März" : "2 March"), de ? ", vorher zwei Wochen Testphase" : ", with two weeks of testing before"],
						[de ? "Startseite bekommt drei statt fünf Einstiege" : "The home page gets three entry points instead of five"],
						[de ? "Alte Blogartikel ziehen automatisch um" : "Old blog posts are migrated automatically"],
					),
					h(2, de ? "Offen" : "Open"),
					ol([de ? "Wer pflegt die Produktseiten nach dem Start?" : "Who maintains the product pages after launch?"], [de ? "Brauchen wir die Suche schon zum Start?" : "Do we need search at launch?"]),
				),
		},
		{
			key: "reading",
			folder: personal,
			ageHours: 120,
			build: () =>
				doc(
					h(1, de ? "Leseliste" : "Reading list"),
					tasks([true, de ? "Ein Sachbuch über Schlaf" : "A non-fiction book about sleep"], [false, de ? "Den Krimi aus dem Urlaub fertig lesen" : "Finish the crime novel from the holiday"], [false, de ? "Artikelserie über Stadtplanung" : "The article series on city planning"]),
					p(de ? "Empfehlungen von Freunden kommen hier unten dazu." : "Recommendations from friends go below."),
				),
		},
		{
			key: "pancake",
			folder: recipes,
			ageHours: 200,
			build: () =>
				doc(
					h(1, de ? "Kaiserschmarrn" : "Kaiserschmarrn (shredded pancake)"),
					p(de ? "Für zwei Personen, 25 Minuten." : "Serves two, 25 minutes."),
					h(2, de ? "Zutaten" : "Ingredients"),
					ul([de ? "4 Eier" : "4 eggs"], [de ? "150 g Mehl" : "150 g flour"], [de ? "250 ml Milch" : "250 ml milk"], [de ? "1 EL Zucker, 1 Prise Salz" : "1 tbsp sugar, a pinch of salt"], [de ? "Butter, Staubzucker, Zwetschkenröster" : "Butter, icing sugar, plum compote"]),
					h(2, de ? "Zubereitung" : "Method"),
					ol(
						[de ? "Eier trennen, Eiklar mit dem Salz steif schlagen." : "Separate the eggs and whisk the whites with the salt until stiff."],
						[de ? "Dotter, Mehl, Milch und Zucker glatt rühren, Schnee unterheben." : "Mix yolks, flour, milk and sugar until smooth, then fold in the whites."],
						[de ? "In Butter anbacken, wenden, in Stücke reißen und fertig backen." : "Fry in butter, turn, tear into pieces and finish frying."],
						[de ? "Mit Staubzucker bestreuen und mit Röster servieren." : "Dust with icing sugar and serve with the compote."],
					),
				),
		},
		{
			key: "ideas",
			folder: "/Notes",
			ageHours: 72,
			build: () =>
				doc(
					h(1, de ? "Ideen" : "Ideas"),
					ul([de ? "Geburtstagsgeschenk: Kochkurs?" : "Birthday present: a cooking class?"], [de ? "Balkon: Hochbeet für Kräuter" : "Balcony: a raised bed for herbs"], [de ? "Fotos vom Sommer endlich sortieren" : "Finally sort the summer photos"]),
				),
		},
	];
}

/** Title and excerpt the way the server derives them (DocumentTextExtractor.php). */
export function titleAndExcerpt(content: JSONContent): { title: string; excerpt: string } {
	const collect = (node: JSONContent): string => {
		let out = node.type === "text" && typeof node.text === "string" ? node.text : "";
		for (const child of node.content ?? []) {
			out += collect(child);
		}
		return ["paragraph", "heading", "codeBlock"].includes(node.type ?? "") ? `${out}\n` : out;
	};
	const all = collect(content).trim();
	return { title: all.split("\n")[0]?.trim() || "Untitled note", excerpt: all.slice(0, 200) };
}
