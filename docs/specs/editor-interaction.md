# Editor Interaction

Status: `accepted`

Primary owner: `apps/editor`

The editor is a direct-manipulation client over one current `SchematicDocument`.
Human and Agent mutations share the Edit Engine, revision, validation, undo,
rendering and recovery.

## Components and interface markers

- Library, `I` and **Place Cell** are views over one editor-local insert
  controller (`all` picker, `cells` picker, or a chosen Symbol) delegating to the
  component, Cell, Cell-Pin, external-master or VDD-rail planner, or activating
  an editor tool. It adds no Project type, Edit Engine operation or Agent endpoint.
- A Cell placement shares cursor preview, snap, rotation, mirror and cancel with
  Symbols and creates one typed subcircuit Instance through a Project structural
  transaction. `Xn` is its sole Netlist Reference; an internal Cell shows its
  Cell/master name in the Reference slot (text without identity authority).
- Hollow `port` (**Cell Pin**) and filled `port-filled` (**Bias Voltage Port**)
  are formal terminals sharing storage and planner; pin `P` is an ordinary
  terminal. Placement atomically creates the Instance, membership and one
  ordered Cell terminal, so callers see it without an expose step.
- New Pins allocate `Vinp`, `Vinn`, `Voutp`, `Voutn`, then `Vin2p` … `Vout2n`;
  Bias Ports `VB1`, `VB2`, …; a named contact or explicit text wins; direction
  starts `passive`. Duplicate names are valid; placement and rename change only
  the selected Pin (never attach, merge or sync).
- **Enter Cell** opens only a hierarchical Instance. A Pin shows only its
  terminal-name annotation; direction lives in Cell Manager. Caller
  reconciliation compares the name projection before/after, does nothing while
  the old-name group survives, and never merges caller Nets.
- Delete reuses the instance/route deletion proposal. A run that only tapped the
  deleted part (through bends joining nothing) goes when it ends at other wires,
  another deleted pin or the open; one reaching another part's pin stays open
  there; labelled runs and Power Rails stay. Retained geometry gets Junctions;
  memberships, NoConnects, owned labels, layout references and the Instance go
  in one transaction.

## Component property code

**Properties** shows a component as strict JSON: `placement` (`coordinate`
`[x, y]`, `rotation` in 45° steps, `mirror` `none|horizontal|vertical|both`),
`appearance.color`, `display`, `displayName`, `parameters`, `netlistName`,
`netlistTarget`, optional `symbol` and `signalFlow`.

- For two-terminal switches and choppers, Properties uses `control` as the
  field for the clock phase. Enter a phase name such as `Φ_1` or
  `Φ_A_bar` (drawn as Φ̄_A). Use `null` to clock the switch by its own name.
  This edit updates the name label and respects `display.visualAnnotation`,
  so a group of switches can share one visible phase label. Switches with a
  CTRL pin read their phase from the connected circuit. The Agent's
  `set-switch-control` plans the same edit.
- `displayName` is visual and may differ from `netlistName`. Valid code plans the
  existing typed edits as one transaction (a target switch composes the
  structural planner); unknown keys or invalid values reject without change.
  `parameters` are raw strings; empty or removed keys unset.
- Initial values: R/C/L `1k`, `1p`, `1n`; T-coil `L1=1n L2=1n K=1 CB=1p`; XFMR
  `Lp=1n Ls=1n K=1`. Their `display.parameters` switches each control one live
  label; clearing a value hides it.
- **Objects & Layers** lists the Cell’s drawing order. Drag rows to reorder
  eligible objects, or use the selection’s ordering commands. A rectangle’s
  anchored label follows it when moved between layers.
- In Draw mode, choose **Arc**, click its two ends, then click a third point
  on the desired curve. Drag its handles to move any of the three points.
- **Customize symbol…** opens the selected Cell’s artwork and Pin mappings
  from Cell Manager or instance Properties.
- Colors show as `[R, G, B]` but persist as hex; `"auto"` inherits foreground.
  The **Body fill** control offers Transparent, Document background, and
  Custom color for Symbols with a declared closed body. Differing modes or
  colors display **Mixed**. One change applies to all selected eligible
  Instances and replaces their legacy backgrounds. Shapes use
  `appearance.fillColor`.
- `symbol` offers only pin-compatible variants; `signalFlow` owns formula
  overrides. `placement: null` is refused for drawn devices.
- Units, selectors and switch/rotate/mirror/color buttons are decorations, never
  document text; they edit the same draft and are disabled while it is invalid.
  Mirror buttons never rewrite `rotation`. Enter applies; Shift+Enter breaks.
- A MOS `display.parameters.m` switch notes "in W/L" or "hidden by W/L" while the
  W/L shows; an unset m has neither.
- Invalid drafts keep the last accepted canvas (**Discard draft** restores it);
  external undo syncs without replay; **Defaults** reloads parameter,
  orientation, color and formula defaults, keeping coordinates, names, target,
  display flags and unknown overrides. Selection changes never carry a draft.
- Rectangle/circle **Border** and **Fill** are independent; **Bring to front**
  keeps the interior selectable, **Send to back** leaves only the border as hit
  target. Both are undoable.

