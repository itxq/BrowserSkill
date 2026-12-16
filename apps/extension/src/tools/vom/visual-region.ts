import {
  type GeometryProjection,
  type Polygon,
  projectPolygon,
  rectPolygon,
  regionBounds,
  type ViewportRect,
} from "../geometry";
import type { DocumentGeometry, DocumentIdentity } from "./facts";

export type VisualIssueReason =
  | "ancestry-incomplete"
  | "facts-unavailable"
  | "geometry-unavailable"
  | "geometry-unsupported"
  | "identity-unverified"
  | "ownership-unresolved";

/** Top viewport CSS coordinates. Unconstrained axes have infinite bounds. */
export interface VisualClip {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** Shared persistent chain: one entry per clipping ancestor, not per Canvas. */
export interface VisualClipSource {
  readonly document: DocumentIdentity;
  readonly backendNodeId: number;
  readonly x: boolean;
  readonly y: boolean;
  readonly overflowX: string;
  readonly overflowY: string;
  readonly box: ViewportRect;
  readonly parent?: VisualClipSource;
}

export interface VisualContext {
  readonly clip: VisualClip;
  readonly clips?: VisualClipSource;
  readonly hidden: boolean;
  /** A local CSS scale/zoom makes snapshot client offsets ambiguous. */
  readonly transformed: boolean;
  readonly localClip?: boolean;
  /** Overflow between an absolute target and its nearest positioned ancestor. */
  readonly unpositionedClip?: boolean;
  readonly issue?: VisualIssueReason;
  /** First policy condition that produced `issue`, for diagnostics. */
  readonly issueDetail?: string;
  /** A containing-block ambiguity that can only shrink the crop; resolved by
   * `resolveVisualRegion` once the border box is known. */
  readonly conditionalIssue?: string;
}

export const EMPTY_VISUAL_CONTEXT: VisualContext = {
  clip: { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity },
  hidden: false,
  transformed: false,
};

function axisRect(polygon: Polygon): boolean {
  if (polygon.length !== 4 || polygon.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y)))
    return false;
  const [a, b, c, d] = polygon;
  return a.y === b.y && b.x === c.x && c.y === d.y && d.x === a.x && b.x > a.x && d.y > a.y;
}

/** Check evidence before projectRectToViewport can reduce a polygon to its bounds. */
export interface ProjectionIssue {
  readonly reason: VisualIssueReason;
  readonly detail?: string;
}

export function visualProjectionIssue(
  geometry: DocumentGeometry | undefined,
): ProjectionIssue | undefined {
  if (!geometry || !geometry.projections.length || geometry.pageScale === undefined)
    return { reason: "geometry-unavailable", detail: "no-geometry-facts" };
  if (!Number.isFinite(geometry.pageScale) || geometry.pageScale <= 0)
    return { reason: "geometry-unavailable", detail: "page-scale" };
  if (geometry.pageScale !== 1)
    return { reason: "geometry-unsupported", detail: `page-scale=${geometry.pageScale}` };
  const { layoutUnitsPerCssPixel, scrollCss } = geometry.coordinates;
  if (
    !Number.isFinite(layoutUnitsPerCssPixel) ||
    layoutUnitsPerCssPixel <= 0 ||
    ![scrollCss.x, scrollCss.y].every(Number.isFinite)
  )
    return { reason: "geometry-unavailable", detail: "coordinates" };
  for (const projection of geometry.projections) {
    if (
      ![projection.topViewport.width, projection.topViewport.height].every(
        (n) => Number.isFinite(n) && n > 0,
      )
    )
      return { reason: "geometry-unavailable", detail: "viewport-size" };
    if (projection.sourceClips.some((clip) => !axisRect(clip)))
      return { reason: "geometry-unsupported", detail: "source-quad" };
    for (const edge of projection.edges) {
      if (
        ![edge.sourceViewport.width, edge.sourceViewport.height].every(
          (n) => Number.isFinite(n) && n > 0,
        )
      )
        return { reason: "geometry-unavailable", detail: "edge-viewport" };
      if (!axisRect(edge.destinationQuad) || edge.destinationClips?.some((clip) => !axisRect(clip)))
        return { reason: "geometry-unsupported", detail: "destination-quad" };
    }
  }
}

