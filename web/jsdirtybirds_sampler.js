/**
 * DirtyBirds Playhouse — Sampler node UI.
 *
 * Styled to match the Loader: titled sections, flyout pickers, sliders.
 *   • The Method — Sampler | Scheduler (two columns w/ splitter), noise slider
 *     (CPU / CPU+GPU / GPU), steps, cfg.
 *   • Live sampling preview uses a fixed DOM panel; selection uses a popup.
 *   • Output — image-picking and cycler text-overlay behavior.
 */

import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";
import {
  DB_COLOR,
  DB_BGCOLOR,
  ensureStylesheet,
  hideWidget as hideWidgetShared,
  makeSectionLabel,
  nodeInnerW,
  makeButton,
  makeSegment,
  makeTwoColumn,
  reserveHeight,
  makeFlyoutBtn as makeSharedFlyoutBtn,
  makeSlider as makeSharedSlider,
  openPickerModal,
  makeLivePreview,
} from "./db_shared.js";

ensureStylesheet();

api.addEventListener("dirtybirds-sampler-preview", ({ detail }) => {
  if (!detail?.image) return;
  const node = app.graph?.getNodeById(detail.node_id);
  if ((node?.comfyClass || node?.type) !== "DirtyBirdsSampler") return;
  node._dbLivePreview?.update(detail.image);
});

const NOISE_MODES = ["cpu", "both", "gpu"];
const NOISE_LABELS = { cpu: "CPU", both: "Both", gpu: "GPU" };

// Persist the previous mode so turning overlay off also works after reload.
function syncOverlayDownstream(graph) {
  const nodes = graph?._nodes || [];
  const byId = new Map(nodes.map(n => [String(n.id), n]));
  const muted = new Set();
  for (const sampler of nodes) {
    if ((sampler.comfyClass || sampler.type) !== "DirtyBirdsSampler") continue;
    if (!sampler.widgets?.find(w => w.name === "overlay_enabled")?.value) continue;
    const pending = [sampler];
    const seen = new Set([String(sampler.id)]);
    while (pending.length) {
      const current = pending.pop();
      for (const output of current.outputs || []) {
        for (const id of output.links || []) {
          const link = graph.links?.[id];
          const target = byId.get(String(link?.target_id ?? link?.[3]));
          if (!target || seen.has(String(target.id))) continue;
          seen.add(String(target.id));
          pending.push(target);
          if (["DirtyBirdsFinish", "DirtyBirdsSavePrompt", "SaveImage"].includes(
            target.comfyClass || target.type)) muted.add(target);
        }
      }
    }
  }
  let changed = false;
  for (const target of nodes) {
    const properties = target.properties || {};
    if (muted.has(target)) {
      if (!Object.hasOwn(properties, "db_overlay_previous_mode")) {
        target.properties = properties;
        properties.db_overlay_previous_mode = target.mode ?? 0;
      }
      if (target.mode !== 2) { target.mode = 2; changed = true; }
    } else if (Object.hasOwn(properties, "db_overlay_previous_mode")) {
      target.mode = properties.db_overlay_previous_mode;
      delete properties.db_overlay_previous_mode;
      changed = true;
    }
  }
  if (changed) graph?.setDirtyCanvas?.(true, true);
}

// ── Interactive image picker ────────────────────────────────────────────────
// After sampling, the Python node blocks and pushes the batch into a modal
// picker. Keeping selection outside the node avoids mixing ComfyUI's canvas
// preview widget with absolutely positioned DOM widgets.
const PICK_EVENT = "dirtybirds-sampler-pick";
const PICK_ROUTE = "/dirtybirds/sampler-pick";

let _pick = null; // { token, node }
let _fs = null; // full-screen popup refs, when open

function _viewURL(img) {
  const p = new URLSearchParams({
    filename: img.filename || "",
    subfolder: img.subfolder || "",
    type: img.type || "temp",
  });
  const path = "/view?" + p.toString();
  return api.apiURL ? api.apiURL(path) : path;
}

