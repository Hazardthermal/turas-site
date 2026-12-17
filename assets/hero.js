// Turas homepage hero: a 3D map of Texas drawn with dots.
// Hills and gold lights show where government bids are open today. The numbers come from
// /texas/_hero.json, which tools/build_seo.py rewrites every morning. The map shape comes from
// /assets/texas-geo.json (built once by tools/build_hero_geo.py in the private repo).
//
// This file is only loaded on desktops that can afford it. The page decides that (see the
// small script at the end of index.html) and shows a still picture everywhere else.
import {
  WebGLRenderer, Scene, PerspectiveCamera, Group, Points, LineSegments, Mesh,
  BufferGeometry, BufferAttribute, ShaderMaterial, Vector3, Vector2, Plane, Raycaster,
  CustomBlending, AddEquation, OneFactor, OneMinusSrcAlphaFactor,
} from "./vendor/three-0.187.0/three.module.js";

const FOV = 30;                 // camera field of view, degrees
const PITCH = 0.8;             // how far the camera looks down on the map, radians
const HEIGHT = 0.23;            // height of the tallest hill, in map units (the state is 2 wide)
const SPACING = 0.0185;         // distance between dots
const MAX_PINS = 8;             // city labels that are always on
const PULSES = 6;               // busiest places send out rings

// ---- shaders ---------------------------------------------------------------------------------
// Shared by dots and lines: lift a point by its hill height, a slow swell, the pointer and a click ripple.
const LIFT = /* glsl */ `
uniform float uTime, uIntro, uHeight;
uniform vec3 uPointer;   // x, z, strength
uniform vec3 uRipple;    // x, z, age in seconds (negative = none)
attribute float aH;
float gauss(float d, float w) { return exp(-(d * d) / (w * w)); }
float pointerLift(vec2 p) { return uPointer.z * gauss(distance(p, uPointer.xy), 0.11); }
float rippleLift(vec2 p) {
  if (uRipple.z < 0.0) return 0.0;
  return gauss(distance(p, uRipple.xy) - uRipple.z * 0.85, 0.05) * max(0.0, 1.0 - uRipple.z / 2.4);
}
float liftY(vec2 p, float h, float lift, float rip) {
  return h * uHeight + 0.007 * sin(p.x * 7.0 + uTime * 0.7) * cos(p.y * 6.0 - uTime * 0.5) + lift * 0.045 + rip * 0.04;
}
// The map switches on from Austin outwards.
float reveal(vec2 p) { return smoothstep(0.0, 0.3, uIntro * 2.7 - distance(p, vec2(0.356, 0.164))); }
`;

const DOT_VERT = /* glsl */ `
${LIFT}
uniform float uSize;
uniform vec4 uPulse[${PULSES}];   // x, z, phase, strength
attribute float aSeed;
varying float vHeat;
varying float vAlpha;
void main() {
  vec2 p = position.xz;
  float h = aH * uIntro;
  float lift = pointerLift(p);
  float rip = rippleLift(p);
  float pulse = 0.0;
  for (int i = 0; i < ${PULSES}; i++) {
    vec4 k = uPulse[i];
    float ph = fract(uTime * 0.13 + k.z);
    pulse += k.w * (1.0 - ph) * gauss(distance(p, k.xy) - ph * 0.46, 0.017);
  }
  float sweep = gauss(p.x - (mod(uTime * 0.13 + 0.9, 3.6) - 1.8), 0.075);
  float twinkle = 0.5 + 0.5 * sin(uTime * (0.5 + aSeed) + aSeed * 40.0);
  vec4 mv = modelViewMatrix * vec4(position.x, liftY(p, h, lift, rip), position.z, 1.0);
  gl_Position = projectionMatrix * mv;
  float e = h + lift * 0.8 + rip * 0.7 + pulse * 0.6 + sweep * 0.12;
  gl_PointSize = uSize * (1.0 + 0.85 * min(e, 1.2)) / -mv.z;
  vHeat = clamp(h * 1.2 + lift * 0.45 + rip * 0.6 + pulse * 0.7, 0.0, 1.0);
  vAlpha = reveal(p) * (0.34 + 0.2 * twinkle + 0.4 * min(e, 1.0) + sweep * 0.2);
}`;

