(function () {
  "use strict";
  function element(tag, className, text) {
    var el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }
  function interactive(el) {
    el.classList.add("canvas-rich-interactive");
    ["pointerdown", "mousedown", "dblclick", "keydown"].forEach(
      function (event) {
        el.addEventListener(event, function (e) {
          e.stopPropagation();
        });
      },
    );
    return el;
  }
  function button(text, action) {
    var el = element("button", "canvas-content-button", text);
    el.type = "button";
    interactive(el);
    el.addEventListener("click", function (e) {
      e.preventDefault();
      e.stopPropagation();
      action();
    });
    return el;
  }
  function fileHeader(node, ctx) {
    var header = element("div", "canvas-content-header");
    header.appendChild(
      button((node.file || "File").split("/").pop(), function () {
        ctx.postMessage({
          type: node._isCanvas ? "openCanvas" : "openFile",
          path: node._filePath || node.file,
          subpath: node.subpath,
        });
      }),
    );
    return header;
  }
  function bindLinks(container, ctx) {
    container.querySelectorAll("[data-canvas-file]").forEach(function (link) {
      interactive(link);
      link.addEventListener("click", function (e) {
        e.preventDefault();
        e.stopPropagation();
        ctx.postMessage({
          type: "openFile",
          path: link.dataset.canvasFile,
          subpath: link.dataset.subpath,
        });
      });
    });
    container.querySelectorAll("[data-canvas-pdf]").forEach(function (el) {
      if (el.dataset.hydrated) return;
      el.dataset.hydrated = "true";
      renderPdf(el, {
        _mediaUri: el.dataset.canvasPdf,
        subpath: el.dataset.subpath,
      });
    });
  }
  function render(node, ctx) {
    if (node.type === "link") {
      var web = element("div", "canvas-rich-card canvas-web-card");
      var url;
      try {
        url = new URL(node.url);
        if (!["http:", "https:"].includes(url.protocol)) return null;
      } catch (_) {
        return null;
      }
      var bar = element("div", "canvas-content-header");
      bar.appendChild(
        button(url.hostname, function () {
          ctx.postMessage({ type: "openExternal", href: node.url });
        }),
      );
      var frame = interactive(element("iframe", "canvas-web-frame"));
      frame.title = node.url;
      frame.sandbox =
        "allow-scripts allow-forms allow-popups allow-same-origin";
      frame.referrerPolicy = "no-referrer";
      frame.src = node.url;
      bar.appendChild(
        button("Reload", function () {
          frame.src = node.url;
        }),
      );
      bar.appendChild(
        button("Copy URL", function () {
          ctx.postMessage({ type: "clipboardCopy", text: node.url });
        }),
      );
      var change = button("Change URL", function () {
        if (ctx.app && ctx.app.isReadOnly()) return;
        var dialog = interactive(element("dialog", "canvas-content-dialog"));
        dialog.setAttribute("aria-label", "Change URL");
        var title = element("h3", "", "Change URL"),
          input = element("input");
        input.type = "url";
        input.value = node.url;
        input.setAttribute("aria-label", "Web page URL");
        var error = element("div", "canvas-content-notice");
        dialog.append(
          title,
          input,
          error,
          button("Save URL", function () {
            var url;
            try {
              url = new URL(input.value);
              if (!["http:", "https:"].includes(url.protocol))
                throw new Error();
            } catch (_) {
              error.textContent = "Enter an HTTP or HTTPS URL.";
              return;
            }
            ctx.app.mutate(function (data) {
              var target = data.nodes.find(function (n) {
                return n.id === node.id;
              });
              if (target) target.url = url.href;
            });
            dialog.close();
            dialog.remove();
          }),
          button("Cancel", function () {
            dialog.close();
            dialog.remove();
          }),
        );
        document.body.appendChild(dialog);
        dialog.showModal();
        input.focus();
      });
      change.disabled = !!(ctx.app && ctx.app.isReadOnly());
      bar.appendChild(change);
      web.append(bar, frame);
      return web;
    }
    if (node.type !== "file") return null;
    if (!node._mediaKind && !node._isCanvas) return null;
    if (node._fileError) return null;
    var card = element("div", "canvas-rich-card");
    card.appendChild(fileHeader(node, ctx));
    if (["audio", "video"].includes(node._mediaKind)) {
      var media = interactive(element(node._mediaKind, "canvas-media-player"));
      media.controls = true;
      media.preload = "metadata";
      media.src = node._mediaUri || "";
      media.addEventListener("error", function () {
        var error = element(
          "p",
          "canvas-content-notice",
          "This format cannot be decoded by this VS Code runtime. Use the file name to open it externally.",
        );
        card.appendChild(error);
      });
      card.appendChild(media);
      return card;
    }
    if (node._mediaKind === "pdf") {
      renderPdf(card, node);
      return card;
    }
    if (node._isCanvas || node._mediaKind === "canvas") {
      renderNested(card, node, ctx);
      return card;
    }
    if (node._mediaKind === "base") {
      renderBase(card, node, ctx);
      return card;
    }
    if (node._mediaKind === "markdown") {
      var preview = element("div", "canvas-note-preview markdown-rendered");
      preview.innerHTML = node._fileHtml || "";
      if (!node._fileHtml) {
        if (ctx.app && ctx.app.renderMarkdown)
          preview.innerHTML = ctx.app.renderMarkdown(node._fileText || "");
        else preview.appendChild(element("pre", "", node._fileText || ""));
      }
      bindLinks(preview, ctx);
      if (node._subpathFound === false)
        preview.appendChild(
          element(
            "p",
            "canvas-content-notice",
            "Heading or block was not found.",
          ),
        );
      card.appendChild(preview);
      addNarrowingActions(card, node, ctx);
      card.firstChild.appendChild(
        button("Edit note", function () {
          beginNoteEdit(card, node, ctx);
        }),
      );
      var existing = getNoteSessions(ctx)[noteKey(node)];
      if (existing) beginNoteEdit(card, node, ctx);
      return card;
    }
    return null;
  }
  function addNarrowingActions(card, node, ctx) {
    var options = Array.isArray(node._subpathOptions)
      ? node._subpathOptions
      : [];
    ["heading", "block"].forEach(function (type) {
      var action = button("Narrow to " + type, function () {
        if (!ctx.app || ctx.app.isReadOnly()) return;
        var dialog = interactive(element("dialog", "canvas-content-dialog"));
        dialog.setAttribute("aria-label", "Narrow to " + type);
        dialog.appendChild(element("h3", "", "Narrow to " + type));
        var select = element("select");
        select.setAttribute(
          "aria-label",
          type === "heading" ? "Heading" : "Block",
        );
        options
          .filter(function (option) {
            return option.type === type;
          })
          .forEach(function (option) {
            var el = element("option", "", option.label);
            el.value = option.subpath;
            select.appendChild(el);
          });
        if (
          node.subpath &&
          Array.from(select.options).some(function (option) {
            return option.value === node.subpath;
          })
        )
          select.value = node.subpath;
        dialog.appendChild(select);
        if (!select.options.length)
          dialog.appendChild(
            element(
              "p",
              "canvas-content-notice",
              "No " + type + " references found in this note.",
            ),
          );
        var apply = button("Apply reference", function () {
          if (!select.value) return;
          ctx.app.mutate(function (data) {
            var target = data.nodes.find(function (n) {
              return n.id === node.id;
            });
            if (target) target.subpath = select.value;
          });
          dialog.close();
          dialog.remove();
        });
        apply.disabled = !select.options.length;
        dialog.append(
          apply,
          button("Cancel", function () {
            dialog.close();
            dialog.remove();
          }),
        );
        document.body.appendChild(dialog);
        dialog.showModal();
      });
      action.disabled = !!(ctx.app && ctx.app.isReadOnly());
      card.firstChild.appendChild(action);
    });
    var reset = button("Show entire note", function () {
      if (!ctx.app || ctx.app.isReadOnly()) return;
      ctx.app.mutate(function (data) {
        var target = data.nodes.find(function (n) {
          return n.id === node.id;
        });
        if (target) delete target.subpath;
      });
    });
    reset.disabled = !!(ctx.app && ctx.app.isReadOnly());
    card.firstChild.appendChild(reset);
  }
  var noteSessions = {};
  var notesLoaded = false;
  function noteKey(node) {
    return (node._filePath || node.file) + "::" + node.id;
  }
  function getNoteSessions(ctx) {
    if (ctx.app && ctx.app.getState) {
      var saved = ctx.app.getState() || {};
      if (saved.embeddedNoteDrafts) noteSessions = saved.embeddedNoteDrafts;
    }
    if (!notesLoaded) {
      Object.values(noteSessions).forEach(function (session) {
        session.pending = false;
      });
      notesLoaded = true;
    }
    return noteSessions;
  }
  function persistNotes(ctx) {
    if (ctx.app && ctx.app.setState)
      ctx.app.setState({ embeddedNoteDrafts: noteSessions });
  }
  function beginNoteEdit(card, node, ctx) {
    if (
      (ctx.app && ctx.app.isReadOnly()) ||
      card.querySelector(".canvas-note-editor")
    )
      return;
    var key = noteKey(node),
      sessions = getNoteSessions(ctx),
      session = sessions[key];
    if (!session) {
      session = sessions[key] = {
        baseline: JSON.parse(JSON.stringify(node)),
        draft:
          node._fileEditText === undefined
            ? node._fileText || ""
            : node._fileEditText,
        error: "",
      };
      persistNotes(ctx);
    }
    card.dataset.noteSession = key;
    var preview = card.querySelector(".canvas-note-preview"),
      editor = interactive(element("textarea", "canvas-note-editor"));
    editor.value = session.draft;
    preview.replaceWith(editor);
    editor.addEventListener("input", function () {
      session.draft = editor.value;
      session.error = "";
      persistNotes(ctx);
    });
    var actions = element("div", "canvas-note-actions"),
      status = element("span", "canvas-note-status", session.error || "");
    actions.appendChild(
      button("Save note", function () {
        if (session.pending) return;
        var savedDraft = session.draft;
        session.pending = true;
        persistNotes(ctx);
        editor.disabled = true;
        actions.querySelectorAll("button").forEach(function (button) {
          button.disabled = true;
        });
        var base = session.baseline,
          original =
            base._originalFileText === undefined
              ? base._fileText
              : base._originalFileText;
        var start = Number(base._subpathStart) || 0,
          end =
            base._subpathEnd === undefined
              ? original.length
              : Number(base._subpathEnd);
        var text = base.subpath
          ? original.slice(0, start) + savedDraft + original.slice(end)
          : savedDraft;
        var id =
          "embedded-" + Date.now() + "-" + Math.random().toString(36).slice(2);
        var listener = function (event) {
          var msg = event.data;
          if (msg.type !== "workspaceResult" || msg.requestId !== id) return;
          window.removeEventListener("message", listener);
          var current = document.querySelector(
            '[data-note-session="' + CSS.escape(key) + '"]',
          );
          if (msg.ok) {
            delete noteSessions[key];
            persistNotes(ctx);
            if (current) {
              var currentEditor = current.querySelector(".canvas-note-editor");
              if (currentEditor) {
                var result = element(
                  "div",
                  "canvas-note-preview markdown-rendered",
                  savedDraft,
                );
                currentEditor.replaceWith(result);
              }
              var controls = current.querySelector(".canvas-note-actions");
              if (controls) controls.remove();
            }
            node._fileText = savedDraft;
            node._fileEditText = savedDraft;
            node._originalFileText = text;
            if (msg.version !== undefined) node._fileVersion = msg.version;
          } else {
            session.error = msg.error || "Could not save note";
            if (noteSessions[key]) {
              noteSessions[key].error = session.error;
              noteSessions[key].pending = false;
            }
            session.pending = false;
            persistNotes(ctx);
            if (current) {
              var currentInput = current.querySelector(".canvas-note-editor");
              if (currentInput) currentInput.disabled = false;
              current
                .querySelectorAll(".canvas-note-actions button")
                .forEach(function (button) {
                  button.disabled = false;
                });
              var label = current.querySelector(".canvas-note-status");
              if (label) label.textContent = session.error;
            }
          }
        };
        window.addEventListener("message", listener);
        status.textContent = "Saving…";
        ctx.postMessage({
          type: "editEmbeddedFile",
          requestId: id,
          path: base._filePath,
          text: text,
          originalText: original,
          baseVersion: base._fileVersion,
        });
      }),
    );
    actions.appendChild(
      button("Cancel", function () {
        delete noteSessions[key];
        persistNotes(ctx);
        editor.replaceWith(preview);
        actions.remove();
      }),
    );
    actions.appendChild(status);
    card.appendChild(actions);
    if (session.pending) {
      editor.disabled = true;
      status.textContent = "Saving…";
      actions.querySelectorAll("button").forEach(function (button) {
        button.disabled = true;
      });
    }
  }
  function renderNested(card, node, ctx) {
    if (node._canvasError) {
      card.appendChild(
        element("p", "canvas-content-notice", node._canvasError),
      );
      return;
    }
    var data = node._canvasData || {},
      nodes = data.nodes || [],
      edges = data.edges || [];
    var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.classList.add("canvas-nested-preview");
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", "Embedded canvas preview");
    var minX = Math.min.apply(
        null,
        nodes
          .map(function (n) {
            return n.x;
          })
          .concat([0]),
      ),
      minY = Math.min.apply(
        null,
        nodes
          .map(function (n) {
            return n.y;
          })
          .concat([0]),
      );
    var maxX = Math.max.apply(
        null,
        nodes
          .map(function (n) {
            return n.x + n.width;
          })
          .concat([100]),
      ),
      maxY = Math.max.apply(
        null,
        nodes
          .map(function (n) {
            return n.y + n.height;
          })
          .concat([100]),
      );
    svg.setAttribute(
      "viewBox",
      [minX - 15, minY - 15, maxX - minX + 30, maxY - minY + 30].join(" "),
    );
    edges.forEach(function (edge) {
      var a = nodes.find(function (n) {
          return n.id === edge.fromNode;
        }),
        b = nodes.find(function (n) {
          return n.id === edge.toNode;
        });
      if (!a || !b) return;
      var line = document.createElementNS(svg.namespaceURI, "line");
      line.setAttribute("x1", a.x + a.width / 2);
      line.setAttribute("y1", a.y + a.height / 2);
      line.setAttribute("x2", b.x + b.width / 2);
      line.setAttribute("y2", b.y + b.height / 2);
      line.setAttribute(
        "stroke",
        /^#[0-9a-f]{3,8}$/i.test(edge.color) ? edge.color : "#9b91b0",
      );
      line.setAttribute("stroke-width", "3");
      svg.appendChild(line);
    });
    nodes.forEach(function (n) {
      var rect = document.createElementNS(svg.namespaceURI, "rect");
      ["x", "y", "width", "height"].forEach(function (k) {
        rect.setAttribute(k, n[k]);
      });
      rect.setAttribute("rx", "8");
      rect.setAttribute("fill", n.type === "group" ? "#342d4855" : "#342d48");
      rect.setAttribute("stroke", "#b2a5d0");
      svg.appendChild(rect);
      var label = document.createElementNS(svg.namespaceURI, "text");
      label.setAttribute("x", n.x + 10);
      label.setAttribute("y", n.y + 24);
      label.setAttribute("font-size", "16");
      label.setAttribute("fill", "#eee");
      label.textContent = (n.text || n.label || n.file || n.url || "")
        .split("\n")[0]
        .slice(0, Math.max(1, Math.floor(n.width / 9)));
      svg.appendChild(label);
    });
    card.appendChild(svg);
  }
  async function renderPdf(card, node) {
    var controls = element("div", "canvas-pdf-controls"),
      status = element("span", "", "Loading PDF…");
    var canvas = element("canvas", "canvas-pdf-page");
    var scroller = interactive(element("div", "canvas-pdf-scroll"));
    scroller.appendChild(canvas);
    card.append(controls, scroller);
    controls.appendChild(status);
    try {
      var config = window.CanvasContentConfig || {};
      if (!config.pdfModuleUri) throw new Error("PDF renderer is unavailable");
      var pdfjs = await import(config.pdfModuleUri);
      pdfjs.GlobalWorkerOptions.workerSrc = config.pdfWorkerUri;
      var pdf = await pdfjs.getDocument({
        url: node._mediaUri,
        isEvalSupported: false,
        cMapUrl: config.pdfAssetsUri + "cmaps/",
        cMapPacked: true,
        standardFontDataUrl: config.pdfAssetsUri + "standard_fonts/",
        wasmUrl: config.pdfAssetsUri + "wasm/",
      }).promise;
      if (!card.isConnected) {
        await pdf.destroy();
        return;
      }
      var observer = new MutationObserver(function () {
        if (!card.isConnected) {
          observer.disconnect();
          pdf.destroy().catch(function () {});
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
      var match = /(?:^#|[&])page=(\d+)/.exec(node.subpath || "");
      var pageNumber = Math.max(
          1,
          Math.min(pdf.numPages, match ? Number(match[1]) : 1),
        ),
        rendering = false;
      async function show() {
        if (rendering) return;
        rendering = true;
        try {
          status.textContent = pageNumber + " / " + pdf.numPages;
          var page = await pdf.getPage(pageNumber);
          var viewport = page.getViewport({ scale: 1.5 });
          canvas.width = viewport.width;
          canvas.height = viewport.height;
          await page.render({
            canvasContext: canvas.getContext("2d"),
            viewport: viewport,
          }).promise;
          canvas.dataset.renderedPage = String(pageNumber);
        } catch (error) {
          status.textContent = "PDF preview: " + error.message;
        } finally {
          rendering = false;
        }
      }
      controls.prepend(
        button("Previous page", function () {
          if (pageNumber > 1 && !rendering) {
            pageNumber--;
            canvas.pdfRenderPromise = show();
          }
        }),
      );
      controls.appendChild(
        button("Next page", function () {
          if (pageNumber < pdf.numPages && !rendering) {
            pageNumber++;
            canvas.pdfRenderPromise = show();
          }
        }),
      );
      canvas.pdfRenderPromise = show();
      await canvas.pdfRenderPromise;
    } catch (error) {
      status.textContent = "PDF preview: " + error.message;
    }
  }
  function renderBase(card, node, ctx) {
    var data = node._baseData || {};
    if (data.error) {
      card.appendChild(element("p", "canvas-content-notice", data.error));
      return;
    }
    var select = interactive(element("select", "canvas-base-views"));
    select.setAttribute("aria-label", "Base view");
    (data.views || []).forEach(function (view, index) {
      var option = element("option", "", view.name || "View " + (index + 1));
      option.value = index;
      select.appendChild(option);
      if (view.name === (node.subpath || "").replace(/^#/, ""))
        select.value = index;
    });
    card.firstChild.appendChild(select);
    card.firstChild.appendChild(
      button("Pin view", function () {
        if (!ctx.app || ctx.app.isReadOnly()) return;
        var view = data.views[Number(select.value)];
        if (!view) return;
        ctx.app.mutate(function (canvas) {
          var target = canvas.nodes.find(function (item) {
            return item.id === node.id;
          });
          if (target) target.subpath = "#" + view.name;
        });
      }),
    );
    var unpin = button("Show default view", function () {
      if (!ctx.app || ctx.app.isReadOnly()) return;
      ctx.app.mutate(function (canvas) {
        var target = canvas.nodes.find(function (item) {
          return item.id === node.id;
        });
        if (target) delete target.subpath;
      });
    });
    unpin.disabled = !!(ctx.app && ctx.app.isReadOnly());
    card.firstChild.appendChild(unpin);
    var search = interactive(element("input", "canvas-base-search"));
    search.placeholder = "Search results";
    search.setAttribute("aria-label", "Search base results");
    card.appendChild(search);
    var body = element("div", "canvas-base-results");
    card.appendChild(body);
    function draw() {
      body.replaceChildren();
      var view = data.views[Number(select.value)] || {};
      if (view.error) {
        body.appendChild(element("p", "canvas-content-notice", view.error));
        return;
      }
      var rows = (view.rows || []).filter(function (row) {
        return JSON.stringify(row.values)
          .toLowerCase()
          .includes(search.value.toLowerCase());
      });
      if (
        !["table", "list", "cards", "kanban"].includes(view.type || "table")
      ) {
        body.appendChild(
          element(
            "p",
            "canvas-content-notice",
            "This view layout requires an Obsidian plugin: " + view.type,
          ),
        );
        return;
      }
      if (view.type === "table" || !view.type) {
        var table = element("table", "canvas-base-table");
        var head = element("tr");
        (view.columns || []).forEach(function (column) {
          head.appendChild(element("th", "", column.name));
        });
        table.appendChild(head);
        rows.forEach(function (row) {
          var tr = element("tr");
          (view.columns || []).forEach(function (column, index) {
            var cell = element("td");
            if (index === 0)
              cell.appendChild(
                button(String(row.values[column.key] ?? row.path), function () {
                  ctx.postMessage({ type: "openFile", path: row.path });
                }),
              );
            else cell.textContent = String(row.values[column.key] ?? "");
            tr.appendChild(cell);
          });
          table.appendChild(tr);
        });
        if (view.summaries && Object.keys(view.summaries).length) {
          var footer = element("tr", "canvas-base-summary");
          (view.columns || []).forEach(function (column) {
            footer.appendChild(
              element("td", "", String(view.summaries[column.key] ?? "")),
            );
          });
          table.appendChild(footer);
        }
        body.appendChild(table);
      } else {
        body.className = "canvas-base-results canvas-base-" + view.type;
        var groups = Object.create(null);
        rows.forEach(function (row) {
          var key = view.groupBy
            ? String(
                row.groupValue ??
                  row.values[view.groupBy.property] ??
                  "Ungrouped",
              )
            : "";
          var parent = body;
          if (view.type === "kanban") {
            if (!groups[key]) {
              groups[key] = element("section", "canvas-base-column");
              groups[key].appendChild(element("h4", "", key));
              body.appendChild(groups[key]);
            }
            parent = groups[key];
          }
          var item = element("div", "canvas-base-item");
          item.appendChild(
            button(
              String(Object.values(row.values)[0] ?? row.path),
              function () {
                ctx.postMessage({ type: "openFile", path: row.path });
              },
            ),
          );
          Object.entries(row.values)
            .slice(1)
            .forEach(function (entry) {
              item.appendChild(
                element("div", "", entry[0] + ": " + String(entry[1] ?? "")),
              );
            });
          parent.appendChild(item);
        });
      }
      body.appendChild(
        element("div", "canvas-base-count", rows.length + " results"),
      );
    }
    select.addEventListener("change", draw);
    search.addEventListener("input", draw);
    draw();
  }
  function applyBackground(el, node) {
    if (!node._backgroundUri) return;
    el.style.backgroundImage =
      "url(" + JSON.stringify(node._backgroundUri) + ")";
    el.style.backgroundSize =
      node.backgroundStyle === "repeat"
        ? "auto"
        : node.backgroundStyle === "ratio"
          ? "contain"
          : "cover";
    el.style.backgroundRepeat =
      node.backgroundStyle === "repeat" ? "repeat" : "no-repeat";
    el.style.backgroundPosition = "center";
  }
  function decorateText(el, node, app) {
    if (node._contentHtml) {
      var target = el.querySelector(".node-content-wrap") || el;
      target.innerHTML =
        '<div class="markdown-rendered">' + node._contentHtml + "</div>";
    }
    bindLinks(el, { postMessage: app.sendMessage });
  }
  window.CanvasContent = {
    render: render,
    applyBackground: applyBackground,
    decorateText: decorateText,
    enrichmentKeys: [
      "_backgroundUri",
      "_baseData",
      "_contentHtml",
      "_fileEditText",
      "_fileVersion",
      "_mediaKind",
      "_mediaUri",
      "_originalFileText",
      "_subpathEnd",
      "_subpathFound",
      "_subpathStart",
      "_subpathOptions",
    ],
  };
})();