async function postPick(token, selection) {
  const response = await api.fetchApi(PICK_ROUTE, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, selection }),
  });
  if (!response?.ok)
    throw new Error(
      `Picker reply failed (${response?.status ?? "no response"})`,
    );
  const result = await response.json();
  if (!result?.ok)
    throw new Error("Picker reply was not accepted by the active sampler");
}

// Picker messages belong to the visible popup.
function pickStatus(text) {
  _fs?.setStatus?.(text);
}

// A skipped image must still make this run's prompt available for manual save.
// Follow pipe wires only; unrelated Archives must never receive another run.
function revealSkippedPrompt(pick) {
  if (!Array.isArray(pick?.prompts)) return;
  const graph = pick.node?.graph || app.graph;
  const pending = [pick.node];
  const seen = new Set();
  while (pending.length) {
    const node = pending.pop();
    if (!node || seen.has(node)) continue;
    seen.add(node);
    if ((node.comfyClass || node.type) === "DirtyBirdsSavePrompt") {
      [node._dbSavePositive, node._dbSaveNegative] = pick.prompts;
      node._dbSaveSettings = "";
      node._dbSavePaint?.();
      node._dbSaveReveal?.();
      node.setDirtyCanvas?.(true, true);
    }
    for (const output of node.outputs || []) {
      if (!String(output.type || "").split(",").some(
        type => ["PIPE_LINE", "DIRTYBIRDS_PIPE"].includes(type))) continue;
      for (const id of output.links || []) {
        const link = graph?.links?.[id];
        const target = graph?.getNodeById?.(link?.target_id ?? link?.[3]);
        if (target) pending.push(target);
      }
    }
  }
}

async function finishPick(selection, { forceCloseOnError = false } = {}) {
  if (!_pick) return;
  const pick = _pick;
  const { token, node } = _pick;
  try {
    await postPick(token, selection);
    if (!selection.length) revealSkippedPrompt(pick);
  } catch (err) {
    console.error("[DirtyBirds] Sampler pick reply failed:", err);
    if (!forceCloseOnError) {
      // Say what actually went wrong. "Send failed — retry." hid the useful
      // half: a stale token (a second browser tab answered first, or the run
      // already timed out) needs a different response from a dead connection.
      pickStatus(`Send failed: ${err?.message || err} · Esc to abandon`);
      return;
    }
    // A cancel that cannot reach the server still has to let go of the UI --
    // the alternative is a modal with no working exit. The sampler is still
    // blocked; it continues without images when the pick timeout expires.
    console.warn(
      "[DirtyBirds] Cancel could not reach the sampler; closing the picker. " +
        "The prompt continues without images when its Pick Timeout expires.",
    );
  }
  closeFullScreen();
  node?._dbEndPick?.();
  _pick = null;
}
function sendPick() {
  if (!_pick?.node) return;
  const selection = [...(_pick.node._dbSel || [])].sort((a, b) => a - b);
  pickStatus(selection.length ? `Sending ${selection.length}…` : "Sending prompt only…");
  finishPick(selection);
}
function cancelPick() {
  if (!_pick) return;
  pickStatus("Skipping images…");
  finishPick([], { forceCloseOnError: true });
}

// ── Image picker popup ──────────────────────────────────────────────────────
// Built on the shared modal; it owns selection controls and status.
function closeFullScreen() {
  _fs?.close();
  _fs = null;
}
function openPickerPopup() {
  if (!_pick?.node) return;
  closeFullScreen();
  const node = _pick.node;
  _fs = openPickerModal({
    images: node._dbImages || [],
    selection: node._dbSel,
    title: "🎯 Pick images",
    viewURL: _viewURL,
    sendLabel: "Send selection",
    cancelLabel: "Skip images",
    onSend: sendPick,
    onCancel: cancelPick,
  });
}

