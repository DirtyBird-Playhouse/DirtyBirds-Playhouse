/**
 * DirtyBirds Playhouse – shared frontend helpers
 *
 * Imported by jsdirtybirds.js (loader) and jsdirtybirds_prompt.js (prompt).
 * Keeps theme constants, the stylesheet injector, and small DOM helpers in one
 * place so the two node UIs stay consistent and don't drift.
 */

import { api } from "../../../scripts/api.js";

// Fixed geometry: image arrivals never resize nodes or invalidate the canvas.
export function makeLivePreview() {
  const el = document.createElement("div");
  el.className = "db-live-preview";
  const image = document.createElement("img");
  image.alt = "Live sampling preview";
  image.decoding = "async";
  el.append(image);
  let disposed = false;
  let busy = false;
  let pending = null;
  const flush = () => {
    if (disposed || busy || !pending) return;
    const next = pending;
    pending = null;
    busy = true;
    image.src = next;
  };
  image.onload = image.onerror = () => {
    busy = false;
    flush();
  };
  return {
    el,
    update(encoded) {
      if (disposed) return;
      pending = `data:image/jpeg;base64,${encoded}`;
      flush();
    },
    dispose() {
      disposed = true;
      pending = null;
      image.onload = image.onerror = null;
      image.removeAttribute("src");
    },
  };
}

// ── Preview image URLs ────────────────────────────────────────────────────────
// ComfyUI returns previews as {filename, subfolder, type}; this turns one into a
// /view URL. api.apiURL prefixes the base path when ComfyUI is served under one.
export function viewURL(image) {
  const query = new URLSearchParams({
    filename: image?.filename || "",
    subfolder: image?.subfolder || "",
    type: image?.type || "temp",
  });
  const path = `/view?${query.toString()}`;
  return api?.apiURL ? api.apiURL(path) : path;
}

// Same behavior as ComfyUI's native Open Image action. Never load full-sized
// images into the node canvas just to provide a double-click target.
export function openDefaultImage(info) {
  if (!info?.filename) return false;
  return !!window.open(viewURL(info), "_blank", "noopener,noreferrer");
}

// ── Node theme ────────────────────────────────────────────────────────────────
// Title-bar color for every DirtyBirds node (node.color). Deep blue to match
// the in-node accent (#5aadff) used by section headers and active controls.
export const DB_COLOR = "#15324a";
export const DB_BGCOLOR = "#131313";
export const DIRTYBIRDS_NODE_WIDTH = 360;

// Migrate serialized workflow data before LiteGraph registers its connections.
// Removing node slots later can leave a saved link pointing past RETURN_TYPES.
export function migratePipeWorkflow(workflow) {
  const retired = {
    DirtyBirdsLoadImage: [[], ["mask", "all_captions"]],
    DirtyBirdsPrompt: [["concat_positive", "concat_negative"], ["positive", "negative", "cycler_text", "cycler_line"]],
    DirtyBirdsLoader: [["positive", "negative", "image", "lora_stack"], []],
    DirtyBirdsSampler: [["cycler_line"], ["latent"]],
    DirtyBirdsFinish: [[], ["caption"]],
    DirtyBirdsSavePrompt: [["images", "positive", "negative"], []],
    DirtyBirdsInpaint: [["image", "mask"], ["image", "latent"]],
  };
  const seen = new Set();
  function migrate(graph) {
    if (!graph || seen.has(graph)) return;
    seen.add(graph);
    const mappings = new Map();
    for (const node of graph.nodes || []) {
      const removal = retired[node.type];
      if (!removal) continue;
      const maps = [];
      for (const [index, key] of ["inputs", "outputs"].entries()) {
        const map = new Map();
        const kept = [];
        node[key] = (node[key] || []).filter((slot, oldIndex) => {
          if (removal[index].includes(slot.name)) return false;
          if (key === "outputs" && ["db_pipe", "pipe"].includes(slot.name)) {
            const existing = kept.findIndex((entry) => entry.name === slot.name);
            if (existing >= 0) {
              const first = kept[existing];
              first.links = [...new Set([...(first.links || []), ...(slot.links || [])])];
              map.set(oldIndex, existing);
              return false;
            }
          }
          map.set(oldIndex, kept.length);
          kept.push(slot);
          return true;
        });
        // Keep the pipe first while preserving legacy image links.
        if (key === "outputs" && ["DirtyBirdsLoadImage", "DirtyBirdsFinish"].includes(node.type)) {
          const rank = (slot) => ["db_pipe", "pipe"].includes(slot.name) ? 0 : slot.name === "image" ? 1 : 2;
          const ordered = [...node.outputs].sort((a, b) => rank(a) - rank(b));
          for (const [oldIndex, keptIndex] of map) {
            map.set(oldIndex, ordered.indexOf(node.outputs[keptIndex]));
          }
          if (!ordered.some((slot) => slot.name === "image")) {
            ordered.splice(1, 0, { name: "image", type: "IMAGE", links: null });
            for (const [oldIndex, newIndex] of map) {
              if (newIndex >= 1) map.set(oldIndex, newIndex + 1);
            }
          }
          if (node.type === "DirtyBirdsLoadImage" && !ordered.some((slot) => slot.name === "caption")) {
            ordered.push({ name: "caption", type: "STRING", links: null });
          }
          node.outputs = ordered;
        }
        if (key === "inputs" && node.type === "DirtyBirdsFinish") {
          // Keep the pipe first and restore the IMAGE socket to pipe-only saves.
          const imageIndex = node.inputs.findIndex((slot) => slot.name === "image");
          if (imageIndex < 0) {
            node.inputs.push({ name: "image", type: "IMAGE", link: null });
          } else if (imageIndex === 0 && ["db_pipe", "pipe"].includes(node.inputs[1]?.name)) {
            [node.inputs[0], node.inputs[1]] = [node.inputs[1], node.inputs[0]];
            for (const [oldIndex, newIndex] of map) {
              if (newIndex < 2) map.set(oldIndex, 1 - newIndex);
            }
          }
        }
        maps.push(map);
      }
      mappings.set(String(node.id), { node, maps });
    }
    const dropped = new Set();
    if (Array.isArray(graph.links)) {
      graph.links = graph.links.filter((link) => {
        const tuple = Array.isArray(link);
        const id = tuple ? link[0] : link.id;
        const type = tuple ? link[5] : link.type;
        const isPipe = String(type || "").split(",").some((part) =>
          ["PIPE_LINE", "DIRTYBIRDS_PIPE"].includes(part));
        for (const [direction, idKey, slotKey, idPos, slotPos] of [
          [1, "origin_id", "origin_slot", 1, 2],
          [0, "target_id", "target_slot", 3, 4],
        ]) {
          const owner = mappings.get(String(tuple ? link[idPos] : link[idKey]));
          if (!owner) continue;
          const oldIndex = tuple ? link[slotPos] : link[slotKey];
          const slots = owner.node[direction ? "outputs" : "inputs"];
          let newIndex = owner.maps[direction].get(oldIndex);
          // Recover a workflow saved after sockets were removed but before its
          // link records were reindexed. Only actual pipe links can be repaired.
          if (isPipe) {
            const pipeIndex = slots.findIndex((slot) => ["db_pipe", "pipe"].includes(slot.name));
            if (pipeIndex >= 0) newIndex = pipeIndex;
          }
          if (newIndex !== undefined && !isPipe && type && type !== "*" &&
              ["db_pipe", "pipe"].includes(slots[newIndex]?.name)) {
            dropped.add(String(id));
            return false;
          }
          if (newIndex === undefined) {
            dropped.add(String(id));
            return false;
          }
          if (tuple) link[slotPos] = newIndex;
          else link[slotKey] = newIndex;
        }
        return true;
      });
    }
    for (const node of graph.nodes || []) {
      for (const slot of node.inputs || []) {
        if (dropped.has(String(slot.link))) slot.link = null;
      }
      for (const slot of node.outputs || []) {
        if (slot.links) slot.links = slot.links.filter((id) => !dropped.has(String(id)));
      }
    }

    // A pre-pipe workflow could have The Script's prompt outputs connected to
    // both Production Setup and The Audition.  The pipe migration collapsed
    // those prompt outputs into one type-compatible db_pipe, leaving an old
    // Script -> Audition link alive even though only Production Setup creates
    // model/conditioning/latent data.  Preserve the user's graph by routing
    // that one legacy link through its already-connected Production Setup.
    const byId = new Map((graph.nodes || []).map((node) => [String(node.id), node]));
    const linkParts = (link) => Array.isArray(link)
      ? { id: link[0], originId: link[1], originSlot: link[2], targetId: link[3], targetSlot: link[4] }
      : { id: link.id, originId: link.origin_id, originSlot: link.origin_slot, targetId: link.target_id, targetSlot: link.target_slot };
    const writeOrigin = (link, id, slot) => {
      if (Array.isArray(link)) {
        link[1] = id;
        link[2] = slot;
      } else {
        link.origin_id = id;
        link.origin_slot = slot;
      }
    };
    for (const link of graph.links || []) {
      const parts = linkParts(link);
      const source = byId.get(String(parts.originId));
      const sampler = byId.get(String(parts.targetId));
      if (source?.type !== "DirtyBirdsPrompt" || sampler?.type !== "DirtyBirdsSampler") continue;
      const setupConnection = (graph.links || []).map((candidate) => {
        const candidateParts = linkParts(candidate);
        const node = byId.get(String(candidateParts.targetId));
        const input = node?.inputs?.find((slot) => slot.name === "db_pipe");
        return { candidate, candidateParts, node, input };
      }).find(({ candidateParts, node, input }) =>
        node?.type === "DirtyBirdsLoader" &&
        candidateParts.originId === parts.originId &&
        String(input?.link) === String(candidateParts.id)
      );
      if (!setupConnection) continue;
      const { candidate: setupLink, node: setup } = setupConnection;
      const setupOutputSlot = (setup.outputs || []).findIndex((slot) => slot.name === "db_pipe");
      if (!setupLink || setupOutputSlot < 0) continue;
      const oldOutput = source.outputs?.[parts.originSlot];
      oldOutput.links = (oldOutput.links || []).filter((id) => String(id) !== String(parts.id));
      const setupOutput = setup.outputs[setupOutputSlot];
      setupOutput.links = [...new Set([...(setupOutput.links || []), parts.id])];
      writeOrigin(link, setup.id, setupOutputSlot);
    }
    for (const subgraph of graph.definitions?.subgraphs || []) migrate(subgraph);
  }
  migrate(workflow);
}