/** Uses the same projection math as DOM geometry, without clipping away box origins. */
export function projectVisualBox(
  box: ViewportRect,
  projections: readonly GeometryProjection[],
): ViewportRect | null {
  let polygon: Polygon = rectPolygon({ x: box.x, y: box.y, w: box.width, h: box.height });
  for (const projection of projections)
    for (const edge of projection.edges) polygon = projectPolygon(polygon, edge);
  // Preserve zero-size client boxes: they can prove a fully clipped axis.
  if (box.width === 0 || box.height === 0) {
    const [a, , c] = polygon;
    return { x: a.x, y: a.y, width: c.x - a.x, height: c.y - a.y };
  }
  return regionBounds([polygon]);
}

function axisTransformScale(value: string): [number, number] | null {
  if (value === "none") return [1, 1];
  const match = /^matrix(3d)?\(([^)]+)\)$/.exec(value);
  if (!match) return null;
  const values = match[2].split(",").map((part) => Number(part.trim()));
  if (!values.every(Number.isFinite)) return null;
  if (match[1])
    return values.length === 16 &&
      values[0] > 0 &&
      values[5] > 0 &&
      values[10] === 1 &&
      values[15] === 1 &&
      [1, 2, 3, 4, 6, 7, 8, 9, 11, 14].every((index) => values[index] === 0)
      ? [values[0], values[5]]
      : null;
  return values.length === 6 && values[0] > 0 && values[3] > 0 && values[1] === 0 && values[2] === 0
    ? [values[0], values[3]]
    : null;
}

export interface VisualAncestor {
  readonly document: DocumentIdentity;
  readonly backendNodeId: number;
  readonly tag?: string;
  readonly styles: Readonly<Record<string, string>>;
  /** Already in top viewport CSS units, from a source-specific adapter. */
  readonly clientBox?: ViewportRect | null;
}

interface OverflowElement {
  readonly backendNodeId: number;
  readonly tag: string;
  readonly styles: Readonly<Record<string, string>>;
}

/** The viewport already clips projected geometry. Its overflow source must not
 * also clip descendants to its own box (CSS Overflow, viewport propagation).
 * Adapters supply the document element and its actual first body child. */
export function viewportOverflowSource(
  root: OverflowElement | undefined,
  body?: OverflowElement,
): number | undefined {
  if (!root || root.styles.display === "none") return undefined;
  const permitsPropagation = ({ styles }: OverflowElement) =>
    styles.contain === "none" &&
    styles["content-visibility"] === "visible" &&
    !!styles["container-type"] &&
    !/(?:^|\s)(size|inline-size)(?:$|\s)/.test(styles["container-type"]);
  return root.tag === "html" &&
    root.styles["overflow-x"] === "visible" &&
    root.styles["overflow-y"] === "visible" &&
    body?.tag === "body" &&
    !!body.styles.display &&
    body.styles.display !== "none" &&
    permitsPropagation(root) &&
    permitsPropagation(body)
    ? body.backendNodeId
    : root.backendNodeId;
}

