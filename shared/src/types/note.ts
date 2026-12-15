/**
 * Cache/index fields for a note, mirroring the oc_nextnotes_notes table.
 * Always derived from the .nnote bundle — never authoritative on its own.
 */
export interface NoteIndexEntry {
  fileId: number;
  userId: string;
  title: string;
  excerpt: string;
  pinned: boolean;
  color: string | null;
  hasCollab: boolean;
  sortOrder: number;
  updatedAt: number;
}

/** annotatedImage node attrs — x/y are always 0.0-1.0 fractions of intrinsicWidth/intrinsicHeight. */
export interface AnnotatedImageAttrs {
  src: string;
  intrinsicWidth: number;
  intrinsicHeight: number;
  /** References a shapes/*.json bundle file (see ShapesDocument) - null if
   * nothing has been drawn on this image yet. */
  shapesRef: string | null;
  /** Rendered width in px, or null to display at intrinsicWidth (the
   * image's own natural size, still capped by the editor's max width). */
  displayWidth: number | null;
}

interface ShapeBase {
  id: string;
  /** Stroke color for freehand/line/arrow/box shapes, text color for a
   * text shape. A "#rrggbb" hex string - anything else is replaced with a
   * default at render time (see safeColor() in the web renderer), since a
   * shapes.json asset can be hand-crafted by any collaborator. */
  color: string;
}

/** Every field added after the first shapes.json format shipped is
 * optional, so older documents keep loading unchanged - a missing field
 * renders exactly the way it did before that field existed. */
export type StrokeDash = "solid" | "dashed" | "dotted";

/** Fields shared by every stroked shape (all but text). */
interface StrokedShape extends ShapeBase {
  /** Stroke width as a fraction of intrinsicWidth. */
  width: number;
  dash?: StrokeDash;
}

/** A freehand stroke - points as [xFraction, yFraction, pressure] tuples,
 * normalized to the image's intrinsic size (same convention as every
 * other coordinate on this node). */
export interface FreehandShape extends StrokedShape {
  type: "freehand";
  points: [number, number, number][];
}

/** Line/arrow share a shape (an arrow is just a line with heads drawn at
 * its ends) - x1/y1/x2/y2 are fractions of intrinsicWidth/Height. */
export interface LineShape extends StrokedShape {
  type: "line";
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export type ArrowHead = "none" | "triangle" | "open" | "circle" | "diamond" | "bar";

export interface ArrowShape extends StrokedShape {
  type: "arrow";
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Head drawn at (x1, y1) - defaults to "none". */
  startHead?: ArrowHead;
  /** Head drawn at (x2, y2) - defaults to "triangle". */
  endHead?: ArrowHead;
}

/** x1/y1/x2/y2 are two opposite corners of the shape's bounding box (not
 * x/y/width/height) so a drag in any direction - up-left, down-right,
 * etc. - just works without the drawing code needing to normalize signs
 * itself; rendering normalizes them into a top-left/width/height box. */
interface BoxShape extends StrokedShape {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Interior fill color, or null/absent for an outline-only shape. */
  fill?: string | null;
  /** 0-1, defaults to 1. */
  fillOpacity?: number;
}

export interface RectShape extends BoxShape {
  type: "rect";
}

export interface EllipseShape extends BoxShape {
  type: "ellipse";
}

export interface DiamondShape extends BoxShape {
  type: "diamond";
}

export type TextFontFamily = "sans" | "serif" | "mono" | "hand";
export type TextAlign = "left" | "center" | "right";

export interface TextShape extends ShapeBase {
  type: "text";
  x: number;
  y: number;
  /** The text box's size, as fractions of intrinsicWidth/intrinsicHeight
   * respectively - measured from the inline editor when an edit commits
   * (see startTextEdit() in AnnotatedImageView.ts), or set directly by
   * dragging a selected text box's resize handles. Sizes the
   * <foreignObject> that renders it and gives an exact (not estimated)
   * selection bounding box. */
  width: number;
  height: number;
  /** A small HTML fragment restricted to <strong>/<em>/<u>/<s>/<br> (see
   * sanitizeShapeText.ts) - placed "normally" via an inline contenteditable
   * box rather than a pin/popover, with basic rich-text formatting. Always
   * re-sanitized at every render site (not just when authored), since this
   * can be written by any collaborator's client, including a hand-crafted
   * shapes.json upload that never went through the editor at all. */
  content: string;
  /** Fraction of intrinsicWidth - like every other size on this node,
   * stored relative so it scales with displayWidth instead of looking
   * proportionally larger/smaller than the rest of the drawing at a
   * different display size. */
  fontSize: number;
  /** Defaults to "sans". */
  fontFamily?: TextFontFamily;
  /** Defaults to "left". */
  textAlign?: TextAlign;
  /** Box background color, or null/absent for a transparent box. */
  background?: string | null;
  /** 0-1, defaults to 1. */
  backgroundOpacity?: number;
  /** Box border color, or null/absent for no border. */
  borderColor?: string | null;
  /** Border width as a fraction of intrinsicWidth, defaults to 0. */
  borderWidth?: number;
}

export type AnnotationShape = FreehandShape | LineShape | ArrowShape | RectShape | EllipseShape | DiamondShape | TextShape;

/** The full contents of a shapes/*.json bundle file referenced by shapesRef. */
export interface ShapesDocument {
  shapes: AnnotationShape[];
}

/** fileAttachment node attrs — an arbitrary file stored in the bundle's
 * attachments/ directory, referenced by src the same way an
 * annotatedImage's src references assets/. filename/size are captured
 * client-side at upload time (from the source File object) rather than
 * tracked server-side, matching how intrinsicWidth/Height work for
 * images. */
export interface FileAttachmentAttrs {
  src: string;
  filename: string;
  /** Bytes. */
  size: number;
}
