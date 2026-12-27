/* ══════════════════════════════════════════════════════════════════
   AuroraRun · 3D 渲染层
   ------------------------------------------------------------------
   两层星场 + 卡片立体倾斜。

   星场模型：归一化锥体 + 深度归一
     每个点持有屏幕归一坐标 (u, v) ∈ 圆盘分布，深度 z ∈ [Z_NEAR, 1]
        sx = cx + u * W * SPREAD * (K / z)
        sy = cy + v * W * SPREAD * (K / z)
     z 越小 → K/z 越大 → 点向外飞、放大、变亮，形成穿越感。

   为什么不用「世界坐标 × 焦距」：
     那样近点会被推到视口外，画面上只剩零星几个点，星场形同虚设。

   双层景深：
     #bg3d     远景，z-index 0，在卡片之下 → 透出毛玻璃形成柔光
     #bg3dTop  近景，z-index 6，在卡片之上 + screen 混合 → 点从卡片表面飘过
     两层的相机偏移量不同，近景视差更大，纵深才成立。

   性能策略（针对无独显 / 16G 内存设备）：
   · 点数按屏幕面积自适应
   · 30fps 节流（氛围层，肉眼无感）
   · 页面隐藏跳帧
   · 像素比上限 1.5，避免高 DPI 过度绘制
   · 光晕渐变仅对近景点生成，每帧配额限制
   ══════════════════════════════════════════════════════════════════ */

