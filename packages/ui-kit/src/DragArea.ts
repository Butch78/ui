/**
 * Drag and drop by pointer, touch and keyboard: items dropped on zones, and
 * sortable lists. A headless component.
 *
 * Items and zones carry string ids. A finished drop is a `Dropped` event with
 * the item, the zone and the placement, and the consumer looks its own data
 * up by id. A zone with an axis is one entry of a sortable list: a drop lands
 * before or after it, and `dragAreaReorder` turns the drop into the new
 * order.
 *
 * **Anatomy**
 *
 * | Part      | Element                                                  |
 * | :-------- | :------------------------------------------------------- |
 * | `root`    | any element around every item and zone                   |
 * | `item`    | any element, once per draggable item                     |
 * | `handle`  | any element inside an item that drags it                 |
 * | `zone`    | any element, once per drop target                        |
 * | `preview` | any element, the copy under the pointer while it drags   |
 *
 * `root` adds a visually hidden live region, which says what is happening,
 * and the keyboard instructions the items point to, before the consumer's
 * children. `item` takes `{ element, id, handle?, disabled? }`: with
 * `handle: true` the item drags only from its `handle`, which takes
 * `{ element, id }` and takes focus in the item's place. `zone` takes
 * `{ element, id, axis? }`. `preview` is hidden unless a pointer drags.
 *
 * **Data attributes**
 *
 * - `root`: `data-dragging`, `data-disabled`
 * - `item`: `data-dragging` on the item a drag holds, `data-disabled`
 * - `zone`: `data-over`, and `data-placement` (`before`, `after` or
 *   `inside`), on the zone a drag is over
 *
 * **Keyboard**
 *
 * Space or Enter on a focused item, or its handle, picks it up. The arrow
 * keys step through the zones in document order, one place at a time in a
 * sortable list. Space or Enter drops, and Escape or Tab puts the item back.
 * Escape also ends a pointer drag.
 *
 * **Pointer and touch**
 *
 * A mouse or pen press drags once the pointer moves `distance` pixels, so a
 * click still clicks. A touch with `pressDelay` drags once the finger holds
 * still that long, so a swipe still scrolls. While a press is held, the
 * browser's own drag of selected text or an image is cancelled, and a drag
 * clears the selection. Zones scrolled out of view inside a pane take no
 * drop. With `autoScroll`, the panes around the drag and the page scroll
 * while the pointer holds near their edges.
 *
 * **Example** (A sortable list)
 *
 * ```ts import.meta.vitest
 * import { UiSchema } from "@effect/ui"
 * import { DragArea, dragAreaReorder } from "@effect/ui-kit"
 * import { Html, HtmlServer } from "@effect/ui/html"
 * import { Effect, Schema } from "effect"
 *
 * const Message = UiSchema.TaggedEnum({
 *   DroppedTask: {
 *     item: Schema.String,
 *     zone: Schema.String,
 *     placement: Schema.Literals(["before", "after", "inside"])
 *   }
 * })
 *
 * const Tasks = Html.component({
 *   name: "Tasks",
 *   model: Schema.Struct({ order: Schema.Array(Schema.String) }),
 *   message: Message
 * }).make({
 *   init: () => ({ order: ["write", "review", "publish"] }),
 *   update: {
 *     DroppedTask: ($, drop) =>
 *       $.evolve({ order: (order) => dragAreaReorder(order, drop) })
 *   },
 *   view: (h, model) =>
 *     DragArea(h, {
 *       onEmit: (event) =>
 *         event._tag === "Dropped" ? Message.DroppedTask(event) : undefined,
 *       view: (dragArea) =>
 *         dragArea.root(h.ul.class("tasks")).children(
 *           ...model.order.map((id) =>
 *             dragArea.zone({
 *               element: dragArea.item({ element: h.li.key(id), id }),
 *               id,
 *               axis: "vertical"
 *             }).children(id)
 *           )
 *         )
 *     })
 * })
 *
 * const { html } = await Effect.runPromise(HtmlServer.renderToHtml(Tasks, {}))
 * if (
 *   !html.includes("tasks") ||
 *   !html.includes("aria-roledescription=\"draggable\"") ||
 *   !html.includes("role=\"status\"")
 * ) throw new Error("expected a sortable list with its live region")
 * ```
 *
 * @stability experimental
 * @since 0.1.0
 */
