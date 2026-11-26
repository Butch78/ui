import type { Component, Mount, View } from "@effect/ui"
import {
  DragArea,
  type DragAreaEvents,
  type DragAreaProps,
  dragAreaReorder
} from "@effect/ui-kit"
import { Html } from "@effect/ui/html"
import { HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"

type Parts = Component.Headless.Parts<typeof DragArea>
type H = View.Helper<never, DragAreaProps> & View.Tags<Html.Elements, never>

// Rows a, b and c of a sortable list, a bin, and a preview while a pointer
// drags. Row b has a handle when `handles` is on in the stand-in's own
// props; the scene passes the drag area's props through.
const standIn = (options: { readonly handle?: boolean } = {}) => ({
  elements: Html,
  view: (dragArea: Parts, h: H) =>
    dragArea.root(h.div.class("area")).children(
      h.ul.children(
        ...["a", "b", "c"].map((id) =>
          dragArea.zone({
            element: dragArea.item({
              element: h.li.key(id).class("row-" + id),
              id,
              handle: options.handle === true && id === "b",
              disabled: id === "c" ? true : undefined
            }),
            id,
            axis: "vertical"
          }).children(
            options.handle === true && id === "b"
              ? dragArea.handle({ element: h.span.class("grip"), id })
              : h.span,
            id
          )
        )
      ),
      dragArea.zone({ element: h.section.class("bin"), id: "bin" }),
      dragArea.preview(h.div.class("preview"))
    )
})

const area = Locator.attr("class", "area")
const row = (id: string) => Locator.attr("class", "row-" + id)
const bin = Locator.attr("class", "bin")
const grip = Locator.attr("class", "grip")
const preview = Locator.attr("class", "preview")
const live = Locator.attr("role", "status")

type TrackDrag = Mount.Issued<unknown, never, never, unknown>
type Rendered = { readonly get: (locator: Locator.Locator) => Locator.Node }
// The root's mount is private, so a test reads it off the rendered element.
const tracked = (scene: Rendered): TrackDrag =>
  (scene.get(area) as unknown as View.Element<unknown>).owned?.find((
    layer
  ) => layer.mount !== undefined)
    ?.mount as unknown as TrackDrag

const makeScene = (
  props: DragAreaProps = {},
  options: { readonly handle?: boolean } = {}
) =>
  HtmlScene.make(DragArea, props, standIn(options)).pipe(
    Effect.map((scene) => scene.expectMount(tracked(scene)))
  )

// What the mount's Stream reports.
const pickedUp = (
  item: string,
  via: "pointer" | "keyboard" = "pointer",
  over: { readonly zone: string; readonly placement: string } | null = null
) =>
  ({
    _tag: "PickedUp",
    drag: {
      item,
      via,
      x: 10,
      y: 10,
      grabX: 4,
      grabY: 6,
      width: 200,
      height: 40,
      left: 6,
      top: 4,
      over
    }
  }) as never
const moved = (
  over: { readonly zone: string; readonly placement: string } | null,
  x = 10,
  y = 90
) => ({ _tag: "Moved", x, y, left: 6, top: 4, over }) as never
const released = (
  over: { readonly zone: string; readonly placement: string } | null
) => ({ _tag: "Released", over }) as never
const cancelled = { _tag: "Cancelled" } as never

// The text of an element whose one child is text.
const textOf = (node: Locator.Node): string | undefined => {
  const child = node.children?.[0] as { readonly text?: string } | undefined
  return child?.text
}

const quiet = (
  scene: { readonly current: { readonly emitted: ReadonlyArray<unknown> } }
) => assert.deepStrictEqual(scene.current.emitted, [])

describe("DragArea", () => {
  it.effect("the root adds a live region and the instructions, and items point to them", () =>
    Effect.gen(function*() {
      const scene = yield* makeScene()
      assert.deepInclude(scene.get(live).attrs, {
        "aria-live": "assertive",
        "aria-atomic": "true"
      })
      const describedBy = scene.get(row("a")).attrs?.["aria-describedby"]
      assert.isString(describedBy)
      const instructions = scene.get(Locator.attr("id", describedBy!))
      assert.match(
        textOf(instructions) ?? "",
        /Press Space or Enter to pick up/
      )
      assert.match(instructions.attrs?.style ?? "", /^position:absolute;/)
      assert.deepInclude(scene.get(row("a")).attrs, {
        "data-drag-item": "a",
        "data-drag-zone": "a",
        "data-drag-axis": "vertical",
        tabindex: "0",
        "aria-roledescription": "draggable"
      })
      assert.isUndefined(scene.get(area).attrs?.["data-dragging"])
      assert.isUndefined(scene.get(bin).attrs?.["data-drag-axis"])
      assert.strictEqual(scene.get(preview).attrs?.hidden, "")
      assert.strictEqual(scene.get(preview).attrs?.["aria-hidden"], "true")
    }))

  it.effect("a pointer drag shows on the root, the item, the zone under it and the preview, and a drop emits Dropped", () =>
    Effect.gen(function*() {
      const scene = yield* makeScene({ labels: { a: "Alpha", c: "Gamma" } })
      scene.mounted(tracked(scene), pickedUp("a"))
      quiet(scene)
      assert.strictEqual(scene.get(area).attrs?.["data-dragging"], "")
      assert.deepInclude(scene.get(row("a")).attrs, {
        "data-dragging": "",
        "aria-pressed": "true"
      })
      assert.strictEqual(textOf(scene.get(live)), "Picked up Alpha.")
      // Grabbed 4 and 6 px in from its corner, under the pointer at 10, 10.
      assert.match(
        scene.get(preview).attrs?.style ?? "",
        /width:200px;height:40px;transform:translate3d\(6px,4px,0\)/
      )
      assert.isUndefined(scene.get(preview).attrs?.hidden)

      scene.mounted(tracked(scene), moved({ zone: "c", placement: "after" }))
      assert.deepInclude(scene.get(row("c")).attrs, {
        "data-over": "",
        "data-placement": "after"
      })
      assert.isUndefined(scene.get(row("b")).attrs?.["data-over"])
      assert.strictEqual(textOf(scene.get(live)), "Alpha is after Gamma.")

      scene.mounted(tracked(scene), released({ zone: "c", placement: "after" }))
        .emitted(
          {
            _tag: "Dropped",
            item: "a",
            zone: "c",
            placement: "after"
          } satisfies DragAreaEvents
        )
      assert.isUndefined(scene.get(area).attrs?.["data-dragging"])
      assert.isUndefined(scene.get(row("c")).attrs?.["data-over"])
      assert.strictEqual(
        textOf(scene.get(live)),
        "Alpha was dropped on Gamma."
      )
    }))

  it.effect("a move over the same target says nothing new, and one over no zone says so", () =>
    Effect.gen(function*() {
      const scene = yield* makeScene()
      scene.mounted(tracked(scene), pickedUp("a"))
      scene.mounted(tracked(scene), moved({ zone: "bin", placement: "inside" }))
      assert.strictEqual(textOf(scene.get(live)), "a is over bin.")
      assert.strictEqual(scene.get(bin).attrs?.["data-placement"], "inside")
      scene.mounted(
        tracked(scene),
        moved({ zone: "bin", placement: "inside" }, 30, 95)
      )
      assert.strictEqual(textOf(scene.get(live)), "a is over bin.")
      scene.mounted(tracked(scene), moved(null))
      assert.strictEqual(
        textOf(scene.get(live)),
        "a is not over a drop place."
      )
    }))

  it.effect("a release over no zone and a cancel both put the item back", () =>
    Effect.gen(function*() {
      const scene = yield* makeScene()
      scene.mounted(tracked(scene), pickedUp("a"))
      scene.mounted(tracked(scene), released(null)).emitted({
        _tag: "PutBack",
        item: "a"
      })
      assert.strictEqual(textOf(scene.get(live)), "a was put back.")
      scene.mounted(tracked(scene), pickedUp("b", "keyboard"))
      scene.mounted(tracked(scene), cancelled).emitted({
        _tag: "PutBack",
        item: "b"
      })
      // With no drag, a release or a cancel reports nothing.
      scene.mounted(tracked(scene), released({ zone: "a", placement: "after" }))
      quiet(scene)
      scene.mounted(tracked(scene), cancelled)
      quiet(scene)
    }))

  it.effect("a keyboard drag shows no preview", () =>
    Effect.gen(function*() {
      const scene = yield* makeScene()
      scene.mounted(
        tracked(scene),
        pickedUp("a", "keyboard", { zone: "a", placement: "before" })
      )
      assert.strictEqual(scene.get(preview).attrs?.hidden, "")
      assert.strictEqual(scene.get(row("a")).attrs?.["aria-pressed"], "true")
    }))

  it.effect("follow item moves the item itself and leaves the others alone", () =>
    Effect.gen(function*() {
      const scene = yield* makeScene({ follow: "item" })
      scene.mounted(tracked(scene), pickedUp("a"))
      scene.mounted(tracked(scene), moved(null, 10, 90))
      // The pointer at 10, 90, held 4 and 6 px in, from where the item sits
      // at 6, 4.
      assert.match(
        scene.get(row("a")).attrs?.style ?? "",
        /^transform:translate3d\(0px,80px,0\);position:relative/
      )
      assert.isUndefined(scene.get(row("b")).attrs?.style)
      scene.mounted(tracked(scene), released(null)).emitted({
        _tag: "PutBack",
        item: "a"
      })
      assert.isUndefined(scene.get(row("a")).attrs?.style)
    }))

  it.effect("with a handle, the handle takes focus and ARIA in the item's place", () =>
    Effect.gen(function*() {
      const scene = yield* makeScene({}, { handle: true })
      assert.deepInclude(scene.get(row("b")).attrs, {
        "data-drag-item": "b",
        "data-drag-has-handle": ""
      })
      assert.isUndefined(scene.get(row("b")).attrs?.tabindex)
      assert.isUndefined(scene.get(row("b")).attrs?.["aria-roledescription"])
      assert.deepInclude(scene.get(grip).attrs, {
        "data-drag-handle": "b",
        tabindex: "0",
        "aria-roledescription": "draggable"
      })
      scene.mounted(tracked(scene), pickedUp("b"))
      assert.strictEqual(scene.get(grip).attrs?.["aria-pressed"], "true")
    }))

  it.effect("a disabled item takes no focus and says it's disabled; the others don't", () =>
    Effect.gen(function*() {
      const scene = yield* makeScene()
      assert.deepInclude(scene.get(row("c")).attrs, {
        "data-disabled": "",
        "aria-disabled": "true"
      })
      assert.isUndefined(scene.get(row("c")).attrs?.tabindex)
      assert.isUndefined(scene.get(row("a")).attrs?.["aria-disabled"])
    }))

  it.effect("a disabled area marks every item and ignores a pick up", () =>
    Effect.gen(function*() {
      const scene = yield* makeScene({ disabled: true })
      assert.strictEqual(scene.get(area).attrs?.["data-disabled"], "")
      assert.isUndefined(scene.get(row("a")).attrs?.tabindex)
      assert.strictEqual(scene.get(row("a")).attrs?.["aria-disabled"], "true")
      scene.mounted(tracked(scene), pickedUp("a"))
      quiet(scene)
      assert.isUndefined(scene.get(area).attrs?.["data-dragging"])
    }))

  it.effect("phrases and labels change what a screen reader hears", () =>
    Effect.gen(function*() {
      const scene = yield* makeScene({
        labels: { a: "Erste" },
        phrases: {
          instructions: "Leertaste zum Aufnehmen.",
          pickedUp: "{item} aufgenommen.",
          over: "{item} über {zone}.",
          before: "{item} vor {zone}.",
          after: "{item} nach {zone}.",
          notOver: "{item} über keinem Ziel.",
          dropped: "{item} auf {zone} abgelegt.",
          putBack: "{item} zurückgelegt."
        }
      })
      const describedBy = scene.get(row("a")).attrs?.["aria-describedby"]
      assert.strictEqual(
        textOf(scene.get(Locator.attr("id", describedBy!))),
        "Leertaste zum Aufnehmen."
      )
      scene.mounted(tracked(scene), pickedUp("a"))
      assert.strictEqual(textOf(scene.get(live)), "Erste aufgenommen.")
    }))

  it.effect("the drag area's attributes win over the consumer's, and the consumer's others stay", () =>
    Effect.gen(function*() {
      const scene = yield* HtmlScene.make(DragArea, {}, {
        elements: Html,
        view: (dragArea: Parts, h: H) =>
          dragArea.root(
            h.div.class("area").attrs({
              "data-dragging": "x",
              "data-disabled": "x",
              "aria-label": "Tasks"
            })
          ).children(
            dragArea.zone({
              element: dragArea.item({
                element: h.li.class("row-a mine").attrs({
                  tabindex: "-1",
                  "aria-pressed": "mixed",
                  "aria-disabled": "true",
                  "aria-roledescription": "card",
                  "data-dragging": "x",
                  "data-drag-item": "z",
                  title: "Mine"
                }),
                id: "a"
              }),
              id: "a"
            }),
            dragArea.preview(
              h.div.class("preview").attrs({
                hidden: undefined,
                "aria-hidden": "false"
              })
            )
          )
      }).pipe(Effect.map((scene) => scene.expectMount(tracked(scene))))
      assert.deepInclude(scene.get(area).attrs, { "aria-label": "Tasks" })
      assert.isUndefined(scene.get(area).attrs?.["data-dragging"])
      assert.isUndefined(scene.get(area).attrs?.["data-disabled"])
      const a = scene.get(Locator.attr("title", "Mine")).attrs
      assert.deepInclude(a, {
        tabindex: "0",
        "aria-roledescription": "draggable",
        "data-drag-item": "a",
        title: "Mine"
      })
      assert.isUndefined(a?.["aria-pressed"])
      assert.isUndefined(a?.["aria-disabled"])
      assert.isUndefined(a?.["data-dragging"])
      assert.include(a?.class ?? "", "mine")
      assert.deepInclude(scene.get(preview).attrs, {
        hidden: "",
        "aria-hidden": "true"
      })
    }))
})

describe("dragAreaReorder", () => {
  const ids = ["a", "b", "c", "d"] as const

  it("moves an item after or before its target", () => {
    assert.deepStrictEqual(
      dragAreaReorder(ids, { item: "a", zone: "c", placement: "after" }),
      ["b", "c", "a", "d"]
    )
    assert.deepStrictEqual(
      dragAreaReorder(ids, { item: "d", zone: "b", placement: "before" }),
      ["a", "d", "b", "c"]
    )
    assert.deepStrictEqual(
      dragAreaReorder(ids, { item: "b", zone: "d", placement: "after" }),
      ["a", "c", "d", "b"]
    )
  })

  it("returns the same list when nothing moves", () => {
    for (
      const drop of [
        { item: "b", zone: "b", placement: "before" },
        { item: "b", zone: "a", placement: "after" },
        { item: "x", zone: "a", placement: "before" },
        { item: "a", zone: "x", placement: "before" },
        { item: "a", zone: "c", placement: "inside" }
      ] as const
    ) assert.strictEqual(dragAreaReorder(ids, drop), ids)
  })
})
