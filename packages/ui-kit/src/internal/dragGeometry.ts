// Pure geometry for DragArea: which zone a point is over, where in that zone
// a drop lands, and how fast a pane scrolls near its edges. The mount
// measures; these functions decide.

export interface Point {
  readonly x: number
  readonly y: number
}

export interface Rect {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

export type Axis = "vertical" | "horizontal"

export type Placement = "before" | "after" | "inside"

export type Collision = "pointer" | "closest"

export interface Target {
  readonly zone: string
  readonly placement: Placement
}

// A zone as measured on screen: its whole box, and the part that shows
// inside the panes around it.
export interface ZoneBox {
  readonly id: string
  readonly rect: Rect
  readonly visible: Rect
  readonly axis: Axis | null
}

const contains = (rect: Rect, point: Point): boolean =>
  point.x >= rect.left && point.x < rect.left + rect.width &&
  point.y >= rect.top && point.y < rect.top + rect.height

const area = (rect: Rect): number => rect.width * rect.height

const distanceToCentre = (rect: Rect, point: Point): number =>
  Math.hypot(
    rect.left + rect.width / 2 - point.x,
    rect.top + rect.height / 2 - point.y
  )

// Before or after the middle of a sortable zone, along its axis; inside a
// zone without one. The whole box decides, so a row half scrolled out of
// its pane still splits where it would show.
const placementIn = (zone: ZoneBox, point: Point): Placement =>
  zone.axis === "vertical"
    ? point.y < zone.rect.top + zone.rect.height / 2 ? "before" : "after"
    : zone.axis === "horizontal"
    ? point.x < zone.rect.left + zone.rect.width / 2 ? "before" : "after"
    : "inside"

// The target for `point`. Where zones nest, the smallest that holds the
// point wins, so a card list inside a column takes the drop before the
// column. With `closest`, a point over no zone goes to the nearest one.
export const targetAt = (
  point: Point,
  zones: ReadonlyArray<ZoneBox>,
  collision: Collision
): Target | null => {
  let best: ZoneBox | null = null
  for (const zone of zones) {
    if (!contains(zone.visible, point)) continue
    if (best === null || area(zone.rect) < area(best.rect)) best = zone
  }
  if (best === null && collision === "closest") {
    for (const zone of zones) {
      if (
        best === null ||
        distanceToCentre(zone.visible, point) <
          distanceToCentre(best.visible, point)
      ) best = zone
    }
  }
  return best === null
    ? null
    : { zone: best.id, placement: placementIn(best, point) }
}

// The part of `rect` inside `by`, or null when they don't overlap.
export const clip = (rect: Rect, by: Rect): Rect | null => {
  const left = Math.max(rect.left, by.left)
  const top = Math.max(rect.top, by.top)
  const right = Math.min(rect.left + rect.width, by.left + by.width)
  const bottom = Math.min(rect.top + rect.height, by.top + by.height)
  return right > left && bottom > top
    ? { left, top, width: right - left, height: bottom - top }
    : null
}

export const movedPast = (
  origin: Point,
  point: Point,
  distance: number
): boolean => Math.hypot(point.x - origin.x, point.y - origin.y) >= distance

// Speed along one axis: none away from both ends, rising to `max` within
// `edge` of an end and staying at `max` past it.
const speedAlong = (
  at: number,
  start: number,
  length: number,
  edge: number,
  max: number
): number => {
  const fromStart = at - start
  const fromEnd = start + length - at
  if (fromStart < edge) return -max * (1 - Math.max(0, fromStart) / edge)
  if (fromEnd < edge) return max * (1 - Math.max(0, fromEnd) / edge)
  return 0
}

// Pixels per frame to scroll `pane` while the pointer is at `point`. A
// pointer up to `edge` outside the pane still scrolls it, at full speed;
// one further away has left it.
export const scrollSpeed = (
  point: Point,
  pane: Rect,
  edge: number,
  max: number
): Point => {
  const near = point.x >= pane.left - edge &&
    point.x <= pane.left + pane.width + edge &&
    point.y >= pane.top - edge &&
    point.y <= pane.top + pane.height + edge
  return near
    ? {
      x: speedAlong(point.x, pane.left, pane.width, edge, max),
      y: speedAlong(point.y, pane.top, pane.height, edge, max)
    }
    : { x: 0, y: 0 }
}

// The keyboard's stops, in document order. A sortable zone before the
// item's own lands before it and one after lands after it, so each arrow
// press moves the item one place.
export const keyboardStops = (
  zones: ReadonlyArray<ZoneBox>,
  item: string
): { readonly stops: ReadonlyArray<Target>; readonly start: number } => {
  const own = zones.findIndex((zone) => zone.id === item)
  return {
    stops: zones.map((zone, index): Target => ({
      zone: zone.id,
      placement: zone.axis === null
        ? "inside"
        : own >= 0 && index > own
        ? "after"
        : "before"
    })),
    start: own
  }
}