// Normalize saved slots BEFORE ComfyUI merges outputs by position. A late
// onConfigure cleanup cannot distinguish an old output already renamed db_pipe.
export function installPipeSocketMigration(nodeType) {
  const configure = nodeType.prototype.configure;
  nodeType.prototype.configure = function (data, ...args) {
    if (!data || typeof data !== "object") return configure?.call(this, data, ...args);
    const prepared = { ...data, type: data.type || this.comfyClass || this.type };
    migratePipeWorkflow({ nodes: [prepared] });
    return configure?.call(this, prepared, ...args);
  };
}

// ── Stylesheet (idempotent) ───────────────────────────────────────────────────
export function ensureStylesheet() {
  const HREF = "/extensions/DirtyBirds-Playhouse/css/style.css";
  if (!document.querySelector(`link[href="${HREF}"]`)) {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = HREF;
    document.head.appendChild(link);
  }
  if (!document.documentElement.dataset.dbSliderEdit) {
    document.documentElement.dataset.dbSliderEdit = "1";
    document.addEventListener("dblclick", (event) => {
      const readout = event.target.closest?.(".db-sel-val");
      if (!readout || readout.dataset.dbEditing === "1") return;
      const row = readout.parentElement;
      const slider = row?.querySelector?.('input[type="range"]');
      if (!slider) return;
      event.stopPropagation();
      readout.dataset.dbEditing = "1";
      const input = document.createElement("input");
      input.type = "number";
      input.min = slider.min;
      input.max = slider.max;
      input.step = slider.step || "any";
      input.value = slider.value;
      input.style.cssText =
        "width:58px;background:#111;color:#ddd;border:1px solid #5aadff;border-radius:3px;font-size:10px;text-align:right;";
      readout.replaceWith(input);
      input.focus();
      input.select();
      let cancelled = false;
      const finish = () => {
        if (!cancelled) {
          const parsed = Number(input.value);
          if (Number.isFinite(parsed)) {
            slider.value = String(
              Math.max(
                Number(slider.min),
                Math.min(Number(slider.max), parsed),
              ),
            );
            slider.dispatchEvent(new Event("input", { bubbles: true }));
            slider.dispatchEvent(new Event("change", { bubbles: true }));
          }
        }
        input.replaceWith(readout);
        delete readout.dataset.dbEditing;
      };
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") input.blur();
        if (e.key === "Escape") {
          cancelled = true;
          input.blur();
        }
      });
      input.addEventListener("blur", finish, { once: true });
    });
  }
}

// ── Fetch JSON with logging ────────────────────────────────────────────────────
export async function fetchJSON(url, options) {
  try {
    const r = await fetch(url, options);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } catch (e) {
    console.error("[DirtyBirds]", e);
    return null;
  }
}

