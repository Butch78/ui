// @vitest-environment happy-dom
import { UiSchema } from "@effect/ui"
import { DragArea, dragAreaReorder } from "@effect/ui-kit"
import { BrowserHost, Html } from "@effect/ui/html"
import { assert, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { describe } from "vitest"
import { container, tick } from "./utils/document.ts"

const PageProps = Schema.Struct({
  pressDelay: Schema.optional(Schema.Finite),
  collision: Schema.optional(Schema.Literals(["pointer", "closest"])),
  follow: Schema.optional(Schema.Literals(["preview", "item"])),
  autoScroll: Schema.optional(Schema.Boolean),
  handles: Schema.optional(Schema.Boolean),
  locked: Schema.optional(Schema.String)
})

const Message = UiSchema.TaggedEnum({
  Dropped: {
    item: Schema.String,
    zone: Schema.String,
    placement: Schema.Literals(["before", "after", "inside"])
  },
  PutBack: { item: Schema.String },
  ClickedDisable: {}
})

// Rows a, b and c of a sortable list in a pane that scrolls, a bin, a
// preview, and a button that disables the area. Each drop and put back is
// logged.
const Page = Html.component({
  name: "Page",
  props: PageProps,
  model: Schema.Struct({
    order: Schema.Array(Schema.String),
    log: Schema.Array(Schema.String),
    disabled: Schema.Boolean
  }),
  message: Message
}).make({
  init: () => ({ order: ["a", "b", "c"], log: [], disabled: false }),
  update: {
    Dropped: ($, drop) =>
      $.set({
        ...$.model,
        order: drop.placement === "inside"
          ? $.model.order.filter((id) => id !== drop.item)
          : dragAreaReorder($.model.order, drop),
        log: [
          ...$.model.log,
          `dropped ${drop.item} ${drop.placement} ${drop.zone}`
        ]
      }),
    PutBack: ($, { item }) =>
      $.evolve({ log: (log) => [...log, `put back ${item}`] }),
    ClickedDisable: ($) => $.evolve({ disabled: true })
  },
  view: (h, model) =>
    h.div.children(
      DragArea(h, {
        props: {
          labels: { a: "Alpha", b: "Beta", c: "Gamma", bin: "the bin" },
          pressDelay: h.props.pressDelay,
          collision: h.props.collision,
          follow: h.props.follow,
          autoScroll: h.props.autoScroll,
          disabled: model.disabled
        },
        onEmit: (event) =>
          event._tag === "Dropped"
            ? Message.Dropped(event)
            : Message.PutBack(event),
        view: (dragArea) =>
          dragArea.root(h.div.class("area")).children(
            h.div.class("pane").attr("style", "overflow-y:auto").children(
              h.ul.children(
                ...model.order.map((id) =>
                  dragArea.zone({
                    element: dragArea.item({
                      element: h.li.key(id).class("row row-" + id),
                      id,
                      handle: h.props.handles === true,
                      disabled: h.props.locked === id
                    }),
                    id,
                    axis: "vertical"
                  }).children(
                    h.props.handles === true
                      ? dragArea.handle({
                        element: h.span.class("grip grip-" + id),
                        id
                      }).children("grip")
                      : h.span,
                    h.span.children(id)
                  )
                )
              )
            ),
            dragArea.zone({ element: h.div.class("bin"), id: "bin" })
              .children("Bin"),
            dragArea.preview(h.div.class("preview")).children(
              dragArea.dragging ?? ""
            )
          )
      }),
      h.button.class("disable").on("click", Message.ClickedDisable()),
      h.ol.class("log").children(
        ...model.log.map((line, index) =>
          h.li.key(String(index)).children(line)
        )
      )
    )
})

const rect = (left: number, top: number, width: number, height: number) => () =>
  DOMRect.fromRect({ x: left, y: top, width, height })

// happy-dom has no layout. Rows are 40 px tall from the top, in a pane that
// shows all three; the bin sits below them.
const layOut = (app: HTMLElement) => {
  for (const row of app.querySelectorAll<HTMLElement>(".row")) {
    const index = ["a", "b", "c"].indexOf(
      row.getAttribute("data-drag-item") ?? ""
    )
    row.getBoundingClientRect = rect(0, index * 40, 200, 40)
  }
  app.querySelector<HTMLElement>(".pane")!.getBoundingClientRect = rect(
    0,
    0,
    200,
    120
  )
  app.querySelector<HTMLElement>(".bin")!.getBoundingClientRect = rect(
    0,
    200,
    200,
    100
  )
}

// A pane 100 px tall that shows the top of 1000 px of content.
const scrollablePane = (app: HTMLElement) => {
  const pane = app.querySelector<HTMLElement>(".pane")!
  let top = 0
  pane.getBoundingClientRect = rect(0, 0, 200, 100)
  Object.defineProperty(pane, "scrollHeight", { value: 1000 })
  Object.defineProperty(pane, "clientHeight", { value: 100 })
  Object.defineProperty(pane, "scrollTop", {
    get: () => top,
    set: (value: number) => {
      top = Math.max(0, Math.min(900, value))
    }
  })
  return pane
}

const pointer = (
  target: EventTarget,
  type: string,
  x: number,
  y: number,
  pointerType = "mouse"
) =>
  target.dispatchEvent(
    new PointerEvent(type, {
      button: 0,
      clientX: x,
      clientY: y,
      pointerId: 1,
      pointerType,
      bubbles: true,
      cancelable: true
    })
  )

const drag = (
  from: Element,
  x: number,
  y: number,
  toX: number,
  toY: number
) => {
  pointer(from, "pointerdown", x, y)
  pointer(document, "pointermove", toX, toY)
  pointer(document, "pointerup", toX, toY)
}

const key = (target: EventTarget, name: string) =>
  target.dispatchEvent(
    new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true })
  )

