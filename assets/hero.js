// The Turas map: a 3D map of Texas drawn with dots, used on the home page and in the subscriber portal.
// Hills and gold lights show where government bids are open. On the home page the numbers come from
// /texas/_hero.json, which tools/build_seo.py rewrites every morning; the portal counts the
// subscriber's own matching bids. The map shape comes from /assets/texas-geo.json (built once by
// tools/build_hero_geo.py in the private repo).
//
// This file is only loaded where the page decides the device can run it (see the small script at
// the end of index.html, and mapPanel() in app/app.js). Everyone else gets a still picture or a list.
import {
  WebGLRenderer, Scene, PerspectiveCamera, Group, Points, LineSegments, Mesh,
  BufferGeometry, BufferAttribute, ShaderMaterial, Vector3, Vector2, Plane, Raycaster,
  CustomBlending, AddEquation, OneFactor, OneMinusSrcAlphaFactor,
} from "./vendor/three-0.187.0/three.module.js";

const FOV = 30;                 // camera field of view, degrees
const PITCH = 0.8;             // how far the camera looks down on the map, radians
const HEIGHT = 0.23;            // height of the tallest hill, in map units (the state is 2 wide)
const SPACING = 0.0185;         // distance between dots
const MAX_PINS = 10;            // city labels to try to show (fewer fit when they would overlap)
// The map swings slowly from side to side. 180 degrees faces it head-on with north at the top.
const SWING_FROM = 100;         // degrees
const SWING_TO = 260;           // degrees
const SWING_SECONDS = 46;       // one full swing, there and back
const BESIDE_GAP = 12;          // pixels between text and the map when opts.beside is used
const BESIDE_EDGE = 32;         // pixels kept clear at the right edge when the map slides over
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
uniform float uTime, uIntro, uSize, uHot, uSel;
attribute float aAmp, aIndex;
varying float vAmp;
varying float vHot;
void main() {
  vec4 mv = modelViewMatrix * vec4(position.x, position.y * uIntro, position.z, 1.0);
  gl_Position = projectionMatrix * mv;
  vHot = max(1.0 - step(0.5, abs(aIndex - uHot)), 1.0 - step(0.5, abs(aIndex - uSel)));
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
uniform float uTime, uIntro, uWidth, uHot, uSel;
attribute vec2 aCorner;   // side (-1 or 1), top (0 or 1)
attribute float aLen, aIndex;
varying vec2 vUv;
varying float vGlow;
void main() {
  float grow = smoothstep(0.6, 1.0, uIntro);
  vec3 base = vec3(position.x, position.y * uIntro, position.z);
  vec4 mv = modelViewMatrix * vec4(base + vec3(0.0, aCorner.y * aLen * grow, 0.0), 1.0);
  float hot = max(1.0 - step(0.5, abs(aIndex - uHot)), 1.0 - step(0.5, abs(aIndex - uSel)));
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

// Flat geometry for a list of x,y points. Its heights (aH) are filled in when the bid counts arrive.
function geometry(xy, extra) {
  const n = xy.length / 2;
  const pos = new Float32Array(n * 3), h = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    pos[3 * i] = xy[2 * i];
    pos[3 * i + 2] = -xy[2 * i + 1];      // north is away from the camera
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
// host: the element that holds .hero-map (the canvas goes in there) and .hero-pins (the labels).
//   opts.geo, opts.data   promises or objects: texas-geo.json, and { places: [{ n, s, c, x, y, p }] }
//   opts.layout           "center" puts the map in the middle of the host; "side" (the default) sets it
//                         right of the headline on wide screens
//   opts.href(place)      link for a place's label. Default: its /texas/ page, if it has one
//   opts.onPick(place)    called when a place is clicked, instead of following a link
//   opts.pad              { top, bottom, side } pixels to keep clear inside the host
//   opts.beside()         with layout "center": returns the right edge (page pixels) of text the map
//                         should slide out from under, or null to stay in the middle. The map moves
//                         right only as far as its whole swing still fits. site.css does the same sum
//                         for the still picture (--map-x), so keep the two in step.
//   opts.pins             how many labels to try to show
//   opts.calm             no swinging or pulsing (for people who have asked for less motion)
//   opts.force            run even on software rendering
//   opts.still            draw one settled frame and stop (used to make the still picture)
// Returns { canvas, update(data), select(slug), destroy() }.
export async function mount(host, opts = {}) {
  const stage = host.querySelector(".hero-map");
  const pinBox = host.querySelector(".hero-pins");
  if (!stage) return null;
  const [geo, firstData] = await Promise.all([opts.geo, Promise.resolve(opts.data).catch(() => null)]);
  if (!geo || !geo.outline) return null;
  const layout = opts.layout || "side";
  const calm = !!opts.calm;
  const hrefOf = opts.href || ((p) => (p.p ? "/texas/" + p.s + "/" : null));
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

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

  // -- the fixed parts: dots, county lines and the outline
  const k = 1 / geo.scale;
  const toUnit = (a) => Array.from(a, (v) => v * k);
  const rings = geo.outline.map(toUnit);
  let reach = 0;                 // how far the state reaches from the point it turns on
  for (const r of rings) for (let i = 0; i < r.length; i += 2) reach = Math.max(reach, Math.hypot(r[i], r[i + 1]));

  const uniforms = {
    uTime: { value: 0 }, uIntro: { value: 0 }, uHeight: { value: HEIGHT }, uSize: { value: 1 },
    uPointer: { value: new Vector3(0, 0, 0) }, uRipple: { value: new Vector3(0, 0, -1) },
    uSolid: { value: opts.still ? 1 : 0.7 }, uHot: { value: -1 }, uSel: { value: -1 }, uWidth: { value: 0.014 },
    uPulse: { value: new Array(PULSES * 4).fill(0) },
  };
  const scene = new Scene();
  const map = new Group();
  scene.add(map);

  const dotXY = fillDots(rings, SPACING);
  const countyXY = segments(geo.counties.map(toUnit), false, 0.03);
  const outlineXY = segments(rings, true, 0.02);
  const dots = new Points(
    geometry(dotXY, (g, n) => {
      const seed = new Float32Array(n);
      for (let i = 0; i < n; i++) seed[i] = (Math.sin(i * 12.9898) * 43758.5453) % 1 + 1;
      g.setAttribute("aSeed", new BufferAttribute(seed, 1));
    }),
    blended({ uniforms, vertexShader: DOT_VERT, fragmentShader: DOT_FRAG }));
  const lineMat = (alpha) => blended({ uniforms: { ...uniforms, uAlpha: { value: alpha } }, vertexShader: LINE_VERT, fragmentShader: LINE_FRAG });
  const counties = new LineSegments(geometry(countyXY), lineMat(0.15));
  const outline = new LineSegments(geometry(outlineXY), lineMat(0.74));
  map.add(counties, dots, outline);
  const relief = [[dots, dotXY], [counties, countyXY], [outline, outlineXY]];
  const markMat = blended({ uniforms, vertexShader: MARK_VERT, fragmentShader: MARK_FRAG });
  const beamMat = blended({ uniforms, vertexShader: BEAM_VERT, fragmentShader: BEAM_FRAG });
  for (const o of map.children) o.frustumCulled = false;   // the shaders move things; never cull

  // -- the bid counts: places with open bids become hills, lights, beams and labels
  let places = [], marks = null, beams = null;
  let hot = -1, sel = -1, tipFor = -1, near = -1;
  function setData(data) {
    const keep = sel >= 0 && places[sel] ? places[sel].slug : null;
    places = ((data && data.places) || []).filter((p) => p.c > 0)
      .sort((a, b) => b.c - a.c || (a.s < b.s ? -1 : 1))
      .map((p) => ({ name: p.n, slug: p.s, count: p.c, x: p.x * k, y: p.y * k, raw: p }));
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
    for (const [obj, xy] of relief) {
      const a = obj.geometry.getAttribute("aH");
      for (let i = 0; i < a.count; i++) a.array[i] = field(xy[2 * i], xy[2 * i + 1]);
      a.needsUpdate = true;
    }
    for (let i = 0; i < PULSES; i++) {
      const p = places[i];
      uniforms.uPulse.value.splice(i * 4, 4, ...(p ? [p.x, -p.y, i * 0.37, 0.35 + 0.65 * p.amp] : [0, 0, 0, 0]));
    }
    for (const old of [marks, beams]) if (old) { map.remove(old); old.geometry.dispose(); }
    marks = beams = null;
    if (places.length) {
      const n = places.length;
      const pos = new Float32Array(n * 3), amp = new Float32Array(n), idx = new Float32Array(n);
      places.forEach((p, i) => { pos.set([p.x, p.h + 0.012, -p.y], i * 3); amp[i] = p.amp; idx[i] = i; });
      const g = new BufferGeometry();
      g.setAttribute("position", new BufferAttribute(pos, 3));
      g.setAttribute("aAmp", new BufferAttribute(amp, 1));
      g.setAttribute("aIndex", new BufferAttribute(idx, 1));
      marks = new Points(g, markMat);

      const lit = places.slice(0, 16).filter((p) => p.count >= 2);
      const bp = [], bc = [], bl = [], bi = [], tri = [];
      lit.forEach((p, i) => {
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
      beams = new Mesh(bg, beamMat);
      marks.frustumCulled = beams.frustumCulled = false;
      map.add(marks, beams);
    }
    hot = near = tipFor = -1;
    sel = keep ? places.findIndex((p) => p.slug === keep) : -1;
    uniforms.uSel.value = sel;
    buildPins();
  }

  // -- camera: sized so the whole swing of the map stays inside the host
  const camera = new PerspectiveCamera(FOV, 1, 0.1, 50);
  const view = { w: 0, h: 0, dpr: 1, turn: 0.003, clear: [] };
  const tanHalf = Math.tan((FOV * Math.PI) / 360);
  const probe = new Vector3();
  function aim(mapPx, cx, cy) {          // mapPx: width of the state on screen; cx, cy: where its middle sits
    const dist = view.h / (tanHalf * mapPx);
    camera.aspect = view.w / view.h;
    camera.position.set(0, Math.sin(PITCH) * dist, Math.cos(PITCH) * dist);
    camera.lookAt(0, 0.04, 0);
    camera.setViewOffset(view.w, view.h, view.w / 2 - cx, view.h / 2 - cy, view.w, view.h);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
  }
  // The box on screen that the turning map can reach: the ground it sweeps, plus the hills and beams.
  function swept() {
    const b = [1e9, 1e9, -1e9, -1e9];
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      for (const [r, up] of [[reach * 0.97, 0], [reach * 0.62, HEIGHT + 0.2]]) {
        probe.set(Math.cos(a) * r, up, Math.sin(a) * r).project(camera);
        const x = (probe.x * 0.5 + 0.5) * view.w, y = (0.5 - probe.y * 0.5) * view.h;
        b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y);
      }
    }
    return b;
  }
  function resize() {
    const w = stage.clientWidth, h = stage.clientHeight;
    if (!w || !h) return;
    const narrowed = view.w && (view.w < 620) !== (w < 620);
    view.w = w; view.h = h;
    view.dpr = Math.min(window.devicePixelRatio || 1, view.cap || 2, w * h > 1.4e6 ? 1.5 : 2);
    renderer.setPixelRatio(view.dpr);
    renderer.setSize(w, h, false);
    let mapPx = Math.min(w * 0.9, h);
    if (opts.still) aim(mapPx, w / 2, h / 2);
    else {
      const pad = { top: 46, bottom: 26, side: 8, ...opts.pad };
      const side = layout === "side" && w >= 900;
      mapPx = side ? Math.min(w * 0.58, h * 1.4) : Math.min(w * 1.2, h * 1.4);
      for (let i = 0; i < 3; i++) {        // shrink until the swing fits
        aim(mapPx, w / 2, h / 2);
        const b = swept();
        const f = Math.min((h - pad.top - pad.bottom) / (b[3] - b[1]), side ? 9 : (w - 2 * pad.side) / (b[2] - b[0]));
        if (f >= 1) break;
        mapPx *= f;
      }
      aim(mapPx, w / 2, h / 2);
      const b = swept();
      let cx = side ? w * 0.7 : w / 2;
      const edge = !side && opts.beside ? opts.beside() : null;
      if (edge != null) {                  // slide right, out from under the words, as far as the swing still fits
        cx += clamp(edge - stage.getBoundingClientRect().left + BESIDE_GAP - b[0], 0, Math.max(0, w - BESIDE_EDGE - b[2]));
      }
      aim(mapPx, cx, h / 2 + pad.top + (h - pad.top - pad.bottom) / 2 - (b[1] + b[3]) / 2);
    }
    view.turn = 2 / mapPx;               // dragging across half the map turns it about a radian
    uniforms.uSize.value = (SPACING * 0.44 * h * view.dpr) / (2 * tanHalf);
    keepClear();
    if (narrowed) buildPins();
  }
  // Text and buttons that sit over the map (.hero-copy, .map-keep): labels stay out of their way.
  function keepClear() {
    view.clear = [];
    if (opts.still) return;
    const s = stage.getBoundingClientRect();
    for (const el of host.querySelectorAll(".hero-copy, .map-keep")) {
      const c = el.getBoundingClientRect();
      if (c.width && c.height) view.clear.push([c.left - s.left - 10, c.top - s.top - 10, c.right - s.left + 10, c.bottom - s.top + 10]);
    }
  }

  // -- labels: real links over the map, so they work with the keyboard and without the mouse
  const pins = [];
  const tip = document.createElement("a");
  let dragEnd = -1e9;
  function label(el, p) {
    el.innerHTML = "";
    const name = document.createElement("span");
    name.textContent = p.name;
    const num = document.createElement("b");
    num.textContent = p.count;
    const more = document.createElement("i");
    more.textContent = p.count === 1 ? " open bid" : " open bids";
    el.append(name, num, more);
    const href = opts.onPick ? "#" : hrefOf(p.raw);
    if (href) el.href = href; else el.removeAttribute("href");
    el.setAttribute("aria-label", `${p.name}: ${p.count}${more.textContent}`);
  }
  function pick(i, e) {
    const p = places[i];
    if (!p) return;
    if (opts.onPick) { if (e) e.preventDefault(); opts.onPick(p.raw); return; }
    const href = hrefOf(p.raw);
    if (href && !e) location.href = href;         // labels are links and follow themselves
  }
  function buildPins() {
    if (!pinBox || opts.still) return;
    pinBox.innerHTML = "";
    pins.length = 0;
    const want = opts.pins || (view.w && view.w < 620 ? 5 : MAX_PINS);
    for (let i = 0; i < places.length && pins.length < want; i++) {
      const p = places[i];
      if (p.count < 2 && pins.length >= 3) break;
      const el = document.createElement("a");
      el.className = "pin off";
      label(el, p);
      el.addEventListener("pointerenter", () => { hot = i; wake(); });
      el.addEventListener("pointerleave", () => { if (hot === i) hot = -1; });
      el.addEventListener("focus", () => { hot = i; wake(); });
      el.addEventListener("blur", () => { if (hot === i) hot = -1; });
      el.addEventListener("click", (e) => {
        if (performance.now() - dragEnd < 350) return e.preventDefault();
        if (opts.onPick) { pick(i, e); if (e.detail) el.blur(); }     // a mouse click should not leave the map waiting on this label
      });
      pinBox.append(el);
      pins.push({ el, p, i, w: 0, shown: false });
    }
    for (const q of pins) q.w = q.el.offsetWidth || 30 + q.p.name.length * 7 + String(q.p.count).length * 9;
    tip.className = "pin pin-tip";
    tip.hidden = true;
    tip.tabIndex = -1;
    pinBox.append(tip);
  }
  const v3 = new Vector3();
  function screen(p, yUp) {
    v3.set(p.x, yUp, -p.y).applyMatrix4(map.matrixWorld).project(camera);
    return [(v3.x * 0.5 + 0.5) * view.w, (0.5 - v3.y * 0.5) * view.h];
  }
  // Labels move with the map, so each frame the busiest places get first call on the space.
  // A label gives way when it would cover another one, the headline, or run off the edge.
  const taken = [];
  function layPin(q, active, show) {
    const [x, y] = screen(q.p, (q.p.h + 0.03) * uniforms.uIntro.value);
    const on = q.i === active;
    const w = q.w + (on ? 68 : 0), g = q.shown ? 0 : 6;      // a little stickiness, so labels do not flicker
    const x0 = x - w / 2 - 3, y0 = y - 41, x1 = x + w / 2 + 3, y1 = y - 14;
    const hits = (t) => x0 - g < t[2] && x1 + g > t[0] && y0 - g < t[3] && y1 + g > t[1];
    const inside = x0 - g >= 4 && x1 + g <= view.w - 4 && y0 - g >= 4 && y1 <= view.h - 4 && !view.clear.some(hits);
    const ok = show && (on || inside) && !taken.some(hits);
    if (ok) taken.push([x0, y0, x1, y1]);
    q.shown = ok;
    q.el.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) translate(-50%,-100%) translateY(-16px)`;
    q.el.classList.toggle("off", !ok);
    q.el.classList.toggle("on", on);
    q.el.classList.toggle("sel", q.i === sel);
  }
  function layPins(active, show) {
    taken.length = 0;
    for (const q of pins) if (q.i === active || q.i === sel) layPin(q, active, show);
    for (const q of pins) if (q.i !== active && q.i !== sel) layPin(q, active, show);
  }

  // -- pointer: lift the dots under the cursor, name the nearest place, drag to turn the map
  const pointer = { x: 0, y: 0, inside: false, px: -1, py: -1 };
  const ray = new Raycaster(), ground = new Plane(new Vector3(0, 1, 0), 0), hit = new Vector3(), ndc = new Vector2();
  let strength = 0, rippleAt = -1, drag = null, heldUntil = 0;
  function groundPoint(px, py) {
    ndc.set((px / view.w) * 2 - 1, 1 - (py / view.h) * 2);
    ray.setFromCamera(ndc, camera);
    if (!ray.ray.intersectPlane(ground, hit)) return null;
    return map.worldToLocal(hit);
  }
  function nearest(px, py) {             // the place whose light is closest to a point on screen, within reach
    let best = 30 * 30, at = -1;
    for (let i = 0; i < places.length; i++) {
      const [x, y] = screen(places[i], places[i].h + 0.02);
      const d = (x - px) ** 2 + (y - py) ** 2;
      if (d < best) { best = d; at = i; }
    }
    return at;
  }
  const pickable = (i) => i >= 0 && !!(opts.onPick || hrefOf(places[i].raw));
  const pinHover = () => !!pinBox && (pinBox.matches(":hover") || pinBox.contains(document.activeElement));
  const SKIP = "a,button,input,label,summary,select,textarea,.hero-copy,.map-keep";

  // -- the swing: a slow turn from side to side that waits while you aim at something
  const half = ((SWING_TO - SWING_FROM) / 2) * (Math.PI / 180);
  const mid = ((SWING_TO + SWING_FROM) / 2 - 180) * (Math.PI / 180);
  const rate = (2 * Math.PI) / SWING_SECONDS;
  let phase = calm ? 0 : Math.asin(-0.2), speed = calm ? 0 : rate;
  let turn = opts.still ? -0.1 : mid + half * Math.sin(phase);     // where the swing or a drag has the map
  const lean = { x: 0, y: 0 };                                        // a small tilt toward the pointer

  function onMove(e) {
    const r = stage.getBoundingClientRect();
    pointer.px = e.clientX - r.left; pointer.py = e.clientY - r.top;
    pointer.x = (pointer.px / r.width) * 2 - 1; pointer.y = (pointer.py / r.height) * 2 - 1;
    pointer.inside = true;
    if (drag && e.pointerId === drag.id) {
      const dx = e.clientX - drag.x;
      if (!drag.moved && Math.abs(dx) > 4) {
        drag.moved = true;
        host.classList.add("hero-drag");
        try { host.setPointerCapture(e.pointerId); } catch (err) { /* fine without it */ }
      }
      if (drag.moved) {
        const next = clamp(drag.turn + dx * view.turn, mid - half, mid + half);
        if (next !== turn) drag.dir = next > turn ? 1 : -1;
        turn = next;
      }
    }
    wake();
  }
  function onLeave() { pointer.inside = false; pointer.x = pointer.y = 0; near = -1; }
  function onDown(e) {
    if (e.pointerType === "touch" || e.button !== 0 || e.target.closest(SKIP)) return;
    drag = { id: e.pointerId, x: e.clientX, turn, moved: false, dir: Math.cos(phase) >= 0 ? 1 : -1 };
  }
  function onUp(e) {
    if (!drag || e.pointerId !== drag.id) return;
    if (drag.moved) {                    // carry on swinging from here, the way it was last pushed
      const s = clamp((turn - mid) / half, -1, 1);
      phase = drag.dir >= 0 ? Math.asin(s) : Math.PI - Math.asin(s);
      speed = 0;
      heldUntil = performance.now() + 900;
      dragEnd = performance.now();
      host.classList.remove("hero-drag");
    }
    drag = null;
    wake();
  }
  function onClick(e) {
    if (performance.now() - dragEnd < 350) return;
    if (e.target.closest(SKIP)) return;
    const r = stage.getBoundingClientRect();
    const px = e.clientX - r.left, py = e.clientY - r.top;
    const i = nearest(px, py);
    if (pickable(i)) return pick(i);
    const g = groundPoint(px, py);
    if (g && Math.abs(g.x) < 1.3 && Math.abs(g.z) < 1.3) { uniforms.uRipple.value.set(g.x, g.z, 0); rippleAt = time; wake(); }
  }
  const listen = [];
  const on = (target, type, fn, o) => { target.addEventListener(type, fn, o); listen.push([target, type, fn, o]); };
  if (!opts.still) {
    on(host, "pointermove", onMove, { passive: true });
    on(host, "pointerleave", onLeave, { passive: true });
    on(host, "pointerdown", onDown, { passive: true });
    on(window, "pointerup", onUp, { passive: true });
    on(window, "pointercancel", onUp, { passive: true });
    on(host, "click", onClick);
  }

  // -- loop
  let time = opts.still || calm ? 11.2 : 0, last = 0, raf = 0, visible = true, onScreen = true, started = 0;
  let slow = 0, frames = 0, sleepy = calm, lastActive = 0, lost = false, dead = false;

  function frame(now) {
    raf = 0;
    if (lost || dead) return;
    const dt = Math.min(0.05, last ? (now - last) / 1000 : 0.016);
    last = now;
    if (!calm) time += dt;
    if (!started) started = now;
    const intro = opts.still || calm ? 1 : Math.min(1, (now - started) / 2200);
    uniforms.uIntro.value = 1 - (1 - intro) ** 3;
    uniforms.uTime.value = time;

    const ease = 1 - Math.exp(-dt * 3.2);
    const hovering = pinHover();
    if (!opts.still) {
      if (!drag || !drag.moved) {
        const wait = calm || drag || hovering || pickable(near) || now < heldUntil;
        speed += ((wait ? 0 : rate) - speed) * (1 - Math.exp(-dt * 5));
        phase += speed * dt;
        turn = mid + half * Math.sin(phase);
      }
      lean.x += ((pointer.inside && !drag ? pointer.x * 0.05 : 0) - lean.x) * ease;
      lean.y += ((pointer.inside ? pointer.y * 0.06 : 0) - lean.y) * ease;
    }
    map.rotation.set(lean.y, clamp(turn + lean.x, mid - half, mid + half), 0);
    map.updateMatrixWorld(true);

    near = -1;
    let over = false;
    if (pointer.inside && !opts.still && !(drag && drag.moved)) {
      const g = groundPoint(pointer.px, pointer.py);
      over = !!g && Math.abs(g.x) < 1.2 && Math.abs(g.z) < 1.2;
      if (over) { uniforms.uPointer.value.set(g.x, g.z, strength); near = nearest(pointer.px, pointer.py); }
    }
    strength += ((over ? 1 : 0) - strength) * ease * 1.6;
    uniforms.uPointer.value.z = strength;
    if (rippleAt >= 0) {
      uniforms.uRipple.value.z = time - rippleAt;
      if (time - rippleAt > 2.4) { rippleAt = -1; uniforms.uRipple.value.z = -1; }
    }

    const active = hovering && hot >= 0 ? hot : near >= 0 ? near : hot;    // a label under the mouse wins, then the nearest light, then keyboard focus
    uniforms.uHot.value = active;
    layPins(active, intro >= 0.75);
    // the floating label for places that have no fixed one on show
    const loose = !hovering && near >= 0 && !pins.some((q) => q.i === near && q.shown) ? near : -1;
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
    host.classList.toggle("hero-point", pickable(near) && !hovering);
    host.classList.toggle("hero-grab", over && !pickable(near) && !hovering);

    renderer.render(scene, camera);
    if (opts.still) return;

    // Slow machine? Drop the resolution once, then stop animating if that is not enough.
    if (intro === 1 && frames < 240 && !calm) {
      frames++;
      if (dt > 0.04) slow++;
      if (frames === 120 && slow > 50) { view.cap = 1; slow = 0; resize(); }
      if (frames === 240 && slow > 50) sleepy = true;
    }
    if (pointer.inside || rippleAt >= 0 || drag || hovering) lastActive = now;
    if (sleepy && intro === 1 && now - lastActive > 1200) return;   // wakes again on pointer move, click or new data
    if (visible && onScreen) raf = requestAnimationFrame(frame);
  }
  function wake() { if (!raf && visible && onScreen && !lost && !dead) { last = 0; lastActive = performance.now(); raf = requestAnimationFrame(frame); } }

  // -- life cycle: only draw while the map is on screen and the tab is in front
  stage.prepend(canvas);
  resize();
  setData(firstData);
  const ro = new ResizeObserver(() => { resize(); wake(); });
  ro.observe(stage);
  const io = new IntersectionObserver((es) => { onScreen = es[0].isIntersecting; wake(); }, { threshold: 0.02 });
  io.observe(stage);
  on(document, "visibilitychange", () => { visible = !document.hidden; wake(); });
  on(canvas, "webglcontextlost", (e) => { e.preventDefault(); lost = true; host.classList.remove("hero-live"); });

  const api = {
    canvas,
    update(data) { setData(data); wake(); },
    select(slug) { sel = slug ? places.findIndex((p) => p.slug === slug) : -1; uniforms.uSel.value = sel; keepClear(); wake(); },
    destroy() {
      dead = true;
      cancelAnimationFrame(raf);
      ro.disconnect(); io.disconnect();
      for (const [t, type, fn, o] of listen) t.removeEventListener(type, fn, o);
      for (const o of [dots, counties, outline, marks, beams]) if (o) { o.geometry.dispose(); o.material.dispose(); }
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
      if (pinBox) pinBox.innerHTML = "";
      host.classList.remove("hero-live", "hero-point", "hero-grab", "hero-drag");
    },
  };
  if (opts.still) {
    frame(0);
    api.capture = () => { frame(0); return canvas.toDataURL("image/png"); };
    return api;
  }
  raf = requestAnimationFrame((t) => { frame(t); host.classList.add("hero-live"); });
  return api;
}