const DOT_FRAG = /* glsl */ `
uniform float uSolid;
varying float vHeat;
varying float vAlpha;
void main() {
  float a = smoothstep(0.5, 0.16, length(gl_PointCoord - 0.5)) * vAlpha;
  vec3 c = mix(vec3(0.47, 0.67, 0.91), vec3(1.0, 0.71, 0.13), smoothstep(0.1, 0.62, vHeat));
  c = mix(c, vec3(1.0, 0.9, 0.62), smoothstep(0.8, 1.0, vHeat));
  gl_FragColor = vec4(c * a, a * uSolid);
}`;

const LINE_VERT = /* glsl */ `
${LIFT}
varying float vHeat;
varying float vShow;
void main() {
  vec2 p = position.xz;
  float h = aH * uIntro;
  float lift = pointerLift(p);
  float rip = rippleLift(p);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position.x, liftY(p, h, lift, rip), position.z, 1.0);
  vHeat = clamp(h * 1.2 + lift * 0.5 + rip * 0.5, 0.0, 1.0);
  vShow = reveal(p);
}`;

const LINE_FRAG = /* glsl */ `
uniform float uAlpha, uSolid;
varying float vHeat;
varying float vShow;
void main() {
  float a = uAlpha * vShow * (1.0 + vHeat * 0.5);
  vec3 c = mix(vec3(0.56, 0.74, 0.95), vec3(1.0, 0.8, 0.4), vHeat * 0.55);
  gl_FragColor = vec4(c * a, a * uSolid);
}`;

// One gold light per place with open bids.
const MARK_VERT = /* glsl */ `
uniform float uTime, uIntro, uSize, uHot;
attribute float aAmp, aIndex;
varying float vAmp;
varying float vHot;
void main() {
  vec4 mv = modelViewMatrix * vec4(position.x, position.y * uIntro, position.z, 1.0);
  gl_Position = projectionMatrix * mv;
  vHot = 1.0 - step(0.5, abs(aIndex - uHot));
  float beat = 1.0 + 0.12 * sin(uTime * 1.6 + aIndex * 1.7);
  gl_PointSize = uSize * (2.6 + 5.0 * aAmp + 3.0 * vHot) * beat * smoothstep(0.55, 1.0, uIntro) / -mv.z;
  vAmp = aAmp;
}`;

const MARK_FRAG = /* glsl */ `
uniform float uSolid;
varying float vAmp;
varying float vHot;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  float core = smoothstep(0.34, 0.14, d);
  float halo = exp(-d * d * 5.0) * (0.35 + 0.35 * vAmp + 0.3 * vHot) * smoothstep(1.0, 0.8, d);
  float a = clamp(core + halo, 0.0, 1.0);
  vec3 c = mix(vec3(1.0, 0.69, 0.05), vec3(1.0, 0.95, 0.8), core * (0.55 + 0.45 * vHot));
  gl_FragColor = vec4(c * a, a * uSolid);
}`;

// A thin beam of light standing on each of the busiest places. Always turned to face the camera.
const BEAM_VERT = /* glsl */ `
uniform float uTime, uIntro, uWidth, uHot;
attribute vec2 aCorner;   // side (-1 or 1), top (0 or 1)
attribute float aLen, aIndex;
varying vec2 vUv;
varying float vGlow;
void main() {
  float grow = smoothstep(0.6, 1.0, uIntro);
  vec3 base = vec3(position.x, position.y * uIntro, position.z);
  vec4 mv = modelViewMatrix * vec4(base + vec3(0.0, aCorner.y * aLen * grow, 0.0), 1.0);
  float hot = 1.0 - step(0.5, abs(aIndex - uHot));
  mv.x += aCorner.x * uWidth * (1.0 + hot * 0.6);
  gl_Position = projectionMatrix * mv;
  vUv = aCorner;
  vGlow = (0.72 + 0.12 * sin(uTime * 1.3 + aIndex * 2.1) + hot * 0.5) * grow;
}`;