const rowsOf = (app: HTMLElement) =>
  Array.from(app.querySelectorAll(".row")).map((row) =>
    row.getAttribute("data-drag-item")
  )
const logOf = (app: HTMLElement) =>
  Array.from(app.querySelectorAll(".log li")).map((line) => line.textContent)
const said = (app: HTMLElement) =>
  app.querySelector("[role=status]")?.textContent
const dragging = (app: HTMLElement) =>
  app.querySelector(".area")?.hasAttribute("data-dragging")

// The suites run one test at a time: a drag listens on the shared document,
// and these tests wait mid-drag, so a neighbour's pointer moves and Escape
// would reach it.
const mounted = Effect.fnUntraced(
  function*(props: typeof PageProps.Type = {}) {
    const app = yield* container
    yield* BrowserHost.mountEffect(Page, props, app)
    yield* tick
    layOut(app)
    return app
  }
)

describe("DragArea by pointer", { concurrent: false }, () => {
  it.effect("dropping row a below row c moves it to the end", () =>
    Effect.gen(function*() {
      const app = yield* mounted()
      pointer(app.querySelector(".row-a")!, "pointerdown", 10, 10)
      pointer(document, "pointermove", 10, 30)
      yield* tick
      assert.isTrue(dragging(app))
      assert.strictEqual(app.querySelector(".preview")?.textContent, "a")
      assert.strictEqual(said(app), "Picked up Alpha.")
      pointer(document, "pointermove", 10, 110)
      yield* tick
      assert.strictEqual(
        app.querySelector(".row-c")?.getAttribute("data-placement"),
        "after"
      )
      pointer(document, "pointerup", 10, 110)
      yield* tick
      assert.deepStrictEqual(rowsOf(app), ["b", "c", "a"])
      assert.deepStrictEqual(logOf(app), ["dropped a after c"])
      assert.isFalse(dragging(app))
    }).pipe(Effect.scoped))

  it.effect("drops into a plain zone", () =>
    Effect.gen(function*() {
      const app = yield* mounted()
      drag(app.querySelector(".row-b")!, 10, 50, 10, 250)
      yield* tick
      assert.deepStrictEqual(logOf(app), ["dropped b inside bin"])
    }).pipe(Effect.scoped))

  it.effect("a press that moves less than the distance is a click", () =>
    Effect.gen(function*() {
      const app = yield* mounted()
      drag(app.querySelector(".row-a")!, 10, 10, 13, 13)
      yield* tick
      assert.deepStrictEqual(logOf(app), [])
      assert.isFalse(dragging(app))
    }).pipe(Effect.scoped))

  it.effect("a drop over no zone puts the item back", () =>
    Effect.gen(function*() {
      const app = yield* mounted()
      drag(app.querySelector(".row-a")!, 10, 10, 10, 150)
      yield* tick
      assert.deepStrictEqual(logOf(app), ["put back a"])
      assert.strictEqual(said(app), "Alpha was put back.")
    }).pipe(Effect.scoped))

  it.effect("collision closest drops in that gap on the nearest row", () =>
    Effect.gen(function*() {
      const app = yield* mounted({ collision: "closest" })
      drag(app.querySelector(".row-a")!, 10, 10, 10, 150)
      yield* tick
      assert.deepStrictEqual(logOf(app), ["dropped a after c"])
    }).pipe(Effect.scoped))

  it.effect("Escape puts a pointer drag back", () =>
    Effect.gen(function*() {
      const app = yield* mounted()
      pointer(app.querySelector(".row-a")!, "pointerdown", 10, 10)
      pointer(document, "pointermove", 10, 110)
      key(document, "Escape")
      pointer(document, "pointerup", 10, 110)
      yield* tick
      assert.deepStrictEqual(logOf(app), ["put back a"])
    }).pipe(Effect.scoped))

  it.effect("disabling the area mid-drag puts the item back", () =>
    Effect.gen(function*() {
      const app = yield* mounted()
      pointer(app.querySelector(".row-a")!, "pointerdown", 10, 10)
      pointer(document, "pointermove", 10, 110)
      yield* tick
      app.querySelector<HTMLElement>(".disable")!.click()
      yield* tick
      pointer(document, "pointerup", 10, 110)
      yield* tick
      assert.deepStrictEqual(logOf(app), ["put back a"])
    }).pipe(Effect.scoped))

  it.effect("a touch with pressDelay scrolls when the finger moves first", () =>
    Effect.gen(function*() {
      const app = yield* mounted({ pressDelay: 40 })
      pointer(app.querySelector(".row-a")!, "pointerdown", 10, 10, "touch")
      pointer(document, "pointermove", 10, 30, "touch")
      yield* tick
      pointer(document, "pointermove", 10, 110, "touch")
      pointer(document, "pointerup", 10, 110, "touch")
      yield* tick
      assert.deepStrictEqual(logOf(app), [])
    }).pipe(Effect.scoped))

  it.effect("a touch with pressDelay drags once the finger holds still", () =>
    Effect.gen(function*() {
      const app = yield* mounted({ pressDelay: 20 })
      pointer(app.querySelector(".row-a")!, "pointerdown", 10, 10, "touch")
      yield* tick
      assert.isTrue(dragging(app))
      pointer(document, "pointermove", 10, 110, "touch")
      pointer(document, "pointerup", 10, 110, "touch")
      yield* tick
      assert.deepStrictEqual(logOf(app), ["dropped a after c"])
    }).pipe(Effect.scoped))

  it.effect("follow item moves the item and clears the move on drop", () =>
    Effect.gen(function*() {
      const app = yield* mounted({ follow: "item" })
      const rowA = app.querySelector<HTMLElement>(".row-a")!
      pointer(rowA, "pointerdown", 10, 10)
      pointer(document, "pointermove", 10, 110)
      yield* tick
      assert.match(
        rowA.style.transform,
        /^translate3d\(0px, ?100px, ?0(px)?\)$/
      )
      pointer(document, "pointerup", 10, 110)
      yield* tick
      assert.strictEqual(
        app.querySelector<HTMLElement>(".row-a")?.style.transform,
        ""
      )
      assert.deepStrictEqual(logOf(app), ["dropped a after c"])
    }).pipe(Effect.scoped))

  it.effect("with handles, only a press on a handle drags", () =>
    Effect.gen(function*() {
      const app = yield* mounted({ handles: true })
      drag(app.querySelector(".row-a span:last-child")!, 10, 10, 10, 110)
      yield* tick
      assert.deepStrictEqual(logOf(app), [])
      drag(app.querySelector(".grip-a")!, 10, 10, 10, 110)
      yield* tick
      assert.deepStrictEqual(logOf(app), ["dropped a after c"])
    }).pipe(Effect.scoped))

  it.effect("a disabled item doesn't drag; the others do", () =>
    Effect.gen(function*() {
      const app = yield* mounted({ locked: "b" })
      drag(app.querySelector(".row-b")!, 10, 50, 10, 110)
      yield* tick
      assert.deepStrictEqual(logOf(app), [])
      drag(app.querySelector(".row-a")!, 10, 10, 10, 110)
      yield* tick
      assert.deepStrictEqual(logOf(app), ["dropped a after c"])
    }).pipe(Effect.scoped))

  it.effect("a press blocks the browser's own drag, and a drag clears the selection", () =>
    Effect.gen(function*() {
      const app = yield* mounted()
      const rowA = app.querySelector(".row-a")!
      const nativeDrag = () =>
        new Event("dragstart", { bubbles: true, cancelable: true })
      const before = nativeDrag()
      rowA.dispatchEvent(before)
      assert.isFalse(before.defaultPrevented)
      document.getSelection()?.selectAllChildren(app)
      pointer(rowA, "pointerdown", 10, 10)
      const during = nativeDrag()
      rowA.dispatchEvent(during)
      assert.isTrue(during.defaultPrevented)
      pointer(document, "pointermove", 10, 110)
      yield* tick
      assert.strictEqual(document.getSelection()?.toString(), "")
      pointer(document, "pointerup", 10, 110)
      yield* tick
      assert.deepStrictEqual(logOf(app), ["dropped a after c"])
    }).pipe(Effect.scoped))
})