### Drawn and unplaced Instances

- A schematic is what it shows: import lays devices on a deterministic shelf and
  opening a Project draws hidden legacy Instances with default projections. A
  SPICE import is then laid out (see [Automatic layout](#automatic-layout)).
- The **Placement Tray** lists Instances still without placement (older
  sessions, Agent `unplace`/`reset-placement`), counted by
  `ERC_INSTANCE_NOT_DRAWN`; items can be dragged, cursor-placed or **Place
  all**ed into a starter grid. Unplaced labels are kept but not drawn or hit.

### MOS bulk

- `nmos`/`pmos` default to `textbook-3terminal` artwork but keep D/G/S/B; body
  resolution follows [connectivity](connectivity-and-routing.md#mos-bulk).
- Properties shows Bulk as one row (Net, Unconnected or No Connect) with a draw
  action, disabled while unplaced. A bulk route inherits its MOS color and
  offers only a bulk delete.

## Formula-capable behavioral blocks

- Integrator (`1/s`), Unit Delay (`z^-1`) and Discrete-Time Integrator
  (`z^-1/(1-z^-1)`) are presets of one Transfer Function presentation;
  Transconductance (`g_m`) has adaptive single-input and fixed differential forms.
- `_` and Unicode subscripts render as SVG subscripts at one 12-unit size;
  fractions do not shrink. Adaptive frames grow on the 10-unit grid (authored
  sizes are minimums) and drive endpoints, hit bounds and default labels.
- Formula, coefficient and size are schematic-only; behavioral blocks need an
  explicit implementation mapping to netlist.

## Supplies

- Ground is `ground` on pin `0`, reusing the global ground Net. VDD Power places
  a local formal Cell Pin; Properties can make it Global.
- Power Rail: preview follows the pointer, the first click fixes an end, the
  dominant axis picks direction, the second click creates the rail per
  [connectivity](connectivity-and-routing.md#rails-and-supplies) with its label
  as formal terminal owner (or keeping an existing Global supply). Its artwork
  is preview-only; it creates no VDD Instance and exits placement.
- VDD Power and Power Rail labels store the V_DD look as their own
  `formatOverride`; the name keeps its spelling (`VDD`). Typing renames exactly,
  keeping the look for `V`-led names; restyling never renames.

## Interaction states

One canonical reducer owns the canvas: `Idle`, `SymbolPlacement`,
`VddRailPlacement`, `CopyPlacement`, `SelectionMove` (`M`/`Shift+M`), `Wire`,
`NoConnect`, `Drawing`, `CellSymbolLayout`.

- Box selection, drag-move, pan and text editing are bounded gesture owners
  cancelled at every reset boundary; no transient state lives in parallel React
  flags. Arbitration reads the reducer's synchronously advanced state, so
  `Escape -> C` works within one render batch.
- Escape, Document switch, Project replacement, Clear Canvas, restore, Agent
  focus reset and opening `I` share one cancellation boundary.
- Same-tool activation is idempotent; another creation tool replaces the
  interaction atomically. Selection commands never act on a stale selection
  beneath an interaction; Undo/Redo may cancel a snapshot-dependent one.
- During placement `R` turns 90°, `Shift+R` mirrors left/right, `Ctrl/Cmd+R`
  top/bottom; later copies inherit it.
- `T` places text through the placement state; nothing changes before the click.
- Polyline: click vertices; double-click/Enter finishes; clicking the first of
  ≥3 vertices closes it; files keep the free-arrow path representation.
  Drag a selected horizontal or vertical leg across itself to move both ends
  and stretch the neighboring legs. The midpoint handle still edits curvature.
  Drag ↻ above a free polyline to rotate all vertices and curve controls around
  the center of its bounding box in 15° steps.
- Drawn objects use the annotation pitch (1, 5 or 10; default 5), except
  rectangles, which round to the electrical grid so wires can meet their edges.
  Rectangle side handles move one side (dragging past flips); corners draw on
  top.
- Reference labels keep four units between their ink and the symbol ink, at
  whole-unit coordinates; eight 45° turns restore them.

### Cell symbol layout

- The canonical session pins a definition and invoking occurrence by identity,
  with internal pin selection and one active gesture. Blank clicks clear only
  that selection; Properties visibility and camera changes preserve the session.
  Parent objects cannot acquire movement while it owns the pointer.
- Eight screen-sized grips move their own edges against fixed opposite edges;
  the Symbol origin and every occurrence placement stay fixed. Rotation and
  mirror use the normal inverse transform. Limits appear before release.
- Additive clicks and window/crossing frames select pins. Same-side groups
  preserve order and spacing while moving or switching sides; mixed-side drags
  use each edge's tangent. Explicit side arrangement previews its order.
  Arrow keys nudge on the connection grid; equal spacing keeps outer pins.
- A geometry proposal checks the whole selection before one Project commit;
  occupied/out-of-body results reject without moving unselected pins. No-op,
  stale and cancelled gestures add no history; one Undo restores all callers.
- Done or idle Escape exits. Drag Escape, pointercancel and capture loss cancel
  only that gesture; established Document/Project reset boundaries cancel it all.
  `W` with one selected pin starts the existing Wire at that occurrence; any
  other pin count stays in layout and asks for one pin.

### Wire

- Wire defaults to orthogonal; middle-click or `/` cycles the unresolved leg
  through orthogonal, octilinear and free ([routing rationale](../adr/routing.md));
  F3 sets corner order; choices persist. Backspace removes the last authored step.
- A wire is the gesture that drew it: pins never push it outward; runs over
  unrelated symbols stay; a visible pin on the path is an intentional contact.
- Without an ordered corner, a fresh orthogonal connection avoids a leg inside
  the tapped conductor or over another pin of its part: compiled corner, else
  the opposite, else one extra turn. A wire from a Junction keeps its leg.
- One target resolver serves hover and clicks: 7 document units clamped to 6–24
  screen pixels, ranked by closest conductor point before quantization. A
  captured target completes in one click; Alt suppresses capture; ambiguous
  coincident Nets need a clearer target; a Junction and its arms are one target.

### No Connect

- Compact tool labels show **NoConn**; explanatory tooltips retain **No Connect**.
  The toolbar, Library tile and `I` search (`NC`, `noconn`,
  `No Connect`) activate the same marking tool, never create an Instance.
- Hover and click choose the nearest visible device terminal within 12 screen
  pixels. Ambiguous overlapping terminals are not guessed. The preview names
  the target and distinguishes connected and already-marked pins.
- Each click on an unused terminal adds the existing NoConnect declaration in
  one undoable transaction; the tool stays active until Escape or another tool.
  Repeated marks do nothing; connected pins require explicit disconnection.
- Tool exit, Document change, leaving the canvas and camera changes clear the
  hover preview. Endpoint Properties retains its existing mark/clear actions.
- Clicking an aggregate pin opens member Properties. The member picker displays
  Connected, Unconnected or No Connect; explicit expressions mark/clear a set.
  A member mark draws its full name beside the shared pin, without declaring
  other members unused. Trace member uses the existing hierarchy trace panel.

## Selection alignment

- The session-only **Selection Filter** is one `SelectionPolicy` consulted by
  every acquisition surface; changing it drops disabled classes from the
  selection. It never affects drawing, probing, visibility, connectivity,
  movement closure, Search or diagnostic navigation.
- Click replaces; `Shift`/`Ctrl`-click toggles; right-clicking a selected object
  keeps the mixed selection. The canvas menu holds only Duplicate, Rotate,
  Mirror, Delete and Align. Rotate (R) turns a free drawing text between
  reading across and reading up the page; a half turn leaves it.
- The six align commands share one planner. Participants: placed Instances,
  selected annotations and DraftText (an anchored label with its host follows
  once); not Routes or Junctions. One undo. The GUI never calls `align_instances`.

## Movement closure

- Each move derives one transient stable-ID closure; the Edit Engine's
  `planRoutingTransform()` owns preview and commit. Handlers never invent a
  follow set.
- Snap targets exclude the moving closure; capture is bounded by half a grid
  step; exact contact may add connections at a retained landing but never move it.
- `M` translates with internal conductors and stretches boundary Routes.
  `Shift+M` and Ctrl/Cmd-drag on a single part leave all wires: each routed
  terminal becomes an open Junction stub, then `disconnect_endpoint`, and a pin
  set directly on something staying (a ground marker on a source) lets go of it;
  geometry stays byte-identical. Ctrl/Cmd-drag on a selected region carries
  internal Routes, Junctions and their labels intact while detaching only
  boundary connections onto stationary stubs and partitioning shared Nets; a
  stationary Ctrl/Cmd-click still toggles the clicked member, and macOS
  Control-drag never opens the canvas context menu.
- Classification: selected Instances translate; a Route/Junction component with
  all terminal ends selected translates; a Route with one selected end stretches;
  a selected loose Route moves only with both loose Junctions; other connected
  Routes stay; anchored annotations follow; free ones move only when selected.
  Followers move once with their owner; locked text stays; route-anchored
  DraftText cannot leave a stationary Route.
- One gesture session freezes source, closure, route facts and snap targets;
  members share one grid-disciplined displacement keeping fine offsets. Preview
  frames project geometry without revisions; release runs the strict
  transaction once. Frame caches key on exact sub-pixel input and the canvas
  mapping; Alt at click is carried into planning.
- Engine instance-follow is the single-instance fallback and agrees on internal
  wiring (a component whose pins slide together travels whole).
- `C` is modal copy placement with one preallocated clone mapping; Delete turns
  the visual selection into one graph deletion plan.
  [Project-aware copy](#project-aware-copy) owns copy identity.
- Marquee: left-to-right is window (fully contained; Routes need their whole
  centerline), right-to-left crossing; a Junction is its point; Route tests use
  actual segments; native text selection is suppressed.

## Selection mirror

- `Shift+R`, `Ctrl/Cmd+R` and the menu mirror the selection as one drawing about
  one axis without changing connectivity; the movement closure decides what
  travels. If nothing can move, the status says why.
- The axis passes through selected Instance positions, else carried Junctions,
  else selected boxes, on a half-grid line so mirroring twice restores.
- Glyphs never mirror: text boxes reflect and `start`/`end` swap along the
  reading axis; Route labels keep `t` and take the mirrored side; a part's
  grouped name/value stay a group (name first); arrows keep their head end;
  attached ends mirror their offset. Unlocked text anchored to a selected
  rectangle follows the mirror even when only the rectangle is selected.
  One undo; Agent `transform` mirror without a centre takes the same path.

## No-reroute movement boundary

- Transient intents (`move-selection`, `stretch-segment`, `move-loose-route`,
  `move-power-rail`, Route and rail endpoint resizes) compile to existing typed
  edits; none is Project data, Engine command or Agent API.
- No movement searches for a path: internal Routes translate by one delta; a
  boundary stretch changes only geometry next to the moved end (or adds one
  elbow).
- A dragged 45° segment moves along the pointer's main axis (switching axis
  rather than folding back); legs along it lengthen without folding, legs across
  it travel; pins are reached by a jog on the pin's perpendicular; slanted
  neighbours travel, never bend.
- Folding a wire back on itself or touching an adjacent `locked`/`trunk` segment
  refuses; a drag moving nothing records no edit. Rails translate whole and
  resize along their axis.
- Hit ranking prefers symbols, Routes and Junctions over labels; sole hits, Alt
  cycling and double-click reach labels.

## Coordinate normalization

- Previews may hold floats; every committed point snaps to the Document grid; one
  grid-aligned camera normalizer serves fit, zoom, pan, focus and Agent focus.
- Frame-zoom: right-drag on empty canvas or Alt+left-drag; it never touches the
  revision; a press within one grid cell stays a click.
- Escape cancels without mutation; a committed gesture is one transaction;
  contacts follow the [connectivity authoring rules](connectivity-and-routing.md#authoring-rules).

## Project-aware copy

- `C`, copy/paste, Gallery insertion and Agent copy share one Project-aware
  planner with the same contact and Reference rules. A copy in hand survives tab
  switches and is re-prepared for the target. Gallery inserts the top Cell body
  with child Cells as dependencies without replacing the Project.
- The transient capsule carries the selection, Cell parameter context, external
  interfaces, child-Cell closure, symbol-library identity and source-file
  records (provenance only); a complete Cell also carries its bound source
  folders. Results, model bytes and unrelated Cells never travel.
- New IDs always; a Reference is kept when free, else the next free one. Net and
  Pin names stay exactly as authored, even on collision; no `_copy` suffix.
  Labels keep RichText, typography, color and offsets.
- A lone Net Label dropped within the Net Label tool's capture radius of a wire
  attaches to it (one undo); elsewhere it stays free.
- Text spelling the Reference follows the new Reference; other text stays; a
  hidden Reference stays hidden; a VDD marker carries a label only if its source
  showed one.
- Equal names resolve to one Logical Net; behavioral references to renamed
  instances reject. External definitions are reused by validated interface and
  presentation; incompatible same-name definitions or defaults reject before
  placement. Child imports share one immutable source snapshot.
- A group's internal wires travel; a single part leaves its dangling wires;
  selected wires travel alone with free ends.
- A copied MOS body stays on its source Net when that Net travels, else takes the
  target default; undrawn pins travel with their Net; whole-Cell composition
  keeps bodies as instance-owned connections. Necessary names owned outside the
  selection get copy-owned labels.
- Grids must match. Differing style defaults make each copied object keep the
  source factors as `documentStyle` ([file format](project-file-format.md));
  a different style profile refuses.
- Planning never writes the Project; placement rechecks and commits
  dependencies, instances, wires and interface updates as one undo; rejected
  copies leave nothing.

## Text and presentation

- Every visible editable label is one persisted RichText annotation; nothing is
  synthesized from IDs.
- Defaults: instances get `instance-reference`; internal Cells their Cell/master
  name in the Reference slot (following renames unless customized); external
  subcircuits also below the Reference; Cell Pins `cell-terminal-name`; values
  `instance-value` when requested.
- Editing an unaliased name renames `Instance.reference` with the same prefix and
  case-insensitive uniqueness validation as **Netlist Reference**.
- **Use display alias** keeps literal RichText on the same Annotation. Text that
  cannot be the netlist name (not portable, wrong device letter, another part's
  Reference) checks it automatically and keeps the Reference; unstyled aliases
  draw in Reference style. Unchecking restores the binding in the name's
  standard look, keeping position, size and color; the toggle is undoable. Copies:
  following labels update, aliases copy exactly.
- A Net label that claims its Net's name has the same toggle (Agent
  `set-display-alias {annotationId}`); emptying its alias is refused. Renaming
  the Net from its wire keeps the alias; Agent `set-net-label` writes the
  label's text as the name.
- Batch `name` on several parts: the part already named keeps it, else the first
  that can take it is renamed; others show it as an alias. A Pin never takes
  another Pin's name. One transaction.
- Cell Pin character edits rename the terminal; formatting-only edits store a
  same-text `formatOverride`; Pin aliases are drawn by the parent pin; a Pin
  label still showing its name rebinds on rename.
- Hiding sets `visible: false` (skipped by render and hit tests, recoverable). A
  part's name and value are one group on their side: hiding one moves the other
  into its row; hand-moved labels stay.
- `Value` projects MOS `W/L` as a stacked fraction and passives/sources their
  scalar, upright bold in authored spelling, no invented units; checking it
  commits typed parameters in one transaction. The Edit Engine refreshes
  non-hand-edited values; value anchors keep offsets through moves and files.
- A route-anchored Net label dropped within 20 units along its Route re-anchors
  there; farther it becomes free but still names its Net.
- A new Net Label (`L` or naming a Wire) sits above a horizontal segment with its
  lowest ink 4 units clear (up to a grid step) or right of a vertical one;
  preview equals commit. An Agent label at an unclear spot on an open-ended
  segment moves to the clear open end, else slides a grid step at a time to the
  nearest clear spot, else takes the nearest clear spot on its Net's wires
  within eight grid steps (either side of a vertical run), else stays.
- Selected labels (and a lone selected part's) draw a tether to their owner.

### Text authority and formatting rules

| Text on canvas           | Authority                         | Text edit                                   | Formatting-only edit                                |
| ------------------------ | --------------------------------- | ------------------------------------------- | --------------------------------------------------- |
| Following instance label | `Instance.reference`              | Renames the Reference (validated)           | Same-name `formatOverride`; binding stays live      |
| Instance display alias   | Annotation `content`              | Alias only                                  | Alias only                                          |
| Cell Pin label           | Formal terminal name              | Renames the declaration, reconciles callers | Same-name `formatOverride`, projected to parent pin |
| Cell Pin display alias   | Annotation `content`              | Alias only; Pin keeps its name              | Alias only, drawn by the parent pin                 |
| Net or power label       | Its name claim or formal terminal | Owning Net/terminal rename path             | Keeps the name, stores presentation                 |
| Net label display alias  | Annotation `content`              | Alias only; its claim keeps the Net's name  | Alias only                                          |
| Free drafting text       | Drafting `content`                | Drawing only                                | Drawing only                                        |

- [Names and labels](names-and-labels.md) owns typography and drawing-wide
  formatting. Text edits rename exactly as typed; style never renames.
- Standalone `+`/`−` marks are fixed strokes centred on their anchor, with no
  text bounds or editor.
- Text color Auto removes the annotation's `textColor` (instance text inherits
  the Instance foreground, others the Document profile).
- The RichText editor inserts `fraction` runs (SVG bars); bound names take none.
- Symbol body text is an editable label: body words (ADC) default upright,
  single-letter quantities (A, A_v) italic; a differing look is stored beside
  the text and removed when restored; compact syntax (`z^-1`, `g_m`) still draws.
- Formulas (MathLive plus LaTeX) validate against the Analog Canvas math profile
  and replace the document with one atomic formula. For bound Net/Pin names a
  formula compiles to RichText only when its flattened characters equal the name;
  otherwise it is refused. Device annotations accept any profile formula.
- `\phi`/`\Omega` + Space becomes the Greek letter.

## Project sessions

- The tab strip shows at the top with two or more project tabs. With one, the
  row is hidden in both modes and the canvas takes its height. In **Auto**
  mode, starting fresh with no restored workspace or explicit project link lands
  on a no-project empty screen (no `Untitled` project is opened in the top bar
  and project-bound File actions stay hidden) until the user switches to
  **Draw**, imports a netlist, opens an existing project/example, or starts one
  from **+ New** / **File → New Project** (which in Auto opens a chooser
  between importing a netlist for Auto layout or starting a blank schematic in
  **Draw**). Opening the first project from that landing screen replaces the
  hidden placeholder cleanly without leaving a blank `Untitled` tab, and
  closing the last open project in Auto returns to the landing screen. In
  **Draw** mode, **+ New** (beside the mode switch) and **File → New Project**
  open a new blank project in a new tab while keeping existing tabs open.
  File's **Open file in new tab**, (with Cloud and no account) **Open Cloud
  Project… ›** and **Close tab** (with its shortcut hint, when a project is
  open) are there with any number of tabs; an
  accounts-mode editor lists the Cloud Projects in the account menu as **My
  Cloud Projects ›** instead of File; Close tab is the
  active tab's ×, with the same save-and-close behavior and the same
  result (closed unsaved work stays a recovery copy). The one project's name is
  the top bar's, where hovering shows an edit cue, clicking renames it in
  place, and—while only one tab is open and not being renamed—a subtle `×`
  beside the name closes the active tab with the same close flow (hidden once
  two or more tabs show the tab strip, and hidden below 720 px where
  **File → Close tab** remains). A rename in its tab ends as a blur would, keeping the typed
  name, when the strip hides under it; an open close decision stays on
  screen and answerable. File's submenus, and the account menu's My Cloud
  Projects, collapse when their menu closes, so the Shelf list is read again
  on each open.
- In Browse Cloud Projects each tile's ♡ beside its name favorites it (red ♥;
  click again to remove), and the wall's **All | ♥ Favorites** toggle shows
  every circuit or only favorites; the toggle is not saved.
- Web dialogs dismiss with a small × at the top right of their header (plus
  Escape where they had it), never a text or footer Close.
- Project renames (top-bar project name click, tab double-click, or Project
  Info which also renames the on-screen Cell via `rename_project` +
  `rename_document` in one undo) commit only a changed nonempty name, ≤120
  characters (longer old names are never truncated). Renames mark dirty; they
  reach the Cloud through Save or auto-save, and never rebind or republish.
- Tab close (×, top-bar single-tab ×, `Alt+W` — plus `Cmd/Ctrl+W` on desktop —
  File → Close tab, and tab menu Close / Close Others / Close
  All): clean tabs close immediately. Dirty tabs bound to a Cloud Project save
  incrementally to Cloud automatically and close on success; if saving fails,
  the tab stays open and offers **Save & close** (retry), **Close without
  saving** and **Keep open**. Dirty unbound tabs (or local-only mode) ask
  before closing with **Save & close** (or **Export & close** without Cloud),
  **Close without saving** and **Keep open**. Close All leaves one blank tab.
- Opening, activating and replacing are distinct session operations, not
  Document edits. Activation keeps every tab's controller and undo; discarding
  dirty work needs a decision; a recovery write is not permission. Candidates
  are validated before installation.
  [Persistence](persistence-and-recovery.md#browser-window-workspace) owns
  refresh restoration.
- Dirty detection covers `structureRevision` and every Document revision against
  the last acknowledged Cloud baseline. **New Project** creates one empty Main
  Cell. Opening a Cloud Project binds id and revision; importing does not.
  Export and backup never move the baseline.

## Cell reset lifecycle

Resets are Agent commands through `transact_document` (inactive Cells allowed),
one undo, reporting the exact affected count (also in dry run).

- **Clear Drawing** removes Route geometry and drafting objects, keeping
  Instances, Nets, Junction topology, ports and semantic annotations.
- **Reset Cell Placement** returns Instances to the tray and removes Route
  geometry and placement constraints; the next open redraws them.
- **Reset Cell Body** keeps only formal terminals, their markers, Nets and
  annotations, so callers keep the pin contract.
- **Delete Cell** applies only to a non-top Cell with no callers.

## Files, recovery, and replacement

- Open, example load, restore and approved staged import replace the tab through
  one replacement boundary (not an Edit Engine transaction) that cancels pending
  recovery and ends the Agent session; files are upgraded
  ([file format](project-file-format.md)) and marked as needing save.
- **A replacement belongs to the session it was started in.** Every operation
  that replaces the open Project — a netlist or Project file import (menu or
  drop), Open Project File, an example, New Project, Revert, a Cloud open, an
  Agent candidate, a recovery restore, a refresh restore — captures an
  activation identity at its entry, before its first await, and checks it after
  every await on the way to replacing (file read, fetch, staging, recovery
  write, save, deletion). A command that no longer matches **discards its late
  result silently**: no replacement, status line, Import Review, dock change,
  Auto Layout request or recovery cancellation lands on another tab. Switching
  tabs, restoring another tab's file state or installing another Project retires
  the outgoing command, its dialog and its busy state at once. Identity is an
  activation counter, never a Project id or controller session string, because
  two tabs can read equal.
- **One replacement at a time.** A replacement holds the single replacement slot
  from its entry until its dialog is answered or it ends; another is refused at
  once with `Another replacement is waiting for your answer`. Intentional tab
  opens take no slot: a Cloud open into a new tab, selecting an already-open
  tab, a background open and the `inTab` file openers.
- With unsaved work, Back, Refresh and close use the browser leave prompt; New,
  Open, Revert, restore and staged replacement use one in-app dialog whose Cloud
  limit is the shared limit the Shelf counts. Startup recovery never silently
  replaces the Project. Same-site product links go through this guard without a
  second native prompt.
- The confirmation stores the command it answers and the working copy staged
  for it: **Continue without saving** deletes only that staged copy, never the
  working copy that is live by then. A failed deletion leaves everything in
  place, says so, and allows a retry. **Save and continue** may save, export or
  acknowledge only for the session that asked; a joined save whose activation
  went stale writes no binding, baseline, recovery or status. A session restore
  invalidates the dialog at once, and the tab switch's own status is the only
  one shown.
- Selection, viewport, tool, previews, Agent tokens and approval UI never enter
  Project JSON; recovery runs only after a transaction or replacement and stores
  no bearer token.

## Modes

The editor has two modes behind the top bar's `Auto | Draw` switch. A mode is
UI only: switching changes no Document and adds no Undo step of its own,
apart from committing a canvas text edit in progress, as any click outside
it does.

- **Auto** (the default) shows the canvas with **Import netlist…**, the
  **Auto Layout** button and no drawing toolbar or library. Netlist and
  Properties start closed and open from the two buttons at the canvas's lower
  right. Select, drag, rotate, delete, Undo and every key that needs no drawing
  tool work as in Draw. With no Instance in any Cell the canvas shows an import
  card: choose a netlist file, open a project file, start from an example, or
  draw by hand. A successful SPICE import there leaves Import Review closed in
  Properties, with a dot on the Properties button until it has been seen.
  Until then opening Properties, the Netlist, inspecting a part and a mode
  switch leave it in place, and Properties opened by any route shows it; only
  another import, a new Project or a reload removes it. Each project tab keeps
  its own review in memory while another tab is shown (a reload drops it). A
  failed import opens it, closing the Netlist if it was open, unless the
  Netlist or Project Code dock holds an
  unapplied draft: the dock then stays and the review waits for Properties.
  The canvas's first button closes whichever project dock is open, and is
  named after it; with none open it opens the Netlist. At compact widths,
  where a dock covers the canvas, both buttons stay above it and the dock
  keeps its bottom strip clear for them.
- **Cells rail.** In Auto, a Project with two or more Cells shows a narrow
  `Cell list` rail at the canvas's left: one row per Cell, the top Cell
  first, the open Cell current. A row opens its Cell, as the Cells selector
  does. Each row has one status, the first that holds: **not laid out** with
  the reason, when the last finished Auto Layout run in this tab refused the
  Cell and its Document has not changed since; **laid out** when it has
  routes; **as imported** while it is still netlist-only; otherwise **not laid
  out**. The reasons come only from verdicts the planner returned for that
  tab's own run; a run that was cancelled, failed, found the drawing changed
  or was left by a tab switch leaves the statuses as they were (Details still
  says what happened). They live in memory per tab and per Project, not in
  the Project file; closing Details keeps them, an edit of that Cell or a
  later run that applies it drops them. A one-Cell Project has no rail, and
  at compact widths Auto keeps the hierarchy row instead.
- **Draw** is the drawing page: the drawing toolbar, the device library and
  the Netlist beside the canvas. A netlist or Project file dropped on the
  window does what it does in Auto.
- **A dropped file.** In both modes, a netlist file dragged from outside the
  window onto the editor — the top bar, the canvas, a dock or a code editor —
  and released there is imported exactly as by **Import netlist…**, with that
  command's entry rule, its unsaved-work guard and the Auto Layout that
  follows every imported Cell with a part. A Project file (`.json`) dropped
  the same way opens as by **File → Import → Project File…** — the same
  entry rule, the same guard, into the current tab, with its own drawing and
  no Auto Layout after it. The drop takes the replacement slot before it reads
  anything, so a second drop is refused at once and the files it carries never
  take over the first drop's confirmation; the read is bound to that command,
  and a switch while it is pending discards the result silently. While a file
  is over the window the page shows a drop frame; behind a modal dialog a
  dropped file does nothing, a folder is refused with a status line, a set of
  files containing a `.json` must be that one file, and every other set follows
  the chooser's existing entry and include rules. A dropped file is never
  displayed by the browser and never inserted into a code editor.
- **Remembered only when chosen.** The switch (and the card's **Draw it
  yourself →**) stores the mode for this browser; the first open is Auto. A
  drawing key (`B`, `W`, `T`, `I`, `P`, `L`) or Insert component… / Place Cell
  pressed in Auto brings up Draw for the current session only, then does its
  normal job; the status reads `Draw mode: <tool>`. Placements started from
  the Cell Manager, the insert dialog or User Components do the same. Behind a modal dialog,
  inside a dialog, menu, open header menu or the tab strip's open Shelf
  picker, on the canvas text editor's
  toolbar or from the import card such a key does nothing.
- Switching to Auto cancels any armed tool or transient interaction, together
  with what was typed into it (an unplaced Text draft, a Net Label name), as
  Escape does. An existing canvas text being edited is committed first, as by
  any click outside it. Each mode
  keeps its own Netlist and Properties docks for the session, except that a
  project dock holding an unapplied code draft stays open across the switch.
  Document settings, which apply live, close on a switch. A project tab
  remembers its docks with the mode it was captured in (a dock kept open only
  for a draft is not one of them); restored or switched
  to in the other mode, it opens with that mode's defaults instead.
- The first time a browser opens the editor in Auto, a one-time note under the
  switch says where drawing lives; **Got it** or any switch dismisses it for
  good.
- **Top bar.** In both modes it reads: the brand, the project's name (when a
  project is open), Undo and
  Redo, the switch, **+ New**, **Import netlist…** (Auto only), **Auto Layout**, **File**
  and **Agent**; an accounts-mode editor ends the row with the signed-in
  account (below). The name is cut with an ellipsis, with a blue unsaved-work
  dot beside the project name (never on **File**, and mirrored in blue on
  dirty project tabs); hovering shows an edit cue, clicking renames the
  project in place, and with a single open tab a subtle `×` beside the name
  closes the active tab directly
  (**File → Project Info** remains available for renaming both the project and
  active Cell). Below 720 px the name (and its single-tab `×`) is hidden (a compact blue unsaved dot
  stays visible when dirty) and the header stays one row;
  **+ New** collapses to its `+` icon on narrow windows and yields below 480 px
  where **File → New Project** remains. Only **File** (and, when signed in, the account
  menu) opens a header popover; only one is open at a time, and Escape returns
  focus to its summary while arrow keys, Home and End never pan the canvas.
  Domain actions stay beside the surfaces they act on: **Cell Manager…** in
  **File**, the **Cells** rail (**Manage…**) and the hierarchy toolbar;
  **User Components…** in the Library panel and the Insert (`I`) dialog;
  **Netlist Settings…** and **Review Netlist Issues…** in the Netlist panel
  header; **Copy selection as PNG/SVG** in the canvas context menu; and
  **Find** (`Ctrl+F`) and **Filter** (`Ctrl+Shift+F`) in the status bar.
- **Account menu.** An accounts-mode editor ends the top bar's row with the
  signed-in account's menu: a round mark with the name's first letter and the
  username (the mark alone below 760 px), which names the account and holds,
  in order, the identity, **My Cloud Projects ›**, **Auto-save to Cloud**
  (On/Off) and **Sign out**. My Cloud
  Projects expands in place to the same Shelf the tab strip's ▾ picker shows
  (open, rename, delete, **Browse Cloud Projects…**); opening a project
  closes the menu, and the menu stays open while Browse is open. Signing out runs the same save check first, warning **Sign out
  paused…** when unsaved work cannot be kept, and then returns to the sign-in
  screen; File carries no Sign out. It closes on an outside click, and Escape
  returns focus to its summary. Auto-save to Cloud toggles in place and
  keeps the menu open; the choice is this browser's
  ([Cloud auto-save](persistence-and-recovery.md#working-copy-transitions)).
  Local mode and the desktop build have no account menu.
- **Cloud save chip.** For the active tab's bound Cloud Project the
  statusbar shows its save state after the recovery state: **Saving…**,
  **Saved**, **Unsaved**, **Auto-save off**, **Cloud offline**, **Auto-save
  paused** (a conflict or another held failure, its tooltip naming the way
  out) or **Save failed**. A drawing with no Cloud Project shows none.

## Automatic layout

- **Entry and scope.** The top bar's **Auto Layout** button, in both modes
  (command `layout.auto`, no shortcut),
  plans the whole open Cell. Selection,
  locks and other Cells are ignored. It is unavailable while a run plans, while
  a tool, drag, component editor or interface confirmation is active, and on a
  Cell with no Instance; the button's tooltip gives the reason.
- **Engine selection.** Each manual or import run reads the [server setting](server.md#layout-engine-setting).
  **Algorithm A** is the built-in `v2` [auto-layout planner](auto-layout.md) and uses
  its default bounded search. **Algorithm B** is the [server job engine](server.md#netlist2schematic-jobs).
  It submits one job for all requested Cells, shows Cell progress and cancels by
  deleting the job. It uses its own search. On netlist-only Cells it adds the same
  Ground and supply symbols as Algorithm A when the Cell has time for both a
  symbol attempt and a plain retry. Otherwise it runs the plain layout and
  reports the time constraint. If it cannot place the symbols in a verified
  layout, it retries that Cell without the symbols in the same job. If the
  symbols yield an editable draft and time remains, it tries the plain layout
  and replaces the draft only when that layout completes. The editor maps
  the server's diagnostic codes to `AUTO_LAYOUT_REFUSED` and `AUTO_LAYOUT_EDITABLE_DRAFT`. **Compare A and B
  (choose per run)** runs both algorithms concurrently and previews each Cell side
  by side. One choice applies to the whole run. Dismissal cancels it. If an algorithm
  fails or refuses every Cell, the other result applies with a status note. If both
  fail, the status includes both reasons. An unreadable setting uses Algorithm A.
  If Algorithm B is unavailable or returns a 503 on submit, the editor uses Algorithm A
  and shows a note.
  The editor also uses Algorithm A with a note when the job requests more than
  32 Cells or its request body exceeds 8 MiB.
- **Built-in worker.** Each built-in run plans in its own module Web Worker on a copy
  of the Project; without Web Workers the command refuses. The editor stays
  editable. While it plans, the top-bar control shows elapsed seconds (plus
  "Cell i of N" for several Cells and "evaluation n/N" while the search
  reports) and **Cancel**, which terminates the worker
  (`layout.auto-cancel`); nothing is applied. The status-bar chip shows only a
  finished run's report.
- **Apply or discard.** A result is applied only if the Project session,
  `structureRevision`, open Cell and Document revision are those the run
  started from; otherwise it is discarded and the status says the drawing
  changed. The plan commits as one human transaction fenced at the starting
  revision, so one Undo restores the drawing; a plan that changes nothing
  reports "Already laid out". After a commit the selection clears and the view
  fits the drawing.
- **Refusals and warnings.** A planner error leaves the drawing unchanged with a
  one-line reason; the chip's **Details** lists every diagnostic (severity, code,
  the planner's own message). Warnings on a delivered plan use the same chip,
  which keeps only the finished report.
- **After a SPICE import.** File → Import → SPICE / SCS… and Cadence SPICE
  start a run on every imported Cell with a part, top Cell first, with R165's
  netlist presentation when every one is still netlist-only (an
  `importReference` and no routes); the menu command uses it on such a Cell.
  The fence is per Document and controller: another Cell may be opened; a Cell
  edited meanwhile, and any Cell placing it, is skipped and named. One Undo
  step; a refused Cell keeps its shelf with its reason. Import Review notes
  several subcircuits; statuses start with the import's headline.

## Agent semantic control

API 3.0 may advertise `semanticControl`: select a locator, highlight a Net,
activate/fit a Cell, clear focus. No pointer events, keys, CSS, selectors, DOM
queries or zoom matrices; it never changes revision, topology hash, history,
recovery or export.
