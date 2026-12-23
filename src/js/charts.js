// Basit, keskin canvas grafikleri (kütüphane yok).

const COLORS = {
  grid: 'rgba(140,160,190,0.10)',
  axis: 'rgba(160,175,200,0.55)',
  text: '#8b97ab',
};

function niceTicks(min, max, count = 5) {
  const span = max - min || 1;
  const step0 = span / count;
  const mag = Math.pow(10, Math.floor(Math.log10(step0)));
  const norm = step0 / mag;
  const step = (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag;
  const ticks = [];
  for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) ticks.push(+v.toFixed(10));
  return ticks;
}

/**
 * opts: {
 *   series: [{ points:[{x,y,err?}], color, type:'line'|'points'|'area', width, dash, label }],
 *   xMin, xMax, yMin, yMax, xFormat, yFormat, xLabel, yLabel,
 *   ribbon: [{ x, y0, y1 }] (ilk serinin renginde belirsizlik şeridi),
 *   vlines: [{ x, color, label, dash }], band: { x0, x1, color }
 * }
 */
export function drawChart(canvas, opts) {
  const w = canvas.clientWidth || canvas.width;
  const h = canvas.clientHeight || canvas.height;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const pad = { l: 48, r: 16, t: 18, b: 38 };
  const all = opts.series.flatMap((s) => s.points);
  if (!all.length) return;
  let xMin = opts.xMin ?? Math.min(...all.map((p) => p.x));
  let xMax = opts.xMax ?? Math.max(...all.map((p) => p.x));
  let yMin = opts.yMin ?? Math.min(...all.map((p) => p.y - (p.err || 0)));
  let yMax = opts.yMax ?? Math.max(...all.map((p) => p.y + (p.err || 0)));
  if (xMax - xMin < 1e-9) {
    xMin -= 1;
    xMax += 1;
  }
  if (yMax - yMin < 1e-9) {
    yMin -= 1;
    yMax += 1;
  }
  const yPad = (yMax - yMin) * 0.12;
  yMin -= yPad;
  yMax += yPad;
  const X = (x) => pad.l + ((x - xMin) / (xMax - xMin)) * (w - pad.l - pad.r);
  const Y = (y) => pad.t + (1 - (y - yMin) / (yMax - yMin)) * (h - pad.t - pad.b);

  g.font = '11px "Segoe UI", sans-serif';
  g.fillStyle = COLORS.text;
  g.strokeStyle = COLORS.grid;
  g.lineWidth = 1;
  for (const v of niceTicks(yMin, yMax, 4)) {
    const y = Math.round(Y(v)) + 0.5;
    g.beginPath();
    g.moveTo(pad.l, y);
    g.lineTo(w - pad.r, y);
    g.stroke();
    g.textAlign = 'right';
    g.textBaseline = 'middle';
    g.fillText(opts.yFormat ? opts.yFormat(v) : String(v), pad.l - 6, y);
  }
  for (const v of niceTicks(xMin, xMax, 6)) {
    const x = Math.round(X(v)) + 0.5;
    g.beginPath();
    g.moveTo(x, pad.t);
    g.lineTo(x, h - pad.b);
    g.stroke();
    g.textAlign = 'center';
    g.textBaseline = 'top';
    g.fillText(opts.xFormat ? opts.xFormat(v) : String(v), x, h - pad.b + 6);
  }
  if (opts.xLabel) {
    g.textAlign = 'center';
    g.fillText(opts.xLabel, (pad.l + w - pad.r) / 2, h - 14);
  }
  if (opts.band) {
    g.fillStyle = opts.band.color;
    g.fillRect(X(opts.band.x0), pad.t, X(opts.band.x1) - X(opts.band.x0), h - pad.t - pad.b);
  }
  if (opts.ribbon?.length > 1) {
    g.save();
    g.beginPath();
    g.rect(pad.l, pad.t, w - pad.l - pad.r, h - pad.t - pad.b);
    g.clip();
    g.beginPath();
    opts.ribbon.forEach((p, i) => (i ? g.lineTo(X(p.x), Y(p.y1)) : g.moveTo(X(p.x), Y(p.y1))));
    for (let i = opts.ribbon.length - 1; i >= 0; i--) g.lineTo(X(opts.ribbon[i].x), Y(opts.ribbon[i].y0));
    g.closePath();
    g.globalAlpha = 0.13;
    g.fillStyle = opts.series[0].color;
    g.fill();
    g.restore();
  }
  for (const v of opts.vlines || []) {
    if (v.x < xMin || v.x > xMax) continue;
    g.save();
    g.strokeStyle = v.color;
    g.lineWidth = 1.5;
    g.setLineDash(v.dash || []);
    const x = Math.round(X(v.x)) + 0.5;
    g.beginPath();
    g.moveTo(x, pad.t);
    g.lineTo(x, h - pad.b);
    g.stroke();
    g.restore();
    if (v.label) {
      g.fillStyle = v.color;
      g.textAlign = 'center';
      g.textBaseline = 'bottom';
      g.font = '600 11px "Segoe UI", sans-serif';
      g.fillText(v.label, x, pad.t + 12);
      g.font = '11px "Segoe UI", sans-serif';
    }
  }
  for (const s of opts.series) {
    const pts = s.points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y)).sort((a, b) => a.x - b.x);
    if (!pts.length) continue;
    g.save();
    g.strokeStyle = s.color;
    g.fillStyle = s.color;
    g.lineWidth = s.width || 2;
    g.setLineDash(s.dash || []);
    if (s.type === 'line' || s.type === 'area') {
      g.beginPath();
      pts.forEach((p, i) => (i ? g.lineTo(X(p.x), Y(p.y)) : g.moveTo(X(p.x), Y(p.y))));
      g.stroke();
      if (s.type === 'area') {
        g.lineTo(X(pts[pts.length - 1].x), Y(yMin));
        g.lineTo(X(pts[0].x), Y(yMin));
        g.closePath();
        g.globalAlpha = 0.12;
        g.fill();
      }
    }
    if (s.type === 'points' || s.markers) {
      g.setLineDash([]);
      for (const p of pts) {
        if (p.err) {
          g.globalAlpha = 0.6;
          g.lineWidth = 1.5;
          g.beginPath();
          g.moveTo(X(p.x), Y(p.y - p.err));
          g.lineTo(X(p.x), Y(p.y + p.err));
          g.stroke();
          g.globalAlpha = 1;
        }
        g.beginPath();
        g.arc(X(p.x), Y(p.y), s.radius || 4.5, 0, Math.PI * 2);
        g.fill();
      }
    }
    g.restore();
  }
}