// ── Inner content width for a node (minus padding) ─────────────────────────────
export function nodeInnerW(node) {
  return Math.max(100, (node.size?.[0] || 380) - 32);
}

// ── DOM-widget height contract ───────────────────────────────────────────────
// ComfyUI lays a DOM widget's element out inside a slot 20px shorter than the
// height the widget reserves — the frontend's own per-widget chrome. Measured
// live against comfyui-frontend-package 1.45 by sweeping one widget's reserved
// height 30 -> 200px: the element came back at exactly `reserved - 20` every
// time, at every size.
//
// Every height constant in this pack is a CONTENT height (what the rows inside
// actually need). Handing those straight to addDOMWidget as the reserved height
// is what left the Prompt Enhance, Save Image & Prompt, Trigger Words, Sampler and Pipe panels
// clipped along their bottom edge. Reserve through this helper instead, and the
// per-node constants keep meaning what they say.
//
// This is arithmetic on a number the node already knows, NOT a measurement of
// the DOM — it cannot start the measure -> resize -> re-measure loop the note on
// applyControlSurface warns about.
export const DOM_WIDGET_CHROME = 20;

export function reserveHeight(contentHeight) {
  return Math.max(0, Number(contentHeight) || 0) + DOM_WIDGET_CHROME;
}

// ── Section label  ─────────── TITLE ─────────────────────────────────────────
export function makeSectionLabel(text) {
  const el = document.createElement("div");
  el.className = "db-section-label";
  const l = document.createElement("span");
  l.className = "db-sep-line";
  const t = document.createElement("span");
  t.className = "db-sep-text";
  t.textContent = text;
  const r = document.createElement("span");
  r.className = "db-sep-line";
  el.append(l, t, r);
  return el;
}

// ── Collapsible section label ───── TITLE ▸ expand ─────────────────────────
// Keeps TITLE geometrically centered; the action hint is absolutely positioned
// so it never shifts the section heading. Values inside `content` are untouched.
export function makeCollapsibleSectionLabel(
  text,
  { expanded = false, onChange } = {},
) {
  const label = makeSectionLabel(text);
  label.classList.add("db-collapsible-label");
  label.style.cursor = "pointer";
  const labelText = label.querySelector(".db-sep-text");
  const title = document.createElement("span");
  title.textContent = text;
  const caret = document.createElement("span");
  caret.className = "db-collapsible-caret";
  const helper = document.createElement("span");
  helper.className = "db-collapsible-helper";
  const action = document.createElement("span");
  action.className = "db-collapsible-action";
  action.append(caret, helper);
  labelText?.replaceChildren(title, action);

  let isExpanded = !!expanded;
  function paint(notify = false) {
    caret.textContent = isExpanded ? "▾" : "▸";
    helper.textContent = isExpanded ? "collapse" : "expand";
    label.setAttribute("aria-expanded", isExpanded ? "true" : "false");
    if (notify) onChange?.(isExpanded);
  }
  label.addEventListener("click", () => {
    isExpanded = !isExpanded;
    paint(true);
  });
  paint(false);
  return {
    label,
    isExpanded: () => isExpanded,
    setTitle(value) {
      title.textContent = String(value || text);
    },
    setExpanded(value, notify = true) {
      isExpanded = !!value;
      paint(notify);
    },
  };
}

// Collapse a DOM widget without touching its value or serialization state.
//
// ComfyUI's frontend sizes DOM widgets through computeLayoutSize(), which
// zero-sizes a widget only when its `type` is "hidden" — it never consults
// widget.computeSize or widget.getMinHeight. Older frontends consult only those.
// Drive both so the collapse works on either.
export function setDOMWidgetShown(node, widget, shown) {
  if (!widget) return;
  // Capture the open-state values exactly once, keyed on a dedicated flag. A
  // truthiness check on the captured value itself re-captures the collapsed
  // stubs on the second call (when the original was undefined) and latches the
  // widget shut permanently.
  if (!widget._dbOpenCaptured) {
    widget._dbOpenCaptured = true;
    widget._dbOpenType = widget.type;
    widget._dbOpenComputeSize = widget.computeSize;
    widget._dbOpenMinHeight = widget.getMinHeight;
  }
  widget.type = shown ? widget._dbOpenType : "hidden";
  widget.element?.style && (widget.element.style.display = shown ? "" : "none");
  widget.computedHeight = shown ? undefined : 0;
  widget.computeSize = shown ? widget._dbOpenComputeSize : () => [0, -4];
  widget.getMinHeight = shown ? widget._dbOpenMinHeight : () => -4;
  node.setDirtyCanvas?.(true, true);
}

// ── Hide a native widget (keeps its value serialized) ─────────────────────────
// Mirrors the local helper in jsdirtybirds.js, but takes the node explicitly so
// it can be shared. Returns the widget (or undefined if not found).
export function hideWidget(node, name) {
  const w = node.widgets?.find((w) => w.name === name);
  if (!w) return undefined;
  // Recent LiteGraph builds can still paint native canvas widgets after their
  // computed height is collapsed.  Every caller of hideWidget supplies a
  // custom replacement UI, so suppress native drawing and hit-testing while
  // leaving the widget in node.widgets for workflow serialization.
  w.type = "hidden";
  w.draw = () => {};
  w.mouse = () => false;
  w.computeSize = () => [0, -4];
  w.getMinHeight = () => -4;
  w.computedHeight = 0;
  // Numeric widgets must never serialize an empty string: a blank value (e.g.
  // from an older saved workflow, or a widget that never received its default)
  // makes ComfyUI's INT/FLOAT coercion fail with "invalid literal for int()"
  // before the node runs. Emit a valid number, falling back to a numeric default.
  // The default is taken from the widget config if present, else from the widget's
  // current value at hide time (which is normally the freshly-created default), so
  // this works regardless of how the frontend exposes the config default.
  // Whether the widget is numeric is decided by the widget, never by whether
  // its current value happens to start with digits. parseFloat("832x1216") is
  // 832, so testing the value classified the loader's STRING `dimension`
  // widget as numeric and serialized it as 832 — the resolution silently fell
  // back to 1024x1024 while the node still displayed 832 × 1216.
  const numericDefault =
    typeof w.options?.default === "number"
      ? w.options.default
      : typeof w.value === "number" && Number.isFinite(w.value)
        ? w.value
        : null;
  if (numericDefault !== null) {
    // Repair a currently-blank value now, and guarantee serialization is numeric.
    if (!Number.isFinite(parseFloat(w.value))) w.value = numericDefault;
    w.serializeValue = () => {
      const n = parseFloat(w.value);
      return Number.isFinite(n) ? n : numericDefault;
    };
  } else {
    w.serializeValue = () => w.value;
  }
  if (w.element?.style) w.element.style.display = "none";
  if (w.inputEl?.style) w.inputEl.style.display = "none";
  // Do not call ComfyUI's setHidden(true): current frontends can treat that as
  // “do not serialize”. The UI replacement owns visibility; this backing
  // widget must remain in the queued workflow payload after a refresh.
  w.serialize = true;
  if ("hidden" in w) w.hidden = false;
  return w;
}