describe("DragArea by keyboard", { concurrent: false }, () => {
  it.effect("Space picks up, an arrow moves one place, Space drops", () =>
    Effect.gen(function*() {
      const app = yield* mounted()
      const rowA = app.querySelector<HTMLElement>(".row-a")!
      key(rowA, " ")
      yield* tick
      assert.strictEqual(said(app), "Picked up Alpha.")
      assert.isTrue(app.querySelector(".preview")?.hasAttribute("hidden"))
      key(rowA, "ArrowDown")
      yield* tick
      assert.strictEqual(said(app), "Alpha is after Beta.")
      key(rowA, " ")
      yield* tick
      assert.deepStrictEqual(rowsOf(app), ["b", "a", "c"])
    }).pipe(Effect.scoped))

  it.effect("the arrows reach a plain zone after the list", () =>
    Effect.gen(function*() {
      const app = yield* mounted()
      const rowC = app.querySelector<HTMLElement>(".row-c")!
      key(rowC, "Enter")
      key(rowC, "ArrowDown")
      yield* tick
      assert.strictEqual(said(app), "Gamma is over the bin.")
      key(rowC, "Enter")
      yield* tick
      assert.deepStrictEqual(logOf(app), ["dropped c inside bin"])
    }).pipe(Effect.scoped))

  it.effect("Escape puts a keyboard drag back", () =>
    Effect.gen(function*() {
      const app = yield* mounted()
      const rowB = app.querySelector<HTMLElement>(".row-b")!
      key(rowB, " ")
      key(rowB, "ArrowUp")
      key(rowB, "Escape")
      yield* tick
      assert.deepStrictEqual(logOf(app), ["put back b"])
      assert.deepStrictEqual(rowsOf(app), ["a", "b", "c"])
    }).pipe(Effect.scoped))

  it.effect("with handles, the handle takes the keys and the row doesn't", () =>
    Effect.gen(function*() {
      const app = yield* mounted({ handles: true })
      key(app.querySelector(".row-a")!, " ")
      yield* tick
      assert.strictEqual(said(app), "")
      const grip = app.querySelector(".grip-a")!
      key(grip, " ")
      key(grip, "ArrowDown")
      key(grip, " ")
      yield* tick
      assert.deepStrictEqual(rowsOf(app), ["b", "a", "c"])
    }).pipe(Effect.scoped))
})