import type * as Component from "@effect/ui/Component"
import * as Html from "@effect/ui/html/Html"
import * as Mount from "@effect/ui/Mount"
import * as UiSchema from "@effect/ui/UiSchema"
import * as View from "@effect/ui/View"
import * as Effect from "effect/Effect"
import * as Queue from "effect/Queue"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import { flag, visuallyHidden, withStyle } from "./internal/attributes.ts"
import {
  clip,
  keyboardStops,
  movedPast,
  type Point,
  type Rect,
  scrollSpeed,
  type Target,
  targetAt,
  type ZoneBox
} from "./internal/dragGeometry.ts"

// -- schemas -----------------------------------------------------------------

/**
 * Where a drop lands in its zone: `before` or `after` an entry of a sortable
 * list, or `inside` a zone without an axis.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export const DragAreaPlacement = Schema.Literals(["before", "after", "inside"])

/**
 * Where a drop lands in its zone.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type DragAreaPlacement = typeof DragAreaPlacement.Type

const TargetSchema = Schema.Struct({
  zone: Schema.String,
  placement: DragAreaPlacement
})

/**
 * What a screen reader hears. `{item}` and `{zone}` take the spoken names
 * from `labels`.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export const DragAreaPhrases = Schema.Struct({
  instructions: Schema.String,
  pickedUp: Schema.String,
  over: Schema.String,
  before: Schema.String,
  after: Schema.String,
  notOver: Schema.String,
  dropped: Schema.String,
  putBack: Schema.String
})

/**
 * What a screen reader hears from a `DragArea`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type DragAreaPhrases = typeof DragAreaPhrases.Type

/**
 * The phrases a `DragArea` uses when its props give none.
 *
 * @stability experimental
 * @category constants
 * @since 0.1.0
 */
export const dragAreaEnglishPhrases: DragAreaPhrases = {
  instructions:
    "Press Space or Enter to pick up. Use the arrow keys to move, Space or Enter to drop, Escape to put it back.",
  pickedUp: "Picked up {item}.",
  over: "{item} is over {zone}.",
  before: "{item} is before {zone}.",
  after: "{item} is after {zone}.",
  notOver: "{item} is not over a drop place.",
  dropped: "{item} was dropped on {zone}.",
  putBack: "{item} was put back."
}

/**
 * A `DragArea`'s props, a Schema.
 *
 * **Details**
 *
 * - `distance`: pixels a mouse or pen moves before a press drags. 8 by
 *   default. Read when a press starts.
 * - `pressDelay`: milliseconds a finger holds still before a touch drags.
 *   0 by default, so touch drags like a mouse.
 * - `collision`: `pointer`, the zone under the pointer or none, by default;
 *   or `closest`, the nearest zone when the pointer is over none.
 * - `follow`: `preview`, the consumer's `preview` part, by default; or
 *   `item`, the item itself, moved with a transform.
 * - `autoScroll`: scroll the panes around the drag and the page near their
 *   edges. True by default.
 * - `labels`: spoken names of items and zones, by id. An id without one is
 *   read as it is.
 * - `phrases`: what a screen reader hears, `dragAreaEnglishPhrases` by
 *   default.
 * - `disabled`: no drag starts, and one under way puts its item back.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export const DragAreaProps = Schema.Struct({
  distance: Schema.optional(Schema.Finite),
  pressDelay: Schema.optional(Schema.Finite),
  collision: Schema.optional(Schema.Literals(["pointer", "closest"])),
  follow: Schema.optional(Schema.Literals(["preview", "item"])),
  autoScroll: Schema.optional(Schema.Boolean),
  labels: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  phrases: Schema.optional(DragAreaPhrases),
  disabled: Schema.optional(Schema.Boolean)
})

/**
 * The props of a `DragArea`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type DragAreaProps = typeof DragAreaProps.Type

/**
 * What a `DragArea` reports. `Dropped`: an item was dropped on a zone.
 * `PutBack`: a drag ended over no zone, or was cancelled.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export const DragAreaEvents = UiSchema.TaggedEnum({
  Dropped: {
    item: Schema.String,
    zone: Schema.String,
    placement: DragAreaPlacement
  },
  PutBack: { item: Schema.String }
})

/**
 * What a `DragArea` emits.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type DragAreaEvents = typeof DragAreaEvents.Type

const Via = Schema.Literals(["pointer", "keyboard"])

const Drag = Schema.Struct({
  item: Schema.String,
  via: Via,
  // The pointer, where it holds the item from its top left, the item's size,
  // and where the item sits without the drag, for `follow: "item"`.
  x: Schema.Finite,
  y: Schema.Finite,
  grabX: Schema.Finite,
  grabY: Schema.Finite,
  width: Schema.Finite,
  height: Schema.Finite,
  left: Schema.Finite,
  top: Schema.Finite,
  over: Schema.NullOr(TargetSchema)
})

type Drag = typeof Drag.Type

const DragAreaModel = Schema.Struct({
  drag: Schema.NullOr(Drag),
  announcement: Schema.String
})

type DragAreaModel = typeof DragAreaModel.Type

const DragAreaMessage = UiSchema.TaggedEnum({
  PickedUp: { drag: Drag },
  Moved: {
    x: Schema.Finite,
    y: Schema.Finite,
    left: Schema.Finite,
    top: Schema.Finite,
    over: Schema.NullOr(TargetSchema)
  },
  Released: { over: Schema.NullOr(TargetSchema) },
  Cancelled: {}
})

type DragAreaMessage = typeof DragAreaMessage.Type

// -- reordering --------------------------------------------------------------

/**
 * The ids of a sortable list after `drop`, where the list's zones carry the
 * same ids as its items. Returns `ids` itself when nothing moves: an item or
 * zone the list doesn't hold, an `inside` drop, or a drop next to the item's
 * own place.
 *
 * @stability experimental
 * @category utilities
 * @since 0.1.0
 */