// ── Section-title DOM widget (centered separator label) ───────────────────────
// `text` is a plain string; builds the label and registers it as a DOM widget.
//
// One height for every section heading in the pack. The Sampler used to carry
// its own 26px copy of this, which is why its "The Method" / "Output" headings
// sat a few pixels shorter than every other node's.
export const SECTION_LABEL_H = 30;

export function addTitle(node, name, text, h) {
  const el = makeSectionLabel(text);
  const reserved = reserveHeight(Math.max(h || 0, SECTION_LABEL_H));
  el.style.cssText +=
    "box-sizing:border-box;overflow:visible;padding:0;margin:0;";
  node.addDOMWidget(name, "customhtml", el, {
    serialize: false,
    height: reserved,
    getMinHeight: () => reserved,
  });
  return el;
}

// ── Labeled range slider. Returns { row, paint }. ─────────────────────────────
// getVal()/setVal(v) read/write the backing value; fmt(v) renders the readout.
export function makeSlider(label, min, max, step, getVal, setVal, fmt) {
  const row = document.createElement("div");
  row.className = "db-slider-row";
  row.style.justifyContent = "space-between";
  const lbl = document.createElement("span");
  lbl.className = "db-slider-label";
  lbl.textContent = label;
  const slider = document.createElement("input");
  slider.type = "range";
  slider.className = "db-sel-slider";
  slider.min = String(min);
  slider.max = String(max);
  slider.step = String(step);
  slider.style.flex = "1";
  slider.style.minWidth = "0";
  const valEl = document.createElement("span");
  valEl.className = "db-sel-val";
  const fmtFn = fmt || ((v) => String(v));
  function paint() {
    const v = Number(getVal());
    // A custom control must never invent a numeric value while ComfyUI is
    // still creating or restoring its backing widget. Show an unavailable
    // state until the caller can supply the real value instead.
    if (!Number.isFinite(v)) {
      slider.disabled = true;
      valEl.textContent = "—";
      return;
    }
    slider.disabled = false;
    slider.value = String(v);
    valEl.textContent = fmtFn(v);
  }
  slider.addEventListener("input", () => {
    const v = Number(slider.value);
    setVal(v);
    valEl.textContent = fmtFn(v);
  });
  row.append(lbl, slider, valEl);
  paint();
  return { row, paint };
}

// ── Full-size image lightbox ─────────────────────────────────────────────────
// Double-click any in-node image thumbnail to see it at full size, matching the
// gesture ComfyUI's own Preview Image node uses. Lifted out of the Sampler,
// where it was written inline, so Save Image & Prompt's saved image and any
// thumbnail behave identically instead of each growing their own. Click
// anywhere or press Escape to dismiss.
// Open the ImageGallery-ED carousel when that extension is installed, else fall
// back to the built-in lightbox. The carousel is the viewer Michael already uses
// on ComfyUI's Preview Image node; it reads `node.imgs`, and normally fires from
// a canvas mouse-down that requires ComfyUI's own ImagePreviewWidget to be under
// the cursor (see ed_imageGallery.js handleMouseDown). Nodes here suppress that
// widget so the image renders inside their own panel, so the entry point is
// called directly instead — `imgs` is populated just long enough for the
// carousel to read it.
export function openImageViewer(node, images, index = 0) {
  const carousel = window.app?.ui?.carousel;
  const list = (images || []).filter(Boolean);
  if (carousel?.show && node && list.length) {
    // `imgs` is set only for the instant the carousel needs it, then put back.
    // Leaving it set makes ComfyUI attach its own preview widget and draw the
    // images again underneath the node, outside the node's own panel. The
    // carousel clones what it needs on show(), so restoring immediately is safe.
    const previous = node.imgs;
    try {
      node.imgs = list;
      carousel.show(node, Math.max(0, Math.min(index, list.length - 1)));
      return true;
    } catch (error) {
      console.error("[DirtyBirds] Image carousel failed, using lightbox:", error);
    } finally {
      node.imgs = previous;
    }
  }
  return !!openImageLightbox(list[index]?.src || list[0]?.src);
}

export function openImageLightbox(src) {
  if (!src) return null;
  document.querySelector(".db-lightbox")?.remove();

  const overlay = document.createElement("div");
  overlay.className = "db-lightbox";
  const full = document.createElement("img");
  full.className = "db-lightbox-img";
  full.src = src;
  overlay.appendChild(full);

  const close = () => {
    overlay.remove();
    document.removeEventListener("keydown", onKey);
  };
  function onKey(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  }
  overlay.addEventListener("click", close);
  document.addEventListener("keydown", onKey);
  document.body.appendChild(overlay);
  return { overlay, close };
}

// ── Scrollable name-list flyout (no previews) ─────────────────────────────────
export function showListFlyout(title, names, current, displayFn, onPick) {
  document.querySelector(".db-flyout-overlay")?.remove();
  document.querySelector(".db-flyout")?.remove();

  const overlay = document.createElement("div");
  overlay.className = "db-flyout-overlay";
  const panel = document.createElement("div");
  panel.className = "db-flyout";
  panel.style.width = "min(320px, 90vw)";
  panel.style.left = Math.max(20, (window.innerWidth - 320) / 2) + "px";
  panel.style.top = Math.max(40, window.innerHeight / 2 - 220) + "px";

  const header = document.createElement("div");
  header.className = "db-flyout-header";
  const titleEl = document.createElement("span");
  titleEl.className = "db-flyout-title";
  titleEl.textContent = title;
  const closeBtn = document.createElement("button");
  closeBtn.className = "db-flyout-close";
  closeBtn.textContent = "✕";
  header.append(titleEl, closeBtn);
  panel.appendChild(header);

  const list = document.createElement("div");
  list.className = "db-flyout-list";
  list.style.cssText = "max-height:60vh;overflow:auto;";
  panel.appendChild(list);

  if (!names.length) {
    const empty = document.createElement("div");
    empty.style.cssText = "padding:14px;color:#888;font-size:12px;";
    empty.textContent = "Nothing found";
    list.appendChild(empty);
  }
  names.forEach((name) => {
    const row = document.createElement("div");
    row.className = "db-res-opt" + (name === current ? " db-selected" : "");
    const label = document.createElement("span");
    label.className = "db-res-opt-label";
    label.textContent = displayFn ? displayFn(name) : name;
    label.title = name;
    row.appendChild(label);
    row.addEventListener("click", () => {
      close();
      onPick(name);
    });
    list.appendChild(row);
  });

  function close() {
    overlay.remove();
    panel.remove();
  }
  closeBtn.addEventListener("click", close);
  overlay.addEventListener("click", close);
  document.body.append(overlay, panel);
}

