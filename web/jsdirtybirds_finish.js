/** DirtyBirds Final Touch controls and before/after preview. */

import { app } from "../../../scripts/app.js";
import {
  DB_COLOR,
  DB_BGCOLOR,
  ensureStylesheet,
  hideWidget,
  installCompareExecuted,
  makeCompareView,
  openDefaultImage,
  viewURL,
  makeButton,
  makeCollapsibleSectionLabel,
  makeSelect,
  makeSlider,
  nodeInnerW,
  reserveHeight,
} from "./db_shared.js";

ensureStylesheet();

const PANEL_H = 630;
const TOOL_PREVIEW_HEIGHT = 156;
const TOOL_PREVIEW_HEADING_HEIGHT = 28;
const FIELD_ROW_H = 32;
const SECTION_PROPERTY = "db_finish_sections";
const legacyNames = [
  "upscale_model", "face_restore", "codeformer_fidelity", "sharpen",
  "upscale_scale", "face_restore_strength",
];

const stages = [
  ["Clarity FX (CRT)", "clarity_enabled", [
    ["Radius", "ClarityRadius"],
    ["Offset", "ClarityOffset"],
    ["Strength", "ClarityStrength"],
    ["Blend Mode", "ClarityBlendMode"],
    ["Blend If Dark", "ClarityBlendIfDark"],
    ["Blend If Light", "ClarityBlendIfLight"],
    ["Dark Intensity", "ClarityDarkIntensity"],
    ["Light Intensity", "ClarityLightIntensity"],
  ]],
  ["Deconvolution", "deconvolution_enabled", [
    ["Strength", "deconvolution_strength"],
    ["Radius", "deconvolution_radius"],
    ["Iterations", "deconvolution_iterations"],
  ]],
  ["Face Restore", "face_restore_enabled", [
    ["Faces", "face_restore"],
    ["Strength", "face_restore_strength"],
    ["CodeFormer Fidelity", "codeformer_fidelity"],
  ]],
  ["Sharpen", "sharpen_enabled", [["Amount", "sharpen"]]],
];

export function normalizeFinishNumber(value, type, options) {
  const numeric = typeof value === "number" || (typeof value === "string" && value.trim())
    ? Number(value)
    : NaN;
  if (!Number.isFinite(numeric) || numeric < options.min || numeric > options.max
      || (type === "INT" && !Number.isInteger(numeric))) {
    return options.default;
  }
  return numeric;
}

export function migrateFinishWidgets(values, names, defaults) {
  // Old graphs start with two combo widgets. Current graphs start with a
  // boolean. Trailing widget values can be present in older saved workflows.
  if (!Array.isArray(values) || values.length < 4
      || (values[0] != null && typeof values[0] !== "string")
      || !["Off", "GFPGAN", "CodeFormer"].includes(values[1])) {
    return values;
  }
  return names.map((name, index) => {
    const saved = values[legacyNames.indexOf(name)];
    // The old Off entry chose no model. The new switch defaults to On,
    // so use the default model when there is no saved model to carry over.
    if (name === "face_restore" && saved === "Off") return defaults[index];
    return saved ?? defaults[index];
  });
}