/** One ancestor step, reusable by discovery and the future live local adapter. */
export function extendVisualContext(
  parent: VisualContext,
  node: VisualAncestor,
  clipContents = true,
): VisualContext {
  const styles = node.styles;
  const opacity = styles.opacity?.trim() ? Number(styles.opacity) : NaN;
  const zoom = styles.zoom === "normal" ? 1 : styles.zoom?.trim() ? Number(styles.zoom) : NaN;
  const scale =
    styles.scale === "none" ? [1] : (styles.scale ?? "").trim().split(/\s+/).map(Number);
  const scaleSupported =
    scale.length >= 1 &&
    scale.length <= 3 &&
    scale.every((n) => Number.isFinite(n) && n > 0) &&
    (scale.length < 3 || scale[2] === 1);
  const transformScale = axisTransformScale(styles.transform ?? "");
  // Identity/translation changes origins, which bounds already capture, but
  // leaves client offsets in the same units. Only scaling makes them ambiguous.
  const transformed =
    parent.transformed ||
    transformScale?.some((n) => n !== 1) === true ||
    zoom !== 1 ||
    scale.some((n) => n !== 1);
  const hidden = parent.hidden || opacity === 0 || styles.display === "none";
  let issue = parent.issue;
  let detail = parent.issueDetail;
  let conditional = parent.conditionalIssue;
  // First unsupported mark wins; later checks keep the existing reason.
  const markUnsupported = (code: string) => {
    if (!issue) {
      issue = "geometry-unsupported";
      detail = node.tag ? `${node.tag}:${code}` : code;
    }
  };
  // A containing-block escape (positioned node under an unanchored clip) can
  // only shrink the crop, so it is resolved later against the actual border box.
  const markConditional = (code: string) => {
    if (!issue && !conditional) {
      conditional = node.tag ? `${node.tag}:${code}` : code;
    }
  };
  // Same first-mark-wins bookkeeping for the incomplete family; the code names
  // the exact missing evidence so VOM warnings can be triaged remotely.
  const markIssue = (
    reason: "facts-unavailable" | "geometry-unavailable",
    code: string,
  ) => {
    if (!issue) {
      issue = reason;
      detail = node.tag ? `${node.tag}:${code}` : code;
    }
  };
  if (
    !Number.isFinite(opacity) ||
    !Number.isFinite(zoom) ||
    zoom <= 0 ||
    !styles.display ||
    !styles.visibility
  )
    markIssue(
      "facts-unavailable",
      !Number.isFinite(opacity)
        ? `opacity=${styles.opacity}`
        : !Number.isFinite(zoom) || zoom <= 0
          ? `zoom=${styles.zoom}`
          : !styles.display
            ? "display"
            : "visibility",
    );
  if (!styles.transform || !styles["clip-path"] || !styles["mask-image"])
    markIssue(
      "facts-unavailable",
      !styles.transform ? "transform" : !styles["clip-path"] ? "clip-path" : "mask-image",
    );
  else if (!transformScale || styles["clip-path"] !== "none" || styles["mask-image"] !== "none")
    markUnsupported(
      !transformScale
        ? `transform=${styles.transform}`
        : styles["clip-path"] !== "none"
          ? `clip-path=${styles["clip-path"]}`
          : `mask=${styles["mask-image"]}`,
    );

  if (
    !["rotate", "scale", "perspective", "clip", "contain", "overflow-clip-margin"].every(
      (key) => styles[key],
    )
  )
    markIssue(
      "facts-unavailable",
      ["rotate", "scale", "perspective", "clip", "contain", "overflow-clip-margin"]
        .filter((key) => !styles[key])
        .map((key) => `missing-${key}`)
        .join("+"),
    );
  else if (
    !scaleSupported ||
    !["none", "0deg"].includes(styles.rotate) ||
    styles.perspective !== "none" ||
    styles.clip !== "auto" ||
    /(?:^|\s)(paint|strict|content)(?:$|\s)/.test(styles.contain)
  )
    markUnsupported(
      !scaleSupported
        ? `scale=${styles.scale}`
        : !["none", "0deg"].includes(styles.rotate)
          ? `rotate=${styles.rotate}`
          : styles.perspective !== "none"
            ? `perspective=${styles.perspective}`
            : styles.clip !== "auto"
              ? `clip=${styles.clip}`
              : `contain=${styles.contain}`,
    );
  // Do not pretend every DOM ancestor clips out-of-flow descendants. Support
  // the ordinary positioned-container case; other containing-block cases stay
  // explicit, but are only fatal when the clip actually trims the border box.
  if (
    (styles.position === "absolute" && parent.unpositionedClip) ||
    (styles.position === "fixed" && parent.localClip)
  )
    markConditional(`position=${styles.position}+clip`);
  const overflow = [styles["overflow-x"], styles["overflow-y"]];
  if (clipContents && overflow.includes("clip") && styles["overflow-clip-margin"] !== "0px")
    markUnsupported(`overflow-clip-margin=${styles["overflow-clip-margin"]}`);
  if (
    overflow.some(
      (value) => !["visible", "hidden", "clip", "scroll", "auto", "overlay"].includes(value),
    )
  )
    markIssue("facts-unavailable", `overflow=${overflow.join("/")}`);
  const [x, y] = overflow.map((value) => value !== "visible");
  let clip = parent.clip;
  let clips = parent.clips;
  if (clipContents && (x || y)) {
    if (transformed) markUnsupported("clip+transformed");
    const box = node.clientBox;
    if (
      !box ||
      ![box.x, box.y, box.width, box.height].every(Number.isFinite) ||
      box.width < 0 ||
      box.height < 0
    )
      markIssue("geometry-unavailable", "client-box");
    else {
      clip = {
        left: x ? Math.max(clip.left, box.x) : clip.left,
        right: x ? Math.min(clip.right, box.x + box.width) : clip.right,
        top: y ? Math.max(clip.top, box.y) : clip.top,
        bottom: y ? Math.min(clip.bottom, box.y + box.height) : clip.bottom,
      };
      clips = {
        document: node.document,
        backendNodeId: node.backendNodeId,
        x,
        y,
        overflowX: styles["overflow-x"],
        overflowY: styles["overflow-y"],
        box,
        parent: clips,
      };
    }
  }
  const clipsHere = clipContents && (x || y);
  return {
    hidden,
    transformed,
    issue,
    ...(detail ? { issueDetail: detail } : {}),
    ...(conditional ? { conditionalIssue: conditional } : {}),
    clip,
    clips,
    localClip: parent.localClip || clipsHere,
    unpositionedClip:
      styles.position !== "static" ||
      styles.transform !== "none" ||
      /(?:^|\s)layout(?:$|\s)/.test(styles.contain ?? "")
        ? false
        : parent.unpositionedClip || clipsHere,
  };
}