// ── Flyout-backed combo button (TAG + value + caret). Returns { row, refresh }.
// opts: { getLabel, getValues, getCurrent, onPick, displayFn }.
export function makeFlyoutBtn(node, tag, opts) {
  const row = document.createElement("div");
  row.className = "db-sel-row";
  row.style.cursor = "pointer";
  const tagEl = document.createElement("span");
  tagEl.className = "db-model-tag";
  tagEl.textContent = tag;
  const nameEl = document.createElement("span");
  nameEl.className = "db-sel-name";
  nameEl.style.flex = "1";
  const caret = document.createElement("span");
  caret.className = "db-model-caret";
  caret.textContent = "▾";
  row.append(tagEl, nameEl, caret);
  function refresh() {
    const label = opts.getLabel ? opts.getLabel() : (opts.getCurrent?.() ?? "");
    nameEl.textContent = label || "(none)";
    row.title = (opts.getCurrent?.() ?? "") + "";
  }
  row.addEventListener("click", () => {
    showListFlyout(
      tag,
      opts.getValues ? opts.getValues() : [],
      opts.getCurrent?.(),
      opts.displayFn,
      (v) => {
        opts.onPick?.(v);
        refresh();
        node.setDirtyCanvas?.(true);
      },
    );
  });
  refresh();
  return { row, refresh };
}

// ── Keep DOM-widget elements synced to the node's inner width ──────────────────
export function bindWidthSync(node, els, minW) {
  if (minW) node.size[0] = Math.max(node.size[0] || 0, minW);
  function applyWidths() {
    const w = nodeInnerW(node);
    (els || []).forEach((el) => {
      if (el?.style) el.style.width = w + "px";
    });
    node.widgets?.forEach((ww) => {
      if (ww.element?.classList?.contains("db-section-label"))
        ww.element.style.width = w + "px";
    });
  }
  requestAnimationFrame(() => requestAnimationFrame(applyWidths));
  const origResize = node.onResize;
  node.onResize = function (size) {
    origResize?.call(this, size);
    applyWidths();
  };
  applyControlSurface(node, { minWidth: minW });
}

// ── Shared control constructors ──────────────────────────────────────────────
// Node modules own behavior and content; these factories own element type,
// common class names and event wiring so controls cannot visually drift.
export function makeButton(
  text = "",
  onClick = null,
  className = "db-lib-btn",
) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.textContent = text;
  if (onClick) button.addEventListener("click", onClick);
  return button;
}

export function makeTextarea(
  value = "",
  placeholder = "",
  className = "comfy-multiline-input",
) {
  const textarea = document.createElement("textarea");
  textarea.className = className;
  textarea.value = value;
  textarea.placeholder = placeholder;
  textarea.spellcheck = false;
  return textarea;
}

export function makeInput(
  type = "text",
  value = "",
  className = "db-text-input",
) {
  const input = document.createElement("input");
  input.type = type;
  input.className = className;
  if (value !== undefined && value !== null) input.value = value;
  return input;
}

export function makeSelect(className = "db-select") {
  const select = document.createElement("select");
  select.className = className;
  return select;
}

export function makeSegment() {
  const segment = document.createElement("div");
  segment.className = "db-seg";
  return segment;
}

export function makeTwoColumn(className = "db-two-column") {
  const columns = document.createElement("div");
  columns.className = className;
  return columns;
}

// Mark every custom DOM widget as a DirtyBirds control surface so the shared
// stylesheet applies (.db-control-surface carries ~40 rules in css/style.css —
// fonts, control heights, colours), and hold every node to one common minimum
// width. Safe to call more than once.
//
// This deliberately does NOT measure content and resize the node. Panel heights
// come from hand-maintained constants (PANEL_BASE_HEIGHT in jsdirtybirds.js,
// DB_PANEL_MIN_H in jsdirtybirds_prompt.js, and the per-widget heights passed to
// addDOMWidget) specifically to avoid a measure -> resize -> re-measure loop:
// resizing a node resizes its DOM widget elements, a ResizeObserver on those
// elements re-triggers the measurement, and it resizes again. That loop pegged
// the canvas and left the Fixer's preview clipped outside the node body.
// Adding a row means bumping the constant. Do not reintroduce measurement here.
export function applyControlSurface(node, { minWidth = 0 } = {}) {
  if (!node) return;
  const floor = Math.max(0, minWidth || 0);
  if (node._dbControlSurface) {
    node._dbControlSurface.minWidth = Math.max(
      node._dbControlSurface.minWidth || 0,
      floor,
    );
    return;
  }
  const surface = (node._dbControlSurface = { minWidth: floor });
  (node.widgets || []).forEach((widget) =>
    widget.element?.classList?.add("db-control-surface"),
  );
  const originalResize = node.onResize;
  node.onResize = function (size) {
    size[0] = Math.max(surface.minWidth, size[0]);
    originalResize?.call(this, size);
  };
  // One-shot width floor. No observer, so this cannot re-enter.
  if ((Number(node.size?.[0]) || 0) < surface.minWidth)
    node.setSize?.([surface.minWidth, Number(node.size?.[1]) || 0]);
}

// ── Safely resize a DOM widget ────────────────────────────────────────────────
export function setWidgetHeight(widget, height) {
  if (!widget) return;
  widget.computedHeight = Math.max(0, height || 0);
}

