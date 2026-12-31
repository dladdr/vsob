// @ts-check
/// <reference lib="dom" />

/**
 * Obsidian Canvas – Webview renderer
 *
 * Handles DOM rendering, pan/zoom, and editing interactions for canvas
 * nodes, edges, and groups inside a VS Code webview.
 */

(function () {
  'use strict';

  // -----------------------------------------------------------------------
  // DOM references
  // -----------------------------------------------------------------------

  const statusEl   = /** @type {HTMLElement} */ (document.getElementById('status'));
  const nodesEl    = /** @type {HTMLElement} */ (document.getElementById('nodes'));
  const groupsEl   = /** @type {HTMLElement} */ (document.getElementById('groups'));
  const edgesEl    = /** @type {SVGSVGElement} */ (document.getElementById('edges'));
  const viewportEl = /** @type {HTMLElement} */ (document.getElementById('viewport'));
  const stageEl    = /** @type {HTMLElement} */ (document.getElementById('stage'));
  const snapGuidesEl = document.getElementById('snap-guides');
  var snappingEnabled = true;
  var preferences = { readOnly: false, grid: false, gridSize: 20, showLabels: true, wheelBehavior: 'pan', dragModifier: 'alt', modifierKey: 'platform' };
  var spaceHeld = false;
  var renderSubscribers = [];
  function referenceModifier(event) {
    if (preferences.modifierKey === 'alt') return event.altKey;
    if (preferences.modifierKey === 'ctrl') return event.ctrlKey;
    if (preferences.modifierKey === 'meta') return event.metaKey;
    return event.ctrlKey || event.metaKey;
  }
  function readOnly() { return !!preferences.readOnly || !!historyPending; }

  // @ts-ignore
  const vscodeApi = acquireVsCodeApi();

  // -----------------------------------------------------------------------
  // Constants
  // -----------------------------------------------------------------------

  const PALETTE = {
    '1': '#fb464c', '2': '#e9973f', '3': '#e0de71', '4': '#44cf6e',
    '5': '#53dfdd', '6': '#a882ff', '7': '#027aff', '8': '#fa99cd',
  };
  const PALETTE_KEYS = ['0','1','2','3','4','5','6','7','8'];
  const MIN_NODE_W = 80;
  const MIN_NODE_H = 60;
  const DRAG_THRESHOLD = 3;
  const SAVE_DEBOUNCE_MS = 400;

  // -----------------------------------------------------------------------
  // Pan & zoom state
  // -----------------------------------------------------------------------

  var panX = 0, panY = 0, baseOffsetX = 0, baseOffsetY = 0, scale = 1;
  var savedState = vscodeApi.getState() || {};
  var savedViewport = savedState.viewport;
  var hasViewport = savedViewport &&
    ['panX', 'panY', 'baseOffsetX', 'baseOffsetY', 'scale'].every(function(key) {
      return Number.isFinite(savedViewport[key]);
    }) && savedViewport.scale > 0;
  if (hasViewport) {
    panX = savedViewport.panX;
    panY = savedViewport.panY;
    baseOffsetX = savedViewport.baseOffsetX;
    baseOffsetY = savedViewport.baseOffsetY;
    scale = savedViewport.scale;
  }
  var isPanning = false;
  var panStart = { x: 0, y: 0, panX: 0, panY: 0 };

  // -----------------------------------------------------------------------
  // Editing state
  // -----------------------------------------------------------------------

  /** @type {{ nodes: any[], edges: any[] } | null} */
  var canvasData = null;
  var nodeElMap = new Map();   // id -> DOM element
  var edgeElMap = new Map();   // id -> SVG <g>

  var mode = 'idle'; // idle | panning | dragging | resizing | connecting | editing | selecting
  var selectedNodeIds = new Set();
  var selectedEdgeId = null;
  var dragState = null;    // { startMX, startMY, nodeStarts: Map<id, {x,y}>, moved }
  var resizeState = null;  // { nodeId, handle, startMX, startMY, oX, oY, oW, oH }
  var connectState = null; // { fromNodeId, fromSide, tempPath }
  var selectBoxState = null; // { startMX, startMY, startCX, startCY, el }

  var toolbarEl = null;
  var colorPickerEl = null;
  var resizeHandlesEl = null;
  var connectionPortsEl = null;
  var selectionBoundsEl = null;
  var multiToolbarEl = null;
  var multiColorPickerEl = null;
  var edgeToolbarEl = null;
  var edgeColorPickerEl = null;
  var saveTimeout = null;
  var sourceData = null;
  var importedNodeSources = new Map();
  var documentVersion = null;
  var inFlight = null;
  var checkpoints = [];
  var deferredRender = null;
  var requestSequence = 0;
  var syncConflict = false;
  var pendingRefresh = false;
  var flushRequests = new Set();
  var publicFlushWaiters = [];
  var saveDocumentPending = false;
  var svgDefs = null;
  var markerCache = new Map();

  // -----------------------------------------------------------------------
  // Coordinate helpers
  // -----------------------------------------------------------------------

  function clientToCanvas(cx, cy) {
    var rect = viewportEl.getBoundingClientRect();
    return {
      x: (cx - rect.left - panX - baseOffsetX) / scale,
      y: (cy - rect.top  - panY - baseOffsetY) / scale,
    };
  }

  function assignOwn(target) {
    for (var i = 1; i < arguments.length; i++) {
      if (!arguments[i]) continue;
      var source = arguments[i];
      Object.keys(source).forEach(function(key) {
        Object.defineProperty(target, key, { value: source[key], enumerable: true, writable: true, configurable: true });
      });
    }
    return target;
  }

  function generateId() {
    var arr = new Uint8Array(16);
    crypto.getRandomValues(arr);
    return Array.from(arr, function(b) { return b.toString(16).padStart(2, '0'); }).join('');
  }

  // -----------------------------------------------------------------------
  // Save
  // -----------------------------------------------------------------------

  function cleanCanvas() {
    if (!canvasData) return null;
    var clean = assignOwn({}, canvasData);
    var originals = new Map(((sourceData && sourceData.nodes) || []).map(function(n) { return [n.id, n]; }));
    clean.nodes = canvasData.nodes.map(function(n) { return stripEnrichment(n, 'nodes', originals); });
    clean.edges = canvasData.edges.map(function(n) { return stripEnrichment(n, 'edges'); });
    return clean;
  }

  function scheduleSave() {
    if (syncConflict) { vscodeApi.setState(assignOwn({}, vscodeApi.getState() || {}, { recoveryDraft: cleanCanvas() })); return; }
    if (saveTimeout) clearTimeout(saveTimeout);
    saveTimeout = setTimeout(flushSave, SAVE_DEBOUNCE_MS);
    if (pendingRefresh && mode === 'idle') refreshMergedCanvas();
  }

  function gestureActive() {
    return mode === 'dragging' || mode === 'resizing' || mode === 'connecting';
  }

  function persistenceData() {
    var data = cleanCanvas();
    // The renderer needs arrays even on an empty file. Don't put these
    // defaults into document history just because Save or Undo was pressed.
    if (data && sourceData) {
      if (!sourceData.nodes && !data.nodes.length) delete data.nodes;
      if (!sourceData.edges && !data.edges.length) delete data.edges;
    }
    return data;
  }

  // Keep each completed gesture as one workspace edit, even when the host is
  // still building previews for a previous edit. Typing remains debounced.
  function commitEdit() {
    if (!canvasData || readOnly()) return;
    if (syncConflict) { scheduleSave(); return; }
    if (inFlight) {
      var data = persistenceData();
      var previous = checkpoints.length ? checkpoints[checkpoints.length - 1] : inFlight.data;
      if (!window.CanvasSync.equal(previous, data)) checkpoints.push(data);
    }
    flushSave();
  }

  function needsFlush() {
    return saveDocumentPending || flushRequests.size || publicFlushWaiters.length || checkpoints.length;
  }

  function continueAfterAck() {
    if (needsFlush()) { flushSave(); completeFlush(); }
    else if (!gestureActive() && hasLocalDraft()) scheduleSave();
  }

  function flushSave(saveDocument) {
    if (saveDocument === true) saveDocumentPending = true;
    if (saveTimeout) clearTimeout(saveTimeout);
    saveTimeout = null;
    if (gestureActive()) return;
    if (pendingRefresh && mode === 'idle' && !syncConflict) refreshMergedCanvas();
    if (!canvasData || syncConflict || inFlight || readOnly()) return;
    var current = persistenceData();
    while (checkpoints.length && window.CanvasSync.equal(checkpoints[0], sourceData)) checkpoints.shift();
    var clean = checkpoints.shift() || current;
    var persist = saveDocumentPending && !checkpoints.length && window.CanvasSync.equal(clean, current);
    if (!persist && window.CanvasSync.equal(clean, sourceData)) return;
    var requestId = ++requestSequence;
    // Legacy/test bridges have no revision protocol; production sends a version.
    if (documentVersion !== null) inFlight = { requestId: requestId, data: clean };
    var type = persist ? 'saveDocument' : 'updateCanvas';
    if (persist) saveDocumentPending = false;
    vscodeApi.postMessage({ type: type, data: clean, baseVersion: documentVersion, requestId: requestId });
  }

  var historyQueue = Promise.resolve(), historyPending = null;
  function finishHistory(ok) {
    if (!historyPending) return;
    var pending = historyPending; historyPending = null;
    clearTimeout(pending.timer); pending.resolve(ok);
  }
  function requestHistory(direction) {
    historyQueue = historyQueue.then(async function() {
      if (!canvasData || readOnly()) return false;
      if (!(await window.CanvasApp.flush())) return false;
      if (saveTimeout) clearTimeout(saveTimeout);
      saveTimeout = null;
      // Old harnesses have no host revision protocol.
      if (documentVersion === null) { vscodeApi.postMessage({ type:'history', direction:direction }); return true; }
      return new Promise(function(resolve) {
        var requestId = ++requestSequence;
        historyPending = { requestId:requestId, resolve:resolve, timer:setTimeout(function() {
          finishHistory(false);
          if (canvasData && !syncConflict) refreshMergedCanvas();
          statusEl.textContent = 'Undo/redo did not complete. Try again.';
          completeFlush();
        }, 10000) };
        vscodeApi.postMessage({ type:'history', direction:direction, requestId:requestId });
      });
    });
    return historyQueue;
  }

  function completeFlush() {
    if (inFlight || historyPending || (gestureActive() && !syncConflict)) return;
    var ok = !!canvasData && !syncConflict;
    publicFlushWaiters.splice(0).forEach(function(resolve) { resolve(ok); });
    flushRequests.forEach(function(id) { vscodeApi.postMessage({ type: 'flushComplete', requestId: id, conflict: !ok }); });
    flushRequests.clear();
  }

  var enrichmentKeys = new Set(['_filePath', '_fileUri', '_debugSearch', '_isImage', '_imageDataUri', '_imageMeta', '_fileError', '_isCanvas', '_canvasData', '_fileText', '_canvasError', '_fileHtml']);
  function stripEnrichment(obj, collection, originals) {
    if (window.CanvasContent && window.CanvasContent.enrichmentKeys) window.CanvasContent.enrichmentKeys.forEach(function(key) { enrichmentKeys.add(key); });
    if (collection === 'edges') return assignOwn({}, obj);
    var original = importedNodeSources.get(obj.id) || (originals ? originals.get(obj.id) :
      sourceData && (sourceData.nodes || []).find(function(n) { return n.id === obj.id; }));
    var out = {};
    Object.keys(obj).forEach(function(k) {
      if (!enrichmentKeys.has(k)) Object.defineProperty(out, k, { value: obj[k], enumerable: true, writable: true, configurable: true });
      else if (original && Object.prototype.hasOwnProperty.call(original, k)) out[k] = original[k];
    });
    return out;
  }

  var conflictNotice = null;
  function showConflict(paths, saveRejected, preserveNotice, latestData) {
    if (!preserveNotice || !conflictNotice) conflictNotice = {paths:paths, saveRejected:saveRejected};
    paths = conflictNotice.paths; saveRejected = conflictNotice.saveRejected;
    syncConflict = true;
    checkpoints = [];
    saveDocumentPending = false;
    vscodeApi.setState(assignOwn({}, vscodeApi.getState() || {}, { recoveryDraft: cleanCanvas() }));
    statusEl.textContent = (saveRejected ? 'Unable to save canvas (' : 'Canvas changed elsewhere (') + paths.join(', ') + '). Your draft is preserved. ';
    var recover = document.createElement('button');
    recover.textContent = 'Copy draft';
    recover.onclick = function() { vscodeApi.postMessage({ type: 'clipboardCopy', text: JSON.stringify(cleanCanvas(), null, 2) }); };
    var reload = document.createElement('button');
    reload.textContent = 'Load latest';
    reload.onclick = function() {
      syncConflict = false;
      inFlight = deferredRender = null;
      pendingRefresh = false;
      stageEl.querySelectorAll('.node-text-editor, .group-label-editor, .edge-label-editor').forEach(function(el) { el.remove(); });
      mode = 'idle';
      document.body.classList.remove('canvas-gesture');
      vscodeApi.setState(assignOwn({}, vscodeApi.getState() || {}, { recoveryDraft: null }));
      importedNodeSources.clear();
      renderCanvas({ data: JSON.parse(JSON.stringify(latestData || sourceData)), sourceData: sourceData });
    };
    statusEl.append(recover, reload);
  }

  function refreshMergedCanvas() {
    pendingRefresh = false;
    var current = canvasData;
    var selected = Array.from(selectedNodeIds);
    renderCanvas({ data: current, sourceData: sourceData });
    selectNodes(selected.filter(function(id) { return !!findNode(id); }));
  }

  function findNode(id) {
    if (!canvasData) return null;
    return canvasData.nodes.find(function(n) { return n.id === id; }) || null;
  }

  // -----------------------------------------------------------------------
  // Message handling
  // -----------------------------------------------------------------------

  window.addEventListener('message', function(event) {
    var message = event.data;
    if (!message) return;
    if (message.type === 'settingsChanged') { setSettings(message.settings || {}); return; }
    if (message.type === 'flushRequest') { flushRequests.add(message.requestId); flushSave(); completeFlush(); return; }
    if (message.type === 'snappingChanged') {
      snappingEnabled = message.enabled;
      clearSnapGuides();
      return;
    }
    // Paste response from extension host (for canvas mode cross-canvas paste)
    if (message.type === 'clipboardContent') {
      doPaste(message.text);
      return;
    }
    if (message.type !== 'render' && message.type !== 'saved' && message.type !== 'saveRejected' && message.type !== 'historyApplied') return;
    var historyAck = message.type === 'historyApplied' && historyPending && historyPending.requestId === message.requestId;
    var saveAck = inFlight && message.requestId === inFlight.requestId && (message.type === 'saved' || message.type === 'saveRejected');
    // Dirty-state events and preview watchers can echo our own workspace edit
    // before its acknowledgement. Only the acknowledgement identifies the
    // right base for edits made since the request was sent.
    if (message.type === 'render' && inFlight && message.model && !message.model.error) {
      if (!deferredRender || message.version >= deferredRender.version) deferredRender = message;
      return;
    }
    if (saveAck && deferredRender) {
      if (deferredRender.version > message.version || (message.geometryOnly && deferredRender.version === message.version)) {
        message = assignOwn({}, message, { version: deferredRender.version, model: deferredRender.model });
      }
      deferredRender = null;
    }
    if (typeof message.version === 'number' && documentVersion !== null && message.version < documentVersion) {
      if (saveAck) { inFlight = null; flushSave(); completeFlush(); }
      if (historyAck) { finishHistory(!message.reason); completeFlush(); }
      return;
    }
    if (message.type === 'saved' && message.geometryOnly && !message.model) {
      if (!saveAck) return;
      // The host verified the exact snapshot. Leave the live DOM (including
      // web frames, active editors and any subsequent moves) untouched.
      documentVersion = message.version;
      sourceData = inFlight.data;
      inFlight = null;
      continueAfterAck();
      return;
    }
    if (!message.model || message.model.error) {
      if (saveTimeout) clearTimeout(saveTimeout);
      saveTimeout = null;
      inFlight = deferredRender = null;
      checkpoints = [];
      saveDocumentPending = pendingRefresh = false;
      if (typeof message.version === 'number') documentVersion = message.version;
      if (hasLocalDraft()) vscodeApi.setState(assignOwn({}, vscodeApi.getState() || {}, { recoveryDraft: cleanCanvas() }));
      canvasData = null;
      stageEl.querySelectorAll('.node-text-editor, .group-label-editor, .edge-label-editor').forEach(function(el) { el.remove(); });
      mode = 'idle';
      document.body.classList.remove('canvas-gesture');
      renderCanvas(message.model);
      var stored = (vscodeApi.getState() || {}).recoveryDraft;
      if (stored) { var copy = document.createElement('button'); copy.textContent = 'Copy draft'; copy.onclick = function() { vscodeApi.postMessage({ type: 'clipboardCopy', text: JSON.stringify(stored, null, 2) }); }; statusEl.appendChild(copy); }
      if (historyAck) finishHistory(false);
      completeFlush();
      return;
    }
    var incoming = message.model.sourceData || message.model.data;
    var hadCanvas = !!canvasData;
    var base = sourceData;
    if (saveAck) {
      if (message.type === 'saved') base = inFlight.data;
      inFlight = null;
    }
    var merged = canvasData && base ? window.CanvasSync.merge(base, persistenceData(), incoming) : { data: incoming, conflicts: [] };
    if (checkpoints.length && !window.CanvasSync.equal(base, incoming)) {
      // Apply disjoint external edits to queued steps too. An obsolete
      // intermediate step must never overwrite a conflicting external edit.
      checkpoints = checkpoints.map(function(step) { return window.CanvasSync.merge(base, step, incoming); })
        .filter(function(step) { return !step.conflicts.length; }).map(function(step) { return step.data; });
    }
    sourceData = JSON.parse(JSON.stringify(incoming));
    if (message.type === 'saved') (sourceData.nodes || []).forEach(function(n) { importedNodeSources.delete(n.id); });
    if (typeof message.version === 'number') documentVersion = message.version;
    var recoverable = (vscodeApi.getState() || {}).recoveryDraft;
    if (!hadCanvas && recoverable) {
      if (window.CanvasSync.equal(recoverable, incoming)) vscodeApi.setState(assignOwn({}, vscodeApi.getState() || {}, { recoveryDraft:null }));
      else merged = { data: recoverable, conflicts: ['recovered draft'] };
    }
    // Recovery and delete/edit conflicts can retain raw nodes absent from the host snapshot.
    // Keep their reserved-looking fields before adding preview enrichment.
    var hostNodes = new Map((message.model.data.nodes || []).map(function(n) { return [n.id, n]; }));
    (merged.data.nodes || []).forEach(function(n) {
      if (!hostNodes.has(n.id)) importedNodeSources.set(n.id, JSON.parse(JSON.stringify(n)));
    });
    if (window.CanvasContent && window.CanvasContent.enrichmentKeys) window.CanvasContent.enrichmentKeys.forEach(function(key) { enrichmentKeys.add(key); });
    // Carry enrichment onto merged raw fields, never onto the persistence snapshot.
    var enriched = assignOwn({}, merged.data, { nodes: (merged.data.nodes || []).map(function(n) {
      var hostNode = hostNodes.get(n.id);
      var result = assignOwn({}, n);
      if (hostNode) enrichmentKeys.forEach(function(key) { if (Object.prototype.hasOwnProperty.call(hostNode, key)) result[key] = hostNode[key]; });
      return result;
    }), edges: merged.data.edges || [] });
    if (canvasData && mode === 'editing') {
      stageEl.querySelectorAll('[data-edit-node-id], [data-edit-edge-id]').forEach(function(editor) {
        var collection = editor.dataset.editEdgeId ? 'edges' : 'nodes';
        var id = editor.dataset.editEdgeId || editor.dataset.editNodeId;
        var before = canvasData[collection].find(function(n) { return n.id === id; });
        var after = enriched[collection].find(function(n) { return n.id === id; });
        var field = editor.dataset.editField;
        function value(entity) { return entity && (entity[field] || (collection === 'edges' ? entity.text : '') || ''); }
        if (before && !after) { editor.remove(); mode = 'idle'; return; }
        if (before && after && value(before) !== value(after) && editor.acceptRemoteValue) editor.acceptRemoteValue(value(after));
      });
      ['nodes', 'edges'].forEach(function(collection) {
        var previous = new Map(canvasData[collection].map(function(n) { return [n.id, n]; }));
        enriched[collection] = enriched[collection].map(function(next) { var existing = previous.get(next.id); if (existing) { Object.keys(existing).forEach(function(key) { if (!Object.prototype.hasOwnProperty.call(next, key)) delete existing[key]; }); assignOwn(existing, next); return existing; } return next; });
      });
    }
    if (syncConflict || merged.conflicts.length || message.type === 'saveRejected') {
      canvasData = enriched;
      showConflict(merged.conflicts.length ? merged.conflicts : [message.reason || 'save rejected'], message.type === 'saveRejected', syncConflict && !merged.conflicts.length && message.type !== 'saveRejected', message.model.data);
      if (historyAck) finishHistory(false);
      completeFlush();
      return;
    }
    // Rendering consults readOnly() when it creates resize handles, toolbars
    // and embedded controls. Release the temporary history lock first.
    if (historyAck) finishHistory(!message.reason);
    if (mode === 'editing' || gestureActive()) {
      // Editor references were updated above. Gestures track IDs, so they can
      // use the merged nodes directly, including any removed properties.
      canvasData = enriched;
      pendingRefresh = true;
    } else renderCanvas({ data: enriched, sourceData: sourceData });
    if (historyAck && message.reason) statusEl.textContent = message.reason;
    if (message.type === 'saved' || historyAck) continueAfterAck();
  });

  document.addEventListener('click', function(e) { if (e.target.closest('[data-action="tools"]')) return; if (readOnly() && e.target.closest('#node-toolbar,#multi-toolbar,#edge-toolbar,#color-picker,#multi-color-picker,#edge-color-picker,#connect-context-menu')) { e.preventDefault();e.stopImmediatePropagation(); } },true);
  installPublicApi();
  vscodeApi.postMessage({ type: 'ready' });

  // -----------------------------------------------------------------------
  // Pan & zoom
  // -----------------------------------------------------------------------

  viewportEl.addEventListener('mousedown', function(event) {
    // Middle mouse button — pan
    if (event.button === 1 || event.button === 2 || (event.button === 0 && spaceHeld)) {
      event.preventDefault();
      isPanning = true;
      panStart = { x: event.clientX, y: event.clientY, panX: panX, panY: panY };
      document.body.classList.add('is-panning');
      return;
    }
    if (event.button !== 0) return;
    var target = /** @type {HTMLElement} */ (event.target);
    if (target.closest('.canvas-rich-interactive')) return;
    if (referenceModifier(event) && target.closest('a[href],.node-canvas-clickable,.node-md-clickable,.node-link-clickable')) return;

    // If editing, clicking outside the textarea should finish editing
    if (mode === 'editing') {
      var ta = stageEl.querySelector('.node-text-editor');
      if (ta && !ta.contains(target)) ta.blur();
      return;
    }

    // Check if clicking on toolbar/color picker
    if (target.closest('#node-toolbar') || target.closest('#color-picker') || target.closest('#multi-toolbar') || target.closest('#multi-color-picker') || target.closest('#edge-toolbar') || target.closest('#edge-color-picker')) return;

    // Check for edge click (SVG hit-area)
    var edgeHit = target.closest('.edge-hit');
    if (edgeHit) {
      var edgeGroup = edgeHit.closest('.edge-group[data-edge-id]');
      if (edgeGroup) { selectEdge(edgeGroup.dataset.edgeId); event.preventDefault(); return; }
    }

    // Check for connection port
    var portEl = target.closest('.connection-port');
    var handleEl = target.closest('.resize-handle');
    var nodeEl = target.closest('.node[data-node-id]');
    // Finish a pending rename, layout or keyboard edit separately from the
    // next gesture. The selection change made by this press belongs to it.
    if (nodeEl && event.detail <= 1 && saveTimeout && documentVersion !== null && mode === 'idle') commitEdit();
    if (portEl) { startConnect(event, portEl); return; }

    // Check for resize handle
    if (handleEl) { startResize(event, handleEl); return; }

    // Check for node (including groups)
    if (nodeEl) {
      // For groups, only respond to clicks on border/label, not interior
      if (nodeEl.classList.contains('node-group')) {
        if (!isClickOnGroupBorderOrLabel(event, nodeEl)) {
          // Click is inside group interior — treat as background
          deselectAll();
          startBoxSelect(event);
          event.preventDefault();
          return;
        }
      }
      startDrag(event, nodeEl);
      return;
    }

    // Background click — start box selection
    deselectAll();
    startBoxSelect(event);
    event.preventDefault();
  });

  window.addEventListener('mousemove', function(event) {
    if (isPanning) {
      if (Math.abs(event.clientX-panStart.x)+Math.abs(event.clientY-panStart.y)>3) hideConnectContextMenu();
      panX = panStart.panX + (event.clientX - panStart.x);
      panY = panStart.panY + (event.clientY - panStart.y);
      applyTransform();
      return;
    }
    if (mode === 'selecting') { onBoxSelectMove(event); return; }
    if (mode === 'dragging') { onDragMove(event); return; }
    if (mode === 'resizing') { onResizeMove(event); return; }
    if (mode === 'connecting') { onConnectMove(event); return; }
  });

  window.addEventListener('mouseup', function(event) {
    if (isPanning) {
      isPanning = false;
      document.body.classList.remove('is-panning');
      return;
    }
    if (mode === 'selecting') { onBoxSelectEnd(event); return; }
    if (mode === 'dragging') { onDragEnd(event); return; }
    if (mode === 'resizing') { onResizeEnd(event); return; }
    if (mode === 'connecting') { onConnectEnd(event); return; }
  });

  window.addEventListener('keyup', function(event) { if (event.code === 'Space') spaceHeld = false; });
  window.addEventListener('blur', function() {
    spaceHeld = false;
    isPanning = false;
    document.body.classList.remove('is-panning');
    if (mode === 'dragging') onDragEnd({ shiftKey: false });
    if (mode === 'resizing') onResizeEnd();
    if (mode === 'connecting') endConnection(false);
    clearSnapGuides();
  });

  viewportEl.addEventListener('wheel', function(event) {
    if (event.target.closest && event.target.closest('.canvas-rich-interactive') && !(event.ctrlKey || event.metaKey || spaceHeld)) return;
    var scrollTarget = event.target.closest && event.target.closest('.node-preview, .node-content-wrap');
    if (!spaceHeld && !(event.ctrlKey || event.metaKey) && scrollTarget && scrollTarget.scrollHeight > scrollTarget.clientHeight && selectedNodeIds.size > 0 && scrollTarget.closest('.node.node-selected')) return;
    event.preventDefault();
    if (event.ctrlKey || event.metaKey || spaceHeld || preferences.wheelBehavior === 'zoom') {
      var zoomDelta = -event.deltaY * 0.01;
      var nextScale = clamp(scale * (1 + zoomDelta), 0.25, 2.5);
      if (nextScale === scale) return;
      var rect = viewportEl.getBoundingClientRect();
      var cx = event.clientX - rect.left, cy = event.clientY - rect.top;
      var worldX = (cx - (panX + baseOffsetX)) / scale;
      var worldY = (cy - (panY + baseOffsetY)) / scale;
      scale = nextScale;
      panX = cx - worldX * scale - baseOffsetX;
      panY = cy - worldY * scale - baseOffsetY;
    } else {
      panX -= event.shiftKey ? event.deltaY : event.deltaX;
      panY -= event.shiftKey ? event.deltaX : event.deltaY;
    }
    applyTransform();
  }, { passive: false });

  // Double-click to create node
  viewportEl.addEventListener('dblclick', function(event) {
    if (mode === 'editing' || readOnly()) return;
    var target = /** @type {HTMLElement} */ (event.target);
    if (target.closest('.canvas-rich-interactive')) return;
    var edgeTarget = target.closest('.edge-hit, .edge-label');
    if (edgeTarget) { var eg = edgeTarget.closest('[data-edge-id]'); if (eg) { selectEdge(eg.dataset.edgeId); editEdgeLabel(); } return; }
    if (target.closest('.node[data-node-id]')) {
      var nodeEl = target.closest('.node[data-node-id]');
      // Skip group interior double-clicks
      if (nodeEl.classList.contains('node-group') && !isClickOnGroupBorderOrLabel(event, nodeEl)) {
        // Treat as background double-click
        var pos2 = clientToCanvas(event.clientX, event.clientY);
        createNode(pos2.x - 130, pos2.y - 30);
        return;
      }
      var nid = nodeEl.dataset.nodeId;
      var nd = findNode(nid);
      if (selectedNodeIds.size <= 1) {
        if (nd && nd.type === 'text') startTextEdit(nid);
        else if (nd && nd.type === 'group') startGroupLabelEdit(nid);
      }
      return;
    }
    // Double-click on background → create node
    var pos = clientToCanvas(event.clientX, event.clientY);
    createNode(pos.x - 130, pos.y - 30);
  });

  // Right-click context menu on background
  viewportEl.addEventListener('contextmenu', function(event) {
    var target = /** @type {HTMLElement} */ (event.target);
    if (target.closest('.node[data-node-id]') || target.closest('.edge-hit')) return;
    event.preventDefault();
    hideConnectContextMenu();
    var pos = clientToCanvas(event.clientX, event.clientY);

    var menu = document.createElement('div');
    menu.id = 'connect-context-menu';
    menu.innerHTML =
      '<div class="context-menu-item" data-action="add-card">Add card</div>' +
      '<div class="context-menu-item" data-action="add-group">Add group</div>' +
      '<div class="context-menu-item" data-action="tools">Canvas tools…</div>';
    menu.style.left = event.clientX + 'px';
    menu.style.top = event.clientY + 'px';
    document.body.appendChild(menu);

    function cleanup() { menu.remove(); window.removeEventListener('mousedown', onOutside); }
    function onOutside(e) { if (!menu.contains(e.target)) cleanup(); }
    setTimeout(function() { window.addEventListener('mousedown', onOutside); }, 0);

    menu.addEventListener('click', function(e) {
      var item = /** @type {HTMLElement} */ (e.target).closest('[data-action]');
      if (!item) return;
      cleanup();
      if (item.dataset.action === 'add-card') createNode(pos.x - 130, pos.y - 30);
      else if (item.dataset.action === 'add-group') createGroup(pos.x - 200, pos.y - 150);
      else if (item.dataset.action === 'tools' && window.CanvasApp.showTools) window.CanvasApp.showTools();
    });
  });

  // Ctrl+click for opening files/links (existing behavior)
  nodesEl.addEventListener('click', function(event) {
    var target = /** @type {HTMLElement} */ (event.target);
    if (target.closest('a[href]')) event.preventDefault();
    if (!referenceModifier(event)) return;
    var anchor = target.closest('a[href]');
    if (anchor) {
      var href = anchor.getAttribute('href') || '';
      if (/^https?:\/\//i.test(href)) { event.preventDefault(); vscodeApi.postMessage({ type: 'openExternal', href: href }); return; }
    }
    var canvasTarget = target.closest('.node-canvas-clickable');
    if (canvasTarget) { vscodeApi.postMessage({ type: 'openCanvas', path: canvasTarget.dataset.canvasPath }); return; }
    var mdTarget = target.closest('.node-md-clickable');
    if (mdTarget) { vscodeApi.postMessage({ type: 'openFile', path: mdTarget.dataset.mdPath }); return; }
    var linkTarget = target.closest('.node-link-clickable');
    if (linkTarget) { vscodeApi.postMessage({ type: 'openExternal', href: linkTarget.dataset.url }); }
  });

  // -----------------------------------------------------------------------
  // Node selection
  // -----------------------------------------------------------------------

  function refreshNodeOrder() {
    if(!canvasData)return;
    canvasData.nodes.forEach(function(node,index){var el=nodeElMap.get(node.id);if(el)el.style.zIndex=String(index+1);});
  }
  function bringCardToFront(nodeId) {
    if (!canvasData) return;
    var node=findNode(nodeId); if(!node||node.type==='group')return;
    var el=nodeElMap.get(nodeId);
    if(readOnly()||syncConflict){if(el)el.style.zIndex='2147483646';return;}
    if(canvasData.nodes[canvasData.nodes.length-1]!==node) {
      canvasData.nodes=canvasData.nodes.filter(function(n){return n.id!==nodeId;}).concat([node]);
      scheduleSave();
    }
    // Updating ranks keeps the pressed DOM subtree attached, so the browser can
    // deliver click/double-click and preserve focus on native content controls.
    refreshNodeOrder();
  }

  function selectNode(nodeId, additive) {
    if (!additive) deselectAll();
    selectedNodeIds.add(nodeId);
    bringCardToFront(nodeId);
    var el = nodeElMap.get(nodeId);
    if (el) el.classList.add('node-selected');
    updateSelectionUI();
  }

  function selectNodes(ids) {
    deselectAll();
    ids.forEach(function(id) {
      selectedNodeIds.add(id);
      var el = nodeElMap.get(id);
      if (el) el.classList.add('node-selected');
    });
    updateSelectionUI();
  }

  function deselectAll() {
    selectedNodeIds.forEach(function(id) {
      var el = nodeElMap.get(id);
      if (el) el.classList.remove('node-selected');
    });
    selectedNodeIds.clear();
    refreshNodeOrder();
    deselectEdge();
    hideToolbar();
    hideResizeHandles();
    hideConnectionPorts();
    hideSelectionBounds();
    hideMultiToolbar();
    window.dispatchEvent(new Event('canvas-selection-changed'));
  }

  function updateSelectionUI() {
    window.dispatchEvent(new Event('canvas-selection-changed'));
    if (selectedNodeIds.size === 1) {
      var singleId = selectedNodeIds.values().next().value;
      showToolbar(singleId);
      showResizeHandles(singleId);
      showConnectionPorts(singleId);
      hideSelectionBounds();
    } else if (selectedNodeIds.size > 1) {
      hideToolbar();
      hideResizeHandles();
      hideConnectionPorts();
      showSelectionBounds();
      showMultiToolbar();
    } else {
      hideToolbar();hideResizeHandles();hideConnectionPorts();hideSelectionBounds();hideMultiToolbar();
    }
  }

  function showSelectionBounds() {
    if (!selectionBoundsEl) {
      selectionBoundsEl = document.createElement('div');
      selectionBoundsEl.id = 'selection-bounds';
      stageEl.appendChild(selectionBoundsEl);
    }
    updateSelectionBounds();
    selectionBoundsEl.style.display = 'block';
  }

  function hideSelectionBounds() {
    if (selectionBoundsEl) { selectionBoundsEl.style.display = 'none'; }
  }

  function updateSelectionBounds() {
    if (!selectionBoundsEl || selectedNodeIds.size < 2) return;
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    selectedNodeIds.forEach(function(id) {
      var n = findNode(id);
      if (!n) return;
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + n.width);
      maxY = Math.max(maxY, n.y + n.height);
    });
    if (!Number.isFinite(minX)) return;
    var pad = 8;
    selectionBoundsEl.style.left = (minX - pad) + 'px';
    selectionBoundsEl.style.top = (minY - pad) + 'px';
    selectionBoundsEl.style.width = (maxX - minX + pad * 2) + 'px';
    selectionBoundsEl.style.height = (maxY - minY + pad * 2) + 'px';
  }

  // -----------------------------------------------------------------------
  // Multi-selection toolbar
  // -----------------------------------------------------------------------

  function createMultiToolbar() {
    if (multiToolbarEl) return;
    multiToolbarEl = document.createElement('div');
    multiToolbarEl.id = 'multi-toolbar';
    multiToolbarEl.style.display = 'none';
    multiToolbarEl.innerHTML =
      '<button class="toolbar-btn" data-action="delete" title="Delete all"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg></button>' +
      '<button class="toolbar-btn" data-action="color" title="Color all"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="7" r="1.5" fill="currentColor" stroke="none"/><circle cx="7" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="17" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="9" cy="16" r="1.5" fill="currentColor" stroke="none"/><circle cx="15" cy="16" r="1.5" fill="currentColor" stroke="none"/></svg></button>';
    stageEl.appendChild(multiToolbarEl);

    multiToolbarEl.addEventListener('click', function(e) {
      var btn = /** @type {HTMLElement} */ (e.target).closest('[data-action]');
      if (!btn || selectedNodeIds.size < 2) return;
      e.stopPropagation();
      var action = btn.dataset.action;
      if (action === 'delete') deleteSelectedNodes();
      else if (action === 'color') toggleMultiColorPicker();
    });
  }

  function createMultiColorPicker() {
    if (multiColorPickerEl) return;
    multiColorPickerEl = document.createElement('div');
    multiColorPickerEl.id = 'multi-color-picker';
    multiColorPickerEl.className = 'color-picker-popup';
    multiColorPickerEl.style.display = 'none';

    PALETTE_KEYS.forEach(function(key) {
      var swatch = document.createElement('div');
      swatch.className = 'color-swatch';
      swatch.dataset.color = key;
      if (key === '0') {
        swatch.classList.add('color-swatch-clear');
        swatch.title = 'No color';
      } else {
        swatch.style.background = PALETTE[key];
        swatch.title = 'Color ' + key;
      }
      multiColorPickerEl.appendChild(swatch);
    });
    stageEl.appendChild(multiColorPickerEl);

    multiColorPickerEl.addEventListener('click', function(e) {
      var swatch = /** @type {HTMLElement} */ (e.target).closest('.color-swatch');
      if (!swatch) return;
      e.stopPropagation();
      applyColorToMultiple(swatch.dataset.color);
      hideMultiColorPicker();
    });
  }

  function showMultiToolbar() {
    createMultiToolbar();
    multiToolbarEl.style.display = 'flex';
    positionMultiToolbar();
  }

  function hideMultiToolbar() {
    if (multiToolbarEl) multiToolbarEl.style.display = 'none';
    hideMultiColorPicker();
  }

  function positionMultiToolbar() {
    if (!multiToolbarEl || !selectionBoundsEl) return;
    var left = parseFloat(selectionBoundsEl.style.left) || 0;
    var top = parseFloat(selectionBoundsEl.style.top) || 0;
    var width = parseFloat(selectionBoundsEl.style.width) || 0;
    multiToolbarEl.style.left = (left + width / 2) + 'px';
    multiToolbarEl.style.top = (top - 12) + 'px';
  }

  function toggleMultiColorPicker() {
    createMultiColorPicker();
    if (multiColorPickerEl.style.display !== 'none') { hideMultiColorPicker(); return; }
    multiColorPickerEl.style.display = 'flex';
    // Position above the multi toolbar
    var left = parseFloat(multiToolbarEl.style.left) || 0;
    var top = parseFloat(multiToolbarEl.style.top) || 0;
    multiColorPickerEl.style.left = left + 'px';
    multiColorPickerEl.style.top = (top - 38) + 'px';
  }

  function hideMultiColorPicker() {
    if (multiColorPickerEl) multiColorPickerEl.style.display = 'none';
  }

  function applyColorToMultiple(colorKey) {
    if (readOnly()) return;
    selectedNodeIds.forEach(function(id) {
      var node = findNode(id);
      if (!node) return;
      if (colorKey === '0') delete node.color;
      else node.color = PALETTE_KEYS.indexOf(colorKey) > 6 ? PALETTE[colorKey] : colorKey;
      // Re-render in place
      var oldEl = nodeElMap.get(id);
      if (oldEl) {
        var newEl = renderNode(node);
        newEl.dataset.nodeId = id;
        oldEl.parentElement.replaceChild(newEl, oldEl);
        nodeElMap.set(id, newEl);
        newEl.classList.add('node-selected');
      }
    });
    updateSelectionBounds();
    positionMultiToolbar();
    scheduleSave();
  }

  // Back-compat helper
  function getSelectedNodeId() {
    if (selectedNodeIds.size === 1) return selectedNodeIds.values().next().value;
    return null;
  }

  // -----------------------------------------------------------------------
  // Edge selection & toolbar
  // -----------------------------------------------------------------------

  function selectEdge(edgeId) {
    deselectAll();
    deselectEdge();
    selectedEdgeId = edgeId;
    var g = edgeElMap.get(edgeId);
    if (g) g.classList.add('edge-selected');
    showEdgeToolbar(edgeId);
    window.dispatchEvent(new Event('canvas-selection-changed'));
  }

  function deselectEdge() {
    if (selectedEdgeId) {
      var g = edgeElMap.get(selectedEdgeId);
      if (g) g.classList.remove('edge-selected');
    }
    selectedEdgeId = null;
    hideEdgeToolbar();
  }

  function findEdge(id) {
    if (!canvasData) return null;
    return canvasData.edges.find(function(e) { return e.id === id; }) || null;
  }

  function createEdgeToolbar() {
    if (edgeToolbarEl) return;
    edgeToolbarEl = document.createElement('div');
    edgeToolbarEl.id = 'edge-toolbar';
    edgeToolbarEl.style.display = 'none';
    edgeToolbarEl.innerHTML =
      '<button class="toolbar-btn" data-action="delete" title="Delete edge"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg></button>' +
      '<button class="toolbar-btn" data-action="color" title="Color"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="7" r="1.5" fill="currentColor" stroke="none"/><circle cx="7" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="17" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="9" cy="16" r="1.5" fill="currentColor" stroke="none"/><circle cx="15" cy="16" r="1.5" fill="currentColor" stroke="none"/></svg></button>' +
      '<button class="toolbar-btn" data-action="direction" title="Arrow direction"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M15 6l6 6-6 6"/></svg></button>' +
      '<button class="toolbar-btn" data-action="label" title="Edit label"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7V4h16v3M9 20h6M12 4v16"/></svg></button>';
    stageEl.appendChild(edgeToolbarEl);

    edgeToolbarEl.addEventListener('click', function(e) {
      var btn = /** @type {HTMLElement} */ (e.target).closest('[data-action]');
      if (!btn || !selectedEdgeId) return;
      e.stopPropagation();
      var action = btn.dataset.action;
      if (action === 'delete') deleteSelectedEdge();
      else if (action === 'color') toggleEdgeColorPicker();
      else if (action === 'direction') cycleEdgeDirection();
      else if (action === 'label') editEdgeLabel();
    });
  }

  function showEdgeToolbar(edgeId) {
    createEdgeToolbar();
    var edge = findEdge(edgeId);
    if (!edge) return;
    edgeToolbarEl.style.display = 'flex';
    positionEdgeToolbar(edge);
  }

  function positionEdgeToolbar(edge) {
    if (!edgeToolbarEl) return;
    var from = findNode(edge.fromNode), to = findNode(edge.toNode);
    if (!from || !to) return;
    var start = getAnchor(from, edge.fromSide || 'right');
    var end = getAnchor(to, edge.toSide || 'left');
    var mid = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
    edgeToolbarEl.style.left = mid.x + 'px';
    edgeToolbarEl.style.top = (mid.y - 24) + 'px';
  }

  function hideEdgeToolbar() {
    if (edgeToolbarEl) edgeToolbarEl.style.display = 'none';
    hideEdgeColorPicker();
  }

  function deleteSelectedEdge() {
    if (readOnly()) return;
    if (!selectedEdgeId || !canvasData) return;
    var eid = selectedEdgeId;
    deselectEdge();
    canvasData.edges = canvasData.edges.filter(function(e) { return e.id !== eid; });
    var g = edgeElMap.get(eid);
    if (g) g.remove();
    edgeElMap.delete(eid);
    scheduleSave();
  }

  function cycleEdgeDirection() {
    if (readOnly()) return;
    var edge = findEdge(selectedEdgeId);
    if (!edge) return;
    // Cycle: forward (default) → backward → both → none → forward
    var fromEnd = edge.fromEnd || 'none';
    var toEnd = edge.toEnd === undefined ? 'arrow' : edge.toEnd;
    if (fromEnd === 'none' && toEnd === 'arrow') {
      // forward → backward
      edge.fromEnd = 'arrow'; edge.toEnd = 'none';
    } else if (fromEnd === 'arrow' && toEnd === 'none') {
      // backward → both
      edge.fromEnd = 'arrow'; edge.toEnd = 'arrow';
    } else if (fromEnd === 'arrow' && toEnd === 'arrow') {
      // both → none
      edge.fromEnd = 'none'; edge.toEnd = 'none';
    } else {
      // none → forward
      delete edge.fromEnd; delete edge.toEnd;
    }
    reRenderEdge(edge);
    scheduleSave();
  }

  function editEdgeLabel() {
    if (readOnly()) return;
    var edge = findEdge(selectedEdgeId);
    if (!edge) return;
    var from = findNode(edge.fromNode), to = findNode(edge.toNode);
    if (!from || !to) return;
    var start = getAnchor(from, edge.fromSide || 'right');
    var end = getAnchor(to, edge.toSide || 'left');
    var mid = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };

    mode = 'editing';
    hideEdgeToolbar();
    var input = document.createElement('input');
    input.type = 'text';
    input.className = 'edge-label-editor';
    input.value = edge.label || edge.text || '';
    var originalLabel = input.value;
    input.dataset.editEdgeId = edge.id; input.dataset.editField = 'label';
    input.acceptRemoteValue = function(value) { input.value = value; originalLabel = value; };
    input.addEventListener('input', function() { edge.label = input.value; scheduleSave(); });
    input.style.left = mid.x + 'px';
    input.style.top = mid.y + 'px';
    stageEl.appendChild(input);
    input.focus();
    input.select();

    function finish() {
      document.removeEventListener('mousedown', outside, true);
      if (!input.parentElement) return;
      var val = input.value.trim();
      if (val) { edge.label = val; } else { delete edge.label; delete edge.text; }
      input.remove();
      mode = 'idle';
      reRenderEdge(edge);
      selectEdge(edge.id);
      scheduleSave();
    }
    // VS Code can temporarily move focus to handle native clipboard commands.
    // Finish on an actual outside click, as the text-card editor does.
    function outside(event) {
      if (!input.contains(event.target)) finish();
    }
    document.addEventListener('mousedown', outside, true);
    input.addEventListener('keydown', function(e) {
      if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); finish(); }
      if (!((e.ctrlKey || e.metaKey) && ['c','x','v','a'].includes(e.key.toLowerCase()))) e.stopPropagation();
    });
  }

  function reRenderEdge(edge) {
    var g = edgeElMap.get(edge.id);
    var wasSelected = g && g.classList.contains('edge-selected');
    if (g) g.remove();
    edgeElMap.delete(edge.id);
    renderSingleEdge(edge);
    if (wasSelected) {
      var newG = edgeElMap.get(edge.id);
      if (newG) newG.classList.add('edge-selected');
    }
  }

  // Edge color picker
  function createEdgeColorPicker() {
    if (edgeColorPickerEl) return;
    edgeColorPickerEl = document.createElement('div');
    edgeColorPickerEl.id = 'edge-color-picker';
    edgeColorPickerEl.className = 'color-picker-popup';
    edgeColorPickerEl.style.display = 'none';
    PALETTE_KEYS.forEach(function(key) {
      var swatch = document.createElement('div');
      swatch.className = 'color-swatch';
      swatch.dataset.color = key;
      if (key === '0') { swatch.classList.add('color-swatch-clear'); swatch.title = 'No color'; }
      else { swatch.style.background = PALETTE[key]; swatch.title = 'Color ' + key; }
      edgeColorPickerEl.appendChild(swatch);
    });
    stageEl.appendChild(edgeColorPickerEl);

    edgeColorPickerEl.addEventListener('click', function(e) {
      var swatch = /** @type {HTMLElement} */ (e.target).closest('.color-swatch');
      if (!swatch || !selectedEdgeId) return;
      e.stopPropagation();
      var edge = findEdge(selectedEdgeId);
      if (!edge) return;
      var c = swatch.dataset.color;
      if (c === '0') delete edge.color;
      else edge.color = PALETTE_KEYS.indexOf(c) > 6 ? PALETTE[c] : c;
      reRenderEdge(edge);
      selectEdge(edge.id);
      hideEdgeColorPicker();
      scheduleSave();
    });
  }

  function toggleEdgeColorPicker() {
    createEdgeColorPicker();
    if (edgeColorPickerEl.style.display !== 'none') { hideEdgeColorPicker(); return; }
    if (!edgeToolbarEl) return;
    edgeColorPickerEl.style.display = 'flex';
    edgeColorPickerEl.style.left = edgeToolbarEl.style.left;
    var top = parseFloat(edgeToolbarEl.style.top) || 0;
    edgeColorPickerEl.style.top = (top - 38) + 'px';
  }

  function hideEdgeColorPicker() {
    if (edgeColorPickerEl) edgeColorPickerEl.style.display = 'none';
  }

  // -----------------------------------------------------------------------
  // Box selection
  // -----------------------------------------------------------------------

  function startBoxSelect(event) {
    var pos = clientToCanvas(event.clientX, event.clientY);
    var el = document.createElement('div');
    el.id = 'select-box';
    stageEl.appendChild(el);
    mode = 'selecting';
    selectBoxState = { startMX: event.clientX, startMY: event.clientY, startCX: pos.x, startCY: pos.y, el: el, moved: false };
  }

  function getNodesInRect(x1, y1, x2, y2) {
    var ids = [];
    if (canvasData) {
      canvasData.nodes.forEach(function(n) {
        if (n.type === 'group') {
          // Groups: must be fully contained
          if (n.x >= x1 && n.y >= y1 && n.x + n.width <= x2 && n.y + n.height <= y2) ids.push(n.id);
        } else {
          // Other nodes: any overlap
          if (n.x + n.width > x1 && n.x < x2 && n.y + n.height > y1 && n.y < y2) ids.push(n.id);
        }
      });
    }
    return ids;
  }

  function onBoxSelectMove(event) {
    if (!selectBoxState) return;
    var dx = event.clientX - selectBoxState.startMX;
    var dy = event.clientY - selectBoxState.startMY;
    if (!selectBoxState.moved && Math.abs(dx) + Math.abs(dy) < DRAG_THRESHOLD) return;
    selectBoxState.moved = true;

    var cur = clientToCanvas(event.clientX, event.clientY);
    var x1 = Math.min(selectBoxState.startCX, cur.x), y1 = Math.min(selectBoxState.startCY, cur.y);
    var x2 = Math.max(selectBoxState.startCX, cur.x), y2 = Math.max(selectBoxState.startCY, cur.y);
    selectBoxState.el.style.left = x1 + 'px';
    selectBoxState.el.style.top = y1 + 'px';
    selectBoxState.el.style.width = (x2 - x1) + 'px';
    selectBoxState.el.style.height = (y2 - y1) + 'px';
    selectBoxState.el.style.display = 'block';

    // Live preview: highlight nodes inside the rect
    var previewIds = getNodesInRect(x1, y1, x2, y2);
    var previewSet = new Set(previewIds);

    // Remove preview from nodes no longer in rect
    if (selectBoxState.previewIds) {
      selectBoxState.previewIds.forEach(function(id) {
        if (!previewSet.has(id)) {
          var el = nodeElMap.get(id);
          if (el) el.classList.remove('node-selected');
        }
      });
    }
    // Add preview to new nodes
    previewIds.forEach(function(id) {
      var el = nodeElMap.get(id);
      if (el) el.classList.add('node-selected');
    });
    selectBoxState.previewIds = previewSet;

    // Show bounding box preview if 2+ nodes
    if (previewIds.length >= 2) {
      selectedNodeIds = previewSet; // temporarily set for updateSelectionBounds
      showSelectionBounds();
      selectedNodeIds = new Set(); // reset
    } else {
      hideSelectionBounds();
    }
  }

  function onBoxSelectEnd(event) {
    if (!selectBoxState) { mode = 'idle'; return; }
    var wasMoved = selectBoxState.moved;
    var el = selectBoxState.el;

    // Clear preview highlights
    if (selectBoxState.previewIds) {
      selectBoxState.previewIds.forEach(function(id) {
        var nodeEl = nodeElMap.get(id);
        if (nodeEl) nodeEl.classList.remove('node-selected');
      });
    }
    hideSelectionBounds();

    if (wasMoved) {
      var cur = clientToCanvas(event.clientX, event.clientY);
      var x1 = Math.min(selectBoxState.startCX, cur.x), y1 = Math.min(selectBoxState.startCY, cur.y);
      var x2 = Math.max(selectBoxState.startCX, cur.x), y2 = Math.max(selectBoxState.startCY, cur.y);
      var ids = getNodesInRect(x1, y1, x2, y2);
      if (ids.length > 0) selectNodes(ids);
    }
    el.remove();
    selectBoxState = null;
    mode = 'idle';
  }

  // -----------------------------------------------------------------------
  // Copy / Paste
  // -----------------------------------------------------------------------

  window.addEventListener('keydown', function(event) {
    if (mode === 'editing' || /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName)) return;
    if (event.code === 'Space') { spaceHeld = true; event.preventDefault(); }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') { event.preventDefault(); if (canvasData) selectNodes(canvasData.nodes.map(function(n) { return n.id; })); return; }
    if (event.shiftKey && event.code === 'Digit1') { event.preventDefault(); fitNodes(); return; }
    if (event.shiftKey && event.code === 'Digit2') { event.preventDefault(); fitNodes(Array.from(selectedNodeIds)); return; }
    if (!readOnly() && ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key) && selectedNodeIds.size) { event.preventDefault(); var amount = event.shiftKey ? 10 : 1; publicMutate(function(data) { var moveIds = new Set(selectedNodeIds); selectedNodeIds.forEach(function(id) { var group=findNode(id);if(group&&group.type==='group')getNodesContainedIn(group).forEach(function(child){moveIds.add(child);}); }); data.nodes.forEach(function(n) { if (moveIds.has(n.id)) { n.x += event.key === 'ArrowRight' ? amount : event.key === 'ArrowLeft' ? -amount : 0; n.y += event.key === 'ArrowDown' ? amount : event.key === 'ArrowUp' ? -amount : 0; } }); }); return; }
    if ((event.key === 'Delete' || event.key === 'Backspace') && selectedEdgeId) { event.preventDefault(); deleteSelectedEdge(); return; }

    // Delete selected nodes
    if ((event.key === 'Delete' || event.key === 'Backspace') && selectedNodeIds.size > 0) {
      event.preventDefault();
      deleteSelectedNodes();
      return;
    }
  });

  function getSelectionClipData() {
    if (!canvasData || selectedNodeIds.size === 0) return null;

    // Collect selected nodes; for groups, also include fully-contained children
    var allIds = new Set(selectedNodeIds);
    selectedNodeIds.forEach(function(id) {
      var n = findNode(id);
      if (n && n.type === 'group') {
        getNodesContainedIn(n).forEach(function(cid) { allIds.add(cid); });
      }
    });

    var selNodes = canvasData.nodes.filter(function(n) { return allIds.has(n.id); }).map(function(n) { return stripEnrichment(n, 'nodes'); });
    var selEdges = canvasData.edges.filter(function(e) {
      return allIds.has(e.fromNode) && allIds.has(e.toNode);
    }).map(function(edge) { return stripEnrichment(edge, 'edges'); });

    return JSON.stringify({ _vsob: true, nodes: selNodes, edges: selEdges });
  }

  // -----------------------------------------------------------------------
  // VS Code forwards keydowns from the window even if preventDefault was
  // called. Handle canvas commands once, before they bubble out of the frame.
  // -----------------------------------------------------------------------

  document.addEventListener('keydown', function(e) {
    if (!(e.metaKey || e.ctrlKey) || e.altKey || !canvasData) return;
    var key = e.key.toLowerCase();
    if (key === 's' && !e.shiftKey && !preferences.readOnly) {
      e.preventDefault();
      e.stopPropagation();
      historyQueue.then(function() { flushSave(true); });
    } else if ((key === 'z' || key === 'y') && !e.target.closest('input,textarea,select,[contenteditable="true"]')) {
      e.preventDefault();
      e.stopPropagation();
      if (!preferences.readOnly) requestHistory(key === 'y' || e.shiftKey ? 'redo' : 'undo');
    }
  }, true);

  document.addEventListener('keydown', function(e) {
    if (!(e.metaKey || e.ctrlKey)) return;
    var key = e.key.toLowerCase();
    if (key !== 'c' && key !== 'x' && key !== 'v') return;

    // Native text controls (including group names and dialogs) own their clipboard.
    if (mode === 'editing' || e.target.closest('input,textarea,select,[contenteditable="true"]')) return;

    // Canvas mode
    e.preventDefault();
    if (key === 'c' && selectedNodeIds.size > 0) {
      var clipData = getSelectionClipData();
      if (clipData) {
        // Write to system clipboard via extension host
        vscodeApi.postMessage({ type: 'clipboardCopy', text: clipData });
      }
    } else if (key === 'x' && selectedNodeIds.size > 0) {
      var clipData = getSelectionClipData();
      if (clipData) {
        vscodeApi.postMessage({ type: 'clipboardCopy', text: clipData });
      }
      deleteSelectedNodes();
    } else if (key === 'v') {
      // Request system clipboard from extension host
      vscodeApi.postMessage({ type: 'clipboardPasteRequest' });
    }
  });

  function validClipboardGraph(data) {
    if (!data || !Array.isArray(data.nodes) || (data.edges !== undefined && !Array.isArray(data.edges))) return false;
    var ids=new Set(),edgeIds=new Set();
    var nodesValid=data.nodes.every(function(n) {
      if(!n||typeof n!=='object'||Array.isArray(n)||typeof n.id!=='string'||!n.id||ids.has(n.id)||!['text','file','link','group'].includes(n.type))return false;
      ids.add(n.id);
      if(!['x','y','width','height'].every(function(k){return typeof n[k]==='number'&&Number.isFinite(n[k]);})||n.width<=0||n.height<=0)return false;
      if(n.type==='file'&&typeof n.file!=='string'||n.type==='link'&&typeof n.url!=='string'||n.type==='text'&&typeof n.text!=='string')return false;
      return ['label','color','subpath','background'].every(function(k){return n[k]===undefined||typeof n[k]==='string';})&&(n.backgroundStyle===undefined||['cover','ratio','repeat'].includes(n.backgroundStyle));
    });
    return nodesValid&&(data.edges||[]).every(function(e){
      if(!e||typeof e!=='object'||Array.isArray(e)||typeof e.id!=='string'||!e.id||edgeIds.has(e.id)||!ids.has(e.fromNode)||!ids.has(e.toNode))return false;
      edgeIds.add(e.id);
      return ['fromSide','toSide'].every(function(k){return e[k]===undefined||['top','bottom','left','right'].includes(e[k]);})&&['fromEnd','toEnd'].every(function(k){return e[k]===undefined||['none','arrow'].includes(e[k]);})&&['color','label','text'].every(function(k){return e[k]===undefined||typeof e[k]==='string';});
    });
  }

  function doPaste(text) {
    if (readOnly()) return;
    if (!canvasData) return;
    var parsed;
    try { parsed = JSON.parse(text); } catch (_) {}
    if (parsed && typeof parsed==='object' && Object.prototype.hasOwnProperty.call(parsed,'nodes')) {
      if(!validClipboardGraph(parsed)){if(!syncConflict)statusEl.textContent='Invalid canvas clipboard data';return;}
      if(!parsed.nodes.length)return;
    } else {
      if (!text || !text.trim()) return;
      parsed = { nodes: [{ id: generateId(), type: /^https?:\/\/\S+$/i.test(text.trim()) ? 'link' : 'text', text: text, url: text.trim(), x: 0, y: 0, width: 260, height: 160 }], edges: [] };
    }
    if (!validClipboardGraph(parsed)) return;

    // Compute the bounding center of the copied nodes
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    parsed.nodes.forEach(function(n) {
      var nx = n.x || 0, ny = n.y || 0, nw = n.width || 200, nh = n.height || 100;
      if (nx < minX) minX = nx;
      if (ny < minY) minY = ny;
      if (nx + nw > maxX) maxX = nx + nw;
      if (ny + nh > maxY) maxY = ny + nh;
    });
    var srcCenterX = (minX + maxX) / 2;
    var srcCenterY = (minY + maxY) / 2;

    // Paste at viewport center
    var rect = viewportEl.getBoundingClientRect();
    var viewCenter = clientToCanvas(rect.left + rect.width / 2, rect.top + rect.height / 2);
    var dx = viewCenter.x - srcCenterX;
    var dy = viewCenter.y - srcCenterY;

    // Generate new IDs and shift positions
    var idMap = new Map();
    var newNodes = parsed.nodes.map(function(n) {
      var newId = generateId();
      idMap.set(n.id,newId);
      return assignOwn({}, n, { id: newId, x: Math.round((n.x || 0) + dx), y: Math.round((n.y || 0) + dy) });
    });
    var newEdges = (parsed.edges || []).map(function(e) {
      if (!idMap.has(e.fromNode) || !idMap.has(e.toNode)) return null;
      return assignOwn({}, e, { id: generateId(), fromNode: idMap.get(e.fromNode), toNode: idMap.get(e.toNode) });
    }).filter(Boolean);

    // Add to canvas
    newNodes.forEach(function(n) {
      importedNodeSources.set(n.id, JSON.parse(JSON.stringify(n)));
      canvasData.nodes.push(n);
      var el = renderNode(n);
      el.dataset.nodeId = n.id;
      nodesEl.appendChild(el);
      nodeElMap.set(n.id, el);
    });
    newEdges.forEach(function(e) {
      canvasData.edges.push(e);
      renderSingleEdge(e);
    });

    // Select only the non-group pasted nodes (groups select on full containment)
    var selectableIds = newNodes.filter(function(n) { return n.type !== 'group'; }).map(function(n) { return n.id; });
    selectNodes(selectableIds);
    scheduleSave();
  }

  // -----------------------------------------------------------------------
  // Floating toolbar
  // -----------------------------------------------------------------------

  function createToolbar() {
    if (toolbarEl) return;
    toolbarEl = document.createElement('div');
    toolbarEl.id = 'node-toolbar';
    toolbarEl.style.display = 'none';
    toolbarEl.innerHTML =
      '<button class="toolbar-btn" data-action="delete" title="Delete"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg></button>' +
      '<button class="toolbar-btn" data-action="color" title="Color"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="7" r="1.5" fill="currentColor" stroke="none"/><circle cx="7" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="17" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="9" cy="16" r="1.5" fill="currentColor" stroke="none"/><circle cx="15" cy="16" r="1.5" fill="currentColor" stroke="none"/></svg></button>' +
      '<button class="toolbar-btn" data-action="edit" title="Edit text"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M12 8l4 4-6 6H7v-3l5-5z"/></svg></button>';
    stageEl.appendChild(toolbarEl);

    toolbarEl.addEventListener('click', function(e) {
      var btn = /** @type {HTMLElement} */ (e.target).closest('[data-action]');
      var sid = getSelectedNodeId();
      if (!btn || !sid) return;
      e.stopPropagation();
      var action = btn.dataset.action;
      if (action === 'delete') deleteSelectedNodes();
      else if (action === 'edit') {
        var nd = findNode(sid);
        if (nd && nd.type === 'group') startGroupLabelEdit(sid);
        else startTextEdit(sid);
      }
      else if (action === 'color') toggleColorPicker();
    });
  }

  function showToolbar(nodeId) {
    createToolbar();
    var node = findNode(nodeId);
    if (!node) return;
    toolbarEl.style.display = 'flex';
    positionToolbar(node);
  }

  function positionToolbar(node) {
    if (!toolbarEl) return;
    toolbarEl.style.left = (node.x + node.width / 2) + 'px';
    var label = node.type === 'group' && nodeElMap.get(node.id)?.querySelector('.group-label');
    toolbarEl.style.top = (node.y - 12 - (label ? label.offsetHeight + 4 : 0)) + 'px';
  }

  function hideToolbar() {
    if (toolbarEl) toolbarEl.style.display = 'none';
    hideColorPicker();
  }

  // -----------------------------------------------------------------------
  // Color picker
  // -----------------------------------------------------------------------

  function createColorPicker() {
    if (colorPickerEl) return;
    colorPickerEl = document.createElement('div');
    colorPickerEl.id = 'color-picker';
    colorPickerEl.style.display = 'none';

    // Clear (no color) + 8 palette colors
    PALETTE_KEYS.forEach(function(key) {
      var swatch = document.createElement('div');
      swatch.className = 'color-swatch';
      swatch.dataset.color = key;
      if (key === '0') {
        swatch.classList.add('color-swatch-clear');
        swatch.title = 'No color';
      } else {
        swatch.style.background = PALETTE[key];
        swatch.title = 'Color ' + key;
      }
      colorPickerEl.appendChild(swatch);
    });

    stageEl.appendChild(colorPickerEl);

    colorPickerEl.addEventListener('click', function(e) {
      var swatch = /** @type {HTMLElement} */ (e.target).closest('.color-swatch');
      var sid = getSelectedNodeId();
      if (!swatch || !sid) return;
      e.stopPropagation();
      applyColorToNode(sid, swatch.dataset.color);
      hideColorPicker();
    });
  }

  function toggleColorPicker() {
    createColorPicker();
    if (colorPickerEl.style.display !== 'none') { hideColorPicker(); return; }
    var sid = getSelectedNodeId();
    if (!sid) return;
    var node = findNode(sid);
    if (!node) return;
    colorPickerEl.style.display = 'flex';
    colorPickerEl.style.left = (node.x + node.width / 2) + 'px';
    colorPickerEl.style.top = (node.y - 50) + 'px';
  }

  function hideColorPicker() {
    if (colorPickerEl) colorPickerEl.style.display = 'none';
  }

  function applyColorToNode(nodeId, colorKey) {
    if (readOnly()) return;
    var node = findNode(nodeId);
    if (!node) return;
    if (colorKey === '0') {
      delete node.color;
    } else {
      node.color = PALETTE_KEYS.indexOf(colorKey) > 6 ? PALETTE[colorKey] : colorKey;
    }
    // Re-render node in place
    var oldEl = nodeElMap.get(nodeId);
    if (oldEl) {
      var newEl = renderNode(node);
      newEl.dataset.nodeId = nodeId;
      oldEl.parentElement.replaceChild(newEl, oldEl);
      nodeElMap.set(nodeId, newEl);
    }
    selectNode(nodeId);
    scheduleSave();
  }

  // -----------------------------------------------------------------------
  // Node deletion
  // -----------------------------------------------------------------------

  function deleteSelectedNodes() {
    if (readOnly()) return;
    if (selectedNodeIds.size === 0 || !canvasData) return;
    // For groups: only delete the group itself, not contained nodes
    var toDelete = new Set(selectedNodeIds);
    deselectAll();

    var removedEdges = canvasData.edges.filter(function(e) { return toDelete.has(e.fromNode) || toDelete.has(e.toNode); });
    canvasData.edges = canvasData.edges.filter(function(e) { return !toDelete.has(e.fromNode) && !toDelete.has(e.toNode); });
    canvasData.nodes = canvasData.nodes.filter(function(n) { return !toDelete.has(n.id); });

    toDelete.forEach(function(id) {
      var el = nodeElMap.get(id);
      if (el) el.remove();
      nodeElMap.delete(id);
    });
    removedEdges.forEach(function(e) {
      var eg = edgeElMap.get(e.id);
      if (eg) eg.remove();
      edgeElMap.delete(e.id);
    });

    scheduleSave();
  }

  // -----------------------------------------------------------------------
  // Node creation
  // -----------------------------------------------------------------------

  function createNode(x, y) {
    if (readOnly()) return;
    if (!canvasData) return;
    var node = {
      id: generateId(),
      type: 'text',
      x: Math.round(x),
      y: Math.round(y),
      width: 260,
      height: 60,
      text: '',
    };
    canvasData.nodes.push(node);

    var el = renderNode(node);
    el.dataset.nodeId = node.id;
    nodesEl.appendChild(el);
    nodeElMap.set(node.id, el);

    selectNode(node.id);
    startTextEdit(node.id);
    scheduleSave();
  }

  function createGroup(x, y) {
    if (readOnly()) return;
    if (!canvasData) return;
    var node = {
      id: generateId(),
      type: 'group',
      x: Math.round(x),
      y: Math.round(y),
      width: 400,
      height: 300,
      label: '',
    };
    canvasData.nodes.push(node);

    var el = renderNode(node);
    el.dataset.nodeId = node.id;
    nodesEl.appendChild(el);
    nodeElMap.set(node.id, el);

    selectNode(node.id);
    startGroupLabelEdit(node.id);
    scheduleSave();
  }

  function isClickOnGroupBorderOrLabel(event, groupEl) {
    // Check if click is on the label
    var target = /** @type {HTMLElement} */ (event.target);
    if (target.closest('.group-label')) return true;

    // Check if click is near the border (within 10px of any edge)
    var pos = clientToCanvas(event.clientX, event.clientY);
    var nodeId = groupEl.dataset.nodeId;
    var node = findNode(nodeId);
    if (!node) return false;
    var borderZone = 10;
    var x = pos.x, y = pos.y;
    var nx = node.x, ny = node.y, nx2 = nx + node.width, ny2 = ny + node.height;
    // Inside the node bounds?
    if (x < nx - borderZone || x > nx2 + borderZone || y < ny - borderZone || y > ny2 + borderZone) return false;
    // Near any edge?
    return (x < nx + borderZone || x > nx2 - borderZone || y < ny + borderZone || y > ny2 - borderZone);
  }

  function getNodesContainedIn(groupNode) {
    // Returns IDs of non-group nodes fully inside the group bounds
    if (!canvasData) return [];
    var ids = [];
    var gx = groupNode.x, gy = groupNode.y, gx2 = gx + groupNode.width, gy2 = gy + groupNode.height;
    canvasData.nodes.forEach(function(n) {
      if (n.id === groupNode.id) return;
      if (n.x >= gx && n.y >= gy && n.x + n.width <= gx2 && n.y + n.height <= gy2) {
        ids.push(n.id);
      }
    });
    return ids;
  }

  function startGroupLabelEdit(nodeId) {
    if (readOnly()) return;
    var node = findNode(nodeId);
    if (!node || node.type !== 'group') return;
    mode = 'editing';
    hideToolbar();

    var input = document.createElement('input');
    input.type = 'text';
    input.className = 'group-label-editor';
    input.value = node.label || '';
    var originalLabel = input.value;
    var label = nodeElMap.get(nodeId)?.querySelector('.group-label');
    if (label) { input.style.width = Math.max(200, label.offsetWidth) + 'px'; label.style.visibility = 'hidden'; }
    input.dataset.editNodeId = nodeId; input.dataset.editField = 'label';
    input.acceptRemoteValue = function(value) { input.value = value; originalLabel = value; };
    input.addEventListener('input', function() { node.label = input.value; scheduleSave(); });
    input.placeholder = 'Group name';
    input.style.left = node.x + 'px';
    input.style.top = (node.y - 4) + 'px';
    stageEl.appendChild(input);
    input.focus();
    input.select();

    function finish() {
      document.removeEventListener('mousedown', outside, true);
      if (!input.parentElement) return;
      var val = input.value.trim();
      node.label = val;
      input.remove();
      mode = 'idle';
      // Re-render group
      var oldEl = nodeElMap.get(nodeId);
      if (oldEl) {
        var newEl = renderNode(node);
        newEl.dataset.nodeId = nodeId;
        oldEl.parentElement.replaceChild(newEl, oldEl);
        nodeElMap.set(nodeId, newEl);
      }
      selectNode(nodeId);
      scheduleSave();
    }
    // VS Code can temporarily move focus to handle native clipboard commands.
    // Finish on an actual outside click, as the text-card editor does.
    function outside(event) {
      if (!input.contains(event.target)) finish();
    }
    document.addEventListener('mousedown', outside, true);
    input.addEventListener('keydown', function(e) {
      if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); finish(); }
      if (!((e.ctrlKey || e.metaKey) && ['c','x','v','a'].includes(e.key.toLowerCase()))) e.stopPropagation();
    });
  }

  // -----------------------------------------------------------------------
  // Node dragging
  // -----------------------------------------------------------------------

  function beginGesture(nextMode) {
    mode = nextMode;
    document.body.classList.add('canvas-gesture');
  }

  function finishGesture(changed) {
    mode = 'idle';
    document.body.classList.remove('canvas-gesture');
    if (pendingRefresh && !syncConflict) refreshMergedCanvas();
    if (changed) commitEdit();
    else if (needsFlush()) flushSave();
    else if (hasLocalDraft()) scheduleSave();
    completeFlush();
  }

  function startDrag(event, nodeEl) {
    var nodeId = nodeEl.dataset.nodeId;
    var node = findNode(nodeId);
    if (!node) return;

    // If clicking an unselected node without Shift, select just this one
    // If Shift-clicking, toggle it in the selection
    var shiftToggle = event.shiftKey && selectedNodeIds.has(nodeId);
    if (event.shiftKey && !selectedNodeIds.has(nodeId)) selectNode(nodeId, true);
    else if (!event.shiftKey && !selectedNodeIds.has(nodeId)) selectNode(nodeId);

    if (readOnly()) return;
    var duplicateModifier = preferences.dragModifier === 'ctrl' ? event.ctrlKey : preferences.dragModifier === 'meta' ? event.metaKey : event.altKey;
    if (duplicateModifier) {
      var clipboard = JSON.parse(getSelectionClipData());
      var before = new Set(canvasData.nodes.map(function(n) { return n.id; }));
      addRawNodes(clipboard.nodes, clipboard.edges, true, false);
      selectNodes(canvasData.nodes.filter(function(n) { return !before.has(n.id); }).map(function(n) { return n.id; }));
      nodeId = selectedNodeIds.values().next().value;
    }

    // A duplicated selection already contains its copied descendants. A
    // second spatial lookup here would also move the overlapping originals.
    var nodeStarts = new Map();
    var dragIds = new Set(selectedNodeIds);
    selectedNodeIds.forEach(function(id) {
      var n = findNode(id);
      if (!duplicateModifier && n && n.type === 'group') {
        getNodesContainedIn(n).forEach(function(cid) { dragIds.add(cid); });
      }
    });
    dragIds.forEach(function(id) {
      var n = findNode(id);
      if (n) nodeStarts.set(id, { x: n.x, y: n.y });
    });

    beginGesture('dragging');
    dragState = {
      startMX: event.clientX,
      startMY: event.clientY,
      nodeStarts: nodeStarts,
      moved: false,
      clickedNodeId: nodeId, shiftToggle: shiftToggle,
    };
    event.preventDefault();
  }

  function onDragMove(event) {
    if (!dragState) return;
    var dx = (event.clientX - dragState.startMX) / scale;
    var dy = (event.clientY - dragState.startMY) / scale;
    if (!dragState.moved && Math.abs(dx) + Math.abs(dy) < DRAG_THRESHOLD) return;
    dragState.moved = true;

    if (event.shiftKey) { if (Math.abs(dx) >= Math.abs(dy)) dy = 0; else dx = 0; }
    dx = Math.round(dx);
    dy = Math.round(dy);
    var snapped = snappingEnabled && !spaceHeld
      ? window.CanvasSnapping.snapMovement(canvasData.nodes, dragState.nodeStarts, dx, dy, scale)
      : { dx:dx, dy:dy, guides:[] };
    if (preferences.grid && !spaceHeld) {
      var firstStart=dragState.nodeStarts.values().next().value,gridSize=preferences.gridSize||20;
      if (!snapped.guides.some(function(g){return g.axis==='x';})) snapped.dx=Math.round((firstStart.x+dx)/gridSize)*gridSize-firstStart.x;
      if (!snapped.guides.some(function(g){return g.axis==='y';})) snapped.dy=Math.round((firstStart.y+dy)/gridSize)*gridSize-firstStart.y;
      // Rebuild guides at the final position without applying further corrections.
      if (snappingEnabled) snapped.guides=window.CanvasSnapping.snapMovement(canvasData.nodes,dragState.nodeStarts,snapped.dx,snapped.dy,Infinity).guides;
    }
    dx = Math.round(snapped.dx);
    dy = Math.round(snapped.dy);
    if (event.shiftKey) { if (Math.abs(dx) >= Math.abs(dy)) dy = 0; else dx = 0; }
    if (dx !== snapped.dx || dy !== snapped.dy) snapped.guides = [];
    drawSnapGuides(snapped.guides);

    dragState.nodeStarts.forEach(function(start, id) {
      var node = findNode(id);
      if (!node) return;
      node.x = start.x + dx;
      node.y = start.y + dy;
      var el = nodeElMap.get(id);
      if (el) { el.style.left = node.x + 'px'; el.style.top = node.y + 'px'; }
      updateEdgesForNode(id);
    });

    // Update overlays
    var sid = getSelectedNodeId();
    if (sid) { var sn = findNode(sid); if (sn) positionOverlays(sn); }
    if (selectedNodeIds.size > 1) { updateSelectionBounds(); positionMultiToolbar(); }
  }

  function onDragEnd(event) {
    clearSnapGuides();
    var wasMoved = dragState && dragState.moved;
    var clickedId = dragState ? dragState.clickedNodeId : null;
    var shiftToggle = dragState && dragState.shiftToggle;
    dragState = null;
    if (!wasMoved && clickedId && shiftToggle) {
      selectedNodeIds.delete(clickedId); var toggled=nodeElMap.get(clickedId);if(toggled)toggled.classList.remove('node-selected');updateSelectionUI();
    } else if (!wasMoved && clickedId && !event.shiftKey) {
      selectNode(clickedId);
    }
    finishGesture(wasMoved);
  }

  function clearSnapGuides() {
    snapGuidesEl.innerHTML = '';
  }

  function drawSnapGuides(guides) {
    clearSnapGuides();
    var circles = new Set();
    guides.forEach(function(guide) {
      if (guide.kind === 'spacing') {
        var group=svgEl('g'); group.setAttribute('class','snap-spacing'); group.dataset.axis=guide.axis;
        guide.segments.forEach(function(segment) {
          var line=svgEl('line');
          ['x1','y1','x2','y2'].forEach(function(key){line.setAttribute(key,String(segment[key]));});
          group.appendChild(line);
          var gap=Math.hypot(segment.x2-segment.x1,segment.y2-segment.y1);
          if (gap*scale>24) {
            var label=svgEl('text'); label.textContent=String(Math.round(gap*100)/100);
            label.setAttribute('x',String((segment.x1+segment.x2)/2+(guide.axis==='y'?6/scale:0)));
            label.setAttribute('y',String((segment.y1+segment.y2)/2-(guide.axis==='x'?6/scale:0)));
            label.setAttribute('text-anchor',guide.axis==='x'?'middle':'start');
            label.setAttribute('font-size',String(11/scale)); label.setAttribute('fill','var(--purple)');
            group.appendChild(label);
          }
          [[segment.x1,segment.y1],[segment.x2,segment.y2]].forEach(function(point) {
            var cap=svgEl('line'),r=4/scale;
            cap.setAttribute('x1',String(point[0]-(guide.axis==='y'?r:0)));
            cap.setAttribute('x2',String(point[0]+(guide.axis==='y'?r:0)));
            cap.setAttribute('y1',String(point[1]-(guide.axis==='x'?r:0)));
            cap.setAttribute('y2',String(point[1]+(guide.axis==='x'?r:0))); group.appendChild(cap);
          });
        });
        snapGuidesEl.appendChild(group); return;
      }
      var points = guide.points.slice().sort(function(a, b) {
        return guide.axis === 'x' ? a.y - b.y : a.x - b.x;
      });
      if (points.length < 2) return;
      var first = points[0], last = points[points.length - 1];
      var line = svgEl('line');
      line.setAttribute('x1', String(first.x)); line.setAttribute('y1', String(first.y));
      line.setAttribute('x2', String(last.x)); line.setAttribute('y2', String(last.y));
      snapGuidesEl.appendChild(line);
      points.forEach(function(p) {
        var key = p.x + ':' + p.y;
        if (circles.has(key)) return;
        circles.add(key);
        var circle = svgEl('circle');
        circle.setAttribute('cx', String(p.x)); circle.setAttribute('cy', String(p.y));
        circle.setAttribute('r', String(3 / scale));
        snapGuidesEl.appendChild(circle);
      });
    });
  }

  // -----------------------------------------------------------------------
  // Node resize
  // -----------------------------------------------------------------------

  function showResizeHandles(_nodeId) { /* handles are now embedded in nodes */ }
  function hideResizeHandles() { /* handles are now embedded in nodes */ }

  function startResize(event, handleEl) {
    if (readOnly()) return;
    var handle = handleEl.dataset.handle;
    var nodeId = handleEl.dataset.nodeId;
    if (!nodeId) return;
    var node = findNode(nodeId);
    if (!node) return;
    if (!selectedNodeIds.has(nodeId)) selectNode(nodeId);
    var originals = new Map();
    var resizeNodes = canvasData.nodes.filter(function(n) { return selectedNodeIds.has(n.id); });
    resizeNodes.forEach(function(n) { originals.set(n.id, {x:n.x,y:n.y,width:n.width,height:n.height}); });
    var resizeBounds = getBounds(resizeNodes);
    beginGesture('resizing');
    resizeState = {
      nodeId: nodeId,
      handle: handle,
      startMX: event.clientX,
      startMY: event.clientY,
      oX: resizeBounds.minX, oY: resizeBounds.minY, oW: resizeBounds.maxX-resizeBounds.minX, oH: resizeBounds.maxY-resizeBounds.minY, originals: originals,
    };
    event.preventDefault();
    event.stopPropagation();
  }

  function onResizeMove(event) {
    if (!resizeState) return;
    var dx = (event.clientX - resizeState.startMX) / scale;
    var dy = (event.clientY - resizeState.startMY) / scale;
    var node = findNode(resizeState.nodeId);
    if (!node) return;

    var h = resizeState.handle;
    var nx = resizeState.oX, ny = resizeState.oY, nw = resizeState.oW, nh = resizeState.oH;

    if (h.includes('e')) nw = Math.max(MIN_NODE_W, resizeState.oW + dx);
    if (h.includes('w')) { nw = Math.max(MIN_NODE_W, resizeState.oW - dx); nx = resizeState.oX + resizeState.oW - nw; }
    if (h.includes('s')) nh = Math.max(MIN_NODE_H, resizeState.oH + dy);
    if (h.includes('n')) { nh = Math.max(MIN_NODE_H, resizeState.oH - dy); ny = resizeState.oY + resizeState.oH - nh; }

    if (event.shiftKey) {
      var ratio = resizeState.oW / resizeState.oH;
      if (Math.abs(nw-resizeState.oW) / resizeState.oW >= Math.abs(nh-resizeState.oH) / resizeState.oH) nh = nw / ratio; else nw = nh * ratio;
      if (h.includes('w')) nx = resizeState.oX + resizeState.oW - nw;
      if (h.includes('n')) ny = resizeState.oY + resizeState.oH - nh;
    }
    var rectangle = {x:nx,y:ny,width:nw,height:nh};
    if (!spaceHeld && preferences.grid) {
      var grid = preferences.gridSize || 20;
      if (h.includes('e')) rectangle.width = Math.round((nx+nw)/grid)*grid-nx;
      if (h.includes('s')) rectangle.height = Math.round((ny+nh)/grid)*grid-ny;
      if (h.includes('w')) { rectangle.x=Math.round(nx/grid)*grid;rectangle.width=nx+nw-rectangle.x; }
      if (h.includes('n')) { rectangle.y=Math.round(ny/grid)*grid;rectangle.height=ny+nh-rectangle.y; }
      clearSnapGuides();
    } else if (!spaceHeld && snappingEnabled && !event.shiftKey) {
      var snap = window.CanvasSnapping.snapResize(canvasData.nodes, new Set(resizeState.originals.keys()), rectangle, h, scale);
      rectangle=snap.rect; drawSnapGuides(snap.guides);
    } else clearSnapGuides();
    rectangle.width=Math.max(MIN_NODE_W,rectangle.width); rectangle.height=Math.max(MIN_NODE_H,rectangle.height);
    resizeState.originals.forEach(function(original,id) {
      var current=findNode(id);if(!current)return;
      current.x=Math.round(rectangle.x+(original.x-resizeState.oX)*rectangle.width/resizeState.oW);
      current.y=Math.round(rectangle.y+(original.y-resizeState.oY)*rectangle.height/resizeState.oH);
      current.width=Math.max(10,Math.round(original.width*rectangle.width/resizeState.oW));
      current.height=Math.max(10,Math.round(original.height*rectangle.height/resizeState.oH));
      var el=nodeElMap.get(id); if(el) {el.style.left=current.x+'px';el.style.top=current.y+'px';el.style.width=current.width+'px';el.style.height=current.height+'px';}
      updateEdgesForNode(id);
    });
    if(selectedNodeIds.size>1) {updateSelectionBounds();positionMultiToolbar();}else positionOverlays(node);
  }

  function onResizeEnd(event) {
    clearSnapGuides();
    resizeState = null;
    finishGesture(true);
  }

  // -----------------------------------------------------------------------
  // Connection ports
  // -----------------------------------------------------------------------

  function showConnectionPorts(_nodeId) { /* ports are now embedded in nodes */ }
  function hideConnectionPorts() { /* ports are now embedded in nodes */ }

  function startConnect(event, portEl) {
    if (readOnly()) return;
    var nodeId = portEl.dataset.nodeId;
    var side = portEl.dataset.side;
    if (!nodeId || !side) return;
    beginGesture('connecting');

    var tempGroup = svgEl('g');
    tempGroup.setAttribute('class', 'edge-group edge-temp-group');
    var tempPath = svgEl('path');
    tempPath.setAttribute('class', 'edge');
    tempPath.setAttribute('marker-end', 'url(#arrow)');
    tempPath.setAttribute('d', '');
    tempGroup.appendChild(tempPath);
    edgesEl.appendChild(tempGroup);

    connectState = { fromNodeId: nodeId, fromSide: side, tempGroup: tempGroup, tempPath: tempPath, snapTarget: null };
    event.preventDefault();
    event.stopPropagation();
  }

  var PHANTOM_W = 260, PHANTOM_H = 60;

  function phantomCardPos(cursor, fromSide) {
    // Position the phantom card so the opposite side's anchor aligns with cursor
    var toSide = oppositeSide(fromSide);
    var x, y;
    if (toSide === 'left')   { x = cursor.x;                    y = cursor.y - PHANTOM_H / 2; }
    else if (toSide === 'right')  { x = cursor.x - PHANTOM_W;        y = cursor.y - PHANTOM_H / 2; }
    else if (toSide === 'top')    { x = cursor.x - PHANTOM_W / 2;    y = cursor.y; }
    else /* bottom */              { x = cursor.x - PHANTOM_W / 2;    y = cursor.y - PHANTOM_H; }
    return { x: Math.round(x), y: Math.round(y), width: PHANTOM_W, height: PHANTOM_H };
  }

  function computeEdgePath(start, fromSide, end, toSide) {
    var dx = Math.abs(end.x - start.x), dy = Math.abs(end.y - start.y);
    var base = Math.max(80, Math.min(260, dx * 0.5 + dy * 0.2));
    var t1 = getTangent(fromSide, base);
    var t2 = getTangent(toSide, base);
    var bend = getBendOffset(start, end, fromSide, toSide);
    var c1x = start.x + t1.x + bend.x, c1y = start.y + t1.y + bend.y;
    var c2x = end.x + t2.x + bend.x, c2y = end.y + t2.y + bend.y;
    return 'M ' + start.x + ' ' + start.y + ' C ' + c1x + ' ' + c1y + ' ' + c2x + ' ' + c2y + ' ' + end.x + ' ' + end.y;
  }

  function findSnapTarget(event, fromNodeId) {
    var elUnder = document.elementFromPoint(event.clientX, event.clientY);
    if (elUnder) {
      var portUnder = elUnder.closest('.connection-port');
      if (portUnder && portUnder.dataset.nodeId && portUnder.dataset.nodeId !== fromNodeId) {
        var n = findNode(portUnder.dataset.nodeId);
        if (n) return { node: n, side: portUnder.dataset.side };
      }
      var nodeUnder = elUnder.closest('.node[data-node-id]');
      if (nodeUnder && nodeUnder.dataset.nodeId !== fromNodeId) {
        var n2 = findNode(nodeUnder.dataset.nodeId);
        if (n2) return { node: n2 };
      }
    }
    var cursor = clientToCanvas(event.clientX, event.clientY);
    var hit = hitTestNode(cursor.x, cursor.y, 12);
    if (hit && hit.id !== fromNodeId) return { node: hit };
    return null;
  }

  function onConnectMove(event) {
    if (!connectState) return;
    var fromNode = findNode(connectState.fromNodeId);
    if (!fromNode) return;
    var start = getAnchor(fromNode, connectState.fromSide);
    var cursor = clientToCanvas(event.clientX, event.clientY);

    var snap = findSnapTarget(event, connectState.fromNodeId);

    var end, toSide, d;
    if (snap) {
      toSide = snap.side || closestSide(snap.node, cursor.x, cursor.y);
      end = getAnchor(snap.node, toSide);
      connectState.snapTarget = snap;
      connectState.phantomPos = null;
    } else {
      // Simulate phantom card position
      var phantom = phantomCardPos(cursor, connectState.fromSide);
      toSide = oppositeSide(connectState.fromSide);
      end = getAnchor(phantom, toSide);
      connectState.snapTarget = null;
      connectState.phantomPos = phantom;
    }

    d = computeEdgePath(start, connectState.fromSide, end, toSide);
    connectState.tempPath.setAttribute('d', d);
  }

  function endConnection(changed) {
    if (connectState) connectState.tempGroup.remove();
    connectState = null;
    finishGesture(changed);
  }

  function onConnectEnd(event) {
    if (!connectState || readOnly() || syncConflict || !findNode(connectState.fromNodeId)) {
      endConnection(false);
      return;
    }

    var snap = findSnapTarget(event, connectState.fromNodeId);

    if (snap) {
      var cursor = clientToCanvas(event.clientX, event.clientY);
      var toSide = snap.side || closestSide(snap.node, cursor.x, cursor.y);
      var newEdge = {
        id: generateId(),
        fromNode: connectState.fromNodeId,
        toNode: snap.node.id,
        fromSide: connectState.fromSide,
        toSide: toSide,
      };
      canvasData.edges.push(newEdge);
      renderSingleEdge(newEdge);
      endConnection(true);
    } else {
      // Keep the temp line visible — show context menu
      var phantomPos = connectState.phantomPos || phantomCardPos(clientToCanvas(event.clientX,event.clientY),connectState.fromSide);
      var fromNodeId = connectState.fromNodeId;
      var fromSide = connectState.fromSide;
      var tempGroup = connectState.tempGroup;
      connectState = null;
      finishGesture(false);
      showConnectContextMenu(event.clientX, event.clientY, phantomPos, fromNodeId, fromSide, tempGroup);
    }
  }

  function showConnectContextMenu(clientX, clientY, phantomPos, fromNodeId, fromSide, tempGroup) {
    hideConnectContextMenu();

    var menu = document.createElement('div');
    menu.id = 'connect-context-menu';
    menu.innerHTML = '<div class="context-menu-item" data-action="add-card">Add card</div>';
    menu.style.left = clientX + 'px';
    menu.style.top = clientY + 'px';
    document.body.appendChild(menu);

    function cleanup(removeLine) {
      menu.remove();
      if (removeLine && tempGroup && tempGroup.parentElement) tempGroup.remove();
      window.removeEventListener('mousedown', onOutside);
    }

    menu.cleanup = cleanup;
    function onOutside(e) {
      if (!menu.contains(e.target)) cleanup(true);
    }
    setTimeout(function() { window.addEventListener('mousedown', onOutside); }, 0);

    menu.addEventListener('click', function(e) {
      var item = /** @type {HTMLElement} */ (e.target).closest('[data-action]');
      if (!item) return;
      cleanup(true); // remove temp line — createConnectedNode will render the real one
      if (item.dataset.action === 'add-card') {
        createConnectedNode(phantomPos, fromNodeId, fromSide);
      }
    });
  }

  function hideConnectContextMenu() {
    var existing = document.getElementById('connect-context-menu');
    if (existing) { if (existing.cleanup) existing.cleanup(true); else existing.remove(); }
  }

  function createConnectedNode(phantomPos, fromNodeId, fromSide) {
    if (!canvasData || readOnly() || syncConflict || !findNode(fromNodeId) || !phantomPos) return;
    var node = {
      id: generateId(),
      type: 'text',
      x: phantomPos.x,
      y: phantomPos.y,
      width: phantomPos.width,
      height: phantomPos.height,
      text: '',
    };
    canvasData.nodes.push(node);

    var el = renderNode(node);
    el.dataset.nodeId = node.id;
    nodesEl.appendChild(el);
    nodeElMap.set(node.id, el);

    var toSide = oppositeSide(fromSide);
    var newEdge = {
      id: generateId(),
      fromNode: fromNodeId,
      toNode: node.id,
      fromSide: fromSide,
      toSide: toSide,
    };
    canvasData.edges.push(newEdge);
    renderSingleEdge(newEdge);

    selectNode(node.id);
    startTextEdit(node.id);
    scheduleSave();
  }

  function oppositeSide(side) {
    switch (side) {
      case 'left': return 'right';
      case 'right': return 'left';
      case 'top': return 'bottom';
      case 'bottom': return 'top';
      default: return 'left';
    }
  }

  function hitTestNode(cx, cy, padding) {
    if (!canvasData) return null;
    var pad = padding || 12;
    for (var i = canvasData.nodes.length - 1; i >= 0; i--) {
      var n = canvasData.nodes[i];
      if (cx >= n.x - pad && cx <= n.x + n.width + pad && cy >= n.y - pad && cy <= n.y + n.height + pad) return n;
    }
    return null;
  }

  function closestSide(node, cx, cy) {
    var mx = node.x + node.width / 2, my = node.y + node.height / 2;
    var dx = cx - mx, dy = cy - my;
    var ax = Math.abs(dx) / node.width, ay = Math.abs(dy) / node.height;
    if (ax > ay) return dx > 0 ? 'right' : 'left';
    return dy > 0 ? 'bottom' : 'top';
  }

  // -----------------------------------------------------------------------
  // Text editing
  // -----------------------------------------------------------------------

  function startTextEdit(nodeId) {
    if (readOnly()) return;
    var node = findNode(nodeId);
    if (!node || node.type !== 'text') return;
    mode = 'editing';
    hideToolbar();
    var ta = document.createElement('textarea');
    ta.className = 'node-text-editor';
    ta.value = node.text || '';
    ta.style.left = node.x + 'px';
    ta.style.top = node.y + 'px';
    ta.style.width = node.width + 'px';
    ta.style.height = node.height + 'px';
    stageEl.appendChild(ta);
    ta.focus();
    ta.select();
    var originalText = node.text || '';
    ta.dataset.editNodeId = nodeId; ta.dataset.editField = 'text';
    ta.acceptRemoteValue = function(value) { ta.value = value; originalText = value; };
    ta.addEventListener('input', function() { node.text = ta.value; scheduleSave(); });

    function finish() {
      if (!ta.parentElement) return;
      node.text = ta.value;
      ta.remove();
      mode = 'idle';
      // Re-render node content
      var oldEl = nodeElMap.get(nodeId);
      if (oldEl) {
        var newEl = renderNode(node);
        newEl.dataset.nodeId = nodeId;
        oldEl.parentElement.replaceChild(newEl, oldEl);
        nodeElMap.set(nodeId, newEl);
      }
      selectNode(nodeId);
      scheduleSave();
    }

    // Close on click outside (not blur — blur fires when VS Code steals focus for keybindings)
    function onMouseDownOutside(e) {
      if (ta.contains(e.target)) return;
      document.removeEventListener('mousedown', onMouseDownOutside, true);
      finish();
    }
    document.addEventListener('mousedown', onMouseDownOutside, true);

    ta.addEventListener('keydown', function(e) {
      if (e.key === 'Escape') { document.removeEventListener('mousedown', onMouseDownOutside, true); finish(); }
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { document.removeEventListener('mousedown', onMouseDownOutside, true); finish(); }
      // Don't stop propagation for Cmd+C/V/X — let them bubble for native clipboard
      if (!((e.metaKey || e.ctrlKey) && (e.key === 'c' || e.key === 'x' || e.key === 'v' || e.key === 'a'))) {
        e.stopPropagation();
      }
    });
  }

  // -----------------------------------------------------------------------
  // Overlay positioning helpers
  // -----------------------------------------------------------------------

  function positionOverlays(node) {
    if (toolbarEl && toolbarEl.style.display !== 'none') positionToolbar(node);
  }

  // -----------------------------------------------------------------------
  // Edge updates
  // -----------------------------------------------------------------------

  function updateEdgesForNode(nodeId) {
    if (!canvasData) return;
    canvasData.edges.forEach(function(edge) {
      if (edge.fromNode !== nodeId && edge.toNode !== nodeId) return;
      var g = edgeElMap.get(edge.id);
      if (!g) return;
      var from = findNode(edge.fromNode), to = findNode(edge.toNode);
      if (!from || !to) return;

      var start = getAnchor(from, edge.fromSide || 'right');
      var end = getAnchor(to, edge.toSide || 'left');
      var dx = Math.abs(end.x - start.x), dy = Math.abs(end.y - start.y);
      var base = Math.max(80, Math.min(260, dx * 0.5 + dy * 0.2));
      var t1 = getTangent(edge.fromSide || 'right', base);
      var t2 = getTangent(edge.toSide || 'left', base);
      var bend = getBendOffset(start, end, edge.fromSide, edge.toSide);
      var c1x = start.x + t1.x + bend.x, c1y = start.y + t1.y + bend.y;
      var c2x = end.x + t2.x + bend.x, c2y = end.y + t2.y + bend.y;
      var d = 'M ' + start.x + ' ' + start.y + ' C ' + c1x + ' ' + c1y + ' ' + c2x + ' ' + c2y + ' ' + end.x + ' ' + end.y;

      var path = g.querySelector('path.edge');
      if (path) path.setAttribute('d', d);
      var hitPath = g.querySelector('path.edge-hit');
      if (hitPath) hitPath.setAttribute('d', d);

      var label = g.querySelector('text.edge-label');
      if (label) {
        var mid = getCubicMidpoint(start, end, { x: c1x, y: c1y }, { x: c2x, y: c2y });
        label.setAttribute('x', String(mid.x));
        label.setAttribute('y', String(mid.y));
      }
    });
  }

  function renderSingleEdge(edge) {
    var from = findNode(edge.fromNode), to = findNode(edge.toNode);
    if (!from || !to) return;
    var g = renderEdge(edge, from, to, svgDefs, markerCache);
    g.dataset.edgeId = edge.id;
    edgesEl.appendChild(g);
    edgeElMap.set(edge.id, g);
  }

  // -----------------------------------------------------------------------
  // Canvas rendering
  // -----------------------------------------------------------------------

  function renderCanvas(model) {
    var previousSelection=Array.from(selectedNodeIds),previousEdge=selectedEdgeId;
    clearSnapGuides();
    nodesEl.innerHTML = '';
    groupsEl.innerHTML = '';
    edgesEl.innerHTML = '';
    nodeElMap.clear();
    edgeElMap.clear();
    deselectAll();

    svgDefs = svgEl('defs');
    markerCache = new Map();
    svgDefs.appendChild(createArrowMarker('arrow', 'var(--edge)'));
    markerCache.set('default', 'arrow');
    edgesEl.appendChild(svgDefs);
    statusEl.textContent = '';

    if (!model || model.error) { canvasData = null; statusEl.textContent = (model && model.error) || 'No data'; return; }

    var data = model.data || {};
    var nodes = Array.isArray(data.nodes) ? data.nodes : [];
    var edges = Array.isArray(data.edges) ? data.edges : [];

    if (nodes.length === 0) { statusEl.textContent = 'Double-click to create a node'; }

    // Store local mutable copy
    canvasData = assignOwn({}, data, { nodes: nodes.slice(), edges: edges.slice() });
    sourceData = model.sourceData || JSON.parse(JSON.stringify(data));

    var bounds = getBounds(nodes);
    var padding = 160;
    var width = bounds.maxX - bounds.minX + padding * 2;
    var height = bounds.maxY - bounds.minY + padding * 2;

    edgesEl.setAttribute('width', String(width));
    edgesEl.setAttribute('height', String(height));
    edgesEl.setAttribute('viewBox', '0 0 ' + width + ' ' + height);

    // Position the canvas only on first load. Document refreshes (including
    // save/format updates) must not move the user's viewport as bounds change.
    if (!hasViewport) {
      baseOffsetX = -bounds.minX + padding;
      baseOffsetY = -bounds.minY + padding;
      hasViewport = true;
    }
    applyTransform();

    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      var el = renderNode(node);
      el.dataset.nodeId = node.id;
      nodesEl.appendChild(el);
      nodeElMap.set(node.id, el);
    }

    for (var j = 0; j < edges.length; j++) {
      var edge = edges[j];
      var from = findNode(edge.fromNode), to = findNode(edge.toNode);
      if (!from || !to) continue;
      var g = renderEdge(edge, from, to, svgDefs, markerCache);
      g.dataset.edgeId = edge.id;
      edgesEl.appendChild(g);
      edgeElMap.set(edge.id, g);
    }
    refreshNodeOrder();
    var retainedSelection=previousSelection.filter(function(id){return !!findNode(id);});
    if(retainedSelection.length)selectNodes(retainedSelection);
    else if(previousEdge&&findEdge(previousEdge))selectEdge(previousEdge);
    document.body.classList.toggle('canvas-read-only', readOnly());
    document.body.classList.toggle('canvas-hide-labels', preferences.showLabels === false);
    renderSubscribers.forEach(function(fn) { fn(); });
  }

  // -----------------------------------------------------------------------
  // Transform helpers
  // -----------------------------------------------------------------------

  function applyTransform() {
    document.body.classList.toggle('canvas-low-zoom', scale < (Number(preferences.contentZoomThreshold) || 0));
    stageEl.style.transform = 'translate(' + (baseOffsetX + panX) + 'px, ' + (baseOffsetY + panY) + 'px) scale(' + scale + ')';
    vscodeApi.setState(assignOwn({}, vscodeApi.getState() || {}, {
      viewport: { panX: panX, panY: panY, baseOffsetX: baseOffsetX, baseOffsetY: baseOffsetY, scale: scale },
    }));
  }

  function getBounds(nodes) {
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      var x = n.x || 0, y = n.y || 0, w = n.width || 200, h = n.height || 80;
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + w); maxY = Math.max(maxY, y + h);
    }
    if (!Number.isFinite(minX)) { minX = -400; minY = -300; maxX = 400; maxY = 300; }
    return { minX: minX, minY: minY, maxX: maxX, maxY: maxY };
  }

  // -----------------------------------------------------------------------
  // Node rendering
  // -----------------------------------------------------------------------

  function renderNode(node) {
    var el = document.createElement('div');
    el.className = 'node node-' + (node.type || 'text');
    if(canvasData)el.style.zIndex=String(canvasData.nodes.indexOf(node)+1);
    applyNodeColor(el, node);
    el.style.left = (node.x || 0) + 'px';
    el.style.top = (node.y || 0) + 'px';
    el.style.width = (node.width || 200) + 'px';
    el.style.height = (node.height || 80) + 'px';

    if (node.type === 'group') {
      renderGroupNode(el, node);
    } else {
      // Wrap content in clipping container so node can overflow:visible for ports
      var content = document.createElement('div');
      content.className = 'node-content-wrap';
      if (node.type === 'link') renderLinkNode(content, node);
      else if (node.type === 'file') renderFileNode(content, node);
      else renderTextNode(content, node);
      el.appendChild(content);

    }
      // Connection ports sit outside the clipping wrapper
      ['top','right','bottom','left'].forEach(function(side) {
        var p = document.createElement('div');
        p.className = 'connection-port connection-port-' + side;
        p.dataset.side = side;
        p.dataset.nodeId = node.id;
        el.appendChild(p);
      });
    // Resize handles on all nodes (visible on hover)
    ['nw','n','ne','e','se','s','sw','w'].forEach(function(h) {
      var d = document.createElement('div');
      d.className = 'resize-handle resize-handle-' + h;
      d.dataset.handle = h;
      d.dataset.nodeId = node.id;
      el.appendChild(d);
    });

    return el;
  }

  function renderGroupNode(el, node) {
    if (window.CanvasContent && window.CanvasContent.applyBackground) window.CanvasContent.applyBackground(el, node);
    el.classList.add('node-group');
    ['top','right','bottom','left'].forEach(function(side) {
      var zone=document.createElement('div'); zone.className='group-drag-zone group-drag-zone-'+side; el.appendChild(zone);
    });
    if (node.label) {
      var label = document.createElement('div');
      label.className = 'group-label';
      label.textContent = node.label;
      el.appendChild(label);
    }
  }

  function renderLinkNode(el, node) {
    if (node.url) { el.classList.add('node-link-clickable'); el.dataset.url = node.url; }
    if (renderRichContent(el, node)) return;
    el.classList.add('node-link');
    if (node.url) { el.classList.add('node-link-clickable'); el.dataset.url = node.url; }
    var label = document.createElement('div');
    label.className = 'node-label';
    label.textContent = node.url || '';
    el.appendChild(label);
    var preview = document.createElement('div');
    preview.className = 'node-preview';
    preview.textContent = 'Not supported';
    el.appendChild(preview);
  }

  function renderFileNode(el, node) {
    if (node._filePath && /\.md$/i.test(node.file || '')) { el.classList.add('node-md-clickable'); el.dataset.mdPath = node._filePath; }
    if (renderRichContent(el, node)) return;
    el.classList.add('node-file');
    if (isCanvasFile(node)) renderCanvasFileNode(el, node);
    else if (isImageFile(node)) renderImageFileNode(el, node);
    else renderGenericFileNode(el, node);
  }

  function renderCanvasFileNode(el, node) {
    el.classList.add('node-canvas-file');
    if (node._filePath) { el.classList.add('node-canvas-clickable'); el.dataset.canvasPath = node._filePath; }
    var label = document.createElement('div');
    label.className = 'node-label';
    label.textContent = node.file || 'Canvas';
    el.appendChild(label);
    var canvasD = getCanvasData(node);
    if (canvasD) { el.appendChild(renderMiniCanvas(canvasD, node.width || 200, node.height || 120)); }
    else {
      var placeholder = document.createElement('div');
      placeholder.className = 'mini-canvas';
      el.appendChild(placeholder);
      loadCanvasPreview(node, placeholder, node.width || 200, node.height || 120);
    }
  }

  function renderImageFileNode(el, node) {
    var label = document.createElement('div');
    label.className = 'node-label';
    label.textContent = node.file || 'Image';
    el.appendChild(label);
    var img = document.createElement('img');
    img.className = 'node-image';
    img.alt = node.file || 'image';
    img.decoding = 'async';
    img.loading = 'lazy';
    var attemptedFallback = false;
    if (node._fileUri) img.src = node._fileUri;
    else if (node._imageDataUri) img.src = node._imageDataUri;
    img.addEventListener('error', function() {
      if (!attemptedFallback && node._imageDataUri && img.src !== node._imageDataUri) { attemptedFallback = true; img.src = node._imageDataUri; return; }
      statusEl.textContent = 'Failed to load image: ' + (node.file || '');
    });
    el.appendChild(img);
  }

  function renderGenericFileNode(el, node) {
    var fileName = node.file || 'File';
    var isMd = fileName.toLowerCase().endsWith('.md');
    var isBase = fileName.toLowerCase().endsWith('.base');
    if (node.file) { var label = document.createElement('div'); label.className = 'node-label'; label.textContent = node.file; el.appendChild(label); }
    if (!isMd) { var title = document.createElement('div'); title.className = 'node-title'; title.textContent = fileName; el.appendChild(title); }
    var preview = document.createElement('div');
    preview.className = 'node-preview';
    if (isBase) preview.textContent = 'Not supported';
    else if (node._fileError) { preview.textContent = node._fileError; preview.classList.add('node-error'); }
    else if (node._fileText && shouldUseCustomMarkdown(node._fileText)) { preview.innerHTML = renderMarkdown(node._fileText); highlightCodeBlocks(preview); }
    else if (node._fileHtml) { preview.innerHTML = node._fileHtml; highlightCodeBlocks(preview); }
    else if (node._fileText) { preview.innerHTML = renderMarkdown(node._fileText); highlightCodeBlocks(preview); }
    else preview.textContent = 'No preview available';
    if (isMd) {
      if (node._filePath) { el.classList.add('node-md-clickable'); el.dataset.mdPath = node._filePath; }
      preview.classList.add('node-preview-md');
      var header = document.createElement('div');
      header.className = 'node-title node-title-md node-title-md-inline';
      header.textContent = fileName.slice(0, -3);
      preview.prepend(header);
    }
    el.appendChild(preview);
  }

  function renderTextNode(el, node) {
    var text = node.text || '';
    var body = document.createElement('div');
    if (shouldUseCustomMarkdown(text)) {
      body.className = 'node-preview node-text-markdown';
      body.innerHTML = renderMarkdown(text);
      highlightCodeBlocks(body);
    } else {
      body.className = 'node-title node-title-multiline';
      body.innerHTML = renderTextNodeContent(text);
      var linesCount = getLineCount(text);
      body.dataset.lines = String(linesCount);
      body.classList.add(linesCount === 1 ? 'node-text-lines-1' : 'node-text-lines-3');
    }
    el.appendChild(body);
    if (window.CanvasContent && window.CanvasContent.decorateText) window.CanvasContent.decorateText(el, node, window.CanvasApp);
  }

  // -----------------------------------------------------------------------
  // Edge rendering
  // -----------------------------------------------------------------------

  function renderEdge(edge, from, to, defs, mc) {
    var start = getAnchor(from, edge.fromSide || 'right');
    var end = getAnchor(to, edge.toSide || 'left');
    var dx = Math.abs(end.x - start.x), dy = Math.abs(end.y - start.y);
    var base = Math.max(80, Math.min(260, dx * 0.5 + dy * 0.2));
    var t1 = getTangent(edge.fromSide || 'right', base);
    var t2 = getTangent(edge.toSide || 'left', base);
    var bend = getBendOffset(start, end, edge.fromSide, edge.toSide);
    var c1x = start.x + t1.x + bend.x, c1y = start.y + t1.y + bend.y;
    var c2x = end.x + t2.x + bend.x, c2y = end.y + t2.y + bend.y;

    var d = 'M ' + start.x + ' ' + start.y + ' C ' + c1x + ' ' + c1y + ' ' + c2x + ' ' + c2y + ' ' + end.x + ' ' + end.y;
    var group = svgEl('g');
    group.setAttribute('class', 'edge-group');

    // Invisible wide hit-area for hover/click
    var hitPath = svgEl('path');
    hitPath.setAttribute('d', d);
    hitPath.setAttribute('class', 'edge-hit');
    group.appendChild(hitPath);

    var path = svgEl('path');
    path.setAttribute('d', d);
    path.setAttribute('class', 'edge');
    var edgeColor = resolveEdgeColor(edge);
    if (edgeColor && edgeColor.color) { path.setAttribute('stroke', edgeColor.color); path.style.setProperty('stroke', edgeColor.color, 'important'); }
    var markerId = edgeColor ? ensureArrowMarker(defs, mc, edgeColor) : 'arrow';
    if (shouldShowStartArrow(edge)) path.setAttribute('marker-start', 'url(#' + markerId + ')');
    if (shouldShowEndArrow(edge)) path.setAttribute('marker-end', 'url(#' + markerId + ')');
    group.appendChild(path);

    var labelText = typeof edge.label === 'string' ? edge.label : (typeof edge.text === 'string' ? edge.text : '');
    if (labelText) {
      var mid = getCubicMidpoint(start, end, { x: c1x, y: c1y }, { x: c2x, y: c2y });
      var text = svgEl('text');
      text.setAttribute('x', String(mid.x)); text.setAttribute('y', String(mid.y));
      text.setAttribute('class', 'edge-label');
      if (edgeColor && edgeColor.color) text.setAttribute('fill', edgeColor.color);
      text.textContent = labelText;
      group.appendChild(text);
      scheduleEdgeGap(path, text);
    }
    return group;
  }

  // -----------------------------------------------------------------------
  // Edge geometry helpers
  // -----------------------------------------------------------------------

  function getAnchor(node, side) {
    var x = node.x || 0, y = node.y || 0, w = node.width || 200, h = node.height || 80;
    switch (side) {
      case 'left': return { x: x, y: y + h / 2 };
      case 'right': return { x: x + w, y: y + h / 2 };
      case 'top': return { x: x + w / 2, y: y };
      case 'bottom': return { x: x + w / 2, y: y + h };
      default: return { x: x + w, y: y + h / 2 };
    }
  }

  function getTangent(side, length) {
    switch (side) {
      case 'left': return { x: -length, y: 0 };
      case 'right': return { x: length, y: 0 };
      case 'top': return { x: 0, y: -length };
      case 'bottom': return { x: 0, y: length };
      default: return { x: length, y: 0 };
    }
  }

  function getBendOffset(start, end, fromSide, toSide) {
    if ((fromSide === 'top' || fromSide === 'bottom') && (toSide === 'top' || toSide === 'bottom')) return { x: 0, y: 0 };
    if ((fromSide === 'left' || fromSide === 'right') && (toSide === 'left' || toSide === 'right')) return { x: 0, y: 0 };
    var vx = end.x - start.x, vy = end.y - start.y, dist = Math.hypot(vx, vy) || 1;
    var nx = -vy / dist, ny = vx / dist;
    var strength = Math.min(80, Math.max(12, dist * 0.08));
    if (fromSide === 'top' || fromSide === 'bottom' || toSide === 'top' || toSide === 'bottom') strength *= 0.5;
    return { x: nx * strength, y: ny * strength };
  }

  function getCubicMidpoint(p0, p3, p1, p2) {
    return {
      x: 0.125*p0.x + 0.375*p1.x + 0.375*p2.x + 0.125*p3.x,
      y: 0.125*p0.y + 0.375*p1.y + 0.375*p2.y + 0.125*p3.y,
    };
  }

  function scheduleEdgeGap(pathEl, textEl) {
    if (!pathEl || !textEl) return;
    requestAnimationFrame(function() {
      if (!pathEl.isConnected || !textEl.isConnected) return;
      try {
        var length = pathEl.getTotalLength(), bbox = textEl.getBBox();
        var gap = Math.min(length * 0.6, bbox.width + 12);
        if (length <= gap + 12) return;
        var seg = (length - gap) / 2;
        pathEl.style.strokeDasharray = seg + ' ' + gap + ' ' + seg;
      } catch (_) {}
    });
  }

  // -----------------------------------------------------------------------
  // Edge color & arrow helpers
  // -----------------------------------------------------------------------

  function resolveEdgeColor(edge) {
    var raw = edge && edge.color;
    if (!raw) return null;
    var value = String(raw).trim();
    if (!value || value === '0') return null;
    if (PALETTE[value]) return { color: PALETTE[value], key: 'c' + value };
    if (value.startsWith('#')) return { color: value, key: 'hex-' + value.slice(1) };
    if (value.startsWith('rgb')) return { color: value, key: 'rgb-' + value.replace(/[^a-z0-9]+/gi, '-') };
    return { color: value, key: 'c-' + value.replace(/[^a-z0-9]+/gi, '-') };
  }

  function ensureArrowMarker(defs, mc, edgeColor) {
    var key = edgeColor.key || edgeColor.color;
    if (mc.has(key)) return mc.get(key);
    var id = 'arrow-' + key;
    defs.appendChild(createArrowMarker(id, edgeColor.color));
    mc.set(key, id);
    return id;
  }

  function createArrowMarker(id, color) {
    var marker = svgEl('marker');
    marker.setAttribute('id', id);
    marker.setAttribute('viewBox', '0 0 10 10');
    marker.setAttribute('refX', '9');
    marker.setAttribute('refY', '5');
    marker.setAttribute('markerWidth', '12');
    marker.setAttribute('markerHeight', '12');
    marker.setAttribute('markerUnits', 'userSpaceOnUse');
    marker.setAttribute('orient', 'auto-start-reverse');
    var poly = svgEl('path');
    poly.setAttribute('d', 'M 0 0 L 10 5 L 0 10 z');
    poly.setAttribute('fill', color);
    marker.appendChild(poly);
    return marker;
  }

  function shouldShowStartArrow(edge) { return edge && edge.fromEnd === 'arrow'; }
  function shouldShowEndArrow(edge) { if (edge && edge.toEnd === 'none') return false; return true; }

  // -----------------------------------------------------------------------
  // Node color
  // -----------------------------------------------------------------------

  function applyNodeColor(el, node) {
    if (!node || !node.color) return;
    var raw = String(node.color).trim();
    if (!raw || raw === '0') return;
    if (/^[1-8]$/.test(raw)) {
      el.classList.add('color-' + raw);
      var accent = PALETTE[raw];
      if (accent) {
        el.style.setProperty('--node-accent', accent);
        el.style.setProperty('--node-accent-text', getContrastText(accent));
      }
      return;
    }
    if (raw.startsWith('#') || raw.startsWith('rgb')) {
      el.style.borderColor = raw;
      el.style.boxShadow = 'inset 0 0 0 1px ' + raw + ', 0px 0.5px 1px 0.5px rgba(0,0,0,0.1)';
      var rgb = parseColor(raw);
      if (rgb) el.style.backgroundColor = node.type === 'group' ? 'color-mix(in srgb, ' + raw + ' 7%, transparent)' : 'color-mix(in srgb, var(--node-bg) 93%, ' + raw + ' 7%)';
      el.style.setProperty('--node-accent', raw);
      el.style.setProperty('--node-accent-text', getContrastText(raw));
    }
  }

  function getContrastText(color) {
    var rgb = parseColor(color);
    if (!rgb) return '#000';
    return rgbToHsl(rgb.r, rgb.g, rgb.b).s >= 0.18 ? '#000' : '#fff';
  }

  function parseColor(color) {
    if (!color) return null;
    var raw = String(color).trim();
    if (raw.startsWith('#')) {
      var hex = raw.slice(1);
      if (hex.length === 3) return { r: parseInt(hex[0]+hex[0],16), g: parseInt(hex[1]+hex[1],16), b: parseInt(hex[2]+hex[2],16) };
      if (hex.length === 6) return { r: parseInt(hex.slice(0,2),16), g: parseInt(hex.slice(2,4),16), b: parseInt(hex.slice(4,6),16) };
      return null;
    }
    var m = raw.match(/rgba?\(([^)]+)\)/i);
    if (!m) return null;
    var parts = m[1].split(',').map(function(p) { return Number(p.trim()); });
    if (parts.length < 3 || !parts.slice(0,3).every(Number.isFinite)) return null;
    return { r: parts[0], g: parts[1], b: parts[2] };
  }

  function rgbToHsl(r, g, b) {
    var rn = r/255, gn = g/255, bn = b/255;
    var max = Math.max(rn,gn,bn), min = Math.min(rn,gn,bn), delta = max-min;
    var h = 0, s = 0, l = (max+min)/2;
    if (delta !== 0) {
      s = l > 0.5 ? delta/(2-max-min) : delta/(max+min);
      if (max === rn) h = (gn-bn)/delta + (gn < bn ? 6 : 0);
      else if (max === gn) h = (bn-rn)/delta + 2;
      else h = (rn-gn)/delta + 4;
      h /= 6;
    }
    return { h: h, s: s, l: l };
  }

  // -----------------------------------------------------------------------
  // Markdown rendering (unchanged)
  // -----------------------------------------------------------------------

  function escapeHtml(v) { return v.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

  function renderInline(line) {
    var t = escapeHtml(line);
    t = t.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    t = t.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>');
    t = t.replace(/`([^`]+)`/g, '<code>$1</code>');
    t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    t = t.replace(/\*([^*]+)\*/g, '<em>$1</em>');
    t = t.replace(/==([^=]+)==/g, '<mark>$1</mark>');
    t = t.replace(/\[\^([^\]]+)\]/g, function(_m, id) { var s = id.replace(/[^a-z0-9_-]+/gi,''); return '<sup class="footnote-ref" id="fnref-'+s+'"><a href="#fn-'+s+'">['+s+']</a></sup>'; });
    return t;
  }

  function renderMarkdown(source) {
    var lines = source.split(/\r?\n/), html = '', inCode = false, listOpen = false, listType = '', codeLang = '';
    var result = extractFootnotes(lines), cleanedLines = result.cleanedLines, footnotes = result.footnotes;
    for (var i = 0; i < cleanedLines.length; i++) {
      var rawLine = cleanedLines[i], line = rawLine.trimEnd();
      if (line.startsWith('```')) {
        if (!inCode) { if (listOpen) { html += closeList(listType); listOpen = false; listType = ''; } var lm = line.match(/^```(\w+)?/); codeLang = (lm&&lm[1])?lm[1].toLowerCase():''; html += codeLang?'<pre><code class="language-'+codeLang+'">':'<pre><code>'; inCode = true; }
        else { html += '</code></pre>'; inCode = false; codeLang = ''; } continue;
      }
      if (inCode) { html += escapeHtml(rawLine)+'\n'; continue; }
      if (isHr(line)) { if (listOpen) { html += closeList(listType); listOpen = false; listType = ''; } html += '<hr>'; continue; }
      if (isTableHeader(line, cleanedLines[i+1])) { if (listOpen) { html += closeList(listType); listOpen = false; listType = ''; } var tl = [line, cleanedLines[i+1]]; i += 2; while (i < cleanedLines.length && isTableRow(cleanedLines[i])) { tl.push(cleanedLines[i]); i++; } i--; html += renderTable(tl); continue; }
      if (line.startsWith('> [!')) { if (listOpen) { html += closeList(listType); listOpen = false; listType = ''; } var co = parseCallout(cleanedLines, i); html += co.html; i = co.nextIndex; continue; }
      if (line.startsWith('> ')) { if (listOpen) { html += closeList(listType); listOpen = false; listType = ''; } var bq = parseBlockquote(cleanedLines, i); html += bq.html; i = bq.nextIndex; continue; }
      if (line.trim().length === 0) { if (listOpen) { html += closeList(listType); listOpen = false; listType = ''; } html += '<div class="md-spacer"></div>'; continue; }
      var ebm = line.match(/^!\[\[([^\]]+?\.base)\]\]$/i);
      if (ebm) { if (listOpen) { html += closeList(listType); listOpen = false; listType = ''; } html += '<div class="md-unsupported">Not supported</div>'; continue; }
      var hm = line.match(/^(#{1,6})\s+(.*)$/);
      if (hm) { if (listOpen) { html += closeList(listType); listOpen = false; listType = ''; } html += '<h'+hm[1].length+'>'+renderInline(hm[2])+'</h'+hm[1].length+'>'; continue; }
      var cm = line.match(/^[-*]\s+\[([ xX])\]\s+(.*)$/);
      if (cm) { if (!listOpen || listType !== 'check') { if (listOpen) html += closeList(listType); html += '<ul class="md-checklist">'; listOpen = true; listType = 'check'; } var ck = cm[1].toLowerCase()==='x'; html += '<li class="md-checklist-item"><span class="'+(ck?'md-checkbox md-checkbox-checked':'md-checkbox')+'" aria-hidden="true"></span><span class="md-checklist-text">'+renderInline(cm[2])+'</span></li>'; continue; }
      var lm2 = line.match(/^[-*]\s+(.*)$/);
      if (lm2) { if (!listOpen || listType !== 'ul') { if (listOpen) html += closeList(listType); html += '<ul>'; listOpen = true; listType = 'ul'; } html += '<li>'+renderInline(lm2[1])+'</li>'; continue; }
      var om = line.match(/^(\d+)\.\s+(.*)$/);
      if (om) { if (!listOpen || listType !== 'ol') { if (listOpen) html += closeList(listType); html += '<ol>'; listOpen = true; listType = 'ol'; } html += '<li>'+renderInline(om[2])+'</li>'; continue; }
      if (listOpen) { html += closeList(listType); listOpen = false; listType = ''; }
      html += '<p>'+renderInline(line)+'</p>';
    }
    if (listOpen) html += closeList(listType);
    if (inCode) html += '</code></pre>';
    if (Object.keys(footnotes).length > 0) html += renderFootnotes(footnotes);
    return html;
  }
  function closeList(t) { return t==='ol'?'</ol>':'</ul>'; }
  function renderTextNodeContent(s) { var l = s.split(/\r?\n/); while (l.length>1&&l[l.length-1].trim()==='') l.pop(); return l.map(renderInline).join('<br>'); }
  function getLineCount(s) { var l = s.split(/\r?\n/); while (l.length>1&&l[l.length-1].trim()==='') l.pop(); return Math.max(1,l.length); }
  function extractFootnotes(lines) { var fn = {}, cl = []; for (var j=0;j<lines.length;j++) { var m=lines[j].match(/^\[\^([^\]]+)\]:(.*)$/); if (m) { var id=m[1].trim(); if(id) fn[id]=m[2].trim(); } else cl.push(lines[j]); } return {cleanedLines:cl,footnotes:fn}; }
  function renderFootnotes(fn) { var items = Object.keys(fn).map(function(id) { var s=id.replace(/[^a-z0-9_-]+/gi,''); return '<li id="fn-'+s+'"><span class="footnote-label">['+s+']</span> '+renderInline(fn[id])+' <a class="footnote-backref" href="#fnref-'+s+'">\u21a9</a></li>'; }).join(''); return '<div class="footnotes"><hr><ol>'+items+'</ol></div>'; }
  function isHr(l) { var t=l.trim(); return t==='---'||t==='***'||t==='___'; }
  function isTableHeader(l,n) { return isTableRow(l)&&isTableSeparator(n||''); }
  function isTableSeparator(l) { return /^(\|?\s*:?-+:?\s*)+\|?$/.test(l.trim()); }
  function isTableRow(l) { return /\|/.test(l); }
  function parseTableRow(l) { return l.trim().replace(/^\|/,'').replace(/\|$/,'').split('|').map(function(c){return c.trim();}); }
  function renderTable(lines) { var h=parseTableRow(lines[0]),b=lines.slice(2).map(parseTableRow); return '<table class="md-table"><thead><tr>'+h.map(function(c){return '<th>'+renderInline(c)+'</th>';}).join('')+'</tr></thead><tbody>'+b.map(function(r){return '<tr>'+r.map(function(c){return '<td>'+renderInline(c)+'</td>';}).join('')+'</tr>';}).join('')+'</tbody></table>'; }
  function parseCallout(lines,si) { var l=lines[si].trim(),m=l.match(/^>\s*\[!\s*([A-Z]+)\s*\]([+-])?\s*(.*)$/i),rt=m?m[1].toLowerCase():'note',ti=m?m[3]:'',meta=getCalloutMeta(rt),content=[],i=si+1; while(i<lines.length&&lines[i].trim().startsWith('>')) { content.push(lines[i].replace(/^>\s?/,'')); i++; } var body=content.map(function(x){return x.trim();}).filter(Boolean).map(function(x){return '<p>'+renderInline(x)+'</p>';}).join(''); var tt=ti||meta.label,th=tt?'<div class="callout-title"><span class="callout-icon">'+meta.icon+'</span><span>'+renderInline(tt)+'</span></div>':''; return {html:'<div class="callout callout-'+meta.type+'">'+th+'<div class="callout-body">'+body+'</div></div>',nextIndex:i-1}; }
  function parseBlockquote(lines,si) { var content=[],i=si; while(i<lines.length&&lines[i].trim().startsWith('>')) { content.push(lines[i].replace(/^>\s?/,'')); i++; } return {html:'<blockquote><div class="md-quote">'+content.map(renderInline).join('<br>')+'</div></blockquote>',nextIndex:i-1}; }
  function getCalloutMeta(rt) { var a={summary:'abstract',tldr:'abstract',hint:'tip',important:'tip',check:'success',done:'success',help:'question',faq:'question',caution:'warning',attention:'warning',fail:'failure',missing:'failure',error:'danger',cite:'quote'}; var t=a[rt]||rt||'note'; var m={note:{label:'Note',icon:iconNote()},abstract:{label:'Abstract',icon:iconAbstract()},info:{label:'Info',icon:iconInfo()},todo:{label:'Todo',icon:iconTodo()},tip:{label:'Tip',icon:iconTip()},success:{label:'Success',icon:iconSuccess()},question:{label:'Question',icon:iconQuestion()},warning:{label:'Warning',icon:iconWarning()},failure:{label:'Failure',icon:iconFailure()},danger:{label:'Danger',icon:iconDanger()},bug:{label:'Bug',icon:iconBug()},example:{label:'Example',icon:iconExample()},quote:{label:'Quote',icon:iconQuote()}}; var r=m[t]||m.note; return {type:t,label:r.label,icon:r.icon}; }
  function iconNote(){return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h12l4 4v12H4z" fill="none" stroke="currentColor" stroke-width="2"/><path d="M16 4v4h4" fill="none" stroke="currentColor" stroke-width="2"/></svg>';}
  function iconAbstract(){return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 6h14M5 12h14M5 18h10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';}
  function iconInfo(){return '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 10v7M12 7h.01" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';}
  function iconTodo(){return '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 12l2.5 2.5L16 9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';}
  function iconTip(){return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a7 7 0 0 0-4 12c1 1 1.5 2 1.5 3h5c0-1 .5-2 1.5-3A7 7 0 0 0 12 3z" fill="none" stroke="currentColor" stroke-width="2"/><path d="M9 21h6" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';}
  function iconSuccess(){return '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 12l2.5 2.5L16 9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';}
  function iconQuestion(){return '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M9.5 9.5a2.5 2.5 0 0 1 5 0c0 2-2.5 2-2.5 4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M12 17h.01" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';}
  function iconWarning(){return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l9 16H3z" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 9v5M12 17h.01" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';}
  function iconFailure(){return '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M9 9l6 6M15 9l-6 6" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';}
  function iconDanger(){return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l9 9-9 9-9-9z" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 8v6M12 17h.01" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';}
  function iconBug(){return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 9a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0z" fill="none" stroke="currentColor" stroke-width="2"/><path d="M6 9h12M6 15h12M12 6V3" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';}
  function iconExample(){return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h12l-2 8H8z" fill="none" stroke="currentColor" stroke-width="2"/><path d="M10 11v5a2 2 0 0 0 4 0v-5" fill="none" stroke="currentColor" stroke-width="2"/></svg>';}
  function iconQuote(){return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7h6v6H7zM11 11l-2 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M13 7h6v6h-6zM17 11l-2 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';}
  function shouldUseCustomMarkdown(text) { var l=text.split(/\r?\n/); for(var i=0;i<l.length;i++){var ln=l[i].trim(); if (/^(#{1,6}\s|```|~~~|[-*+]\s|\d+[.)]\s)/.test(ln))return true; if(ln.startsWith('> [!'))return true; if(ln.startsWith('>'))return true; if(/^[-*]\s+\[[ xX]\]\s+/.test(ln))return true; if(/^`[^`]+`$/.test(ln))return true; if(ln.includes('==')&&/==[^=]+==/.test(ln))return true; if(ln.startsWith('---')||ln.startsWith('***')||ln.startsWith('___'))return true; if(ln.includes('|')&&isTableSeparator((l[i+1]||'').trim()))return true; if(ln.startsWith('[^')||ln.includes('[^'))return true; } return false; }

  // -----------------------------------------------------------------------
  // Mini canvas, file helpers
  // -----------------------------------------------------------------------

  function isCanvasFile(n){if(n&&n._isCanvas)return true;if(!n||typeof n.file!=='string')return false;return n.file.toLowerCase().endsWith('.canvas');}
  function getCanvasData(n){if(n&&n._canvasData)return n._canvasData;if(!n||typeof n._fileText!=='string')return null;try{return JSON.parse(n._fileText.replace(/^\uFEFF/,'').trimStart());}catch(_){return null;}}
  function isImageFile(n){if(n&&n._isImage)return true;if(!n||typeof n.file!=='string')return false;return /\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i.test(n.file);}

  function renderMiniCanvas(cd,w,h){var wr=document.createElement('div');wr.className='mini-canvas';var ns=Array.isArray(cd.nodes)?cd.nodes:[],es=Array.isArray(cd.edges)?cd.edges:[];if(ns.length===0)return wr;var mn=ns.map(function(n){var sz=getMiniNodeSize(n);return assignOwn({},n,{_miniWidth:sz.w,_miniHeight:sz.h});});var bounds=getMiniBounds(mn);var pad=24,vw=Math.max(1,bounds.maxX-bounds.minX),vh=Math.max(1,bounds.maxY-bounds.minY),sc=Math.min((w-pad)/vw,(h-pad)/vh),ox=-bounds.minX*sc+pad/2,oy=-bounds.minY*sc+pad/2;var svg=svgEl('svg');svg.setAttribute('viewBox','0 0 '+w+' '+h);svg.setAttribute('width',String(w));svg.setAttribute('height',String(h));svg.classList.add('mini-canvas-svg');var nm=new Map();mn.forEach(function(n){nm.set(n.id,n);});es.forEach(function(e){var f=nm.get(e.fromNode),t=nm.get(e.toNode);if(!f||!t)return;var s1=getMiniAnchor(f,e.fromSide||'right'),e1=getMiniAnchor(t,e.toSide||'left'),p=svgEl('path'),s={x:s1.x*sc+ox,y:s1.y*sc+oy},ee={x:e1.x*sc+ox,y:e1.y*sc+oy},ddx=Math.max(20,Math.abs(ee.x-s.x)*0.4),ddy=Math.max(20,Math.abs(ee.y-s.y)*0.2);var c1={x:s.x+(e.fromSide==='left'?-ddx:e.fromSide==='right'?ddx:0),y:s.y+(e.fromSide==='top'?-ddy:e.fromSide==='bottom'?ddy:0)},c2={x:ee.x+(e.toSide==='left'?-ddx:e.toSide==='right'?ddx:0),y:ee.y+(e.toSide==='top'?-ddy:e.toSide==='bottom'?ddy:0)};p.setAttribute('d','M '+s.x+' '+s.y+' C '+c1.x+' '+c1.y+' '+c2.x+' '+c2.y+' '+ee.x+' '+ee.y);p.setAttribute('class','mini-edge');var mc=resolveMiniColor(e.color);if(mc)p.setAttribute('stroke',mc);svg.appendChild(p);});mn.forEach(function(n){var r=svgEl('rect'),rw=Math.max(14,(n._miniWidth||100)*sc),rh=Math.max(10,(n._miniHeight||40)*sc);r.setAttribute('x',String((n.x||0)*sc+ox));r.setAttribute('y',String((n.y||0)*sc+oy));r.setAttribute('rx','6');r.setAttribute('ry','6');r.setAttribute('width',String(rw));r.setAttribute('height',String(rh));r.setAttribute('class','mini-node color-'+(n.color||'0'));var mc=resolveMiniColor(n.color);if(mc){r.setAttribute('fill',mc);r.setAttribute('stroke',mc);}svg.appendChild(r);});wr.appendChild(svg);return wr;}
  function getMiniNodeSize(n){return {w:clamp(n.width||120,80,160),h:clamp(n.height||44,32,72)};}
  function getMiniBounds(ns){var mnX=Infinity,mnY=Infinity,mxX=-Infinity,mxY=-Infinity;ns.forEach(function(n){var x=n.x||0,y=n.y||0,w=n._miniWidth||200,h=n._miniHeight||80;mnX=Math.min(mnX,x);mnY=Math.min(mnY,y);mxX=Math.max(mxX,x+w);mxY=Math.max(mxY,y+h);});if(!Number.isFinite(mnX)){mnX=0;mnY=0;mxX=800;mxY=600;}return {minX:mnX,minY:mnY,maxX:mxX,maxY:mxY};}
  function getMiniAnchor(n,s){var x=n.x||0,y=n.y||0,w=n._miniWidth||200,h=n._miniHeight||80;switch(s){case 'left':return {x:x,y:y+h/2};case 'right':return {x:x+w,y:y+h/2};case 'top':return {x:x+w/2,y:y};case 'bottom':return {x:x+w/2,y:y+h};default:return {x:x+w,y:y+h/2};}}
  function resolveMiniColor(v){if(!v)return null;var r=String(v).trim();if(!r||r==='0')return null;if(PALETTE[r])return PALETTE[r];if(r.startsWith('#')||r.startsWith('rgb'))return r;return null;}
  async function loadCanvasPreview(node,container,w,h){if(!node._fileUri||container.dataset.loaded==='true')return;container.dataset.loaded='true';try{var res=await fetch(node._fileUri);if(!res.ok)return;var text=await res.text();var data=JSON.parse(text.trim()||'{}');container.replaceWith(renderMiniCanvas(data,w,h));}catch(_){}}

  // -----------------------------------------------------------------------
  // Code highlighting
  // -----------------------------------------------------------------------

  function highlightCodeBlocks(container){if(!container)return;var blocks=container.querySelectorAll('pre code');for(var j=0;j<blocks.length;j++){var ce=blocks[j];if(ce.dataset.highlighted==='true')continue;var lang=getCodeLanguage(ce);ce.innerHTML=simpleHighlight(ce.textContent||'',lang);ce.dataset.highlighted='true';}}
  function getCodeLanguage(ce){var m=(ce.className||'').match(/language-([a-z0-9_-]+)/i);return (m&&m[1])?m[1].toLowerCase():'';}
  function simpleHighlight(code,lang){var kw=getKeywordsForLanguage(lang),pats=[{type:'comment',regex:/\/\/[^\n]*|\/\*[\s\S]*?\*\//g},{type:'string',regex:/`(?:\\.|[^`])*`|"(?:\\.|[^"])*"|'(?:\\.|[^'])*'/g},{type:'number',regex:/\b\d+(?:\.\d+)?\b/g}];if(kw.length>0)pats.push({type:'keyword',regex:new RegExp('\\b('+kw.join('|')+')\\b','g')});if(lang==='json'){pats.push({type:'literal',regex:/\b(true|false|null)\b/g});pats.push({type:'attr',regex:/"(?:\\.|[^"])*"(?=\s*:)/g});}var tokens=[],idx=0;while(idx<code.length){var next=null,nt='';for(var p=0;p<pats.length;p++){pats[p].regex.lastIndex=idx;var m=pats[p].regex.exec(code);if(m&&(!next||m.index<next.index)){next=m;nt=pats[p].type;}}if(!next){tokens.push(escapeHtml(code.slice(idx)));break;}if(next.index>idx)tokens.push(escapeHtml(code.slice(idx,next.index)));tokens.push(wrapToken(next[0],nt));idx=next.index+next[0].length;}return tokens.join('');}
  function wrapToken(v,t){var tx=escapeHtml(v),cls={comment:'hljs-comment',string:'hljs-string',number:'hljs-number',keyword:'hljs-keyword',literal:'hljs-literal',attr:'hljs-attribute'};return cls[t]?'<span class="'+cls[t]+'">'+tx+'</span>':tx;}
  function getKeywordsForLanguage(lang){switch(lang){case 'go':return ['break','case','chan','const','continue','default','defer','else','fallthrough','for','func','go','goto','if','import','interface','map','package','range','return','select','struct','switch','type','var'];case 'js':case 'javascript':case 'ts':case 'typescript':return ['break','case','catch','class','const','continue','debugger','default','delete','do','else','export','extends','finally','for','function','if','import','in','instanceof','let','new','return','super','switch','this','throw','try','typeof','var','void','while','with','yield'];case 'py':case 'python':return ['and','as','assert','break','class','continue','def','del','elif','else','except','False','finally','for','from','global','if','import','in','is','lambda','None','nonlocal','not','or','pass','raise','return','True','try','while','with','yield'];default:return [];}}

  // -----------------------------------------------------------------------
  // Utility
  // -----------------------------------------------------------------------

  function hasLocalDraft() {
    return !!canvasData && !window.CanvasSync.equal(persistenceData(), sourceData);
  }
  function setSettings(settings) {
    if (settings.readOnly === true && !readOnly() && hasLocalDraft()) showConflict(['read-only enabled with unsaved changes']);
    assignOwn(preferences, settings);
    if (typeof settings.snapping === 'boolean') snappingEnabled = settings.snapping;
    document.body.classList.toggle('canvas-read-only', readOnly());
    document.body.classList.toggle('canvas-hide-labels', preferences.showLabels === false);
    if (preferences.readOnly) {
      stageEl.querySelectorAll('.node-text-editor,.group-label-editor,.edge-label-editor').forEach(function(el) { el.remove(); });
      stageEl.querySelectorAll('.group-label').forEach(function(el) { el.style.visibility = ''; });
      hideConnectContextMenu();
      if (connectState) { connectState.tempGroup.remove(); connectState = null; }
      mode = 'idle';
      dragState = resizeState = null;
      document.body.classList.remove('canvas-gesture');
      completeFlush();
    }
    applyTransform();
    window.dispatchEvent(new CustomEvent('canvas-settings-changed', { detail: preferences }));
  }
  function publicRefresh() { if (!canvasData) return; var selected = Array.from(selectedNodeIds); renderCanvas({ data: canvasData, sourceData: sourceData }); selectNodes(selected.filter(function(id) { return !!findNode(id); })); }
  function publicMutate(fn) {
    if (!canvasData || readOnly() || syncConflict) return false;
    var previous = new Map(canvasData.nodes.map(function(n) { return [n.id, { x:n.x,y:n.y,width:n.width,height:n.height,type:n.type }]; }));
    fn(canvasData);
    // Carry unchanged descendants when a layout/action moves their containing group.
    // Explicitly arranged descendants keep their own new positions; the smallest moved
    // containing group owns descendants shared by nested selections.
    var groups = canvasData.nodes.filter(function(n) { var before=previous.get(n.id);return before&&n.type==='group'&&(n.x!==before.x||n.y!==before.y); }).sort(function(a,b) {return a.width*a.height-b.width*b.height;});
    var carried = new Set();
    groups.forEach(function(group) {
      var beforeGroup=previous.get(group.id),dx=group.x-beforeGroup.x,dy=group.y-beforeGroup.y;
      canvasData.nodes.forEach(function(node) {
        var before=previous.get(node.id);
        if(!before||node.id===group.id||carried.has(node.id)||node.x!==before.x||node.y!==before.y)return;
        if(before.x>=beforeGroup.x&&before.y>=beforeGroup.y&&before.x+before.width<=beforeGroup.x+beforeGroup.width&&before.y+before.height<=beforeGroup.y+beforeGroup.height) {
          node.x+=dx;node.y+=dy;carried.add(node.id);
        }
      });
    });
    publicRefresh(); scheduleSave(); return true;
  }
  function addRawNodes(nodes, edges, freshIds, center) {
    if (!canvasData || readOnly()) return [];
    var copies = JSON.parse(JSON.stringify(nodes)); var idMap = new Map();
    var offset = { x: 0, y: 0 };
    if (center && copies.length) { var bounds = getBounds(copies); var view = window.CanvasApp.getViewCenter(); offset.x = view.x - (bounds.minX + bounds.maxX) / 2; offset.y = view.y - (bounds.minY + bounds.maxY) / 2; }
    copies.forEach(function(n) { var previous = n.id; if (freshIds || !n.id || findNode(n.id)) n.id = generateId(); idMap.set(previous,n.id); n.x = Math.round(n.x + offset.x); n.y = Math.round(n.y + offset.y); importedNodeSources.set(n.id, JSON.parse(JSON.stringify(n))); canvasData.nodes.push(n); });
    (edges || []).forEach(function(e) { var copy = assignOwn({}, e, { id: generateId(), fromNode: idMap.get(e.fromNode), toNode: idMap.get(e.toNode) }); if (copy.fromNode && copy.toNode) canvasData.edges.push(copy); });
    publicRefresh(); selectNodes(copies.map(function(n) { return n.id; })); scheduleSave(); return copies;
  }
  function fitNodes(ids) {
    if (!canvasData) return;
    var nodes = ids && ids.length ? canvasData.nodes.filter(function(n) { return ids.includes(n.id); }) : canvasData.nodes;
    if (!nodes.length) return;
    var bounds = getBounds(nodes), rect = viewportEl.getBoundingClientRect();
    scale = clamp(Math.min((rect.width - 100) / Math.max(1,bounds.maxX-bounds.minX), (rect.height - 100) / Math.max(1,bounds.maxY-bounds.minY)), .1, 4);
    panX = rect.width/2 - (bounds.minX+bounds.maxX)*scale/2 - baseOffsetX;
    panY = rect.height/2 - (bounds.minY+bounds.maxY)*scale/2 - baseOffsetY; applyTransform();
  }
  function renderRichContent(el,node) {
    if (!window.CanvasContent || !window.CanvasContent.render) return false;
    var content = window.CanvasContent.render(node, { postMessage: function(message) { vscodeApi.postMessage(message); }, escapeHtml: escapeHtml, app: window.CanvasApp });
    if (!content) return false; el.appendChild(content); return true;
  }
  function installPublicApi() {
    window.CanvasApp = {
      getState: function() { return vscodeApi.getState() || {}; }, setState: function(patch) { vscodeApi.setState(assignOwn({},vscodeApi.getState()||{},patch)); },
      renderMarkdown: renderMarkdown,
      getData: cleanCanvas, getSelection: function() { return canvasData ? canvasData.nodes.filter(function(n) { return selectedNodeIds.has(n.id); }) : []; },
      getSelectedIds: function() { return Array.from(selectedNodeIds); }, getSelectedEdge: function() { return selectedEdgeId; },
      getNodeElement: function(id) { return nodeElMap.get(id); }, isReadOnly: readOnly,
      getViewport: function() { var r=viewportEl.getBoundingClientRect(); return { panX:panX,panY:panY,baseOffsetX:baseOffsetX,baseOffsetY:baseOffsetY,scale:scale,width:r.width,height:r.height }; },
      getViewCenter: function() { var r=viewportEl.getBoundingClientRect();return clientToCanvas(r.width/2+r.left,r.height/2+r.top); },
      history: requestHistory,
      sendMessage: function(message) { vscodeApi.postMessage(message); }, postMessage: function(message) { vscodeApi.postMessage(message); },
      mutate: publicMutate, refresh: publicRefresh, save: scheduleSave, scheduleSave: scheduleSave, select: selectNodes,
      addNodes: function(nodes,edges) { return addRawNodes(nodes,edges,false,false); }, importNodes: function(nodes,edges) { return addRawNodes(nodes,edges,true,true); },
      updateNode: function(id,patch) { return publicMutate(function() { var node=findNode(id); if(node) assignOwn(node,patch); }); },
      setSettings: setSettings, getSettings: function() { return assignOwn({},preferences); }, fit:fitNodes,
      zoom: function(factor) { var r=viewportEl.getBoundingClientRect();var center=clientToCanvas(r.width/2,r.height/2);scale=clamp(scale*factor,.1,4);panX=r.width/2-center.x*scale-baseOffsetX;panY=r.height/2-center.y*scale-baseOffsetY;applyTransform(); },
      resetZoom: function() { scale=1;applyTransform(); },
      subscribeRender: function(fn) { renderSubscribers.push(fn);return function() { renderSubscribers=renderSubscribers.filter(function(x){return x!==fn;}); }; },
      generateId:generateId, editEdge:editEdgeLabel, deleteEdge:deleteSelectedEdge, selectEdge:selectEdge,
      clientToCanvas:clientToCanvas, flush:function() { return new Promise(function(resolve) { publicFlushWaiters.push(resolve); flushSave(); completeFlush(); }); },
    };
    window.dispatchEvent(new Event('canvas-app-ready'));
  }

  function clamp(v,mn,mx){return Math.min(mx,Math.max(mn,v));}
  function svgEl(tag){return document.createElementNS('http://www.w3.org/2000/svg',tag);}

})();
