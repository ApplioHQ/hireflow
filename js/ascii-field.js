/* ASCII Fluid Field -- vanilla JS port of @reacthive's React component.
   A background of characters that appears only where the cursor has been.
   Requires WebGL2 + EXT_color_buffer_float. Falls back to nothing gracefully. */
(function () {
  'use strict';

  var INTRO = 2.4;
  var IDLE_AFTER = 1800;

  var VERT = '#version 300 es\nin vec2 aPos;\nout vec2 vUv;\nvoid main(){vUv=aPos*0.5+0.5;gl_Position=vec4(aPos,0,1);}';

  var HEAD = '#version 300 es\nprecision highp float;\nin vec2 vUv;\nout vec4 o;\n';

  var COPY = HEAD + 'uniform sampler2D uTexture;\nvoid main(){o=texture(uTexture,vUv);}';

  var BLUR = HEAD + 'uniform sampler2D uTexture;\nuniform vec2 uDelta;\nvoid main(){\nvec4 c=texture(uTexture,vUv)*0.1633;\nvec2 d=uDelta;\nc+=(texture(uTexture,vUv-d)+texture(uTexture,vUv+d))*0.1531;d+=uDelta;\nc+=(texture(uTexture,vUv-d)+texture(uTexture,vUv+d))*0.12245;d+=uDelta;\nc+=(texture(uTexture,vUv-d)+texture(uTexture,vUv+d))*0.0918;d+=uDelta;\nc+=(texture(uTexture,vUv-d)+texture(uTexture,vUv+d))*0.051;\no=c;}';

  var PAINT = HEAD + 'uniform sampler2D uLow,uPrev;\nuniform vec2 uTexel;\nuniform vec4 uFrom,uTo;\nuniform float uPush;\nuniform vec3 uFade;\nuniform vec2 uVel;\nvec2 segment(vec2 p,vec2 a,vec2 b){vec2 pa=p-a,ba=b-a;float h=clamp(dot(pa,ba)/max(dot(ba,ba),1e-6),0.0,1.0);return vec2(length(pa-ba*h),h);}\nvoid main(){\nvec2 s=segment(gl_FragCoord.xy,uFrom.xy,uTo.xy);\nvec2 rw=mix(uFrom.zw,uTo.zw,s.y);\nfloat d=(1.0-smoothstep(-0.01,max(rw.x,1e-4),s.x))*step(1e-4,rw.x);\nvec2 push=(0.5-texture(uLow,vUv).xy)*uPush;\nvec4 data=texture(uPrev,vUv+push*uTexel);\ndata.xy-=0.5;\nvec4 delta=(uFade.xxyz-1.0)*data;\ndelta+=vec4(uVel*d,rw.yy*d);\ndelta.zw=sign(delta.zw)*max(vec2(0.004),abs(delta.zw));\ndata+=delta;\ndata.xy+=0.5;\no=clamp(data,0.0,1.0);}';

  var FRAG = '#version 300 es\nprecision highp float;\nuniform vec2 uRes;\nuniform vec2 uCell;\nuniform float uTime;\nuniform sampler2D uPaint;\nuniform sampler2D uLow;\nuniform sampler2D uAtlas;\nuniform float uCount;\nuniform vec3 uC0;\nuniform vec3 uC1;\nuniform vec3 uC2;\nout vec4 outColor;\nfloat hash(vec2 p){vec3 p3=fract(vec3(p.xyx)*0.1031);p3+=dot(p3,p3.yzx+33.33);return fract((p3.x+p3.y)*p3.z);}\nfloat noise(vec2 p){vec2 i=floor(p),f=fract(p);vec2 u=f*f*(3.0-2.0*f);return mix(mix(hash(i),hash(i+vec2(1,0)),u.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),u.x),u.y);}\nfloat fbm(vec2 p){float v=0.0,a=0.5;for(int i=0;i<4;i++){v+=a*noise(p);p*=2.02;a*=0.5;}return v;}\nvoid main(){\nvec2 fc=vec2(gl_FragCoord.x,uRes.y-gl_FragCoord.y);\nvec2 cell=floor(fc/uCell);\nvec2 local=fract(fc/uCell);\nvec2 centre=(cell+0.5)*uCell/uRes;\nvec2 uv=vec2(centre.x,1.0-centre.y);\nvec4 paint=texture(uPaint,uv);\nfloat weight=(paint.z+paint.w)*0.5;\nfloat reveal=smoothstep(0.003,0.05,weight);\nif(reveal<0.02)discard;\nvec4 low=texture(uLow,uv);\nvec2 flow=(0.5-low.xy)*2.0*(low.z+low.w)*0.5;\nfloat age=clamp(low.z-low.w,0.0,1.0);\nvec2 q=(centre-flow*vec2(0.08,-0.08))*vec2(uRes.x/uRes.y,1.0)*2.6;\nfloat light=fbm(q+vec2(uTime*0.04,-uTime*0.03)+age*0.8+fbm(q*1.4-uTime*0.02));\nlight=smoothstep(0.2,0.85,light);\nfloat tick=floor(uTime*1.5+hash(cell)*7.0);\nfloat jitter=hash(cell+tick*17.31)-0.5;\nfloat blank=step(hash(cell*1.7+tick*3.13),0.22);\nfloat level=clamp(light*0.8+reveal*0.35+jitter*0.3,0.0,0.999);\nfloat glyph=texture(uAtlas,vec2((floor(level*uCount)+local.x)/uCount,local.y)).a;\nvec3 ink=mix(uC0,uC1,smoothstep(0.2,0.6,level));\nink=mix(ink,uC2,smoothstep(0.65,0.95,level));\nfloat a=glyph*(1.0-blank)*reveal*(0.25+0.55*light);\noutColor=vec4(ink*a,a);}';

  function hexToVec(hex) {
    var h = hex.replace('#', '');
    if (h.length === 3) h = h[0]+h[0]+h[1]+h[1]+h[2]+h[2];
    var n = parseInt(h, 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }

  window.AsciiField = function (canvas, opts) {
    opts = opts || {};
    var colors = opts.colors || ['#6d4dfc', '#8370ff', '#c4b5fd'];
    var characters = opts.characters || ' .:-+x*#%@';
    var cellSize = opts.cell || 10;
    var doWander = opts.wander !== false;
    var doSweep = opts.sweep !== false;
    var font = opts.font || 'ui-monospace, SFMono-Regular, Menlo, monospace';

    if (!canvas || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return null;
    var gl = canvas.getContext('webgl2', { premultipliedAlpha: true, antialias: false });
    if (!gl || gl.isContextLost() || !gl.getExtension('EXT_color_buffer_float')) return null;

    var c0 = hexToVec(colors[0]), c1 = hexToVec(colors[1]), c2 = hexToVec(colors[2]);

    function compile(type, src) {
      var sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      return sh;
    }
    var vs = compile(gl.VERTEX_SHADER, VERT);
    var allShaders = [vs];
    function makeProgram(src) {
      var fs = compile(gl.FRAGMENT_SHADER, src);
      allShaders.push(fs);
      var prog = gl.createProgram();
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.bindAttribLocation(prog, 0, 'aPos');
      gl.linkProgram(prog);
      var u = {};
      var n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
      for (var k = 0; k < n; k++) {
        var name = gl.getActiveUniform(prog, k).name;
        u[name] = gl.getUniformLocation(prog, name);
      }
      return { p: prog, u: u };
    }
    var P = { copy: makeProgram(COPY), blur: makeProgram(BLUR), paint: makeProgram(PAINT), text: makeProgram(FRAG) };

    var vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    var buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 3,-1, -1,3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    gl.useProgram(P.text.p);
    gl.uniform1f(P.text.u.uCount, characters.length);
    gl.uniform3f(P.text.u.uC0, c0[0], c0[1], c0[2]);
    gl.uniform3f(P.text.u.uC1, c1[0], c1[1], c1[2]);
    gl.uniform3f(P.text.u.uC2, c2[0], c2[1], c2[2]);

    var made = [];
    function target(w, h) {
      var tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
      var fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      gl.viewport(0, 0, w, h);
      gl.clearColor(0.5, 0.5, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      var t = { tex: tex, fbo: fbo, w: w, h: h };
      made.push(t);
      return t;
    }
    function freeTargets() {
      made.forEach(function (t) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fbo); });
      made.length = 0;
    }
    function draw(dest) {
      if (dest) {
        gl.viewport(0, 0, dest.w, dest.h);
        gl.bindFramebuffer(gl.FRAMEBUFFER, dest.fbo);
      } else {
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      }
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    function bind(unit, tex) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      return unit;
    }

    var atlas = gl.createTexture();
    var W = 1, H = 1;
    var curr = null, prevT = null, low = null, lowTmp = null;

    function resize() {
      W = Math.max(1, canvas.clientWidth);
      H = Math.max(1, canvas.clientHeight);
      var dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
      gl.useProgram(P.text.p);
      gl.uniform2f(P.text.u.uRes, canvas.width, canvas.height);
      gl.uniform2f(P.text.u.uCell, cellSize * dpr, cellSize * 1.6 * dpr);
      var cw = Math.round(cellSize * dpr * 2);
      var ch = Math.round(cellSize * 1.6 * dpr * 2);
      var strip = document.createElement('canvas');
      strip.width = cw * characters.length;
      strip.height = ch;
      var sctx = strip.getContext('2d');
      sctx.fillStyle = '#fff';
      sctx.font = '500 ' + (ch * 0.62) + 'px ' + font;
      sctx.textAlign = 'center';
      sctx.textBaseline = 'middle';
      for (var i = 0; i < characters.length; i++) {
        sctx.fillText(characters[i], i * cw + cw / 2, ch / 2);
      }
      gl.bindTexture(gl.TEXTURE_2D, atlas);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, strip);
      freeTargets();
      curr = target(Math.max(16, Math.round(W / 4)), Math.max(16, Math.round(H / 4)));
      prevT = target(curr.w, curr.h);
      low = target(Math.max(8, Math.round(W / 8)), Math.max(8, Math.round(H / 8)));
      lowTmp = target(low.w, low.h);
      vel[0] = vel[1] = 0;
      lifted = true;
    }

    var brush = { x: 0, y: 0, px: 0, py: 0 };
    var from = [0, 0, 0, 0];
    var to = [0, 0, 0, 0];
    var vel = [0, 0];
    var lifted = true;
    var idle = 0;
    var source = '';

    function step(dt, down, least, linger) {
      if (!curr || !prevT || !low || !lowTmp) return;
      var f = dt * 60;
      var moved = Math.hypot(brush.x - brush.px, brush.y - brush.py);
      idle = moved > 0.5 ? 0 : idle + dt;
      var radius = down ? Math.max(70 * Math.min(moved / 90, 1), least) : 0;
      radius = (radius / H) * curr.h;
      var fade = Math.min(Math.max((idle - 0.25) * 2, 0), 1);
      var keep = 1 / linger;
      from[0] = to[0]; from[1] = to[1]; from[2] = to[2]; from[3] = to[3];
      to[0] = (brush.x / W) * curr.w;
      to[1] = (1 - brush.y / H) * curr.h;
      to[2] = radius;
      to[3] = 1;
      if (lifted && down) {
        from[0] = to[0]; from[1] = to[1]; from[2] = to[2]; from[3] = to[3];
        lifted = false;
      }
      if (!down) lifted = true;
      var damp = Math.pow(0.8, f);
      vel[0] = vel[0] * damp + (to[0] - from[0]) * dt * 0.8;
      vel[1] = vel[1] * damp + (to[1] - from[1]) * dt * 0.8;
      brush.px = brush.x;
      brush.py = brush.y;

      var tmp = curr; curr = prevT; prevT = tmp;
      gl.disable(gl.BLEND);
      gl.useProgram(P.paint.p);
      var u = P.paint.u;
      gl.uniform1i(u.uPrev, bind(0, prevT.tex));
      gl.uniform1i(u.uLow, bind(1, low.tex));
      gl.uniform2f(u.uTexel, 1 / curr.w, 1 / curr.h);
      gl.uniform4f(u.uFrom, from[0], from[1], from[2], from[3]);
      gl.uniform4f(u.uTo, to[0], to[1], to[2], to[3]);
      gl.uniform1f(u.uPush, 22);
      gl.uniform3f(u.uFade, Math.pow(0.96 - fade * 0.06, f), Math.pow(0.92 - fade * 0.1, f * keep), Math.pow(0.75 - fade * 0.1, f * keep));
      gl.uniform2f(u.uVel, vel[0], vel[1]);
      draw(curr);
      gl.useProgram(P.copy.p);
      gl.uniform1i(P.copy.u.uTexture, bind(0, curr.tex));
      draw(low);
      gl.useProgram(P.blur.p);
      for (var k = 0; k < 2; k++) {
        gl.uniform1i(P.blur.u.uTexture, bind(0, low.tex));
        gl.uniform2f(P.blur.u.uDelta, 1 / low.w, 0);
        draw(lowTmp);
        gl.uniform1i(P.blur.u.uTexture, bind(0, lowTmp.tex));
        gl.uniform2f(P.blur.u.uDelta, 0, 1 / low.h);
        draw(low);
      }
    }

    function show(t) {
      if (!curr || !low) return;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND);
      gl.useProgram(P.text.p);
      gl.uniform1f(P.text.u.uTime, t);
      gl.uniform1i(P.text.u.uPaint, bind(0, curr.tex));
      gl.uniform1i(P.text.u.uLow, bind(1, low.tex));
      gl.uniform1i(P.text.u.uAtlas, bind(2, atlas));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    var dead = false;
    resize();
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(function () { if (!dead) resize(); });
    }

    var ro = null;
    if (window.ResizeObserver) {
      ro = new ResizeObserver(function () { resize(); wake(); });
      ro.observe(canvas);
    }

    var pointer = { x: 0, y: 0, on: false, movedAt: -Infinity };
    function onMove(e) {
      if (e.pointerType !== 'mouse') return;
      var r = canvas.getBoundingClientRect();
      pointer.x = e.clientX - r.left;
      pointer.y = e.clientY - r.top;
      pointer.on = pointer.x >= 0 && pointer.y >= 0 && pointer.x <= r.width && pointer.y <= r.height;
      pointer.movedAt = performance.now();
      if (pointer.on) wake();
    }
    function onLeave() { pointer.on = false; }
    window.addEventListener('pointermove', onMove, { passive: true });
    document.addEventListener('pointerleave', onLeave);

    var autoLevel = 0;
    var raf = 0;
    var running = false;
    var visible = false;
    var busyUntil = 0;
    var last = performance.now();
    var start = -1;

    function frame(now) {
      var dt = Math.min(1 / 20, Math.max(1 / 240, (now - last) / 1000));
      last = now;
      if (start < 0) start = now;
      var t = (now - start) / 1000;

      var down = false, least = 0, linger = 1, next = '';
      var active = pointer.on && now - pointer.movedAt < IDLE_AFTER;
      if (active) {
        brush.x = pointer.x; brush.y = pointer.y; down = true; next = 'mouse';
      } else if (doSweep && t < INTRO) {
        var k = t / INTRO;
        var e = 1 - Math.pow(1 - k, 2);
        brush.x = W * (-0.1 + 1.2 * e);
        brush.y = H * (0.42 + 0.1 * Math.sin(k * Math.PI * 2));
        down = t > 0.05; least = 40; linger = 3; next = 'sweep';
      } else if (doWander) {
        autoLevel += ((now - pointer.movedAt > IDLE_AFTER ? 1 : 0) - autoLevel) * (1 - Math.exp(-dt * 0.8));
        var tw = t * 2.2;
        brush.x = W * (0.5 + 0.42 * Math.sin(tw * 0.21) * Math.cos(tw * 0.07));
        brush.y = H * (0.5 + 0.34 * Math.sin(tw * 0.29 + 1.3));
        down = autoLevel > 0.05; least = 34 * autoLevel; linger = 3; next = 'wander';
      }
      if (active) autoLevel = 0;
      if (next !== source) {
        lifted = true;
        brush.px = brush.x;
        brush.py = brush.y;
        source = next;
      }
      if (down) busyUntil = now + 3000;

      if (now < busyUntil) {
        step(dt, down, least, linger);
        show(t);
      } else {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
      if (visible && (now < busyUntil || (doWander && !active) || (doSweep && t < INTRO))) {
        raf = requestAnimationFrame(frame);
      } else {
        running = false;
      }
    }

    function wake() {
      if (running || !visible || dead) return;
      running = true;
      last = performance.now();
      raf = requestAnimationFrame(frame);
    }

    var io = null;
    if (window.IntersectionObserver) {
      io = new IntersectionObserver(function (entries) {
        visible = entries[0].isIntersecting;
        if (visible) wake();
        else { cancelAnimationFrame(raf); running = false; }
      });
      io.observe(canvas);
    } else {
      visible = true;
      wake();
    }

    return {
      destroy: function () {
        dead = true;
        cancelAnimationFrame(raf);
        if (ro) ro.disconnect();
        if (io) io.disconnect();
        window.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerleave', onLeave);
        freeTargets();
        gl.deleteTexture(atlas);
        gl.deleteBuffer(buf);
        gl.deleteVertexArray(vao);
        Object.keys(P).forEach(function (k) { gl.deleteProgram(P[k].p); });
        allShaders.forEach(function (sh) { gl.deleteShader(sh); });
      }
    };
  };
})();