/** A page screenshot rectangle, not an exact mask of visible Canvas pixels.
 * Rounded corners are rendered by the browser and do not invalidate this range. */
export type VisualRegionResult =
  | { status: "available"; borderBox: ViewportRect; crop: ViewportRect; clips?: VisualClipSource }
  | { status: "empty" }
  | { status: "unavailable"; reason: VisualIssueReason; detail?: string };

/** Box and frameVisibleBox must come from the same box kind (Canvas border-box).
 * Frame/viewport clipping is supplied by the shared geometry adapter. */
export function resolveVisualRegion(input: {
  borderBox: ViewportRect | null;
  frameVisibleBox: ViewportRect | null;
  context: VisualContext;
  visibility: string;
}): VisualRegionResult {
  const { borderBox, frameVisibleBox, context, visibility } = input;
  if (context.hidden || visibility === "hidden" || visibility === "collapse")
    return { status: "empty" };
  if (context.issue)
    return {
      status: "unavailable",
      reason: context.issue,
      ...(context.issueDetail ? { detail: context.issueDetail } : {}),
    };
  if (visibility !== "visible")
    return {
      status: "unavailable",
      reason: "facts-unavailable",
      detail: `visibility=${visibility}`,
    };
  if (!borderBox) return { status: "unavailable", reason: "geometry-unavailable", detail: "no-border-box" };
  if (!frameVisibleBox) return { status: "empty" };
  if (
    ![
      borderBox.x,
      borderBox.y,
      borderBox.width,
      borderBox.height,
      frameVisibleBox.x,
      frameVisibleBox.y,
      frameVisibleBox.width,
      frameVisibleBox.height,
    ].every(Number.isFinite)
  )
    return { status: "unavailable", reason: "geometry-unavailable", detail: "non-finite-box" };
  if (
    borderBox.width <= 0 ||
    borderBox.height <= 0 ||
    frameVisibleBox.width < 0 ||
    frameVisibleBox.height < 0 ||
    Object.values(context.clip).some(Number.isNaN)
  )
    return { status: "unavailable", reason: "geometry-unavailable", detail: "non-positive-size" };
  if (context.conditionalIssue) {
    // A containing-block escape can only shrink the crop. When the border box
    // fits entirely inside the clip and the visible frame, no clip can trim it
    // and the ambiguity cannot change the result; otherwise stay explicit.
    const fullyInside =
      borderBox.x >= context.clip.left &&
      borderBox.y >= context.clip.top &&
      borderBox.x + borderBox.width <= context.clip.right &&
      borderBox.y + borderBox.height <= context.clip.bottom &&
      borderBox.x >= frameVisibleBox.x &&
      borderBox.y >= frameVisibleBox.y &&
      borderBox.x + borderBox.width <= frameVisibleBox.x + frameVisibleBox.width &&
      borderBox.y + borderBox.height <= frameVisibleBox.y + frameVisibleBox.height;
    if (!fullyInside) return { status: "unavailable", reason: "geometry-unsupported" };
  }
  const x = Math.max(frameVisibleBox.x, context.clip.left);
  const y = Math.max(frameVisibleBox.y, context.clip.top);
  const right = Math.min(frameVisibleBox.x + frameVisibleBox.width, context.clip.right);
  const bottom = Math.min(frameVisibleBox.y + frameVisibleBox.height, context.clip.bottom);
  return right > x && bottom > y
    ? {
        status: "available",
        borderBox,
        crop: { x, y, width: right - x, height: bottom - y },
        clips: context.clips,
      }
    : { status: "empty" };
}
