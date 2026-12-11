// The robot's product shots: the printed head on a monitor, in three.js. tools/media_robot.mjs serves
// this page and drives it; tools/media_robot.py says what to render (docs/media/robot.webp, ...).
//
// The parts are the committed STLs in case/print, moved from where they print to where they sit on the
// head, so this is the head you get from case/print. Each part keeps where it was in the printer: the
// layer lines (0.2 mm) run the way that part was printed, and the faces that lay on the textured
// plate are a little rougher. The screen shows frames drawn by the real firmware (the simulator).
//
// No path tracer: every picture is the average of many ordinary renders, each with its lights at
// another point of their soft boxes, the lens at another point of its aperture and the pixel grid
// shifted a little. Averaged, the shadows come out soft, the corners darker (a dome of light from
// every direction, shadowed), the background out of focus and the edges smooth. Then a little bloom
// for the screen's glow, and tone mapping.
import * as THREE from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const LAYER = 0.2;                 // mm, Bambu's 0.20 mm Standard profile
const DARK = '#2C2F36', ORANGE = '#D97757';   // the filament colours in case/bambu_project.py
const YELLOW = [0xff, 0xd8, 0x4a], BLUE = [0x5e, 0xc8, 0xff];   // the panel's two zones, as tools/oledpng.py

let renderer, scene, camera, dims, head, glow, oledTex, oledCanvas, lights, wall, pmrem, P;
let rt = {};

// ------------------------------------------------------------------ low-discrepancy samples
// R2 sequence: well spread for any count, and the same for every frame, so an animation doesn't
// flicker: only what moves changes.
function r2(i, salt) {
  const g = 1.32471795724474602596, a1 = 1 / g, a2 = 1 / (g * g);
  const s = (salt * 0.6180339887) % 1;
  return [(0.5 + a1 * i + s) % 1, (0.5 + a2 * i + s * 0.7548776662) % 1];
}
const disk = ([u, v]) => { const r = Math.sqrt(u), t = 2 * Math.PI * v; return [r * Math.cos(t), r * Math.sin(t)]; };

// ------------------------------------------------------------------ materials

