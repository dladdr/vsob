/* Workspace import and conversion actions. The host owns paths, dialogs and writes. */
(() => {
  "use strict";
  let app;
  let nextRequest = 0;
  const pending = new Map();
  function notify(text) {
    let status = document.getElementById("workspace-status");
    if (!status) {
      status = document.createElement("div");
      status.id = "workspace-status";
      status.setAttribute("role", "status");
      document.body.appendChild(status);
    }
    status.textContent = text;
    clearTimeout(notify.timer);
    notify.timer = setTimeout(() => {
      status.textContent = "";
    }, 7000);
  }
  function request(action, payload = {}) {
    return new Promise((resolve, reject) => {
      const requestId = `workspace-${++nextRequest}`;
      const timer = setTimeout(() => {
        pending.delete(requestId);
        reject(new Error("Workspace request timed out."));
      }, 120000);
      pending.set(requestId, { resolve, reject, timer });
      app.sendMessage({
        type: "workspaceRequest",
        requestId,
        action,
        ...payload,
      });
    });
  }
  async function perform(action, payload) {
    if (app.isReadOnly() && action !== "exportPNG" && action !== "refresh")
      return notify("Canvas is read-only.");
    try {
      if (typeof app.flush === "function" && (await app.flush()) === false)
        throw new Error("Resolve the canvas save conflict before continuing.");
      const result = await request(action, payload);
      if (result.nodes?.length) {
        if (action === "swapFile") {
          const selected = app
            .getData()
            .nodes?.find((node) => node.id === result.nodeId);
          if (selected)
            app.mutate((data) => {
              const node = data.nodes.find((item) => item.id === selected.id);
              for (const key of [
                "_filePath",
                "_fileUri",
                "_fileText",
                "_fileHtml",
                "_fileError",
                "_isImage",
                "_imageDataUri",
                "_imageMeta",
                "_isCanvas",
                "_canvasData",
                "_canvasError",
                "_debugSearch",
                "_mediaKind",
                "_mediaUri",
                "_backgroundUri",
                "_baseData",
                "_originalFileText",
                "_subpathFound",
                "_fileVersion",
              ])
                delete node[key];
              node.type = "file";
              node.file = result.nodes[0].file;
              delete node.subpath;
              delete node.text;
            });
        } else app.importNodes(result.nodes);
        // The save acknowledgment regenerates preview enrichment from the new references.
      }
      if (action === "createNote" && result.file) {
        let changed = false;
        app.mutate((data) => {
          const node = data.nodes.find((item) => item.id === result.nodeId);
          if (node?.type === "text" && (node.text || "") === result.text) {
            node.type = "file";
            node.file = result.file;
            delete node.text;
            changed = true;
          }
        });
        if (!changed)
          notify(
            "Note created. The card changed meanwhile, so its text was kept.",
          );
      }
      if (result.saved) notify(`Exported ${result.saved}`);
      return result;
    } catch (error) {
      notify(error.message);
    }
  }
  function selectedNode(type) {
    return app.getSelection().find((node) => !type || node.type === type);
  }
  function addUrl(url) {
    if (!/^https?:\/\//i.test(url))
      return notify("Enter a full http or https URL.");
    app.importNodes([
      { id: "web", type: "link", url, x: 0, y: 0, width: 400, height: 300 },
    ]);
  }
  function urlDialog() {
    const dialog = document.createElement("dialog");
    dialog.className = "workspace-dialog";
    dialog.innerHTML =
      '<form method="dialog"><label>Web page URL <input type="url" required placeholder="https://example.com" autofocus></label><div><button value="cancel" formnovalidate>Cancel</button><button value="add">Add web card</button></div></form>';
    document.body.appendChild(dialog);
    dialog.addEventListener("close", () => {
      if (dialog.returnValue === "add")
        addUrl(dialog.querySelector("input").value);
      dialog.remove();
    });
    dialog.showModal();
  }
  async function groupBackgroundDialog() {
    if (app.isReadOnly()) return;
    if (typeof app.flush === "function" && (await app.flush()) === false)
      return notify("Resolve the canvas save conflict before continuing.");
    const group = selectedNode("group");
    if (!group) return notify("Select a group to set its background.");
    const dialog = document.createElement("dialog");
    dialog.className = "workspace-dialog";
    dialog.innerHTML =
      '<form method="dialog"><h3>Group background</h3><label>Background layout <select aria-label="Background layout"><option value="cover">Cover</option><option value="ratio">Keep aspect ratio</option><option value="repeat">Repeat</option></select></label><div><button type="button" data-action="pick">Choose image</button><button type="button" data-action="remove">Remove image</button><button value="close">Done</button></div></form>';
    const select = dialog.querySelector("select");
    select.value = group.backgroundStyle || "cover";
    const update = (patch) =>
      app.mutate((data) => {
        const node = data.nodes.find(
          (item) => item.id === group.id && item.type === "group",
        );
        if (node) {
          Object.assign(node, patch);
          delete node._backgroundUri;
        }
      });
    select.addEventListener("change", () =>
      update({ backgroundStyle: select.value }),
    );
    dialog
      .querySelector('[data-action="remove"]')
      .addEventListener("click", () => {
        app.mutate((data) => {
          const node = data.nodes.find((item) => item.id === group.id);
          if (node) {
            delete node.background;
            delete node.backgroundStyle;
            delete node._backgroundUri;
          }
        });
      });
    dialog
      .querySelector('[data-action="pick"]')
      .addEventListener("click", async () => {
        const result = await perform("pickBackground");
        if (result?.background)
          update({
            background: result.background,
            backgroundStyle: select.value,
          });
      });
    dialog.addEventListener("close", () => dialog.remove());
    document.body.appendChild(dialog);
    dialog.showModal();
  }
  function install() {
    if (app) return;
    app = window.CanvasApp;
    if (!app) return;
    const toolbar = document.createElement("div");
    toolbar.id = "workspace-toolbar";
    toolbar.setAttribute("aria-label", "Workspace canvas actions");
    const actions = [
      ["Add files", () => perform("pickFiles")],
      ["Import folder", () => perform("importFolder")],
      ["Add web page", urlDialog],
      [
        "Convert to note",
        () => {
          const node = selectedNode("text");
          if (node) perform("createNote", { nodeId: node.id });
          else notify("Select a text card to convert.");
        },
      ],
      [
        "Replace file",
        () => {
          const node = selectedNode("file");
          if (node) perform("swapFile", { nodeId: node.id });
          else notify("Select a file card to replace.");
        },
      ],
      ["Group background", groupBackgroundDialog],
      ["Refresh previews", () => perform("refresh")],
    ];
    for (const [label, handler] of actions) {
      const button = document.createElement("button");
      button.textContent = label;
      button.title = label;
      button.addEventListener("click", handler);
      toolbar.appendChild(button);
    }
    (document.getElementById("canvas-tools-dialog") || document.body).appendChild(toolbar);
    const updateDisabled = () => {
      for (const button of toolbar.querySelectorAll("button"))
        button.disabled =
          app.isReadOnly() && button.textContent !== "Refresh previews";
    };
    app.subscribeRender(updateDisabled);
    window.addEventListener("canvas-settings-changed", updateDisabled);
    updateDisabled();
    document.addEventListener("dragover", (event) => {
      if (
        event.dataTransfer?.types.some((type) =>
          [
            "Files",
            "text/uri-list",
            "CodeFiles",
            "application/vnd.code.tree.file",
          ].includes(type),
        )
      ) {
        event.preventDefault();
        event.dataTransfer.dropEffect = app.isReadOnly() ? "none" : "copy";
      }
    });
    document.addEventListener("drop", (event) => {
      if (app.isReadOnly()) return;
      const transfer = event.dataTransfer;
      if (!transfer) return;
      let uris = transfer
        .getData("text/uri-list")
        .split(/\r?\n/)
        .filter((value) => value && !value.startsWith("#"));
      try {
        const files = JSON.parse(transfer.getData("CodeFiles") || "[]");
        uris.push(
          ...files
            .filter((value) => typeof value === "string")
            .map((value) => `file://${value}`),
        );
      } catch {
        /* Other editor formats are optional. */
      }
      if (uris.length) {
        event.preventDefault();
        const files = uris.filter((value) => /^file:/i.test(value));
        if (files.length) void perform("dropFiles", { uris: files });
        for (const url of uris.filter((value) => /^https?:/i.test(value)))
          addUrl(url);
      } else if (transfer.files.length) {
        event.preventDefault();
        for (const file of transfer.files) {
          if (file.size > 100 * 1024 * 1024) {
            notify("Dropped file exceeds 100 MB.");
            continue;
          }
          void file
            .arrayBuffer()
            .then((buffer) => {
              const bytes = new Uint8Array(buffer);
              let binary = "";
              for (let index = 0; index < bytes.length; index += 32768)
                binary += String.fromCharCode(
                  ...bytes.subarray(index, index + 32768),
                );
              return perform("importDroppedFile", {
                name: file.name,
                bytes: btoa(binary),
              });
            })
            .catch((error) => notify(error.message));
        }
      }
    });
  }
  window.addEventListener("message", (event) => {
    const message = event.data;
    if (message.type !== "workspaceResult") return;
    const waiter = pending.get(message.requestId);
    if (!waiter) return;
    pending.delete(message.requestId);
    clearTimeout(waiter.timer);
    message.ok
      ? waiter.resolve(message)
      : waiter.reject(new Error(message.error || "Workspace action failed."));
  });
  window.CanvasWorkspace = { request, perform, notify };
  window.addEventListener("canvas-app-ready", install);
  install();
})();
