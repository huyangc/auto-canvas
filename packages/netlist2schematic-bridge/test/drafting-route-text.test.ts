import { expect, it } from "vitest";
import { draftTextTurn, resolveVisualAnchor } from "@icm/derived";
import {
  createEmptyProject,
  createRoutePath,
  type DraftingObject,
} from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { draftingFollow } from "../src/drafting-follow.js";

it.each([0, 90, 180, 270] as const)(
  "preserves the glyph turn of a %i° note detached from a vertical wire",
  (rotation) => {
    const project = createEmptyProject("project", "Vertical wire note");
    const source = project.documents[0]!;
    const resolver = createProjectSymbolResolver(project, builtInSymbols);
    source.nets.push({ id: "signal", terminals: [] });
    source.junctions.push(
      { id: "top", netId: "signal", position: { x: 0, y: 0 } },
      { id: "bottom", netId: "signal", position: { x: 0, y: 100 } },
    );
    const route = createRoutePath({
      id: "wire",
      netId: "signal",
      start: { kind: "junction", junctionId: "top" },
      end: { kind: "junction", junctionId: "bottom" },
      bends: [],
      modes: ["manual"],
    });
    source.routes.push(route);
    const note: DraftingObject = {
      id: "note",
      kind: "text",
      content: { runs: [{ kind: "text", value: "gain" }] },
      anchor: {
        kind: "route",
        routeId: route.id,
        legId: route.legs[0]!.id,
        t: 0.5,
        normalOffset: -20,
        direction: "forward",
        orientation: "follow",
        fallbackPosition: { x: 20, y: 50 },
      },
      alignment: "middle",
      rotation,
      locked: false,
      zIndex: 0,
    };
    source.drafting = { objects: [note] };
    expect(resolveVisualAnchor(source, resolver, note.anchor).rotation).toBe(
      90,
    );
    const seated = { ...source, routes: [{ ...route, id: "replacement" }] };
    const [change] = draftingFollow(source, seated, resolver);
    const edit = change?.edits[0];
    if (edit?.kind !== "upsert_drafting_object" || edit.object.kind !== "text")
      throw new Error("Missing detached text");
    expect(edit.object.anchor.kind).toBe("free");
    expect(draftTextTurn(edit.object)).toBe(draftTextTurn(note));
    expect(edit.object.rotation).toBe(rotation);
  },
);