app.registerExtension({
  name: "DirtyBirds.Finish",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== "DirtyBirdsFinish") return;

    installCompareExecuted(nodeType);
    const inputs = nodeData.input.required;
    const names = Object.keys(inputs);

    const configure = nodeType.prototype.configure;
    nodeType.prototype.configure = function (data, ...args) {
      const defaults = names.map((name) => {
        const [type, options] = inputs[name];
        return options?.default ?? (Array.isArray(type) ? type[0] : undefined);
      });
      const values = migrateFinishWidgets(data?.widgets_values, names, defaults);
      const prepared = values === data?.widgets_values ? data : { ...data, widgets_values: values };
      return configure?.call(this, prepared, ...args);
    };

    const previousConfigure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function () {
      const result = previousConfigure?.apply(this, arguments);
      this._dbFinishSyncControls?.();
      this._dbFinishRestoreSections?.();
      return result;
    };

    const onNodeCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      onNodeCreated?.apply(this, arguments);
      const node = this;
      node.color = DB_COLOR;
      node.bgcolor = DB_BGCOLOR;
      const widgets = Object.fromEntries(names.map((name) => [name, hideWidget(node, name)]));
      const numericWidgets = [];
      for (const [name, [type, options]] of Object.entries(inputs)) {
        const widget = widgets[name];
        if (!widget || (type !== "INT" && type !== "FLOAT")) continue;
        const validValue = () => normalizeFinishNumber(widget.value, type, options);
        widget.serializeValue = validValue;
        numericWidgets.push(() => {
          widget.value = validValue();
        });
      }
      const paints = [];
      const sections = new Map();
      const previews = new Map();
      const panel = document.createElement("div");
      panel.className = "db-finish-panel";
      const left = document.createElement("div");
      left.className = "db-finish-column";

      function changed(widget, value) {
        if (widget) widget.value = value;
        node._dbFinishSyncControls?.();
        node.setDirtyCanvas?.(true, true);
      }

      function selectField(label, widget, choices) {
        const row = document.createElement("label");
        row.className = "db-finish-field";
        const caption = document.createElement("span");
        caption.className = "db-finish-field-label";
        caption.textContent = label;
        const select = makeSelect("db-text-input db-finish-select");
        for (const choice of choices) {
          const option = document.createElement("option");
          option.value = choice;
          option.textContent = choice;
          select.append(option);
        }
        select.addEventListener("change", () => changed(widget, select.value));
        paints.push(() => { select.value = widget?.value ?? ""; });
        row.append(caption, select);
        return row;
      }

      function collapsibleHeading(title, key, body, rows = 0) {
        const heading = makeCollapsibleSectionLabel(title, {
          expanded: true,
          onChange(expanded) {
            body.hidden = !expanded;
            node.properties ??= {};
            node.properties[SECTION_PROPERTY] = {
              ...node.properties[SECTION_PROPERTY],
              [key]: expanded,
            };
            applySectionLayout(true);
          },
        });
        sections.set(key, { heading, body, rows });
        return heading.label;
      }

      for (const [title, enabledName, fields] of stages) {
        const toggle = widgets[enabledName];
        const headingRow = document.createElement("div");
        headingRow.className = "db-finish-heading-row";
        const body = document.createElement("div");
        body.className = "db-finish-section-body";
        const heading = collapsibleHeading(title, enabledName, body, fields.length);
        const button = makeButton("", () => changed(toggle, !toggle?.value));
        button.setAttribute("aria-label", title);
        headingRow.append(heading, button);
        left.append(headingRow, body);
        paints.push(() => {
          const enabled = Boolean(toggle?.value);
          button.textContent = enabled ? "On" : "Off";
          button.classList.toggle("db-active", enabled);
          button.setAttribute("aria-pressed", String(enabled));
        });
        for (const [label, name] of fields) {
          const widget = widgets[name];
          const [type, options] = inputs[name];
          const row = Array.isArray(type)
            ? selectField(label, widget, type)
            : makeSlider(
              label, options.min, options.max, options.step,
              () => Number(widget?.value ?? options.default),
              (value) => changed(widget, value),
              (value) => Number(value).toFixed(type === "INT" ? 0 : 2),
            );
          const field = row.row ?? row;
          body.append(field);
          if (row.paint) paints.push(row.paint);
          if (name === "codeformer_fidelity") {
            field.classList.add("db-finish-field");
            paints.push(() => field.classList.toggle(
              "db-finish-inert", widgets.face_restore?.value !== "CodeFormer",
            ));
          }
        }
      }

      const divider = document.createElement("div");
      divider.className = "db-finish-divider";
      const right = document.createElement("div");
      right.className = "db-finish-column";
      const grid = document.createElement("div");
      grid.className = "db-finish-grid";
      grid.append(left, divider, right);
      panel.append(grid);
      let panelHeight = PANEL_H;
      const panelWidget = node.addDOMWidget("db_finish_panel", "customhtml", panel, {
        serialize: false,
        height: reserveHeight(PANEL_H),
        getMinHeight: () => reserveHeight(panelHeight),
      });
      for (const [title, key] of stages) {
        const section = document.createElement("section");
        section.className = "db-finish-preview-section";
        section.hidden = true;
        const compare = makeCompareView(TOOL_PREVIEW_HEIGHT, true);
        const heading = collapsibleHeading(`${title} Preview`, `preview_${key}`, compare.el);
        section.append(heading, compare.el);
        right.append(section);
        previews.set(key, { section, compare });
      }

      node._dbComparePreview = (_before, _after, _caption, _fullAfter, _fullBefore, toolPairs) => {
        for (const [key, { section, compare }] of previews) {
          const pair = toolPairs?.[key];
          section.hidden = !pair || pair.enabled === false;
          if (section.hidden) {
            compare.setBatch();
            continue;
          }
          compare.setBatch(
            pair.before.map(viewURL), pair.after.map(viewURL), pair.unchanged ? "No change" : "",
            (index, showBefore) => {
              const images = showBefore ? pair.fullBefore : pair.fullAfter;
              openDefaultImage(images[index]);
            },
          );
        }
        applySectionLayout(true);
      };

      function applySectionLayout(resize) {
        const hiddenRows = [...sections.values()].reduce(
          (sum, section) => sum + (section.body.hidden ? section.rows : 0), 0,
        );
        const controlsHeight = PANEL_H - hiddenRows * FIELD_ROW_H;
        let previewsHeight = 0;
        for (const { section, compare } of previews.values()) {
          if (!section.hidden) {
            previewsHeight += TOOL_PREVIEW_HEADING_HEIGHT;
            if (!compare.el.hidden) previewsHeight += TOOL_PREVIEW_HEIGHT;
          }
        }
        const nextHeight = Math.max(controlsHeight, previewsHeight + 16);
        const delta = nextHeight - panelHeight;
        panelHeight = nextHeight;
        panelWidget.computedHeight = reserveHeight(panelHeight);
        if (resize && delta && node.size) {
          node.setSize([node.size[0], node.size[1] + delta]);
        }
        node.setDirtyCanvas?.(true, true);
      }

      node._dbFinishRestoreSections = () => {
        for (const [key, { heading, body }] of sections) {
          const expanded = node.properties?.[SECTION_PROPERTY]?.[key] !== false;
          heading.setExpanded(expanded, false);
          body.hidden = !expanded;
        }
        applySectionLayout(false);
      };

      function syncWidth() {
        panel.style.width = `${nodeInnerW(node)}px`;
      }
      const previousResize = node.onResize;
      node.onResize = function (size) {
        previousResize?.call(this, size);
        syncWidth();
      };
      node._dbFinishSyncControls = () => {
        numericWidgets.forEach((repair) => repair());
        paints.forEach((paint) => paint());
        syncWidth();
      };
      node._dbFinishSyncControls();
    };
  },
});