// ── Before/After compare view ────────────────────────────────────────────────
// Shared draggable before/after preview. Node modules supply images and captions.
export function makeImageWipe(originalSrc, savedSrc, clickToCompare = false) {
  const el = document.createElement("div");
  el.className = "db-image-wipe";
  const original = document.createElement("img");
  if (originalSrc) original.src = originalSrc;
  original.alt = "Original before Finish";
  const saved = document.createElement("img");
  if (savedSrc) saved.src = savedSrc;
  saved.alt = "After Finish";
  const divider = document.createElement("div");
  divider.className = "db-image-wipe-divider";
  const labels = document.createElement("div");
  labels.className = "db-image-wipe-labels";
  const left = document.createElement("span");
  left.textContent = "Before";
  const right = document.createElement("span");
  right.textContent = "After";
  labels.append(left, right);
  const slider = clickToCompare ? null : makeInput();
  const toggle = clickToCompare ? makeButton("", null, "db-image-wipe-toggle") : null;
  const control = slider ?? toggle;
  let showAfter = true;
  if (slider) {
    slider.type = "range";
    slider.min = "0";
    slider.max = "100";
    slider.value = "50";
    slider.className = "db-image-wipe-slider";
    slider.setAttribute("aria-label", "Before and after image comparison");
  } else {
    divider.style.display = "none";
    toggle.setAttribute("aria-label", "Show After");
  }
  let zoom = 1, panX = 0, panY = 0, drag = null;
  const dimensions = () => {
    const rect = el.getBoundingClientRect();
    return { rect, width: el.clientWidth || rect.width, height: el.clientHeight || rect.height };
  };
  const paint = () => {
    if (slider) {
      const value = Math.max(0, Math.min(100, Number(slider.value) || 0));
      const width = zoom === 1 ? 1 : dimensions().width;
      const boundary = zoom === 1 ? value : Math.max(0, Math.min(100,
        (width * value / 100 - panX) / (width * zoom) * 100));
      saved.style.clipPath = `inset(0 0 0 ${boundary}%)`;
      divider.style.left = `${value}%`;
      slider.setAttribute("aria-valuetext", `${value}% original`);
    } else {
      original.style.visibility = showAfter ? "hidden" : "visible";
      saved.style.visibility = showAfter ? "visible" : "hidden";
      left.style.visibility = showAfter ? "hidden" : "visible";
      right.style.visibility = showAfter ? "visible" : "hidden";
      toggle.setAttribute("aria-pressed", String(showAfter));
    }
    for (const image of [original, saved]) {
      image.style.transformOrigin = "0 0";
      image.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
    }
  };
  const resetView = () => { zoom = 1; panX = panY = 0; paint(); };
  el.addEventListener("wheel", (event) => {
    if (!saved.src) return;
    event.preventDefault();
    event.stopPropagation();
    const { rect, width, height } = dimensions();
    if (!width || !height || !rect.width || !rect.height) return;
    const x = (event.clientX - rect.left) * width / rect.width;
    const y = (event.clientY - rect.top) * height / rect.height;
    const next = Math.max(1, Math.min(16, zoom * Math.exp(-event.deltaY * 0.002)));
    panX = Math.max(width * (1 - next), Math.min(0, x - (x - panX) * next / zoom));
    panY = Math.max(height * (1 - next), Math.min(0, y - (y - panY) * next / zoom));
    zoom = next;
    paint();
  }, { passive: false });
  el.addEventListener("pointerdown", (event) => {
    if (zoom === 1 || !(event.shiftKey || event.button === 1)) return;
    event.preventDefault();
    event.stopPropagation();
    drag = { x: event.clientX, y: event.clientY, panX, panY };
    el.setPointerCapture?.(event.pointerId);
  }, true);
  el.addEventListener("pointermove", (event) => {
    if (!drag) return;
    event.preventDefault();
    event.stopPropagation();
    const { rect, width, height } = dimensions();
    panX = Math.max(width * (1 - zoom), Math.min(0, drag.panX + (event.clientX - drag.x) * width / rect.width));
    panY = Math.max(height * (1 - zoom), Math.min(0, drag.panY + (event.clientY - drag.y) * height / rect.height));
    paint();
  }, true);
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
    el.addEventListener(type, () => { drag = null; }, true);
  }
  control.addEventListener("keydown", (event) => {
    if (event.key === "0") { event.preventDefault(); resetView(); }
  });
  if (slider) slider.addEventListener("input", paint);
  for (const event of ["pointerdown", "pointermove", "pointerup", "keydown"]) {
    control.addEventListener(event, (e) => e.stopPropagation());
  }
  const resetPair = () => {
    showAfter = true;
    if (slider) slider.value = "50";
    resetView();
  };
  toggle?.addEventListener("click", (event) => {
    if (event.shiftKey || event.detail > 1) return;
    showAfter = !showAfter;
    paint();
  });
  el.append(original, saved, divider, labels, control);
  paint();
  return {
    el, saved, original, slider, resetView, control, resetPair,
    showingBefore: () => clickToCompare && !showAfter,
  };
}

export function makeCompareView(height = 190, clickToCompare = false) {
  const wipe = makeImageWipe("", "", clickToCompare);
  const { el, original: before, saved: after, control } = wipe;
  el.className += " db-compare";
  const compareHint = clickToCompare ? "Click to switch between Before and After." : "Drag to compare.";
  el.title = compareHint;
  el.style.height = `${height}px`;
  const caption = document.createElement("div");
  caption.className = "db-compare-caption";
  const navigation = document.createElement("div");
  navigation.className = "db-compare-navigation";
  navigation.style.display = "none";
  const previous = makeButton();
  previous.textContent = "Previous";
  const position = document.createElement("span");
  position.setAttribute("aria-live", "polite");
  const next = makeButton();
  next.textContent = "Next";
  navigation.append(previous, position, next);
  el.append(navigation, caption);
  let beforeBatch = [], afterBatch = [], batchCaption = "", index = 0;
  let openFullSize = null;
  let openedBySecondClick = false;
  let clickedBefore;
  const openSelectedImage = (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (afterBatch.length) openFullSize?.(index, clickedBefore ?? wipe.showingBefore());
    clickedBefore = undefined;
  };
  // The overlay owns both comparison clicks and the full-size shortcut.
  control.addEventListener("click", (event) => {
    event.stopPropagation();
    if (clickToCompare && event.detail === 1 && !event.shiftKey) {
      // The first click already flipped the preview. Open what it showed
      // before the user began the double-click.
      clickedBefore = !wipe.showingBefore();
    }
    openedBySecondClick = event.detail === 2;
    if (openedBySecondClick) openSelectedImage(event);
  });
  control.addEventListener("dblclick", (event) => {
    if (!openedBySecondClick) openSelectedImage(event);
    else {
      event.preventDefault();
      event.stopPropagation();
    }
    openedBySecondClick = false;
  });
  el.addEventListener("dblclick", openSelectedImage);
  const paintBatch = () => {
    clickedBefore = undefined;
    const beforeSrc = beforeBatch.length === 1 ? beforeBatch[0] : beforeBatch[index];
    view.setPair(beforeSrc || "", afterBatch[index] || "");
    view.setCaption(afterBatch.length ? batchCaption : "Run to preview");
    position.textContent = `${index + 1} / ${afterBatch.length}`;
    previous.disabled = index === 0;
    next.disabled = index >= afterBatch.length - 1;
    navigation.style.display = afterBatch.length > 1 ? "flex" : "none";
  };
  previous.addEventListener("click", () => { if (index > 0) { index--; paintBatch(); } });
  next.addEventListener("click", () => { if (index < afterBatch.length - 1) { index++; paintBatch(); } });
  for (const event of ["pointerdown", "pointermove", "pointerup", "click", "dblclick", "keydown"]) {
    navigation.addEventListener(event, (e) => e.stopPropagation());
  }
  const view = {
    el,
    setPair(beforeSrc, afterSrc) {
      const hasPair = Boolean(beforeSrc && afterSrc);
      for (const [img, src] of [[before, beforeSrc], [after, afterSrc]]) {
        if (src) img.src = src;
        else img.removeAttribute("src");
        img.style.display = hasPair ? "block" : "none";
      }
      control.disabled = !hasPair;
      el.classList.toggle("db-image-wipe-empty", !hasPair);
      wipe.resetPair();
    },
    setCaption(text) {
      caption.textContent = text || "";
    },
    setBatch(befores = [], afters = [], text = "", onOpen = null) {
      beforeBatch = [...befores];
      afterBatch = [...afters];
      batchCaption = text;
      openFullSize = onOpen;
      openedBySecondClick = false;
      el.title = compareHint + " Scroll to zoom; Shift-drag or middle-drag to pan; press 0 to reset. Double-click opens the finished image.";
      index = 0;
      paintBatch();
    },
  };
  return view;
}

