/* Shared chart primitives (progress charts view + detail overview §6.8 charts).
   Single source for donut / aligned bar rows / multi-series line so the two pages
   render identical DOM and semantics (unified palette, denominators, triple
   encoding, role=img + aria-label). Loaded as a plain script: window.PtaskCharts.
   No animation; all text via textContent (task text is untrusted). */
(function (global) {
  'use strict';

  var RING_ORDER = ['done', 'doing', 'blocked', 'open', 'cancelled'];
  var RING_COLORS = { done: 'var(--green)', doing: 'var(--accent)', blocked: 'var(--red)', open: 'var(--muted)', cancelled: 'var(--line)' };

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function svgEl(tag, attrs) {
    var node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    Object.keys(attrs || {}).forEach(function (key) { node.setAttribute(key, attrs[key]); });
    return node;
  }

  /* Status donut. options: { labels: {key:text}, describe: fn(counts)->string }.
     Reproduces the §6.8 G1 DOM exactly (g1 / g1-ring / g1-legend*). */
  function statusRing(progress, options) {
    var opts = options || {};
    var labels = opts.labels || {};
    var value = progress || {};
    var segments = value.segments || {};
    var counts = {};
    var sum = 0;
    RING_ORDER.forEach(function (key) {
      counts[key] = Number(segments[key]) || 0;
      sum += counts[key];
    });
    var wrap = el('div', 'g1');
    wrap.setAttribute('role', 'img');
    wrap.setAttribute('aria-label', opts.describe
      ? opts.describe(counts)
      : RING_ORDER.map(function (key) { return (labels[key] || key) + ' ' + counts[key]; }).join(', '));
    var svg = svgEl('svg', { class: 'g1-ring', viewBox: '0 0 42 42', 'aria-hidden': 'true', focusable: 'false' });
    if (!sum) {
      svg.appendChild(svgEl('circle', { cx: '21', cy: '21', r: '15.9155', fill: 'none', stroke: 'var(--line)', 'stroke-width': '5' }));
    } else {
      var start = 0;
      RING_ORDER.forEach(function (key) {
        if (!counts[key]) return;
        var pct = (counts[key] * 100) / sum;
        var circle = svgEl('circle', { cx: '21', cy: '21', r: '15.9155', fill: 'none', stroke: RING_COLORS[key], 'stroke-width': '5', transform: 'rotate(-90 21 21)' });
        circle.style.strokeDasharray = pct.toFixed(3) + ' ' + (100 - pct).toFixed(3);
        circle.style.strokeDashoffset = (-start).toFixed(3);
        svg.appendChild(circle);
        start += pct;
      });
    }
    wrap.appendChild(svg);
    var legend = el('ul', 'g1-legend');
    RING_ORDER.forEach(function (key) {
      var item = el('li', 'g1-legend__item');
      var dot = el('span', 'g1-legend__dot');
      dot.style.background = RING_COLORS[key];
      item.appendChild(dot);
      item.appendChild(el('span', 'g1-legend__label', labels[key] || key));
      item.appendChild(el('b', 'g1-legend__count', String(counts[key])));
      legend.appendChild(item);
    });
    wrap.appendChild(legend);
    return wrap;
  }

  /* Aligned bar rows: fixed-width label column, aligned track column, value column.
     rows: [{ label, valueText, fillPct?, color?, segments?: [{pct, color}] }] */
  function barRows(container, rows, emptyText) {
    container.replaceChildren();
    if (!rows || !rows.length) {
      var empty = el('div', 'chart-empty');
      if (emptyText) empty.textContent = String(emptyText);
      container.appendChild(empty);
      return;
    }
    var list = el('div', 'chart-rows');
    rows.forEach(function (row) {
      var line = el('div', 'chart-row');
      var label = el('span', 'chart-label', row.label);
      label.title = row.label;
      line.appendChild(label);
      var track = el('div', 'chart-track');
      if (row.segments && row.segments.length) {
        row.segments.forEach(function (seg) {
          if (!seg.pct) return;
          var fill = el('div', 'chart-fill');
          fill.style.width = seg.pct + '%';
          fill.style.background = seg.color;
          track.appendChild(fill);
        });
      } else {
        var fill = el('div', 'chart-fill');
        fill.style.width = (row.fillPct || 0) + '%';
        fill.style.background = row.color || 'var(--accent)';
        track.appendChild(fill);
      }
      line.appendChild(track);
      line.appendChild(el('span', 'chart-value', row.valueText));
      list.appendChild(line);
    });
    container.appendChild(list);
  }

  /* Multi-series line chart with end value labels and optional x date labels.
     series: [{ name, color, dash?, area?, points: number[] }]
     options: { legend?: HTMLElement, dates?: Date[], aria?: string, height? } */
  function lineChart(container, series, options) {
    var opts = options || {};
    var days = (series[0] && series[0].points.length) || 0;
    var W = 520, H = opts.height || 160, padL = 30, padB = 18, padT = 12;
    container.replaceChildren();
    var svg = svgEl('svg', { class: 'chart-svg', viewBox: '0 0 ' + W + ' ' + H });
    var max = 1;
    series.forEach(function (s) { s.points.forEach(function (v) { if (v > max) max = v; }); });
    var x = function (i) { return padL + (i / Math.max(1, days - 1)) * (W - padL - 10); };
    var y = function (v) { return H - padB - (v / max) * (H - padB - padT); };
    [0, Math.round(max / 2), max].forEach(function (tick) {
      svg.appendChild(svgEl('line', { x1: padL, x2: W - 10, y1: y(tick), y2: y(tick), stroke: 'var(--line)', 'stroke-width': 1 }));
      var label = svgEl('text', { x: 2, y: y(tick) + 3, fill: 'var(--muted)', 'font-size': 9 });
      label.textContent = String(tick);
      svg.appendChild(label);
    });
    series.forEach(function (s) {
      if (!s.points.length) return;
      var pts = s.points.map(function (v, i) { return x(i) + ',' + y(v); }).join(' ');
      if (s.area) svg.appendChild(svgEl('polygon', { points: x(0) + ',' + y(0) + ' ' + pts + ' ' + x(s.points.length - 1) + ',' + y(0), fill: s.color, opacity: 0.1 }));
      svg.appendChild(svgEl('polyline', { points: pts, fill: 'none', stroke: s.color, 'stroke-width': 2, 'stroke-dasharray': s.dash || null }));
      var end = s.points[s.points.length - 1];
      var endLabel = svgEl('text', { x: x(s.points.length - 1) - 2, y: y(end) - 6, fill: s.color, 'font-size': 10, 'font-weight': 700, 'text-anchor': 'end' });
      endLabel.textContent = s.name + ' ' + end;
      svg.appendChild(endLabel);
    });
    if (opts.dates && opts.dates.length) {
      [0, Math.floor((days - 1) / 2), days - 1].forEach(function (i) {
        var d = opts.dates[i];
        if (!d) return;
        var label = svgEl('text', { x: x(i), y: H - 4, fill: 'var(--muted)', 'font-size': 9, 'text-anchor': i === 0 ? 'start' : i === days - 1 ? 'end' : 'middle' });
        label.textContent = (d.getMonth() + 1) + '-' + String(d.getDate()).padStart(2, '0');
        svg.appendChild(label);
      });
    }
    container.appendChild(svg);
    if (opts.aria) container.setAttribute('aria-label', opts.aria);
    container.setAttribute('role', 'img');
    if (opts.legend) {
      opts.legend.replaceChildren();
      series.forEach(function (s) {
        var item = el('span');
        var i = el('i');
        if (s.dash) { i.style.background = 'transparent'; i.style.borderTop = '2px dashed ' + s.color; i.style.height = '0'; }
        else i.style.background = s.color;
        item.appendChild(i);
        item.appendChild(document.createTextNode(s.name + ' '));
        item.appendChild(el('b', null, String(s.points[s.points.length - 1])));
        opts.legend.appendChild(item);
      });
    }
  }

  global.PtaskCharts = {
    RING_ORDER: RING_ORDER,
    RING_COLORS: RING_COLORS,
    el: el,
    svgEl: svgEl,
    statusRing: statusRing,
    barRows: barRows,
    lineChart: lineChart,
  };
})(window);