describe("DragArea and scrolling panes", { concurrent: false }, () => {
  it.effect("scrolls a pane while the pointer holds near its bottom edge, and stops on drop", () =>
    Effect.gen(function*() {
      const app = yield* mounted()
      const pane = scrollablePane(app)
      pointer(app.querySelector(".row-a")!, "pointerdown", 10, 10)
      pointer(document, "pointermove", 10, 95)
      yield* tick
      assert.isAbove(pane.scrollTop, 0)
      pointer(document, "pointerup", 10, 95)
      yield* tick
      const stopped = pane.scrollTop
      yield* tick
      assert.strictEqual(pane.scrollTop, stopped)
    }).pipe(Effect.scoped))

  it.effect("doesn't scroll with autoScroll off", () =>
    Effect.gen(function*() {
      const app = yield* mounted({ autoScroll: false })
      const pane = scrollablePane(app)
      pointer(app.querySelector(".row-a")!, "pointerdown", 10, 10)
      pointer(document, "pointermove", 10, 95)
      yield* tick
      assert.strictEqual(pane.scrollTop, 0)
      pointer(document, "pointerup", 10, 95)
      yield* tick
    }).pipe(Effect.scoped))

  it.effect("a row scrolled out of its pane takes no drop there", () =>
    Effect.gen(function*() {
      const app = yield* mounted({ autoScroll: false })
      scrollablePane(app)
      // Row c spans 80 to 120 and the pane shows 0 to 100, so 110 is outside.
      drag(app.querySelector(".row-a")!, 10, 10, 10, 110)
      yield* tick
      assert.deepStrictEqual(logOf(app), ["put back a"])
    }).pipe(Effect.scoped))
})
