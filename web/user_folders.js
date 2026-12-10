import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";
import { ensureStylesheet, makeButton, makeInput } from "./db_shared.js";

const endpoint = "/dirtybirds/user-folders";
const folders = [
  ["wildcards", "Wildcards"],
  ["prompts", "Saved prompts"],
  ["prompt_enhance", "Script Doctor prompts"],
];

async function request(query = "", change) {
  const response = await api.fetchApi(endpoint + query, change ? {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(change),
  } : undefined);
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(result.error || (response.status === 403
      ? "Open ComfyUI on localhost to manage its user folders."
      : `Request failed (${response.status}).`));
  }
  return result;
}

function openBrowser(key, label, select) {
  const dialog = document.createElement("dialog");
  dialog.className = "db-user-folder-browser";
  const heading = document.createElement("h2");
  heading.textContent = `Choose folder for ${label}`;
  dialog.append(heading);
  dialog.setAttribute("aria-label", heading.textContent);

  const pathInput = makeInput();
  pathInput.setAttribute("aria-label", "Absolute folder path on this computer");
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  const entries = document.createElement("div");
  entries.className = "db-user-folder-entries";
  let current;
  let version = 0;
  const up = makeButton("Up", () => load(current.parent));
  const choose = makeButton("Use this folder", async () => {
    choose.disabled = true;
    try {
      await select(current.path);
      dialog.close();
    } catch (error) {
      status.textContent = error.message;
      choose.disabled = false;
    }
  });

  async function load(path = "") {
    const sequence = ++version;
    choose.disabled = up.disabled = true;
    status.textContent = "Loading folders…";
    entries.replaceChildren();
    try {
      const result = await request("?" + new URLSearchParams({ key, browse: path }));
      if (sequence !== version) return;
      current = result;
      pathInput.value = result.path;
      up.disabled = result.parent === result.path;
      choose.disabled = false;
      status.textContent = result.dirs.length ? "" : "No subfolders.";
      for (const dir of result.dirs) {
        entries.append(makeButton(dir.name, () => load(dir.path)));
      }
    } catch (error) {
      if (sequence === version) status.textContent = error.message;
    }
  }

  const go = makeButton("Go", () => load(pathInput.value.trim()));
  pathInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      load(pathInput.value.trim());
    }
  });
  const navigation = document.createElement("div");
  navigation.className = "db-user-folder-row";
  navigation.append(up, pathInput, go);
  const actions = document.createElement("div");
  actions.className = "db-user-folder-row";
  actions.append(choose, makeButton("Cancel", () => dialog.close()));
  dialog.append(navigation, entries, status, actions);
  dialog.addEventListener("close", () => {
    version++;
    dialog.remove();
  }, { once: true });
  document.body.append(dialog);
  dialog.showModal();
  load();
}

function renderFolders() {
  ensureStylesheet();
  const panel = document.createElement("div");
  panel.className = "db-user-folder-settings";
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  const rows = new Map();
  function paint(values) {
    for (const [key, { path, browse, reset }] of rows) {
      const folder = values[key];
      path.value = folder.path;
      path.title = folder.path;
      path.placeholder = folder.default;
      browse.disabled = false;
      reset.disabled = folder.path === folder.default;
    }
  }

  async function save(key, path) {
    paint(await request("", { key, path }));
    status.textContent = "Folder settings saved.";
  }

  for (const [key, label] of folders) {
    const row = document.createElement("div");
    row.className = "db-user-folder-row";
    const name = document.createElement("span");
    name.textContent = label;
    const path = makeInput();
    path.readOnly = true;
    path.setAttribute("aria-label", label);
    const browse = makeButton("Browse", () => openBrowser(key, label, (value) => save(key, value)));
    const reset = makeButton("Reset to default", async () => {
      reset.disabled = true;
      try {
        await save(key, null);
      } catch (error) {
        status.textContent = error.message;
        reset.disabled = false;
      }
    });
    browse.disabled = reset.disabled = true;
    rows.set(key, { path, browse, reset });
    row.append(name, path, browse, reset);
    panel.append(row);
  }
  panel.append(status);
  request().then(paint).catch((error) => { status.textContent = error.message; });
  return panel;
}

app.registerExtension({
  name: "DirtyBirds.UserFolders",
  settings: [{
    id: "DirtyBirds.UserFolders",
    name: "User Folders",
    category: ["DirtyBirds", "User Folders", "Folders"],
    type: renderFolders,
    defaultValue: null,
  }],
});
