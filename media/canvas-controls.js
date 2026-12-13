/* Canvas navigation, layout, connection editing and export controls. */
(function () {
  "use strict";
  var logoUri =
    (window.CanvasContentConfig && window.CanvasContentConfig.logoUri) ||
    new URL("canvas-icon.png", document.currentScript.src).href;
  function initialize() {
    var app = window.CanvasApp;
    if (!app || document.getElementById("canvas-controls")) return;
    var bar = document.createElement("nav");
    bar.id = "canvas-controls";
    bar.setAttribute("aria-label", "Canvas controls");
    function button(label, action, mutation) {
      var element = document.createElement("button");
      element.type = "button";
      element.textContent = label;
      element.dataset.action = action;
      if (mutation) element.dataset.mutates = "true";
      bar.appendChild(element);
      return element;
    }
    button("Undo", "undo", true);
    button("Redo", "redo", true);
    button("−", "zoom-out");
    button("+", "zoom-in");
    button("Fit", "fit");
    button("Selection", "fit-selection");
    button("100%", "reset");
    button("Group", "group", true);
    button("Draw group", "draw-group", true);
    button("Auto-size", "autosize", true);
    var layouts = document.createElement("select");
    layouts.id = "canvas-layout";
    layouts.setAttribute("aria-label", "Arrange selected items");
    layouts.dataset.mutates = "true";
    [
      ["", "Arrange…"],
      ["left", "Align left"],
      ["center-x", "Align horizontal centers"],
      ["right", "Align right"],
      ["top", "Align top"],
      ["center-y", "Align vertical centers"],
      ["bottom", "Align bottom"],
      ["row", "Row"],
      ["column", "Column"],
      ["grid", "Grid"],
      ["distribute-x", "Distribute horizontally"],
      ["distribute-y", "Distribute vertically"],
      ["justify-x", "Justify horizontally"],
      ["justify-y", "Justify vertically"],
    ].forEach(function (option) {
      var e = document.createElement("option");
      e.value = option[0];
      e.textContent = option[1];
      layouts.appendChild(e);
    });
    bar.appendChild(layouts);
    var color = document.createElement("input");
    color.type = "color";
    color.id = "canvas-custom-color";
    color.title = "Custom color for selected cards or connection";
    color.setAttribute("aria-label", color.title);
    color.dataset.mutates = "true";
    bar.appendChild(color);
    var groups = document.createElement("select");
    groups.id = "canvas-jump-group";
    groups.setAttribute("aria-label", "Jump to group");
    bar.appendChild(groups);
    button("Export PNG", "export");
    button("Settings", "settings");
    button("Help", "help");
    var tools=document.createElement('dialog');
    tools.id='canvas-tools-dialog'; tools.setAttribute('aria-label','Canvas tools');
    var header=document.createElement('header'),title=document.createElement('strong'),close=document.createElement('button');
    title.textContent='Canvas tools'; close.textContent='Close'; close.setAttribute('aria-label','Close canvas tools');
    close.onclick=function(){tools.close();}; header.append(title,close); tools.append(header,bar); document.body.appendChild(tools);
    function showTools(){if(!tools.open)tools.show();}
    app.showTools=showTools;

    var edgePanel = document.createElement("div");
    edgePanel.id = "canvas-edge-controls";
    document.body.appendChild(edgePanel);
    var settings = document.createElement("dialog");
    settings.id = "canvas-settings";
    settings.innerHTML =
      '<form method="dialog"><h2>Canvas settings</h2><label><input type="checkbox" name="readOnly"> Read-only</label><label><input type="checkbox" name="snapping" checked> Object snapping</label><label><input type="checkbox" name="grid"> Snap to grid</label><label>Grid size <input name="gridSize" type="number" min="5" max="200" value="20"></label><label><input type="checkbox" name="showLabels" checked> Show labels</label><label>Wheel <select name="wheelBehavior"><option value="pan">Pan</option><option value="zoom">Zoom</option></select></label><label>Duplicate drag <select name="dragModifier"><option value="alt">Alt / Option</option><option value="ctrl">Ctrl / Cmd</option></select></label><label>New file location <input name="newFileLocation" placeholder="Canvas folder"></label><label>New canvas folder <input name="newCanvasLocation" placeholder="Workspace root"></label><label>Hide content below zoom <input name="contentZoomThreshold" type="number" min="0" max="2" step="0.1" value="0"></label><button value="close">Close</button></form>';
    document.body.appendChild(settings);
    var help = document.createElement("dialog");
    help.id = "canvas-help";
    help.innerHTML =
      '<form method="dialog"><h2>Canvas controls</h2><p>Double-click: new card or edit. Shift-click: multiple selection. Ctrl/Cmd+A: select all. Delete: remove selection or connection.</p><p>Alt/Option-drag: duplicate. Shift-drag: lock one axis. Shift-resize: preserve aspect ratio. Drag any selected card’s resize handle to resize the selection.</p><p>Space or middle/right-drag: pan. Ctrl/Cmd/Space-wheel: zoom. Shift-wheel: horizontal pan. Space while dragging/resizing: bypass snapping.</p><p>Shift+1: fit canvas. Shift+2: fit selection. Arrow keys: move 1 pixel; Shift+Arrow: 10 pixels. Ctrl/Cmd+S: save. Ctrl/Cmd+Z: undo; Ctrl/Cmd+Shift+Z or Ctrl/Cmd+Y: redo.</p><p>Select a connection to follow it or drag either endpoint to reconnect. Drop an endpoint on empty canvas to disconnect. Read-only keeps navigation and export available.</p><button>Close</button></form>';
    document.body.appendChild(help);
    function bounds(nodes) {
      return {
        left: Math.min.apply(
          null,
          nodes.map(function (n) {
            return n.x;
          }),
        ),
        top: Math.min.apply(
          null,
          nodes.map(function (n) {
            return n.y;
          }),
        ),
        right: Math.max.apply(
          null,
          nodes.map(function (n) {
            return n.x + n.width;
          }),
        ),
        bottom: Math.max.apply(
          null,
          nodes.map(function (n) {
            return n.y + n.height;
          }),
        ),
      };
    }
    function arrange(kind) {
      var selected = app.getSelection();
      if (selected.length < 2) return;
      var ids = new Set(
        selected.map(function (n) {
          return n.id;
        }),
      );
      app.mutate(function (data) {
        var nodes = data.nodes.filter(function (n) {
            return ids.has(n.id);
          }),
          box = bounds(nodes),
          gap = 30;
        if (
          ["left", "center-x", "right", "top", "center-y", "bottom"].includes(
            kind,
          )
        )
          nodes.forEach(function (n) {
            if (kind === "left") n.x = box.left;
            if (kind === "right") n.x = box.right - n.width;
            if (kind === "center-x")
              n.x = Math.round((box.left + box.right - n.width) / 2);
            if (kind === "top") n.y = box.top;
            if (kind === "bottom") n.y = box.bottom - n.height;
            if (kind === "center-y")
              n.y = Math.round((box.top + box.bottom - n.height) / 2);
          });
        if (kind === "row" || kind === "column" || kind === "grid") {
          var cols =
            kind === "column"
              ? 1
              : kind === "row"
                ? nodes.length
                : Math.ceil(Math.sqrt(nodes.length));
          var widths = [],
            heights = [];
          nodes.forEach(function (n, i) {
            var col = i % cols,
              row = Math.floor(i / cols);
            widths[col] = Math.max(widths[col] || 0, n.width);
            heights[row] = Math.max(heights[row] || 0, n.height);
          });
          nodes.forEach(function (n, i) {
            n.x =
              box.left +
              widths.slice(0, i % cols).reduce(function (s, w) {
                return s + w + gap;
              }, 0);
            n.y =
              box.top +
              heights.slice(0, Math.floor(i / cols)).reduce(function (s, h) {
                return s + h + gap;
              }, 0);
          });
        }
        if (kind.startsWith("distribute") || kind.startsWith("justify")) {
          var axis = kind.endsWith("x") ? "x" : "y",
            size = axis === "x" ? "width" : "height";
          nodes.sort(function (a, b) {
            return a[axis] - b[axis];
          });
          var start = nodes[0][axis],
            end = nodes[nodes.length - 1][axis] + nodes[nodes.length - 1][size],
            total = nodes.reduce(function (s, n) {
              return s + n[size];
            }, 0);
          if (kind.startsWith("justify")) {
            var start = axis === "x" ? box.left : box.top;
            var dimension =
              axis === "x" ? box.right - box.left : box.bottom - box.top;
            nodes.forEach(function (n) {
              n[axis] = Math.round(start);
              n[size] = Math.round(dimension);
            });
          } else {
            var spacing = (end - start - total) / (nodes.length - 1),
              cursor = start;
            nodes.forEach(function (n) {
              n[axis] = Math.round(cursor);
              cursor += n[size] + spacing;
            });
          }
        }
      });
    }
    function groupSelection() {
      var selected = app.getSelection();
      if (!selected.length) return;
      var b = bounds(selected);
      app.addNodes([
        {
          id: app.generateId(),
          type: "group",
          label: "Group",
          x: b.left - 30,
          y: b.top - 50,
          width: b.right - b.left + 60,
          height: b.bottom - b.top + 80,
        },
      ]); // Place the group behind its selected contents.
      var groupId = app.getSelectedIds()[0];
      app.mutate(function (data) {
        var index = data.nodes.findIndex(function (n) {
          return n.id === groupId;
        });
        var group = data.nodes.splice(index, 1)[0];
        data.nodes.unshift(group);
      });
      app.select([groupId]);
    }
    function autosize() {
      var selected = app.getSelection();
      app.mutate(function (data) {
        selected.forEach(function (s) {
          var n = data.nodes.find(function (n) {
            return n.id === s.id;
          });
          var element = app.getNodeElement(n.id);
          if (!element) return;
          var image = element.querySelector("img");
          if (image && image.naturalWidth) {
            var w = Math.min(800, image.naturalWidth);
            n.width = Math.max(80, w);
            n.height = Math.max(
              60,
              Math.round((image.naturalHeight * w) / image.naturalWidth),
            );
            return;
          }
          var content = element.querySelector(".node-content-wrap");
          if (!content) return;
          var clone = content.cloneNode(true);
          clone.style.cssText =
            "position:absolute;left:-10000px;top:0;height:auto;width:" +
            n.width +
            "px;overflow:visible;display:block;";
          clone.querySelectorAll("*").forEach(function (e) {
            e.style.maxHeight = "none";
            e.style.height = "auto";
            e.style.overflow = "visible";
          });
          document.body.appendChild(clone);
          n.height = Math.max(60, Math.ceil(clone.scrollHeight + 24));
          clone.remove();
        });
      });
    }
    layouts.addEventListener("change", function () {
      arrange(layouts.value);
      layouts.value = "";
    });
    color.addEventListener("input", function () {
      app.mutate(function (data) {
        var edge = app.getSelectedEdge(),
          ids = new Set(app.getSelectedIds());
        if (edge) {
          var e = data.edges.find(function (e) {
            return e.id === edge;
          });
          if (e) e.color = color.value;
        } else
          data.nodes.forEach(function (n) {
            if (ids.has(n.id)) n.color = color.value;
          });
      });
    });
    groups.addEventListener("change", function () {
      if (groups.value) {
        app.select([groups.value]);
        app.fit([groups.value]);
      }
    });
    settings.addEventListener("change", function () {
      var next = {};
      settings.querySelectorAll("[name]").forEach(function (input) {
        next[input.name] =
          input.type === "checkbox"
            ? input.checked
            : input.type === "number"
              ? input.name === "gridSize"
                ? Math.max(5, Number(input.value) || 20)
                : Math.max(0, Number(input.value) || 0)
              : input.value;
      });
      app.setSettings(next);
      app.sendMessage({ type: "updateSettings", settings: next });
    });
    window.addEventListener("canvas-settings-changed", function () {
      update();
    });
    bar.addEventListener("click", function (e) {
      var target = e.target.closest("[data-action]");
      if (!target) return;
      var action = target.dataset.action;
      if (action === "undo" || action === "redo") { app.history(action); return; }
      if (target.dataset.mutates && app.isReadOnly()) return;
      if (action === "zoom-in") app.zoom(1.2);
      if (action === "zoom-out") app.zoom(1 / 1.2);
      if (action === "fit") app.fit();
      if (action === "fit-selection") app.fit(app.getSelectedIds());
      if (action === "reset") app.resetZoom();
      if (action === "group") groupSelection();
      if (action === "autosize") autosize();
      if (action === "draw-group") drawGroup();
      if (action === "settings") settings.showModal();
      if (action === "help") help.showModal();
      if (action === "export") showExport();
    });
    window.addEventListener("keydown", function (e) {
      if (e.target.closest('input,textarea,select,[contenteditable="true"]'))
        return;
      if (
        (e.ctrlKey || e.metaKey) &&
        ["z", "y"].includes(e.key.toLowerCase())
      ) {
        e.preventDefault();
        if (!app.getSettings().readOnly) {
          app.history(e.key.toLowerCase() === "y" || e.shiftKey ? "redo" : "undo");
        }
      }
    });
    function drawGroup() {
      if (app.isReadOnly()) return;
      bar.querySelector('[data-action="draw-group"]').classList.add("active");
      var start, rectangle;
      function down(e) {
        if (e.button !== 0 || !e.target.closest("#viewport")) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        start = app.clientToCanvas(e.clientX, e.clientY);
        rectangle = document.createElement("div");
        rectangle.className = "canvas-group-draft";
        document.getElementById("stage").appendChild(rectangle);
      }
      function move(e) {
        if (!start) return;
        var point = app.clientToCanvas(e.clientX, e.clientY);
        rectangle.style.left = Math.min(start.x, point.x) + "px";
        rectangle.style.top = Math.min(start.y, point.y) + "px";
        rectangle.style.width = Math.abs(start.x - point.x) + "px";
        rectangle.style.height = Math.abs(start.y - point.y) + "px";
      }
      function up(e) {
        if (!start) return;
        var point = app.clientToCanvas(e.clientX, e.clientY);
        rectangle.remove();
        app.addNodes([
          {
            id: app.generateId(),
            type: "group",
            label: "Group",
            x: Math.round(Math.min(start.x, point.x)),
            y: Math.round(Math.min(start.y, point.y)),
            width: Math.max(80, Math.round(Math.abs(start.x - point.x))),
            height: Math.max(60, Math.round(Math.abs(start.y - point.y))),
          },
        ]);
        cleanup();
      }
      function cleanup() {
        document.removeEventListener("mousedown", down, true);
        document.removeEventListener("mousemove", move, true);
        document.removeEventListener("mouseup", up, true);
        bar
          .querySelector('[data-action="draw-group"]')
          .classList.remove("active");
      }
      document.addEventListener("mousedown", down, true);
      document.addEventListener("mousemove", move, true);
      document.addEventListener("mouseup", up, true);
    }
    function update() {
      var data = app.getData();
      if (!data) return;
      var old = groups.value;
      groups.replaceChildren(new Option("Jump to group…", ""));
      data.nodes
        .filter(function (n) {
          return n.type === "group";
        })
        .forEach(function (n) {
          groups.add(new Option(n.label || "Untitled group", n.id));
        });
      groups.value = old;
      bar.querySelectorAll("[data-mutates]").forEach(function (el) {
        el.disabled = app.isReadOnly();
      });
      var values = app.getSettings();
      settings.querySelectorAll("[name]").forEach(function (input) {
        if (document.activeElement === input) return;
        if (input.type === "checkbox") input.checked = !!values[input.name];
        else if (values[input.name] !== undefined)
          input.value = values[input.name];
      });
      updateEdge();
    }
    function updateEdge() {
      edgePanel.replaceChildren();
      document.querySelectorAll(".canvas-edge-endpoint").forEach(function (el) {
        el.remove();
      });
      var data = app.getData(),
        id = app.getSelectedEdge();
      if (!data || !id) return;
      var edge = data.edges.find(function (e) {
        return e.id === id;
      });
      if (!edge) return;
      function control(label, callback, mutation) {
        var b = document.createElement("button");
        b.textContent = label;
        b.disabled = !!mutation && app.isReadOnly();
        b.onclick = callback;
        edgePanel.appendChild(b);
      }
      control("Follow start", function () {
        app.fit([edge.fromNode]);
      });
      control("Follow end", function () {
        app.fit([edge.toNode]);
      });
      control(
        "Edit label",
        function () {
          app.editEdge();
        },
        true,
      );
      control(
        "Disconnect",
        function () {
          app.deleteEdge();
        },
        true,
      );
      control(
        "Remove label",
        function () {
          app.mutate(function (data) {
            var current = data.edges.find(function (e) {
              return e.id === id;
            });
            if (current) {
              delete current.label;
              delete current.text;
            }
          });
          app.selectEdge(id);
        },
        true,
      );
      if (app.isReadOnly()) return;
      ["from", "to"].forEach(function (end) {
        var node = data.nodes.find(function (n) {
          return n.id === edge[end + "Node"];
        });
        if (!node) return;
        var side = edge[end + "Side"] || (end === "from" ? "right" : "left"),
          anchor = { x: node.x + node.width / 2, y: node.y + node.height / 2 };
        if (side === "left") anchor.x = node.x;
        if (side === "right") anchor.x = node.x + node.width;
        if (side === "top") anchor.y = node.y;
        if (side === "bottom") anchor.y = node.y + node.height;
        var handle = document.createElement("button");
        handle.className = "canvas-edge-endpoint";
        handle.setAttribute("aria-label", "Reconnect " + end + " endpoint");
        handle.style.left = anchor.x + "px";
        handle.style.top = anchor.y + "px";
        document.getElementById("stage").appendChild(handle);
        handle.addEventListener("mousedown", function (e) {
          e.preventDefault();
          e.stopPropagation();
          var moved = false;
          function move(ev) {
            moved = true;
            var p = app.clientToCanvas(ev.clientX, ev.clientY);
            handle.style.left = p.x + "px";
            handle.style.top = p.y + "px";
          }
          function up(ev) {
            document.removeEventListener("mousemove", move);
            document.removeEventListener("mouseup", up);
            if (!moved) return;
            handle.style.pointerEvents = "none";
            var target = document.elementFromPoint(ev.clientX, ev.clientY);
            var card = target && target.closest(".node[data-node-id]");
            if (!card) {
              app.mutate(function (d) {
                d.edges = d.edges.filter(function (e) {
                  return e.id !== id;
                });
              });
              return;
            }
            var targetNode = data.nodes.find(function (n) {
                return n.id === card.dataset.nodeId;
              }),
              point = app.clientToCanvas(ev.clientX, ev.clientY);
            var distances = [
              ["left", Math.abs(point.x - targetNode.x)],
              ["right", Math.abs(point.x - targetNode.x - targetNode.width)],
              ["top", Math.abs(point.y - targetNode.y)],
              ["bottom", Math.abs(point.y - targetNode.y - targetNode.height)],
            ].sort(function (a, b) {
              return a[1] - b[1];
            });
            app.mutate(function (d) {
              var e = d.edges.find(function (e) {
                return e.id === id;
              });
              e[end + "Node"] = targetNode.id;
              e[end + "Side"] = distances[0][0];
            });
            app.selectEdge(id);
          }
          document.addEventListener("mousemove", move);
          document.addEventListener("mouseup", up);
        });
      });
    }
    document
      .getElementById("viewport")
      .addEventListener("contextmenu", function (e) {
        var hit = e.target.closest(".edge-hit,.edge-label");
        if (!hit) return;
        e.preventDefault();
        var edge = hit.closest("[data-edge-id]");
        app.selectEdge(edge.dataset.edgeId);
        updateEdge();
      });
    window.addEventListener("canvas-selection-changed", updateEdge);
    app.subscribeRender(update);
    update();
    function showExport() {
      var dialog = document.getElementById("canvas-export");
      if (!dialog) {
        dialog = document.createElement("dialog");
        dialog.id = "canvas-export";
        dialog.innerHTML =
          '<form method="dialog"><h2>Export PNG</h2><label>Area <select name="area"><option value="all">Whole canvas</option><option value="viewport">Current viewport</option></select></label><label>Resolution <select name="resolution"><option value="1">1×</option><option value="2">2×</option><option value="3">3×</option></select></label><label><input name="privacy" type="checkbox"> Privacy mode (hide text)</label><label><input name="logo" type="checkbox" checked> Include Obsidian logo</label><p role="status"></p><button type="button" data-export disabled>Save PNG</button><button>Cancel</button></form>';
        document.body.appendChild(dialog);
        var previewSequence = 0,
          cached = null;
        async function preview() {
          var sequence = ++previewSequence,
            form = dialog.querySelector("form"),
            status = dialog.querySelector('[role="status"]'),
            save = dialog.querySelector("[data-export]");
          cached = null;
          save.disabled = true;
          status.textContent = "Calculating PNG size…";
          try {
            var image = await exportPNG({
              area: form.elements.area.value,
              resolution: Number(form.elements.resolution.value),
              privacy: form.elements.privacy.checked,
              logo: form.elements.logo.checked,
              previewOnly: true,
            });
            if (sequence !== previewSequence) return;
            cached = image;
            var bytes = Math.ceil(
              ((image.length - image.indexOf(",") - 1) * 3) / 4,
            );
            status.textContent =
              "Estimated PNG size: " +
              (bytes >= 1048576
                ? (bytes / 1048576).toFixed(2) + " MB"
                : (bytes / 1024).toFixed(1) + " KB");
            save.disabled = false;
          } catch (error) {
            if (sequence === previewSequence)
              status.textContent = error.message;
          }
        }
        dialog.addEventListener("change", preview);
        dialog.previewPNG = preview;
        dialog.querySelector("[data-export]").onclick = async function () {
          if (!cached) return;
          var status = dialog.querySelector('[role="status"]');
          try {
            if (window.CanvasWorkspace && window.CanvasWorkspace.perform) {
              var result = await window.CanvasWorkspace.perform("exportPNG", {
                data: cached,
              });
              status.textContent =
                result && result.cancelled
                  ? "Export cancelled."
                  : result && result.saved ? "PNG export finished." : "PNG export failed. See the workspace message for details.";
            } else
              app.sendMessage({
                type: "workspaceRequest",
                requestId: "png-" + Date.now(),
                action: "exportPNG",
                data: cached,
              });
          } catch (error) {
            status.textContent = error.message;
          }
        };
      }
      dialog.showModal();
      dialog.previewPNG();
    }
    function jumpToGroup(id) {
      var data = app.getData();
      if (!data) return;
      if (
        id &&
        data.nodes.some(function (n) {
          return n.id === id && n.type === "group";
        })
      ) {
        app.select([id]);
        app.fit([id]);
        return;
      }
      var dialog = document.getElementById("canvas-group-jump");
      if (dialog) dialog.remove();
      dialog = document.createElement("dialog");
      dialog.id = "canvas-group-jump";
      var heading = document.createElement("h2");
      heading.textContent = "Jump to group";
      dialog.appendChild(heading);
      data.nodes
        .filter(function (n) {
          return n.type === "group";
        })
        .forEach(function (n) {
          var button = document.createElement("button");
          button.textContent = n.label || "Untitled group";
          button.onclick = function () {
            app.select([n.id]);
            app.fit([n.id]);
            dialog.close();
          };
          dialog.appendChild(button);
        });
      if (dialog.children.length === 1) {
        var empty = document.createElement("p");
        empty.textContent = "This canvas has no groups.";
        dialog.appendChild(empty);
      }
      var close = document.createElement("button");
      close.textContent = "Cancel";
      close.onclick = function () {
        dialog.close();
      };
      dialog.appendChild(close);
      document.body.appendChild(dialog);
      dialog.showModal();
    }
    async function exportPNG(options) {
      var data = app.getData();
      if (!data || !data.nodes.length)
        throw new Error("Add some items before exporting.");
      var v = app.getViewport(),
        b = bounds(data.nodes),
        area =
          options.area === "viewport"
            ? {
                x: -(v.panX + v.baseOffsetX) / v.scale,
                y: -(v.panY + v.baseOffsetY) / v.scale,
                width: v.width / v.scale,
                height: v.height / v.scale,
              }
            : {
                x: b.left - 40,
                y: b.top - 40,
                width: b.right - b.left + 80,
                height: b.bottom - b.top + 80,
              };
      var factor = options.resolution || 1;
      if (
        area.width * factor > 16384 ||
        area.height * factor > 16384 ||
        area.width * area.height * factor * factor > 64000000
      )
        throw new Error(
          "Export is too large. Choose a lower resolution or current viewport.",
        );
      var canvas = document.createElement("canvas");
      canvas.width = Math.ceil(area.width * factor);
      canvas.height = Math.ceil(area.height * factor);
      var ctx = canvas.getContext("2d");
      ctx.fillStyle = "#1e1e1e";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.scale(factor, factor);
      ctx.translate(-area.x, -area.y);
      ctx.lineWidth = 2;
      var colors = {
        1: "#fb464c",
        2: "#e9973f",
        3: "#e0de71",
        4: "#44cf6e",
        5: "#53dfdd",
        6: "#a882ff",
        7: "#027aff",
        8: "#fa99cd",
      };
      function anchor(node, side) {
        return {
          x:
            side === "left"
              ? node.x
              : side === "right"
                ? node.x + node.width
                : node.x + node.width / 2,
          y:
            side === "top"
              ? node.y
              : side === "bottom"
                ? node.y + node.height
                : node.y + node.height / 2,
        };
      }
      // Test media on an isolated surface first: an unreadable cross-origin image
      // must never taint the entire PNG and prevent the user from saving it.
      function safeDraw(source, x, y, width, height) {
        try {
          var probe = document.createElement("canvas");
          probe.width = probe.height = 1;
          var probeContext = probe.getContext("2d");
          probeContext.drawImage(source, 0, 0, 1, 1);
          probeContext.getImageData(0, 0, 1, 1);
          ctx.drawImage(source, x, y, width, height);
          return true;
        } catch (_) {
          return false;
        }
      }
      async function loadExportImage(url) {
        var image = new Image();
        image.crossOrigin = "anonymous";
        return new Promise(function (resolve) {
          var timer = setTimeout(function () {
            image.onload = image.onerror = null;
            resolve(null);
          }, 3000);
          image.onload = function () {
            clearTimeout(timer);
            resolve(image);
          };
          image.onerror = function () {
            clearTimeout(timer);
            resolve(null);
          };
          image.src = url;
        });
      }
      async function backgroundImage(element) {
        if (!element) return null;
        var imageStyle = getComputedStyle(element).backgroundImage;
        var match = imageStyle.match(
          /^url\((?:"([\s\S]*)"|'([\s\S]*)'|([^)]*))\)$/,
        );
        if (!match) return null;
        return loadExportImage(match[1] || match[2] || match[3]);
      }
      for (var group of data.nodes.filter(function (n) {
        return n.type === "group";
      })) {
        ctx.save();
        ctx.fillStyle = "#292435";
        ctx.strokeStyle = colors[group.color] || group.color || "#777";
        ctx.beginPath();
        ctx.roundRect(group.x, group.y, group.width, group.height, 8);
        ctx.fill();
        ctx.stroke();
        ctx.clip();
        {
          var background = await backgroundImage(app.getNodeElement(group.id));
          if (background && background.naturalWidth) {
            if (group.backgroundStyle === "repeat") {
              // Draw one safe tile first, then repeat from the same centered origin as CSS.
              var tile = document.createElement("canvas");
              tile.width = background.naturalWidth;
              tile.height = background.naturalHeight;
              try {
                tile.getContext("2d").drawImage(background, 0, 0);
                tile.getContext("2d").getImageData(0, 0, 1, 1);
                var pattern = ctx.createPattern(tile, "repeat");
                pattern.setTransform(
                  new DOMMatrix().translate(
                    group.x + (group.width - tile.width) / 2,
                    group.y + (group.height - tile.height) / 2,
                  ),
                );
                ctx.fillStyle = pattern;
                ctx.fillRect(group.x, group.y, group.width, group.height);
              } catch (_) {}
            } else {
              var resize =
                group.backgroundStyle === "ratio" ? Math.min : Math.max;
              var backgroundRatio = resize(
                group.width / background.naturalWidth,
                group.height / background.naturalHeight,
              );
              safeDraw(
                background,
                group.x +
                  (group.width - background.naturalWidth * backgroundRatio) / 2,
                group.y +
                  (group.height - background.naturalHeight * backgroundRatio) /
                    2,
                background.naturalWidth * backgroundRatio,
                background.naturalHeight * backgroundRatio,
              );
            }
          }
        }
        if (group.label && !options.privacy) {
          ctx.fillStyle = "#ddd";
          ctx.font = "14px sans-serif";
          ctx.fillText(group.label, group.x + 12, group.y + 24);
        }
        ctx.restore();
      }
      data.edges.forEach(function (edge) {
        var from = data.nodes.find(function (n) {
            return n.id === edge.fromNode;
          }),
          to = data.nodes.find(function (n) {
            return n.id === edge.toNode;
          });
        if (!from || !to) return;
        var start = anchor(from, edge.fromSide || "right"),
          end = anchor(to, edge.toSide || "left");
        ctx.strokeStyle = colors[edge.color] || edge.color || "#888";
        ctx.beginPath();
        ctx.moveTo(start.x, start.y);
        ctx.lineTo(end.x, end.y);
        ctx.stroke();
        function arrow(point, other) {
          var angle = Math.atan2(point.y - other.y, point.x - other.x);
          ctx.beginPath();
          ctx.moveTo(point.x, point.y);
          ctx.lineTo(
            point.x - 12 * Math.cos(angle - 0.45),
            point.y - 12 * Math.sin(angle - 0.45),
          );
          ctx.moveTo(point.x, point.y);
          ctx.lineTo(
            point.x - 12 * Math.cos(angle + 0.45),
            point.y - 12 * Math.sin(angle + 0.45),
          );
          ctx.stroke();
        }
        if (edge.fromEnd === "arrow") arrow(start, end);
        if (edge.toEnd !== "none") arrow(end, start);
        if (!options.privacy && edge.label) {
          ctx.fillStyle = "#ddd";
          ctx.font = "13px sans-serif";
          ctx.fillText(
            edge.label,
            (start.x + end.x) / 2,
            (start.y + end.y) / 2,
          );
        }
      });
      for (var node of data.nodes.filter(function (n) {
        return n.type !== "group";
      })) {
        ctx.save();
        ctx.fillStyle = node.type === "group" ? "#292435" : "#252525";
        ctx.strokeStyle = colors[node.color] || node.color || "#777";
        ctx.beginPath();
        ctx.roundRect(node.x, node.y, node.width, node.height, 8);
        ctx.fill();
        ctx.stroke();
        ctx.beginPath();
        ctx.rect(node.x + 1, node.y + 1, node.width - 2, node.height - 2);
        ctx.clip();
        var element = app.getNodeElement(node.id);
        if (element) {
          var preview = element.querySelector("canvas.canvas-pdf-page, canvas");
          if (preview && preview.pdfRenderPromise) await preview.pdfRenderPromise;
          var image = element.querySelector("img");
          var video = element.querySelector("video");
          var media =
            preview && preview.width && preview.height
              ? preview
              : image && image.complete && image.naturalWidth
                ? image
                : video && video.readyState >= 2 && video.videoWidth
                  ? video
                  : null;
          if (media) {
            var mediaWidth =
                media.naturalWidth || media.videoWidth || media.width,
              mediaHeight =
                media.naturalHeight || media.videoHeight || media.height;
            var ratio = Math.min(
              node.width / mediaWidth,
              node.height / mediaHeight,
            );
            safeDraw(
              media,
              node.x + (node.width - mediaWidth * ratio) / 2,
              node.y + (node.height - mediaHeight * ratio) / 2,
              mediaWidth * ratio,
              mediaHeight * ratio,
            );
          }
        }
        var text = options.privacy
          ? ""
          : node.text ||
            node.label ||
            node.url ||
            (node.file && element && element.querySelector("canvas,video,audio,img") ? node.file.split("/").pop() : "") ||
            (element && element.querySelector(".node-content-wrap")
              ? element.querySelector(".node-content-wrap").textContent
              : node.file || "");
        ctx.font = "14px sans-serif";
        ctx.fillStyle = "#eee";
        var x = node.x + 14,
          y = node.y + 24,
          max = node.width - 28;
        String(text)
          .split(/\r?\n/)
          .forEach(function (line) {
            var words = line.split(/\s+/),
              current = "";
            words.forEach(function (word) {
              if (
                ctx.measureText(current + " " + word).width > max &&
                current
              ) {
                ctx.fillText(current, x, y);
                y += 20;
                current = word;
              } else current += (current ? " " : "") + word;
            });
            ctx.fillText(current, x, y);
            y += 20;
          });
        ctx.restore();
      }
      if (options.logo) {
        var logo = await loadExportImage(logoUri);
        if (logo)
          safeDraw(logo, area.x + 16, area.y + area.height - 56, 40, 40);
      }
      var dataUrl = canvas.toDataURL("image/png");
      if (options.previewOnly) return dataUrl;
      if (window.CanvasWorkspace && window.CanvasWorkspace.perform)
        await window.CanvasWorkspace.perform("exportPNG", { data: dataUrl });
      else
        app.sendMessage({
          type: "workspaceRequest",
          requestId: "png-" + Date.now(),
          action: "exportPNG",
          data: dataUrl,
        });
      return dataUrl;
    }
    app.exportPNG = exportPNG;
    app.showExport = showExport;
    app.jumpToGroup = jumpToGroup;
    window.CanvasControls = {
      showTools: showTools,
      showExport: showExport,
      jumpToGroup: jumpToGroup,
      exportPNG: exportPNG,
    };
    window.addEventListener("message", function (event) {
      var message = event.data;
      if (!message || message.type !== "canvasCommand") return;
      if (message.command === "tools") showTools();
      if (message.command === "export" || message.command === "exportPNG")
        showExport();
      if (message.command === "jumpToGroup") jumpToGroup(message.groupId);
    });
  }
  if (window.CanvasApp) initialize();
  else window.addEventListener("canvas-app-ready", initialize, { once: true });
})();