api.addEventListener(PICK_EVENT, (e) => {
  const d = e.detail || {};
  if (Array.isArray(d.images)) {
    const node =
      d.node_id != null
        ? app.graph?.getNodeById?.(Number(d.node_id)) ||
          app.graph?.getNodeById?.(d.node_id)
        : null;
    if (!node) {
      // Stay silent. This used to answer "keep every image" on the user's
      // behalf, which is a confirmation gate failing OPEN -- and send_sync
      // broadcasts the pick to EVERY connected client, not just the one
      // driving the run. A second ComfyUI tab, a stale tab, or any tab with a
      // different workflow loaded cannot resolve node_id, so it auto-approved
      // the whole batch milliseconds after the picker opened. _PickState locks
      // the token on the first reply, so the real user's Cancel then landed on
      // a spent token and was rejected: the picker appeared, Cancel did
      // nothing, and every image went downstream anyway.
      //
      // Answering nothing is the safe move and needs no fallback of its own:
      // the sampler stops waiting at its Pick Timeout and treats no reply as
      // an empty selection, which raises InterruptProcessingException and ends
      // the run cleanly. A client that cannot see the node has no business
      // deciding what that node keeps.
      console.debug(
        `[DirtyBirds] Sampler pick for node ${d.node_id} ignored: not in this ` +
          `tab's graph. If this is the tab running the graph, the picker will ` +
          `not open and the run stops at its Pick Timeout.`,
      );
      return;
    }
    _pick = { token: d.token, node, prompts: d.db_prompts_md };
    node?._dbStartPick?.(d.token, d.images);
    return;
  }
  if (!_pick || d.token !== _pick.token) return;
  if (d.timeout) {
    closeFullScreen();
    _pick.node?._dbEndPick?.();
    _pick = null;
    return;
  }
  if (typeof d.tick === "number") {
    const m = Math.floor(d.tick / 60),
      s = d.tick % 60;
    const txt = `${m}:${String(s).padStart(2, "0")}`;
    _fs?.setCountdown(txt);
  }
});

