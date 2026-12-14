// 字体自托管：霞鹜文楷按 unicode-range 分片按需下载，不再依赖 Google Fonts
import 'lxgw-wenkai-webfont/lxgwwenkai-regular.css';
import 'lxgw-wenkai-webfont/lxgwwenkai-bold.css';
import '@fontsource/jetbrains-mono/400.css';
import './style.css';
import * as THREE from 'three';
import { createTextMask } from './text-mask.js';
import {
  faceVert,
  mouseVert,
  advectionFrag,
  halftoneFrag,
  divergenceFrag,
  externalForceFrag,
  poissonFrag,
  pressureFrag,
} from './halftone-shaders.js';

/* ============================================================
   独立圆点半调（Circle Halftone）墨水背景：
   - 与原版 fluid（src/main.js）完全隔离，互不修改
   - 采用同款 Navier-Stokes 不可压缩流体速度场（BFECC + Poisson 投影）
     确保鼠标挥动轻盈灵动、涡旋飘逸，绝无粘稠拖沓感
   - 输出层按精细网点渲染单色实心翡翠圆点，并自动避让页面文字与控件
   ============================================================ */

const CFG = {
  inkColor: '#047857',
  mouseForce: 40,
  cursorSize: 50,
  iterationsPoisson: 24,
  dt: 0.01,
  resolution: 0.4,
  cellSize: 9.0,
  maskInterval: 6,
  idleBreezeDelay: 5.0,
};

const container = document.getElementById('fluid-canvas');

class ShaderPass {
  constructor(props) {
    this.props = props || {};
    this.uniforms = this.props.material?.uniforms;
    this.scene = new THREE.Scene();
    this.camera = new THREE.Camera();
    if (this.uniforms) {
      this.material = new THREE.RawShaderMaterial(this.props.material);
      this.plane = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
      this.scene.add(this.plane);
    }
  }
  run(renderer) {
    renderer.setRenderTarget(this.props.output || null);
    renderer.render(this.scene, this.camera);
    renderer.setRenderTarget(null);
  }
}

class ForcePass extends ShaderPass {
  constructor(sim) {
    super({ output: sim.dst });
    this.mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.RawShaderMaterial({
        vertexShader: mouseVert,
        fragmentShader: externalForceFrag,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        uniforms: {
          px: { value: sim.cellScale },
          force: { value: new THREE.Vector2(0, 0) },
          center: { value: new THREE.Vector2(0, 0) },
          scale: { value: new THREE.Vector2(CFG.cursorSize, CFG.cursorSize) },
        },
      })
    );
    this.scene.add(this.mesh);
  }
  apply(renderer, cellScale, cx, cy, fx, fy) {
    if (Math.abs(fx) < 1e-5 && Math.abs(fy) < 1e-5) return;
    const csx = CFG.cursorSize * cellScale.x;
    const csy = CFG.cursorSize * cellScale.y;
    const x = Math.min(Math.max(cx, -1 + csx + cellScale.x * 2), 1 - csx - cellScale.x * 2);
    const y = Math.min(Math.max(cy, -1 + csy + cellScale.y * 2), 1 - csy - cellScale.y * 2);
    this.mesh.material.uniforms.force.value.set(fx, fy);
    this.mesh.material.uniforms.center.value.set(x, y);
    this.run(renderer);
  }
}