export const dragAreaReorder = <Id extends string>(
  ids: ReadonlyArray<Id>,
  drop: {
    readonly item: string
    readonly zone: string
    readonly placement: DragAreaPlacement
  }
): ReadonlyArray<Id> => {
  const from = ids.findIndex((id) => id === drop.item)
  const moved = ids[from]
  if (
    moved === undefined || drop.placement === "inside" ||
    drop.zone === drop.item || !ids.some((id) => id === drop.zone)
  ) return ids
  const rest = ids.filter((_, index) => index !== from)
  const at = rest.findIndex((id) => id === drop.zone)
  const insertAt = drop.placement === "before" ? at : at + 1
  if (insertAt === from) return ids
  return [...rest.slice(0, insertAt), moved, ...rest.slice(insertAt)]
}

// -- announcements -----------------------------------------------------------

const spoken = (props: DragAreaProps, id: string): string =>
  props.labels?.[id] ?? id

const phrasesOf = (props: DragAreaProps): DragAreaPhrases =>
  props.phrases ?? dragAreaEnglishPhrases

const say = (
  template: string,
  props: DragAreaProps,
  item: string,
  zone?: string
): string =>
  template.replaceAll("{item}", spoken(props, item)).replaceAll(
    "{zone}",
    zone === undefined ? "" : spoken(props, zone)
  )

const overPhrase = (
  props: DragAreaProps,
  item: string,
  over: Target | null
): string => {
  const phrases = phrasesOf(props)
  if (over === null) return say(phrases.notOver, props, item)
  const template = over.placement === "before"
    ? phrases.before
    : over.placement === "after"
    ? phrases.after
    : phrases.over
  return say(template, props, item, over.zone)
}

const sameTarget = (a: Target | null, b: Target | null): boolean =>
  a === null || b === null
    ? a === b
    : a.zone === b.zone && a.placement === b.placement

// -- the DOM -----------------------------------------------------------------

const ITEM = "data-drag-item"
const ZONE = "data-drag-zone"
const AXIS = "data-drag-axis"
const HANDLE = "data-drag-handle"
const HAS_HANDLE = "data-drag-has-handle"
// A finger that moves this far before `pressDelay` ends is scrolling.
const TOUCH_TOLERANCE = 5
// Auto-scroll: how near an edge scrolling starts, and its top speed per frame.
const SCROLL_EDGE = 40
const SCROLL_MAX = 20

interface Held {
  readonly id: string
  readonly element: HTMLElement
}

const pointOf = (event: PointerEvent): Point => ({
  x: event.clientX,
  y: event.clientY
})

const isPickKey = (key: string): boolean => key === " " || key === "Enter"

// The enabled item `target` grabs within `root`: any part of an item, or for
// an item with a handle, only its handle. `grip` takes the keyboard.
const itemAt = (
  root: HTMLElement,
  target: EventTarget | null
): (Held & { readonly grip: HTMLElement }) | null => {
  if (!(target instanceof Element)) return null
  const element = target.closest<HTMLElement>(`[${ITEM}]`)
  const id = element?.getAttribute(ITEM)
  if (
    element === null || id === null || id === undefined ||
    !root.contains(element) || element.hasAttribute("data-disabled")
  ) return null
  if (!element.hasAttribute(HAS_HANDLE)) return { id, element, grip: element }
  const handle = target.closest<HTMLElement>(`[${HANDLE}]`)
  return handle !== null && element.contains(handle) &&
      handle.getAttribute(HANDLE) === id
    ? { id, element, grip: handle }
    : null
}

