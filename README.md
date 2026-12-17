# Mind Map

> Think in branches. Write in blocks.

Operate your Roam outline like an XMind mind map. Every topic is a real Roam block: create, edit, move, fold and delete them on the map, and the outline changes with you, live, in both directions.

![Mind Map demo: open a page as a map, then add topics with Tab and Enter](https://raw.githubusercontent.com/qcrao/roam-mindmap/main/assets/demo.gif)

https://github.com/user-attachments/assets/dc2a33ea-c471-4e81-9363-b4f86066031c

<sub>Video not playing (e.g. inside Roam Depot)? [Watch the 53-second video](https://github.com/qcrao/roam-mindmap/raw/main/assets/mindmap-intro.mp4).</sub>

![A Roam page shown as a mind map, with tasks, inline code, LaTeX and an image on the map](https://raw.githubusercontent.com/qcrao/roam-mindmap/main/assets/overview.png)

## Install

Roam Depot → search **Mind Map** → Install.

## Open

- Command palette: **Mind Map: Open current page** or **Mind Map: Open focused block**
- Right-click a bullet: **Open as mind map**
- Top bar: the mind map button maps the current page (Shift-click maps the block you are editing)

## Features

- **Multi-select:** ⇧/⌘-click topics, ⇧-drag a box on the background, or ⌘A. Delete, drag, fold, mark as a task, copy or cut them all at once. One ⌘Z undoes the whole action.
- **Copy, cut and paste:** topics copy as a Roam outline (`- topic` with 4-space indents), so they paste into Roam pages too. Pasting indented text (tabs, 2 or 4 spaces, `-`/`*` bullets) into the map turns each line into a topic under the selected one. ⌘D duplicates a topic with its subtopics.
- **Insert parent:** ⌘⇧Enter wraps the selected topics in a new parent.
- **Tasks:** ⌘Enter cycles none → TODO → DONE → none; click a checkbox to tick it.
- **Focus:** ⌘] makes the selected topic the centre of the map. A breadcrumb in the toolbar shows the way back; ⌘[ steps out one level.
- **Find:** ⌘F searches every topic, including ones inside collapsed branches. Those branches open only on the map; nothing is written.
- **Links between topics:** select a topic, press `L` (or the link button in the toolbar) and click another topic on the map. A dashed arrow connects them. The link is stored as a Roam block reference: `((…))` is added to the end of the first topic, so it shows up in the outline and in the target's linked references. Click a line to select it and press Delete to remove it (the `((…))` is taken out again). Existing `((…))` and `{{embed: ((…))}}` references between topics on the map are drawn too. `R` hides or shows all lines. Links only connect topics on the current map.
- **Minimap:** a live thumbnail of the whole map in the corner, drawn the same way as the export, so topics, text, images and colours look like the real map. Outside the current view is dimmed. Click or drag it to move around, and press `M` to hide or show it. Maps with more than 400 visible topics use a simpler, faster thumbnail.
- **Export:** the toolbar's download button saves a PNG (2×) or SVG, or copies a PNG to the clipboard. Images uploaded to Roam are included (also in encrypted graphs); images from sites that block cross-site reading, and videos or web embeds, are drawn as placeholders. SVG embeds the images, so the file works on its own.
- **Present:** press `P`. The map shows an overview, then walks through each branch with the rest dimmed, then shows the overview again. Use →/Space/click for next, ← for back, and Esc to stop. It goes full screen when the browser allows it, and editing keys are ignored while presenting.

Find (⌘F) highlights matching topics, even inside collapsed branches:

![Find on the map](https://raw.githubusercontent.com/qcrao/roam-mindmap/main/assets/find.png)

Press `L` and click another topic to link them; the dashed arrow is a real `((block reference))`:

![A link between two topics](https://raw.githubusercontent.com/qcrao/roam-mindmap/main/assets/link.png)

Press `P` to present: an overview, then one branch at a time with the rest dimmed:

![Presenting the Design branch](https://raw.githubusercontent.com/qcrao/roam-mindmap/main/assets/present.png)

## Styles

Six built-in styles: **Classic**, **Fresh**, **Business**, **Midnight**, **Paper** and **Vivid**. Click **Style** in the map's toolbar (or press `S`) to switch; the choice is remembered. **Auto** uses Classic with Roam's light theme and Midnight with a dark theme.

![The six styles: Classic, Fresh, Business, Midnight, Paper and Vivid](https://raw.githubusercontent.com/qcrao/roam-mindmap/main/assets/themes.png)

## Settings

Roam Depot → Mind Map:

- **Top bar icon**: show or hide the top bar button
- **Icon opens**: the current page, or the block being edited
- **Style**: the default style
- **Minimap** and **Block-reference lines**: on by default (also `M` / `R` in the map)

## Keyboard (XMind-style)

Press `?` in the map for the full list.

| Key | Action |
|---|---|
| Tab | New subtopic |
| Enter | New topic below (on the central topic: new subtopic) |
| Shift+Enter | New topic above |
| ⌘⇧Enter | Insert a parent topic |
| ⌘D | Duplicate |
| Space / F2 / double-click | Edit topic in Roam's own editor (`[[` autocomplete etc.) |
| Enter / Esc while editing | Finish editing |
| Tab while editing | Finish and add a subtopic |
| ⌘Enter | Toggle TODO / DONE |
| Delete / Backspace | Delete the selected topics and their subtopics |
| ⌘C / ⌘X / ⌘V | Copy, cut, paste topics |
| Arrow keys | Move selection |
| ⇧-click / ⌘-click, ⇧-drag background, ⌘A | Multi-select |
| Alt+↑ / Alt+↓ | Move topic up / down |
| ⌘/ (Ctrl+/) | Collapse / expand |
| ⌘↑ / ⌘↓ (Ctrl+↑ / Ctrl+↓) | Collapse / expand, as in the Roam outline |
| ⌘Z / ⌘⇧Z | Undo / redo (a multi-topic action undoes as one step) |
| ⌘F | Find |
| ⌘] / ⌘[ | Focus on topic / back out one level |
| ⌘= / ⌘- / ⌘0 | Zoom in / out / fit |
| Drag a topic | A dashed preview shows where it will land: beside a topic makes it a subtopic, between two topics inserts it there, the other side of the central topic moves it across. Esc cancels; the map scrolls at the edges |
| Scroll, or drag the background | Pan |
| ⌘+scroll / pinch | Zoom |
| Click an image | Open Roam's image viewer (zoom, copy, download) |
| L | Link the selected topic to another (then click the target) |
| Click a link, then Delete | Remove the link |
| P / M / R / S | Present / minimap / show-hide links / style |
| ? | Shortcut list |
| Esc | Back to one selected topic, then close |

## What it writes

The map only writes what you ask for, via Roam's official API (`data.block.create/update/move/delete/reorderBlocks`). Each write is a step in Roam's own undo history. When one map action makes several writes (deleting several topics, pasting a subtree), the map remembers how many and undoes them together. Roam keeps only the last 50 undo steps, so a batch action is limited to 50 writes; pasting or duplicating more than 40 topics is done in one write (Roam's `fromMarkdown`) so it still undoes in one step. After you type in a topic, or the mapped blocks change from elsewhere, ⌘Z goes back to undoing one step at a time. Groups older than Roam's 50-step history are dropped instead of being half undone. One limit: Roam offers no way to watch the whole graph, so if another tool writes to a different page while the map is open, a grouped ⌘Z can include that change. Find, focus, minimap, export and presenting never write; links write a `((…))` into the first topic. Collapsing a topic sets the block's native open/closed state, so the outline folds the same way.

## How it works

- **Display:** plain topics are set as text; common markup (page refs, tags, block refs, bold, highlight, code, TODO) is drawn by a small built-in renderer that uses Roam's own CSS classes. Only components, images and LaTeX go through Roam's `renderString`, under a budget, because each `renderString` call counts toward Roam's API limit of 1,500 calls a minute.
- **Speed:** a 2,000-topic map opens in about 0.3 s; an edit elsewhere in the graph refreshes it in about 30 ms.
- **Editing:** a native `renderBlock` editor is mounted only on the topic being edited.
- **Live updates:** an `addPullWatch` on the root keeps the map in sync with edits made anywhere else.
- **No network requests, no bundled React:** it is plain DOM and SVG.

## Develop

```
npm install
npm run build   # → extension.js
npm test        # layout, drop planning, clipboard, undo grouping, slides
```