class HalftoneFluid {
  constructor(root) {
    this.root = root;
    this.width = Math.max(1, Math.floor(root.clientWidth));
    this.height = Math.max(1, Math.floor(root.clientHeight));
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true });
    this.renderer.autoClear = false;
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.setPixelRatio(this.dpr);
    this.renderer.setSize(this.width, this.height);

    this.canvas = this.renderer.domElement;
    this.canvas.className = 'bg-halftone';
    this.canvas.setAttribute('aria-hidden', 'true');
    this.canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;';

    this.fboSize = new THREE.Vector2();
    this.cellScale = new THREE.Vector2();
    this.fbos = { vel0: null, vel1: null, div: null, p0: null, p1: null };
    this.frameCount = 0;

    try {
      this.textMask = createTextMask(root);
      this.textMaskTex = this.makeMaskTex();

      this.initFBOs();
      this.initPasses();
      this.initOutput();
      this.refreshMask();
      root.appendChild(this.canvas);
    } catch (err) {
      this.dispose();
      throw err;
    }
  }

  makeMaskTex() {
    const tex = new THREE.CanvasTexture(this.textMask.canvas);
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }

  initFBOs() {
    this.fboSize.set(
      Math.max(2, Math.floor(this.width * CFG.resolution)),
      Math.max(2, Math.floor(this.height * CFG.resolution))
    );
    this.cellScale.set(1 / this.fboSize.x, 1 / this.fboSize.y);
    const isIOS = /(iPad|iPhone|iPod)/i.test(navigator.userAgent);
    const opts = {
      type: isIOS ? THREE.HalfFloatType : THREE.FloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.ClampToEdgeWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
      depthBuffer: false,
      stencilBuffer: false,
    };
    for (const k in this.fbos) {
      if (this.fbos[k]) this.fbos[k].dispose();
      this.fbos[k] = new THREE.WebGLRenderTarget(this.fboSize.x, this.fboSize.y, opts);
    }
  }

  initPasses() {
    const sim = { cellScale: this.cellScale, fboSize: this.fboSize };
    this.force = new ForcePass({ ...sim, dst: this.fbos.vel1 });
    this.advection = new ShaderPass({
      material: {
        vertexShader: faceVert,
        fragmentShader: advectionFrag,
        uniforms: {
          boundarySpace: { value: this.cellScale },
          px: { value: this.cellScale },
          fboSize: { value: this.fboSize },
          velocity: { value: this.fbos.vel0.texture },
          dt: { value: CFG.dt },
        },
      },
      output: this.fbos.vel1,
    });
    this.divergence = new ShaderPass({
      material: {
        vertexShader: faceVert,
        fragmentShader: divergenceFrag,
        uniforms: {
          boundarySpace: { value: this.cellScale },
          px: { value: this.cellScale },
          velocity: { value: this.fbos.vel1.texture },
          dt: { value: CFG.dt },
        },
      },
      output: this.fbos.div,
    });
    this.poisson = new ShaderPass({
      material: {
        vertexShader: faceVert,
        fragmentShader: poissonFrag,
        uniforms: {
          boundarySpace: { value: this.cellScale },
          px: { value: this.cellScale },
          pressure: { value: this.fbos.p0.texture },
          divergence: { value: this.fbos.div.texture },
        },
      },
      output: this.fbos.p1,
    });
    this.pressure = new ShaderPass({
      material: {
        vertexShader: faceVert,
        fragmentShader: pressureFrag,
        uniforms: {
          boundarySpace: { value: this.cellScale },
          px: { value: this.cellScale },
          pressure: { value: this.fbos.p1.texture },
          velocity: { value: this.fbos.vel1.texture },
          dt: { value: CFG.dt },
        },
      },
      output: this.fbos.vel0,
    });
  }

  initOutput() {
    const inkCss = getComputedStyle(document.documentElement).getPropertyValue('--ink-accent').trim() || CFG.inkColor;
    // RawShaderMaterial 直接写入 sRGB 画布，按 LinearSRGBColorSpace 解析以保留原 sRGB 色值
    const ink = new THREE.Color().setStyle(inkCss, THREE.LinearSRGBColorSpace);
    this.outMat = new THREE.RawShaderMaterial({
      vertexShader: faceVert,
      fragmentShader: halftoneFrag,
      uniforms: {
        boundarySpace: { value: new THREE.Vector2(0, 0) },
        px: { value: this.cellScale },
        velocity: { value: this.fbos.vel0.texture },
        textMask: { value: this.textMaskTex },
        inkColor: { value: ink },
        resolution: { value: new THREE.Vector2(this.width, this.height) },
        dpr: { value: this.dpr },
        cellSize: { value: CFG.cellSize },
      },
      transparent: true,
    });
    this.outScene = new THREE.Scene();
    this.outScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.outMat));
    this.outCam = new THREE.Camera();
  }

  refreshMask() {
    const { changed, resized } = this.textMask.update();
    if (resized) {
      this.textMaskTex.dispose();
      this.textMaskTex = this.makeMaskTex();
      if (this.outMat) this.outMat.uniforms.textMask.value = this.textMaskTex;
    } else if (changed) {
      this.textMaskTex.needsUpdate = true;
    }
  }

  resize() {
    this.width = Math.max(1, Math.floor(this.root.clientWidth));
    this.height = Math.max(1, Math.floor(this.root.clientHeight));
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.renderer.setPixelRatio(this.dpr);
    this.renderer.setSize(this.width, this.height);

    this.initFBOs();
    this.force.props.output = this.fbos.vel1;
    this.advection.props.output = this.fbos.vel1;
    this.divergence.props.output = this.fbos.div;
    this.poisson.uniforms.divergence.value = this.fbos.div.texture;
    this.pressure.props.output = this.fbos.vel0;

    this.outMat.uniforms.resolution.value.set(this.width, this.height);
    this.outMat.uniforms.dpr.value = this.dpr;
    this.refreshMask();
  }

  step(impulses) {
    this.frameCount++;
    if (this.frameCount % CFG.maskInterval === 0) this.refreshMask();

    this.advection.uniforms.velocity.value = this.fbos.vel0.texture;
    this.advection.run(this.renderer);

    if (impulses) {
      for (const imp of impulses) {
        this.force.apply(this.renderer, this.cellScale, imp.x, imp.y, imp.fx, imp.fy);
      }
    }

    this.divergence.uniforms.velocity.value = this.fbos.vel1.texture;
    this.divergence.run(this.renderer);

    let pOut = this.fbos.p1;
    for (let i = 0; i < CFG.iterationsPoisson; i++) {
      const pIn = i % 2 === 0 ? this.fbos.p0 : this.fbos.p1;
      pOut = i % 2 === 0 ? this.fbos.p1 : this.fbos.p0;
      this.poisson.uniforms.pressure.value = pIn.texture;
      this.poisson.props.output = pOut;
      this.poisson.run(this.renderer);
    }

    this.pressure.uniforms.velocity.value = this.fbos.vel1.texture;
    this.pressure.uniforms.pressure.value = pOut.texture;
    this.pressure.run(this.renderer);

    this.render();
  }

  render() {
    this.outMat.uniforms.velocity.value = this.fbos.vel0.texture;
    this.renderer.setRenderTarget(null);
    this.renderer.clear();
    this.renderer.render(this.outScene, this.outCam);
  }

  dispose() {
    for (const k in this.fbos) this.fbos[k]?.dispose();
    this.textMaskTex?.dispose();
    this.canvas?.remove();
    this.renderer?.dispose();
  }
}