const rectOf = ({ height, left, top, width }: DOMRect): Rect => ({
  left,
  top,
  width,
  height
})

// Where `element` is laid out, without the transform a drag put on it.
const naturalRect = (element: HTMLElement): Rect => {
  const { transform } = element.style
  if (transform === "") return rectOf(element.getBoundingClientRect())
  element.style.transform = ""
  const rect = rectOf(element.getBoundingClientRect())
  element.style.transform = transform
  return rect
}

const clips = (value: string): boolean =>
  value === "hidden" || value === "clip" || value === "auto" ||
  value === "scroll" || value === "overlay"

// The part of `rect` that shows inside every pane around `element` that
// hides or scrolls its overflow, or null.
const visiblePart = (element: HTMLElement, rect: Rect): Rect | null => {
  let shown: Rect | null = rect
  for (
    let pane = element.parentElement;
    pane !== null && shown !== null;
    pane = pane.parentElement
  ) {
    const style = getComputedStyle(pane)
    if (clips(style.overflowX) || clips(style.overflowY)) {
      shown = clip(shown, rectOf(pane.getBoundingClientRect()))
    }
  }
  return shown
}

// The zones in document order that show, without those inside the held
// item: an item can't be dropped into itself. The held item's own zone is
// measured where it sits, not where a drag moved it.
const zonesIn = (root: HTMLElement, held: HTMLElement): Array<ZoneBox> =>
  Array.from(root.querySelectorAll<HTMLElement>(`[${ZONE}]`)).flatMap(
    (element) => {
      const id = element.getAttribute(ZONE)
      if (id === null || (element !== held && held.contains(element))) {
        return []
      }
      const rect = element === held
        ? naturalRect(element)
        : rectOf(element.getBoundingClientRect())
      const visible = visiblePart(element, rect)
      const axis = element.getAttribute(AXIS)
      return visible === null ? [] : [{
        id,
        rect,
        visible,
        axis: axis === "vertical" || axis === "horizontal" ? axis : null
      }]
    }
  )

const zoneElement = (root: HTMLElement, id: string): HTMLElement | null =>
  Array.from(root.querySelectorAll<HTMLElement>(`[${ZONE}]`)).find(
    (element) => element.getAttribute(ZONE) === id
  ) ?? null

const scrolls = (value: string): boolean =>
  value === "auto" || value === "scroll" || value === "overlay"

// The panes that can scroll around `elements`, innermost first and each
// once, then the page.
const scrollPanesOf = (
  elements: ReadonlyArray<HTMLElement>
): Array<HTMLElement> => {
  const panes: Array<HTMLElement> = []
  for (const start of elements) {
    for (
      let element: HTMLElement | null = start;
      element !== null;
      element = element.parentElement
    ) {
      if (panes.includes(element)) continue
      const style = getComputedStyle(element)
      if (
        (scrolls(style.overflowY) &&
          element.scrollHeight > element.clientHeight) ||
        (scrolls(style.overflowX) && element.scrollWidth > element.clientWidth)
      ) panes.push(element)
    }
  }
  const page = elements[0]?.ownerDocument.scrollingElement
  if (page instanceof HTMLElement && !panes.includes(page)) panes.push(page)
  return panes
}

const paneRect = (pane: HTMLElement): Rect => {
  const view = pane.ownerDocument.defaultView
  return pane === pane.ownerDocument.scrollingElement && view !== null
    ? { left: 0, top: 0, width: view.innerWidth, height: view.innerHeight }
    : rectOf(pane.getBoundingClientRect())
}

// Scrolls the innermost pane that can move as `point` asks, and tells
// whether one moved.
const scrollTowards = (
  panes: ReadonlyArray<HTMLElement>,
  point: Point
): boolean => {
  for (const pane of panes) {
    const speed = scrollSpeed(point, paneRect(pane), SCROLL_EDGE, SCROLL_MAX)
    if (speed.x === 0 && speed.y === 0) continue
    const { scrollLeft, scrollTop } = pane
    pane.scrollTop = scrollTop + speed.y
    pane.scrollLeft = scrollLeft + speed.x
    if (pane.scrollTop !== scrollTop || pane.scrollLeft !== scrollLeft) {
      return true
    }
  }
  return false
}

