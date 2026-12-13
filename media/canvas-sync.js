/* Shared, conservative JSON Canvas three-way merge. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CanvasSync = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  var missing = {};
  function equal(a, b) {
    if (a === b) return true;
    if (a === missing || b === missing) return false;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    var keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(function(key) { return Object.prototype.hasOwnProperty.call(b, key) && equal(a[key], b[key]); });
  }
  function merge(base, local, remote) {
    var conflicts = [];
    function visit(b, l, r, path) {
      if (equal(l, b)) return r;
      if (equal(r, b) || equal(l, r)) return l;
      if (l !== missing && r !== missing && b !== missing && l && r && b &&
          typeof l === 'object' && typeof r === 'object' && typeof b === 'object' &&
          !Array.isArray(l) && !Array.isArray(r) && !Array.isArray(b)) {
        var result = {};
        new Set(Object.keys(b).concat(Object.keys(l), Object.keys(r))).forEach(function (key) {
          var value = visit(Object.prototype.hasOwnProperty.call(b, key) ? b[key] : missing,
            Object.prototype.hasOwnProperty.call(l, key) ? l[key] : missing,
            Object.prototype.hasOwnProperty.call(r, key) ? r[key] : missing, path + '.' + key);
          if (value !== missing) Object.defineProperty(result, key, {value: value, enumerable: true, writable: true, configurable: true});
        });
        return result;
      }
      if ((path === '$.nodes' || path === '$.edges') && Array.isArray(l) && Array.isArray(r) && (Array.isArray(b) || b === missing)) {
        var bm = new Map((b === missing ? [] : b).map(function (v) { return [v.id, v]; }));
        var lm = new Map(l.map(function (v) { return [v.id, v]; }));
        var rm = new Map(r.map(function (v) { return [v.id, v]; }));
        var out = [];
        var baseOrder = (b === missing ? [] : b).map(function(v) { return v.id; });
        var commonOrder = function(values) { return values.filter(function(v) { return bm.has(v.id) && lm.has(v.id) && rm.has(v.id); }).map(function(v) { return v.id; }); };
        var survivingBase = baseOrder.filter(function(id) { return lm.has(id) && rm.has(id); });
        if (!equal(commonOrder(l), survivingBase) && !equal(commonOrder(r), survivingBase) && !equal(commonOrder(l), commonOrder(r))) conflicts.push(path + '.order');
        // Remote ordering wins unless only the local side reordered existing items.
        var order = equal(commonOrder(r), survivingBase) ? l.concat(r) : r.concat(l);
        var seen = new Set();
        order.forEach(function(v) {
          if (seen.has(v.id)) return;
          seen.add(v.id);
          var value = visit(bm.has(v.id) ? bm.get(v.id) : missing, lm.has(v.id) ? lm.get(v.id) : missing,
            rm.has(v.id) ? rm.get(v.id) : missing, path + '[' + v.id + ']');
          if (value !== missing) out.push(value);
        });
        // Preserve new items' positions as well as existing items' draw order.
        // Concatenating the sides would move every remote prepend/insert to the top.
        var byId = new Map(out.map(function(v) { return [v.id, v]; }));
        var successors = new Map(out.map(function(v) { return [v.id, new Set()]; }));
        var indegree = new Map(out.map(function(v) { return [v.id, 0]; }));
        function constrain(before, after) {
          if (before === after || !byId.has(before) || !byId.has(after) || successors.get(before).has(after)) return;
          successors.get(before).add(after);
          indegree.set(after, indegree.get(after) + 1);
        }
        var spine = order.filter(function(v) { return bm.has(v.id) && byId.has(v.id); });
        var spineSeen = new Set();
        spine = spine.filter(function(v) { if (spineSeen.has(v.id)) return false; spineSeen.add(v.id); return true; });
        for (var i = 1; i < spine.length; i++) constrain(spine[i - 1].id, spine[i].id);
        [l, r].forEach(function(side) {
          var surviving = side.filter(function(v) { return byId.has(v.id); });
          for (var i = 1; i < surviving.length; i++) {
            if (!bm.has(surviving[i - 1].id) || !bm.has(surviving[i].id)) constrain(surviving[i - 1].id, surviving[i].id);
          }
        });
        var sorted = [], emitted = new Set();
        while (sorted.length < out.length) {
          var next = out.find(function(v) { return !emitted.has(v.id) && indegree.get(v.id) === 0; });
          if (!next) { conflicts.push(path + '.order'); return out; }
          emitted.add(next.id); sorted.push(next);
          successors.get(next.id).forEach(function(id) { indegree.set(id, indegree.get(id) - 1); });
        }
        return sorted;
      }
      conflicts.push(path);
      return l; // Keep the recoverable draft; callers must not save conflicted results.
    }
    return { data: visit(base || {}, local || {}, remote || {}, '$'), conflicts: conflicts };
  }
  return { merge: merge, equal: equal };
});