const BEAM_FRAG = /* glsl */ `
uniform float uSolid;
varying vec2 vUv;
varying float vGlow;
void main() {
  float across = 1.0 - abs(vUv.x);
  float a = (pow(across, 3.0) * 0.9 + pow(across, 12.0) * 0.8) * pow(1.0 - vUv.y, 1.4) * vGlow;
  gl_FragColor = vec4(mix(vec3(1.0, 0.68, 0.05), vec3(1.0, 0.92, 0.7), pow(across, 10.0)) * a, a * uSolid);
}`;

// ---- geometry --------------------------------------------------------------------------------
// Fill the state outline with a honeycomb of dots, one row at a time.
function fillDots(rings, spacing) {
  const out = [];
  const rowH = spacing * 0.866;
  let row = 0;
  for (let y = -1.02; y <= 1.02; y += rowH, row++) {
    const xs = [];
    for (const r of rings) {
      for (let i = 0, n = r.length / 2; i < n; i++) {
        const j = (i + 1) % n;
        const x1 = r[2 * i], y1 = r[2 * i + 1], x2 = r[2 * j], y2 = r[2 * j + 1];
        if ((y1 > y) !== (y2 > y)) xs.push(x1 + ((y - y1) / (y2 - y1)) * (x2 - x1));
      }
    }
    xs.sort((a, b) => a - b);
    const off = row & 1 ? spacing / 2 : 0;
    for (let k = 0; k + 1 < xs.length; k += 2) {
      for (let x = Math.ceil((xs[k] - off) / spacing) * spacing + off; x <= xs[k + 1]; x += spacing) out.push(x, y);
    }
  }
  return out;
}

// Cut lines into short pieces so they can follow the hills.
function segments(lines, closed, maxLen) {
  const out = [];
  for (const l of lines) {
    const n = l.length / 2;
    for (let i = 0; i < (closed ? n : n - 1); i++) {
      const j = (i + 1) % n;
      const x1 = l[2 * i], y1 = l[2 * i + 1], x2 = l[2 * j], y2 = l[2 * j + 1];
      const steps = Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / maxLen));
      for (let s = 0; s < steps; s++) {
        const a = s / steps, b = (s + 1) / steps;
        out.push(x1 + (x2 - x1) * a, y1 + (y2 - y1) * a, x1 + (x2 - x1) * b, y1 + (y2 - y1) * b);
      }
    }
  }
  return out;
}

function geometry(xy, field, extra) {
  const n = xy.length / 2;
  const pos = new Float32Array(n * 3), h = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    pos[3 * i] = xy[2 * i];
    pos[3 * i + 2] = -xy[2 * i + 1];      // north is away from the camera
    h[i] = field(xy[2 * i], xy[2 * i + 1]);
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(pos, 3));
  g.setAttribute("aH", new BufferAttribute(h, 1));
  if (extra) extra(g, n);
  return g;
}

function blended(opts) {
  return new ShaderMaterial({
    transparent: true, depthTest: false, depthWrite: false,
    blending: CustomBlending, blendEquation: AddEquation, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor,
    ...opts,
  });
}