interface Press {
  readonly pointerId: number
  readonly held: Held
  readonly origin: Point
  readonly delayed: boolean
  timer: ReturnType<typeof setTimeout> | undefined
}

// Presses on items, the pointer's moves and release anywhere in the
// document, the keys on a focused item, and auto-scroll. Everything it
// learns goes to `update` as a message; the Model decides what the drag
// looks like.
const TrackDrag = Mount.makeStream(
  "TrackDrag",
  {
    args: {
      disabled: Schema.Boolean,
      distance: Schema.Finite,
      pressDelay: Schema.Finite,
      collision: Schema.Literals(["pointer", "closest"]),
      autoScroll: Schema.Boolean
    }
  },
  (root: unknown, args, changes) =>
    Stream.callback<DragAreaMessage>((queue) =>
      Effect.gen(function*() {
        // `root` takes any element, so its node arrives untyped.
        if (!(root instanceof HTMLElement)) {
          return yield* Effect.die(
            new Error("DragArea: the root part must be an HTML element")
          )
        }
        const node = root
        const document = node.ownerDocument
        const view = document.defaultView
        let settings = args
        let press: Press | null = null
        let pointerDrag:
          | { readonly pointerId: number; readonly held: Held }
          | null = null
        let keyboard:
          | {
            readonly held: Held
            readonly stops: ReadonlyArray<Target>
            index: number
          }
          | null = null
        let last: Point = { x: 0, y: 0 }
        let frame: number | undefined
        // The document's listeners for the press or drag under way.
        let listening: AbortController | undefined
        const send = (message: DragAreaMessage) => {
          Queue.offerUnsafe(queue, message)
        }
        const targetFor = (point: Point, held: HTMLElement) =>
          targetAt(point, zonesIn(node, held), settings.collision)
        const report = (point: Point, held: Held) => {
          const natural = naturalRect(held.element)
          send(DragAreaMessage.Moved({
            ...point,
            left: natural.left,
            top: natural.top,
            over: targetFor(point, held.element)
          }))
        }
        // While the pointer holds near an edge, scroll a frame at a time
        // and find the target again under the content that moved.
        const autoScroll = () => {
          frame = undefined
          if (pointerDrag === null || !settings.autoScroll || view === null) {
            return
          }
          const over = targetFor(last, pointerDrag.held.element)
          const zone = over === null ? null : zoneElement(node, over.zone)
          const around = zone === null
            ? [pointerDrag.held.element]
            : [zone, pointerDrag.held.element]
          if (scrollTowards(scrollPanesOf(around), last)) {
            report(last, pointerDrag.held)
          }
          frame = view.requestAnimationFrame(autoScroll)
        }
        const endPress = () => {
          if (frame !== undefined) view?.cancelAnimationFrame(frame)
          frame = undefined
          if (press?.timer !== undefined) clearTimeout(press.timer)
          if (
            pointerDrag !== null &&
            node.hasPointerCapture?.(pointerDrag.pointerId) === true
          ) node.releasePointerCapture(pointerDrag.pointerId)
          press = null
          pointerDrag = null
          listening?.abort()
          listening = undefined
        }
        // The click that ends a drag isn't a click on the item.
        const swallowNextClick = () => {
          const swallow = (event: MouseEvent) => {
            event.stopPropagation()
            event.preventDefault()
          }
          document.addEventListener("click", swallow, {
            capture: true,
            once: true
          })
          setTimeout(() => {
            document.removeEventListener("click", swallow, { capture: true })
          }, 0)
        }
        const start = (current: Press, point: Point) => {
          const rect = current.held.element.getBoundingClientRect()
          pointerDrag = { pointerId: current.pointerId, held: current.held }
          press = null
          last = point
          document.getSelection()?.removeAllRanges()
          node.setPointerCapture?.(current.pointerId)
          send(DragAreaMessage.PickedUp({
            drag: {
              item: current.held.id,
              via: "pointer",
              x: point.x,
              y: point.y,
              grabX: current.origin.x - rect.left,
              grabY: current.origin.y - rect.top,
              width: rect.width,
              height: rect.height,
              left: rect.left,
              top: rect.top,
              over: targetFor(point, current.held.element)
            }
          }))
          if (view !== null && frame === undefined) {
            frame = view.requestAnimationFrame(autoScroll)
          }
        }
        const onMove = (event: PointerEvent) => {
          const point = pointOf(event)
          if (
            pointerDrag !== null && event.pointerId === pointerDrag.pointerId
          ) {
            event.preventDefault()
            last = point
            report(point, pointerDrag.held)
            return
          }
          if (press === null || event.pointerId !== press.pointerId) return
          if (press.delayed) {
            // A finger that moves before the hold ends is scrolling.
            if (movedPast(press.origin, point, TOUCH_TOLERANCE)) endPress()
            return
          }
          if (movedPast(press.origin, point, settings.distance)) {
            start(press, point)
          }
        }
        const onUp = (event: PointerEvent) => {
          if (
            pointerDrag !== null && event.pointerId === pointerDrag.pointerId
          ) {
            const over = targetFor(pointOf(event), pointerDrag.held.element)
            swallowNextClick()
            endPress()
            send(DragAreaMessage.Released({ over }))
            return
          }
          if (press !== null && event.pointerId === press.pointerId) endPress()
        }
        const onCancel = (event: PointerEvent) => {
          const dragging = pointerDrag !== null &&
            event.pointerId === pointerDrag.pointerId
          if (
            dragging || (press !== null && event.pointerId === press.pointerId)
          ) endPress()
          if (dragging) send(DragAreaMessage.Cancelled())
        }
        const onEscape = (event: KeyboardEvent) => {
          if (event.key !== "Escape" || pointerDrag === null) return
          event.preventDefault()
          endPress()
          send(DragAreaMessage.Cancelled())
        }
        // The browser's own drag of selected text or an image would cancel
        // the pointer, and a drag must not select text as it goes.
        const blockNativeDrag = (event: Event) => {
          event.preventDefault()
        }
        const blockSelection = (event: Event) => {
          if (pointerDrag !== null) event.preventDefault()
        }
        // A touch drag mustn't scroll the page under it.
        const holdPage = (event: TouchEvent) => {
          if (pointerDrag !== null) event.preventDefault()
        }
        const onDown = (event: PointerEvent) => {
          if (
            settings.disabled || press !== null || pointerDrag !== null ||
            keyboard !== null || event.button !== 0 || event.defaultPrevented
          ) return
          const held = itemAt(node, event.target)
          if (held === null) return
          const current: Press = {
            pointerId: event.pointerId,
            held,
            origin: pointOf(event),
            delayed: event.pointerType === "touch" && settings.pressDelay > 0,
            timer: undefined
          }
          press = current
          listening = new AbortController()
          const { signal } = listening
          document.addEventListener("pointermove", onMove, { signal })
          document.addEventListener("pointerup", onUp, { signal })
          document.addEventListener("pointercancel", onCancel, { signal })
          document.addEventListener("keydown", onEscape, { signal })
          document.addEventListener("touchmove", holdPage, {
            signal,
            passive: false
          })
          document.addEventListener("dragstart", blockNativeDrag, {
            signal,
            capture: true
          })
          document.addEventListener("selectstart", blockSelection, {
            signal,
            capture: true
          })
          if (current.delayed) {
            current.timer = setTimeout(() => {
              if (press === current) start(current, current.origin)
            }, settings.pressDelay)
          }
        }
        const step = (by: number) => {
          if (keyboard === null || keyboard.stops.length === 0) return
          keyboard.index = Math.min(
            keyboard.stops.length - 1,
            Math.max(0, keyboard.index + by)
          )
          send(DragAreaMessage.Moved({
            x: 0,
            y: 0,
            left: 0,
            top: 0,
            over: keyboard.stops[keyboard.index] ?? null
          }))
        }
        const onKey = (event: KeyboardEvent) => {
          if (keyboard !== null) {
            const { key } = event
            if (key === "ArrowDown" || key === "ArrowRight") step(1)
            else if (key === "ArrowUp" || key === "ArrowLeft") step(-1)
            else if (isPickKey(key)) {
              const over = keyboard.stops[keyboard.index] ?? null
              keyboard = null
              send(DragAreaMessage.Released({ over }))
            } else if (key === "Escape" || key === "Tab") {
              keyboard = null
              send(DragAreaMessage.Cancelled())
            } else return
            // Tab still moves focus after it cancels.
            if (key !== "Tab") event.preventDefault()
            return
          }
          if (
            settings.disabled || pointerDrag !== null || !isPickKey(event.key)
          ) return
          const held = itemAt(node, event.target)
          // Only a key on the item or its handle: a button inside keeps its
          // own keys.
          if (held === null || held.grip !== event.target) return
          event.preventDefault()
          const { start: index, stops } = keyboardStops(
            zonesIn(node, held.element),
            held.id
          )
          keyboard = { held, stops, index }
          send(DragAreaMessage.PickedUp({
            drag: {
              item: held.id,
              via: "keyboard",
              x: 0,
              y: 0,
              grabX: 0,
              grabY: 0,
              width: 0,
              height: 0,
              left: 0,
              top: 0,
              over: stops[index] ?? null
            }
          }))
        }
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            node.addEventListener("pointerdown", onDown)
            node.addEventListener("keydown", onKey)
          }),
          () =>
            Effect.sync(() => {
              node.removeEventListener("pointerdown", onDown)
              node.removeEventListener("keydown", onKey)
              endPress()
            })
        )
        yield* Stream.runForEach(changes, (next) =>
          Effect.sync(() => {
            settings = next
            // An area disabled mid-drag puts the item back.
            if (next.disabled && (pointerDrag !== null || keyboard !== null)) {
              endPress()
              keyboard = null
              send(DragAreaMessage.Cancelled())
            }
          })).pipe(Effect.forkScoped)
      })
    )
)

