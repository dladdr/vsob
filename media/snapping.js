/* Shared by the webview and the snapping regression tests. */
(function(root) {
  'use strict';

  function box(node, start, dx, dy) {
    return {
      x: (start ? start.x + dx : node.x) || 0,
      y: (start ? start.y + dy : node.y) || 0,
      width: node.width || 200, height: node.height || 80,
    };
  }

  function anchors(rect, axis) {
    var start = rect[axis], size = rect[axis === 'x' ? 'width' : 'height'];
    return [
      { kind: 'edge', value: start },
      { kind: 'center', value: start + size / 2 },
      { kind: 'edge', value: start + size },
    ];
  }

  // Find the nearest alignment on each axis, then collect ALL exact matches
  // at the resulting position, rather than drawing only the winning pair.
  function snapMovement(nodes, starts, dx, dy, scale) {
    var moving = nodes.filter(function(n) { return starts.has(n.id); });
    var targets = nodes.filter(function(n) { return !starts.has(n.id); });
    var threshold = 8 / scale;
    ['x', 'y'].forEach(function(axis) {
      var best = null;
      moving.forEach(function(n) {
        var from = anchors(box(n, starts.get(n.id), dx, dy), axis);
        targets.forEach(function(t) {
          var to = anchors(box(t), axis);
          from.forEach(function(a) { to.forEach(function(b) {
            if (a.kind !== b.kind) return;
            var delta = b.value - a.value;
            if (Math.abs(delta) <= threshold && (best === null || Math.abs(delta) < Math.abs(best))) best = delta;
          }); });
        });
      });
      if (best !== null) {
        if (axis === 'x') dx += best; else dy += best;
      }
    });

    var guides = new Map();
    function addPoints(guide, rect) {
      if (guide.kind === 'center') {
        guide.points.push({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
      } else if (guide.axis === 'x') {
        guide.points.push({ x: guide.coordinate, y: rect.y }, { x: guide.coordinate, y: rect.y + rect.height });
      } else {
        guide.points.push({ x: rect.x, y: guide.coordinate }, { x: rect.x + rect.width, y: guide.coordinate });
      }
    }
    ['x', 'y'].forEach(function(axis) {
      moving.forEach(function(n) {
        var rect = box(n, starts.get(n.id), dx, dy);
        targets.forEach(function(t) {
          var targetRect = box(t);
          anchors(rect, axis).forEach(function(a) { anchors(targetRect, axis).forEach(function(b) {
            if (a.kind !== b.kind || Math.abs(a.value - b.value) > 0.00001) return;
            var key = axis + ':' + a.kind + ':' + b.value;
            if (!guides.has(key)) guides.set(key, { axis: axis, kind: a.kind, coordinate: b.value, points: [] });
            var guide = guides.get(key);
            addPoints(guide, rect);
            addPoints(guide, targetRect);
          }); });
        });
      });
    });
    return { dx: dx, dy: dy, guides: Array.from(guides.values()).map(function(guide) {
      var unique = new Map();
      guide.points.forEach(function(p) { unique.set(p.x + ':' + p.y, p); });
      guide.points = Array.from(unique.values());
      return guide;
    }) };
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { snapMovement: snapMovement };
  else root.CanvasSnapping = { snapMovement: snapMovement };
})(typeof window !== 'undefined' ? window : globalThis);
