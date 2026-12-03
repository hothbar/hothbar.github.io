// Lanyard badge: a strap hanging from above the page with an ID card on the end.
//
// The strap is a chain of points simulated with Verlet integration (each point
// remembers where it was last step, so velocity is implicit). The card is two
// more points, its pivot at the clip and its bottom edge, held a fixed distance
// apart, so it swings like a rigid pendulum on the end of the rope. Its spin
// around the vertical axis is a separate damped spring, which lets it flip to
// show the back and then turn to face front again.
//
// The strap is drawn on a canvas; the card is HTML moved with CSS 3D transforms,
// so its text and photo stay sharp. No libraries.
(function () {
  var badge = document.querySelector(".badge");
  if (!badge) return;

  // If an outdated stylesheet is cached, the badge has no styles and would show
  // as loose pieces. Hide it and leave the regular portrait instead.
  if (getComputedStyle(badge).position !== "relative") {
    badge.style.display = "none";
    return;
  }
  // theme.js normally adds this; set it here too in case an older copy is cached.
  document.documentElement.classList.add("js");

  var layer = badge.querySelector(".badge-layer");
  var canvas = badge.querySelector(".badge-strap");
  var card = badge.querySelector(".badge-card");
  var ctx = canvas.getContext("2d");
  var reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");

  var NAME = "HOTH STEPHEN BAR JOCK";
  var SEGMENTS = 10;
  var GRAVITY = 2600;          // px/s²
  var STEP = 1 / 120;          // fixed physics step, s
  var ITERATIONS = 10;         // constraint passes per step
  var SPIN_STIFFNESS = 8;      // pull back to facing front
  var SPIN_DAMPING = 2;
  var DRAG_SPIN = 0.02;        // spin gained per px/s of sideways drag

  var rope = [];               // rope[0] is the fixed anchor, rope[SEGMENTS] is the clip
  var bottom = { x: 0, y: 0, px: 0, py: 0 };
  var spin = 0, spinVel = 0, tilt = 0;
  var anchor = { x: 0, y: 0 };
  var segLen = 0, cardLen = 0, pivotY = 0, cardW = 0, strapW = 0, dpr = 1;
  var damping = 0.998;
  var strapColor = "#2b3456";

  var drag = null;             // { t, u, x, y, vx, lastX, lastT, id }
  var running = false, lastTime = 0, acc = 0, still = 0;

  function point(x, y) { return { x: x, y: y, px: x, py: y }; }

  // Fit the layer to the full page width, reaching from just above the top of the
  // document down past the card, and work out the rope length from that.
  function measure() {
    var rect = badge.getBoundingClientRect();
    var docTop = rect.top + window.scrollY;
    var docLeft = rect.left + window.scrollX;
    var width = document.documentElement.clientWidth;
    var fs = parseFloat(getComputedStyle(card).fontSize);

    cardW = card.offsetWidth;
    var cardH = card.offsetHeight;
    var hang = badge.offsetHeight - cardH;
    pivotY = -1.4 * fs;                       // matches transform-origin in the CSS
    cardLen = cardH - pivotY;                 // pivot to bottom edge
    strapW = Math.max(12, cardW * 0.095);

    var above = docTop + 24;                  // anchor sits above the top of the page
    var height = above + hang + cardH + 60;

    layer.style.left = -docLeft + "px";
    layer.style.top = -above + "px";
    layer.style.right = "auto";
    layer.style.bottom = "auto";
    layer.style.width = width + "px";
    layer.style.height = height + "px";

    anchor.x = docLeft + cardW / 2;
    anchor.y = 0;
    segLen = (above + hang + pivotY) / SEGMENTS;
    layer.style.perspectiveOrigin = anchor.x + "px " + (above + hang + cardH / 2) + "px";

    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = width + "px";
    canvas.style.height = height + "px";

    strapColor = getComputedStyle(badge).getPropertyValue("--strap").trim() || strapColor;
    damping = reduceMotion.matches ? 0.985 : 0.993;
  }

  // Hang everything straight down. With drop, start the card lifted up and to the
  // side with the strap slack, so it falls, snaps the strap taut and swings.
  function reset(drop) {
    var liftX = drop ? 90 : 0;
    var liftY = drop ? segLen * SEGMENTS * 0.85 : 0;
    rope = [];
    for (var i = 0; i <= SEGMENTS; i++) {
      var f = i / SEGMENTS;
      rope.push(point(anchor.x + liftX * f, i * segLen - liftY * f));
    }
    var clip = rope[SEGMENTS];
    bottom = point(clip.x + (drop ? 30 : 0), clip.y + cardLen);
    spin = 0;
    spinVel = drop ? 7 : 0;
    tilt = 0;
  }

  function integrate(p, dt) {
    var vx = (p.x - p.px) * damping;
    var vy = (p.y - p.py) * damping;
    p.px = p.x;
    p.py = p.y;
    p.x += vx;
    p.y += vy + GRAVITY * dt * dt;
  }

  // The grabbed spot on the card, in layer coordinates.
  function grabPoint(a, b) {
    var dx = b.x - a.x, dy = b.y - a.y;
    var len = Math.hypot(dx, dy) || 1;
    var ax = dx / len, ay = dy / len;
    return {
      x: a.x + ax * drag.t + -ay * drag.u,
      y: a.y + ay * drag.t + ax * drag.u
    };
  }

  function step(dt) {
    for (var i = 1; i <= SEGMENTS; i++) integrate(rope[i], dt);
    integrate(bottom, dt);

    var clip = rope[SEGMENTS];

    for (var k = 0; k < ITERATIONS; k++) {
      // Rope: each link can go slack but never stretch past its length.
      for (var j = 0; j < SEGMENTS; j++) {
        var a = rope[j], b = rope[j + 1];
        var dx = b.x - a.x, dy = b.y - a.y;
        var d = Math.hypot(dx, dy);
        if (d > segLen) {
          var diff = (d - segLen) / d;
          if (j === 0) {
            b.x -= dx * diff;
            b.y -= dy * diff;
          } else {
            b.x -= dx * diff * 0.5;
            b.y -= dy * diff * 0.5;
            a.x += dx * diff * 0.5;
            a.y += dy * diff * 0.5;
          }
        }
      }

      // Card: rigid, so pivot and bottom stay exactly cardLen apart.
      var cx = bottom.x - clip.x, cy = bottom.y - clip.y;
      var cd = Math.hypot(cx, cy) || 1;
      var cdiff = (cd - cardLen) / cd * 0.5;
      clip.x += cx * cdiff;
      clip.y += cy * cdiff;
      bottom.x -= cx * cdiff;
      bottom.y -= cy * cdiff;

      // Dragging: move the whole card so the grabbed spot follows the pointer.
      if (drag) {
        var g = grabPoint(clip, bottom);
        var mx = drag.x - g.x, my = drag.y - g.y;
        clip.x += mx;
        clip.y += my;
        bottom.x += mx;
        bottom.y += my;
      }
    }

    // Spin about the vertical axis: a damped spring back to facing front.
    if (drag) {
      spinVel += (drag.vx * DRAG_SPIN - spinVel) * Math.min(1, 6 * dt);
    } else {
      var sideways = (bottom.x - bottom.px) / dt;
      spinVel += sideways * 0.00008;
    }
    spinVel += (-SPIN_STIFFNESS * Math.sin(spin) - SPIN_DAMPING * spinVel) * dt;
    spin += spinVel * dt;
    if (spin > Math.PI) spin -= 2 * Math.PI;
    if (spin < -Math.PI) spin += 2 * Math.PI;

    // A little forward tilt when the card moves up or down, for depth.
    var vy = (bottom.y - bottom.py) / dt;
    var target = Math.max(-22, Math.min(22, -vy * 0.012));
    tilt += (target - tilt) * Math.min(1, 10 * dt);
  }

  // Keep a dragged target within reach of the anchor so the strap never overstretches.
  function clampTarget(x, y) {
    var reach = segLen * SEGMENTS + Math.hypot(drag.t, drag.u);
    var dx = x - anchor.x, dy = y - anchor.y;
    var d = Math.hypot(dx, dy);
    if (d > reach) {
      x = anchor.x + dx / d * reach;
      y = anchor.y + dy / d * reach;
    }
    return { x: x, y: y };
  }

  // Smooth the rope with Catmull-Rom curves so the strap bends rather than kinks.
  function strapPath() {
    var pts = rope;
    var out = [];
    for (var i = 0; i < pts.length - 1; i++) {
      var p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
      for (var s = 0; s < 4; s++) {
        var t = s / 4, t2 = t * t, t3 = t2 * t;
        out.push({
          x: 0.5 * (2 * p1.x + (-p0.x + p2.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
          y: 0.5 * (2 * p1.y + (-p0.y + p2.y) * t + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3)
        });
      }
    }
    out.push({ x: pts[pts.length - 1].x, y: pts[pts.length - 1].y });

    var len = 0;
    for (var j = 0; j < out.length; j++) {
      if (j > 0) len += Math.hypot(out[j].x - out[j - 1].x, out[j].y - out[j - 1].y);
      out[j].s = len;
    }
    for (var k = 0; k < out.length; k++) {
      var a = out[Math.max(0, k - 1)], b = out[Math.min(out.length - 1, k + 1)];
      var tl = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      out[k].tx = (b.x - a.x) / tl;
      out[k].ty = (b.y - a.y) / tl;
    }
    return out;
  }

  // Strap width: full at the top, narrowing toward the clip as the card turns
  // edge-on, as if the strap twists with it.
  function widthAt(s, total) {
    var f = Math.max(0, (s / total - 0.6) / 0.4);
    f = f * f * (3 - 2 * f);
    var turn = Math.max(0.18, Math.abs(Math.cos(spin)));
    return strapW * (1 - f + f * turn);
  }

  function sampleAt(path, s) {
    for (var i = 1; i < path.length; i++) {
      if (path[i].s >= s) {
        var a = path[i - 1], b = path[i];
        var f = (s - a.s) / ((b.s - a.s) || 1);
        return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, tx: b.tx, ty: b.ty };
      }
    }
    return path[path.length - 1];
  }

  function drawStrap() {
    var path = strapPath();
    var total = path[path.length - 1].s;
    var left = [], right = [], stripe = [];

    for (var i = 0; i < path.length; i++) {
      var p = path[i];
      var w = widthAt(p.s, total) / 2;
      var nx = -p.ty, ny = p.tx;
      left.push([p.x + nx * w, p.y + ny * w]);
      right.push([p.x - nx * w, p.y - ny * w]);
      stripe.push([p.x + nx * w * 0.62, p.y + ny * w * 0.62]);
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    function band(outer, inner, color) {
      ctx.beginPath();
      ctx.moveTo(outer[0][0], outer[0][1]);
      for (var j = 1; j < outer.length; j++) ctx.lineTo(outer[j][0], outer[j][1]);
      for (var k = inner.length - 1; k >= 0; k--) ctx.lineTo(inner[k][0], inner[k][1]);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
    }

    band(left, right, strapColor);
    band(left, stripe, "#3ecf7a");

    // The name printed along the strap, repeating, squashed as the strap twists.
    var size = strapW * 0.46;
    ctx.font = "600 " + size + "px \"Instrument Sans\", system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#ffffff";
    var text = NAME + "  •  ";
    var gap = size * 0.18;
    var s = 20, idx = 0;
    var stop = total - strapW * 1.6;           // leave room for the clamp
    while (s < stop) {
      var ch = text[idx % text.length];
      var adv = ctx.measureText(ch).width + gap;
      var at = sampleAt(path, s + adv / 2);
      var squash = widthAt(s, total) / strapW;
      if (ch !== " " && squash > 0.35) {
        ctx.save();
        ctx.globalAlpha = Math.min(1, (squash - 0.35) * 3);
        ctx.translate(at.x - at.ty * size * 0.12, at.y + at.tx * size * 0.12);
        ctx.rotate(Math.atan2(at.ty, at.tx));
        ctx.scale(1, squash);
        ctx.fillText(ch, 0, 0);
        ctx.restore();
      }
      s += adv;
      idx++;
    }

    // Metal clamp where the strap meets the ring.
    var end = path[path.length - 1];
    var cw = strapW * 1.15, ch2 = strapW * 1.25;
    ctx.save();
    ctx.translate(end.x, end.y);
    ctx.rotate(Math.atan2(end.ty, end.tx) - Math.PI / 2);
    ctx.scale(Math.max(0.3, Math.abs(Math.cos(spin))), 1);
    ctx.fillStyle = "#8d94a6";
    ctx.strokeStyle = "rgba(0,0,0,0.35)";
    ctx.lineWidth = 1;
    roundRect(-cw / 2, -ch2 + 2, cw, ch2, 2.5);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#c3c8d4";
    roundRect(-cw / 2 + 2, -ch2 + 4, cw - 4, ch2 * 0.28, 1.5);
    ctx.fill();
    ctx.restore();
  }

  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function render() {
    var clip = rope[SEGMENTS];
    var angle = Math.atan2(bottom.x - clip.x, bottom.y - clip.y);
    card.style.transform =
      "translate3d(" + (clip.x - cardW / 2) + "px," + (clip.y - pivotY) + "px,0)" +
      " rotateZ(" + (-angle) + "rad) rotateY(" + spin + "rad) rotateX(" + tilt + "deg)";
    card.style.setProperty("--gloss", (85 + Math.sin(spin) * 45 + angle * 60) + "%");
    drawStrap();
  }

  // Settled once nothing moves visibly: the solver leaves a sub-pixel jitter
  // that never quite dies out, so this checks for motion you could see.
  function settled() {
    var m = Math.max(Math.abs(bottom.x - bottom.px), Math.abs(bottom.y - bottom.py));
    for (var i = 1; i < rope.length; i++) {
      m = Math.max(m, Math.abs(rope[i].x - rope[i].px), Math.abs(rope[i].y - rope[i].py));
    }
    return m < 0.06 && Math.abs(spinVel) < 0.05 && Math.abs(Math.sin(spin)) < 0.02;
  }

  function frame(now) {
    var dt = Math.min(0.05, (now - lastTime) / 1000);
    lastTime = now;
    acc += dt;
    while (acc >= STEP) {
      step(STEP);
      acc -= STEP;
    }
    render();

    // Sleep once everything has settled, to save battery.
    still = !drag && settled() ? still + 1 : 0;
    if (still > 30) {
      running = false;
      return;
    }
    requestAnimationFrame(frame);
  }

  function wake() {
    still = 0;
    if (running) return;
    running = true;
    lastTime = performance.now();
    acc = 0;
    requestAnimationFrame(frame);
  }

  function toLayer(e) {
    var r = layer.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  card.addEventListener("pointerdown", function (e) {
    if (e.button !== 0) return;
    e.preventDefault();
    card.setPointerCapture(e.pointerId);
    card.classList.add("dragging");

    var p = toLayer(e);
    var clip = rope[SEGMENTS];
    var dx = bottom.x - clip.x, dy = bottom.y - clip.y;
    var len = Math.hypot(dx, dy) || 1;
    var ax = dx / len, ay = dy / len;
    var vx = p.x - clip.x, vy = p.y - clip.y;
    drag = {
      id: e.pointerId,
      t: vx * ax + vy * ay,
      u: vx * -ay + vy * ax,
      x: p.x, y: p.y, vx: 0,
      lastX: e.clientX, lastT: e.timeStamp
    };
    wake();
  });

  card.addEventListener("pointermove", function (e) {
    if (!drag || e.pointerId !== drag.id) return;
    var p = toLayer(e);
    var c = clampTarget(p.x, p.y);
    drag.x = c.x;
    drag.y = c.y;
    var dt = Math.max(1, e.timeStamp - drag.lastT) / 1000;
    var v = (e.clientX - drag.lastX) / dt;
    drag.vx += (v - drag.vx) * 0.5;
    drag.lastX = e.clientX;
    drag.lastT = e.timeStamp;
  });

  function release(e) {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    card.classList.remove("dragging");
    wake();
  }

  card.addEventListener("pointerup", release);
  card.addEventListener("pointercancel", release);
  card.addEventListener("lostpointercapture", release);

  var resizeTimer = 0;
  window.addEventListener("resize", function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {
      measure();
      reset(false);
      render();
      wake();
    }, 120);
  });

  // Re-read the strap colour when the theme changes.
  function recolor() {
    strapColor = getComputedStyle(badge).getPropertyValue("--strap").trim() || strapColor;
    render();
  }
  new MutationObserver(recolor).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  matchMedia("(prefers-color-scheme: light)").addEventListener("change", recolor);

  function start() {
    if (!badge.offsetWidth) return;
    measure();
    reset(!reduceMotion.matches);
    render();
    wake();
  }

  // Wait for the web font so the strap text is measured in the right typeface.
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(start);
  } else {
    start();
  }
})();