(function () {
  'use strict';

  var Z_NEAR = 0.055;
  var Z_FAR  = 1.0;
  var SPREAD = 0.52;
  var K      = 0.30;

  var PALETTE = [
    [34, 211, 238],   // 青
    [167, 139, 250],  // 紫
    [244, 114, 182],  // 粉
    [125, 211, 252],  // 浅蓝
    [196, 181, 253]   // 淡紫
  ];

  var mouseX = 0, mouseY = 0;

  /* ══════════════════════════════════════════════════════════════
     星场工厂
     ══════════════════════════════════════════════════════════════ */

  function createField(opt) {
    var cv = document.getElementById(opt.id);
    if (!cv) return null;

    var ctx = cv.getContext('2d', { alpha: true });

    var W = 0, H = 0, DPR = 1, cx = 0, cy = 0;
    var stars = [], count = 0;
    var camX = 0, camY = 0;

    function targetCount() {
      if (opt.fixedCount) return opt.fixedCount;
      return Math.round(Math.min(opt.max, Math.max(opt.min, (W * H) / opt.div)));
    }

    function seed(s) {
      var th = Math.random() * 6.2832;
      var rad = Math.sqrt(Math.random()) * 1.18;
      s.u = Math.cos(th) * rad;
      s.v = Math.sin(th) * rad * (H / Math.max(1, W)) * 1.75;
      s.z = Z_NEAR + Math.random() * (Z_FAR - Z_NEAR);
      s.vz = (0.0026 + Math.random() * 0.0055) * opt.speed;
      s.r = opt.rMin + Math.random() * (opt.rMax - opt.rMin);
      s.c = PALETTE[(Math.random() * PALETTE.length) | 0];
      return s;
    }

    function build(n) {
      count = n;
      stars = new Array(n);
      for (var i = 0; i < n; i++) stars[i] = seed({});
    }

    function resize() {
      // 固定 1x 像素比：星点是柔光圆点，降采样后拉伸肉眼看不出差别，
      // 但填充像素量直接降到 1/2.25（1.5² → 1），这是最大的一笔 CPU 收益
      DPR = 1;
      W = window.innerWidth;
      H = window.innerHeight;

      cv.width = Math.max(1, Math.floor(W * DPR));
      cv.height = Math.max(1, Math.floor(H * DPR));
      cv.style.width = W + 'px';
      cv.style.height = H + 'px';

      ctx.setTransform(DPR, 0, 0, DPR, 0, 0);

      cx = W / 2;
      cy = H / 2;

      var t = targetCount();
      if (!count || Math.abs(t - count) > (opt.fixedCount ? 8 : 40)) build(t);
    }

    function render(dt) {
      // 近景视差更大
      camX += (mouseX * opt.parallax - camX) * 0.06;
      camY += (mouseY * opt.parallax * 0.55 - camY) * 0.06;

      // 拖尾：用 destination-out 半透明擦除，旧帧残留形成运动模糊
      // 直接 clearRect 会让星点变成硬边的静止圆点，没有穿越感
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = 'rgba(0,0,0,' + opt.trail + ')';
      ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'source-over';

      var ocx = cx - camX;
      var ocy = cy - camY;
      var base = W * SPREAD;
      var budget = opt.glowBudget;
      var zSpan = Z_FAR - Z_NEAR;

      for (var i = 0; i < count; i++) {
        var s = stars[i];

        s.z -= s.vz * dt;
        if (s.z <= Z_NEAR) seed(s);

        var inv = K / s.z;
        var sx = ocx + s.u * base * inv;
        var sy = ocy + s.v * base * inv;

        if (sx < -100 || sx > W + 100 || sy < -100 || sy > H + 100) continue;

        var d = 1 - (s.z - Z_NEAR) / zSpan;
        var a = opt.alphaBase + Math.pow(d, opt.alphaPow) * opt.alphaGain;
        if (a > 1) a = 1;

        var rad = s.r * opt.rScale / s.z;
        if (rad < 0.28) rad = 0.28;

        var r = s.c[0], g = s.c[1], b = s.c[2];

        if (rad < opt.glowMin || budget <= 0) {
          ctx.globalAlpha = a;
          ctx.fillStyle = 'rgb(' + r + ',' + g + ',' + b + ')';
          ctx.beginPath();
          ctx.arc(sx, sy, rad, 0, 6.2832);
          ctx.fill();
        } else {
          budget--;

          var R = rad * 3.1;
          var grd = ctx.createRadialGradient(sx, sy, 0, sx, sy, R);
          grd.addColorStop(0,    'rgba(' + r + ',' + g + ',' + b + ',' + a + ')');
          grd.addColorStop(0.32, 'rgba(' + r + ',' + g + ',' + b + ',' + (a * 0.38) + ')');
          grd.addColorStop(1,    'rgba(' + r + ',' + g + ',' + b + ',0)');

          ctx.globalAlpha = 1;
          ctx.fillStyle = grd;
          ctx.beginPath();
          ctx.arc(sx, sy, R, 0, 6.2832);
          ctx.fill();

          ctx.globalAlpha = Math.min(1, a * 1.6);
          ctx.fillStyle = 'rgb(' +
            Math.min(255, r + 95) + ',' +
            Math.min(255, g + 85) + ',' +
            Math.min(255, b + 75) + ')';
          ctx.beginPath();
          ctx.arc(sx, sy, rad * opt.coreScale, 0, 6.2832);
          ctx.fill();
        }
      }

      ctx.globalAlpha = 1;
    }

    return { resize: resize, render: render };
  }

  /* ── 远景：密集细点，铺满全屏 ── */
  var far = createField({
    id: 'bg3d',
    div: 7600, min: 110, max: 200,
    speed: 1.0,
    rMin: 0.55, rMax: 1.7,
    rScale: 0.58,
    coreScale: 0.58,
    alphaBase: 0.26, alphaPow: 1.35, alphaGain: 0.95,
    glowMin: 1.7,
    glowBudget: 22,
    parallax: 40,
    trail: 0.38
  });

  /* ── 近景：少量亮点，压在界面之上飘过 ── */
  var near = createField({
    id: 'bg3dTop',
    fixedCount: 16,
    speed: 1.9,
    rMin: 1.4, rMax: 3.1,
    rScale: 0.40,
    coreScale: 0.34,
    alphaBase: 0.10, alphaPow: 1.6, alphaGain: 0.60,
    glowMin: 2.0,
    glowBudget: 12,
    parallax: 110,
    trail: 0.30
  });

  /* ── 主循环 ── */

  var lastT = 0;

  function loop(now) {
    requestAnimationFrame(loop);

    if (document.hidden) return;
    if (!lastT) { lastT = now; return; }
    if (now - lastT < 48) return;          // 约 20fps，氛围层足够

    var dt = Math.min(64, now - lastT) / 16.667;
    lastT = now;

    if (far)  far.render(dt);
    if (near) near.render(dt);
  }

  function resizeAll() {
    if (far)  far.resize();
    if (near) near.resize();
  }

  /* ── 事件 ── */

  function onMouseMove(e) {
    mouseX = (e.clientX / window.innerWidth) * 2 - 1;
    mouseY = (e.clientY / window.innerHeight) * 2 - 1;
  }

  var rzTimer = 0;
  window.addEventListener('mousemove', onMouseMove, { passive: true });
  window.addEventListener('resize', function () {
    clearTimeout(rzTimer);
    rzTimer = setTimeout(resizeAll, 160);
  });
  document.addEventListener('visibilitychange', function () { lastT = 0; });

  resizeAll();
  if (far)  far.render(1);
  if (near) near.render(1);
  requestAnimationFrame(loop);

  // 兜底补帧：部分环境（无头 / 首帧未合成）rAF 不推进
  // 连渲多帧，让拖尾累积到稳态，截出来的画面才和真实运行一致
  setTimeout(function () {
    for (var k = 0; k < 14; k++) {
      if (far)  far.render(1);
      if (near) near.render(1);
    }
  }, 220);

  /* ══════════════════════════════════════════════════════════════
     卡片立体倾斜
     倾斜幅度天花板 7°：超过这个角度正文会开始发糊
     ══════════════════════════════════════════════════════════════ */

  var TILT_MAX = 7;

  function onCardEnter() {
    this.classList.add('tilt-on');
  }

  function onCardMove(e) {
    var r = this.getBoundingClientRect();
    if (!r.width || !r.height) return;

    var px = (e.clientX - r.left) / r.width;
    var py = (e.clientY - r.top) / r.height;

    var ry = (px - 0.5) * 2 * TILT_MAX;
    var rx = -(py - 0.5) * 2 * TILT_MAX;

    this.style.transform =
      'rotateX(' + rx.toFixed(2) + 'deg) rotateY(' + ry.toFixed(2) + 'deg)';
    this.style.setProperty('--mx', (px * 100).toFixed(1) + '%');
    this.style.setProperty('--my', (py * 100).toFixed(1) + '%');
  }

  function onCardLeave() {
    this.classList.remove('tilt-on');
    this.style.transform = '';
    this.style.removeProperty('--mx');
    this.style.removeProperty('--my');
  }

  function bindTilt() {
    var nodes = document.querySelectorAll('.card:not([data-tilt])');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      el.setAttribute('data-tilt', '1');
      el.addEventListener('mouseenter', onCardEnter, { passive: true });
      el.addEventListener('mousemove', onCardMove, { passive: true });
      el.addEventListener('mouseleave', onCardLeave, { passive: true });
    }
  }

  var moTimer = 0;
  var mo = new MutationObserver(function () {
    if (moTimer) return;
    moTimer = setTimeout(function () {
      moTimer = 0;
      bindTilt();
      animateRecords();
    }, 140);
  });
  mo.observe(document.body, { childList: true, subtree: true });

  bindTilt();

  /* ══════════════════════════════════════════════════════════════
     记录页：滚动进场的 3D 堆叠上浮
     ------------------------------------------------------------------
     不用 IntersectionObserver：它在部分 WebView / 无头环境里回调不触发，
     实测出现过 data-anim 全挂上、rec-in 却一个都没有的情况。
     改成「滚动监听 + getBoundingClientRect」手动判定，行为完全可控。
     监听用 capture 阶段，因为 .view 是独立滚动容器，scroll 不冒泡到 window。
     ══════════════════════════════════════════════════════════════ */

  function animateRecords() {
    // 统计格与进度条：一次性的，直接播
    // 统计格是常驻空容器，没内容时不标记，等数据填充后再播
    var stat = document.querySelector('.rec-stat:not([data-anim])');
    if (stat && stat.children.length) {
      stat.setAttribute('data-anim', '1');
      stat.classList.add('rec-in');
    }
    var goal = document.querySelector('.goal-bar:not([data-anim])');
    if (goal) {
      goal.setAttribute('data-anim', '1');
      goal.classList.add('rec-in');
    }

    var nodes = document.querySelectorAll('.rec-item:not([data-anim])');
    if (!nodes.length) return;

    var pending = [];
    for (var i = 0; i < nodes.length; i++) {
      nodes[i].setAttribute('data-anim', '1');
      pending.push(nodes[i]);
    }

    var running = false;
    var queued = false;

    function sweep() {
      queued = false;
      if (!pending.length) {
        window.removeEventListener('scroll', onScroll, true);
        window.removeEventListener('resize', onScroll);
        return;
      }

      var vh = window.innerHeight;
      var k = 0;
      var rest = [];

      for (var j = 0; j < pending.length; j++) {
        var el = pending[j];
        if (!el.isConnected) continue;        // 被重绘删掉的元素直接丢弃

        var r = el.getBoundingClientRect();
        // 进入视口下沿以内就播，留 30px 提前量
        if (r.top < vh - 30 && r.bottom > 0) {
          el.style.setProperty('--d', (k++ * 55) + 'ms');
          el.classList.add('rec-in');
        } else {
          rest.push(el);
        }
      }

      pending = rest;
    }

    function onScroll() {
      // 用 rAF 合帧，滚动过程中不做重复布局读取
      if (queued) return;
      queued = true;
      if (running) return;
      running = true;
      requestAnimationFrame(function () {
        running = false;
        sweep();
      });
    }

    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);

    sweep();   // 首屏立即扫一次
  }

  animateRecords();
})();