// -- parts -------------------------------------------------------------------

const previewStyle = (drag: Drag): string =>
  [
    "position:fixed",
    "box-sizing:border-box",
    "left:0",
    "top:0",
    `width:${drag.width}px`,
    `height:${drag.height}px`,
    `transform:translate3d(${drag.x - drag.grabX}px,${
      drag.y - drag.grabY
    }px,0)`,
    "pointer-events:none",
    "z-index:2147483647"
  ].join(";")

const followStyle = (drag: Drag): string =>
  [
    `transform:translate3d(${drag.x - drag.grabX - drag.left}px,${
      drag.y - drag.grabY - drag.top
    }px,0)`,
    "position:relative",
    "z-index:1",
    "pointer-events:none"
  ].join(";")

const ended = (
  $: { readonly props: DragAreaProps },
  item: string
): DragAreaModel => ({
  drag: null,
  announcement: say(phrasesOf($.props).putBack, $.props, item)
})

/**
 * A headless drag area. Call it with the consumer's `h`, the `props`, an
 * `onEmit` for `Dropped` and `PutBack`, and a `view` closure that draws the
 * parts.
 *
 * **Details**
 *
 * The parts also return `dragging`, the id a drag holds or `null`, `over`,
 * the target under it or `null`, and `via`, `"pointer"` or `"keyboard"` or
 * `null`, for markup that depends on them. Draw `preview` while `via` is
 * `"pointer"` and `follow` is `"preview"`.
 *
 * The drag area's own attributes win over the ones the consumer set on the
 * builder before the part: on `root`, the data attributes; on `item` and
 * `handle`, `tabindex`, `aria-roledescription`, `aria-describedby`,
 * `aria-pressed`, `aria-disabled` and the data attributes; on `zone`, the
 * data attributes; on `preview`, `aria-hidden` and `hidden`. Its inline
 * style is added to the consumer's, after it. Every other attribute stays
 * the consumer's.
 *
 * History restore saves nothing of it: after Back, forward or a reload it
 * starts from `init`.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export const DragArea = Html.component({
  name: "DragArea",
  props: DragAreaProps,
  model: DragAreaModel,
  message: DragAreaMessage,
  events: DragAreaEvents,
  restore: false
}).make({
  init: () => ({ drag: null, announcement: "" }),
  update: {
    PickedUp: ($, { drag }) =>
      $.props.disabled === true || $.model.drag !== null
        ? $.model
        : $.set({
          drag,
          announcement: say(phrasesOf($.props).pickedUp, $.props, drag.item)
        }),
    Moved: ($, { left, over, top, x, y }) => {
      const { drag } = $.model
      if (drag === null) return $.model
      return $.set({
        drag: { ...drag, x, y, left, top, over },
        announcement: sameTarget(drag.over, over)
          ? $.model.announcement
          : overPhrase($.props, drag.item, over)
      })
    },
    Released: ($, { over }) => {
      const { drag } = $.model
      if (drag === null) return $.model
      if (over === null) {
        return $.set(ended($, drag.item)).emit(
          DragAreaEvents.PutBack({ item: drag.item })
        )
      }
      return $.set({
        drag: null,
        announcement: say(
          phrasesOf($.props).dropped,
          $.props,
          drag.item,
          over.zone
        )
      }).emit(DragAreaEvents.Dropped({ item: drag.item, ...over }))
    },
    Cancelled: ($) =>
      $.model.drag === null
        ? $.model
        : $.set(ended($, $.model.drag.item)).emit(
          DragAreaEvents.PutBack({ item: $.model.drag.item })
        )
  },
  parts: (p, model) => {
    const props = p.props
    const disabled = props.disabled === true
    const { drag } = model
    const over = drag?.over ?? null
    const follow = props.follow ?? "preview"
    const instructionsId = p.id("instructions")
    // What makes an element the one a user grabs: focus, and what a screen
    // reader says about it.
    const grabbed = (id: string, off: boolean) => ({
      tabindex: off ? undefined : "0",
      "aria-roledescription": "draggable",
      "aria-describedby": instructionsId,
      "aria-pressed": drag?.item === id ? "true" : undefined,
      "aria-disabled": off ? "true" : undefined
    })
    const live = View.toNode(
      new Html.Element<never>("div")
        .attrs({
          role: "status",
          "aria-live": "assertive",
          "aria-atomic": "true",
          style: visuallyHidden
        })
        .children(model.announcement)
    )
    const instructions = View.toNode(
      new Html.Element<never>("div")
        .attrs({ id: instructionsId, style: visuallyHidden })
        .children(phrasesOf(props).instructions)
    )
    const itemPart = p.part((
      b,
      id: string,
      handle: boolean,
      off: boolean
    ) => {
      const moved = follow === "item" && drag !== null &&
        drag.via === "pointer" && drag.item === id
      const item = b.attrs({
        [ITEM]: id,
        [HAS_HANDLE]: flag(handle),
        "data-dragging": flag(drag?.item === id),
        "data-disabled": flag(off),
        ...(handle
          ? {
            tabindex: undefined,
            "aria-roledescription": undefined,
            "aria-describedby": undefined,
            "aria-pressed": undefined,
            "aria-disabled": undefined
          }
          : grabbed(id, off))
      })
      return moved
        ? item.forward((node) =>
          node.attr(
            "style",
            withStyle(node.elementAttrs.style, followStyle(drag))
          )
        )
        : item
    })
    const handlePart = p.part((b, id: string, off: boolean) =>
      b.attrs({ [HANDLE]: id, ...grabbed(id, off) })
    )
    const zonePart = p.part((b, id: string, axis: string | undefined) =>
      b.attrs({
        [ZONE]: id,
        [AXIS]: axis,
        "data-over": flag(over?.zone === id),
        "data-placement": over?.zone === id ? over.placement : undefined
      })
    )
    return {
      dragging: drag === null ? null : drag.item,
      over,
      via: drag === null ? null : drag.via,
      root: p.part((b) =>
        b
          .attrs({
            "data-dragging": flag(drag !== null),
            "data-disabled": flag(disabled)
          })
          .onMount(TrackDrag({
            disabled,
            distance: props.distance ?? 8,
            pressDelay: props.pressDelay ?? 0,
            collision: props.collision ?? "pointer",
            autoScroll: props.autoScroll ?? true
          }))
          .children(live, instructions)
      ),
      item: View.wrapPart(
        itemPart,
        <B extends View.PartTarget<string>>(
          { disabled: itemDisabled, element, handle, id }: {
            readonly element: B
            readonly id: string
            readonly handle?: boolean | undefined
            readonly disabled?: boolean | undefined
          }
        ): ReturnType<B["attr"]> =>
          itemPart(
            element,
            id,
            handle === true,
            disabled || itemDisabled === true
          ) as ReturnType<B["attr"]>
      ),
      handle: View.wrapPart(
        handlePart,
        <B extends View.PartTarget<string>>(
          { element, id }: { readonly element: B; readonly id: string }
        ): ReturnType<B["attr"]> =>
          handlePart(element, id, disabled) as ReturnType<B["attr"]>
      ),
      zone: View.wrapPart(
        zonePart,
        <B extends View.PartTarget<string>>(
          { axis, element, id }: {
            readonly element: B
            readonly id: string
            readonly axis?: "vertical" | "horizontal" | undefined
          }
        ): ReturnType<B["attr"]> =>
          zonePart(element, id, axis) as ReturnType<B["attr"]>
      ),
      preview: p.part((b) =>
        b.attr("aria-hidden", "true").forward((node) =>
          drag === null || drag.via !== "pointer"
            ? node.attr("hidden", "")
            : node.attr("hidden", undefined).attr(
              "style",
              withStyle(node.elementAttrs.style, previewStyle(drag))
            )
        )
      )
    }
  }
})

/**
 * The parts a `DragArea` passes to its `view`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type DragAreaParts = Component.Headless.Parts<typeof DragArea>
