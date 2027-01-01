(function () {
  'use strict';

  // Blues, teals, and soft violet palette matching SHRINKR
  var WAVE_PALETTE = [
    { stroke: '#7FB2F0', top: 'rgba(127, 178, 240, 0.42)', bottom: 'rgba(127, 178, 240, 0.02)', speed: 1.05, phase: 0.0 },
    { stroke: '#2DD4BF', top: 'rgba(45, 212, 191, 0.36)', bottom: 'rgba(45, 212, 191, 0.02)', speed: 0.82, phase: 1.4 },
    { stroke: '#A78BFA', top: 'rgba(167, 139, 250, 0.34)', bottom: 'rgba(167, 139, 250, 0.02)', speed: 1.28, phase: 2.7 },
    { stroke: '#38BDF8', top: 'rgba(56, 189, 248, 0.30)', bottom: 'rgba(56, 189, 248, 0.02)', speed: 0.93, phase: 3.9 },
    { stroke: '#60A5FA', top: 'rgba(96, 165, 250, 0.28)', bottom: 'rgba(96, 165, 250, 0.02)', speed: 1.15, phase: 5.1 },
    { stroke: '#94A3B8', top: 'rgba(148, 163, 184, 0.22)', bottom: 'rgba(148, 163, 184, 0.01)', speed: 0.74, phase: 2.0 }
  ];

  var DEVICE_COLORS = {
    Desktop: '#7FB2F0',
    Mobile: '#2DD4BF',
    Tablet: '#A78BFA'
  };

  var reducedMotion =
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Draw a smooth horizontal curve through points (never drifts sideways)
  function traceSmoothLine(ctx, pts) {
    if (pts.length === 0) return;
    if (pts.length === 1) {
      ctx.moveTo(pts[0].x, pts[0].y);
      ctx.lineTo(pts[0].x, pts[0].y);
      return;
    }
    ctx.moveTo(pts[0].x, pts[0].y);
    for (var i = 0; i < pts.length - 1; i++) {
      var p0 = pts[i - 1] || pts[i];
      var p1 = pts[i];
      var p2 = pts[i + 1];
      var p3 = pts[i + 2] || p2;

      var cp1x = p1.x + (p2.x - p0.x) / 6;
      var cp1y = p1.y + (p2.y - p0.y) / 6;
      var cp2x = p2.x - (p3.x - p1.x) / 6;
      var cp2y = p2.y - (p3.y - p1.y) / 6;

      ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, p2.x, p2.y);
    }
  }

  function createWaveChart(container, tooltipEl) {
    var canvas = document.createElement('canvas');
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    container.innerHTML = '';
    container.appendChild(canvas);
    if (tooltipEl) container.appendChild(tooltipEl);

    var ctx = canvas.getContext('2d');
    var width = 0;
    var height = 0;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);

    var pad = { top: 28, right: 20, bottom: 38, left: 42 };
    var data = null;
    var currentVals = new Map(); // Smoothly interpolated values per location name
    var riseProgress = reducedMotion ? 1 : 0;
    var hasRisenOnce = reducedMotion;

    var hoverIdx = -1;
    var isHovering = false;
    var isInView = true;
    var isActive = false;
    var animFrame = null;
    var rippleTime = 0;
    var lastTs = 0;

    function resize() {
      var rect = container.getBoundingClientRect();
      width = Math.max(280, Math.floor(rect.width));
      height = Math.max(220, Math.floor(rect.height));
      canvas.width = width * dpr;
      canvas.height = height * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawFrame();
    }

    function computePoints(vals, chartW, chartH, maxVal, rippleOffsetFn) {
      var n = vals.length;
      var pts = [];
      var baseY = pad.top + chartH;
      var stepX = n > 1 ? chartW / (n - 1) : 0;

      for (var i = 0; i < n; i++) {
        var x = n > 1 ? pad.left + i * stepX : pad.left + chartW / 2;
        var v = Math.max(0, vals[i]);
        var ratio = maxVal > 0 ? v / maxVal : 0;
        var y = baseY - ratio * chartH * riseProgress;
        if (rippleOffsetFn && v > 0 && riseProgress > 0.2) {
          y += rippleOffsetFn(i, ratio);
          y = Math.min(baseY - 1, Math.max(pad.top + 2, y));
        }
        pts.push({ x: x, y: y, rawIdx: i });
      }
      return pts;
    }

    function drawFrame() {
      ctx.clearRect(0, 0, width, height);

      var chartW = Math.max(100, width - pad.left - pad.right);
      var chartH = Math.max(80, height - pad.top - pad.bottom);
      var baseY = pad.top + chartH;

      var labels = (data && data.bucketLabels) || [];
      var series = (data && data.locationSeries) || [];
      var numBuckets = labels.length;

      // Determine max Y value across all layers
      var maxVal = 1;
      for (var s = 0; s < series.length; s++) {
        var arr = currentVals.get(series[s].name) || series[s].buckets;
        for (var i = 0; i < arr.length; i++) {
          if (arr[i] > maxVal) maxVal = arr[i];
        }
      }
      var yNiceMax = Math.max(2, Math.ceil(maxVal * 1.18));

      // Faint horizontal grid lines + Y labels
      var gridLines = 4;
      ctx.lineWidth = 1;
      ctx.font = '11px "JetBrains Mono", monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';

      for (var g = 0; g <= gridLines; g++) {
        var gy = pad.top + (chartH / gridLines) * g;
        var tickVal = Math.round(yNiceMax * (1 - g / gridLines));

        ctx.strokeStyle = g === gridLines ? 'rgba(36, 48, 74, 0.9)' : 'rgba(36, 48, 74, 0.45)';
        ctx.beginPath();
        ctx.moveTo(pad.left, gy);
        ctx.lineTo(pad.left + chartW, gy);
        ctx.stroke();

        ctx.fillStyle = '#64748B';
        ctx.fillText(String(tickVal), pad.left - 10, gy);
      }

      // X-axis labels
      if (numBuckets > 0) {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillStyle = '#94A3B8';
        var skipEvery = width < 480 && numBuckets > 6 ? 2 : 1;
        var stepX = numBuckets > 1 ? chartW / (numBuckets - 1) : 0;
        for (var b = 0; b < numBuckets; b++) {
          if (b % skipEvery !== 0 && b !== numBuckets - 1) continue;
          var lx = numBuckets > 1 ? pad.left + b * stepX : pad.left + chartW / 2;
          ctx.fillText(labels[b], lx, baseY + 12);
        }
      }

      // Draw overlapping wave layers (back to front so top locations shine cleanly)
      var layerPoints = [];
      for (var sIdx = series.length - 1; sIdx >= 0; sIdx--) {
        var item = series[sIdx];
        var palette = WAVE_PALETTE[sIdx % WAVE_PALETTE.length];
        var vals = currentVals.get(item.name) || item.buckets;
        var canRipple = !reducedMotion && !isHovering && isInView;

        var pts = computePoints(
          vals,
          chartW,
          chartH,
          yNiceMax,
          canRipple
            ? function (i, ratio) {
                var amp = Math.min(5.5, 1.5 + ratio * 4.0);
                return Math.sin(rippleTime * palette.speed + palette.phase + i * 0.9) * amp;
              }
            : null
        );

        layerPoints[sIdx] = { pts: pts, color: palette.stroke, item: item };

        if (pts.length === 0) continue;

        // Translucent gradient area fill
        var grad = ctx.createLinearGradient(0, pad.top, 0, baseY);
        grad.addColorStop(0, palette.top);
        grad.addColorStop(1, palette.bottom);

        ctx.beginPath();
        traceSmoothLine(ctx, pts);
        ctx.lineTo(pts[pts.length - 1].x, baseY);
        ctx.lineTo(pts[0].x, baseY);
        ctx.closePath();
        ctx.fillStyle = grad;
        ctx.fill();

        // Thin glowing top edge
        ctx.save();
        ctx.beginPath();
        traceSmoothLine(ctx, pts);
        ctx.strokeStyle = palette.stroke;
        ctx.lineWidth = 2;
        ctx.shadowColor = palette.stroke;
        ctx.shadowBlur = 10;
        ctx.stroke();
        ctx.restore();
      }

      // Hover / Tap vertical guide line + dot on each curve
      if (isHovering && hoverIdx >= 0 && hoverIdx < numBuckets) {
        var hx = numBuckets > 1 ? pad.left + (chartW / (numBuckets - 1)) * hoverIdx : pad.left + chartW / 2;

        ctx.save();
        ctx.strokeStyle = 'rgba(160, 201, 255, 0.45)';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(hx, pad.top);
        ctx.lineTo(hx, baseY);
        ctx.stroke();
        ctx.restore();

        for (var k = 0; k < layerPoints.length; k++) {
          var lp = layerPoints[k];
          if (!lp || !lp.pts[hoverIdx]) continue;
          var pt = lp.pts[hoverIdx];
          ctx.save();
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2);
          ctx.fillStyle = '#0F1625';
          ctx.strokeStyle = lp.color;
          ctx.lineWidth = 2.2;
          ctx.shadowColor = lp.color;
          ctx.shadowBlur = 10;
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    function updateTooltip(clientX, clientY) {
      if (!tooltipEl || !data || !data.bucketLabels || !data.bucketLabels.length) return;
      var rect = canvas.getBoundingClientRect();
      var mx = clientX - rect.left;
      var my = clientY - rect.top;
      var chartW = Math.max(100, width - pad.left - pad.right);
      var n = data.bucketLabels.length;
      var stepX = n > 1 ? chartW / (n - 1) : chartW;
      var idx = n > 1 ? Math.round((mx - pad.left) / stepX) : 0;
      idx = Math.max(0, Math.min(n - 1, idx));

      hoverIdx = idx;
      isHovering = true;

      var rows = (data.locationSeries || []).map(function (s, sIdx) {
        return {
          name: s.name,
          value: s.buckets[idx] || 0,
          color: WAVE_PALETTE[sIdx % WAVE_PALETTE.length].stroke
        };
      });
      rows.sort(function (a, b) { return b.value - a.value; });

      var label = data.bucketLabels[idx];
      var html =
        '<div style="font-family:JetBrains Mono,monospace;color:#A0C9FF;font-size:11px;margin-bottom:5px;border-bottom:1px solid rgba(36,48,74,0.8);padding-bottom:4px;">' +
        escapeHtml(label) +
        '</div>';

      if (rows.length === 0) {
        html += '<div style="color:#94A3B8;font-size:12px;">0 clicks</div>';
      } else {
        for (var i = 0; i < rows.length; i++) {
          var r = rows[i];
          html +=
            '<div style="display:flex;align-items:center;justify-content:space-between;gap:14px;font-family:JetBrains Mono,monospace;font-size:11.5px;margin-top:3px;">' +
            '<span style="display:inline-flex;align-items:center;gap:6px;color:#E2E8F0;">' +
            '<span style="width:7px;height:7px;border-radius:999px;background:' + r.color + ';display:inline-block;"></span>' +
            escapeHtml(r.name) +
            '</span>' +
            '<strong style="color:#F1F5F9;font-variant-numeric:tabular-nums;">' +
            r.value.toLocaleString('en-US') +
            '</strong>' +
            '</div>';
        }
      }

      tooltipEl.innerHTML = html;
      tooltipEl.hidden = false;

      var tipW = tooltipEl.offsetWidth || 150;
      var xPos = Math.max(tipW / 2 + 8, Math.min(width - tipW / 2 - 8, mx));
      var yPos = Math.max(88, my);
      tooltipEl.style.left = xPos + 'px';
      tooltipEl.style.top = yPos + 'px';

      drawFrame();
    }

    function escapeHtml(str) {
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    function clearHover() {
      isHovering = false;
      hoverIdx = -1;
      if (tooltipEl) tooltipEl.hidden = true;
      drawFrame();
    }

    canvas.addEventListener('pointermove', function (e) {
      updateTooltip(e.clientX, e.clientY);
    });
    canvas.addEventListener('pointerdown', function (e) {
      updateTooltip(e.clientX, e.clientY);
    });
    canvas.addEventListener('pointerleave', clearHover);

    if ('IntersectionObserver' in window) {
      var obs = new IntersectionObserver(
        function (entries) {
          isInView = entries[0] ? entries[0].isIntersecting : true;
        },
        { threshold: 0.05 }
      );
      obs.observe(container);
    }

    function tick(ts) {
      if (!isActive) return;
      animFrame = requestAnimationFrame(tick);

      var dt = lastTs ? Math.min(0.05, (ts - lastTs) / 1000) : 0.016;
      lastTs = ts;

      if (!reducedMotion && !isHovering && isInView) {
        rippleTime += dt * 1.1;
      }

      if (riseProgress < 1) {
        riseProgress = Math.min(1, riseProgress + dt * 1.45);
        if (riseProgress >= 1) hasRisenOnce = true;
      }

      // Gently morph values on live refreshes without restarting the rise animation
      if (data && data.locationSeries) {
        for (var i = 0; i < data.locationSeries.length; i++) {
          var s = data.locationSeries[i];
          var cur = currentVals.get(s.name);
          if (!cur || cur.length !== s.buckets.length) {
            currentVals.set(s.name, s.buckets.slice());
          } else {
            for (var b = 0; b < s.buckets.length; b++) {
              cur[b] += (s.buckets[b] - cur[b]) * (reducedMotion ? 1 : 0.16);
              if (Math.abs(s.buckets[b] - cur[b]) < 0.01) cur[b] = s.buckets[b];
            }
          }
        }
      }

      drawFrame();
    }

    function update(nextData) {
      data = nextData;
      var series = (nextData && nextData.locationSeries) || [];
      var activeNames = new Set(series.map(function (s) { return s.name; }));

      currentVals.forEach(function (_, key) {
        if (!activeNames.has(key)) currentVals.delete(key);
      });

      for (var i = 0; i < series.length; i++) {
        var s = series[i];
        if (!currentVals.has(s.name) || currentVals.get(s.name).length !== s.buckets.length) {
          currentVals.set(s.name, s.buckets.slice());
        }
      }

      if (!hasRisenOnce && !reducedMotion) {
        riseProgress = 0;
      }
      drawFrame();
    }

    function setActive(val) {
      isActive = Boolean(val);
      if (isActive) {
        resize();
        lastTs = 0;
        if (!animFrame) animFrame = requestAnimationFrame(tick);
      } else if (animFrame) {
        cancelAnimationFrame(animFrame);
        animFrame = null;
      }
    }

    window.addEventListener('resize', resize);
    resize();

    return {
      update: update,
      setActive: setActive,
      resize: resize
    };
  }

  function createDonutChart(canvasEl) {
    var ctx = canvasEl.getContext('2d');
    var targetValues = { Desktop: 0, Mobile: 0, Tablet: 0 };
    var displayValues = { Desktop: 0, Mobile: 0, Tablet: 0 };
    var animFrame = null;
    var active = false;

    function draw() {
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      var size = 180;
      canvasEl.width = size * dpr;
      canvasEl.height = size * dpr;
      canvasEl.style.width = size + 'px';
      canvasEl.style.height = size + 'px';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      var cx = size / 2;
      var cy = size / 2;
      var r = 68;
      var lineW = 18;

      ctx.clearRect(0, 0, size, size);

      // Background ring
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.strokeStyle = '#182338';
      ctx.lineWidth = lineW;
      ctx.stroke();

      var order = ['Desktop', 'Mobile', 'Tablet'];
      var total = displayValues.Desktop + displayValues.Mobile + displayValues.Tablet;
      var actualTotal = targetValues.Desktop + targetValues.Mobile + targetValues.Tablet;

      if (total > 0.01) {
        var startAngle = -Math.PI / 2;
        var gap = order.filter(function (k) { return displayValues[k] > 0.01; }).length > 1 ? 0.05 : 0;

        for (var i = 0; i < order.length; i++) {
          var key = order[i];
          var val = displayValues[key];
          if (val <= 0.01) continue;
          var slice = (val / total) * (Math.PI * 2);
          ctx.save();
          ctx.beginPath();
          ctx.arc(cx, cy, r, startAngle + gap / 2, startAngle + slice - gap / 2);
          ctx.strokeStyle = DEVICE_COLORS[key];
          ctx.lineWidth = lineW;
          ctx.lineCap = 'round';
          ctx.shadowColor = DEVICE_COLORS[key];
          ctx.shadowBlur = 10;
          ctx.stroke();
          ctx.restore();
          startAngle += slice;
        }
      }

      // Center total text
      ctx.fillStyle = '#F1F5F9';
      ctx.font = '700 26px "Space Grotesk", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(actualTotal.toLocaleString('en-US'), cx, cy - 6);

      ctx.fillStyle = '#94A3B8';
      ctx.font = '500 11px "Inter", sans-serif';
      ctx.fillText(actualTotal === 1 ? 'click' : 'clicks', cx, cy + 16);
    }

    function step() {
      if (!active) return;
      var settled = true;
      ['Desktop', 'Mobile', 'Tablet'].forEach(function (k) {
        var diff = targetValues[k] - displayValues[k];
        if (Math.abs(diff) > 0.02 && !reducedMotion) {
          displayValues[k] += diff * 0.14;
          settled = false;
        } else {
          displayValues[k] = targetValues[k];
        }
      });
      draw();
      if (!settled) {
        animFrame = requestAnimationFrame(step);
      } else {
        animFrame = null;
      }
    }

    function update(devices) {
      targetValues = { Desktop: 0, Mobile: 0, Tablet: 0 };
      (devices || []).forEach(function (d) {
        if (d.name === 'Desktop' || d.name === 'Mobile' || d.name === 'Tablet') {
          targetValues[d.name] = d.count || 0;
        }
      });
      active = true;
      if (reducedMotion) {
        displayValues = {
          Desktop: targetValues.Desktop,
          Mobile: targetValues.Mobile,
          Tablet: targetValues.Tablet
        };
        draw();
      } else if (!animFrame) {
        animFrame = requestAnimationFrame(step);
      }
    }

    return { update: update };
  }

  window.LinkPulse = {
    createWaveChart: createWaveChart,
    createDonutChart: createDonutChart,
    WAVE_PALETTE: WAVE_PALETTE,
    DEVICE_COLORS: DEVICE_COLORS
  };
})();
