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

  function selectionBox(moving, starts, dx, dy) {
    var rects = moving.map(function(n) { return box(n, starts.get(n.id), dx, dy); });
    if (!rects.length) return null;
    var x = Math.min.apply(null, rects.map(function(r) { return r.x; }));
    var y = Math.min.apply(null, rects.map(function(r) { return r.y; }));
    return { x:x, y:y, width:Math.max.apply(null,rects.map(function(r){return r.x+r.width;}))-x,
      height:Math.max.apply(null,rects.map(function(r){return r.y+r.height;}))-y };
  }

  // Equal empty space between facing edges, both between neighbours and when
  // extending an existing row/column. Work on selection bounds, never its members.
  function spacingCandidates(rect, targets, axis) {
    if (!rect) return [];
    var size = axis === 'x' ? 'width' : 'height', cross = axis === 'x' ? 'y' : 'x';
    var crossSize = axis === 'x' ? 'height' : 'width', epsilon = 0.00001;
    function overlap(a,b) { return Math.min(a[cross]+a[crossSize], b[cross]+b[crossSize]) > Math.max(a[cross],b[cross]); }
    var lane = targets.map(function(n){return box(n);}).filter(function(t){return overlap(rect,t);})
      .sort(function(a,b){return a[axis]-b[axis];});
    var before = lane.filter(function(t){return t[axis]+t[size]<=rect[axis]+epsilon;}).pop();
    var after = lane.find(function(t){return t[axis]>=rect[axis]+rect[size]-epsilon;});
    var candidates = [];
    function add(position, pairs) {
      if (Math.abs(position-Math.round(position))>epsilon) return;
      if (before && position<before[axis]+before[size]-epsilon) return;
      if (after && position+rect[size]>after[axis]+epsilon) return;
      candidates.push({ delta:position-rect[axis], pairs:pairs });
    }
    if (before && after && overlap(before,after) && after[axis]-before[axis]-before[size]>rect[size])
      add((before[axis]+before[size]+after[axis]-rect[size])/2, [[before,rect],[rect,after]]);
    for (var i=1;i<lane.length;i++) {
      var a=lane[i-1], b=lane[i], gap=b[axis]-a[axis]-a[size];
      if (gap<=epsilon || !overlap(a,b)) continue;
      if (before) add(before[axis]+before[size]+gap, [[a,b],[before,rect]]);
      if (after) add(after[axis]-gap-rect[size], [[rect,after],[a,b]]);
    }
    return candidates;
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
      spacingCandidates(selectionBox(moving,starts,dx,dy),targets,axis).forEach(function(candidate) {
        if (Math.abs(candidate.delta)<=threshold && (best===null || Math.abs(candidate.delta)<Math.abs(best))) best=candidate.delta;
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
    ['x','y'].forEach(function(axis) {
      spacingCandidates(selectionBox(moving,starts,dx,dy),targets,axis).forEach(function(candidate) {
        if (Math.abs(candidate.delta)>0.00001) return;
        var size=axis==='x'?'width':'height',cross=axis==='x'?'y':'x',crossSize=axis==='x'?'height':'width';
        var segments=candidate.pairs.map(function(pair) {
          var a=pair[0],b=pair[1],p=(Math.max(a[cross],b[cross])+Math.min(a[cross]+a[crossSize],b[cross]+b[crossSize]))/2;
          return axis==='x'?{x1:a.x+a.width,y1:p,x2:b.x,y2:p}:{x1:p,y1:a.y+a.height,x2:p,y2:b.y};
        });
        var key='spacing:'+axis+':'+JSON.stringify(segments);
        guides.set(key,{kind:'spacing',axis:axis,segments:segments,points:[]});
      });
    });
    return { dx: dx, dy: dy, guides: Array.from(guides.values()).map(function(guide) {
      var unique = new Map();
      guide.points.forEach(function(p) { unique.set(p.x + ':' + p.y, p); });
      guide.points = Array.from(unique.values());
      return guide;
    }) };
  }

  function snapResize(nodes, excludedIds, rect, handle, scale) {
    var result = Object.assign({}, rect), guides = [], threshold = 8 / scale;
    ['x','y'].forEach(function(axis) {
      var low = axis === 'x' ? 'w' : 'n', high = axis === 'x' ? 'e' : 's', size = axis === 'x' ? 'width' : 'height';
      if (!handle.includes(low) && !handle.includes(high)) return;
      var isLow = handle.includes(low), current = result[axis] + (isLow ? 0 : result[size]);
      var candidates = [];
      nodes.forEach(function(n) { if (excludedIds.has(n.id)) return; anchors(n,axis).forEach(function(a) { if (Math.abs(a.value-current) <= threshold) candidates.push(a.value); }); });
      if (!candidates.length) return;
      candidates.sort(function(a,b) { return Math.abs(a-current)-Math.abs(b-current); });
      var target = Math.round(candidates[0]), delta = target-current;
      if (isLow) { result[axis] += delta; result[size] -= delta; } else result[size] += delta;
      var points=[];
      function edgePoints(n,value) { if(axis==='x') return [{x:value,y:n.y},{x:value,y:n.y+n.height}]; return [{x:n.x,y:value},{x:n.x+n.width,y:value}]; }
      points.push.apply(points,edgePoints(result,target));
      nodes.forEach(function(n) { if(excludedIds.has(n.id))return; if(anchors(n,axis).some(function(a){return a.value===target;})) points.push.apply(points,edgePoints(n,target)); });
      guides.push({axis:axis,points:points});
    });
    return {rect:result,guides:guides};
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { snapMovement: snapMovement, snapResize: snapResize };
  else root.CanvasSnapping = { snapMovement: snapMovement, snapResize: snapResize };
})(typeof window !== 'undefined' ? window : globalThis);