// Matte PLA. Layer lines are a bump along the axis the part was printed on (aPrintAxis); faces that
// lay on the plate (aBed) carry its texture instead: rougher, no lines.
function pla(hex, rough) {
  const m = new THREE.MeshPhysicalMaterial({ color: hex, roughness: rough, metalness: 0, ior: 1.46, specularIntensity: 0.7 });
  // the shells are 2 mm thin: shadow maps of their back faces would put the whole face in shadow
  m.shadowSide = THREE.FrontSide;
  m.userData.layerAmp = { value: 0.22 };
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uLayerAmp = m.userData.layerAmp;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
        attribute float aPrintZ; attribute vec3 aPrintAxis; attribute float aBed;
        varying float vPrintZ; varying vec3 vPrintAxis; varying float vBed; varying vec3 vPos;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vPrintZ = aPrintZ; vPrintAxis = normalize(normalMatrix * aPrintAxis); vBed = aBed; vPos = position;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform float uLayerAmp;
        varying float vPrintZ; varying vec3 vPrintAxis; varying float vBed; varying vec3 vPos;
        float hash3(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.yzx + 33.33); return fract((p.x + p.y) * p.z); }`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, min(1.0, roughnessFactor + 0.16), vBed);`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        {
          float lz = vPrintZ / ${LAYER.toFixed(3)};
          float w = fwidth(lz);
          float fade = 1.0 - smoothstep(0.25, 0.6, w);      // lines finer than a pixel or two: none
          float ph = fract(lz);
          float s = sin(6.2831853 * ph) + 0.35 * sin(12.566371 * ph);   // a bead, a little asymmetric
          vec3 ax = vPrintAxis - normal * dot(vPrintAxis, normal);
          normal = normalize(normal + uLayerAmp * fade * (1.0 - vBed) * s * ax);
          // the textured plate: a fine grain
          vec3 q = vPos * 9.0;
          float gw = 1.0 - smoothstep(0.3, 0.8, length(fwidth(q)));
          vec3 g = vec3(hash3(floor(q)), hash3(floor(q) + 17.0), hash3(floor(q) + 41.0)) - 0.5;
          normal = normalize(normal + vBed * gw * 0.18 * g);
        }`)
      // the room's light reaches the parts mostly through the shadowed dome light (so corners are dark);
      // the environment map is for reflections
      .replace('#include <lights_fragment_maps>', THREE.ShaderChunk.lights_fragment_maps
        .replace('iblIrradiance += getIBLIrradiance( geometryNormal );', 'iblIrradiance += 0.15 * getIBLIrradiance( geometryNormal );'));
  };
  m.customProgramCacheKey = () => 'pla';
  return m;
}

// ------------------------------------------------------------------ the parts

// a matrix from 12 numbers, row by row (the affine part)
const mat = (r) => new THREE.Matrix4().set(...r, 0, 0, 0, 1);

// Geometry of one printed part, moved to its place on the head; keeps where each vertex was in the
// printer (aPrintZ) and which way was up there (aPrintAxis, in the head's coordinates).
function placed(geo, toModel) {
  geo = geo.index ? geo.toNonIndexed() : geo;
  const p = geo.attributes.position, n = p.count;
  const printZ = new Float32Array(n), bed = new Float32Array(n), axis = new Float32Array(3 * n);
  const up = new THREE.Vector3(0, 0, 1).transformDirection(toModel);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let t = 0; t < n; t += 3) {
    a.fromBufferAttribute(p, t); b.fromBufferAttribute(p, t + 1); c.fromBufferAttribute(p, t + 2);
    const nz = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).normalize().z;
    const onBed = nz < -0.99 && Math.max(a.z, b.z, c.z) < 0.02 ? 1 : 0;
    for (let k = 0; k < 3; k++) {
      printZ[t + k] = p.getZ(t + k);
      bed[t + k] = onBed;
      axis.set([up.x, up.y, up.z], 3 * (t + k));
    }
  }
  geo.setAttribute('aPrintZ', new THREE.BufferAttribute(printZ, 1));
  geo.setAttribute('aBed', new THREE.BufferAttribute(bed, 1));
  geo.setAttribute('aPrintAxis', new THREE.BufferAttribute(axis, 3));
  geo.applyMatrix4(toModel);
  geo.deleteAttribute('normal');
  return toCreasedNormals(geo, THREE.MathUtils.degToRad(32));
}

// the triangles of a geometry whose centre passes a test (case/print/buddy_accents.stl holds three parts)
function pick(geo, keep) {
  const p = geo.attributes.position, out = [];
  for (let t = 0; t < p.count; t += 3) {
    const x = (p.getX(t) + p.getX(t + 1) + p.getX(t + 2)) / 3;
    if (keep(x)) for (let k = 0; k < 3; k++) out.push(p.getX(t + k), p.getY(t + k), p.getZ(t + k));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
  return g;
}

async function loadParts(base) {
  const loader = new STLLoader();
  const load = (f) => loader.loadAsync(`${base}/${f}`);
  const [front, back, clip, accents] = await Promise.all(['buddy_front.stl', 'buddy_back.stl', 'buddy_clip.stl', 'buddy_accents.stl'].map(load));
  const d = dims;
  // From where each part prints to where it sits (the inverse of the print_* views in case/buddy_case.scad)
  const parts = {
    front: placed(front, mat([1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0])),                      // to_print_front: rotate([90, 0, 0])
    back: placed(back, mat([1, 0, 0, 0, 0, 0, -1, d.D, 0, 1, 0, 0])),                      // to_print_back: translate([0, 0, D]) rotate([-90, 0, 0])
    clip: placed(clip, mat([0, 0, 1, -d.clip_w / 2, 0, 1, 0, 0, -1, 0, 0, 0])),            // rotate([0, -90, 0]) translate([clip_w / 2, 0, 0])
  };
  // print_accents: two ears face down at x = 0 and ear_d + 4, the antenna at x = -ear_d
  const gap = d.ear_d + 4;
  for (const [i, s] of [[0, 1], [1, -1]]) {
    const g = pick(accents, (x) => Math.abs(x - i * gap) < gap / 2);
    // back to the ear's own frame (rotate([180, 0, 0]), lifted by ear_t), then into its socket
    const own = mat([1, 0, 0, -i * gap, 0, -1, 0, 0, 0, 0, -1, d.ear_t]);
    const socket = new THREE.Matrix4().makeTranslation(s * (d.W / 2 - 0.01), d.ear_y, d.ear_z)
      .multiply(new THREE.Matrix4().makeRotationY(s * Math.PI / 2));
    parts[s > 0 ? 'earR' : 'earL'] = placed(g, socket.multiply(own));
  }
  parts.antenna = placed(pick(accents, (x) => x < -gap / 2), new THREE.Matrix4().makeTranslation(d.ant_x + d.ear_d, d.D / 2 + 6, d.ant_z0));
  return parts;
}

// ------------------------------------------------------------------ the screen

const OLED_S = 8;   // texels per panel pixel

// The panel as a texture: 128 x 64 pixels, rows 0-15 yellow, 16-63 blue, with the unlit band between
// them; a thin dark gap around each pixel, as on the real glass.
function drawOled(fb, contrast) {
  const W = 128, H = 64, gapRows = 2, s = OLED_S;
  const ctx = oledCanvas.getContext('2d');
  const img = ctx.createImageData(oledCanvas.width, oledCanvas.height);
  const k = contrast >= 128 ? 1 : 0.5;    // the panel dims when the buddy sleeps (as tools/oledlook.py)
  let lit = 0;
  for (let y = 0; y < H; y++) {
    const col = y < 16 ? YELLOW : BLUE, yy = (y + (y >= 16 ? gapRows : 0)) * s;
    for (let x = 0; x < W; x++) {
      if (!((fb[(y >> 3) * W + x] >> (y & 7)) & 1)) continue;
      lit++;
      for (let j = 0; j < s - 1; j++) for (let i = 0; i < s - 1; i++) {
        const o = ((yy + j) * oledCanvas.width + x * s + i) * 4;
        img.data[o] = col[0] * k; img.data[o + 1] = col[1] * k; img.data[o + 2] = col[2] * k; img.data[o + 3] = 255;
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  oledTex.needsUpdate = true;
  return lit / (W * H) * k;
}

function buildScreen(group) {
  const d = dims;
  const px = 21.74 / 128;                          // the panel's pixel pitch, mm (as tools/case_media.scad)
  const panelTop = d.pcb_z + d.glass_h / 2 - 2.1;  // its top row, as display_env() in the model
  const glassY = d.pcb_y0 - d.glass_t;             // the glass's front face
  // the glass: black, glossy
  const glass = new THREE.Mesh(new THREE.BoxGeometry(d.glass_w, d.glass_t, d.glass_h),
    new THREE.MeshPhysicalMaterial({ color: '#07080a', roughness: 0.08, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.04 }));
  glass.position.set(0, glassY + d.glass_t / 2, d.pcb_z);
  group.add(glass);
  // the pixels, just in front of it
  oledCanvas = document.createElement('canvas');
  oledCanvas.width = 128 * OLED_S; oledCanvas.height = 66 * OLED_S;
  oledTex = new THREE.CanvasTexture(oledCanvas);
  oledTex.colorSpace = THREE.SRGBColorSpace;
  oledTex.anisotropy = 8;
  oledTex.generateMipmaps = true;
  oledTex.minFilter = THREE.LinearMipmapLinearFilter;
  oledTex.magFilter = THREE.LinearFilter;
  const h = 66 * px;
  const panel = new THREE.Mesh(new THREE.PlaneGeometry(128 * px, h),
    new THREE.MeshPhysicalMaterial({ color: '#000000', roughness: 0.08, clearcoat: 1, clearcoatRoughness: 0.04,
      emissive: '#ffffff', emissiveMap: oledTex, emissiveIntensity: 1, transparent: false }));
  panel.rotation.x = Math.PI / 2;                  // facing -y, toward the viewer
  panel.position.set(0, glassY - 0.01, panelTop - h / 2);
  group.add(panel);
  // its light on the window's chamfer
  glow = new THREE.RectAreaLight('#9fd4ff', 0, 128 * px, h);
  glow.position.set(0, glassY - 0.05, panelTop - h / 2);
  glow.lookAt(0, -100, panelTop - h / 2);
  group.add(glow);
  return panel;
}

// ------------------------------------------------------------------ the monitor and the room

// A terminal on the monitor, just under the head: the session that asks, as in the README's story.
// sw, sh: the screen's size in mm; the text sits in its top right corner, where the camera looks.
function terminalTexture(sw, sh) {
  const c = document.createElement('canvas');
  const mm = 1 / 0.25;   // canvas pixels per mm
  c.width = Math.round(sw * mm); c.height = Math.round(sh * mm);
  const g = c.getContext('2d');
  g.fillStyle = '#0c0d10'; g.fillRect(0, 0, c.width, c.height);
  const x0 = c.width - 132 * mm, lh = 6.2 * mm;
  g.fillStyle = '#111317'; g.fillRect(x0 - 8 * mm, 0, c.width, c.height);
  g.fillStyle = '#1d2026'; g.fillRect(x0 - 8 * mm, 0, 0.6 * mm, c.height);
  g.font = `${(3.4 * mm).toFixed(1)}px "DejaVu Sans Mono", Menlo, monospace`;
  g.textBaseline = 'top';
  const lines = [
    [['#5b6270', '~/code/api']],
    [['#d97757', '> '], ['#c9ced8', 'make the sessions survive a restart']],
    [],
    [['#8fbf7f', '● '], ['#c9ced8', 'Read'], ['#7f8796', '(src/session.ts)']],
    [['#8fbf7f', '● '], ['#c9ced8', 'Search'], ['#7f8796', '("cache", src/)']],
    [],
    [['#d97757', '● '], ['#e6e9ef', 'Which cache should the sessions use?']],
    [['#6fa8dc', '  › 1. Redis   '], ['#7f8796', 'shared by every server']],
    [['#c9ced8', '    2. SQLite  '], ['#7f8796', 'on disk, no new service']],
    [],
    [['#5b6270', '  esc to cancel']],
  ];
  lines.forEach((line, i) => {
    let x = x0;
    for (const [col, text] of line) { g.fillStyle = col; g.fillText(text, x, 6 * mm + i * lh); x += g.measureText(text).width; }
  });
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

function buildMonitor(look) {
  const d = dims;
  const top = -d.plate_t, w = 640, h = 380, depth = d.monitor_t, right = look.monitorRight ?? 110;
  const g = new THREE.Group();
  g.position.x = right - w / 2;    // its right edge this far right of the head's middle
  const body = new THREE.Mesh(new RoundedBoxGeometry(w, depth, h, 6, 2.2),
    new THREE.MeshPhysicalMaterial({ color: '#151619', roughness: 0.68, metalness: 0, specularIntensity: 0.6 }));
  body.position.set(0, depth / 2, top - h / 2);
  g.add(body);
  const bezel = 8;   // the screen starts this far under the top edge
  const sw = w - 2 * bezel, sh = h - bezel - 22;
  const monitorScreen = new THREE.Mesh(new THREE.PlaneGeometry(sw, sh),
    new THREE.MeshPhysicalMaterial({ color: '#050506', roughness: 0.3, metalness: 0, clearcoat: 0.6, clearcoatRoughness: 0.12,
      emissive: '#ffffff', emissiveMap: terminalTexture(sw, sh), emissiveIntensity: look.screen ?? 0.5 }));
  monitorScreen.rotation.x = Math.PI / 2;
  monitorScreen.position.set(0, -0.05, top - bezel - sh / 2);
  g.add(monitorScreen);
  for (const m of [body]) { m.castShadow = true; m.receiveShadow = true; }
  monitorScreen.receiveShadow = true;
  return g;
}

// The wall behind: a painted backdrop, lit by its own gradient (it is far out of focus anyway)
// (gx, gy): where the glow is, 0-1 across and down the wall
function wallTexture(look, gx, gy) {
  const c = document.createElement('canvas');
  c.width = 1024; c.height = 1024;
  const g = c.getContext('2d');
  const L = { ...look.wall, glowX: gx, glowY: gy };
  const lin = g.createLinearGradient(0, 0, 0, c.height);
  lin.addColorStop(0, L.top); lin.addColorStop(1, L.bottom);
  g.fillStyle = lin; g.fillRect(0, 0, c.width, c.height);
  const rad = g.createRadialGradient(c.width * L.glowX, c.height * L.glowY, 0, c.width * L.glowX, c.height * L.glowY, c.width * L.glowR);
  rad.addColorStop(0, L.glow); rad.addColorStop(0.45, L.glowMid || 'rgba(0,0,0,0)'); rad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = rad; g.fillRect(0, 0, c.width, c.height);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// ------------------------------------------------------------------ lights

const fromAngles = (az, el) => {
  const a = THREE.MathUtils.degToRad(az), e = THREE.MathUtils.degToRad(el);
  return new THREE.Vector3(Math.sin(a) * Math.cos(e), -Math.cos(a) * Math.cos(e), Math.sin(e));
};

// What shiny things reflect: a dark studio with the same soft boxes as the lights, a warm floor bounce,
// and the wall behind the camera. (The lights themselves are directional: they make no reflection of
// their own shape.)
function studio(look) {
  const env = new THREE.Scene();
  const room = new THREE.Mesh(new THREE.SphereGeometry(100, 32, 16), new THREE.MeshBasicMaterial({ color: look.studio?.room || '#0c0b0a', side: THREE.BackSide }));
  env.add(room);
  const floor = new THREE.Mesh(new THREE.CircleGeometry(100, 32), new THREE.MeshBasicMaterial({ color: look.studio?.floor || '#2a2018' }));
  floor.position.z = -30;
  env.add(floor);
  for (const k of ['key', 'fill', 'rim']) {
    const s = look.lights[k];
    const d = 80, wv = 2 * d * Math.tan(THREE.MathUtils.degToRad(s.w / 2)), hv = 2 * d * Math.tan(THREE.MathUtils.degToRad(s.h / 2));
    const c = new THREE.Color(s.color).multiplyScalar(s.power * (look.studio?.box ?? 1.2));
    const box = new THREE.Mesh(new THREE.PlaneGeometry(wv, hv), new THREE.MeshBasicMaterial({ color: c, side: THREE.DoubleSide }));
    box.position.copy(fromAngles(s.az, s.el).multiplyScalar(d));
    box.lookAt(0, 0, 0);
    env.add(box);
  }
  if (look.studio?.glare) {   // a soft panel that only shows in reflections: the screen's glass catches it
    const s = look.studio.glare, d = 80;
    const p = new THREE.Mesh(new THREE.PlaneGeometry(2 * d * Math.tan(THREE.MathUtils.degToRad(s.w / 2)), 2 * d * Math.tan(THREE.MathUtils.degToRad(s.h / 2))),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(s.color).multiplyScalar(s.power), side: THREE.DoubleSide }));
    p.position.copy(fromAngles(s.az, s.el).multiplyScalar(d));
    p.lookAt(0, 0, 0);
    env.add(p);
  }
  const t = pmrem.fromScene(env, 0).texture;
  env.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
  return t;
}

function shadowed(light, size = 2048, span = 75) {
  light.castShadow = true;
  light.shadow.mapSize.set(size, size);
  const c = light.shadow.camera;
  c.left = -span; c.right = span; c.top = span; c.bottom = -span; c.near = 10; c.far = 900;
  light.shadow.bias = -0.00025;
  light.shadow.normalBias = 0.06;
  light.shadow.radius = 1;
  c.updateProjectionMatrix();
  return light;
}

function buildLights() {
  const L = {};
  for (const k of ['key', 'fill', 'rim', 'dome']) {
    L[k] = shadowed(new THREE.DirectionalLight('#ffffff', 0));
    scene.add(L[k], L[k].target);
  }
  return L;
}

// Where each light is for sample i. Soft boxes: a rectangle of directions around a centre (azimuth
// from the front toward +x, elevation, both in degrees); the dome: any direction above, weighted as
// light from the sky falls on a floor.
function placeLights(i, look, target) {
  const put = (light, dir, dist = 500) => {
    light.position.copy(target).addScaledVector(dir, dist);
    light.target.position.copy(target);
    light.target.updateMatrixWorld();
  };
  let salt = 3;
  for (const k of ['key', 'fill', 'rim']) {
    const s = look.lights[k], [u, v] = r2(i, salt++);
    put(lights[k], fromAngles(s.az + (u - 0.5) * s.w, s.el + (v - 0.5) * s.h));
    lights[k].color.set(s.color);
    lights[k].intensity = s.power;
  }
  // the dome: cosine-weighted over the upper half, a little warmer toward the wall
  const [u, v] = r2(i, salt++), r = Math.sqrt(u), t = 2 * Math.PI * v;
  const dir = new THREE.Vector3(r * Math.cos(t), r * Math.sin(t), Math.sqrt(Math.max(0, 1 - u)));
  put(lights.dome, dir);
  const warm = THREE.MathUtils.clamp(0.5 + 0.5 * dir.y, 0, 1);
  lights.dome.color.set(look.dome.cool).lerp(new THREE.Color(look.dome.warm), warm);
  lights.dome.intensity = look.dome.power;
}

// ------------------------------------------------------------------ post: average, bloom, tone map

const quadGeo = new THREE.BufferGeometry();
quadGeo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const VERT = 'varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }';

function pass(frag, uniforms, blending = THREE.NoBlending) {
  const m = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: frag, uniforms, blending, depthTest: false, depthWrite: false });
  if (blending === THREE.CustomBlending) {
    m.blendEquation = THREE.AddEquation; m.blendSrc = THREE.OneFactor; m.blendDst = THREE.OneFactor;
    m.blendSrcAlpha = THREE.OneFactor; m.blendDstAlpha = THREE.OneFactor;
  }
  const mesh = new THREE.Mesh(quadGeo, m);
  mesh.frustumCulled = false;
  const sc = new THREE.Scene();
  sc.add(mesh);
  return { m, run(target) { renderer.setRenderTarget(target); renderer.render(sc, quadCam); } };
}

function buildPasses() {
  P = {
    add: pass('uniform sampler2D t; varying vec2 vUv; void main() { gl_FragColor = texture2D(t, vUv); }', { t: { value: null } }, THREE.CustomBlending),
    bright: pass(`uniform sampler2D t; uniform float scale, thr; varying vec2 vUv;
      void main() { vec4 c = texture2D(t, vUv) * scale; float l = max(c.r, max(c.g, c.b));
        gl_FragColor = vec4(c.rgb * smoothstep(thr, thr * 2.0, l), 1.0); }`, { t: { value: null }, scale: { value: 1 }, thr: { value: 1 } }),
    blur: pass(`uniform sampler2D t; uniform vec2 dir; varying vec2 vUv;
      void main() { vec3 s = texture2D(t, vUv).rgb * 0.2270270270;
        s += (texture2D(t, vUv + dir * 1.3846153846).rgb + texture2D(t, vUv - dir * 1.3846153846).rgb) * 0.3162162162;
        s += (texture2D(t, vUv + dir * 3.2307692308).rgb + texture2D(t, vUv - dir * 3.2307692308).rgb) * 0.0702702703;
        gl_FragColor = vec4(s, 1.0); }`, { t: { value: null }, dir: { value: new THREE.Vector2() } }),
    final: pass(`uniform sampler2D t, b0, b1, b2, b3; uniform float scale, bloom, exposure, alpha; varying vec2 vUv;
      vec3 neutral(vec3 color) {   // Khronos PBR Neutral: keeps the filament colours what they are
        const float startCompression = 0.8 - 0.04; const float desaturation = 0.15;
        float x = min(color.r, min(color.g, color.b));
        float offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
        color -= offset;
        float peak = max(color.r, max(color.g, color.b));
        if (peak < startCompression) return color;
        float d = 1.0 - startCompression;
        float newPeak = 1.0 - d * d / (peak + d - startCompression);
        color *= newPeak / peak;
        float g = 1.0 - 1.0 / (desaturation * (peak - newPeak) + 1.0);
        return mix(color, vec3(newPeak), g);
      }
      vec3 srgb(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
      void main() {
        vec4 c = texture2D(t, vUv) * scale;
        // the wide levels only: a glow around the panel that leaves its letters sharp
        vec3 b = texture2D(b0, vUv).rgb * 0.05 + texture2D(b1, vUv).rgb * 0.3 + texture2D(b2, vUv).rgb * 0.8 + texture2D(b3, vUv).rgb * 1.0;
        vec3 col = c.rgb + bloom * b;
        float a = alpha > 0.5 ? c.a : 1.0;
        vec3 straight = a > 0.0 ? col / max(a, 1e-4) : col;
        straight = srgb(clamp(neutral(straight * exposure), 0.0, 1.0));
        // a hair of noise so gradients don't band once they are 8 bits
        float n = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
        gl_FragColor = vec4((straight + n / 255.0) * a, a);
      }`, { t: { value: null }, b0: { value: null }, b1: { value: null }, b2: { value: null }, b3: { value: null },
      scale: { value: 1 }, bloom: { value: 0.3 }, exposure: { value: 1 }, alpha: { value: 0 } }),
  };
}

function targets(w, h) {
  const key = `${w}x${h}`;
  if (rt.key === key) return rt;
  for (const v of Object.values(rt)) if (v && v.dispose) v.dispose();
  const mk = (ww, hh, type = THREE.HalfFloatType) => new THREE.WebGLRenderTarget(ww, hh, { type, depthBuffer: true, samples: 0 });
  rt = { key, sample: mk(w, h), accum: mk(w, h, THREE.FloatType), bloom: [] };
  let bw = w >> 1, bh = h >> 1;
  for (let i = 0; i < 4; i++) { rt.bloom.push([mk(bw, bh), mk(bw, bh)]); bw = Math.max(1, bw >> 1); bh = Math.max(1, bh >> 1); }
  return rt;
}

// ------------------------------------------------------------------ the scene

export async function init(cfg) {
  dims = cfg.dims;
  renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true, premultipliedAlpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1);
  renderer.autoClear = false;   // the passes add up in one target: clear by hand
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = true;
  document.body.appendChild(renderer.domElement);
  RectAreaLightUniformsLib.init();

  scene = new THREE.Scene();
  pmrem = new THREE.PMREMGenerator(renderer);

  const parts = await loadParts(cfg.stl);
  const mats = { dark: pla(DARK, 0.62), orange: pla(ORANGE, 0.55) };
  head = new THREE.Group();          // everything but the clip: it can tilt and hop a little
  const clipGroup = new THREE.Group();
  for (const [name, geo] of Object.entries(parts)) {
    const m = new THREE.Mesh(geo, name === 'front' || name === 'back' ? mats.dark : mats.orange);
    m.castShadow = m.receiveShadow = true;
    (name === 'clip' ? clipGroup : head).add(m);
  }
  head.userData.screen = buildScreen(head);
  scene.add(head, clipGroup);

  wall = new THREE.Mesh(new THREE.PlaneGeometry(2400, 1600), new THREE.MeshBasicMaterial({ color: '#ffffff' }));
  wall.rotation.x = Math.PI / 2;
  wall.position.set(0, 700, 60);
  scene.add(wall);

  lights = buildLights();
  camera = new THREE.PerspectiveCamera(16, 4 / 3, 20, 5000);
  buildPasses();
  return { ok: true, renderer: renderer.getContext().getParameter(renderer.getContext().VERSION) };
}

let lastLook = null;
function applyLook(look) {
  if (lastLook === JSON.stringify(look)) return;
  lastLook = JSON.stringify(look);
  wall.visible = !!look.wall;
  if (scene.userData.monitor) { scene.remove(scene.userData.monitor); scene.userData.monitor.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); }); }
  scene.userData.monitor = look.monitor === false ? null : buildMonitor(look);
  if (scene.userData.monitor) scene.add(scene.userData.monitor);
  scene.environment?.dispose();
  scene.environment = studio(look);
  scene.environmentIntensity = look.env ?? 1;
}

// A camera on a sphere around `at`: azimuth from the front toward +x, elevation, distance (mm)
function cameraBasis(c) {
  const a = THREE.MathUtils.degToRad(c.az), e = THREE.MathUtils.degToRad(c.el);
  const at = new THREE.Vector3(...c.at);
  const pos = at.clone().add(new THREE.Vector3(Math.sin(a) * Math.cos(e), -Math.cos(a) * Math.cos(e), Math.sin(e)).multiplyScalar(c.dist));
  return { at, pos };
}

// One picture: job = {width, height, samples, screen: {fb: base64, contrast}, head: {rx, ry, rz, dz},
// camera: {at, az, el, dist, fov, aperture, focus}, look: {...}}. Returns a PNG data URL.
export async function render(job) {
  const { width: w, height: h, samples: N } = job;
  renderer.setSize(w, h, false);
  targets(w, h);
  applyLook(job.look);

  // the screen
  const fb = Uint8Array.from(atob(job.screen.fb), (ch) => ch.charCodeAt(0));
  const litShare = drawOled(fb, job.screen.contrast);
  head.userData.screen.material.emissiveIntensity = job.look.oled;
  glow.intensity = job.look.oledGlow * litShare;

  // the head's pose: tilted (degrees forward, rx, and to its right, ry), it rocks on the edge of its
  // bottom that stays down, then lifts dz mm
  const hp = job.head || {};
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(
    THREE.MathUtils.degToRad(hp.rx || 0), THREE.MathUtils.degToRad(hp.ry || 0), 0, 'XYZ'));
  const pivot = new THREE.Vector3(0, dims.D / 2, 0);
  let low = Infinity;
  for (const x of [-dims.W / 2, dims.W / 2]) for (const y of [0, dims.D]) {
    low = Math.min(low, new THREE.Vector3(x, y, 0).sub(pivot).applyQuaternion(q).add(pivot).z);
  }
  head.quaternion.copy(q);
  head.position.copy(pivot).sub(pivot.clone().applyQuaternion(q)).add(new THREE.Vector3(0, 0, (hp.dz || 0) - low));
  head.updateMatrixWorld(true);

  // the camera
  const c = job.camera, { at, pos } = cameraBasis(c);
  camera.fov = c.fov; camera.aspect = w / h; camera.near = 20; camera.far = 5000;
  camera.position.copy(pos); camera.up.set(0, 0, 1); camera.lookAt(at);
  camera.updateMatrixWorld(true);
  const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
  const up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
  const focus = c.focus ?? pos.distanceTo(at);
  const near = camera.near, far = camera.far;
  const top0 = near * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)), right0 = top0 * camera.aspect;

  // the light on the wall: right behind the head, as the camera sees it
  if (job.look.wall) {
    const behind = new THREE.Vector3(...(job.look.wall.behind || c.at));
    const ray = behind.clone().sub(pos).normalize();
    const t = (wall.position.y - pos.y) / ray.y;
    const hit = pos.clone().addScaledVector(ray, t);
    const gx = (hit.x - wall.position.x) / 2400 + 0.5, gy = 0.5 - (hit.z - wall.position.z) / 1600;
    const key = JSON.stringify([job.look.wall, gx.toFixed(3), gy.toFixed(3)]);
    if (wall.userData.key !== key) {
      wall.userData.key = key;
      wall.material.map?.dispose();
      wall.material.map = wallTexture(job.look, gx, gy);
      wall.material.needsUpdate = true;
    }
  }
  const bg = job.look.background;   // null: transparent
  renderer.setClearColor(bg ? new THREE.Color(bg) : 0x000000, bg ? 1 : 0);
  const target = new THREE.Vector3(...(job.look.lightAt || c.at));

  // accumulate
  renderer.setRenderTarget(rt.accum);
  renderer.setClearColor(0x000000, 0);
  renderer.clear();
  for (let i = 0; i < N; i++) {
    placeLights(i, job.look, target);
    const [lx, ly] = disk(r2(i, 11)).map((v) => v * (c.aperture || 0));
    const [jx, jy] = r2(i, 13).map((v) => v - 0.5);
    camera.position.copy(pos).addScaledVector(right, lx).addScaledVector(up, ly);
    camera.updateMatrixWorld(true);
    // keep the plane in focus where it was: shift the frustum against the lens offset, plus the pixel jitter
    const sx = -lx * near / focus + jx * 2 * right0 / w, sy = -ly * near / focus + jy * 2 * top0 / h;
    camera.projectionMatrix.makePerspective(-right0 + sx, right0 + sx, top0 + sy, -top0 + sy, near, far);
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
    renderer.setClearColor(bg ? new THREE.Color(bg) : 0x000000, bg ? 1 : 0);
    renderer.setRenderTarget(rt.sample);
    renderer.clear();
    renderer.render(scene, camera);
    P.add.m.uniforms.t.value = rt.sample.texture;
    P.add.run(rt.accum);
  }

  // the glow: bloom from what gives light of its own (the screens), not from what is merely lit
  const saved = Object.values(lights).map((l) => l.intensity), envI = scene.environmentIntensity;
  Object.values(lights).forEach((l) => (l.intensity = 0));
  scene.environmentIntensity = 0;
  wall.visible = false;
  camera.position.copy(pos);
  camera.updateMatrixWorld(true);
  camera.projectionMatrix.makePerspective(-right0, right0, top0, -top0, near, far);
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
  renderer.setRenderTarget(rt.sample);
  renderer.setClearColor(0x000000, 0);
  renderer.clear();
  renderer.render(scene, camera);
  Object.values(lights).forEach((l, k) => (l.intensity = saved[k]));
  scene.environmentIntensity = envI;
  wall.visible = !!job.look.wall;
  P.bright.m.uniforms.t.value = rt.sample.texture;
  P.bright.m.uniforms.scale.value = 1;
  P.bright.m.uniforms.thr.value = job.look.bloomThreshold ?? 0.05;
  P.bright.run(rt.bloom[0][0]);
  for (let l = 0; l < rt.bloom.length; l++) {
    const [a, b] = rt.bloom[l];
    if (l > 0) { P.blur.m.uniforms.t.value = rt.bloom[l - 1][0].texture; P.blur.m.uniforms.dir.value.set(0, 0); P.blur.run(a); }
    for (let k = 0; k < 2; k++) {
      P.blur.m.uniforms.t.value = a.texture; P.blur.m.uniforms.dir.value.set(1 / a.width, 0); P.blur.run(b);
      P.blur.m.uniforms.t.value = b.texture; P.blur.m.uniforms.dir.value.set(0, 1 / a.height); P.blur.run(a);
    }
  }
  const F = P.final.m.uniforms;
  F.t.value = rt.accum.texture; F.scale.value = 1 / N;
  [F.b0, F.b1, F.b2, F.b3].forEach((u, l) => (u.value = rt.bloom[l][0].texture));
  F.bloom.value = job.look.bloom ?? 0.3;
  F.exposure.value = job.look.exposure ?? 1;
  F.alpha.value = bg ? 0 : 1;
  renderer.setRenderTarget(null);
  renderer.setClearColor(0x000000, 0);
  renderer.clear();
  P.final.run(null);
  return renderer.domElement.toDataURL('image/png');
}

window.blip = { init, render };
window.blipReady = true;