// --- Runtime Controller ---
let sim = null;
let rafId = null;
let running = false;
let suspended = false;
let reducedMotion = false;
let needsSeed = false;
let elapsed = 0;
let lastTs = 0;
let lastUserMove = 0;

let hasCoords = false;
let cx = 0, cy = 0, oldX = 0, oldY = 0;
let breeze = null;
const pendingImpulses = [];

function toNdc(clientX, clientY) {
  const rect = container.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) return null;
  return [
    ((clientX - rect.left) / rect.width) * 2 - 1,
    -(((clientY - rect.top) / rect.height) * 2 - 1),
  ];
}

function startBreeze(opening) {
  const sx = opening ? 0.08 : -0.35 + Math.random() * 0.7;
  const sy = opening ? -0.38 : -0.45 + Math.random() * 0.9;
  const ang = opening ? 0.85 : Math.random() * Math.PI * 2;
  const dist = opening ? 0.78 : 0.42 + Math.random() * 0.25;
  const curve = opening ? 0.24 : (Math.random() - 0.5) * 0.32;
  breeze = {
    t: 0,
    dur: opening ? 0.65 : 0.52,
    sx, sy,
    ex: Math.max(-0.82, Math.min(0.82, sx + Math.cos(ang) * dist)),
    ey: Math.max(-0.82, Math.min(0.82, sy + Math.sin(ang) * dist)),
    mx: Math.max(-0.85, Math.min(0.85, sx + Math.cos(ang) * dist * 0.5 - Math.sin(ang) * curve)),
    my: Math.max(-0.85, Math.min(0.85, sy + Math.sin(ang) * dist * 0.5 + Math.cos(ang) * curve)),
    started: false,
    px: sx, py: sy,
  };
}

function collectImpulses(dt, allowIdle) {
  const list = pendingImpulses.splice(0, pendingImpulses.length);

  if (breeze) {
    breeze.t += Math.max(0.012, dt);
    const u = Math.min(1, breeze.t / breeze.dur);
    const e = u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
    const omt = 1 - e;
    const nx = omt * omt * breeze.sx + 2 * omt * e * breeze.mx + e * e * breeze.ex;
    const ny = omt * omt * breeze.sy + 2 * omt * e * breeze.my + e * e * breeze.ey;
    if (breeze.started) {
      list.push({
        x: nx, y: ny,
        fx: ((nx - breeze.px) / 2) * CFG.mouseForce,
        fy: ((ny - breeze.py) / 2) * CFG.mouseForce,
      });
    }
    breeze.px = nx;
    breeze.py = ny;
    breeze.started = true;
    if (u >= 1) {
      breeze = null;
      hasCoords = false;
      lastUserMove = elapsed;
    }
    return list;
  }

  if (allowIdle && elapsed - lastUserMove > CFG.idleBreezeDelay) {
    startBreeze(false);
    return list;
  }

  if (hasCoords) {
    const dx = cx - oldX;
    const dy = cy - oldY;
    oldX = cx;
    oldY = cy;
    if (Math.abs(dx) > 1e-5 || Math.abs(dy) > 1e-5) {
      list.push({
        x: cx, y: cy,
        fx: (dx / 2) * CFG.mouseForce,
        fy: (dy / 2) * CFG.mouseForce,
      });
    }
  }
  return list;
}