// Keys in the node's `ui` payload. Mirrors nodes/_compare.py — change both.
export const COMPARE_KEYS = {
  before: "db_compare_before",
  after: "db_compare_after",
  caption: "db_compare_caption",
};

// Content heights, constants for the reason given on applyControlSurface. They
// are reserved through reserveHeight(), so they stay honest content numbers.
const COMPARE_HEADER_H = SECTION_LABEL_H;
const COMPARE_IMG_H = 190;
const COMPARE_WIDGET_H = 198;
const COMPARE_GRID_H = 162;

// Add the Preview section (header + compare + batch strip) to a node, wire it
// to the shared payload, and return the elements so the caller can width-sync
// them. Collapsed until a run produces something, so an idle node shows no
// empty black box.
//
// Call once from onNodeCreated; pair it with installCompareExecuted below.
export function installComparePreview(node, prefix, host = null, height = COMPARE_IMG_H, clickToCompare = false) {
  if (host) {
    const header = makeSectionLabel("Preview");
    const compare = makeCompareView(height, clickToCompare);
    host.append(header, compare.el);
    node._dbComparePreview = (before = [], after = [], caption = "", fullSize = [], fullBefore = []) => {
      compare.setBatch(before.map(viewURL), after.map(viewURL), caption, (index, showBefore) => {
        const beforeIndex = before.length === 1 ? 0 : index;
        const image = showBefore ? fullBefore[beforeIndex] ?? before[beforeIndex] : fullSize[index];
        openDefaultImage(image);
      });
      node.setDirtyCanvas?.(true, true);
    };
    node._dbComparePreview();
    return [header, compare.el];
  }
  const header = addTitle(
    node,
    `${prefix}_preview_h`,
    "Preview",
    COMPARE_HEADER_H,
  );

  const compare = makeCompareView(COMPARE_IMG_H);
  node.addDOMWidget(`${prefix}_compare`, "customhtml", compare.el, {
    serialize: false,
    height: reserveHeight(COMPARE_WIDGET_H),
    getMinHeight: () => reserveHeight(COMPARE_WIDGET_H),
  });

  // A batch has no single before/after to flip between, so it shows them all.
  const thumbs = makeThumbGrid();
  node.addDOMWidget(`${prefix}_thumbs`, "customhtml", thumbs.el, {
    serialize: false,
    height: reserveHeight(COMPARE_GRID_H),
    getMinHeight: () => reserveHeight(COMPARE_GRID_H),
  });

  const named = (name) => node.widgets?.find((widget) => widget.name === name);
  // "none" | "compare" | "grid"
  const show = (which) => {
    setDOMWidgetShown(node, named(`${prefix}_preview_h`), which !== "none");
    setDOMWidgetShown(node, named(`${prefix}_compare`), which === "compare");
    setDOMWidgetShown(node, named(`${prefix}_thumbs`), which === "grid");
    node.setDirtyCanvas?.(true, true);
  };

  node._dbComparePreview = (before, after, caption) => {
    const befores = before || [];
    const afters = after || [];
    if (afters.length === 1 && befores.length >= 1) {
      compare.setPair(viewURL(befores[0]), viewURL(afters[0]));
      compare.setCaption(caption || "");
      show("compare");
    } else if (afters.length > 1) {
      thumbs.render(
        afters.map((image) => viewURL(image)),
        afters.map((_, index) => `#${index + 1}`),
      );
      show("grid");
    } else {
      show("none");
    }
  };

  show("none");
  return [header, compare.el, thumbs.el];
}

// Route the node's execution result into the compare view. Call once from
// beforeRegisterNodeDef, outside onNodeCreated.
export function installCompareExecuted(nodeType) {
  const original = nodeType.prototype.onExecuted;
  nodeType.prototype.onExecuted = function (message) {
    original?.apply(this, arguments);
    this._dbComparePreview?.(
      message?.[COMPARE_KEYS.before],
      message?.[COMPARE_KEYS.after],
      message?.[COMPARE_KEYS.caption]?.[0],
      message?.db_compare_full,
      message?.db_compare_full_before,
      message?.db_compare_stages?.[0],
    );
  };
}

// A read-only thumbnail strip, for when a batch makes one compare meaningless.
// Returns { el, render }.
export function makeThumbGrid() {
  const el = document.createElement("div");
  el.className = "db-thumb-grid";
  return {
    el,
    render(sources, labels, onLoad) {
      el.replaceChildren();
      (sources || []).forEach((src, index) => {
        const card = document.createElement("div");
        card.className = "db-thumb-card";
        const img = document.createElement("img");
        // Off-screen cards in a long strip cost nothing until scrolled to, and
        // decoding off the main thread keeps the canvas interactive while a
        // batch's worth of thumbnails arrives at once.
        img.loading = "lazy";
        img.decoding = "async";
        img.src = src;
        img.className = "db-thumb-img";
        if (onLoad) img.addEventListener("load", onLoad, { once: true });
        card.append(img);
        const text = labels?.[index];
        if (text) {
          const badge = document.createElement("div");
          badge.className = "db-thumb-label";
          badge.textContent = text;
          card.append(badge);
        }
        el.append(card);
      });
    },
  };
}