// ---- the scene -------------------------------------------------------------------------------
// host: the .hero element. opts.geo / opts.data: promises or objects. opts.force: run even on
// software rendering. opts.still: draw one settled frame and stop (used to make the still picture).
export async function mount(host, opts = {}) {
  const stage = host.querySelector(".hero-map");
  const pinBox = host.querySelector(".hero-pins");
  if (!stage) return null;
  const [geo, data] = await Promise.all([opts.geo, Promise.resolve(opts.data).catch(() => null)]);
  if (!geo || !geo.outline) return null;

  const canvas = document.createElement("canvas");
  canvas.className = "hero-canvas";
  let renderer;
  try {
    renderer = new WebGLRenderer({
      canvas, alpha: true, antialias: (window.devicePixelRatio || 1) < 2,
      powerPreference: "default", failIfMajorPerformanceCaveat: !opts.force,
    });
  } catch (e) {
    return null;                 // no WebGL, or only slow software WebGL: keep the still picture
  }
  renderer.setClearColor(0x000000, 0);

  // -- data: places with open bids become hills
  const k = 1 / geo.scale;
  const toUnit = (a) => Array.from(a, (v) => v * k);
  const rings = geo.outline.map(toUnit);
  const places = ((data && data.places) || []).filter((p) => p.c > 0).sort((a, b) => b.c - a.c)
    .map((p) => ({ name: p.n, slug: p.s, count: p.c, page: !!p.p, x: p.x * k, y: p.y * k }));
  const top = Math.max(8, places.length ? places[0].count : 0);
  for (const p of places) {
    p.amp = Math.log(1 + p.count) / Math.log(1 + top);
    p.sig2 = 2 * (0.024 + 0.038 * p.amp) ** 2;
  }
  const field = (x, y) => {
    let s = 0;
    for (const p of places) {
      const d2 = (x - p.x) ** 2 + (y - p.y) ** 2;
      if (d2 < p.sig2 * 5) s += p.amp * Math.exp(-d2 / p.sig2);
    }
    return (1.45 * s) / (1 + 0.45 * s);      // close hills add up, but level off instead of spiking
  };
  for (const p of places) p.h = field(p.x, p.y) * HEIGHT;

  // -- objects
  const uniforms = {
    uTime: { value: 0 }, uIntro: { value: 0 }, uHeight: { value: HEIGHT }, uSize: { value: 1 },
    uPointer: { value: new Vector3(0, 0, 0) }, uRipple: { value: new Vector3(0, 0, -1) },
    uSolid: { value: opts.still ? 1 : 0.7 }, uHot: { value: -1 }, uWidth: { value: 0.014 },
    uPulse: { value: Array.from({ length: PULSES }, (_, i) => {
      const p = places[i];
      return p ? [p.x, -p.y, i * 0.37, 0.35 + 0.65 * p.amp] : [0, 0, 0, 0];
    }).flat() },
  };
  const scene = new Scene();
  const map = new Group();
  scene.add(map);

  const dots = new Points(
    geometry(fillDots(rings, SPACING), field, (g, n) => {
      const seed = new Float32Array(n);
      for (let i = 0; i < n; i++) seed[i] = (Math.sin(i * 12.9898) * 43758.5453) % 1 + 1;
      g.setAttribute("aSeed", new BufferAttribute(seed, 1));
    }),
    blended({ uniforms, vertexShader: DOT_VERT, fragmentShader: DOT_FRAG }));
  const lineMat = (alpha) => blended({ uniforms: { ...uniforms, uAlpha: { value: alpha } }, vertexShader: LINE_VERT, fragmentShader: LINE_FRAG });
  const counties = new LineSegments(geometry(segments(geo.counties.map(toUnit), false, 0.03), field), lineMat(0.13));
  const outline = new LineSegments(geometry(segments(rings, true, 0.02), field), lineMat(0.62));
  map.add(counties, dots, outline);

  if (places.length) {
    const n = places.length;
    const pos = new Float32Array(n * 3), amp = new Float32Array(n), idx = new Float32Array(n);
    places.forEach((p, i) => { pos.set([p.x, p.h + 0.012, -p.y], i * 3); amp[i] = p.amp; idx[i] = i; });
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(pos, 3));
    g.setAttribute("aAmp", new BufferAttribute(amp, 1));
    g.setAttribute("aIndex", new BufferAttribute(idx, 1));
    map.add(new Points(g, blended({ uniforms, vertexShader: MARK_VERT, fragmentShader: MARK_FRAG })));

    const beams = places.slice(0, 14).filter((p) => p.count >= 2);
    const bp = [], bc = [], bl = [], bi = [], tri = [];
    beams.forEach((p, i) => {
      const len = 0.06 + 0.16 * p.amp;
      for (const [sx, ty] of [[-1, 0], [1, 0], [1, 1], [-1, 1]]) {
        bp.push(p.x, p.h, -p.y); bc.push(sx, ty); bl.push(len); bi.push(places.indexOf(p));
      }
      tri.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3);
    });
    const bg = new BufferGeometry();
    bg.setAttribute("position", new BufferAttribute(new Float32Array(bp), 3));
    bg.setAttribute("aCorner", new BufferAttribute(new Float32Array(bc), 2));
    bg.setAttribute("aLen", new BufferAttribute(new Float32Array(bl), 1));
    bg.setAttribute("aIndex", new BufferAttribute(new Float32Array(bi), 1));
    bg.setIndex(tri);
    const beamMesh = new Mesh(bg, blended({ uniforms, vertexShader: BEAM_VERT, fragmentShader: BEAM_FRAG }));
    beamMesh.frustumCulled = false;
    map.add(beamMesh);
  }
  for (const o of map.children) o.frustumCulled = false;   // the shaders move things; never cull

  // -- camera: sized so the map takes about half of a wide hero, sitting right of the headline
  const camera = new PerspectiveCamera(FOV, 1, 0.1, 50);
  const view = { w: 0, h: 0, dpr: 1 };
  const tanHalf = Math.tan((FOV * Math.PI) / 360);
  function resize() {
    const w = stage.clientWidth, h = stage.clientHeight;
    if (!w || !h) return;
    view.w = w; view.h = h;
    view.dpr = Math.min(window.devicePixelRatio || 1, view.cap || 2, w * h > 1.4e6 ? 1.5 : 2);
    renderer.setPixelRatio(view.dpr);
    renderer.setSize(w, h, false);
    const wide = w >= 900 && !opts.still;
    const mapPx = wide ? Math.min(w * 0.45, h * 0.94) : Math.min(w * 0.9, h * 1.0);
    const dist = h / (tanHalf * mapPx);
    camera.aspect = w / h;
    camera.position.set(0, Math.sin(PITCH) * dist, Math.cos(PITCH) * dist);
    camera.lookAt(0, 0.04, 0);
    if (wide) camera.setViewOffset(w, h, -Math.min(w * 0.24, w / 2 - mapPx * 0.6), -h * 0.03, w, h);
    else camera.clearViewOffset();
    camera.updateProjectionMatrix();
    uniforms.uSize.value = (SPACING * 0.4 * h * view.dpr) / (2 * tanHalf);
    layoutPins();
  }

  // -- labels: real links over the map, so they work with the keyboard and without the mouse
  const pins = [];
  const tip = document.createElement("a");
  const label = (el, p) => {
    el.innerHTML = "";
    const name = document.createElement("span");
    name.textContent = p.name;
    const num = document.createElement("b");
    num.textContent = p.count;
    const more = document.createElement("i");
    more.textContent = p.count === 1 ? " open bid" : " open bids";
    el.append(name, num, more);
    if (p.page) el.href = "/texas/" + p.slug + "/"; else el.removeAttribute("href");
    el.setAttribute("aria-label", `${p.name}: ${p.count}${more.textContent}`);
  };
  const v3 = new Vector3();
  function screen(p, yUp) {
    v3.set(p.x, yUp, -p.y).applyMatrix4(map.matrixWorld).project(camera);
    return [(v3.x * 0.5 + 0.5) * view.w, (0.5 - v3.y * 0.5) * view.h];
  }
  function layoutPins() {
    if (!pinBox || opts.still) return;
    pinBox.innerHTML = "";
    pins.length = 0;
    map.rotation.set(0, 0, 0);
    map.updateMatrixWorld(true);
    camera.updateMatrixWorld(true);
    const copy = host.querySelector(".hero-copy");
    const clear = copy ? copy.getBoundingClientRect().right - stage.getBoundingClientRect().left + 12 : view.w * 0.4;
    const taken = [];
    for (const p of places) {
      if (pins.length >= MAX_PINS || p.count < 2) break;
      const [x, y] = screen(p, p.h + 0.03);
      const w = 28 + p.name.length * 6.9 + String(p.count).length * 8.5, h = 25;
      const box = [x - w / 2 - 3, y - h - 16, x + w / 2 + 3, y - 14];
      if (box[0] < clear || box[2] > view.w - 8 || box[1] < 12) continue;
      if (taken.some((t) => box[0] < t[2] && box[2] > t[0] && box[1] < t[3] && box[3] > t[1])) continue;
      taken.push(box);
      const el = document.createElement("a");
      el.className = "pin";
      label(el, p);
      el.addEventListener("pointerenter", () => { hot = places.indexOf(p); });
      el.addEventListener("pointerleave", () => { hot = -1; });
      el.addEventListener("focus", () => { hot = places.indexOf(p); });
      el.addEventListener("blur", () => { hot = -1; });
      pinBox.append(el);
      pins.push({ el, p });
    }
    tip.className = "pin pin-tip";
    tip.hidden = true;
    tip.tabIndex = -1;
    pinBox.append(tip);
  }

  // -- pointer: tilt the map, lift the dots under the cursor, name the nearest place
  const pointer = { x: 0, y: 0, inside: false, px: -1, py: -1 };
  const ray = new Raycaster(), ground = new Plane(new Vector3(0, 1, 0), 0), hit = new Vector3(), ndc = new Vector2();
  let hot = -1, tipFor = -1, strength = 0, rippleAt = -1;
  function groundPoint(px, py) {
    ndc.set((px / view.w) * 2 - 1, 1 - (py / view.h) * 2);
    ray.setFromCamera(ndc, camera);
    if (!ray.ray.intersectPlane(ground, hit)) return null;
    return map.worldToLocal(hit);
  }
  function onMove(e) {
    const r = stage.getBoundingClientRect();
    pointer.px = e.clientX - r.left; pointer.py = e.clientY - r.top;
    pointer.x = (pointer.px / r.width) * 2 - 1; pointer.y = (pointer.py / r.height) * 2 - 1;
    pointer.inside = true;
    wake();
  }
  function onLeave() { pointer.inside = false; pointer.x = pointer.y = 0; if (!pinHover()) hot = -1; }
  const pinHover = () => pinBox && pinBox.matches(":hover");
  function onClick(e) {
    if (e.target.closest("a,button,input,label,summary")) return;
    const r = stage.getBoundingClientRect();
    const g = groundPoint(e.clientX - r.left, e.clientY - r.top);
    if (g && Math.abs(g.x) < 1.3 && Math.abs(g.z) < 1.3) { uniforms.uRipple.value.set(g.x, g.z, 0); rippleAt = time; wake(); }
  }
  if (!opts.still) {
    host.addEventListener("pointermove", onMove, { passive: true });
    host.addEventListener("pointerleave", onLeave, { passive: true });
    host.addEventListener("click", onClick);
  }

  // -- loop
  let time = opts.still ? 11.2 : 0, last = 0, raf = 0, visible = true, onScreen = true, started = 0;
  let slow = 0, frames = 0, sleepy = false, lastActive = 0, lost = false, drawn = 0;
  const yaw = { v: opts.still ? -0.1 : -0.34, t: 0 }, pitch = { v: 0, t: 0 };

  function frame(now) {
    raf = 0;
    if (lost) return;
    // nobody touching the map: the slow drift looks the same at half the frame rate
    if (!opts.still && started && now - started > 2600 && !pointer.inside && rippleAt < 0 && now - drawn < 30) {
      raf = requestAnimationFrame(frame);
      return;
    }
    drawn = now;
    const dt = Math.min(0.05, last ? (now - last) / 1000 : 0.016);
    last = now;
    time += dt;
    if (!started) started = now;
    const intro = opts.still ? 1 : Math.min(1, (now - started) / 2200);
    uniforms.uIntro.value = 1 - (1 - intro) ** 3;
    uniforms.uTime.value = time;

    // tilt eases toward the pointer, with a slow sway when nobody is touching it
    yaw.t = Math.sin(time * 0.17) * 0.07 + pointer.x * 0.2;
    pitch.t = pointer.y * 0.07;
    const ease = 1 - Math.exp(-dt * 3.2);
    if (!opts.still) { yaw.v += (yaw.t - yaw.v) * ease; pitch.v += (pitch.t - pitch.v) * ease; }
    map.rotation.set(pitch.v, yaw.v, 0);
    map.updateMatrixWorld(true);

    let near = -1;
    if (pointer.inside && !opts.still) {
      const g = groundPoint(pointer.px, pointer.py);
      const on = g && Math.abs(g.x) < 1.2 && Math.abs(g.z) < 1.2;
      if (on) uniforms.uPointer.value.set(g.x, g.z, strength);
      strength += ((on ? 1 : 0) - strength) * ease * 1.6;
      // nearest place to the cursor, measured on screen
      let best = 30 * 30;
      for (let i = 0; i < places.length && on; i++) {
        const [x, y] = screen(places[i], places[i].h + 0.02);
        const d = (x - pointer.px) ** 2 + (y - pointer.py) ** 2;
        if (d < best) { best = d; near = i; }
      }
    } else strength += (0 - strength) * ease * 1.6;
    uniforms.uPointer.value.z = strength;
    if (rippleAt >= 0) {
      uniforms.uRipple.value.z = time - rippleAt;
      if (time - rippleAt > 2.4) { rippleAt = -1; uniforms.uRipple.value.z = -1; }
    }

    const hover = pinHover();
    const active = hover ? hot : near >= 0 ? near : hot;    // a label under the mouse wins, then the nearest light, then keyboard focus
    uniforms.uHot.value = active;
    for (const q of pins) {
      const [x, y] = screen(q.p, (q.p.h + 0.03) * uniforms.uIntro.value);
      q.el.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) translate(-50%,-100%) translateY(-16px)`;
      q.el.style.opacity = intro < 0.75 ? 0 : 1;
      q.el.classList.toggle("on", places.indexOf(q.p) === active);
    }
    // the floating label for places that have no fixed one
    const loose = !hover && near >= 0 && !pins.some((q) => places.indexOf(q.p) === near) ? near : -1;
    if (loose !== tipFor) {
      tipFor = loose;
      tip.hidden = loose < 0;
      if (loose >= 0) label(tip, places[loose]);
    }
    if (loose >= 0) {
      const p = places[loose];
      const [x, y] = screen(p, p.h + 0.03);
      tip.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) translate(-50%,-100%) translateY(-16px)`;
    }
    host.classList.toggle("hero-point", near >= 0 && places[near].page && !hover);

    renderer.render(scene, camera);
    if (opts.still) return;

    // Slow machine? Drop the resolution once, then stop animating if that is not enough.
    if (intro === 1 && frames < 240) {
      frames++;
      if (dt > 0.04) slow++;
      if (frames === 120 && slow > 50) { view.cap = 1; slow = 0; resize(); }
      if (frames === 240 && slow > 50) sleepy = true;
    }
    if (pointer.inside || rippleAt >= 0) lastActive = now;
    if (sleepy && now - lastActive > 1200) return;   // wakes again on pointer move or click
    if (visible && onScreen) raf = requestAnimationFrame(frame);
  }
  function wake() { if (!raf && visible && onScreen && !lost) { last = 0; raf = requestAnimationFrame(frame); } }

  // -- life cycle: only draw while the hero is on screen and the tab is in front
  stage.prepend(canvas);
  resize();
  const ro = new ResizeObserver(() => { resize(); wake(); });
  ro.observe(stage);
  const io = new IntersectionObserver((es) => { onScreen = es[0].isIntersecting; wake(); }, { threshold: 0.02 });
  io.observe(stage);
  document.addEventListener("visibilitychange", () => { visible = !document.hidden; wake(); });
  canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); lost = true; host.classList.remove("hero-live"); });
  host.addEventListener("click", (e) => {       // click a light that has no fixed label
    if (tipFor >= 0 && places[tipFor].page && !e.target.closest("a,button,input,label,summary")) {
      location.href = "/texas/" + places[tipFor].slug + "/";
    }
  });

  if (opts.still) {
    frame(0);
    return { canvas, capture: () => { frame(0); return canvas.toDataURL("image/png"); } };
  }
  raf = requestAnimationFrame((t) => { frame(t); host.classList.add("hero-live"); });
  return { canvas, places };
}