function seedStaticFrame() {
  needsSeed = false;
  breeze = null;
  pendingImpulses.length = 0;
  startBreeze(true);
  for (let i = 0; i < 24; i++) {
    elapsed += 0.016;
    sim.step(collectImpulses(0.016, false));
  }
}

function tick(now) {
  if (!running) {
    rafId = null;
    return;
  }
  needsSeed = false;
  const dt = lastTs ? Math.min(0.05, (now - lastTs) / 1000) : 0.016;
  lastTs = now;
  elapsed += dt;
  sim.step(collectImpulses(dt, true));
  rafId = requestAnimationFrame(tick);
}

function startLoop() {
  if (running || suspended || reducedMotion || document.hidden) return;
  running = true;
  lastTs = 0;
  rafId = requestAnimationFrame(tick);
}

function stopLoop() {
  running = false;
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
}

function onPointer(clientX, clientY, resetOld = false) {
  if (!running) return;
  const pt = toNdc(clientX, clientY);
  if (!pt) return;
  if (breeze || resetOld) {
    breeze = null;
    hasCoords = false;
  }
  lastUserMove = elapsed;
  cx = pt[0];
  cy = pt[1];
  if (!hasCoords) {
    oldX = cx;
    oldY = cy;
    hasCoords = true;
  }
}

async function updateGithubStars() {
  try {
    const response = await fetch('https://api.github.com/repos/tenngoxars/WeMD');
    const data = await response.json();
    const starCount = document.getElementById('star-count');
    if (starCount && data.stargazers_count !== undefined) {
      starCount.textContent = `· ${data.stargazers_count} Stars`;
    }
  } catch (e) { }
}

function init() {
  if (!container) {
    document.body.style.opacity = '1';
    return;
  }

  try {
    sim = new HalftoneFluid(container);
  } catch (err) {
    console.error('[halftone] WebGL init failed:', err);
    sim?.dispose();
    sim = null;
    document.body.style.opacity = '1';
    return;
  }

  const reducedQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  reducedMotion = reducedQuery.matches;
  reducedQuery.addEventListener?.('change', (e) => {
    reducedMotion = e.matches;
    if (reducedMotion) {
      stopLoop();
      if (!suspended) {
        if (needsSeed) seedStaticFrame();
        else sim.render();
      }
    } else {
      startLoop();
    }
  });

  window.addEventListener('resize', () => {
    sim.resize();
    if (reducedMotion) {
      if (suspended) needsSeed = true;
      else seedStaticFrame();
    }
  });
  window.addEventListener('mousemove', (e) => onPointer(e.clientX, e.clientY), { passive: true });
  window.addEventListener('touchstart', (e) => {
    if (e.touches.length) onPointer(e.touches[0].clientX, e.touches[0].clientY, true);
  }, { passive: true });
  window.addEventListener('touchmove', (e) => {
    if (e.touches.length) onPointer(e.touches[0].clientX, e.touches[0].clientY);
  }, { passive: true });
  document.documentElement.addEventListener('mouseleave', () => { hasCoords = false; });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopLoop();
    else startLoop();
  });

  if (reducedMotion) {
    seedStaticFrame();
  } else {
    startBreeze(true);
    startLoop();
  }

  document.body.style.opacity = '1';
  updateGithubStars();

  window.__halftoneBg = {
    pause() {
      suspended = true;
      hasCoords = false;
      pendingImpulses.length = 0;
      stopLoop();
    },
    resume() {
      suspended = false;
      if (reducedMotion) {
        if (needsSeed) seedStaticFrame();
        else sim.render();
      } else {
        startLoop();
      }
    },
    stirPath(points) {
      if (reducedMotion || points.length < 2) return;
      breeze = null;
      hasCoords = false;
      const slice = points.slice(-14);
      for (let i = 1; i < slice.length; i++) {
        const p0 = toNdc(slice[i - 1].x, slice[i - 1].y);
        const p1 = toNdc(slice[i].x, slice[i].y);
        if (!p0 || !p1) continue;
        pendingImpulses.push({
          x: p1[0], y: p1[1],
          fx: ((p1[0] - p0[0]) / 2) * CFG.mouseForce,
          fy: ((p1[1] - p0[1]) / 2) * CFG.mouseForce,
        });
      }
      lastUserMove = elapsed;
    },
  };
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init, { once: true });
} else {
  init();
}
