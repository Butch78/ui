import { Component, Mount, UiSchema, View } from "@effect/ui"
import {
  DragArea,
  type DragAreaEvents,
  type DragAreaPlacement,
  dragAreaReorder
} from "@effect/ui-kit"
import { Html } from "@effect/ui/html"
import { Context, Effect } from "effect"
import { describe, expect, it } from "tstyche"

class Clock extends Context.Service<Clock, {}>()("Clock") {}

const NeedsClock = Mount.make(
  "NeedsClock",
  { args: {} },
  () => Clock.use(() => Effect.succeed(Component.noop))
)

const Msg = UiSchema.TaggedEnum({ Clicked: {} })
type Msg = typeof Msg.Type

declare const needsClock: View.Child<never, Clock>

type Li<R> = Html.Element<Msg, R, Html.EventsOf<"li">, HTMLLIElement, "li">
type Ul<R> = Html.Element<
  Msg,
  R,
  Html.EventsOf<"ul">,
  HTMLUListElement,
  "ul"
>
type Span<R> = Html.Element<
  Msg,
  R,
  Html.EventsOf<"span">,
  HTMLSpanElement,
  "span"
>

const h = View.makeHelper<Msg, {}, Html.Elements>({}, Html)

describe("DragArea", () => {
  it("preserves the consumer's builders and requirements", () => {
    expect<Component.Headless.Requirements<typeof DragArea>>().type.toBe<
      never
    >()
    DragArea(h, {
      view: (dragArea) => {
        expect(dragArea.root(h.ul).children(needsClock)).type.toBe<Ul<Clock>>()
        expect(dragArea.item({ element: h.li, id: "a" })).type.toBe<
          Li<never>
        >()
        expect(
          dragArea.item({
            element: h.li,
            id: "a",
            handle: true,
            disabled: true
          })
        ).type.toBe<Li<never>>()
        expect(dragArea.handle({ element: h.span, id: "a" })).type.toBe<
          Span<never>
        >()
        expect(
          dragArea.zone({ element: h.li, id: "a", axis: "vertical" })
            .onMount(NeedsClock({}))
        ).type.toBe<Li<Clock>>()
        expect(dragArea.preview(h.span)).type.toBe<Span<never>>()
        expect(dragArea.dragging).type.toBe<string | null>()
        expect(dragArea.via).type.toBe<"pointer" | "keyboard" | null>()
        expect(dragArea.over).type.toBe<
          {
            readonly zone: string
            readonly placement: "before" | "after" | "inside"
          } | null
        >()
        return dragArea.root(h.ul)
      }
    })
  })

  it("takes only the two axes, and the item and zone need an id", () => {
    DragArea(h, {
      view: (dragArea) => {
        expect(dragArea.zone).type.not.toBeCallableWith({
          element: h.li,
          id: "a",
          axis: "diagonal"
        })
        expect(dragArea.item).type.not.toBeCallableWith({ element: h.li })
        expect(dragArea.zone).type.not.toBeCallableWith({ element: h.li })
        return dragArea.root(h.ul)
      }
    })
  })

  it("emits Dropped with a placement, and PutBack", () => {
    expect<DragAreaEvents>().type.toBe<
      {
        readonly _tag: "Dropped"
        readonly item: string
        readonly zone: string
        readonly placement: DragAreaPlacement
      } | { readonly _tag: "PutBack"; readonly item: string }
    >()
  })

  it("reorders a list of its own id type", () => {
    const ids: ReadonlyArray<"a" | "b"> = ["a", "b"]
    expect(dragAreaReorder(ids, { item: "a", zone: "b", placement: "after" }))
      .type.toBe<ReadonlyArray<"a" | "b">>()
  })
})