// ── Shared image-picker modal ────────────────────────────────────────────────
// The one full-screen picker used by every DirtyBirds in-node pick handshake
// (Sampler, Fixer "All (Compare)", …). A node that is executing can't grow its
// inline DOM widgets, so the pick UI must live in an overlay on <body> — an
// inline grid gets clipped mid-run. This is a pure view: the caller owns the
// selection Set and the websocket reply; this builds/repaints the modal and
// reports clicks. Each card's badge is `img.label` when present (e.g. the
// Fixer's method name) else `#index`.
//
// Returns { overlay, cards, close, setStatus, setCountdown, repaint }.
export function openPickerModal({
  images = [],
  selection,
  title = "Pick images",
  viewURL,
  sendLabel = "Keep selected",
  cancelLabel = "Cancel",
  onToggle,
  onSend,
  onCancel,
}) {
  const sel = selection || new Set();
  const url =
    viewURL ||
    ((img) =>
      `/view?filename=${encodeURIComponent(img.filename || "")}` +
      `&subfolder=${encodeURIComponent(img.subfolder || "")}&type=${encodeURIComponent(img.type || "temp")}`);
  let relayout = () => {};

  // relayout() forces a synchronous layout (getBoundingClientRect) and then
  // writes the grid template. Calling it straight from each image's load
  // handler meant one read/write thrash per image on a full-screen grid --
  // every arrival re-laid out every card already in it. Coalesce a burst of
  // loads into a single pass on the next frame; the geometry only depends on
  // the image count and the box, so running it once is running it enough.
  let relayoutPending = false;
  const scheduleRelayout = () => {
    if (relayoutPending) return;
    relayoutPending = true;
    requestAnimationFrame(() => {
      relayoutPending = false;
      relayout();
    });
  };

  const overlay = document.createElement("div");
  overlay.className = "db-flyout-overlay db-sampler-picker-overlay";
  const panel = document.createElement("div");
  panel.className = "db-lora-flyout db-sampler-picker-panel";

  const header = document.createElement("div");
  header.className = "db-flyout-header";
  const titleEl = document.createElement("span");
  titleEl.className = "db-flyout-title";
  titleEl.textContent = title;
  const countdown = document.createElement("span");
  countdown.className = "db-flyout-title";
  countdown.style.opacity = "0.6";
  header.append(titleEl, countdown);
  panel.appendChild(header);

  const grid = document.createElement("div");
  grid.className = "db-lp-grid";
  const cards = [];
  const imageEls = [];
  images.forEach((img, i) => {
    const card = document.createElement("div");
    card.className = "db-lp-card";
    card.style.cursor = "pointer";
    if (sel.has(i)) card.classList.add("db-lp-selected");
    const wrap = document.createElement("div");
    wrap.className = "db-lp-img-wrap";
    const thumb = document.createElement("img");
    thumb.className = "db-lp-thumb";
    thumb.decoding = "async";
    const reveal = () => {
      thumb.classList.add("db-lp-thumb-loaded");
      scheduleRelayout();
    };
    thumb.addEventListener("load", reveal);
    thumb.addEventListener("error", () => {
      reveal();
      thumb.style.opacity = "1";
    });
    thumb.src = url(img);
    if (thumb.complete && thumb.naturalWidth > 0) reveal();
    const badge = document.createElement("div");
    badge.className = "db-lp-cat-badge";
    badge.textContent = img.label || "#" + i;
    wrap.append(thumb, badge);
    card.appendChild(wrap);
    card.addEventListener("click", () => {
      if (sel.has(i)) {
        sel.delete(i);
        card.classList.remove("db-lp-selected");
      } else {
        sel.add(i);
        card.classList.add("db-lp-selected");
      }
      onToggle?.(i);
      updateStatus();
    });
    grid.appendChild(card);
    cards.push(card);
    imageEls.push(thumb);
  });
  panel.appendChild(grid);

  const footer = document.createElement("div");
  footer.className = "db-lp-pills";
  footer.style.cssText += "justify-content:space-between;align-items:center;";
  const statusEl = document.createElement("span");
  statusEl.style.cssText = "font-size:11px;color:#888;";
  const btns = document.createElement("div");
  btns.style.cssText = "display:flex;gap:8px;";
  const cancelBtn = makeButton(
    cancelLabel,
    () => onCancel?.(),
    "db-lora-add-open-btn",
  );
  cancelBtn.style.cssText = "width:auto;padding:6px 14px;";
  const sendBtn = makeButton(
    sendLabel,
    () => onSend?.(),
    "db-lora-add-open-btn",
  );
  sendBtn.style.cssText = "width:auto;padding:6px 16px;";
  btns.append(cancelBtn, sendBtn);
  footer.append(statusEl, btns);
  panel.appendChild(footer);

  overlay.appendChild(panel);
  document.body.appendChild(overlay);

  const imageSize = () => {
    const first = images[0] || {};
    const natural = imageEls.find((img) => img.naturalWidth > 0);
    return {
      width: Number(first.width || natural?.naturalWidth || 1),
      height: Number(first.height || natural?.naturalHeight || 1),
    };
  };
  relayout = () => {
    const box = grid.getBoundingClientRect();
    if (!box.width || !box.height || !images.length) return;
    const { width: imgW, height: imgH } = imageSize();
    let bestPerRow = 1,
      bestScale = 0;
    for (let perRow = 1; perRow <= images.length; perRow++) {
      const rows = Math.ceil(images.length / perRow);
      const scale = Math.min(
        box.width / (imgW * perRow),
        box.height / (imgH * rows),
      );
      if (scale > bestScale) {
        bestScale = scale;
        bestPerRow = perRow;
      }
    }
    const rows = Math.ceil(images.length / bestPerRow);
    grid.style.gridTemplateColumns = `repeat(${bestPerRow}, minmax(0, 1fr))`;
    grid.style.gridTemplateRows = `repeat(${rows}, minmax(0, 1fr))`;
  };

  const updateStatus = () => {
    statusEl.textContent = sel.size
      ? `${sel.size} selected · Enter to keep`
      : "Click images to keep · Esc cancels · Ctrl+A all";
  };
  const repaint = () =>
    cards.forEach((c, i) => c.classList.toggle("db-lp-selected", sel.has(i)));

  const keydown = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onCancel?.();
    } else if (e.key === "Enter") {
      e.preventDefault();
      onSend?.();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
      e.preventDefault();
      const selectAll = sel.size < cards.length;
      cards.forEach((_, i) => {
        if (selectAll) sel.add(i);
        else sel.delete(i);
      });
      cards.forEach((_, i) => onToggle?.(i));
      repaint();
      updateStatus();
    }
  };

  const close = () => {
    overlay.remove();
    window.removeEventListener("resize", scheduleRelayout);
    document.removeEventListener("keydown", keydown);
  };

  updateStatus();
  requestAnimationFrame(relayout);
  window.addEventListener("resize", scheduleRelayout);
  document.addEventListener("keydown", keydown);

  return {
    overlay,
    cards,
    close,
    repaint,
    relayout,
    setStatus: (t) => {
      statusEl.textContent = t;
    },
    setCountdown: (t) => {
      countdown.textContent = t;
    },
  };
}