app.registerExtension({
  setup() {
    const originalGraphToPrompt = app.graphToPrompt;
    app.graphToPrompt = function () {
      syncOverlayDownstream(this.graph);
      return originalGraphToPrompt.apply(this, arguments);
    };
  },
  afterConfigureGraph() {
    syncOverlayDownstream(app.graph);
  },
  name: "DirtyBirds.Sampler",

  beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== "DirtyBirdsSampler") return;

    const onExecuted = nodeType.prototype.onExecuted;
    nodeType.prototype.onExecuted = function (message) {
      onExecuted?.apply(this, arguments);
      this._dbEndPick?.();
      // Retain the last DOM preview without touching native image state.
    };

    // No canvas drawing overrides or native preview-state mutations.

    const onNodeCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      onNodeCreated?.apply(this, arguments);
      const node = this;
      node.color = DB_COLOR;
      node.bgcolor = DB_BGCOLOR;

      const staleWidgets = new Set(["db_dtlabel", "db_dtpanel", "db_save_btn"]);
      if (Array.isArray(node.widgets)) {
        for (let i = node.widgets.length - 1; i >= 0; i--) {
          if (staleWidgets.has(node.widgets[i]?.name)) {
            node.widgets[i]?.element?.remove?.();
            node.widgets.splice(i, 1);
          }
        }
      }

      // ── helpers ───────────────────────────────────────────────────────────
      function hideWidget(name) {
        return hideWidgetShared(node, name);
      }
      const widthEls = [];
      // The title needs its full line box; hidden native widgets—not headings—
      // must cancel LiteGraph's four-pixel widget-row spacing.
      const TITLE_H = 26;
      function addTitle(name, text) {
        const el = makeSectionLabel(text);
        el.style.cssText +=
          "box-sizing:border-box;overflow:hidden;padding:0;margin:0;";
        node.addDOMWidget(name, "customhtml", el, {
          serialize: false,
          height: TITLE_H,
          getMinHeight: () => TITLE_H,
        });
        widthEls.push(el);
      }
      // ── hidden native widgets ─────────────────────────────────────────────
      const samplerWidget = hideWidget("sampler_name");
      const schedulerWidget = hideWidget("scheduler");
      const stepsWidget = hideWidget("steps");
      const cfgWidget = hideWidget("cfg");
      const noiseWidget = hideWidget("noise_mode");
      const batchModeWidget = hideWidget("batch_mode");
      const overlayWidget = hideWidget("overlay_enabled");
      const pickTimeoutWidget = hideWidget("pick_timeout");

      // ── 1. THE METHOD — buttons left | splitter | sliders right ───────────
      addTitle("db_methodlabel", "The Method");

      const samplerBtn = makeSharedFlyoutBtn(node, "SMPL", {
        getLabel: () => samplerWidget?.value ?? "—",
        getValues: () => samplerWidget?.options?.values || [],
        getCurrent: () => samplerWidget?.value,
        onPick: (v) => {
          if (samplerWidget) samplerWidget.value = v;
        },
      });
      const schedulerBtn = makeSharedFlyoutBtn(node, "SCHD", {
        getLabel: () => schedulerWidget?.value ?? "—",
        getValues: () => schedulerWidget?.options?.values || [],
        getCurrent: () => schedulerWidget?.value,
        onPick: (v) => {
          if (schedulerWidget) schedulerWidget.value = v;
        },
      });

      // Noise: 3-segment toggle (CPU / CPU+GPU / GPU) instead of a slider.
      const noise = (() => {
        const row = document.createElement("div");
        row.className = "db-slider-row";
        const seg = makeSegment();
        seg.style.flex = "1";
        const opts = NOISE_MODES.map((mode) => {
          const o = document.createElement("div");
          o.className = "db-seg-opt";
          o.textContent = NOISE_LABELS[mode];
          o.dataset.mode = mode;
          o.addEventListener("click", () => {
            if (noiseWidget) noiseWidget.value = mode;
            paint();
            node.setDirtyCanvas(true);
          });
          seg.appendChild(o);
          return o;
        });
        function paint() {
          const cur = noiseWidget?.value ?? "both";
          opts.forEach((o) =>
            o.classList.toggle("db-seg-active", o.dataset.mode === cur),
          );
        }
        row.append(seg);
        return { row, paint };
      })();
      const steps = makeSharedSlider(
        "Steps",
        1,
        100,
        1,
        () => {
          const value = Number(stepsWidget?.value);
          return Number.isFinite(value) ? Math.round(value) : undefined;
        },
        (v) => {
          if (stepsWidget) stepsWidget.value = Math.round(v);
        },
        (v) => String(Math.round(v)),
      );
      const cfg = makeSharedSlider(
        "CFG",
        0,
        20,
        0.1,
        () => {
          const value = Number(cfgWidget?.value);
          return Number.isFinite(value) ? value : undefined;
        },
        (v) => {
          if (cfgWidget) cfgWidget.value = v;
        },
        (v) => Number(v).toFixed(1),
      );

      // This is deliberately not a generic Talent two-column surface. The
      // Method panel needs its own three tracks (controls | divider | sliders),
      // so shared two-column rules must not collapse it.
      const cols = makeTwoColumn("db-talent-columns db-sampler-method-columns");

      // Left column: sampler controls only. Output behavior lives in its own
      // bottom section so it is not mistaken for part of the sampling method.
      const leftCol = document.createElement("div");
      leftCol.className = "db-talent-loras";
      leftCol.style.cssText =
        "display:flex;flex-direction:column;gap:6px;min-width:0;";
      const batchBtn = makeButton();
      batchBtn.className = "db-lib-btn db-lora-add-open-btn";
      batchBtn.style.cssText =
        "height:24px;min-height:24px;padding:0 8px;font-size:11px;width:100%;box-sizing:border-box;";
      // Read the widget, every time. This was a `let _batchOn` copy taken here,
      // at node creation — which runs BEFORE ComfyUI restores a saved
      // workflow's widget values. Loading a graph saved with batch_mode on left
      // the copy at its default false, so the button painted "Pick Image: ON"
      // while the queued prompt carried batch_mode true and
      // should_bypass_picker() skipped the picker: the label promised a picker
      // that could never appear. overlayOn() was already a live read; this now
      // matches it, and the widget is the single source of truth.
      const batchOn = () => !!batchModeWidget?.value;
      // The two buttons ARE the decision: Batch mode or Text Overlay turns the
      // picker off. Nothing else is consulted — not whether cycler_line is
      // wired, not what the Cycler contains. Python applies the same rule in
      // should_bypass_picker() (nodes/sampler/text_overlay.py); the two must
      // stay identical or the UI promises one thing and the run does another.
      const overlayOn = () => !!overlayWidget?.value;
      const pickerOff = () => batchOn() || overlayOn();
      function paintBatchMode() {
        const off = pickerOff();
        batchBtn.textContent = off ? "Pick Image: OFF" : "Pick Image: ON";
        // db-lib-btn only styles .db-active; data-tone does nothing here.
        batchBtn.classList.toggle("db-active", !off);
        batchBtn.title = !off
          ? ""
          : (batchOn()
              ? "Batch mode is on, so every image is kept — there is nothing to pick."
              : "Text Overlay is on with a cycler line, so every captioned image is kept — there is nothing to pick.") +
            (overlayOn() ? " Downstream Finish and Save Image nodes are disabled while Text Overlay is on." : "");
      }
      const overlayBtn = makeButton();
      overlayBtn.className = "db-lib-btn db-lora-add-open-btn";
      overlayBtn.style.cssText =
        "height:24px;min-height:24px;padding:0 8px;font-size:11px;width:100%;box-sizing:border-box;";
      function paintOverlay() {
        const enabled = overlayOn();
        // Caption data arrives through the generation pipe.
        overlayBtn.textContent = enabled
          ? "Text Overlay: ON · Picker off"
          : "Text Overlay: OFF";
        // db-lib-btn only styles .db-active; data-tone does nothing here.
        overlayBtn.classList.toggle("db-active", enabled);
        overlayBtn.title =
          enabled
            ? "Captions use Cycler lines carried through db_pipe from Prompt Builder."
            : "";
      }
      // One-time repair for graphs saved while the old muting existed. `mode`
      // was written into the workflow but the marker naming the responsible
      // sampler was not, so those nodes stay muted forever with nothing left to
      // undo it. Anything still carrying the marker in this session is restored
      // too. A node the user muted by hand is left alone — only nodes this
      // feature is known to have touched are revived.
      function clearLegacyMuting() {
        let changed = false;
        for (const target of Object.values(app.graph?._nodes_by_id || {})) {
          if (target?._dbMutedBy === undefined) continue;
          target.mode = target._dbPrevMode ?? 0;
          delete target._dbPrevMode;
          delete target._dbMutedBy;
          changed = true;
        }
        if (changed) app.graph?.setDirtyCanvas(true, true);
      }

      // Both buttons describe one shared state, so they always repaint together.
      // Overlay alone disables downstream processing; batch mode is independent.
      function paintOutputButtons() {
        paintOverlay();
        paintBatchMode();
        syncOverlayDownstream(app.graph);
      }
      overlayBtn.addEventListener("click", () => {
        if (overlayWidget) overlayWidget.value = !overlayWidget.value;
        paintOutputButtons();
        node.setDirtyCanvas(true, true);
      });
      paintOutputButtons();
      // onNodeCreated runs before ComfyUI restores a saved graph's links, so the
      // first paint above cannot see restored settings. Repaint after restore.
      requestAnimationFrame(() => {
        clearLegacyMuting();
        paintOutputButtons();
      });
      // Keep downstream processing in sync when graph connections change.
      const originalConnectionsChange = node.onConnectionsChange;
      node.onConnectionsChange = function () {
        const result = originalConnectionsChange?.apply(this, arguments);
        paintOutputButtons();
        node.setDirtyCanvas(true, true);
        return result;
      };
      batchBtn.addEventListener("click", () => {
        if (batchModeWidget) batchModeWidget.value = !batchOn();
        paintOutputButtons();
        node.setDirtyCanvas(true, true);
      });
      leftCol.append(samplerBtn.row, schedulerBtn.row);

      const divider = document.createElement("div");
      divider.className = "db-talent-divider";
      divider.style.cssText = "width:1px;margin:0;align-self:stretch;";

      // Right column: stacked Noise / Steps / CFG sliders.
      const rightCol = document.createElement("div");
      rightCol.className = "db-talent-triggerwords";
      rightCol.style.cssText =
        "display:flex;flex-direction:column;min-width:0;";
      rightCol.append(noise.row, steps.row, cfg.row);

      cols.append(leftCol, divider, rightCol);
      const METHOD_H = 84;
      cols.style.height = METHOD_H + "px";
      node.addDOMWidget("db_method_cols", "customhtml", cols, {
        serialize: false,
        height: reserveHeight(METHOD_H),
        getMinHeight: () => reserveHeight(METHOD_H),
      });
      widthEls.push(cols);

      // ── 3. OUTPUT — post-generation behavior ─────────────────────────────
      // These settings affect what happens after sampling, so keep them
      // together at the bottom instead of mixing them into The Method.
      addTitle("db_outputlabel", "Output");
      const outputControls = document.createElement("div");
      outputControls.className = "db-sampler-output-controls";
      outputControls.append(batchBtn, overlayBtn);
      // Matches .db-sampler-output-controls in style.css. Both must move together
      // or the row is cropped by the widget, or floats inside it.
      const OUTPUT_ROW_H = 34;
      node.addDOMWidget("db_output_controls", "customhtml", outputControls, {
        serialize: false,
        height: reserveHeight(OUTPUT_ROW_H),
        getMinHeight: () => reserveHeight(OUTPUT_ROW_H),
      });
      widthEls.push(outputControls);

      // Picker timeout — how long a blocking pick waits before sending no images.
      const pickTimeout = makeSharedSlider(
        "Pick Timeout",
        5,
        600,
        5,
        () => parseInt(pickTimeoutWidget?.value ?? 30, 10) || 30,
        (v) => {
          if (pickTimeoutWidget) pickTimeoutWidget.value = Math.round(v);
        },
        (v) => `${Math.round(v)}s`,
      );
      node.addDOMWidget("db_pick_timeout", "customhtml", pickTimeout.row, {
        serialize: false,
        height: reserveHeight(26),
        getMinHeight: () => reserveHeight(26),
      });
      widthEls.push(pickTimeout.row);

      const livePreview = makeLivePreview();
      node._dbLivePreview = livePreview;
      node.addDOMWidget("db_live_preview", "customhtml", livePreview.el, {
        serialize: false,
        height: reserveHeight(198),
        getMinHeight: () => reserveHeight(198),
      });
      widthEls.push(livePreview.el);
      const originalRemoved = node.onRemoved;
      node.onRemoved = function () {
        livePreview.dispose();
        delete this._dbLivePreview;
        return originalRemoved?.apply(this, arguments);
      };

      // The popup is the only selection UI; live preview is display-only.
      node._dbSel = new Set();
      node._dbImages = [];
      node._dbStartPick = (token, images) => {
        node._dbActivePick = true;
        node._dbSel = new Set();
        node._dbImages = images || [];
        openPickerPopup();
      };
      node._dbEndPick = () => {
        node._dbActivePick = false;
        node._dbImages = [];
        node._dbSel.clear();
        if (_pick?.node === node) {
          closeFullScreen();
          _pick = null;
        }
      };

      // ── width sync — constrain DOM widgets to the node's inner width so wide
      //    controls reflow instead of overflowing and being clipped ───────────
      function applyWidths() {
        const w = nodeInnerW(node);
        widthEls.forEach((el) => {
          if (el) el.style.width = w + "px";
        });
      }
      const _origResize = node.onResize;
      node.onResize = function (size) {
        _origResize?.call(this, size);
        applyWidths();
      };

      // ── restore styled controls from saved widget values ──────────────────
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          applyWidths();
          samplerBtn.refresh();
          schedulerBtn.refresh();
          noise.paint();
          steps.paint();
          cfg.paint();
          pickTimeout.paint();
          // Workflows persist the node's previous expanded preview height. Once
          // the UI has been rebuilt, collapse back to its natural widget
          // height, including the fixed live-preview panel.
          if (
            !node._dbImages?.length &&
            !node.imgs?.length &&
            !node._dbActivePick
          ) {
            node.setSize(node.computeSize());
          }
        }),
      );
    };
  },
});
