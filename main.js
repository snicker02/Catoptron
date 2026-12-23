"use strict";
import { OPS } from './engine/ops.js';
import { MAX_OPS } from './engine/assemble.js';
import { createProgramCache } from './engine/glcache.js?v=2.2.0';
import { createFluid } from './engine/fluid.js';
import { createCA, CA_RULES, parseRule } from './engine/ca.js';
import { newStroke, addPoint, renderStrokes, strokeStats, samplePath, nearestNode, nearestOnPath, simplify, primitive, bbox } from './engine/draw.js';
import { contoursFromMask, markHoles } from './engine/text.js';
import { samplePicture } from './engine/sample.js';
import { lookNames, wear, isLook } from './engine/looks.js';
import { OnPicture } from './ui/onpicture.js';

export const VERSION = '2.2.0';

/* ================= GL setup ================= */
const canvas = document.getElementById('glc');
const gl = canvas.getContext('webgl', {preserveDrawingBuffer:true, antialias:true});
if(!gl){ document.getElementById('stage').textContent = 'WebGL is not available in this browser.'; }

const VS = `
attribute vec2 aPos;
varying vec2 vUv;
void main(){ vUv = aPos*0.5+0.5; gl_Position = vec4(aPos,0.,1.); }`;

/* post pass for the feedback renderer: vignette + grain applied outside the loop */
const POSTFS = `
precision highp float;
varying vec2 vUv;
uniform sampler2D uSrc;
uniform sampler2D uDye;
uniform float uDyeMix;
uniform float uVign;
uniform float uGrain;
uniform float uWavePh;
uniform float uSeed;
uniform float uExposure;
uniform float uContrast;
uniform float uSat;
uniform float uWarm;
uniform float uPosterize;
uniform float uScan;
uniform float uHueRot;
uniform float uChanSplit;
uniform float uChanSwap;
uniform float uDropout;
uniform float uDither;
uniform float uNoiseG;
uniform float uInterlace;
uniform float uRD;
uniform vec3 uTint;
uniform float uTintA;
uniform sampler2D uFx;
float hash1(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233)) + uSeed)*43758.5453); }
vec3 hueShift(vec3 c, float a){ const vec3 k = vec3(0.57735027); return c*cos(a) + cross(k, c)*sin(a) + k*dot(k, c)*(1.0-cos(a)); }
void main(){
  vec2 sv = vUv;
  if(uInterlace > 0.001){ float rr = step(0.5, fract(gl_FragCoord.y*0.25)); sv.x += (rr-0.5)*uInterlace*0.02; }
  vec3 col;
  if(uChanSplit > 0.001){ vec2 ds=vec2(uChanSplit*0.03,0.0); col=vec3(texture2D(uSrc,sv+ds).r, texture2D(uSrc,sv).g, texture2D(uSrc,sv-ds).b); }
  else col = texture2D(uSrc, sv).rgb;
  if(uRD > 0.5){
    float _p = smoothstep(0.02, 0.5, texture2D(uSrc, sv).g);
    vec3 _pc = texture2D(uFx, vUv).rgb;
    vec3 _imgC = mix(_pc*0.06, _pc, _p) + smoothstep(0.62, 1.0, _p)*0.35;
    col = mix(vec3(_p), _imgC, clamp(uTintA*2.0, 0.0, 1.0));
  }
  vec2 vq = vUv - 0.5;
  col *= 1.0 - uVign * smoothstep(0.35, 0.95, dot(vq, vq)*2.2);
  if(uGrain > 0.001){
    col += (hash1(gl_FragCoord.xy * 0.71 + fract(uWavePh)*7.0) - 0.5) * uGrain * 0.14;
  }
  col *= uExposure;
  col = (col - 0.5) * uContrast + 0.5;
  float _lm = dot(col, vec3(0.299,0.587,0.114));
  col = mix(vec3(_lm), col, uSat);
  col.r *= 1.0 + uWarm*0.35; col.b *= 1.0 - uWarm*0.35;
  if(abs(uHueRot) > 0.0001) col = hueShift(col, uHueRot);
  if(uPosterize >= 1.5) col = floor(col * uPosterize + 0.5) / uPosterize;
  if(uScan > 0.001){ float _sl = 0.5 + 0.5*cos(gl_FragCoord.y * 3.14159265); col *= 1.0 - uScan*0.6*_sl; }
  col = clamp(col, 0.0, 1.0);
  if(uChanSwap > 0.001){
    float hcs = fract(sin(dot(floor(gl_FragCoord.xy/14.0), vec2(127.1,311.7))+uSeed)*43758.5453);
    if(hcs < uChanSwap) col = (hcs < uChanSwap*0.5) ? col.gbr : col.brg;
  }
  if(uDropout > 0.001){
    float hdo = fract(sin(dot(floor(gl_FragCoord.xy/11.0), vec2(269.5,183.3))+uSeed*1.7)*43758.5453);
    if(hdo < uDropout){ float kk=fract(hdo*13.0); col = (kk<0.4)?vec3(0.0):((kk<0.7)?vec3(1.0):(vec3(1.0)-col)); }
  }
  if(uDither >= 1.5){
    float bay = fract(sin(dot(floor(gl_FragCoord.xy), vec2(12.9898,78.233)))*43758.5453);
    col = floor(col*uDither + bay)/uDither;
  }
  if(uNoiseG > 0.001){
    float hno = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898,78.233)) + uSeed + fract(uWavePh)*31.0)*43758.5453);
    col += (hno-0.5)*uNoiseG;
  }
  col = clamp(col, 0.0, 1.0);
  gl_FragColor = vec4(col, 1.0);
}`;

function compile(type, src){
  const s = gl.createShader(type);
  gl.shaderSource(s, src); gl.compileShader(s);
  if(!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
  return s;
}

/* shared fullscreen-triangle buffer (bound per-program to that program's aPos location) */
let buf = null;
function makeQuadBuf(){
  buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 3,-1, -1,3]), gl.STATIC_DRAW);
}
makeQuadBuf();
/* link one of the static full-screen programs (post, dye, motion blur); rebuilt after a context loss */
function linkStatic(fs){
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl.VERTEX_SHADER, VS));
  gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if(!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  return p;
}

function bindQuad(loc2){
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.enableVertexAttribArray(loc2);
  gl.vertexAttribPointer(loc2, 2, gl.FLOAT, false, 0, 0);
}

/* post program (feedback vignette/grain pass) — static */
let postProg, postLoc;
const PU = {};
function initPost(){
  postProg = linkStatic(POSTFS);
  ['uSrc','uVign','uGrain','uWavePh','uSeed','uExposure','uContrast','uSat','uWarm','uPosterize','uScan','uHueRot','uChanSplit','uChanSwap','uDropout','uDither','uNoiseG','uInterlace','uRD','uTint','uTintA','uFx','uDye','uDyeMix'].forEach(n => PU[n] = gl.getUniformLocation(postProg, n));
  postLoc = gl.getAttribLocation(postProg, 'aPos');
}
initPost();

// ---- cellular automata: Life-like rules with decaying trails ----
let CAS = null, caAcc = 0;
function ensureCA(){
  if(!CAS){ try { CAS = createCA(gl, VS, compile, bindQuad); } catch(e){ console.warn('ca init failed', e); CAS = false; } }
  if(!CAS) return null;
  CAS.resize(state.caRes | 0);
  return CAS;
}
function stepCA(dt){
  if(!state.caOn || state.caPause || (paused && !exporting)) return;   // a paused view must not freeze an export
  const S = ensureCA(); if(!S) return;
  // generations per second, so the rule speed is independent of framerate
  caAcc += Math.max(0, dt) * state.caRate;
  let steps = Math.floor(caAcc);
  if(steps > 8) steps = 8;                     // never stall the frame
  caAcc -= steps;
  const r = parseRule(CA_RULES[state.caRule] || 'B3/S23');
  S.step({
    birth: r.birth, survive: r.survive, decay: state.caDecay,
    steps, density: state.caDensity, fromImage: !!state.caFromImage,
    srcTex: (state.caSrc === 'ws' && wsReady && wsTex) ? wsTex : tex,
    seed: state.seed, viewMode: state.caView | 0,
    imgFeed: state.caImgFeed,
    audio: state.caAudio * Math.max(AUD.beat, AUD.level * 0.7),
  });
}

// ---- fluid: Navier-Stokes-lite velocity + dye sim ----
let FLUID = null, fluidPtr = [0.5, 0.5], fluidPtrV = [0, 0], fluidTime = 0;
let fluidLMB = false;
// device tilt (mobile): gamma = left/right, beta = front/back, smoothed so the flow eases
let tiltX = 0, tiltY = 0, tiltActive = false;
// NB: desktop browsers define DeviceOrientationEvent too, so its presence proves nothing.
// iOS 13+ exposes requestPermission(); other mobiles report a coarse (touch) pointer.
const TILT_SUPPORTED = (typeof window !== 'undefined') && ('DeviceOrientationEvent' in window) && (
  typeof window.DeviceOrientationEvent.requestPermission === 'function' ||
  (window.matchMedia && window.matchMedia('(pointer: coarse)').matches)
);
function onTilt(e){
  if(e.gamma == null && e.beta == null) return;
  const gx = Math.max(-1, Math.min(1, (e.gamma || 0) / 45));      // tilt right -> +x
  const gy = Math.max(-1, Math.min(1, ((e.beta || 0) - 35) / 45)); // tilt away  -> -y
  tiltX += (gx - tiltX) * 0.15;
  tiltY += (-gy - tiltY) * 0.15;
  tiltActive = true;
}
async function enableTilt(on){
  if(!on){ window.removeEventListener('deviceorientation', onTilt); tiltActive = false; tiltX = tiltY = 0; state.fluidTilt = 0; syncUI(); return; }
  try {
    const D = window.DeviceOrientationEvent;
    if(D && typeof D.requestPermission === 'function'){        // iOS 13+ needs an explicit grant
      const res = await D.requestPermission();
      if(res !== 'granted'){ toast('motion access denied'); state.fluidTilt = 0; syncUI(); return; }
    }
    window.addEventListener('deviceorientation', onTilt);
    state.fluidTilt = 1; syncUI();
    toast('tilt your device to push the fluid');
  } catch(err){ toast('tilt not available'); state.fluidTilt = 0; syncUI(); }
}
function windVec(){
  const a = state.fluidWindDir * Math.PI / 180, s = state.fluidWind;
  let wx = Math.cos(a) * s, wy = Math.sin(a) * s;
  if(state.fluidTilt && tiltActive){ const g = state.fluidTiltGain; wx += tiltX * g; wy += tiltY * g; }
  return [wx, wy];
}
// snapshot of the rendered workspace, so the fluid can carry the *current render* as dye
let wsTex = null, wsW = 0, wsH = 0, wsReady = false;
function captureWorkspace(w, h){
  if(!wsTex || wsW !== w || wsH !== h){
    if(wsTex) gl.deleteTexture(wsTex);
    wsTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, wsTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    wsW = w; wsH = h; wsReady = false;
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.bindTexture(gl.TEXTURE_2D, wsTex);
  gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, w, h);
  wsReady = true;
}
function ensureFluid(){
  if(!FLUID){ try { FLUID = createFluid(gl, VS, compile, bindQuad); } catch(e){ console.warn('fluid init failed', e); FLUID = false; } }
  if(!FLUID) return null;
  FLUID.resize(state.fluidRes | 0);
  return FLUID;
}
function stepFluid(dt){
  if(!state.fluidOn || state.fluidPause || (paused && !exporting)){ return; }
  const F = ensureFluid(); if(!F) return;
  fluidTime += dt;
  F.step({
    dt, time: fluidTime,
    damp: 1 - state.fluidDamp * 0.05,        // slider 0..1 -> gentle..strong damping
    fade: 1 - state.fluidFade * 0.05,
    vort: state.fluidVort,
    iters: state.fluidIters | 0,
    stir: state.fluidStir, stirScale: state.fluidStirScale,
    ptr: fluidPtr, ptrV: fluidPtrV, ptrForce: state.fluidPtr,
    wind: windVec(),
    audForce: state.fluidAud, aud: Math.max(AUD.beat, AUD.bass * 0.6),
    inject: state.fluidInject,
    srcTex: (state.fluidSrc === 'ws' && wsReady && wsTex) ? wsTex : tex,
  });
  fluidPtrV = [fluidPtrV[0] * 0.82, fluidPtrV[1] * 0.82];   // decay the stir impulse
}

// ---- dye composite: blend the fluid dye over the finished frame ----
const DYEFS = `precision highp float; varying vec2 vUv; uniform sampler2D uBase; uniform sampler2D uDye; uniform float uMix;
void main(){ vec3 b=texture2D(uBase,vUv).rgb; vec3 d=texture2D(uDye,vUv).rgb; gl_FragColor=vec4(mix(b,d,uMix),1.0); }`;
let dyeProg, dyeLoc;
const DU = {};
function initDye(){
  dyeProg = linkStatic(DYEFS);
  ['uBase','uDye','uMix'].forEach(k => DU[k] = gl.getUniformLocation(dyeProg, k));
  dyeLoc = gl.getAttribLocation(dyeProg, 'aPos');
}
initDye();
// Called right after the scene is drawn: snapshot the CLEAN render (so dye never
// injects itself and decays to black), then composite the dye on top for display.
function overlayBlend(w, h, texture, mix){
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, w, h);
  gl.useProgram(dyeProg); bindQuad(dyeLoc);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, wsTex); gl.uniform1i(DU.uBase, 0);
  gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, texture); gl.uniform1i(DU.uDye, 1);
  gl.uniform1f(DU.uMix, mix);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.activeTexture(gl.TEXTURE0);
}
function caPresent(w, h){
  if(!state.caOn || !CAS) return;
  const need = (state.caSrc === 'ws') || state.caMix > 0.001;
  if(!need) return;
  captureWorkspace(w, h);                     // clean frame -> base (and CA's live feed)
  if(state.caMix <= 0.001) return;
  overlayBlend(w, h, CAS.viewTex(), state.caMix);
}
function fluidPresent(w, h){
  if(!state.fluidOn || !FLUID) return;
  const mix = state.fluidDye;
  const needCap = (state.fluidSrc === 'ws') || mix > 0.001;
  if(!needCap) return;
  captureWorkspace(w, h);
  if(mix <= 0.001) return;
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, w, h);
  gl.useProgram(dyeProg); bindQuad(dyeLoc);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, wsTex); gl.uniform1i(DU.uBase, 0);
  gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, FLUID.dyeTex()); gl.uniform1i(DU.uDye, 1);
  gl.uniform1f(DU.uMix, mix);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.activeTexture(gl.TEXTURE0);
}

// ---- motion blur: temporal accumulation of the final canvas ----
const MBFS = `precision highp float; varying vec2 vUv; uniform sampler2D uCur; uniform sampler2D uPrev; uniform float uBlur; void main(){ vec3 c=texture2D(uCur,vUv).rgb; vec3 p=texture2D(uPrev,vUv).rgb; gl_FragColor=vec4(mix(c,p,uBlur),1.0); }`;
let mbProg, mbLoc;
const MBU = {};
function initMB(){
  mbProg = linkStatic(MBFS);
  ['uCur','uPrev','uBlur'].forEach(k => MBU[k] = gl.getUniformLocation(mbProg, k));
  mbLoc = gl.getAttribLocation(mbProg, 'aPos');
}
initMB();
let mbCur = null, mbAccum = [], mbFbo = [], mbW = 0, mbH = 0, mbRead = 0, mbInit = false;
function mbTex(w, h){
  const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  return t;
}
function ensureMB(w, h){
  if(mbW === w && mbH === h && mbCur) return;
  if(mbCur) gl.deleteTexture(mbCur);
  mbAccum.forEach(t => gl.deleteTexture(t)); mbFbo.forEach(f => gl.deleteFramebuffer(f));
  mbAccum = []; mbFbo = [];
  mbCur = mbTex(w, h);
  for(let i = 0; i < 2; i++){
    const t = mbTex(w, h);
    const f = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    mbAccum.push(t); mbFbo.push(f);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  mbW = w; mbH = h; mbRead = 0; mbInit = false;
}
// runs AFTER the frame is drawn to the canvas; blends it into a persistent buffer
function motionBlurPass(w, h, amount){
  ensureMB(w, h);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.bindTexture(gl.TEXTURE_2D, mbCur);
  gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, w, h);   // grab the fresh frame
  const blur = mbInit ? Math.max(0, Math.min(0.97, amount)) : 0.0;
  const write = 1 - mbRead;
  gl.useProgram(mbProg); bindQuad(mbLoc);
  gl.bindFramebuffer(gl.FRAMEBUFFER, mbFbo[write]); gl.viewport(0, 0, w, h);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, mbCur); gl.uniform1i(MBU.uCur, 0);
  gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, mbAccum[mbRead]); gl.uniform1i(MBU.uPrev, 1);
  gl.uniform1f(MBU.uBlur, blur);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, w, h);   // blit result to canvas
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, mbAccum[write]); gl.uniform1i(MBU.uCur, 0);
  gl.uniform1f(MBU.uBlur, 0.0);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  mbRead = write; mbInit = true;
}

/* ================= assembled-program cache ================= */
/* the fold shader is assembled per stack+renderer; each program has its own uniform locations,
   discovered automatically by the cache, so operators declare as many param banks as they need */
let cache = createProgramCache(gl);
let curEntry = null;
let shaderErrShown = false;

/* ================= texture ================= */
let tex = null;
function makeSourceTex(){
  tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
}
makeSourceTex();

let imgW = 1024, imgH = 1024;

function uploadTexture(source, w, h){
  imgW = w; imgH = h;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
}
// The last real source (photo / generator / camera frame). Kept so the drawing can be
// composited ON TOP of it instead of replacing it.
let _preDrawSrc = null;
let _srcRaw = null, _composeCv = null, _composeCtx = null;
function setImage(source, w, h){
  _srcRaw = { source, w, h };
  refreshSourceTexture();
}
let _composeErr = 0;
function refreshSourceTexture(){
  try { composeSourceTexture(); }
  catch(err){
    // never let a compositing failure kill drawing: fall back to strokes-only
    if(!_composeErr++){ console.error('compose failed:', err); toast('compose error: ' + (err && err.message ? err.message : err)); }
    try {
      const cv = drawCanvas();
      renderStrokes(drawCtx, state.strokes || [], DRAW_RES, state.drawBg || '#000000');
      uploadTexture(cv, DRAW_RES, DRAW_RES);
    } catch(_){}
  }
}
function composeSourceTexture(){
  const strokes = state.strokes || [];
  // nothing drawn -> straight upload, no compositing cost
  if(!strokes.length){ if(_srcRaw) uploadTexture(_srcRaw.source, _srcRaw.w, _srcRaw.h); return; }
  const R = (state.src === 'camera') ? 1024 : DRAW_RES;
  if(!_composeCv || _composeCv.width !== R){
    _composeCv = document.createElement('canvas'); _composeCv.width = _composeCv.height = R;
    _composeCtx = _composeCv.getContext('2d');
  }
  const c = _composeCtx;
  c.save();
  c.globalAlpha = 1;
  c.clearRect(0, 0, R, R);
  c.fillStyle = '#000000'; c.fillRect(0, 0, R, R);
  // 1. the working image underneath (cover-fitted into the square drawing space)
  if(_srcRaw){
    const sw = _srcRaw.w || R, sh = _srcRaw.h || R;
    const sc = Math.max(R / sw, R / sh), dw = sw * sc, dh = sh * sc;
    try { c.drawImage(_srcRaw.source, (R - dw) / 2, (R - dh) / 2, dw, dh); } catch(_){}
  }
  // 2. the drawing background at its own opacity: 1 hides the image, 0 lets it through
  const a = (state.drawBgA == null ? 1 : state.drawBgA);
  if(a > 0.001){ c.globalAlpha = a; c.fillStyle = state.drawBg || '#000000'; c.fillRect(0, 0, R, R); c.globalAlpha = 1; }
  c.restore();
  // 3. the strokes on top
  renderStrokes(c, strokes, R, null);
  uploadTexture(_composeCv, R, R);
}

/* ================= source generators (probes) ================= */
function srand(seed){
  let a = (Math.floor(seed * 1e6) >>> 0) || 1;
  return function(){
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

function _hslRGB(h, s, l){
  h = (((h % 360) + 360) % 360) / 360; s /= 100; l /= 100;
  const q = l < 0.5 ? l*(1+s) : l+s-l*s, p = 2*l - q;
  const hk = t => { t = (t%1+1)%1; if(t<1/6) return p+(q-p)*6*t; if(t<1/2) return q; if(t<2/3) return p+(q-p)*(2/3-t)*6; return p; };
  return [Math.round(hk(h+1/3)*255), Math.round(hk(h)*255), Math.round(hk(h-1/3)*255)];
}
function genGrid(x, s, R, P){
  const sc=P?P.scale:1, hu=P?P.hue:0, vv=P?P.v:0.5;
  x.fillStyle = '#f4f1ea'; x.fillRect(0,0,s,s);
  const quad = [[210,0,0],[40,s/2,0],[150,0,s/2],[320,s/2,s/2]];
  x.globalAlpha = 0.55;
  quad.forEach(([h,px,py])=>{ x.fillStyle = `hsl(${(((h+hu)%360)+360)%360},55%,82%)`; x.fillRect(px,py,s/2,s/2); });
  x.globalAlpha = 1;
  const line=(x1,y1,x2,y2)=>{ x.beginPath(); x.moveTo(x1,y1); x.lineTo(x2,y2); x.stroke(); };
  const fine=Math.max(4,Math.round(32*sc)), heavy=Math.max(2,Math.round(8*sc));
  x.strokeStyle=`rgba(60,80,110,${(0.10+0.30*vv).toFixed(3)})`; x.lineWidth=1;
  for(let i=0;i<=fine;i++){ const p=i*s/fine; line(p,0,p,s); line(0,p,s,p); }
  x.strokeStyle=`rgba(40,58,88,${(0.20+0.45*vv).toFixed(3)})`; x.lineWidth=2;
  for(let i=0;i<=heavy;i++){ const p=i*s/heavy; line(p,0,p,s); line(0,p,s,p); }
  x.lineWidth=5; x.strokeStyle='#c0392b'; line(0,s/2,s,s/2);
  x.strokeStyle='#2b5fc0'; line(s/2,0,s/2,s);
  x.strokeStyle='#0e7d6d'; x.lineWidth=4; x.beginPath(); x.arc(s/2,s/2,s*0.25,0,7); x.stroke();
  x.setLineDash([10,8]); x.beginPath(); x.arc(s/2,s/2,s*0.375,0,7); x.stroke(); x.setLineDash([]);
  x.fillStyle='#1b2333'; x.beginPath(); x.arc(s/2,s/2,8,0,7); x.fill();
}
function genPolar(x, s, R, P){
  const sc=P?P.scale:1, hu=P?P.hue:0, vv=P?P.v:0.5;
  const cx=s/2, cy=s/2, Rr=s*0.75, sat=Math.round(35+50*vv);
  for(let a=0;a<360;a++){
    x.fillStyle=`hsl(${(((a+hu)%360)+360)%360},${sat}%,55%)`;
    x.beginPath(); x.moveTo(cx,cy); x.arc(cx,cy,Rr,(a-90)*Math.PI/180,(a-88.85)*Math.PI/180); x.fill();
  }
  const rings=Math.max(3,Math.round(12*sc));
  x.strokeStyle='rgba(10,12,22,0.6)';
  for(let i=1;i<=rings;i++){ x.lineWidth=(i%4===0)?4:1.5; x.beginPath(); x.arc(cx,cy,i*(Rr/rings),0,7); x.stroke(); }
  const spokeStep=Math.max(5,Math.round(15/sc));
  for(let a=0;a<360;a+=spokeStep){
    const heavy=a%90===0;
    x.strokeStyle=heavy?'rgba(255,255,255,0.9)':'rgba(10,12,22,0.5)'; x.lineWidth=heavy?4:1.5;
    x.beginPath(); x.moveTo(cx,cy); x.lineTo(cx+Rr*Math.cos((a-90)*Math.PI/180), cy+Rr*Math.sin((a-90)*Math.PI/180)); x.stroke();
  }
  x.fillStyle='#fff'; x.beginPath(); x.arc(cx,cy,10,0,7); x.fill();
}
function genChecker(x, s, R, P){
  const sc=P?P.scale:1, hu=P?P.hue:0, vv=P?P.v:0.5;
  const hues=[210,40,150,320], n=Math.max(2,Math.round(8*sc));
  const dl=Math.round(18+22*(1-vv)), ll=Math.round(58+24*vv);
  for(let j=0;j<n;j++) for(let i=0;i<n;i++){
    const qi=(i<n/2?0:1)+(j<n/2?0:2), dark=(i+j)%2===0;
    x.fillStyle=`hsl(${(((hues[qi]+hu)%360)+360)%360},55%,${dark?dl:ll}%)`;
    x.fillRect(i*s/n,j*s/n,s/n,s/n);
  }
  x.strokeStyle='rgba(255,255,255,0.85)'; x.lineWidth=3;
  x.beginPath(); x.moveTo(s/2,0); x.lineTo(s/2,s); x.moveTo(0,s/2); x.lineTo(s,s/2); x.stroke();
  const arrow=(cx,cy,ang)=>{ x.save(); x.translate(cx,cy); x.rotate(ang);
    x.strokeStyle='#fff'; x.fillStyle='#fff'; x.lineWidth=8; x.lineCap='round';
    x.beginPath(); x.moveTo(-s*0.07,0); x.lineTo(s*0.06,0); x.stroke();
    x.beginPath(); x.moveTo(s*0.06,-s*0.035); x.lineTo(s*0.11,0); x.lineTo(s*0.06,s*0.035); x.closePath(); x.fill(); x.restore(); };
  arrow(s*0.25,s*0.25,-3*Math.PI/4); arrow(s*0.75,s*0.25,-Math.PI/4);
  arrow(s*0.25,s*0.75,3*Math.PI/4); arrow(s*0.75,s*0.75,Math.PI/4);
}
function genPlasma(x, s, R, P){
  const sc=P?P.scale:1, hu=P?P.hue:0, vv=P?P.v:0.5;
  const oct=4, base=Math.max(2,Math.round(4*sc)), lat=[];
  for(let o=0;o<oct;o++){ const n=(1<<o)*base+1; const g=new Float32Array(n*n); for(let i=0;i<n*n;i++) g[i]=R(); lat.push({n,g}); }
  const sm=t=>t*t*(3-2*t);
  const val=(o,u,v)=>{ const {n,g}=lat[o]; const X=u*(n-1),Y=v*(n-1); const xi=Math.min(n-2,X|0),yi=Math.min(n-2,Y|0);
    const fx=sm(X-xi),fy=sm(Y-yi); const a=g[yi*n+xi],b=g[yi*n+xi+1],c=g[(yi+1)*n+xi],e=g[(yi+1)*n+xi+1];
    return a+(b-a)*fx+(c-a)*fy+(a-b-c+e)*fx*fy; };
  const ph=R()+hu/360, con=0.7+1.3*vv;
  const img=x.createImageData(s,s), d=img.data, pal=(t,c,dd)=>0.5+0.5*Math.cos(6.28318*(c*t+dd));
  let p=0;
  for(let y=0;y<s;y++){ const v=y/s;
    for(let xx=0;xx<s;xx++){ const u=xx/s; let t=0,amp=0.5,tot=0;
      for(let o=0;o<oct;o++){ t+=val(o,u,v)*amp; tot+=amp; amp*=0.55; } t/=tot; t=0.5+(t-0.5)*con;
      d[p++]=255*pal(t,1.0,ph); d[p++]=255*pal(t,0.9,ph+0.18); d[p++]=255*pal(t,0.8,ph+0.38); d[p++]=255; } }
  x.putImageData(img,0,0);
}
function genOrbs(x, s, R, P){
  const sc=P?P.scale:1, hu=P?P.hue:0, vv=P?P.v:0.5;
  const g=x.createLinearGradient(0,0,s,s), h0=((R()*360+hu)%360+360)%360;
  g.addColorStop(0,`hsl(${h0},45%,16%)`); g.addColorStop(0.5,`hsl(${(h0+90)%360},40%,28%)`); g.addColorStop(1,`hsl(${(h0+200)%360},55%,45%)`);
  x.fillStyle=g; x.fillRect(0,0,s,s);
  const n=Math.max(2,Math.round(8*sc)), light=Math.round(55+25*vv);
  for(let i=0;i<n;i++){ const px=R()*s,py=R()*s,r=s*(0.08+R()*0.22)/Math.sqrt(sc), hue=(h0+R()*220)%360;
    const rg=x.createRadialGradient(px,py,r*0.1,px,py,r);
    rg.addColorStop(0,`hsla(${hue},85%,${light}%,0.85)`); rg.addColorStop(1,'hsla(0,0%,0%,0)');
    x.fillStyle=rg; x.beginPath(); x.arc(px,py,r,0,7); x.fill(); }
  x.strokeStyle='rgba(255,255,255,0.5)'; x.lineWidth=5;
  x.beginPath(); x.arc(s*(0.3+R()*0.4),s*(0.3+R()*0.4),s*(0.1+R()*0.12),R()*3,3+R()*3); x.stroke();
}
function genRings(x, s, R, P){
  const sc=P?P.scale:1, hu=P?P.hue:0, vv=P?P.v:0.5;
  const rings=Math.max(3,Math.round(10*sc)), cx=s/2, cy=s/2, maxR=Math.hypot(cx,cy);
  const img=x.createImageData(s,s), d=img.data; let p=0;
  for(let y=0;y<s;y++){ const dy=y-cy;
    for(let xx=0;xx<s;xx++){ const dx=xx-cx; const t=Math.sqrt(dx*dx+dy*dy)/maxR*rings; const f=t-Math.floor(t);
      const soft=0.5+0.5*Math.cos(f*6.28318), hard=f<0.5?1:0, band=soft*(1-vv)+hard*vv;
      const hue=hu+Math.floor(t)*24; const rgb=_hslRGB(hue,62,22+52*band);
      d[p++]=rgb[0]; d[p++]=rgb[1]; d[p++]=rgb[2]; d[p++]=255; } }
  x.putImageData(img,0,0);
}
function genStripes(x, s, R, P){
  const sc=P?P.scale:1, hu=P?P.hue:0, vv=P?P.v:0.5;
  const count=Math.max(2,Math.round(12*sc)), ang=vv*Math.PI, ca=Math.cos(ang), sa=Math.sin(ang);
  const img=x.createImageData(s,s), d=img.data; let p=0;
  for(let y=0;y<s;y++) for(let xx=0;xx<s;xx++){
    const u=(xx*ca+y*sa)/s, idx=u*count, cell=Math.floor(idx), f=idx-cell;
    const hue=hu+cell*(360/count), shade=42+24*Math.sin(f*6.28318);
    const rgb=_hslRGB(hue,60,shade); d[p++]=rgb[0]; d[p++]=rgb[1]; d[p++]=rgb[2]; d[p++]=255;
  }
  x.putImageData(img,0,0);
}
function genWaves(x, s, R, P){
  const sc=P?P.scale:1, hu=P?P.hue:0, vv=P?P.v:0.5;
  const f=6.28318*(1+4*sc)/s, mix=vv;
  const img=x.createImageData(s,s), d=img.data; let p=0;
  for(let y=0;y<s;y++) for(let xx=0;xx<s;xx++){
    const w=Math.sin(xx*f)+Math.sin(y*f)+mix*Math.sin((xx+y)*f*0.7)+(1-mix)*Math.sin(Math.hypot(xx-s/2,y-s/2)*f*1.3);
    const t=(w+3)/6, hue=hu+t*140, rgb=_hslRGB(hue,58,34+32*t);
    d[p++]=rgb[0]; d[p++]=rgb[1]; d[p++]=rgb[2]; d[p++]=255;
  }
  x.putImageData(img,0,0);
}
function genVoronoi(x, s, R, P){
  const sc=P?P.scale:1, hu=P?P.hue:0, vv=P?P.v:0.5;
  const G=Math.max(2,Math.round(6*sc)), cell=s/G;
  const fx=new Float32Array(G*G), fy=new Float32Array(G*G), fh=new Float32Array(G*G);
  for(let j=0;j<G;j++) for(let i=0;i<G;i++){ const k=j*G+i; fx[k]=(i+R())*cell; fy[k]=(j+R())*cell; fh[k]=hu+R()*300; }
  const img=x.createImageData(s,s), d=img.data; let p=0;
  for(let y=0;y<s;y++){ const cj=Math.min(G-1,y/cell|0);
    for(let xx=0;xx<s;xx++){ const ci=Math.min(G-1,xx/cell|0);
      let d1=1e12,d2=1e12,best=0;
      for(let jj=-1;jj<=1;jj++) for(let ii=-1;ii<=1;ii++){ const gi=ci+ii,gj=cj+jj; if(gi<0||gj<0||gi>=G||gj>=G) continue;
        const k=gj*G+gi, ddx=xx-fx[k], ddy=y-fy[k], dd=ddx*ddx+ddy*ddy;
        if(dd<d1){ d2=d1; d1=dd; best=k; } else if(dd<d2){ d2=dd; } }
      const e=Math.min(1,(Math.sqrt(d2)-Math.sqrt(d1))/(cell*0.5));
      const baseL=28+40*(((best*2654435761)>>>0)%1000/1000), L=baseL*(1-vv*(1-e));
      const rgb=_hslRGB(fh[best],55,Math.max(6,Math.min(82,L)));
      d[p++]=rgb[0]; d[p++]=rgb[1]; d[p++]=rgb[2]; d[p++]=255; } }
  x.putImageData(img,0,0);
}
function genTruchet(x, s, R, P){
  const sc=P?P.scale:1, hu=P?P.hue:0, vv=P?P.v:0.5;
  const G=Math.max(2,Math.round(8*sc)), cell=s/G, lw=cell*(0.12+0.30*vv);
  x.fillStyle=`hsl(${(((hu+20)%360)+360)%360},40%,16%)`; x.fillRect(0,0,s,s);
  x.strokeStyle=`hsl(${((hu%360)+360)%360},70%,62%)`; x.lineWidth=lw; x.lineCap='round';
  for(let j=0;j<G;j++) for(let i=0;i<G;i++){ const ox=i*cell, oy=j*cell, r=cell/2;
    x.beginPath();
    if(R()<0.5){ x.arc(ox,oy,r,0,Math.PI/2); x.moveTo(ox+cell,oy+cell); x.arc(ox+cell,oy+cell,r,Math.PI,Math.PI*1.5); }
    else { x.arc(ox+cell,oy,r,Math.PI/2,Math.PI); x.moveTo(ox,oy+cell); x.arc(ox,oy+cell,r,Math.PI*1.5,Math.PI*2); }
    x.stroke();
  }
}
function genHalftone(x, s, R, P){
  const sc=P?P.scale:1, hu=P?P.hue:0, vv=P?P.v:0.5;
  const G=Math.max(3,Math.round(18*sc)), cell=s/G, rmax=cell*0.5*(0.4+0.9*vv);
  x.fillStyle=`hsl(${(((hu+180)%360)+360)%360},30%,14%)`; x.fillRect(0,0,s,s);
  for(let j=0;j<G;j++) for(let i=0;i<G;i++){ const cx=(i+0.5)*cell, cy=(j+0.5)*cell;
    const t=(Math.sin((i/G)*6.28318)+Math.cos((j/G)*6.28318)+2)/4, r=rmax*(0.35+0.65*t);
    const hue=hu+(i+j)*(180/G); x.fillStyle=`hsl(${((hue%360)+360)%360},70%,${Math.round(45+20*t)}%)`;
    x.beginPath(); x.arc(cx,cy,r,0,7); x.fill();
  }
}

// a real picture to try things on: the lake with two balloons
function genLake(x, s){
  const p = samplePicture(s, s);
  x.putImageData(new ImageData(p.data, p.width, p.height), 0, 0);
}
const GENS = {
  lake:     {seeded: false, fn: genLake},
  grid:     {seeded: false, fn: genGrid},
  polar:    {seeded: false, fn: genPolar},
  checker:  {seeded: false, fn: genChecker},
  plasma:   {seeded: true,  fn: genPlasma},
  orbs:     {seeded: true,  fn: genOrbs},
  rings:    {seeded: false, fn: genRings},
  stripes:  {seeded: false, fn: genStripes},
  waves:    {seeded: false, fn: genWaves},
  voronoi:  {seeded: true,  fn: genVoronoi},
  truchet:  {seeded: true,  fn: genTruchet},
  halftone: {seeded: false, fn: genHalftone},
};

/* ================= drawing (spline source) ================= */
const DRAW_RES = 2048;                       // strokes re-raster here: crisp at export sizes
let drawCv = null, drawCtx = null, curStroke = null, drawDirty = false;
function drawCanvas(){
  if(!drawCv){ drawCv = document.createElement('canvas'); drawCv.width = drawCv.height = DRAW_RES; drawCtx = drawCv.getContext('2d'); }
  return drawCv;
}
function drawRebuild(){
  refreshSourceTexture();
  drawDirty = false;
  const s = strokeStats(state.strokes);
  const el = $('drawStats'); if(el) el.textContent = s.strokes + ' stroke' + (s.strokes === 1 ? '' : 's') + ' \u00b7 ' + s.points + ' pts';
  const sel = $('drawSel');
  if(sel) sel.textContent = (selPath >= 0 && state.strokes[selPath])
    ? ('line ' + (selPath + 1) + '/' + state.strokes.length + ' \u00b7 ' + state.strokes[selPath].pts.length + ' nodes \u00b7 curve ' + (+state.strokes[selPath].tension).toFixed(2))
    : (state.strokes.length + ' line' + (state.strokes.length === 1 ? '' : 's') + ' \u00b7 none selected');
  renderLineList();
  drawOverlayPaint();
}
function drawRect(){
  // photo() maps a square source with COVER semantics: it fills the canvas and crops the
  // long axis. The preview has to use the same mapping or strokes land in the wrong place.
  const r = canvas.getBoundingClientRect();
  const s = Math.max(r.width, r.height);
  return { x: r.left + (r.width - s) / 2, y: r.top + (r.height - s) / 2, s, r };
}
function drawNorm(e){ const d = drawRect(); return [ (e.clientX - d.x) / d.s, (e.clientY - d.y) / d.s ]; }
function drawOverlayPaint(){
  const ov = $('drawOverlay'); if(!ov) return;
  if(!state.drawMode){ ov.style.display = 'none'; return; }
  const d = drawRect(), dpr = window.devicePixelRatio || 1;
  ov.style.display = 'block';
  ov.style.left = '0px'; ov.style.top = '0px';
  ov.style.width = d.r.width + 'px'; ov.style.height = d.r.height + 'px';
  const cw = Math.max(4, Math.round(d.r.width * dpr)), ch = Math.max(4, Math.round(d.r.height * dpr));
  if(ov.width !== cw || ov.height !== ch){ ov.width = cw; ov.height = ch; }
  const c = ov.getContext('2d');
  c.clearRect(0, 0, cw, ch);
  const S = d.s * dpr, ox = (d.x - d.r.left) * dpr, oy = (d.y - d.r.top) * dpr;
  if(state.drawGuide){
    // FLAT view: exactly what the stack is being fed — image, bg at its opacity, strokes
    c.fillStyle = '#000000'; c.fillRect(0, 0, cw, ch);
    if(_srcRaw){
      const sw = _srcRaw.w || 1, sh = _srcRaw.h || 1;
      const sc = Math.max(S / sw, S / sh), dw = sw * sc, dh = sh * sc;
      try { c.drawImage(_srcRaw.source, ox + (S - dw) / 2, oy + (S - dh) / 2, dw, dh); } catch(_){}
    }
    const a = (state.drawBgA == null ? 1 : state.drawBgA);
    if(a > 0.001){ c.save(); c.globalAlpha = a; c.fillStyle = state.drawBg || '#000000'; c.fillRect(0, 0, cw, ch); c.restore(); }
    c.save(); c.translate(ox, oy); renderStrokes(c, state.strokes, S, null); c.restore();
  }
  c.save(); c.translate(ox, oy); drawNodesOverlay(c, S); c.restore();
}
// ---- node (pen) editing: a straight line you then bend with draggable points ----
let selPath = -1, dragNode = -1, nodeMoved = false;
const NODE_TOL = 0.022;                     // pick radius in normalised units
function nodePaths(){ return state.strokes; }
function drawNodesOverlay(c, px){
  if(state.drawTool !== 'node' || !state.drawMode) return;
  const paths = nodePaths();
  for(let pi = 0; pi < paths.length; pi++){
    const st = paths[pi]; if(!st.pts || st.pts.length < 1) continue;
    const active = (pi === selPath);
    for(let i = 0; i < st.pts.length; i++){
      const x = st.pts[i][0] * px, y = st.pts[i][1] * px;
      const r = Math.max(3, px * (active ? 0.009 : 0.006));
      c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2);
      c.fillStyle = active ? (i === dragNode ? '#ffd479' : '#8ab8ff') : 'rgba(150,180,220,0.55)';
      c.fill();
      c.lineWidth = Math.max(1, px * 0.0018); c.strokeStyle = 'rgba(8,12,18,0.85)'; c.stroke();
    }
  }
}
function nodePointerDown(e){
  const p = drawNorm(e);
  const paths = nodePaths();
  // 1) grab an existing node?
  for(let pi = paths.length - 1; pi >= 0; pi--){
    const hit = nearestNode(paths[pi].pts, p[0], p[1], NODE_TOL);
    if(hit >= 0){
      if(e.altKey || e.button === 2){                 // alt-click removes a node
        if(paths[pi].pts.length > 2){ paths[pi].pts.splice(hit, 1); }
        else { paths.splice(pi, 1); selPath = -1; }
        drawRebuild(); pushHistory(); return true;
      }
      selPath = pi; dragNode = hit; nodeMoved = false; _dragPrev = p; pullStyleFrom(paths[pi]); syncDrawSel(); renderLineList(); return true;
    }
  }
  // 2) click ON a line -> insert a node there and start dragging it
  for(let pi = paths.length - 1; pi >= 0; pi--){
    if(paths[pi].pts.length < 2) continue;
    const on = nearestOnPath(paths[pi].pts, paths[pi].tension, p[0], p[1]);
    if(on && on.dist < NODE_TOL){
      paths[pi].pts.splice(on.seg + 1, 0, [on.x, on.y]);
      selPath = pi; dragNode = on.seg + 1; nodeMoved = false;
      drawRebuild(); syncDrawSel(); return true;
    }
  }
  // 3) empty space -> begin a new straight line (drag out its far end)
  const st = newStroke(currentStyle());
  const sp = snapPt(p[0], p[1]);
  st.pts = [[sp[0], sp[1]], [sp[0], sp[1]]];
  paths.push(st);
  selPath = paths.length - 1; dragNode = 1; nodeMoved = false;
  drawRebuild(); syncDrawSel(); return true;
}
let _dragPrev = null;
function nodePointerMove(e){
  if(dragNode < 0 || selPath < 0) return false;
  const p = drawNorm(e);
  const st = nodePaths()[selPath]; if(!st){ dragNode = -1; return false; }
  if(e.shiftKey && _dragPrev){                     // shift-drag moves the whole line
    const dx = p[0] - _dragPrev[0], dy = p[1] - _dragPrev[1];
    st.pts = st.pts.map(q => [Math.max(0, Math.min(1, q[0] + dx)), Math.max(0, Math.min(1, q[1] + dy))]);
  } else {
    const s = snapPt(Math.max(0, Math.min(1, p[0])), Math.max(0, Math.min(1, p[1])));
    st.pts[dragNode] = [s[0], s[1]];
  }
  _dragPrev = p;
  nodeMoved = true; drawDirty = true; drawRebuild();
  return true;
}
function nodePointerUp(){
  if(dragNode < 0) return false;
  const st = nodePaths()[selPath];
  // a click with no drag on a brand-new line leaves a zero-length stub — drop it
  if(st && st.pts.length === 2 && !nodeMoved){
    const a = st.pts[0], b = st.pts[1];
    if(Math.hypot(a[0]-b[0], a[1]-b[1]) < 0.005){ nodePaths().splice(selPath, 1); selPath = -1; }
  }
  dragNode = -1; _dragPrev = null; drawRebuild(); pushHistory(); return true;
}
// Curve applies to the SELECTED path; with nothing selected it sets the default for new lines.
function applyTension(){
  const v = state.drawTension;
  if(selPath >= 0 && state.strokes[selPath]) state.strokes[selPath].tension = v;
  drawRebuild();
}
function syncDrawSel(){
  // reflect the selected path's own curve value in the slider
  const st = (selPath >= 0) ? state.strokes[selPath] : null;
  if(st && st.tension != null){
    state.drawTension = st.tension;
    const el = $('drawTension'); if(el) el.value = st.tension;
    const lab = $('drawTensionV'); if(lab) lab.textContent = (+st.tension).toFixed(2);
  }
  const info = $('drawSel');
  if(info) info.textContent = (selPath >= 0 && state.strokes[selPath])
    ? ('line ' + (selPath + 1) + '/' + state.strokes.length + ' \u00b7 ' + state.strokes[selPath].pts.length + ' nodes \u00b7 curve ' + (+state.strokes[selPath].tension).toFixed(2))
    : (state.strokes.length + ' line' + (state.strokes.length === 1 ? '' : 's') + ' \u00b7 none selected');
}
function selStroke(){ return (selPath >= 0) ? state.strokes[selPath] : null; }
// Style controls act on the selected line when there is one, else set the default for new lines.
function applyStyle(patch){
  const st = selStroke();
  if(st){ Object.assign(st, patch); drawRebuild(); pushHistory(); }
}
function currentStyle(){
  return {
    color: state.drawColor, width: state.drawW, alpha: state.drawA, tension: state.drawTension,
    closed: !!state.drawClosed,
    color2: state.drawColor2 || null,
    brush: state.drawBrush, taper: state.drawTaper,
    fill: state.drawFill ? { color: state.drawFillColor, color2: state.drawFillColor2 || null, angle: state.drawFillAngle } : null,
    sym: { mode: state.drawSymMode, k: state.drawSymK },
  };
}
function pullStyleFrom(st){
  if(!st) return;
  state.drawColor = st.color; state.drawW = st.width; state.drawA = st.alpha;
  state.drawTension = st.tension; state.drawClosed = st.closed ? 1 : 0;
  state.drawColor2 = st.color2 || ''; state.drawBrush = st.brush || 'solid'; state.drawTaper = st.taper || 0;
  state.drawFill = st.fill ? 1 : 0;
  if(st.fill){ state.drawFillColor = st.fill.color; state.drawFillColor2 = st.fill.color2 || ''; state.drawFillAngle = st.fill.angle || 0; }
  if(st.sym){ state.drawSymMode = st.sym.mode || 'none'; state.drawSymK = st.sym.k || 6; }
  syncUI();
}
// whole-path transforms
function xformSel(fn){
  const st = selStroke(); if(!st){ toast('select a line first'); return; }
  const b = bbox(st.pts);
  st.pts = st.pts.map(p => { const q = fn(p[0], p[1], b); return [Math.max(0, Math.min(1, q[0])), Math.max(0, Math.min(1, q[1]))]; });
  drawRebuild(); pushHistory();
}
function moveSel(dx, dy){ xformSel((x, y) => [x + dx, y + dy]); }
function rotateSel(deg){ const a = deg * Math.PI/180, c = Math.cos(a), s = Math.sin(a);
  xformSel((x, y, b) => { const dx = x - b.cx, dy = y - b.cy; return [b.cx + dx*c - dy*s, b.cy + dx*s + dy*c]; }); }
function scaleSel(f){ xformSel((x, y, b) => [b.cx + (x - b.cx)*f, b.cy + (y - b.cy)*f]); }
function flipSel(ax){ xformSel((x, y, b) => ax === 'x' ? [2*b.cx - x, y] : [x, 2*b.cy - y]); }
function orderSel(dir){
  if(selPath < 0) { toast('select a line first'); return; }
  const to = selPath + dir;
  if(to < 0 || to >= state.strokes.length) return;
  const [s] = state.strokes.splice(selPath, 1);
  state.strokes.splice(to, 0, s); selPath = to;
  drawRebuild(); pushHistory();
}
// freehand -> editable nodes
function convertSel(){
  const st = selStroke(); if(!st){ toast('select a line first'); return; }
  const before = st.pts.length;
  st.pts = simplify(st.pts, 0.008);
  drawRebuild(); pushHistory();
  toast('converted: ' + before + ' pts \u2192 ' + st.pts.length + ' nodes');
}
function convertAllFreehand(){
  let tot = 0;
  for(const s of state.strokes){ if(s.pts.length > 12){ const b = s.pts.length; s.pts = simplify(s.pts, 0.008); tot += b - s.pts.length; } }
  drawRebuild(); pushHistory(); toast(tot ? ('simplified \u2212' + tot + ' pts') : 'nothing to simplify');
}
// primitives
function addPrimitive(kind){
  const parts = primitive(kind, { n: state.drawSymK, turns: 3 });
  for(const p of parts){
    const st = newStroke(currentStyle());
    st.pts = p.pts.map(q => [q[0], q[1]]);
    st.closed = p.closed; st.tension = p.tension;
    state.strokes.push(st);
  }
  selPath = state.strokes.length - 1; dragNode = -1;
  drawRebuild(); syncDrawSel(); pushHistory();
  toast(kind + ' added \u2014 drag its nodes to warp it');
}
// snapping
function snapPt(x, y){
  if(!state.drawSnap) return [x, y];
  const g = Math.max(2, state.drawSnapGrid | 0);
  return [Math.round(x * g) / g, Math.round(y * g) / g];
}
// ---- text as editable vector paths ----
// No glyph-outline API exists in browsers, so the text is rasterised to a mask,
// its contours traced (marching squares) and simplified into draggable nodes.
function addTextPaths(){
  const txt = (state.textStr || '').trim();
  if(!txt){ toast('type some text first'); return; }
  const R = 640;                                     // mask resolution: detail vs speed
  const cv = document.createElement('canvas'); cv.width = cv.height = R;
  const c = cv.getContext('2d', { willReadFrequently: true });
  c.fillStyle = '#000'; c.fillRect(0, 0, R, R);
  c.fillStyle = '#fff';
  c.textAlign = 'center'; c.textBaseline = 'middle';
  if('letterSpacing' in c) c.letterSpacing = (state.textSpace * R * 0.02).toFixed(2) + 'px';
  const weight = state.textBold ? '800' : '400';
  let size = R * 0.42 * state.textSize;
  c.font = weight + ' ' + size + 'px ' + state.textFont;
  // shrink to fit the frame
  let w = c.measureText(txt).width;
  const maxW = R * 0.88;
  if(w > maxW){ size *= maxW / w; c.font = weight + ' ' + size + 'px ' + state.textFont; }
  c.fillText(txt, R / 2, R / 2);

  const d = c.getImageData(0, 0, R, R).data;
  const mask = new Uint8Array(R * R);
  for(let i = 0; i < R * R; i++) mask[i] = d[i * 4] > 128 ? 1 : 0;

  const loops = contoursFromMask(mask, R, R);
  if(!loops.length){ toast('no outlines found \u2014 try a bigger size'); return; }
  const marked = markHoles(loops);
  const eps = Math.max(0.0008, state.textDetail);
  let added = 0, pts = 0;
  for(const lp of marked){
    if(lp.area < 12) continue;                        // drop specks
    const norm = lp.pts.map(p => [p[0] / R, p[1] / R]);
    const simp = simplify(norm, eps);
    if(simp.length < 3) continue;
    const st = newStroke(currentStyle());
    st.pts = simp; st.closed = true;
    // a hole punched in a filled letter gets the background colour so 'o' reads correctly
    if(st.fill && lp.hole) st.fill = { color: state.drawBg || '#000000', color2: null, angle: 0 };
    state.strokes.push(st);
    added++; pts += simp.length;
  }
  selPath = state.strokes.length - 1; dragNode = -1;
  drawRebuild(); syncDrawSel(); pushHistory();
  toast('added ' + added + ' path' + (added === 1 ? '' : 's') + ' \u00b7 ' + pts + ' nodes \u2014 drag them to warp the letters');
}

// ---- line list: a mini view of every path, click to select ----
const LT = 46;
function selectLine(i){
  selPath = i; dragNode = -1;
  pullStyleFrom(state.strokes[i]);
  syncDrawSel(); renderLineList(); drawOverlayPaint();
}
function renderLineList(){
  const host = $('lineList'); if(!host) return;
  if(dragNode >= 0 || curStroke) return;        // don't rebuild thumbnails mid-drag
  host.innerHTML = '';
  if(!state.strokes.length){
    host.innerHTML = '<div class="ll-empty">no lines yet \u2014 drag on the canvas to make one</div>';
    return;
  }
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  state.strokes.forEach((st, i)=>{
    const row = document.createElement('div');
    row.className = 'll-row' + (i === selPath ? ' sel' : '');
    const cv = document.createElement('canvas');
    cv.className = 'll-thumb';
    cv.width = cv.height = Math.round(LT * dpr);
    cv.style.width = cv.style.height = LT + 'px';
    const c = cv.getContext('2d');
    c.fillStyle = state.drawBg || '#000'; c.fillRect(0, 0, cv.width, cv.height);
    const thumb = Object.assign({}, st, { width: Math.max(st.width, 0.022) });
    renderStrokes(c, [thumb], cv.width, null);   // frame space: the thumb shows WHERE it sits
    const meta = document.createElement('div');
    meta.className = 'll-meta';
    const badges = [];
    if(st.closed) badges.push('closed');
    if(st.fill) badges.push('fill');
    if(st.sym && st.sym.mode !== 'none') badges.push(st.sym.mode === 'radial' ? ('radial ' + (st.sym.k || 6)) : 'mirror');
    if(st.brush && st.brush !== 'solid') badges.push(st.brush);
    if(st.taper > 0) badges.push('taper');
    meta.innerHTML = '<span class="ll-name">line ' + (i + 1) + '</span>' +
      '<span class="ll-sub">' + st.pts.length + ' nodes \u00b7 curve ' + (+st.tension).toFixed(2) + '</span>' +
      (badges.length ? '<span class="ll-badges">' + badges.join(' \u00b7 ') + '</span>' : '');
    const sw = document.createElement('span');
    sw.className = 'll-swatch'; sw.style.background = st.color;
    const del = document.createElement('button');
    del.className = 'll-del'; del.innerHTML = '&#10005;'; del.title = 'Delete this line';
    del.addEventListener('click', e=>{ e.stopPropagation();
      state.strokes.splice(i, 1);
      if(selPath === i) selPath = -1; else if(selPath > i) selPath--;
      drawRebuild(); syncDrawSel(); pushHistory();
    });
    row.append(cv, meta, sw, del);
    row.addEventListener('click', ()=> selectLine(i));
    host.appendChild(row);
  });
  const selRow = host.querySelector('.ll-row.sel');
  if(selRow && selRow.scrollIntoView) selRow.scrollIntoView({ block: 'nearest' });
}
let drawClip = null;
function drawCopy(){
  if(selPath < 0 || !state.strokes[selPath]){ toast('select a line first (click one of its nodes)'); return; }
  drawClip = JSON.parse(JSON.stringify(state.strokes[selPath]));
  toast('line copied');
}
function drawPaste(off){
  if(!drawClip){ toast('nothing copied yet'); return; }
  const c = JSON.parse(JSON.stringify(drawClip));
  const d = (off == null ? 0.04 : off);
  c.pts = c.pts.map(p => [Math.max(0, Math.min(1, p[0] + d)), Math.max(0, Math.min(1, p[1] + d))]);
  state.strokes.push(c);
  selPath = state.strokes.length - 1; dragNode = -1;
  drawRebuild(); syncDrawSel(); pushHistory();
  toast('pasted \u2014 drag its nodes to edit');
}
function drawDuplicate(){
  if(selPath < 0 || !state.strokes[selPath]){ toast('select a line first'); return; }
  const keep = drawClip;
  drawClip = JSON.parse(JSON.stringify(state.strokes[selPath]));
  drawPaste(0.04);
  drawClip = keep || drawClip;
}
function drawDeleteSel(){
  if(selPath < 0 || !state.strokes[selPath]){ toast('select a line first'); return; }
  state.strokes.splice(selPath, 1); selPath = -1; dragNode = -1;
  drawRebuild(); syncDrawSel(); pushHistory();
}

function drawBegin(e){
  curStroke = newStroke(currentStyle());
  const p = drawNorm(e); addPoint(curStroke, p[0], p[1], true);
  state.strokes.push(curStroke); drawDirty = true;
}
function drawExtend(e){ if(!curStroke) return; const p = drawNorm(e); if(addPoint(curStroke, p[0], p[1])) drawDirty = true; }
function drawEnd(){ if(!curStroke) return; curStroke = null; drawRebuild(); pushHistory(); }
function drawUndo(){ if(!state.strokes.length){ toast('nothing to undo'); return; } state.strokes.pop(); drawRebuild(); pushHistory(); }
function drawClear(){ if(!state.strokes.length) return; state.strokes = []; drawRebuild(); pushHistory(); toast('drawing cleared'); }

function applySource(){
  if(state.src === 'draw') state.src = _preDrawSrc || 'orbs';   // legacy: drawing is an overlay now
  if(state.src === 'user' && !_srcRaw){ state.src = 'orbs'; const ss = $('srcSel'); if(ss) ss.value = 'orbs'; }
  if(!GENS[state.src]) return;   // 'user': leave the loaded texture alone
  const s = 1024, cv = document.createElement('canvas');
  cv.width = cv.height = s;
  const ctx = cv.getContext('2d');
  GENS[state.src].fn(ctx, s, srand(state.seed), {scale: state.srcScale, hue: state.srcHue, v: state.srcVar});
  setImage(cv, s, s);
}

/* ================= state ================= */
function defaultOp(t){
  return { t, p: OPS[t].params.map(pr => pr[4]), o: [0, 0], rot: 0 };
}
const state = {
  rend: 0,
  stack: [],
  depth: 14, step: 0.72, twist: 8, flip: 1,
  shiftX: 0, shiftY: 0, zoom: 1,
  frame: 0.45, frameW: 0.035, tint: '#5d8f86', tintA: 0.30,
  hue: 0, chroma: 0, ripple: 0, vign: 0.35, grain: 0.06,
  drift: 0.15, pingpong: 0, spin: 0, wobble: 0, rot: 0,
  audioOn: 0, audioMode: 'mic', audioGain: 1.6, audioResp: 0.5, beatSens: 0.55,
  aroutes: [ {band:'bass',target:'zoom',amt:0.5}, {band:'treble',target:'twist',amt:0.5} ],
  exposure: 1, contrast: 1, sat: 1, warm: 0, posterize: 0, scan: 0,
  pulse: 0, sway: 0, hueCycle: 0,
  chanSplit: 0, chanSwap: 0, dropout: 0, dither: 0, noiseG: 0, interlace: 0,
  stutter: 0, jitter: 0, burst: 0, mosh: 0, rd: 0, mblur: 0,
  ifsOn: 0, ifsN: 5, ifsScale: 0.6, ifsRot: 0, ifsCx: 0, ifsCy: 0, ifsZ: 0,
  fluidOn: 0, fluidRes: 256, fluidDamp: 0.4, fluidFade: 0.6, fluidVort: 0.3, fluidIters: 20,
  fluidStir: 1.0, fluidStirScale: 3, fluidPtr: 0.6, fluidAud: 0, fluidInject: 0.6, fluidDye: 0, fluidSrc: 'ws', fluidPause: 0, fluidWind: 0, fluidWindDir: 0, fluidTilt: 0, fluidTiltGain: 1,
  strokes: [], drawMode: 0, drawColor: '#e8f2ff', drawW: 0.012, drawA: 1, drawBg: '#000000', drawGuide: 1,
  drawTool: 'node', drawTension: 1,
  drawClosed: 0, drawFill: 0, drawFillColor: '#2a3a5a', drawFillColor2: '', drawFillAngle: 0,
  drawColor2: '', drawGrad: 0, drawBrush: 'solid', drawTaper: 0,
  drawSymMode: 'none', drawSymK: 6, drawSnap: 0, drawSnapGrid: 12,
  drawBgA: 1,
  vidLoop: 1, vidRate: 1, vidMute: 1,
  caOn: 0, caRes: 256, caRule: 'Life', caRate: 8, caDecay: 0.9, caDensity: 0.32,
  caFromImage: 1, caMix: 0, caView: 2, caPause: 0, caImgFeed: 0.35, caAudio: 0, caSrc: 'img',
  textStr: '', textFont: 'sans-serif', textBold: 1, textSize: 1, textSpace: 0, textDetail: 0.004,
  cx: 0.5, cy: 0.5, seed: 7.13, aspect: 'free', fbAmt: 0.9, src: 'orbs',
  ccMode: 0, ccTint: '#ff5d7a',
  srcScale: 1, srcHue: 0, srcVar: 0.5
};
const defaults = JSON.parse(JSON.stringify(state));

const rendNotes = [
  'Facing mirrors: discrete panes scale toward the vanishing point. Depth = pane count.',
  'Continuous log-polar spiral. Twist shears the spiral; depth is infinite.',
  'Perspective raycast down an infinite mirrored box. Step = pane length, twist = spiral roll.',
  'Infinite mirrored pipe: cylindrical raycast down the bore. Step = pane length, twist = spiral roll.',
  'Parallel facing mirrors seen side-on: bands recede both directions. Step = band width, twist = skew.',
  'Optical feedback: every frame re-enters through the folds. Pull draws inward, Feedback sets persistence, glass applies per generation. Causal \u2014 loop recordings won\u2019t seam.',
  'Wallpaper tiling: the plane repeats in a rectangular grid. Tile size sets the cell, twist spins each cell, mirrored flips alternate cells.',
  'Kaleidoscope: reflected into N radial wedges with mirrored rings. Segments = wedge count, zoom scales, spin rotates.',
  'Sphere: the image wraps onto a rotating ball. Ball size scales it, spin turns the globe, shift scrolls the surface.',
  'Slit-scan: each column samples a different time slice, smearing motion diagonally across the frame. Time density = column rate, skew tilts the smear, drift/spin animate it.',
  'Poincaré disk: the hyperbolic disk model — the image crowds infinitely toward the rim. Ring density sets the recession rate, rotate spins it, drift scrolls inward.',
  'Hyperbolic tiling: a reflection group tessellates the disk (Escher “Circle Limit”). Sides sets the polygon order, rotate turns the pattern, drift drifts it.',
  'None \u2014 no renderer transform: the image is shown straight, with only your fold stack (and IFS / fluid) applied. Good for seeing exactly what the folds are doing, or for using Catoptron purely as a warp/grade tool.'
];

/* ================= presets (lite set uses operator indices 0\u201314) ================= */
const FACTORY = [
  {name:'Corridor',            d:{rend:0, stack:[], step:0.72, twist:8, depth:14}},
  {name:'Kaleido',             d:{rend:0, stack:[{t:0,p:[8,0]}], step:0.72, twist:8, depth:14}},
  {name:'Droste spiral',       d:{rend:1, stack:[], step:0.72, twist:12}},
  {name:'Mirror pipe',         d:{rend:3, stack:[], step:0.62, twist:4}},
  {name:'Infinity room',       d:{rend:2, stack:[], step:0.72, twist:0}},
  {name:'Between mirrors',     d:{rend:4, stack:[], step:0.7, twist:0}},
  {name:'Feedback well',       d:{rend:5, stack:[], step:0.6, twist:12}},
  {name:'Feedback mandala',    d:{rend:5, stack:[{t:0,p:[6,0]}], step:0.66, twist:8}},
  {name:'Shattered',           d:{rend:0, stack:[{t:6,p:[3,0.8]}], step:0.72, twist:0, depth:8}},
  {name:'Swirl well',          d:{rend:1, stack:[{t:4,p:[2.5]}], step:0.7, twist:0}},
  {name:'Spiral bloom',        d:{rend:1, stack:[{t:5,p:[0.8]},{t:0,p:[10,0]}], step:0.68, twist:20}},
  {name:'Bipolar bands',       d:{rend:0, stack:[{t:7,p:[1,0]}], step:0.75, twist:0, depth:10, src:'grid'}},
  {name:'Elliptic strip',      d:{rend:0, stack:[{t:8,p:[1,0]}], step:0.75, twist:0, depth:10, src:'grid'}},
  {name:'Kleinian gasket',     d:{rend:0, stack:[{t:10,p:[5,1,16,0.9,1,0,0,0]}], step:0.8, twist:0, depth:4, src:'plasma'}},
  {name:'Kleinian spiral',     d:{rend:0, stack:[{t:10,p:[6,0.96,18,0.9,1,18,0,0]}], step:0.8, twist:0, depth:4, src:'plasma'}},
  {name:'Kleinian strip',      d:{rend:0, stack:[{t:10,p:[5,1,16,1.1,1,0,0,1]}], step:0.8, twist:0, depth:4, src:'plasma'}},
  {name:'Mobius warp',         d:{rend:0, stack:[{t:11,p:[1.5,0.5,0,0,2,0,0.5,-0.5]}], step:0.8, twist:0, depth:6, src:'grid'}},
  {name:'Fuchsian torus',      d:{rend:0, stack:[{t:12,p:[3,0,3,0,0,3,0,16]}], step:0.8, twist:0, depth:5, src:'grid'}},
  {name:'Quasi-Fuchsian',      d:{rend:0, stack:[{t:12,p:[1.91,0.05,2,0,0,0,0,16]}], step:0.8, twist:0, depth:5, src:'plasma'}},
  {name:'Juliascope',          d:{rend:0, stack:[{t:13,p:[5,1,0,1]}], step:0.8, twist:0, depth:6, src:'plasma'}},
  {name:'Juliascope 2-color',  d:{rend:0, stack:[{t:13,p:[6,1,0,1]}], step:0.8, twist:0, depth:6, src:'plasma', ccMode:1}},
  {name:'Golden spiral',       d:{rend:0, stack:[{t:14,p:[1.618,90,1,0]}], step:0.8, twist:0, depth:6, src:'plasma'}},
  {name:'Similarity rings',    d:{rend:0, stack:[{t:14,p:[2,0,1,0]}], step:0.8, twist:0, depth:6, src:'grid'}},
  {name:'Counterchange kaleido',d:{rend:0, stack:[{t:0,p:[6,0]}], step:0.8, twist:0, depth:8, src:'plasma', ccMode:1}},
  {name:'Counterchange checker',d:{rend:0, stack:[{t:9,p:[1,0.5,0]}], step:0.8, twist:0, depth:6, src:'plasma', ccMode:4}},
  {name:'Mosaic well',         d:{rend:1, stack:[{t:3,p:[22]},{t:5,p:[1.5]}], step:0.7, twist:0}},
  {name:"Triangle tube",      d:{rend:0, stack:[{t:15,p:[3]}], step:0.72, twist:0, depth:10}},
  {name:"Mirror grid",        d:{rend:0, stack:[{t:16,p:[3,3,0]}], step:0.72, twist:0, depth:10}},
  {name:"Ring well",          d:{rend:0, stack:[{t:17,p:[3]}], step:0.72, twist:8, depth:14}},
  {name:"Mirror ball",        d:{rend:0, stack:[{t:18,p:[1.5]}], step:0.72, twist:0, depth:10}},
  {name:"Bubble chamber",     d:{rend:0, stack:[{t:19,p:[3.5,0.15,6]}], step:0.78, twist:0, depth:8}},
  {name:"Funhouse",           d:{rend:0, stack:[{t:20,p:[0.3,2,0]}], step:0.72, twist:8, depth:14}},
  {name:"Spherical",          d:{rend:0, stack:[{t:24,p:[0.6]}], step:0.75, twist:0, depth:10, src:"grid"}},
  {name:"Complex sin",        d:{rend:0, stack:[{t:25,p:[7,0,0,0,1,1,1,0]}], step:0.75, twist:0, depth:10, src:"grid"}},
  {name:"Complex tan",        d:{rend:0, stack:[{t:25,p:[9,0,0,0,2,2,1,0]}], step:0.75, twist:0, depth:10, src:"grid"}},
  {name:"Complex log",        d:{rend:1, stack:[{t:25,p:[5,0,0,0,1,1,1,0]}], step:0.72, twist:0, src:"grid"}},
  {name:"AcosH",              d:{rend:0, stack:[{t:25,p:[17,0,0,0,1,1,1,0]}], step:0.75, twist:0, depth:8, src:"plasma"}},
  {name:"Sqrt AcotH",         d:{rend:0, stack:[{t:25,p:[3,27,0,0,1,1,1,0]}], step:0.75, twist:0, depth:8, src:"grid"}},
  {name:"Complex cascade",    d:{rend:0, stack:[{t:25,p:[3,17,9,0,1,1,1,0]}], step:0.78, twist:0, depth:6, src:"plasma"}},
  {name:"Complex mirror",     d:{rend:0, stack:[{t:25,p:[3,18,0,0,1.5,1.5,1,1]}], step:0.78, twist:0, depth:6, src:"plasma"}},
  {name:"Post-trig blend",    d:{rend:0, stack:[{t:45,p:[0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,1,0.5,0,0,0,1,1,0,0,1,0]}], step:0.78, twist:0, depth:6, src:"plasma"}},
  {name:"Hyperbolic sum",     d:{rend:0, stack:[{t:45,p:[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,1,0.5,1,1,0,0,1,0]}], step:0.78, twist:0, depth:6, src:"grid"}},
  {name:"Arc-hyper sum",      d:{rend:0, stack:[{t:45,p:[0,0,0,0,0,1,1,1,0,0,0,0,0,0,0,0,0,0,0,0,1,1,0,0,1,0]}], step:0.78, twist:0, depth:6, src:"plasma"}},
  {name:"Reciprocal well",    d:{rend:1, stack:[{t:45,p:[1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,1,0,0,1,0]}], step:0.7, twist:0, src:"plasma"}},
  {name:"Pre-recip + trig",   d:{rend:0, stack:[{t:45,p:[1,0,0,0,0,0,0,0,0,0,0,0,0,0,1,1,0,0,0,0,1,1,0,0,1,0]}], step:0.78, twist:0, depth:6, src:"grid"}},
  {name:"KIFS chamber",       d:{rend:0, stack:[{t:26,p:[6,0.25,25,1.05]}], step:0.75, twist:0, depth:8}},
  {name:"Koch snowflake",     d:{rend:0, stack:[{t:27,p:[4,1]}], step:0.75, twist:0, depth:8}},
  {name:"Fresnel lens",       d:{rend:0, stack:[{t:29,p:[3,1]}], step:0.75, twist:0, depth:10}},
  {name:"Double modulus",     d:{rend:0, stack:[{t:30,p:[0.6,0.6,45,3]}], step:0.75, twist:0, depth:8, src:"checker"}},
  {name:"Wallpaper p6m",      d:{rend:0, stack:[{t:31,p:[16,1.2,0]}], step:0.78, twist:0, depth:6, src:"plasma"}},
  {name:"Wallpaper pgg",      d:{rend:0, stack:[{t:31,p:[7,1.2,0]}], step:0.78, twist:0, depth:6, src:"plasma"}},
  {name:"Two mirrors",        d:{rend:0, stack:[{t:32,p:[0,0]},{t:32,p:[75,0]}], step:0.78, twist:0, depth:8, src:"plasma"}},
  {name:"Witch ball",         d:{rend:0, stack:[{t:33,p:[0.4,0]}], step:0.8, twist:0, depth:4}},
  {name:"Footprints",         d:{rend:0, stack:[{t:34,p:[1,0,0.8]}], step:0.78, twist:0, depth:6, src:"checker"}},
  {name:"Dressing screen",    d:{rend:0, stack:[{t:35,p:[0,0.3,12]}], step:0.78, twist:0, depth:6}},
  {name:"Hyperbolic {3,7}",   d:{rend:0, stack:[{t:36,p:[3,7,0.7]}], step:0.8, twist:0, depth:4, src:"plasma"}},
  {name:"Icosahedral",        d:{rend:0, stack:[{t:37,p:[3,5,0.7]}], step:0.8, twist:0, depth:4, src:"grid"}},
  {name:"Mobius drift",       d:{rend:0, stack:[{t:38,p:[0.4,0,0]},{t:36,p:[3,7,0.7]}], step:0.8, twist:0, depth:4, src:"plasma"}},
  {name:"Apollonian",         d:{rend:0, stack:[{t:39,p:[8,1,0.8]}], step:0.8, twist:0, depth:4, src:"plasma"}},
  {name:"Rosette C6",         d:{rend:0, stack:[{t:40,p:[6,0]}], step:0.8, twist:0, depth:8, src:"checker"}},
  {name:"Penrose",            d:{rend:0, stack:[{t:41,p:[5,0.3,0.2,0,1,1.618]}], step:0.8, twist:0, depth:6, src:"plasma"}},
  {name:"Ammann-Beenker",     d:{rend:0, stack:[{t:41,p:[4,0.3,0.2,0,1,2.414]}], step:0.8, twist:0, depth:6, src:"plasma"}},
  {name:"Disc",               d:{rend:0, stack:[{t:42,p:[0,1,0,1]}], step:0.8, twist:0, depth:6, src:"grid"}},
  {name:"iDisc bloom",        d:{rend:0, stack:[{t:42,p:[1,1,0,1]}], step:0.8, twist:0, depth:6, src:"plasma"}},
  {name:"eDisc",              d:{rend:0, stack:[{t:42,p:[4,1,0,1]}], step:0.8, twist:0, depth:6, src:"grid"}},
  {name:"Julian",             d:{rend:0, stack:[{t:43,p:[5,1,0]}], step:0.8, twist:0, depth:6, src:"plasma"}},
  {name:"Petal kaleido",      d:{rend:0, stack:[{t:23,p:[8,0.15]},{t:0,p:[12,0]}], step:0.75, twist:14, depth:16}},
  {name:'BusyBrad Susan',      d:{rend:0, stack:[{t:44,p:[0,1,0,0,0.1,0.2,0.4,4,1,0,0,0,1,1]}], step:0.75, twist:0, depth:8, src:'grid'}},
  {name:'BusyBrad Jess',       d:{rend:0, stack:[{t:44,p:[1,1,0,0,0.15,0.3,0.4,6,1,0,0,0,1,1]}], step:0.75, twist:0, depth:8, src:'plasma'}},
  {name:'BusyBrad Combined',   d:{rend:0, stack:[{t:44,p:[2,1,0,0,0.1,0.2,0.4,6,1,1.5,1.2,0,1,1]}], step:0.78, twist:0, depth:6, src:'plasma'}},
  {name:'BusyBrad Sensen',     d:{rend:0, stack:[{t:44,p:[0,1.2,0,0,0.15,0.3,0.4,4,1,0,0,1,2,1]}], step:0.78, twist:0, depth:6, src:'grid'}},
  {name:'BusyBrad feedback',   d:{rend:5, stack:[{t:44,p:[2,1,0,0,0.1,0.25,0.4,5,1,1.0,0.8,0,1,1]}], step:0.62, twist:6, fbAmt:0.9, src:'plasma'}},
  {name:"Wave dc_gnarly",    d:{rend:0, stack:[{t:46,p:[1,1,1,0.08,0.08,7,13,0,0,2,2,1,3.5,3.5,2,2,5,5,0.15,0,0,1.5708,1,0.25,1.5708,1.5708,1,0.25,0,0,1,1.5,1,1.5,1,0.25,2,10,0,2,0.1,0,1,-0.7,0.27,2,1.5,3,4,0.5,1,1,0,0,0,0,0,1,0,3,0,1.5,1.5,3,1]}], step:0.75, twist:0, depth:8, src:"plasma"}},
  {name:"Wave waves22",      d:{rend:0, stack:[{t:46,p:[0,1,1,0.05,0.05,7,13,0,0,2,2,1,3.5,3.5,2,2,5,5,0,0,0,1.5708,1,0.25,1.5708,1.5708,1,0.25,0,0,1,1.5,1,1.5,1,0.25,2,10,0,2,0.1,0,1,-0.7,0.27,2,1.5,3,4,0.5,1,1,0,0,0,0,0,1,0,3,0,1.5,1.5,3,1]}], step:0.75, twist:0, depth:8, src:"grid"}},
  {name:"Wave vibration2",   d:{rend:0, stack:[{t:46,p:[2,1,1,0.05,0.05,7,13,0,0,2,2,1,3.5,3.5,2,2,5,5,0,0,0,1.5708,2.5,0.45,1.5708,1.5708,1.5,0.3,0,0,1,1.5,1,1.5,1,0.25,2,10,0,2,0.1,0,1,-0.7,0.27,2,1.5,3,4,0.5,1,1,0,0,0,0,0,1,0,3,0,1.5,1.5,3,1]}], step:0.78, twist:0, depth:6, src:"plasma"}},
  {name:"Wave Jacobi",       d:{rend:0, stack:[{t:46,p:[4,1,1,1.5,0.75,1.5,2.5,0,0,2,2,1,3.5,3.5,2,2,5,5,0,0,0,1.5708,1,0.25,1.5708,1.5708,1,0.25,0,0,0,0,1,1.5,1,0.75,2,10,0,2,0.1,0,1,-0.7,0.27,2,1.5,3,4,0.5,1,1,0,0,0,0,0,1,0,3,0,1.5,1.5,3,1]}], step:0.72, twist:0, depth:8, src:"grid"}},
  {name:"Wave spiral",       d:{rend:0, stack:[{t:46,p:[11,1,1,0.12,0.05,7,13,0,0,2,2,1,3.5,3.5,2,2,5,5,0,0,0,1.5708,1,0.25,1.5708,1.5708,1,0.25,0,0,1,1.5,1,1.5,1,0.25,2,10,0,2,0.1,0,1,-0.7,0.27,2,2.5,5,4,0.5,1,1,0,0,0,0,0,1,0,3,0,1.5,1.5,3,1]}], step:0.78, twist:0, depth:6, src:"plasma"}},
  {name:"Wave Mobius",       d:{rend:1, stack:[{t:46,p:[13,1,1,0.5,0.05,7,13,0,0,2,2,1,3.5,3.5,2,2,5,5,0,0,0,1.5708,1,0.25,1.5708,1.5708,1,0.25,0,0,1,1.5,1,1.5,1,0.25,2,10,0,2,0.1,0,1,-0.7,0.27,2,1.5,3,4,0.5,1,1,0,0,0,0.5,0,1,0,3,0,1.5,1.5,3,1]}], step:0.72, twist:0, depth:8, src:"grid"}},
  {name:"Wave fisheye",      d:{rend:0, stack:[{t:46,p:[15,1,1,0.5,0.05,7,13,0,0,2,2,1,3.5,3.5,2,2,5,5,0,0,0,1.5708,1,0.25,1.5708,1.5708,1,0.25,0,0,1,1.5,1,1.5,1,0.25,2,10,0,2,0.1,0,1,-0.7,0.27,2,1.5,3,4,0.5,1,1,0,0,0,0,0,1,0,3,0,2,1.8,3,1]}], step:0.78, twist:0, depth:6, src:"plasma"}},
  {name:"Wave swirl",        d:{rend:0, stack:[{t:46,p:[16,1,1,0.12,0.05,7,13,0,0,2,2,1,3.5,3.5,2,2,5,5,0,0,0,1.5708,1,0.25,1.5708,1.5708,1,0.25,0,0,1,1.5,1,1.5,1,0.25,2,10,0,2,0.1,0,1,-0.7,0.27,2,1.5,3,4,0.5,1,1,0,0,0,0,0,1,0,3,0,1.5,1.5,5,1.2]}], step:0.78, twist:0, depth:6, src:"grid"}},
  {name:"Lazy Susan",        d:{rend:0, stack:[{t:47,p:[0,1,0.4,0.4,0.3,0.1,0.2,1,0.5,1.5708,4,3.14159,0,1,0,1]}], step:0.8, twist:0, depth:8, src:"grid"}},
  {name:"Lazy Susan wide",   d:{rend:0, stack:[{t:47,p:[0,1.4,0.8,0.3,0.2,0.1,0.2,1,0.5,1.5708,4,3.14159,0,1,0,1]}], step:0.8, twist:0, depth:8, src:"plasma"}},
  {name:"Lazy Travis",       d:{rend:0, stack:[{t:47,p:[1,0.5,0.4,0.2,0.1,0.1,0.2,1,0.5,1.5708,4,3.14159,0,1,0,1]}], step:0.8, twist:0, depth:8, src:"grid"}},
  {name:"Lazy Travis spin",  d:{rend:0, stack:[{t:47,p:[1,0.5,0.4,0.2,0.1,0.1,0.2,-1.5,2,0.8,4,3.14159,0,1,0,1]}], step:0.8, twist:0, depth:6, src:"plasma"}},
  {name:"Lazy Jess",         d:{rend:0, stack:[{t:47,p:[2,0.6,0.4,0.2,0.1,0.1,0.2,1,0.5,1.5708,5,0.6,0.1,1,0,1]}], step:0.8, twist:0, depth:6, src:"grid"}},
  {name:"Lazy Jess star",    d:{rend:0, stack:[{t:47,p:[2,0.6,0.4,0.2,0.1,0.1,0.2,1,0.5,1.5708,3,0.4,0,2,0,1]}], step:0.8, twist:0, depth:6, src:"plasma"}},
  {name:"Lazy Sensen",       d:{rend:0, stack:[{t:47,p:[0,1,0.4,0.2,0.2,0.1,0.2,1,0.5,1.5708,4,3.14159,0,1,1,2]}], step:0.8, twist:0, depth:6, src:"grid"}},
  {name:"Loonie",            d:{rend:0, stack:[{t:48,p:[0,1,1,4,0.15,0.25,0]}], step:0.8, twist:0, depth:8, src:"grid"}},
  {name:"Loonie big bubble", d:{rend:0, stack:[{t:48,p:[0,0.9,1.8,4,0.15,0.25,0]}], step:0.8, twist:0, depth:8, src:"plasma"}},
  {name:"Loonie2 square",    d:{rend:0, stack:[{t:48,p:[1,1,1,4,0.15,0.25,0]}], step:0.8, twist:0, depth:6, src:"grid"}},
  {name:"Loonie2 star",      d:{rend:0, stack:[{t:48,p:[1,1,1,5,0.8,0.1,0]}], step:0.8, twist:0, depth:6, src:"plasma"}},
  {name:"Loonie2 hex spin",  d:{rend:0, stack:[{t:48,p:[1,1,1,6,0.3,0.4,15]}], step:0.8, twist:0, depth:6, src:"grid"}},
  {name:"Loonie3 lens",      d:{rend:0, stack:[{t:48,p:[2,1,1,4,0.15,0.25,0]}], step:0.8, twist:0, depth:6, src:"plasma"}},
];
let customPresets = [];

/* ================= UI plumbing ================= */
const $ = id => document.getElementById(id);
const sliders = [
  ['depth','depthV',    v=>v.toFixed(0)],
  ['audioGain','audioGainV', v=>v.toFixed(2)],
  ['audioResp','audioRespV', v=>v.toFixed(2)],
  ['beatSens','beatSensV', v=>v.toFixed(2)],
  ['fbAmt','fbAmtV',   v=>v.toFixed(3)],
  ['step','stepV',     v=>v.toFixed(3)],
  ['twist','twistV',    v=>v.toFixed(1)],
  ['shiftX','shiftXV',v=>v.toFixed(3)],
  ['shiftY','shiftYV',v=>v.toFixed(3)],
  ['zoom','zoomV',    v=>v.toFixed(3)],
  ['frame','frameV',  v=>v.toFixed(2)],
  ['frameW','frameWV',v=>v.toFixed(3)],
  ['tintA','tintAV',  v=>v.toFixed(2)],
  ['hue','hueV',      v=>v.toFixed(1)],
  ['chroma','chromaV',v=>v.toFixed(2)],
  ['ripple','rippleV',v=>v.toFixed(2)],
  ['vign','vignV',    v=>v.toFixed(2)],
  ['grain','grainV',  v=>v.toFixed(2)],
  ['drift','driftV',  v=>v.toFixed(2)],
  ['spin','spinV',    v=>v.toFixed(2)],
  ['rot','rotV',      v=>v.toFixed(0)],
  ['wobble','wobbleV',v=>v.toFixed(2)],
  ['exposure','exposureV',v=>v.toFixed(2)],
  ['contrast','contrastV',v=>v.toFixed(2)],
  ['sat','satV',v=>v.toFixed(2)],
  ['warm','warmV',v=>v.toFixed(2)],
  ['posterize','posterizeV',v=>v.toFixed(0)],
  ['scan','scanV',v=>v.toFixed(2)],
  ['pulse','pulseV',v=>v.toFixed(2)],
  ['sway','swayV',v=>v.toFixed(2)],
  ['hueCycle','hueCycleV',v=>v.toFixed(2)],
  ['chanSplit','chanSplitV',v=>v.toFixed(2)],
  ['chanSwap','chanSwapV',v=>v.toFixed(2)],
  ['dropout','dropoutV',v=>v.toFixed(2)],
  ['dither','ditherV',v=>v.toFixed(0)],
  ['noiseG','noiseGV',v=>v.toFixed(2)],
  ['interlace','interlaceV',v=>v.toFixed(2)],
  ['stutter','stutterV',v=>v.toFixed(2)],
  ['jitter','jitterV',v=>v.toFixed(2)],
  ['burst','burstV',v=>v.toFixed(2)],
  ['mosh','moshV',v=>v.toFixed(2)],
  ['mblur','mblurV',v=>v.toFixed(2)],
  ['ifsN','ifsNV', v=>v.toFixed(0)],
  ['ifsScale','ifsScaleV', v=>v.toFixed(3)],
  ['ifsRot','ifsRotV', v=>v.toFixed(0)],
  ['ifsCx','ifsCxV', v=>v.toFixed(2)],
  ['ifsCy','ifsCyV', v=>v.toFixed(2)],
  ['ifsZ','ifsZV', v=>v.toFixed(3)],
  ['caRate','caRateV', v=>v.toFixed(0)],
  ['caDecay','caDecayV', v=>v.toFixed(2)],
  ['caDensity','caDensityV', v=>v.toFixed(2)],
  ['caImgFeed','caImgFeedV', v=>v.toFixed(2)],
  ['caAudio','caAudioV', v=>v.toFixed(2)],
  ['caMix','caMixV', v=>v.toFixed(2)],
  ['fluidDamp','fluidDampV', v=>v.toFixed(2)],
  ['fluidFade','fluidFadeV', v=>v.toFixed(2)],
  ['fluidVort','fluidVortV', v=>v.toFixed(2)],
  ['fluidIters','fluidItersV', v=>v.toFixed(0)],
  ['fluidStir','fluidStirV', v=>v.toFixed(2)],
  ['fluidStirScale','fluidStirScaleV', v=>v.toFixed(1)],
  ['fluidPtr','fluidPtrV2', v=>v.toFixed(2)],
  ['fluidAud','fluidAudV', v=>v.toFixed(2)],
  ['fluidInject','fluidInjectV', v=>v.toFixed(2)],
  ['fluidDye','fluidDyeV', v=>v.toFixed(2)],
  ['fluidWind','fluidWindV', v=>v.toFixed(2)],
  ['fluidWindDir','fluidWindDirV', v=>v.toFixed(0)],
  ['fluidTiltGain','fluidTiltGainV', v=>v.toFixed(2)],
  ['drawW','drawWV', v=>v.toFixed(3)],
  ['drawTaper','drawTaperV', v=>v.toFixed(2)],
  ['drawSymK','drawSymKV', v=>v.toFixed(0)],
  ['drawSnapGrid','drawSnapGridV', v=>v.toFixed(0)],
  ['drawBgA','drawBgAV', v=>v.toFixed(2)],
  ['vidRate','vidRateV', v=>v.toFixed(2)],
  ['textSize','textSizeV', v=>v.toFixed(2)],
  ['textSpace','textSpaceV', v=>v.toFixed(2)],
  ['textDetail','textDetailV', v=>v.toFixed(4)],
  ['drawA','drawAV', v=>v.toFixed(2)],
  ['drawTension','drawTensionV', v=>v.toFixed(2)],
  ['rd','rdV',v=>v.toFixed(0)],
  ['srcScale','srcScaleV',v=>v.toFixed(2)],
  ['srcHue','srcHueV',v=>v.toFixed(0)],
  ['srcVar','srcVarV',v=>v.toFixed(2)],
];

// Convert standard text wrappers into custom editable text input blocks smoothly
sliders.forEach(([id, vid]) => {
  const el = $(vid);
  if (el) {
    const input = document.createElement('input');
    input.type = 'number';
    input.className = 'val';
    input.id = vid;

    const tgt = $(id);
    if (tgt) {
      input.min = tgt.min;
      input.max = tgt.max;
      input.step = tgt.step;
    }

    el.parentNode.replaceChild(input, el);

    input.addEventListener('input', e => {
      let val = parseFloat(e.target.value);
      if (!isNaN(val) && tgt) {
        const min = parseFloat(tgt.min), max = parseFloat(tgt.max);
        if (val < min) val = min;
        if (val > max) val = max;
        state[id] = val;
        tgt.value = val;
      }
    });
  }
});

function syncUI(){
  sliders.forEach(([id, vid, fmt])=>{
    const slider = $(id);
    const valInput = $(vid);
    if (slider) slider.value = state[id];
    if (valInput && document.activeElement !== valInput) {
      valInput.value = fmt(+state[id]);
    }
  });
  $('tintC').value = state.tint;
  $('aspectSel').value = state.aspect || 'free';
  $('srcSel').value = state.src || 'user'; $('origPicBtn').disabled = !applied();
  { const sp=$('srcParams'); if(sp) sp.style.display = (state.src && state.src!=='user' && GENS[state.src]) ? '' : 'none'; }
  { const cr=$('camRow'), cv=$('camVideo'); if(cr) cr.style.display = (cv && cv.srcObject) ? '' : 'none'; }
  { const vl=$('vidLoop'); if(vl) vl.classList.toggle('on', !!state.vidLoop);
    const vm=$('vidMute'); if(vm) vm.classList.toggle('on', !!state.vidMute);
    updateVidTransport(); }
  $('ccMode').value = state.ccMode || 0;
  $('ccTint').value = state.ccTint || '#ff5d7a';
  document.querySelectorAll('button.mode').forEach(b=>
    b.classList.toggle('on', +b.dataset.rend === state.rend));
  $('flip').classList.toggle('on', !!state.flip);
  $('flip').textContent = state.flip ? 'mirrored' : 'plain';
  $('depthRow').style.display = (state.rend===0 || state.rend===7) ? '' : 'none';
  { const dl=$('depthLbl'); if(dl) dl.textContent = state.rend===7 ? 'Segments' : 'Depth'; }
  $('fbRow').style.display    = state.rend===5 ? '' : 'none';
  { const mr=$('moshRow'); if(mr) mr.style.display = state.rend===5 ? '' : 'none'; }
  $('stepLbl').textContent  = (state.rend===2||state.rend===3) ? 'Pane length'
                            : (state.rend===4 ? 'Band width'
                            : (state.rend===5 ? 'Pull'
                            : (state.rend===6 ? 'Tile size'
                            : (state.rend===7 ? 'Zoom'
                            : (state.rend===8 ? 'Ball size' : (state.rend===9 ? 'Time density' : (state.rend===10 ? 'Ring density' : (state.rend===11 ? 'Sides (p)' : 'Step scale'))))))));
  $('twistLbl').textContent = state.rend===1 ? 'Spiral'
                            : ((state.rend===2||state.rend===3) ? 'Roll'
                            : (state.rend===4 ? 'Skew'
                            : (state.rend===5 ? 'Rotate'
                            : (state.rend===6 ? 'Cell spin'
                            : (state.rend===7 ? 'Spin'
                            : (state.rend===8 ? 'Ball spin' : (state.rend===9 ? 'Skew' : (state.rend===10 ? 'Rotate' : (state.rend===11 ? 'Rotate' : 'Twist')))))))));
  { const rr=$('rdRow'); if(rr) rr.style.display = state.rend===5 ? '' : 'none'; }
  if(state.rend===5 && state.rd){ $('stepLbl').textContent='Feed'; $('twistLbl').textContent='Kill'; }
  { const fl=$('fbLbl'); if(fl) fl.textContent = (state.rend===5 && state.rd) ? 'Image drive' : 'Feedback'; }
  { const ao=$('audioOn'); if(ao){ ao.classList.toggle('on', !!state.audioOn); ao.textContent = state.audioOn ? 'on' : 'enable'; }
    const am=$('audioMic'); if(am) am.classList.toggle('on', state.audioMode==='mic');
    const af=$('audioFileBtn'); if(af) af.classList.toggle('on', state.audioMode==='file'); }
  { const pp=$('pingpong'); if(pp) pp.classList.toggle('on', !!state.pingpong); }
  { const ib=$('ifsOn'); if(ib){ ib.classList.toggle('on', !!state.ifsOn); ib.textContent = state.ifsOn ? 'IFS on' : 'Enable IFS'; } }
  { const cb=$('caOn'); if(cb){ cb.classList.toggle('on', !!state.caOn); cb.textContent = state.caOn ? 'CA on' : 'Enable CA'; }
    const cp=$('caPause'); if(cp){ cp.classList.toggle('on', !!state.caPause); cp.innerHTML = state.caPause ? '&#9654;' : '&#10074;&#10074;'; }
    const cfi=$('caFromImage'); if(cfi) cfi.classList.toggle('on', !!state.caFromImage);
    const cr=$('caRes'); if(cr) cr.value = state.caRes;
    const cru=$('caRule'); if(cru) cru.value = state.caRule;
    const cv=$('caView'); if(cv) cv.value = state.caView;
    const cs=$('caSrc'); if(cs) cs.value = state.caSrc; }
  { const fb=$('fluidOn'); if(fb){ fb.classList.toggle('on', !!state.fluidOn); fb.textContent = state.fluidOn ? 'Fluid on' : 'Enable fluid'; }
    const fr=$('fluidRes'); if(fr) fr.value = state.fluidRes;
    const fs2=$('fluidSrc'); if(fs2) fs2.value = state.fluidSrc;
    const fp=$('fluidPause'); if(fp){ fp.classList.toggle('on', !!state.fluidPause); fp.innerHTML = state.fluidPause ? '&#9654;' : '&#10074;&#10074;'; fp.title = state.fluidPause ? 'Resume fluid' : 'Pause fluid'; }
    const tb=$('fluidTilt'); if(tb) tb.classList.toggle('on', !!state.fluidTilt);
    { const dm=$('drawMode'); if(dm){ dm.classList.toggle('on', !!state.drawMode); dm.textContent = state.drawMode ? 'Drawing \u2014 click to stop' : 'Draw mode'; }
      const dg=$('drawGuide'); if(dg){
        dg.classList.toggle('on', !!(state.drawGuide && state.drawMode));
        dg.style.opacity = state.drawMode ? '' : '0.4';
        dg.textContent = state.drawGuide ? 'flat' : 'live';
        dg.title = state.drawMode
          ? (state.drawGuide ? 'Flat view \u2014 click to draw over the live folded result' : 'Live view \u2014 click to draw on the flat source')
          : 'Only applies while Draw mode is on';
      }
      const dc=$('drawColor'); if(dc) dc.value = state.drawColor;
      const db=$('drawBg'); if(db) db.value = state.drawBg;
      const dt=$('drawTool'); if(dt) dt.value = state.drawTool;
      const dcl=$('drawClosed'); if(dcl) dcl.classList.toggle('on', !!state.drawClosed);
      const dfl=$('drawFill'); if(dfl) dfl.classList.toggle('on', !!state.drawFill);
      const dgr=$('drawGrad'); if(dgr) dgr.classList.toggle('on', !!state.drawGrad);
      const dsn=$('drawSnapBtn'); if(dsn) dsn.classList.toggle('on', !!state.drawSnap);
      const dbr=$('drawBrush'); if(dbr) dbr.value = state.drawBrush;
      const tb2=$('textBold'); if(tb2) tb2.classList.toggle('on', !!state.textBold);
      const tf=$('textFont'); if(tf) tf.value = state.textFont;
      const ti=$('textInput'); if(ti && ti !== document.activeElement) ti.value = state.textStr || '';
      const dsy=$('drawSym'); if(dsy) dsy.value = state.drawSymMode;
      const dc2=$('drawColor2'); if(dc2 && state.drawColor2) dc2.value = state.drawColor2;
      const dfc=$('drawFillColor'); if(dfc) dfc.value = state.drawFillColor;
      const dfc2=$('drawFillColor2'); if(dfc2 && state.drawFillColor2) dfc2.value = state.drawFillColor2;
      const symkRow=$('symkRow'); if(symkRow) symkRow.style.display = state.drawSymMode === 'radial' ? '' : 'none';
      const fillRow=$('fillRow'); if(fillRow) fillRow.style.display = state.drawFill ? '' : 'none';
      const tr=$('tensionRow'); if(tr) tr.style.display = state.drawTool === 'node' ? '' : 'none'; }
    const tr=$('tiltRow'); if(tr) tr.style.display = TILT_SUPPORTED ? '' : 'none'; }
  $('rendNote').textContent = rendNotes[state.rend];
  renderStack();
}

sliders.forEach(([id, vid, fmt])=>{
  const slider = $(id);
  if (slider) {
    slider.addEventListener('input', e=>{
      state[id] = +e.target.value;
      const valInput = $(vid);
      if (valInput) valInput.value = fmt(state[id]);
    });
  }
});
{ const _rdS = $('rd'); if(_rdS) _rdS.addEventListener('input', ()=> syncUI()); }
$('tintC').addEventListener('input', e=> state.tint = e.target.value);
$('ccMode').addEventListener('change', e=>{
  state.ccMode = +e.target.value;
  if(state.ccMode > 0 && !state.stack.filter(s=>!s.mute).some(s => OPS[s.t].par || OPS[s.t].ccop)){
    toast('needs a reflecting fold (Polar, Mirror, Wallpaper…) or the Counterchange fold in the stack');
  }
});
$('ccTint').addEventListener('input', e=> state.ccTint = e.target.value);
$('srcSel').addEventListener('change', e=>{
  const _prev = state.src;
  if(_prev !== 'draw') _preDrawSrc = _prev;
  state.src = e.target.value;
  if(_prev === 'camera' && state.src !== 'camera') stopCamera();
  if(_prev === 'video' && state.src !== 'video' && vidEl) vidEl.pause();
  if(state.src === 'video'){
    if(!vidEl || !vidEl.src){ $('vidFile').click(); }
    else { vidEl.play().catch(()=>{}); toast('video source'); }
    const sp0 = $('srcParams'); if(sp0) sp0.style.display = 'none';
    syncUI(); return;
  }
  if(state.src === 'camera'){
    if(_prev !== 'camera') _preCameraSrc = _prev;
    startCamera();
  } else if(state.src === 'user'){
    toast('load or paste an image');
  } else {
    applySource();
    toast(state.src + (GENS[state.src].seeded ? ' \u00b7 reseed rerolls it' : ''));
  }
  const sp = $('srcParams'); if(sp) sp.style.display = GENS[state.src] ? '' : 'none';
});
document.querySelectorAll('button.mode').forEach(b=>{
  b.addEventListener('click', ()=>{ state.rend = +b.dataset.rend; syncUI(); });
});
$('flip').addEventListener('click', ()=>{ state.flip = state.flip?0:1; syncUI(); });
$('pingpong').addEventListener('click', ()=>{ state.pingpong = state.pingpong?0:1; syncUI(); toast(state.pingpong ? 'ping-pong: motion reverses instead of resetting' : 'loop: motion resets each cycle'); });
$('ifsOn').addEventListener('click', ()=>{ state.ifsOn = state.ifsOn?0:1; syncUI(); });
$('fluidOn').addEventListener('click', ()=>{ state.fluidOn = state.fluidOn?0:1; if(state.fluidOn) ensureFluid(); syncUI(); });
$('fluidReset').addEventListener('click', ()=>{ if(FLUID) FLUID.reset(); toast('fluid cleared'); });
$('caOn').addEventListener('click', ()=>{ state.caOn = state.caOn?0:1; if(state.caOn) ensureCA(); syncUI(); });
$('caPause').addEventListener('click', ()=>{ state.caPause = state.caPause?0:1; syncUI(); });
$('caReseed').addEventListener('click', ()=>{ if(CAS) CAS.reseed(); toast('reseeded'); });
$('caRes').addEventListener('change', ()=>{ state.caRes = +$('caRes').value; if(state.caOn) ensureCA(); });
$('caView').addEventListener('change', ()=>{ state.caView = +$('caView').value; });
$('caSrc').addEventListener('change', ()=>{ state.caSrc = $('caSrc').value; toast(state.caSrc === 'ws' ? 'feeding on the live render' : 'feeding on the source image'); });
$('caFromImage').addEventListener('click', ()=>{ state.caFromImage = state.caFromImage?0:1; if(CAS) CAS.reseed(); syncUI(); });
$('caRule').addEventListener('change', ()=>{
  state.caRule = $('caRule').value;
  if(CAS) CAS.reseed();
  toast(state.caRule + ' \u00b7 ' + (CA_RULES[state.caRule] || ''));
});
$('fluidPause').addEventListener('click', ()=>{ state.fluidPause = state.fluidPause?0:1; syncUI(); });
if($('fluidTilt')) $('fluidTilt').addEventListener('click', ()=>{ enableTilt(!state.fluidTilt); });
$('drawMode').addEventListener('click', ()=>{
  state.drawMode = state.drawMode ? 0 : 1;
  if(state.src === 'draw'){ state.src = _preDrawSrc || 'orbs'; const ss = $('srcSel'); if(ss) ss.value = state.src; applySource(); }
  syncUI(); drawOverlayPaint();
  if(state.drawMode) toast('draw on the canvas \u2014 strokes feed the fold stack');
});
$('drawUndo').addEventListener('click', drawUndo);
$('drawTool').addEventListener('change', ()=>{ state.drawTool = $('drawTool').value; dragNode = -1; syncUI(); drawOverlayPaint(); });
$('drawTension').addEventListener('input', ()=>{ applyTension(); });
$('drawW').addEventListener('input', ()=>{ const st = selStroke(); if(st){ st.width = state.drawW; drawRebuild(); } });
$('drawA').addEventListener('input', ()=>{ const st = selStroke(); if(st){ st.alpha = state.drawA; drawRebuild(); } });
$('drawTaper').addEventListener('input', ()=>{ const st = selStroke(); if(st){ st.taper = state.drawTaper; drawRebuild(); } });
$('drawSymK').addEventListener('input', ()=>{ const st = selStroke(); if(st && st.sym){ st.sym.k = state.drawSymK; drawRebuild(); } });
$('drawCopy').addEventListener('click', drawCopy);
$('drawPaste').addEventListener('click', ()=> drawPaste());
$('drawDup').addEventListener('click', drawDuplicate);
$('drawDel').addEventListener('click', drawDeleteSel);
window.addEventListener('keydown', e=>{
  if(!state.drawMode || state.drawTool !== 'node' || navTyping()) return;
  const k = e.key.toLowerCase();
  if((e.ctrlKey || e.metaKey) && k === 'c'){ e.preventDefault(); drawCopy(); }
  else if((e.ctrlKey || e.metaKey) && k === 'v'){ e.preventDefault(); drawPaste(); }
  else if((e.ctrlKey || e.metaKey) && k === 'd'){ e.preventDefault(); drawDuplicate(); }
  else if(!e.ctrlKey && !e.metaKey && (k === 'delete' || k === 'backspace')){ e.preventDefault(); drawDeleteSel(); }
});
$('drawClear').addEventListener('click', drawClear);
$('drawGuide').addEventListener('click', ()=>{
  if(!state.drawMode){ toast('flat/live view \u2014 turn on Draw mode first'); return; }
  state.drawGuide = state.drawGuide?0:1; syncUI(); drawOverlayPaint();
  toast(state.drawGuide ? 'flat source view' : 'live view \u2014 drawing over the folded result');
});
$('drawColor').addEventListener('input', e=>{ state.drawColor = e.target.value; applyStyle({ color: e.target.value }); });
$('drawColor2').addEventListener('input', e=>{ state.drawColor2 = e.target.value; applyStyle({ color2: state.drawGrad ? e.target.value : null }); });
$('drawGrad').addEventListener('click', ()=>{ state.drawGrad = state.drawGrad?0:1; applyStyle({ color2: state.drawGrad ? (state.drawColor2 || '#7fd8ff') : null }); syncUI(); });
$('drawBrush').addEventListener('change', ()=>{ state.drawBrush = $('drawBrush').value; applyStyle({ brush: state.drawBrush }); });
$('drawClosed').addEventListener('click', ()=>{ state.drawClosed = state.drawClosed?0:1; applyStyle({ closed: !!state.drawClosed }); syncUI(); });
$('drawFill').addEventListener('click', ()=>{
  state.drawFill = state.drawFill?0:1;
  applyStyle({ fill: state.drawFill ? { color: state.drawFillColor, color2: state.drawFillColor2 || null, angle: state.drawFillAngle } : null });
  syncUI();
});
$('drawFillColor').addEventListener('input', e=>{ state.drawFillColor = e.target.value; if(state.drawFill) applyStyle({ fill: { color: e.target.value, color2: state.drawFillColor2 || null, angle: state.drawFillAngle } }); });
$('drawFillColor2').addEventListener('input', e=>{ state.drawFillColor2 = e.target.value; if(state.drawFill) applyStyle({ fill: { color: state.drawFillColor, color2: e.target.value, angle: state.drawFillAngle } }); });
$('drawSym').addEventListener('change', ()=>{ state.drawSymMode = $('drawSym').value; applyStyle({ sym: { mode: state.drawSymMode, k: state.drawSymK } }); syncUI(); });
$('drawConvert').addEventListener('click', convertSel);
$('textAdd').addEventListener('click', addTextPaths);
$('textInput').addEventListener('input', e=>{ state.textStr = e.target.value; });
$('textInput').addEventListener('keydown', e=>{ if(e.key === 'Enter'){ e.preventDefault(); addTextPaths(); } });
$('textFont').addEventListener('change', ()=>{ state.textFont = $('textFont').value; });
$('textBold').addEventListener('click', ()=>{ state.textBold = state.textBold?0:1; syncUI(); });
$('drawConvertAll').addEventListener('click', convertAllFreehand);
$('drawSnapBtn').addEventListener('click', ()=>{ state.drawSnap = state.drawSnap?0:1; syncUI(); });

$('drawRaise').addEventListener('click', ()=> orderSel(1));
$('drawLower').addEventListener('click', ()=> orderSel(-1));
$('drawRotL').addEventListener('click', ()=> rotateSel(-15));
$('drawRotR').addEventListener('click', ()=> rotateSel(15));
$('drawBigger').addEventListener('click', ()=> scaleSel(1.1));
$('drawSmaller').addEventListener('click', ()=> scaleSel(1/1.1));
$('drawFlipH').addEventListener('click', ()=> flipSel('x'));
$('drawFlipV').addEventListener('click', ()=> flipSel('y'));
['circle','polygon','star','spiral','grid'].forEach(k=>{ const b = $('prim_'+k); if(b) b.addEventListener('click', ()=> addPrimitive(k)); });
$('drawBg').addEventListener('input', e=>{ state.drawBg = e.target.value; drawRebuild(); });
$('drawBgA').addEventListener('input', ()=>{ drawRebuild(); });
window.addEventListener('resize', ()=> drawOverlayPaint());
$('fluidRes').addEventListener('change', ()=>{ state.fluidRes = +$('fluidRes').value; if(state.fluidOn) ensureFluid(); });
$('fluidSrc').addEventListener('change', ()=>{ state.fluidSrc = $('fluidSrc').value; });
$('audioOn').addEventListener('click', ()=>{ audioEnable(!state.audioOn); });
$('audioMic').addEventListener('click', ()=>{ state.audioMode='mic'; if(state.audioOn) audioSetMode('mic'); syncUI(); });
$('audioFileBtn').addEventListener('click', ()=>{ $('audioFile').click(); });
$('audioFile').addEventListener('change', e=>{ const f = e.target.files && e.target.files[0]; if(f) audioLoadFile(f); });
$('addRoute').addEventListener('click', ()=>{ state.aroutes.push({band:'level', target:'zoom', amt:0.4}); renderRoutes(); });
$('vidBtn').addEventListener('click', ()=> $('vidFile').click());
$('vidFile').addEventListener('change', e=>{ const f = e.target.files && e.target.files[0]; if(f) videoLoadFile(f); e.target.value=''; });
$('vidPlay').addEventListener('click', ()=>{ if(!vidEl) return; if(vidEl.paused) vidEl.play().catch(()=>{}); else vidEl.pause(); updateVidTransport(); });
$('vidSeek').addEventListener('input', ()=>{ if(vidEl && vidEl.duration){ _vidScrub = true; vidEl.currentTime = (+$('vidSeek').value/1000)*vidEl.duration; updateVidTransport(); } });
$('vidSeek').addEventListener('change', ()=>{ _vidScrub = false; });
$('vidLoop').addEventListener('click', ()=>{ state.vidLoop = state.vidLoop?0:1; if(vidEl) vidEl.loop = !!state.vidLoop; syncUI(); });
$('vidMute').addEventListener('click', ()=>{ state.vidMute = state.vidMute?0:1; if(vidEl) vidEl.muted = !!state.vidMute; syncUI(); });
$('vidRate').addEventListener('input', ()=>{ if(vidEl) vidEl.playbackRate = Math.max(0.1, state.vidRate); });
$('audPlay').addEventListener('click', ()=>{
  if(!AUD.mediaEl){ toast('Load an audio file first'); return; }
  if(AUD.mediaEl.paused){ if(!state.audioOn) audioEnable(true); else AUD.mediaEl.play().catch(()=>{}); }
  else AUD.mediaEl.pause();
  updateAudTransport();
});
$('audSeek').addEventListener('input', ()=>{
  if(AUD.mediaEl && AUD.mediaEl.duration){ _seeking = true; AUD.mediaEl.currentTime = (+$('audSeek').value/1000) * AUD.mediaEl.duration;
    const tt=$('audTime'); if(tt) tt.textContent = fmtTime(AUD.mediaEl.currentTime) + ' / ' + fmtTime(AUD.mediaEl.duration); }
});
$('audSeek').addEventListener('change', ()=>{ _seeking = false; });

/* ---- fold stack UI ---- */
/* display order is alphabetical; option values stay the stable type indices */
const FOLD_CAT_ORDER = ["Basic transforms","Kaleidoscope & symmetry","Swirls, spirals & waves","Lenses, rings & bubbles","Conformal & complex maps","Physics fields","Fractal folds","Glitch folds","Image-driven folds","The big multi-mode banks","Recolor"];
const FOLD_CAT = {"Rotate":0,"Scale":0,"Shift":0,"Shear":0,"Mosaic":0,"Polar fold":1,"Rosette Cn":1,"Triangle fold":1,"Mirror line":1,"3D kaleidoscope":1,"Mirror tile":1,"Abs fold":1,"Brick":1,"Bravais":1,"Chainmail":1,"Hexagonal":1,"Honeycomb":1,"Wallpaper":1,"Frieze":1,"Hyperbolic":1,"Polyhedral":1,"Aperiodic":1,"Quasicrystal":1,"Penrose fold":1,"Shape warp":1,"Tessellated":1,"Tri lattice":1,"Truchet2":1,"Weave":1,"Swirl":2,"Spiral":2,"Log spiral":2,"Wave warp":2,"Lens bank":2,"Curl noise":2,"Chladni":2,"Fault":2,"Jet stream":2,"Karman vortex":2,"PDJ":2,"Popcorn2":2,"Superposition":2,"Satin":2,"Stwin":2,"Screw":2,"Maelstrom":2,"Oscilloscope":2,"Mitosis":2,"Mushroom":2,"Wave bank":2,"Pleat":2,"Petal":2,"Wedge":2,"Whorl":2,"Tidal lock":2,"Wood grain":2,"Target":2,"Target sp":2,"Spherical":3,"Lens":3,"Ring fold":3,"Fresnel":3,"Gear teeth":3,"Hammer":3,"Mercator":3,"Perspective":3,"Stereographic plane":3,"Supernova":3,"Projective":3,"Quadrupole":3,"Rainbow arc":3,"Klein":3,"Membrane":3,"Moebius strip":3,"Ouroboros":3,"Bubbles":3,"Circle mirror":3,"Radial pow":3,"Loonie":3,"Complex":4,"Complex sum":4,"Mobius":4,"Mobius abcd":4,"Foci":4,"Murl":4,"Mcarpet":4,"Mask":4,"Bipolar":4,"Elliptic":4,"Disc":4,"Zhukowski":4,"Gravitational lens":5,"Wave interference":5,"Caustics":5,"Electric field":5,"Aberration":5,"Flow advect":5,"KIFS":6,"Multi-fold IFS":6,"Koch fold":6,"DModulus":6,"Shatter":6,"Bedhead":6,"Ikeda":6,"Pickover":6,"Svensson":6,"Symmetric icon":6,"Kleinian":6,"Fuchsian":6,"Apollonian":6,"Inversive IFS":6,"Mandelbox fold":6,"Power IFS":6,"Flame IFS":6,"Juliascope":6,"Julian":6,"Worley":6,"Voronoi fold":6,"Block displace":7,"Row tear":7,"Bit crush":7,"Shear cascade":7,"DCT ring":7,"Block shuffle":7,"Luma displace":8,"Gradient displace":8,"Refract":8,"Flow march":8,"Edge shock":8,"Channel drive":8,"Value slide":8,"BusyBrad":9,"Lazy":9,"Counterchange":10};  // op name -> category index (Other = last)
let foldSort = 'az';    // 'az' | 'type' | 'recent'  — how the fold pickers list operators
let foldSearch = '';
function foldCatIdx(i){ const c = FOLD_CAT[OPS[i].name]; return c === undefined ? FOLD_CAT_ORDER.length : c; }
function fillFoldSelect(sel, currentIdx, useSearch){
  sel.innerHTML = '';
  const s = useSearch ? foldSearch.trim().toLowerCase() : '';
  const match = i => (!s || OPS[i].name.toLowerCase().indexOf(s) >= 0 || i === currentIdx);
  const mkOpt = (i, parent) => { const o = document.createElement('option'); o.value = i; o.textContent = OPS[i].name; if(i === currentIdx) o.selected = true; parent.appendChild(o); };
  if(foldSort === 'type'){
    const cats = FOLD_CAT_ORDER.concat(['Other']);
    cats.forEach((cat, ci) => {
      const idxs = [];
      for(let i = 0; i < OPS.length; i++) if(foldCatIdx(i) === ci && match(i)) idxs.push(i);
      idxs.sort((a, b) => OPS[a].name.localeCompare(OPS[b].name));
      if(!idxs.length) return;
      const og = document.createElement('optgroup'); og.label = cat;
      idxs.forEach(i => mkOpt(i, og)); sel.appendChild(og);
    });
  } else {
    const list = [];
    for(let i = 0; i < OPS.length; i++) if(match(i)) list.push(i);
    if(foldSort === 'az') list.sort((a, b) => OPS[a].name.localeCompare(OPS[b].name));
    else if(foldSort === 'recent') list.sort((a, b) => b - a);
    list.forEach(i => mkOpt(i, sel));
  }
  if(currentIdx >= 0) sel.value = currentIdx;
}
const opSel = $('addOpSel');
fillFoldSelect(opSel, -1, true);
{ const fs = $('foldSearch'), fo = $('foldSort');
  if(fs) fs.addEventListener('input', e => { foldSearch = e.target.value; fillFoldSelect(opSel, -1, true); });
  if(fo) fo.addEventListener('change', e => { foldSort = e.target.value; fillFoldSelect(opSel, -1, true); renderStack(); }); }
$('addOp').addEventListener('click', ()=>{
  if(!opSel.value || !opSel.options.length){ toast('no fold matches your search'); return; }
  if(state.stack.length >= MAX_OPS){ toast(`stack is full (${MAX_OPS} folds max)`); return; }
  state.stack.push(defaultOp(+opSel.value));
  pushHistory(); renderStack();
});

function renderStack(){
  const list = $('stackList');
  list.innerHTML = '';
  state.stack.forEach(s => { if(s.id == null) s.id = nextOpId++; else if(s.id >= nextOpId) nextOpId = s.id + 1; });
  state.stack.forEach((slot, idx)=>{
    const opDef = OPS[slot.t];
    const div = document.createElement('div');
    div.className = 'op';
    if(slot.mute) div.classList.add('muted');

    const head = document.createElement('div');
    head.className = 'ophead';
    const muteBtn = document.createElement('button');
    muteBtn.className = 'mute' + (slot.mute ? ' off' : '');
    muteBtn.textContent = slot.mute ? '\u25cb' : '\u25cf';
    muteBtn.title = slot.mute ? 'Muted (bypassed) \u2014 click to enable' : 'Enabled \u2014 click to mute';
    muteBtn.addEventListener('click', ()=>{ slot.mute = !slot.mute; pushHistory(); renderStack(); });
    head.appendChild(muteBtn);
    const sel = document.createElement('select');
    fillFoldSelect(sel, slot.t, false);
    sel.addEventListener('change', ()=>{
      state.stack[idx] = defaultOp(+sel.value);
      pushHistory(); renderStack();
    });
    head.appendChild(sel);

    const mk = (txt, fn, dis)=>{
      const b = document.createElement('button');
      b.textContent = txt; b.disabled = !!dis;
      if(dis) b.style.opacity = 0.35;
      b.addEventListener('click', fn);
      head.appendChild(b);
    };
    mk('\u2191', ()=>{ const s=state.stack; [s[idx-1],s[idx]]=[s[idx],s[idx-1]]; pushHistory(); renderStack(); }, idx===0);
    mk('\u2193', ()=>{ const s=state.stack; [s[idx+1],s[idx]]=[s[idx],s[idx+1]]; pushHistory(); renderStack(); }, idx===state.stack.length-1);
    mk('\u00d7', ()=>{ state.stack.splice(idx,1); pushHistory(); renderStack(); });
    div.appendChild(head);

    const selIdxs = new Set(opDef.params.map(p=>p[6]).filter(Boolean).map(x=>x[0]));
    opDef.params.forEach((pr, pi)=>{
      const [label, mn, mx, st, , names] = pr;
      const showIf = pr[6];
      if(showIf){ const cur = Math.round(slot.p[showIf[0]]); if(showIf.slice(1).indexOf(cur) === -1) return; }
      const row = document.createElement('div');
      row.className = 'row';
      const lab = document.createElement('label');
      lab.textContent = label;
      row.appendChild(lab);

      if (names) {
        // discrete selector -> dropdown: fires change once, so re-filtering the
        // panel (for showIf) is clean, with no mid-drag rebuild of the control
        const sel = document.createElement('select');
        sel.className = 'val';
        sel.style.flex = '1';
        names.forEach((nm, ni)=>{
          const o = document.createElement('option');
          o.value = ni; o.textContent = nm;
          if (ni === Math.round(slot.p[pi])) o.selected = true;
          sel.appendChild(o);
        });
        sel.addEventListener('change', ()=>{
          slot.p[pi] = +sel.value;
          if (selIdxs.has(pi)) renderStack();
        });
        row.appendChild(sel);
      } else {
        const rng = document.createElement('input');
        rng.type = 'range'; rng.min = mn; rng.max = mx; rng.step = st;
        rng.value = slot.p[pi];

        const val = document.createElement('input');
        val.type = 'number'; val.className = 'val';
        val.min = mn; val.max = mx; val.step = st;
        const fmt = v => (+v).toFixed(st >= 1 ? 0 : (st >= 0.1 ? 1 : 2));
        val.value = fmt(slot.p[pi]);
        val.addEventListener('input', e => {
          let num = parseFloat(e.target.value);
          if (!isNaN(num)) {
            if (num < mn) num = mn;
            if (num > mx) num = mx;
            slot.p[pi] = num;
            rng.value = num;
          }
        });
        rng.addEventListener('input', ()=>{
          slot.p[pi] = +rng.value;
          val.value = fmt(rng.value);
        });
        // a non-named selector (rare) re-filters on release, never mid-drag
        if (selIdxs.has(pi)) rng.addEventListener('change', ()=> renderStack());
        row.appendChild(rng); row.appendChild(val);
        row.appendChild(arBtn('fold:' + slot.id + ':' + pi));
      }
      div.appendChild(row);
    });

    slot.rot = slot.rot || 0;
    const arow = document.createElement('div');
    arow.className = 'row';
    const alab = document.createElement('label');
    alab.textContent = 'Angle';
    arow.appendChild(alab);
    const arng = document.createElement('input');
    arng.type = 'range'; arng.min = -180; arng.max = 180; arng.step = 1; arng.value = slot.rot;
    const aval = document.createElement('input');
    aval.type = 'number'; aval.className = 'val'; aval.min = -180; aval.max = 180; aval.step = 1;
    aval.value = Math.round(slot.rot);
    arng.addEventListener('input', ()=>{ slot.rot = +arng.value; aval.value = Math.round(slot.rot); });
    aval.addEventListener('input', ()=>{ let v = parseFloat(aval.value); if(!isNaN(v)){ v = Math.max(-180, Math.min(180, v)); slot.rot = v; arng.value = v; } });
    arow.appendChild(arng); arow.appendChild(aval);
    arow.appendChild(arBtn('fold:' + slot.id + ':rot'));
    div.appendChild(arow);

    slot.o = slot.o || [0, 0];
    const orow = document.createElement('div');
    orow.className = 'row';
    const olab = document.createElement('label');
    olab.textContent = 'Origin';
    olab.style.flex = '0 0 44px';
    orow.appendChild(olab);

    const oval = document.createElement('span');
    oval.className = 'val';
    oval.style.flex = '0 0 66px';
    const ofmt = ()=> `${slot.o[0].toFixed(2)}, ${slot.o[1].toFixed(2)}`;

    [0,1].forEach(axis=>{
      const rg = document.createElement('input');
      rg.type = 'range'; rg.min = -1; rg.max = 1; rg.step = 0.005;
      rg.value = slot.o[axis];
      rg.title = axis ? 'Origin Y' : 'Origin X';
      rg.addEventListener('input', ()=>{
        slot.o[axis] = +rg.value;
        oval.textContent = ofmt();
      });
      orow.appendChild(rg);
    });
    oval.textContent = ofmt();
    orow.appendChild(oval);
    const pick = document.createElement('button');
    pick.textContent = '\u2295';
    pick.title = 'Drag on the canvas to place this fold\u2019s origin';
    pick.className = 'toggle' + (pickOp === idx ? ' on' : '');
    pick.style.flex = '0 0 26px';
    pick.style.padding = '4px 0';
    pick.addEventListener('click', ()=>{
      pickOp = (pickOp === idx) ? -1 : idx;
      renderStack();
      if(pickOp >= 0) toast('drag on the canvas to place the fold origin');
    });
    orow.appendChild(pick);
    div.appendChild(orow);

    const rrow = document.createElement('div');
    rrow.className = 'row';
    const resetBtn = document.createElement('button');
    resetBtn.textContent = 'Reset to defaults';
    resetBtn.title = 'Reset this fold\u2019s parameters, origin and angle to their defaults';
    resetBtn.style.flex = '1';
    resetBtn.style.opacity = '0.8';
    resetBtn.addEventListener('click', ()=>{
      const d = defaultOp(slot.t);
      slot.p = d.p; slot.o = d.o; slot.rot = d.rot;
      pushHistory(); renderStack();
    });
    rrow.appendChild(resetBtn);
    div.appendChild(rrow);

    list.appendChild(div);
  });
}

/* ---- presets ---- */
function rebuildPresetSel(){
  const sel = $('presetSel');
  sel.innerHTML = '';
  const g1 = document.createElement('optgroup'); g1.label = 'Factory';
  FACTORY.map((p, i)=>[p.name, i])
    .sort((a, b)=> a[0].localeCompare(b[0]))
    .forEach(([name, i])=>{
      const o = document.createElement('option');
      o.value = 'f'+i; o.textContent = name;
      g1.appendChild(o);
    });
  sel.appendChild(g1);
  if(customPresets.length){
    const g2 = document.createElement('optgroup'); g2.label = 'Yours';
    customPresets.map((p, i)=>[p.name, i])
      .sort((a, b)=> a[0].localeCompare(b[0]))
      .forEach(([name, i])=>{
        const o = document.createElement('option');
        o.value = 'c'+i; o.textContent = name;
        g2.appendChild(o);
      });
    sel.appendChild(g2);
  }
}
function applyPreset(val){
  if(val[0] === 'f'){
    const p = FACTORY[+val.slice(1)];
    const d = JSON.parse(JSON.stringify(p.d));
    state.rend = d.rend;
    state.stack = d.stack;
    if('step'  in d) state.step  = d.step;
    if('twist' in d) state.twist = d.twist;
    if('depth' in d) state.depth = d.depth;
    if('fbAmt' in d) state.fbAmt = d.fbAmt;
    if('drift' in d) state.drift = d.drift;
    if('spin'  in d) state.spin  = d.spin;
    if('wobble' in d) state.wobble = d.wobble;
    if('rot'   in d) state.rot   = d.rot;
    if('flip'  in d) state.flip  = d.flip;
    if('hue'   in d) state.hue   = d.hue;
    if('chroma' in d) state.chroma = d.chroma;
    if('ripple' in d) state.ripple = d.ripple;
    if('vign'  in d) state.vign  = d.vign;
    if('grain' in d) state.grain = d.grain;
    if('exposure' in d) state.exposure = d.exposure;
    if('contrast' in d) state.contrast = d.contrast;
    if('sat' in d) state.sat = d.sat;
    if('warm' in d) state.warm = d.warm;
    if('posterize' in d) state.posterize = d.posterize;
    if('scan' in d) state.scan = d.scan;
    if('pulse' in d) state.pulse = d.pulse;
    if('sway' in d) state.sway = d.sway;
    if('hueCycle' in d) state.hueCycle = d.hueCycle;
    if('aroutes' in d && Array.isArray(d.aroutes)) state.aroutes = JSON.parse(JSON.stringify(d.aroutes));
    if('audioGain' in d) state.audioGain = d.audioGain;
    if('audioResp' in d) state.audioResp = d.audioResp;
    if('beatSens' in d) state.beatSens = d.beatSens;
    if('audioMode' in d) state.audioMode = d.audioMode;
    renderRoutes();
    if('chanSplit' in d) state.chanSplit = d.chanSplit;
    if('chanSwap' in d) state.chanSwap = d.chanSwap;
    if('dropout' in d) state.dropout = d.dropout;
    if('dither' in d) state.dither = d.dither;
    if('noiseG' in d) state.noiseG = d.noiseG;
    if('interlace' in d) state.interlace = d.interlace;
    if('stutter' in d) state.stutter = d.stutter;
    if('jitter' in d) state.jitter = d.jitter;
    if('burst' in d) state.burst = d.burst;
    if('mosh' in d) state.mosh = d.mosh;
    if('mblur' in d) state.mblur = d.mblur;
    if('pingpong' in d) state.pingpong = d.pingpong;
    ['vidLoop','vidRate','vidMute'].forEach(k=>{ if(k in d) state[k] = d[k]; });
    if('ifsOn' in d) state.ifsOn = d.ifsOn;
    if('ifsN' in d) state.ifsN = d.ifsN;
    if('ifsScale' in d) state.ifsScale = d.ifsScale;
    if('ifsRot' in d) state.ifsRot = d.ifsRot;
    if('ifsCx' in d) state.ifsCx = d.ifsCx;
    if('ifsCy' in d) state.ifsCy = d.ifsCy;
    if('ifsZ' in d) state.ifsZ = d.ifsZ;
    if('strokes' in d){ state.strokes = JSON.parse(JSON.stringify(d.strokes)); drawRebuild(); }
    ['drawColor','drawW','drawA','drawBg','drawGuide','drawTool','drawTension','drawClosed','drawFill','drawFillColor','drawFillColor2','drawFillAngle','drawColor2','drawGrad','drawBrush','drawTaper','drawSymMode','drawSymK','drawSnap','drawSnapGrid','drawBgA','textStr','textFont','textBold','textSize','textSpace','textDetail'].forEach(k=>{ if(k in d) state[k] = d[k]; });
    ['caOn','caRes','caRule','caRate','caDecay','caDensity','caFromImage','caMix','caView','caPause','caImgFeed','caAudio','caSrc'].forEach(k=>{ if(k in d) state[k] = d[k]; });
    ['fluidOn','fluidRes','fluidDamp','fluidFade','fluidVort','fluidIters','fluidStir','fluidStirScale','fluidPtr','fluidAud','fluidInject','fluidDye','fluidSrc','fluidPause','fluidWind','fluidWindDir','fluidTiltGain'].forEach(k=>{ if(k in d) state[k] = d[k]; });
    if('rd' in d) state.rd = d.rd;
    if('tint'  in d) state.tint  = d.tint;
    if('tintA' in d) state.tintA = d.tintA;
    if('zoom'  in d) state.zoom  = d.zoom;
    if('src'   in d){ state.src = d.src; applySource(); }
    if('ccMode' in d) state.ccMode = d.ccMode;
    if('ccTint' in d) state.ccTint = d.ccTint;
  } else {
    const p = customPresets[+val.slice(1)];
    Object.assign(state, JSON.parse(JSON.stringify(p.state)));
    if(GENS[state.src]) applySource();   // 'user' keeps whatever is loaded
  }
  syncUI();
  toast('applied preset');
}
$('looksBtn').addEventListener('click', ()=> pic.openLooks());
$('gridBtn').addEventListener('click', ()=> pic.openGrid(false));
$('presetSel').addEventListener('change', e=> applyPreset(e.target.value));
$('savePreset').addEventListener('click', ()=>{
  let name;
  try {
    name = prompt('Preset name:', 'untitled-' + (customPresets.length+1));
    if(name === undefined) throw new Error('no prompt');
  } catch(_){
    name = null;   // prompt() is blocked in sandboxed viewers
  }
  if(name === null){
    // fallback: inline name field (works where prompt() is blocked)
    const row = $('saveRow');
    if(row){ row.style.display = 'flex'; $('saveName').value = 'untitled-' + (customPresets.length+1); $('saveName').focus(); $('saveName').select(); }
    return;
  }
  if(!name) return;
  commitPreset(name);
});
function commitPreset(name){
  customPresets.push({name, state: JSON.parse(JSON.stringify(state))});
  rebuildPresetSel();
  $('presetSel').value = 'c' + (customPresets.length-1);
  toast(`saved "${name}"`);
}
$('saveOk').addEventListener('click', ()=>{
  const n = $('saveName').value.trim();
  if(!n) return;
  $('saveRow').style.display = 'none';
  commitPreset(n);
});
$('saveCancel').addEventListener('click', ()=>{ $('saveRow').style.display = 'none'; });
$('saveName').addEventListener('keydown', e=>{
  if(e.key === 'Enter'){ e.preventDefault(); $('saveOk').click(); }
  else if(e.key === 'Escape'){ $('saveRow').style.display = 'none'; }
});

/* apply a pasted/loaded preset object {name, state} */
function loadPresetObject(p){
  if(!p || !p.state || !Array.isArray(p.state.stack)) return false;
  Object.assign(state, JSON.parse(JSON.stringify(p.state)));
  if(GENS[state.src]) applySource();
  syncUI();
  pushHistory();
  return true;
}

$('copyPreset').addEventListener('click', async ()=>{
  const payload = JSON.stringify({
    name: 'clip-' + Date.now(),
    state: JSON.parse(JSON.stringify(state))
  });
  let ok = false;
  try {
    if(navigator.clipboard && navigator.clipboard.writeText){
      await navigator.clipboard.writeText(payload);
      ok = true;
    }
  } catch(_){ ok = false; }
  if(!ok){
    const row = $('clipRow');
    if(row){ row.style.display = 'flex'; $('clipText').value = payload; $('clipText').focus(); $('clipText').select(); }
    toast('clipboard blocked here \u2014 copy the text shown');
    return;
  }
  toast('recipe copied to clipboard');
});

$('pastePreset').addEventListener('click', async ()=>{
  let txt = null;
  try {
    if(navigator.clipboard && navigator.clipboard.readText){
      txt = await navigator.clipboard.readText();
    }
  } catch(_){ txt = null; }
  if(txt === null){
    const row = $('clipRow');
    if(row){ row.style.display = 'flex'; $('clipText').value = ''; $('clipText').placeholder = 'paste recipe JSON here, then press Load'; $('clipText').focus(); }
    toast('clipboard blocked here \u2014 paste into the field, then Load');
    return;
  }
  applyClipText(txt);
});

function applyClipText(txt){
  try {
    const p = JSON.parse(txt);
    if(loadPresetObject(p)){ toast('recipe pasted'); $('clipRow').style.display = 'none'; }
    else toast('not a valid recipe');
  } catch(_){ toast('could not parse recipe JSON'); }
}
$('clipLoad').addEventListener('click', ()=> applyClipText($('clipText').value));
$('clipClose').addEventListener('click', ()=>{ $('clipRow').style.display = 'none'; });
$('exportPresets').addEventListener('click', ()=>{
  if(!customPresets.length){ toast('no custom presets to export'); return; }
  const blob = new Blob([JSON.stringify(customPresets, null, 2)], {type:'application/json'});
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'catoptron-presets.json';
  a.click();
  setTimeout(()=> URL.revokeObjectURL(a.href), 4000);
});
$('importPresets').addEventListener('change', e=>{
  const f = e.target.files[0];
  if(!f) return;
  f.text().then(txt=>{
    try{
      const arr = JSON.parse(txt);
      if(!Array.isArray(arr)) throw 0;
      let n = 0;
      arr.forEach(p=>{
        if(p && typeof p.name === 'string' && p.state && Array.isArray(p.state.stack)){
          customPresets.push({name: p.name, state: p.state});
          n++;
        }
      });
      rebuildPresetSel();
      toast(`imported ${n} preset${n===1?'':'s'}`);
    }catch(_){ toast('could not parse that file'); }
  });
  e.target.value = '';
});
rebuildPresetSel();

/* ---- chance ---- */
$('reset').addEventListener('click', ()=>{
  const keep = state.seed;
  Object.assign(state, JSON.parse(JSON.stringify(defaults)));
  state.seed = keep;
  syncUI(); toast('reset');
});
function newProject(){
  if(!confirm('Start a new project from scratch?\n\nThis clears the loaded image, fold stack, renderer, glass, motion and audio routes.')) return;
  const seed = Math.random() * 100;
  Object.keys(state).forEach(k => { if(!(k in defaults)) delete state[k]; });   // drop any preset-added keys
  Object.assign(state, JSON.parse(JSON.stringify(defaults)));
  state.seed = seed;
  try { if(AUD.mediaEl) AUD.mediaEl.pause(); } catch(_){}
  state.audioOn = 0;
  _undo.length = 0; _redo.length = 0; _histLast = ''; stopCamera(); _photo = null; _photos.clear();
  keyframes.length = 0; kfSel = -1; if(typeof kfRenderList === 'function') kfRenderList();
  applySource();          // regenerate the default source (clears any uploaded photo)
  renderStack();
  renderRoutes();
  syncARButtons();
  syncUI();
  pushHistory();          // fresh baseline
  toast('new project');
}
$('newBtn').addEventListener('click', newProject);
$('reseed').addEventListener('click', ()=>{
  state.seed = Math.random()*100;
  if(GENS[state.src] && GENS[state.src].seeded) applySource();
  toast('reseeded');
});
$('rand').addEventListener('click', ()=>{
  const r=(a,b)=>a+Math.random()*(b-a);
  const coin=p=>Math.random()<p;
  const n = 1 + Math.floor(r(0,3));
  state.stack = [];
  for(let i=0;i<n;i++){
    const t = Math.floor(r(0, OPS.length));
    const op = defaultOp(t);
    op.p = OPS[t].params.map(pr=>{
      const [,mn,mx,st] = pr;
      let v = r(mn, mx);
      if(st >= 1) v = Math.round(v);
      return +v.toFixed(3);
    });
    op.o = coin(0.6) ? [0,0] : [+r(-0.4,0.4).toFixed(3), +r(-0.4,0.4).toFixed(3)];
    op.rot = coin(0.6) ? 0 : +r(-180,180).toFixed(1);
    state.stack.push(op);
  }
  state.rend  = Math.floor(r(0,6));
  state.fbAmt = +r(0.75,0.95).toFixed(3);
  state.depth = Math.floor(r(6,40));
  state.step  = r(0.5,0.9);
  state.twist = coin(0.3) ? 0 : r(-60,60);
  state.shiftX = coin(0.6) ? 0 : r(-0.08,0.08);
  state.shiftY = coin(0.6) ? 0 : r(-0.08,0.08);
  state.zoom  = coin(0.5) ? 1 : r(0.7,1.6);
  state.flip  = coin(0.7) ? 1 : 0;
  state.frame = r(0,0.8);
  state.frameW= r(0.01,0.08);
  state.tintA = r(0.05,0.6);
  state.tint  = '#'+[0,0,0].map(()=>Math.floor(r(40,230)).toString(16).padStart(2,'0')).join('');
  state.hue   = coin(0.5) ? 0 : r(-35,35);
  state.chroma= coin(0.5) ? 0 : r(0.2,1.8);
  state.ripple= coin(0.6) ? 0 : r(0.1,0.7);
  state.cx = r(0.3,0.7); state.cy = r(0.3,0.7);
  state.seed = Math.random()*100;
  if(GENS[state.src] && GENS[state.src].seeded) applySource();
  syncUI(); pushHistory(); toast('randomized');
});

/* vanishing point + fold-origin picking */
let dragging = false, pickOp = -1;
const _ptrs = new Map(); let _gesture = null, _singleStartC = null;
function setCenter(e){
  const r = canvas.getBoundingClientRect();
  state.cx = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
  state.cy = Math.min(1, Math.max(0, 1 - (e.clientY - r.top) / r.height));
}
function setOpOrigin(e){
  const slot = state.stack[pickOp];
  if(!slot){ pickOp = -1; return; }
  const r = canvas.getBoundingClientRect();
  const ux = (e.clientX - r.left) / r.width;
  const uy = 1 - (e.clientY - r.top) / r.height;
  const ca = r.width / r.height;
  slot.o = [
    Math.min(1, Math.max(-1, (ux - state.cx) * ca)),
    Math.min(1, Math.max(-1, (uy - state.cy)))
  ];
}
// ---- keyboard navigation: WASD / arrows pan, Q/E zoom (hold for continuous) ----
const heldKeys = new Set();
const NAV_KEYS = { w:[0,1], a:[-1,0], s:[0,-1], d:[1,0], arrowup:[0,1], arrowleft:[-1,0], arrowdown:[0,-1], arrowright:[1,0] };
let _navDirty = false;
function navTyping(){
  const ae = document.activeElement, tag = ae && ae.tagName, ty = ae && ae.type;
  return tag === 'TEXTAREA' || tag === 'SELECT' || (tag === 'INPUT' && ty !== 'range' && ty !== 'checkbox' && ty !== 'button');
}
function navStep(dt){
  if(!heldKeys.size) return;
  const fine = heldKeys.has('shift');
  let vx = 0, vy = 0;
  for(const k in NAV_KEYS) if(heldKeys.has(k)){ vx += NAV_KEYS[k][0]; vy += NAV_KEYS[k][1]; }
  if(vx || vy){
    const len = Math.sqrt(vx*vx + vy*vy); vx /= len; vy /= len;
    const sp = (fine ? 0.22 : 0.90) * dt;
    if(pickOp >= 0 && state.stack[pickOp]){          // placing a fold origin? move that instead
      const slot = state.stack[pickOp];
      slot.o = [ Math.min(1, Math.max(-1, slot.o[0] + vx*sp*2)), Math.min(1, Math.max(-1, slot.o[1] + vy*sp*2)) ];
    } else {
      state.cx = Math.min(1, Math.max(0, state.cx + vx*sp));
      state.cy = Math.min(1, Math.max(0, state.cy + vy*sp));
    }
    _navDirty = true;
  }
  let z = 0;
  if(heldKeys.has('e')) z += 1;
  if(heldKeys.has('q')) z -= 1;
  if(z){
    const rate = (fine ? 0.35 : 1.4) * dt;
    state.zoom = Math.min(8, Math.max(0.02, state.zoom * Math.exp(z * rate)));
    syncUI(); _navDirty = true;
  }
}
function _gStart(){
  const p = [..._ptrs.values()];
  const dx = p[1].x - p[0].x, dy = p[1].y - p[0].y;
  _gesture = { dist0: Math.hypot(dx,dy) || 1, ang0: Math.atan2(dy,dx),
    mid0:{ x:(p[0].x+p[1].x)/2, y:(p[0].y+p[1].y)/2 },
    z0: state.zoom, rot0: state.rot || 0, sx0: state.shiftX, sy0: state.shiftY };
}
function _gMove(){
  if(!_gesture) return;
  const p = [..._ptrs.values()];
  const dx = p[1].x - p[0].x, dy = p[1].y - p[0].y;
  const dist = Math.hypot(dx,dy) || 1, ang = Math.atan2(dy,dx);
  const mid = { x:(p[0].x+p[1].x)/2, y:(p[0].y+p[1].y)/2 };
  const r = canvas.getBoundingClientRect();
  state.zoom = Math.min(8, Math.max(0.02, _gesture.z0 * (dist / _gesture.dist0)));   // pinch
  state.rot  = _gesture.rot0 + (ang - _gesture.ang0) * 180 / Math.PI;                // twist
  const pf = 1.8 / state.zoom;                                                       // two-finger pan
  state.shiftX = _gesture.sx0 + ((mid.x - _gesture.mid0.x) / r.width)  * pf;
  state.shiftY = _gesture.sy0 - ((mid.y - _gesture.mid0.y) / r.height) * pf;
}
canvas.addEventListener('pointerdown', e=>{
  if(state.drawMode && (e.button === 0 || e.button === 2)){
    canvas.setPointerCapture(e.pointerId); e.preventDefault();
    if(state.drawTool === 'node'){ nodePointerDown(e); return; }
    if(e.button === 0){ drawBegin(e); return; }
  }
  canvas.setPointerCapture(e.pointerId);
  _ptrs.set(e.pointerId, { x:e.clientX, y:e.clientY });
  if(_ptrs.size === 1){
    _gesture = null; dragging = true;
    if(pickOp < 0) _singleStartC = [state.cx, state.cy];
    if(pickOp >= 0) setOpOrigin(e); else setCenter(e);         // tap-to-place focal point / fold origin
  } else if(_ptrs.size === 2){
    dragging = false;
    if(pickOp < 0 && _singleStartC){ state.cx = _singleStartC[0]; state.cy = _singleStartC[1]; }  // undo the first-finger move
    _gStart();
  }
});
canvas.addEventListener('pointermove', e=>{
  if(dragNode >= 0){ nodePointerMove(e); return; }
  if(curStroke){ drawExtend(e); drawOverlayPaint(); return; }
  if(!_ptrs.has(e.pointerId)) return;
  _ptrs.set(e.pointerId, { x:e.clientX, y:e.clientY });
  if(_ptrs.size >= 2) _gMove();
  else if(dragging){ if(pickOp >= 0) setOpOrigin(e); else setCenter(e); }
});
function _ptrEnd(e){
  _ptrs.delete(e.pointerId);
  if(_ptrs.size < 2) _gesture = null;
  if(_ptrs.size === 0){
    dragging = false; _singleStartC = null;
    if(pickOp >= 0){ pickOp = -1; renderStack(); toast('fold origin set'); }
    if(typeof pushHistory === 'function') pushHistory();       // canvas gestures are undoable
    pic.moved();
  }
}
canvas.addEventListener('pointerup', _ptrEnd);
canvas.addEventListener('pointercancel', _ptrEnd);
canvas.addEventListener('pointermove', e=>{
  if(!state.fluidOn) return;
  const r = canvas.getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width, y = 1 - (e.clientY - r.top) / r.height;
  const down = fluidLMB || (e.buttons & 1) === 1;
  if(down) fluidPtrV = [ (x - fluidPtr[0]) * 12, (y - fluidPtr[1]) * 12 ];
  fluidPtr = [x, y];      // track position always, so the first press pushes from the right spot
});
canvas.addEventListener('pointerdown', e=>{ if(e.button === 0) fluidLMB = true; });
window.addEventListener('pointerup', e=>{ if(e.button === 0){ fluidLMB = false; fluidPtrV = [0, 0]; } if(curStroke) drawEnd(); if(dragNode >= 0) nodePointerUp(); });
window.addEventListener('pointercancel', ()=>{ fluidLMB = false; fluidPtrV = [0, 0]; });
canvas.addEventListener('contextmenu', e=>{ if(state.drawMode && state.drawTool === 'node') e.preventDefault(); });
canvas.addEventListener('dblclick',    ()=>{ state.cx = 0.5; state.cy = 0.5; pushHistory(); pic.moved(); toast('recentered'); });

/* file loading */
function loadFile(file){
  if(!file || !file.type.startsWith('image/')) return;
  stopCamera();
  const url = URL.createObjectURL(file);
  const im = new Image();
  im.onload = ()=>{
    const max = 4096;
    let w = im.naturalWidth, h = im.naturalHeight;
    if(Math.max(w,h) > max){
      const s = max / Math.max(w,h);
      const cv = document.createElement('canvas');
      cv.width = Math.round(w*s); cv.height = Math.round(h*s);
      cv.getContext('2d').drawImage(im, 0, 0, cv.width, cv.height);
      setImage(cv, cv.width, cv.height);
    } else {
      setImage(im, w, h);
    }
    URL.revokeObjectURL(url);
    state.src = 'user'; addPhoto();
    $('srcSel').value = 'user';
    { const sp = $('srcParams'); if(sp) sp.style.display = 'none'; }
    pushHistory(); pic.loaded();
    toast(`${file.name} \u00b7 ${imgW}\u00d7${imgH}`);
  };
  im.src = url;
}
$('file').addEventListener('change', e=> loadFile(e.target.files[0]));
const stage = document.getElementById('stage');
['dragenter','dragover'].forEach(ev=> window.addEventListener(ev, e=>{
  e.preventDefault(); stage.classList.add('drag');
}));
['dragleave','drop'].forEach(ev=> window.addEventListener(ev, e=>{
  e.preventDefault(); if(ev==='drop' || e.target===document.documentElement || !e.relatedTarget) stage.classList.remove('drag');
}));
window.addEventListener('drop', e=>{
  stage.classList.remove('drag');
  loadFile(e.dataTransfer.files[0]);
});
window.addEventListener('paste', e=>{
  const item = [...(e.clipboardData?.items || [])].find(i=>i.type.startsWith('image/'));
  if(item) loadFile(item.getAsFile());
});

/* shared image shelf (snicker02.github.io/shared/bridge.js) */
if(window.SnickerShelf){
  window.SnickerShelf.mount({
    app: 'Catoptron',
    button: $('shelfBtn'),
    onImage: file => loadFile(file),
    /* GL context uses preserveDrawingBuffer, so the live view can be read directly */
    getImage: () => new Promise((res, rej)=> canvas.toBlob(b => b ? res(b) : rej(new Error('encode failed')), 'image/png')),
    getMeta: () => ({ name: `catoptron-${Date.now()}.png` }),
  });
} else {
  $('shelfBtn').hidden = true;
}

/* toast */
let toastT;
function toast(msg){
  const t = $('toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(()=> t.classList.remove('show'), 1800);
}

/* ================= render loop ================= */
function hexToRgb(h){ return [1,3,5].map(i=> parseInt(h.slice(i,i+2),16)/255); }
let phase = 0, spinA = 0, wavePh = 0, lastT = performance.now();
let pulsePh = 0, swayPh = 0, hueRotPh = 0;
let glitchClock = 0;
let gJx = 0, gJy = 0, gJr = 0, gBurst = 0, gStut = 0;
function updateGlitch(){
  const fr = x => x - Math.floor(x);
  gJx = gJy = gJr = gBurst = 0;
  gStut = state.stutter > 0.001 ? (0.02 + state.stutter*0.3) : 0;
  if(state.jitter > 0.001){ const f = Math.floor(glitchClock*30.0);
    gJx = (fr(Math.sin(f*12.9898)*43758.5453)-0.5)*state.jitter*0.06;
    gJy = (fr(Math.sin(f*78.233)*43758.5453)-0.5)*state.jitter*0.06;
    gJr = (fr(Math.sin(f*45.164)*43758.5453)-0.5)*state.jitter*0.3; }
  if(state.burst > 0.001){ const beat = Math.floor(glitchClock*1.5);
    if(fr(Math.sin(beat*91.7)*43758.5453) < state.burst*0.5) gBurst = Math.max(0, 1.0 - fr(glitchClock*1.5)*3.0)*state.burst; }
}
const gStQ = v => gStut > 0 ? Math.round(v/gStut)*gStut : v;
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

/* aspect lock: letterbox the canvas inside the stage */
function aspectRatio(){
  if(!state.aspect || state.aspect === 'free') return 0;
  if(state.aspect === 'src') return imgW / imgH;
  const m = String(state.aspect).split(':');
  const r = parseFloat(m[0]) / parseFloat(m[1]);
  return (isFinite(r) && r > 0) ? r : 0;
}
let lastFit = '';
function fitCanvas(){
  const r = aspectRatio();
  const st = stage.getBoundingClientRect();
  let cssW = st.width, cssH = st.height;
  if(r){
    if(st.width / st.height > r){ cssH = st.height; cssW = st.height * r; }
    else { cssW = st.width; cssH = st.width / r; }
  }
  const key = cssW.toFixed(1) + 'x' + cssH.toFixed(1);
  if(key !== lastFit){
    lastFit = key;
    canvas.style.width  = cssW + 'px';
    canvas.style.height = cssH + 'px';
  }
}
if(window.ResizeObserver) new ResizeObserver(()=> fitCanvas()).observe(stage);
$('aspectSel').addEventListener('change', e=>{
  state.aspect = e.target.value;
  fitCanvas();
});

/* feedback ping-pong framebuffers */
let fbTex = [], fbFbo = [], fbW = 0, fbH = 0, fbRead = 0;
let fxTex = null, fxFbo = null, fxW = 0, fxH = 0;
function ensureFB(w, h){
  if(fbW === w && fbH === h && fbTex.length === 2) return;
  fbTex.forEach(t => gl.deleteTexture(t));
  fbFbo.forEach(f => gl.deleteFramebuffer(f));
  fbTex = []; fbFbo = [];
  for(let i = 0; i < 2; i++){
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    const f = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    fbTex.push(t); fbFbo.push(f);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  fbW = w; fbH = h; fbRead = 0;
}

/* folded-image colour buffer (RD only): the folds + tint rendered to a texture the display samples */
function ensureFx(w, h){
  if(fxW === w && fxH === h && fxTex) return;
  if(fxTex) gl.deleteTexture(fxTex);
  if(fxFbo) gl.deleteFramebuffer(fxFbo);
  fxTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, fxTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  fxFbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fxFbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, fxTex, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  fxW = w; fxH = h;
}

/* upload the full uniform set to the current assembled program (its own locations) */
function setUniforms(entry, w, h){
  const L = entry.locs;
  gl.uniform1i(L.uTex, 0);
  gl.uniform2f(L.uCanvas, w, h);
  gl.uniform2f(L.uImg, imgW, imgH);
  const _act = state.stack.filter(s => !s.mute);
  for(let i = 0; i < _act.length; i++){
    const slot = _act[i];
    const p = slot.p || [];
    const banks = Math.max(1, Math.ceil(OPS[slot.t].params.length / 4));
    for(let b = 0; b < banks; b++){
      const loc = L[`uP${i}_${b}`];
      if(loc) gl.uniform4f(loc, p[4*b]||0, p[4*b+1]||0, p[4*b+2]||0, p[4*b+3]||0);
    }
    const o = slot.o || [0, 0];
    const ol = L[`uO${i}`];
    if(ol) gl.uniform2f(ol, o[0], o[1]);
    const rl = L[`uR${i}`];
    if(rl) gl.uniform1f(rl, (slot.rot || 0) * Math.PI / 180);
  }
  updateGlitch();
  gl.uniform1f(L.uDepth, state.depth);
  gl.uniform1f(L.uStep, state.step);
  gl.uniform1f(L.uTwist, state.twist * Math.PI/180);
  gl.uniform1f(L.uFlip, state.flip);
  gl.uniform2f(L.uCenter, state.cx + 0.05*state.sway*Math.sin(swayPh), state.cy + 0.05*state.sway*Math.cos(swayPh*0.9));
  gl.uniform2f(L.uShift, state.shiftX + gJx, state.shiftY + gJy);
  gl.uniform1f(L.uZoom, state.zoom * (1.0 + 0.15*state.pulse*Math.sin(pulsePh)));
  gl.uniform1f(L.uFrame, state.frame);
  gl.uniform1f(L.uFrameW, state.frameW);
  const t = hexToRgb(state.tint);
  gl.uniform3f(L.uTint, t[0], t[1], t[2]);
  gl.uniform1f(L.uTintA, state.tintA);
  gl.uniform1f(L.uHueK, state.hue * Math.PI/180);
  gl.uniform1f(L.uChroma, state.chroma);
  gl.uniform1f(L.uRipple, state.ripple);
  gl.uniform1f(L.uVign, state.vign);
  gl.uniform1f(L.uGrain, state.grain);
  gl.uniform1f(L.uExposure, state.exposure);
  gl.uniform1f(L.uContrast, state.contrast);
  gl.uniform1f(L.uSat, state.sat);
  gl.uniform1f(L.uWarm, state.warm);
  gl.uniform1f(L.uPosterize, state.posterize);
  gl.uniform1f(L.uScan, state.scan);
  gl.uniform1f(L.uHueRot, hueRotPh);
  gl.uniform1f(L.uChanSplit, Math.min(1, state.chanSplit + (gBurst+arBurst)*0.6));
  gl.uniform1f(L.uChanSwap, state.chanSwap);
  gl.uniform1f(L.uDropout, Math.min(1, state.dropout + (gBurst+arBurst)*0.4));
  gl.uniform1f(L.uDither, state.dither);
  gl.uniform1f(L.uNoiseG, Math.min(1, state.noiseG + (gBurst+arBurst)*0.5));
  gl.uniform1f(L.uInterlace, state.interlace);
  gl.uniform1f(L.uPhase, gStQ(phaseOut()));
  gl.uniform1f(L.uSpinA, gStQ(spinA + gJr) + (state.rot || 0) * Math.PI / 180);
  gl.uniform1f(L.uWavePh, gStQ(wavePh));
  gl.uniform1f(L.uWobble, state.wobble);
  gl.uniform1f(L.uSeed, state.seed);
  gl.uniform1i(L.uPrev, 1);
  if(L.uFluidV){
    const ft = (state.fluidOn && FLUID) ? FLUID.velTex() : tex;
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, ft); gl.uniform1i(L.uFluidV, 2);
    gl.activeTexture(gl.TEXTURE0);
  }
  if(L.uFluidOn) gl.uniform1f(L.uFluidOn, (state.fluidOn && FLUID) ? 1 : 0);
  if(L.uFluidTexel) gl.uniform1f(L.uFluidTexel, 1 / ((state.fluidOn && FLUID) ? (FLUID.resolution() || 256) : 256));
  if(L.uCAField){
    const ct = (state.caOn && CAS) ? CAS.fieldTex() : tex;
    gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, ct); gl.uniform1i(L.uCAField, 3);
    gl.activeTexture(gl.TEXTURE0);
  }
  if(L.uCAOn) gl.uniform1f(L.uCAOn, (state.caOn && CAS) ? 1 : 0);
  if(L.uCATexel) gl.uniform1f(L.uCATexel, 1 / ((state.caOn && CAS) ? (CAS.resolution() || 256) : 256));
  gl.uniform1f(L.uFbAmt, state.fbAmt);
  gl.uniform1f(L.uMosh, state.mosh);
  gl.uniform1f(L.uRD, state.rd);
  gl.uniform1f(L.uRDColorPass, 0.0);
  gl.uniform1f(L.uIFSon, state.ifsOn);
  gl.uniform1f(L.uIFSn, state.ifsN);
  gl.uniform1f(L.uIFSscale, state.ifsScale);
  gl.uniform1f(L.uIFSrot, state.ifsRot * Math.PI/180);
  gl.uniform1f(L.uIFScx, state.ifsCx);
  gl.uniform1f(L.uIFScy, state.ifsCy);
  gl.uniform1f(L.uIFSz, state.ifsZ);
  gl.uniform1f(L.uCcMode, state.ccMode);
  const ct = hexToRgb(state.ccTint);
  gl.uniform3f(L.uCcTint, ct[0], ct[1], ct[2]);
  gl.uniform1f(L.uPost, state.rend === 5 ? 0 : 1);
}

function presentFeedback(w, h, srcTexIdx){
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, w, h);
  gl.useProgram(postProg);
  bindQuad(postLoc);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, fbTex[srcTexIdx]);
  gl.uniform1i(PU.uSrc, 0);
  gl.uniform1f(PU.uVign, state.vign);
  gl.uniform1f(PU.uGrain, state.grain);
  gl.uniform1f(PU.uWavePh, wavePh);
  gl.uniform1f(PU.uSeed, state.seed);
  gl.uniform1f(PU.uExposure, state.exposure);
  gl.uniform1f(PU.uContrast, state.contrast);
  gl.uniform1f(PU.uSat, state.sat);
  gl.uniform1f(PU.uWarm, state.warm);
  gl.uniform1f(PU.uPosterize, state.posterize);
  gl.uniform1f(PU.uScan, state.scan);
  gl.uniform1f(PU.uHueRot, hueRotPh);
  gl.uniform1f(PU.uChanSplit, Math.min(1, state.chanSplit + (gBurst+arBurst)*0.6));
  gl.uniform1f(PU.uChanSwap, state.chanSwap);
  gl.uniform1f(PU.uDropout, Math.min(1, state.dropout + (gBurst+arBurst)*0.4));
  gl.uniform1f(PU.uDither, state.dither);
  gl.uniform1f(PU.uNoiseG, Math.min(1, state.noiseG + (gBurst+arBurst)*0.5));
  gl.uniform1f(PU.uInterlace, state.interlace);
  gl.uniform1f(PU.uRD, state.rd);
  { const _rt = hexToRgb(state.tint); gl.uniform3f(PU.uTint, _rt[0], _rt[1], _rt[2]); }
  gl.uniform1f(PU.uTintA, state.tintA);
  gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, fxTex); gl.uniform1i(PU.uFx, 1);
  gl.activeTexture(gl.TEXTURE0);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

function renderScene(w, h){
  /* pick (or reuse) the assembled program for this stack + renderer */
  const req = cache.request(state.stack.filter(s => !s.mute).map(s => s.t), state.rend);
  if(req.ready) curEntry = req.entry;
  if(req.error && !shaderErrShown){ shaderErrShown = true; toast('shader error \u2014 see console'); console.error(req.error); }
  if(!curEntry) return;              // first program still linking; nothing to draw yet
  const entry = curEntry;

  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, tex);

  if(state.rend === 5){
    const rdOn = state.rd > 0.5;
    const rw = rdOn ? Math.min(w, 384) : w;
    const rh = rdOn ? Math.max(1, Math.round(rw * h / w)) : h;
    const sizeChanged = !(fbW === rw && fbH === rh && fbTex.length === 2);
    ensureFB(rw, rh);
    if(paused && !exporting && !sizeChanged){
      presentFeedback(w, h, fbRead);   // frozen: re-present last generation
      return;
    }
    gl.useProgram(entry.prog);
    bindQuad(entry.aPos);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    setUniforms(entry, rw, rh);
    let rdi = fbRead;
    const iters = rdOn ? 8 : 1;   // RD needs many Gray-Scott steps to form structure
    for(let it = 0; it < iters; it++){
      const write = 1 - rdi;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbFbo[write]);
      gl.viewport(0, 0, rw, rh);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, fbTex[rdi]);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      rdi = write;
    }
    if(rdOn){
      /* colour pass: render the folded + tinted image so folds/tint drive RD colour */
      ensureFx(w, h);
      gl.uniform1f(entry.locs.uRDColorPass, 1.0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fxFbo);
      gl.viewport(0, 0, w, h);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.uniform1f(entry.locs.uRDColorPass, 0.0);
    }
    /* present (upscales the capped RD buffer to the canvas) */
    presentFeedback(w, h, rdi);
    fbRead = rdi;
  } else {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.useProgram(entry.prog);
    bindQuad(entry.aPos);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    setUniforms(entry, w, h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}

let exporting = false;
let paused = false;

function togglePause(){
  paused = !paused;
  const b = $('pauseBtn');
  b.innerHTML = paused ? '&#9654;' : '&#10074;&#10074;';
  b.classList.toggle('on', paused);
  toast(paused ? 'paused' : 'playing');
}
$('pauseBtn').addEventListener('click', togglePause);
window.addEventListener('keydown', e=>{
  if((e.ctrlKey || e.metaKey) && !e.altKey){
    const k = e.key.toLowerCase();
    const ae = document.activeElement, tag = ae && ae.tagName, ty = ae && ae.type;
    const typing = tag === 'TEXTAREA' || (tag === 'INPUT' && (ty === 'text' || ty === 'number' || ty === 'search'));
    if(!typing && k === 'z' && !e.shiftKey){ e.preventDefault(); undo(); return; }
    if(!typing && (k === 'y' || (k === 'z' && e.shiftKey))){ e.preventDefault(); redo(); return; }
  }
  if(pic.open()) return;
  if(e.code === 'Space'){
    const t = document.activeElement && document.activeElement.tagName;
    if(t === 'INPUT' || t === 'SELECT' || t === 'TEXTAREA' || t === 'BUTTON') return;
    e.preventDefault();
    togglePause();
  }
  if(e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if(k === 'shift'){ heldKeys.add('shift'); return; }
  if((k in NAV_KEYS) || k === 'q' || k === 'e'){
    if(navTyping()) return;
    e.preventDefault();
    heldKeys.add(k);
  }
});
window.addEventListener('keyup', e=>{
  const k = e.key.toLowerCase();
  heldKeys.delete(k);
  if(!heldKeys.size || (heldKeys.size === 1 && heldKeys.has('shift'))){
    if(_navDirty){ _navDirty = false; pushHistory(); pic.moved(); }
  }
});
window.addEventListener('blur', ()=>{ heldKeys.clear(); if(_navDirty){ _navDirty = false; pushHistory(); } });

/* ================= audio reactivity ================= */
const AUD = { ctx:null, analyser:null, freq:null, node:null, elNode:null, mediaEl:null, stream:null, bass:0, mid:0, treble:0, level:0, beat:0, _refr:0, _prevKick:0, hist:new Float32Array(43), hi:0, recDest:null };
let AR = {};        // per-target additive offsets, recomputed each frame
let arBurst = 0;    // audio glitch-burst, added to gBurst consumers
// --- offline FFT audio analysis (for synced HQ export; mirrors the live analyser) ---
function _fft(re, im){
  const n = re.length;
  for(let i=1,j=0;i<n;i++){ let bit=n>>1; for(;j&bit;bit>>=1) j^=bit; j^=bit; if(i<j){ const tr=re[i];re[i]=re[j];re[j]=tr; const ti=im[i];im[i]=im[j];im[j]=ti; } }
  for(let len=2;len<=n;len<<=1){ const ang=-2*Math.PI/len, wr=Math.cos(ang), wi=Math.sin(ang);
    for(let i=0;i<n;i+=len){ let cwr=1,cwi=0;
      for(let k=0;k<len/2;k++){ const ur=re[i+k],ui=im[i+k]; const br=re[i+k+len/2],bi=im[i+k+len/2];
        const vr=br*cwr-bi*cwi, vi=br*cwi+bi*cwr;
        re[i+k]=ur+vr; im[i+k]=ui+vi; re[i+k+len/2]=ur-vr; im[i+k+len/2]=ui-vi;
        const nwr=cwr*wr-cwi*wi; cwi=cwr*wi+cwi*wr; cwr=nwr; } } }
}
function makeOfflineAudio(chL, chR, sampleRate, fps, startSec){
  const N=2048, half=N/2; const re=new Float32Array(N), im=new Float32Array(N);
  const win=new Float32Array(N); for(let i=0;i<N;i++) win[i]=0.5-0.5*Math.cos(2*Math.PI*i/(N-1));
  const smoothMag=new Float32Array(half); const minDb=-100,maxDb=-30,smoothC=0.6;
  const A={bass:0,mid:0,treble:0,level:0,beat:0,_refr:0,_prevKick:0,hist:new Float32Array(43),hi:0}; const dt=1/fps;
  return function(fn){
    const center=Math.floor(((startSec||0) + fn/fps)*sampleRate);
    for(let i=0;i<N;i++){ const s=center-N+i+1; let v=0; if(s>=0&&s<chL.length) v=(chL[s]+chR[s])*0.5; re[i]=v*win[i]; im[i]=0; }
    _fft(re,im);
    for(let k=0;k<half;k++){ const mag=Math.sqrt(re[k]*re[k]+im[k]*im[k])/N; smoothMag[k]=smoothC*smoothMag[k]+(1-smoothC)*mag; }
    const g=state.audioGain;
    const band=(a,b)=>{ let s=0,c=0; const i0=Math.floor(a*half),i1=Math.floor(b*half); for(let k=i0;k<i1;k++){ const db=20*Math.log10(smoothMag[k]||1e-9); const byte=Math.max(0,Math.min(255,255*(db-minDb)/(maxDb-minDb))); s+=byte;c++; } return c?(s/c)/255:0; };
    const bass=Math.min(1,band(0,0.04)*g), mid=Math.min(1,band(0.04,0.18)*g), treble=Math.min(1,band(0.18,0.5)*g);
    const level=Math.min(1,(bass*0.5+mid*0.35+treble*0.25)*1.2);
    const k=0.12+state.audioResp*0.75;
    A.bass+=(bass-A.bass)*k; A.mid+=(mid-A.mid)*k; A.treble+=(treble-A.treble)*k; A.level+=(level-A.level)*k;
    const kick=Math.min(1,band(0.002,0.025)*g);
    const H=A.hist,M=H.length; let hs=0; for(let i=0;i<M;i++)hs+=H[i]; const havg=hs/M; let hv=0; for(let i=0;i<M;i++){const d=H[i]-havg;hv+=d*d;} const hstd=Math.sqrt(hv/M);
    const kk=2.2-state.beatSens*1.8; const thr=havg+kk*hstd+0.015; const rising=kick>A._prevKick+0.004;
    if(kick>thr&&kick>0.08&&rising&&A._refr<=0){A.beat=1;A._refr=0.10;} else A.beat=Math.max(0,A.beat-dt*4.0);
    A._refr=Math.max(0,A._refr-dt); A._prevKick=kick; H[A.hi]=kick; A.hi=(A.hi+1)%M;
    return A;
  };
}
const AR_BANDS = ['bass','mid','treble','level','beat'];
const AR_BLABEL = { bass:'Bass', mid:'Mid', treble:'Treble', level:'Level', beat:'Beat' };
// AR targets are auto-derived from every sensible slider: real range -> scale + clamp, so all params react
const AR_LABEL = { zoom:'Zoom', twist:'Twist', rot:'Rotate', shiftX:'Pan X', shiftY:'Pan Y', depth:'Depth', step:'Step / RD Feed', ripple:'Ripple', chroma:'Chroma', wobble:'Wobble', fbAmt:'Feedback', exposure:'Exposure', contrast:'Contrast', sat:'Saturation', warm:'Warmth', hue:'Hue', tintA:'Tint amount', vign:'Vignette', grain:'Grain', posterize:'Posterize', scan:'Scanlines', chanSplit:'Channel split', chanSwap:'Channel swap', dropout:'Dropout', dither:'Dither', noiseG:'Noise', interlace:'Interlace', stutter:'Stutter', jitter:'Jitter', burst:'Glitch burst', mosh:'Datamosh', driftRate:'Drift speed', spinRate:'Spin speed', hueRate:'Hue-cycle speed', frame:'Frame', frameW:'Frame width', srcScale:'Source scale', srcHue:'Source hue', srcVar:'Source variance', pulse:'Pulse', sway:'Sway', mblur:'Motion blur', ifsN:'IFS iterations', ifsScale:'IFS contraction', ifsRot:'IFS rotation', ifsCx:'IFS fixed X', ifsCy:'IFS fixed Y', ifsZ:'IFS z-tunnel', fluidStir:'Fluid stir', fluidVort:'Fluid vorticity', fluidDye:'Fluid dye mix', fluidInject:'Fluid inject', fluidWind:'Fluid wind', fluidWindDir:'Fluid wind dir', caMix:'CA mix', caRate:'CA speed', caDecay:'CA trail', caDensity:'CA density', caImgFeed:'CA image feed', caAudio:'CA audio burst' };
const AR_TUNE = { ripple:{mult:3.0,max:4}, chroma:{mult:1.2}, depth:{mult:0.5}, twist:{mult:0.5}, rot:{mult:0.35}, hue:{mult:0.5}, srcHue:{mult:0.4}, posterize:{mult:0.5}, dither:{mult:0.5}, zoom:{mult:0.125}, ifsRot:{mult:0.35}, ifsN:{mult:0.4} };
const AR_MOTION = { drift:'driftRate', spin:'spinRate', hueCycle:'hueRate' };   // rate targets (added to accumulators)
const AR_RATE_META = { driftRate:{s:3}, spinRate:{s:3}, hueRate:{s:2.5} };
const AR_SPECIAL = { burst:{s:1} };
const AR_EXCLUDE = new Set(['audioGain','audioResp','beatSens','rd','burst','ifsOn','fluidOn','fluidRes','fluidIters','fluidTilt','fluidTiltGain','caOn','caRes','caView','caPause','caFromImage','caRule']);
const AR_GROUPS = [
  ['Geometry', ['zoom','twist','rot','shiftX','shiftY','depth','step','ripple','chroma','wobble']],
  ['Feedback', ['fbAmt']],
  ['Grade', ['exposure','contrast','sat','warm','hue','tintA','vign','grain','posterize','scan']],
  ['Glitch', ['chanSplit','chanSwap','dropout','dither','noiseG','interlace','stutter','jitter','burst','mosh']],
  ['Motion', ['driftRate','spinRate','hueRate','pulse','sway','mblur']],
  ['Frame / source', ['frame','frameW','srcScale','srcHue','srcVar']],
  ['IFS', ['ifsScale','ifsRot','ifsZ','ifsN','ifsCx','ifsCy']],
  ['Fluid', ['fluidStir','fluidVort','fluidDye','fluidInject','fluidWind','fluidWindDir']],
  ['Cellular automata', ['caMix','caRate','caDecay','caDensity','caImgFeed','caAudio']],
];
const AR_DIRECT = {}, AR_TLABEL = {}, AR_SCALE = {};
function buildAR(){
  for(const s of sliders){
    const id = s[0];
    if(AR_EXCLUDE.has(id) || (id in AR_MOTION)) continue;
    const el = $(id); if(!el || el.tagName !== 'INPUT') continue;
    const mn = +el.min, mx = +el.max;
    if(!isFinite(mn) || !isFinite(mx) || mx <= mn) continue;
    const tune = AR_TUNE[id] || {};
    const mult = (tune.mult != null) ? tune.mult : 0.55;
    AR_DIRECT[id] = { k:id, s:(mx-mn)*mult, min:mn, max:(tune.max != null ? tune.max : mx) };
  }
  for(const t in AR_DIRECT){ AR_TLABEL[t] = AR_LABEL[t] || t; AR_SCALE[t] = AR_DIRECT[t].s; }
  for(const t in AR_RATE_META){ AR_TLABEL[t] = AR_LABEL[t] || t; AR_SCALE[t] = AR_RATE_META[t].s; }
  for(const t in AR_SPECIAL){ AR_TLABEL[t] = AR_LABEL[t] || t; AR_SCALE[t] = AR_SPECIAL[t].s; }
}
let nextOpId = 1;
function bandVal(b){ return b==='bass'?AUD.bass : b==='mid'?AUD.mid : b==='treble'?AUD.treble : b==='beat'?AUD.beat : AUD.level; }
// resolve a "fold:<id>:<pi|rot>" target to the live slot + clamp range, or null if the fold is gone
function foldMeta(target){
  const parts = target.split(':'); const id = +parts[1], key = parts[2];
  const slot = state.stack.find(s => s.id === id); if(!slot) return null;
  if(key === 'rot') return { slot, key:'rot', min:-180, max:180 };
  const pi = +key, pr = OPS[slot.t].params[pi]; if(!pr) return null;
  return { slot, key:pi, min:pr[1], max:pr[2] };
}
let _arSaved = null;
function applyAR(){
  _arSaved = { s:{}, f:[] };
  for(const t in AR){
    const off = AR[t]; if(!off) continue;
    if(t.indexOf('fold:') === 0){
      const fm = foldMeta(t); if(!fm) continue;
      const cur = fm.key === 'rot' ? fm.slot.rot : fm.slot.p[fm.key];
      _arSaved.f.push({ fm, v:cur });
      const nv = Math.max(fm.min, Math.min(fm.max, cur + off));
      if(fm.key === 'rot') fm.slot.rot = nv; else fm.slot.p[fm.key] = nv;
    } else if(AR_DIRECT[t]){
      const d = AR_DIRECT[t], key = d.k;
      if(!(key in _arSaved.s)) _arSaved.s[key] = state[key];
      let v = state[key] + off;
      if(d.min !== undefined) v = Math.max(d.min, v);
      if(d.max !== undefined) v = Math.min(d.max, v);
      state[key] = v;
    }
  }
}
function restoreAR(){ if(_arSaved){ for(const k in _arSaved.s) state[k] = _arSaved.s[k]; for(const e of _arSaved.f){ if(e.fm.key==='rot') e.fm.slot.rot = e.v; else e.fm.slot.p[e.fm.key] = e.v; } _arSaved = null; } }
// --- per-control AR toggle buttons ---
function arHasRoute(target){ return state.aroutes.some(r => r.target === target); }
function arToggle(target){
  if(arHasRoute(target)) state.aroutes = state.aroutes.filter(r => r.target !== target);
  else state.aroutes.push({ band:'level', target, amt:0.6 });
  renderRoutes(); syncARButtons();
}
function arBtn(target){
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'arbtn'; b.textContent = '\u266a'; b.title = 'React to audio'; b.dataset.art = target;
  b.classList.toggle('on', arHasRoute(target));
  b.addEventListener('click', e => { e.stopPropagation(); e.preventDefault(); arToggle(target); });
  return b;
}
function syncARButtons(){ document.querySelectorAll('.arbtn').forEach(b => b.classList.toggle('on', arHasRoute(b.dataset.art))); }
function injectARButtons(){
  for(const s of sliders){ const id = s[0];
    const target = (id in AR_MOTION) ? AR_MOTION[id] : (AR_TLABEL[id] ? id : null);
    if(!target) continue;
    const el = $(id); if(!el || !el.closest) continue;
    const row = el.closest('.row'); if(!row || row.querySelector('.arbtn')) continue;
    row.appendChild(arBtn(target));
  }
  syncARButtons();
}

async function audioEnable(on){
  state.audioOn = on ? 1 : 0;
  if(on){
    try {
      if(!AUD.ctx) AUD.ctx = new (window.AudioContext || window.webkitAudioContext)();
      if(AUD.ctx.state === 'suspended') await AUD.ctx.resume();
      if(!AUD.analyser){ AUD.analyser = AUD.ctx.createAnalyser(); AUD.analyser.fftSize = 1024; AUD.analyser.smoothingTimeConstant = 0.6; AUD.freq = new Uint8Array(AUD.analyser.frequencyBinCount); }
      await audioSetMode(state.audioMode);
    } catch(e){ toast('Audio: ' + (e && e.message ? e.message : e)); state.audioOn = 0; }
  } else {
    if(AUD.mediaEl){ try{ AUD.mediaEl.pause(); }catch(_){} }
  }
  syncUI();
}
async function audioSetMode(mode){
  state.audioMode = mode;
  if(!AUD.ctx || !AUD.analyser) return;
  try { if(AUD.node) AUD.node.disconnect(AUD.analyser); } catch(_){}
  try { AUD.analyser.disconnect(); } catch(_){}
  if(AUD.stream){ AUD.stream.getTracks().forEach(t=>t.stop()); AUD.stream = null; }
  if(mode === 'mic'){
    AUD.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation:false, autoGainControl:false, noiseSuppression:false } });
    AUD.node = AUD.ctx.createMediaStreamSource(AUD.stream);
    AUD.node.connect(AUD.analyser);   // analyser only (no speaker => no feedback)
  } else {
    if(!AUD.mediaEl){ toast('Load an audio file first'); return; }
    if(!AUD.elNode) AUD.elNode = AUD.ctx.createMediaElementSource(AUD.mediaEl);  // once per element
    AUD.node = AUD.elNode;
    AUD.node.connect(AUD.analyser);
    AUD.analyser.connect(AUD.ctx.destination);   // route file to speakers
    AUD.mediaEl.play().catch(()=>{});
  }
}
function audioLoadFile(file){
  if(!file) return;
  AUD.file = file;
  if(!AUD.mediaEl){ AUD.mediaEl = new Audio(); AUD.mediaEl.loop = true; }
  try{ if(AUD.mediaEl.src) URL.revokeObjectURL(AUD.mediaEl.src); }catch(_){}
  AUD.mediaEl.src = URL.createObjectURL(file);
  state.audioMode = 'file';
  if(state.audioOn) audioSetMode('file'); else audioEnable(true);
}
function audioSample(dt){
  if(!state.audioOn || !AUD.analyser){ AUD.bass=AUD.mid=AUD.treble=AUD.level=0; AUD.beat=Math.max(0,AUD.beat-dt*3.5); return; }
  AUD.analyser.getByteFrequencyData(AUD.freq);
  const nb = AUD.freq.length, g = state.audioGain;
  const band = (a,b)=>{ let s=0,c=0; const i0=Math.floor(a*nb), i1=Math.floor(b*nb); for(let i=i0;i<i1;i++){ s+=AUD.freq[i]; c++; } return c ? (s/c)/255 : 0; };
  const bass = Math.min(1, band(0.00,0.04)*g), mid = Math.min(1, band(0.04,0.18)*g), treble = Math.min(1, band(0.18,0.50)*g);
  const level = Math.min(1, (bass*0.5 + mid*0.35 + treble*0.25) * 1.2);
  const k = 0.12 + state.audioResp*0.75;
  AUD.bass += (bass-AUD.bass)*k; AUD.mid += (mid-AUD.mid)*k; AUD.treble += (treble-AUD.treble)*k; AUD.level += (level-AUD.level)*k;
  // beat: adaptive onset on an ISOLATED kick band vs a rolling local average (robust across tracks)
  const kick = Math.min(1, band(0.002, 0.025) * g);          // ~40-540Hz, isolates the kick transient
  const H = AUD.hist, N = H.length;
  let hs = 0; for(let i=0;i<N;i++) hs += H[i];
  const havg = hs / N;
  let hv = 0; for(let i=0;i<N;i++){ const d = H[i] - havg; hv += d*d; }
  const hstd = Math.sqrt(hv / N);
  const kk = 2.2 - state.beatSens * 1.8;                     // high sensitivity => low k => fires more easily
  const thr = havg + kk * hstd + 0.015;
  const rising = kick > AUD._prevKick + 0.004;
  if(kick > thr && kick > 0.08 && rising && AUD._refr <= 0){ AUD.beat = 1; AUD._refr = 0.10; }
  else AUD.beat = Math.max(0, AUD.beat - dt * 4.0);
  AUD._refr = Math.max(0, AUD._refr - dt);
  AUD._prevKick = kick;
  H[AUD.hi] = kick; AUD.hi = (AUD.hi + 1) % N;
}
function audioRoutes(){
  const o = {};
  if(state.audioOn && AUD.ctx){
    for(const r of state.aroutes){
      const v = bandVal(r.band);
      let scale;
      if(r.target.indexOf('fold:') === 0){ const fm = foldMeta(r.target); if(!fm) continue; scale = (fm.max - fm.min) * 0.55; }
      else scale = AR_SCALE[r.target] || 1;
      o[r.target] = (o[r.target]||0) + v * r.amt * scale;
    }
  }
  return o;
}
function updateMeter(){
  const set=(id,v)=>{ const el=$(id); if(el) el.style.width = Math.round(Math.min(1,v)*100) + '%'; };
  set('audMBass', AUD.bass); set('audMMid', AUD.mid); set('audMTreble', AUD.treble); set('audMLevel', AUD.level);
}
let _seeking = false;
function fmtTime(t){ t = Math.max(0, t|0); const mm = (t/60)|0, ss = t%60; return mm + ':' + (ss<10?'0':'') + ss; }
function updateAudTransport(){
  const tr = $('audTransport'); if(!tr) return;
  const show = !!(AUD.mediaEl && state.audioMode === 'file');
  tr.style.display = show ? 'flex' : 'none';
  if(!show) return;
  const pb = $('audPlay'); if(pb) pb.innerHTML = AUD.mediaEl.paused ? '&#9654;' : '&#10074;&#10074;';
  const d = AUD.mediaEl.duration || 0, c = AUD.mediaEl.currentTime || 0;
  if(!_seeking){ const sk = $('audSeek'); if(sk) sk.value = d ? Math.round(c / d * 1000) : 0; }
  const tt = $('audTime'); if(tt) tt.textContent = fmtTime(c) + ' / ' + fmtTime(d);
}
function renderRoutes(){
  const host = $('aroutes'); if(!host) return;
  host.innerHTML = '';
  state.aroutes.forEach((r, i)=>{
    const row = document.createElement('div'); row.className = 'aroute';
    const bandSel = document.createElement('select');
    AR_BANDS.forEach(b=>{ const o=document.createElement('option'); o.value=b; o.textContent=AR_BLABEL[b]; if(b===r.band) o.selected=true; bandSel.appendChild(o); });
    bandSel.addEventListener('change', ()=>{ r.band = bandSel.value; });
    const arrow = document.createElement('span'); arrow.textContent = '\u2192'; arrow.style.opacity = '0.5';
    let tgtEl;
    if(r.target.indexOf('fold:') === 0){
      tgtEl = document.createElement('span'); tgtEl.className = 'foldtgt';
      const fm = foldMeta(r.target);
      if(fm){ const idx = state.stack.indexOf(fm.slot) + 1; const pl = fm.key === 'rot' ? 'Angle' : OPS[fm.slot.t].params[fm.key][0]; tgtEl.textContent = 'Fold ' + idx + ' \u00b7 ' + pl; }
      else { tgtEl.textContent = 'Fold (removed)'; tgtEl.style.opacity = '0.5'; }
    } else {
      const tgtSel = document.createElement('select');
      AR_GROUPS.forEach(g=>{ const og=document.createElement('optgroup'); og.label=g[0]; g[1].forEach(t=>{ if(!(t in AR_TLABEL)) return; const o=document.createElement('option'); o.value=t; o.textContent=AR_TLABEL[t]; if(t===r.target) o.selected=true; og.appendChild(o); }); if(og.children.length) tgtSel.appendChild(og); });
      tgtSel.addEventListener('change', ()=>{ r.target = tgtSel.value; });
      tgtEl = tgtSel;
    }
    const amt = document.createElement('input'); amt.type='range'; amt.min='-1'; amt.max='1'; amt.step='0.01'; amt.value = r.amt;
    const amtv = document.createElement('span'); amtv.className='amtv'; amtv.textContent = (+r.amt).toFixed(2);
    amt.addEventListener('input', ()=>{ r.amt = +amt.value; amtv.textContent = (+amt.value).toFixed(2); });
    const rx = document.createElement('span'); rx.className='rx'; rx.textContent='\u00d7'; rx.title='remove';
    rx.addEventListener('click', ()=>{ state.aroutes.splice(i,1); renderRoutes(); syncARButtons(); });
    arrow.className = 'arw';
    const top = document.createElement('div'); top.className = 'ar-top'; top.append(bandSel, arrow, tgtEl, rx);
    const bot = document.createElement('div'); bot.className = 'ar-bot'; bot.append(amt, amtv);
    row.append(top, bot);
    host.appendChild(row);
  });
  syncARButtons();
}

function advance(dt){
  if(!reduced && !paused){
    phase  += dt * (state.drift + (AR.driftRate||0)) * 0.6;
    spinA  += dt * (state.spin + (AR.spinRate||0)) * 0.5;
    wavePh += dt * (state.wobble * 1.5 + (AR.wobble||0) * 1.5);
    pulsePh += dt * 1.8;
    swayPh  += dt * 1.3;
    hueRotPh += dt * (state.hueCycle * 0.7 + (AR.hueRate||0));
    glitchClock += dt;
  }
  const period = state.flip ? 2 : 1;
  // Renderers wrap internally (ph = mod(uPhase, period)), so a large wrap here is safe for
  // them and keeps folds that read uPhase directly (caustics, waves, flow, 3D kaleido)
  // from snapping. Even multiple preserves alt-flip parity.
  const wrap = period * 512;
  phase = ((phase % wrap) + wrap) % wrap;
}
function pullVideo(){
  if(state.src === 'video' && vidEl && vidEl.readyState >= 2 && vidEl.videoWidth){
    setImage(vidEl, vidEl.videoWidth, vidEl.videoHeight);
    updateVidTransport();
  }
  if(camActive && camVideo && camVideo.readyState >= 2 && camVideo.videoWidth){
    setImage(camVideo, camVideo.videoWidth, camVideo.videoHeight);
  }
}
/* ================= the controls on the picture (ui/onpicture.js) =================
   Small renders of other looks use the same canvas and programs: the state and the feedback buffers are swapped for
   the length of one draw. The drift and spin clocks are shared, so a small picture shows what you will get. */
/* Your own photos, kept for Undo and for the way back after Apply: { id, source, w, h, first }.
   first is what you started from: { src: 'user', photo } or a built-in source, the camera or a video with its settings. */
const _photos = new Map();
let _photo = null, _photoN = 0;
function addPhoto(first){ _photo = { ..._srcRaw, id: ++_photoN, first: first || null }; _photos.set(_photo.id, _photo); return _photo; }
function applied(){ return state.src === 'user' && !!_photo && !!_photo.first; }
function prunePhotos(){
  const id = j => +j.slice(0, j.indexOf('|'));
  while(_undo.length > 2 && new Set(_undo.map(id)).size > 10) _undo.shift();   // big pictures: at most ten in the history
  const used = new Set([_photo, ...[..._undo, ..._redo].map(j => _photos.get(id(j)))]);
  for(const p of [...used]) if(p && p.first && p.first.photo) used.add(p.first.photo);
  for(const [k, p] of _photos) if(!used.has(p)) _photos.delete(k);
}
/* makes the live sources match state.src, after it was changed from outside the Source list */
function followSource(){
  if(state.src !== 'camera' && camActive) stopCamera();
  if(vidEl && vidEl.src){ if(state.src === 'video') vidEl.play().catch(()=>{}); else vidEl.pause(); }
  if(GENS[state.src]) applySource();
  else if(state.src === 'user' && _photo && _srcRaw.source !== _photo.source) setImage(_photo.source, _photo.w, _photo.h);
  else if(state.src === 'camera' && !camActive){ _preCameraSrc = 'lake'; return startCamera().then(() => { syncUI(); pic.watch(); }); }
  else refreshSourceTexture();
}
function flushHistory(){ if(_histTimer){ clearTimeout(_histTimer); _histTimer = null; } pushHistory(); }
/* the picture as it is now becomes the photo; plain(state) gives the look that shows it untouched */
async function applyPicture(plain){
  const k = 2048 / Math.max(canvas.width, canvas.height), shot = await renderStill(Math.round(canvas.width * k), Math.round(canvas.height * k), state.rend === 5 ? 1 : 2, 2048);
  if(!shot) return false;
  const cv = shot.got;
  if(state.src === 'user' && !_photo) addPhoto();
  flushHistory();
  const first = applied() ? _photo.first : state.src === 'user' ? { src: 'user', photo: _photo } : { src: state.src, seed: state.seed, srcScale: state.srcScale, srcHue: state.srcHue, srcVar: state.srcVar };
  state.src = 'user'; state.strokes = []; state.caOn = 0; state.fluidOn = 0; state.aspect = state.aspect === 'src' ? 'free' : state.aspect;   // all of it is in the picture now
  followSource(); setImage(cv, cv.width, cv.height); addPhoto(first);
  pic.app.adopt(plain(JSON.parse(JSON.stringify(state))), 'This is your photo now', true);
  return true;
}
async function originalPhoto(){
  if(!applied()) return;
  flushHistory();
  const { photo, ...first } = _photo.first; Object.assign(state, first); if(photo) _photo = photo;
  await followSource(); syncUI(); pushHistory(); toast('Back to the original photo');
}
function swapFB(f){ const o = {fbTex, fbFbo, fbW, fbH, fbRead, fxTex, fxFbo, fxW, fxH}; ({fbTex, fbFbo, fbW, fbH, fbRead, fxTex, fxFbo, fxW, fxH} = f); return o; }
const noFB = () => ({fbTex:[], fbFbo:[], fbW:0, fbH:0, fbRead:0, fxTex:null, fxFbo:null, fxW:0, fxH:0});
const pic = new OnPicture({
  VERSION, stage, canvas, toast,
  state: () => JSON.parse(JSON.stringify(state)), start: () => defaults,
  src: () => state.src, ownPhoto: () => !['lake', 'orbs'].includes(state.src),
  photoKey: () => (_srcRaw ? _srcRaw.source : null), live: () => state.src === 'camera' || state.src === 'video',
  ready: () => !glLost && !exporting && !recorder,
  // 1: its program is linked, 0: not yet, -1: it can't be
  linked(st){ const r = cache.request(st.stack.filter(s => !s.mute).map(s => s.t), st.rend); return r.error ? -1 : r.ready ? 1 : 0; },
  draw(st, sim, w, h){            // one frame of st at w × h on the canvas; sim keeps its feedback between calls
    if(canvas.width !== w || canvas.height !== h){ canvas.width = w; canvas.height = h; }
    const was = {...state}, ent = curEntry, p0 = paused, own = swapFB(sim.fb || noFB());
    for(const k in state) if(!(k in st)) delete state[k];
    Object.assign(state, st); paused = false;
    try { renderScene(w, h); } finally {
      sim.fb = swapFB(own); paused = p0; curEntry = ent;
      for(const k in state) if(!(k in was)) delete state[k];
      Object.assign(state, was);
    }
  },
  free(sim){ const f = sim.fb; if(!f) return; sim.fb = null; f.fbTex.forEach(t => gl.deleteTexture(t)); f.fbFbo.forEach(b => gl.deleteFramebuffer(b)); if(f.fxTex) gl.deleteTexture(f.fxTex); if(f.fxFbo) gl.deleteFramebuffer(f.fxFbo); },
  trim(n){ cache.trim(n, curEntry); },
  // hands the canvas back to the main picture, at its own size
  back(){ if(glLost) return; const dpr = Math.min(2, window.devicePixelRatio || 1); canvas.width = Math.round(canvas.clientWidth * dpr); canvas.height = Math.round(canvas.clientHeight * dpr); applyAR(); try { renderScene(canvas.width, canvas.height); } finally { restoreAR(); } },
  adopt(st, msg, rest){           // rest: starts the clocks over, so the photo stands straight after a look that turned it
    if(rest) phase = spinA = wavePh = pulsePh = swayPh = hueRotPh = glitchClock = 0;
    if(kfPlaying) kfStop();
    if(_histTimer){ clearTimeout(_histTimer); _histTimer = null; pushHistory(); }
    pickOp = -1;
    for(const k in state) if(!(k in st)) delete state[k];
    Object.assign(state, JSON.parse(JSON.stringify(st)));
    fbW = fbH = 0;                // a new look starts its feedback from black
    syncUI(); pushHistory(); if(msg) toast(msg);
  },
  play(){ if(paused) togglePause(); },
  setSource(name){ const s = $('srcSel'); s.value = name; s.dispatchEvent(new Event('change', {bubbles:true})); },
  cameraOn: () => camActive, flipCamera, applied, applyPicture, originalPhoto,
});
function frame(now){
  const dt = Math.min(0.05, (now - lastT)/1000); lastT = now;
  if(exporting || glLost){ requestAnimationFrame(frame); return; }
  if(pic.open()){ advance(dt); pullVideo(); pic.frame(dt); requestAnimationFrame(frame); return; }   // the gallery or the grid is up
  audioSample(dt); AR = audioRoutes(); arBurst = AR.burst || 0; updateMeter(); updateAudTransport();
  navStep(dt);
  stepCA(dt);
  stepFluid(dt);
  advance(dt);
  if(kfPlaying && !paused) kfTick(dt);

  fitCanvas();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.round(canvas.clientWidth * dpr);
  const h = Math.round(canvas.clientHeight * dpr);
  if(canvas.width !== w || canvas.height !== h){ canvas.width = w; canvas.height = h; }

  pullVideo();
  applyAR();
  try { renderScene(w, h); } finally { restoreAR(); }
  caPresent(w, h);
  fluidPresent(w, h);
  if(curStroke && drawDirty) drawRebuild();
  { const mb = state.mblur + (AR.mblur||0); if(mb > 0.001) motionBlurPass(w, h, mb); else mbInit = false; }
  requestAnimationFrame(frame);
}
/* GPU context loss (phones reclaim it when the tab is backgrounded): pause, then rebuild every GL
   object on restore — static programs, the fold-program cache, the source texture (re-uploaded from
   the kept source), and the lazily made targets, simulations and fluid, which rebuild on next use.
   The fold stack, settings and drawing are untouched; feedback, fluid and CA trails start fresh. */
var glLost = false;
canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); glLost = true; });
canvas.addEventListener('webglcontextrestored', () => {
  try {
    makeQuadBuf(); initPost(); initDye(); initMB();
    cache = createProgramCache(gl); curEntry = null;
    makeSourceTex();
    CAS = null; FLUID = null;
    wsTex = null; wsW = wsH = 0; wsReady = false;
    mbCur = null; mbAccum = []; mbFbo = []; mbW = mbH = 0; mbInit = false;
    fbTex = []; fbFbo = []; fbW = fbH = 0; fbRead = 0;
    fxTex = null; fxFbo = null; fxW = fxH = 0;
    if(_srcRaw) refreshSourceTexture();
    glLost = false;
  } catch(err){ console.error(err); toast('Could not restore WebGL: ' + (err && err.message ? err.message : err)); }
});
applySource();
requestAnimationFrame(frame);
buildAR();
injectARButtons();
renderLineList();
renderRoutes();
syncUI();

/* ================= record animation ================= */
let recorder = null, recChunks = [], recTimer = null;
const recBtn = $('recBtn');

// Ping-pong: fold the accumulating clock into a triangle wave so the animation runs
// forward then smoothly reverses, instead of sawtoothing back to zero (which is what
// makes recursive renderers like Panes snap once per cycle).
function phaseOut(){
  if(!state.pingpong) return phase;
  // Peak just BELOW the period: the shader does mod(uPhase, period), so a triangle that
  // touched `period` exactly would be folded back to 0 and reintroduce the very snap
  // ping-pong exists to remove.
  const L = (state.flip ? 2 : 1) - 1e-3, m2 = 2 * L;
  const x = ((phase % m2) + m2) % m2;
  return L - Math.abs(x - L);
}
function loopSeconds(){
  const period = (state.flip ? 2 : 1) * (state.pingpong ? 2 : 1);
  const rate = Math.abs(state.drift) * 0.6;
  return rate > 1e-3 ? period / rate : 0;
}

recBtn.addEventListener('click', ()=>{
  if(recorder){ recorder.stop(); return; }
  if(exporting){ toast('HQ export in progress'); return; }
  if(typeof MediaRecorder === 'undefined' || !canvas.captureStream){
    toast('recording not supported in this browser'); return;
  }
  const fps  = +$('recFps').value;
  const mbps = +$('recQ').value;
  const lenSel = $('recLen').value;
  let dur = 0;
  if(lenSel === 'loop1' || lenSel === 'loop2'){
    const L = loopSeconds();
    if(!L){ toast('set a non-zero drift for loop recording'); return; }
    dur = L * (lenSel === 'loop2' ? 2 : 1);
  } else if(lenSel !== 'manual'){
    dur = +lenSel;
  }
  const _fmt = $('recFmt') ? $('recFmt').value : 'webm';
  const _mp4 = ['video/mp4;codecs=avc1.640028','video/mp4;codecs=avc1.42E01F','video/mp4'];
  const _webm = ['video/webm;codecs=vp9','video/webm;codecs=vp8','video/webm'];
  const mimes = _fmt === 'mp4' ? _mp4.concat(_webm) : _webm;
  const mime = mimes.find(m2=> MediaRecorder.isTypeSupported(m2)) || '';
  if(_fmt === 'mp4' && !/mp4/.test(mime)) toast('MP4 not supported for live record here - saving WebM');
  const stream = canvas.captureStream(fps);
  if(state.audioOn && AUD.ctx && AUD.node){
    try {
      AUD.recDest = AUD.ctx.createMediaStreamDestination();
      AUD.node.connect(AUD.recDest);
      const atrack = AUD.recDest.stream.getAudioTracks()[0];
      if(atrack) stream.addTrack(atrack);
    } catch(_){}
  }
  recChunks = [];
  try{
    recorder = new MediaRecorder(stream, {
      mimeType: mime || undefined,
      videoBitsPerSecond: mbps * 1e6
    });
  }catch(err){
    toast('could not start recorder'); recorder = null; return;
  }
  recorder.ondataavailable = e=>{ if(e.data.size) recChunks.push(e.data); };
  recorder.onstop = ()=>{
    clearInterval(recTimer); recTimer = null;
    if(AUD.recDest){ try{ AUD.node && AUD.node.disconnect(AUD.recDest); }catch(_){} AUD.recDest = null; }
    const blob = new Blob(recChunks, {type: mime || 'video/webm'});
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `catoptron-${Date.now()}.` + (/mp4/.test(mime)?'mp4':'webm');
    a.click();
    setTimeout(()=> URL.revokeObjectURL(a.href), 4000);
    recorder = null;
    recBtn.textContent = 'Record WebM';
    recBtn.classList.remove('on');
    toast('saved animation');
  };
  phase = 0;
  const t0 = performance.now();
  recorder.start(250);
  recBtn.classList.add('on');
  recTimer = setInterval(()=>{
    const el = (performance.now() - t0) / 1000;
    recBtn.textContent = dur
      ? `\u25cf ${el.toFixed(1)} / ${dur.toFixed(1)}s`
      : `\u25cf ${el.toFixed(1)}s \u2014 stop`;
    if(dur && el >= dur && recorder) recorder.stop();
  }, 100);
});

/* ================= HQ export: WebCodecs + inline WebM muxer ================= */
/* minimal Matroska/WebM writer: one video track, clusters split on keyframes */
function WebMMuxer(width, height, codecId){
  const chunks = [];
  const txt = s => new TextEncoder().encode(s);
  const cat = arrs => {
    let n = 0; arrs.forEach(a => n += a.length);
    const o = new Uint8Array(n); let p = 0;
    arrs.forEach(a => { o.set(a, p); p += a.length; });
    return o;
  };
  const vint = n => {                       // EBML size, minimal length
    let len = 1;
    while(n > Math.pow(2, 7*len) - 2 && len < 8) len++;
    const o = new Uint8Array(len);
    let v = n;
    for(let i = len-1; i >= 0; i--){ o[i] = v & 0xff; v = Math.floor(v/256); }
    o[0] |= 0x80 >> (len-1);
    return o;
  };
  const u = n => {                          // unsigned int, minimal bytes
    const b = [];
    do { b.unshift(n & 0xff); n = Math.floor(n/256); } while(n > 0);
    return new Uint8Array(b);
  };
  const f64b = x => { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, x); return b; };
  const el = (idBytes, payload) => cat([new Uint8Array(idBytes), vint(payload.length), payload]);

  this.add = chunk => {
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    chunks.push({ ts: Math.round(chunk.timestamp/1000), key: chunk.type === 'key', data });
  };
  this.finish = () => {
    const head = el([0x1A,0x45,0xDF,0xA3], cat([
      el([0x42,0x86], u(1)),  el([0x42,0xF7], u(1)),
      el([0x42,0xF2], u(4)),  el([0x42,0xF3], u(8)),
      el([0x42,0x82], txt('webm')),
      el([0x42,0x87], u(2)),  el([0x42,0x85], u(2)),
    ]));
    const durMs = chunks.length ? chunks[chunks.length-1].ts +
      (chunks.length > 1 ? chunks[1].ts - chunks[0].ts : 33) : 0;
    const info = el([0x15,0x49,0xA9,0x66], cat([
      el([0x2A,0xD7,0xB1], u(1000000)),
      el([0x44,0x89], f64b(durMs)),
      el([0x4D,0x80], txt('catoptron')),
      el([0x57,0x41], txt('catoptron')),
    ]));
    const tracks = el([0x16,0x54,0xAE,0x6B],
      el([0xAE], cat([
        el([0xD7], u(1)),
        el([0x73,0xC5], u(1)),
        el([0x83], u(1)),
        el([0x86], txt(codecId)),
        el([0xE0], cat([ el([0xB0], u(width)), el([0xBA], u(height)) ])),
      ]))
    );
    const clusters = [];
    let cur = null, base = 0;
    for(const c of chunks){
      if(c.key || !cur || (c.ts - base) > 30000){
        if(cur) clusters.push(el([0x1F,0x43,0xB6,0x75], cat(cur)));
        base = c.ts;
        cur = [ el([0xE7], u(base)) ];
      }
      const rel = c.ts - base;
      const bh = new Uint8Array([0x81, (rel >> 8) & 0xff, rel & 0xff, c.key ? 0x80 : 0x00]);
      cur.push(el([0xA3], cat([bh, c.data])));
    }
    if(cur) clusters.push(el([0x1F,0x43,0xB6,0x75], cat(cur)));
    const segment = el([0x18,0x53,0x80,0x67], cat([info, tracks, ...clusters]));
    return new Blob([head, segment], { type: 'video/webm' });
  };
}

const hqBtn = $('hqBtn');
let hqAbort = false;

function MP4Muxer(width, height, fps){
  const chunks = [], samples = [];
  let avcC = null;
  const aChunks = [], aSizes = []; let asc = null, aSR = 0, aCh = 2;
  const u16 = n => [(n>>>8)&255, n&255];
  const u32 = n => [(n>>>24)&255,(n>>>16)&255,(n>>>8)&255,n&255];
  const s4  = s => [s.charCodeAt(0),s.charCodeAt(1),s.charCodeAt(2),s.charCodeAt(3)];
  const cstr= s => { const a=[]; for(let i=0;i<s.length;i++) a.push(s.charCodeAt(i)); a.push(0); return a; };
  const cat = arrs => { let o=[]; for(const a of arrs) o = o.concat(a); return o; };
  const box = (t, ...p) => { const b = cat(p); return cat([u32(b.length+8), s4(t), b]); };
  const fbox= (t, v, f, ...p) => box(t, cat([[v],[(f>>>16)&255,(f>>>8)&255,f&255]]), ...p);
  const desclen = n => { const b=[]; do { let x=n & 0x7f; n>>=7; if(b.length) x|=0x80; b.unshift(x); } while(n>0); return b; };
  const MATRIX = cat([u32(0x00010000),u32(0),u32(0), u32(0),u32(0x00010000),u32(0), u32(0),u32(0),u32(0x40000000)]);
  return {
    add(chunk, meta){
      if(!avcC && meta && meta.decoderConfig && meta.decoderConfig.description)
        avcC = new Uint8Array(meta.decoderConfig.description);
      const b = new Uint8Array(chunk.byteLength); chunk.copyTo(b);
      chunks.push(b); samples.push({ size: b.byteLength, key: chunk.type === 'key' });
    },
    setAudio(sr, ch){ aSR = sr; aCh = ch || 2; },
    addAudio(chunk, meta){
      if(!asc && meta && meta.decoderConfig && meta.decoderConfig.description) asc = new Uint8Array(meta.decoderConfig.description);
      const b = new Uint8Array(chunk.byteLength); chunk.copyTo(b); aChunks.push(b); aSizes.push(b.byteLength);
    },
    finish(){
      const N = samples.length;
      if(!avcC) avcC = new Uint8Array([1,66,0,31,255,225,0,0,1,0,0]);
      const hasAudio = aChunks.length > 0 && asc && aSR > 0;
      const ftyp = box('ftyp', s4('isom'), u32(512), s4('isom'), s4('iso2'), s4('avc1'), s4('mp41'));
      let vBytes = 0; for(const s of samples) vBytes += s.size;
      let aBytes = 0; for(const s of aSizes) aBytes += s;
      const mdatH = cat([u32(vBytes + aBytes + 8), s4('mdat')]);
      const keys = []; samples.forEach((s,i)=>{ if(s.key) keys.push(i+1); });
      const AF = aSizes.length, aSamplesTotal = AF * 1024;
      const aDurMovie = hasAudio ? Math.round(aSamplesTotal / aSR * fps) : 0;
      const movieDur = Math.max(N, aDurMovie);
      const videoTrak = (dataOffset)=>{
        const stts = fbox('stts',0,0, u32(1), u32(N), u32(1));
        const stss = fbox('stss',0,0, u32(keys.length), cat(keys.map(u32)));
        const stsc = fbox('stsc',0,0, u32(1), u32(1), u32(N), u32(1));
        const stsz = fbox('stsz',0,0, u32(0), u32(N), cat(samples.map(s=>u32(s.size))));
        const stco = fbox('stco',0,0, u32(1), u32(dataOffset));
        const avc1 = box('avc1', [0,0,0,0,0,0], u16(1), u16(0), u16(0), cat([u32(0),u32(0),u32(0)]),
          u16(width), u16(height), u32(0x00480000), u32(0x00480000), u32(0),
          u16(1), new Array(32).fill(0), u16(0x0018), u16(0xFFFF), box('avcC', [...avcC]));
        const stbl = box('stbl', fbox('stsd',0,0, u32(1), avc1), stts, stss, stsc, stsz, stco);
        const minf = box('minf', fbox('vmhd',0,1, u16(0), u16(0),u16(0),u16(0)),
          box('dinf', fbox('dref',0,0, u32(1), fbox('url ',0,1))), stbl);
        const mdia = box('mdia',
          fbox('mdhd',0,0, u32(0),u32(0), u32(fps), u32(N), u16(0x55C4), u16(0)),
          fbox('hdlr',0,0, u32(0), s4('vide'), cat([u32(0),u32(0),u32(0)]), cstr('VideoHandler')), minf);
        return box('trak',
          fbox('tkhd',0,7, u32(0),u32(0), u32(1), u32(0), u32(N), u32(0),u32(0), u16(0),u16(0), u16(0),u16(0),
            MATRIX, u32(width*65536), u32(height*65536)), mdia);
      };
      const audioTrak = (aOffset)=>{
        const dsi = cat([[0x05], desclen(asc.length), [...asc]]);
        const dcdBody = cat([[0x40], [0x15], [0,0,0], u32(128000), u32(128000), dsi]);
        const dcd = cat([[0x04], desclen(dcdBody.length), dcdBody]);
        const slc = cat([[0x06], desclen(1), [0x02]]);
        const esBody = cat([u16(0), [0], dcd, slc]);
        const esDesc = cat([[0x03], desclen(esBody.length), esBody]);
        const esdsBox = fbox('esds', 0, 0, esDesc);
        const mp4a = box('mp4a', [0,0,0,0,0,0], u16(1), u32(0), u32(0), u16(aCh), u16(16), u16(0), u16(0), u32((aSR*65536)>>>0), esdsBox);
        const stts = fbox('stts',0,0, u32(1), u32(AF), u32(1024));
        const stsc = fbox('stsc',0,0, u32(1), u32(1), u32(AF), u32(1));
        const stsz = fbox('stsz',0,0, u32(0), u32(AF), cat(aSizes.map(u32)));
        const stco = fbox('stco',0,0, u32(1), u32(aOffset));
        const stbl = box('stbl', fbox('stsd',0,0, u32(1), mp4a), stts, stsc, stsz, stco);
        const minf = box('minf', fbox('smhd',0,0, u16(0), u16(0)),
          box('dinf', fbox('dref',0,0, u32(1), fbox('url ',0,1))), stbl);
        const mdia = box('mdia',
          fbox('mdhd',0,0, u32(0),u32(0), u32(aSR), u32(aSamplesTotal), u16(0x55C4), u16(0)),
          fbox('hdlr',0,0, u32(0), s4('soun'), cat([u32(0),u32(0),u32(0)]), cstr('SoundHandler')), minf);
        return box('trak',
          fbox('tkhd',0,7, u32(0),u32(0), u32(2), u32(0), u32(aDurMovie), u32(0),u32(0), u16(0),u16(0), u16(0x0100),u16(0),
            MATRIX, u32(0), u32(0)), mdia);
      };
      const buildMoov = (vOffset, aOffset)=>{
        const traks = [videoTrak(vOffset)];
        if(hasAudio) traks.push(audioTrak(aOffset));
        return box('moov',
          fbox('mvhd',0,0, u32(0),u32(0), u32(fps), u32(movieDur), u32(0x00010000), u16(0x0100), u16(0),
            cat([u32(0),u32(0)]), MATRIX, cat([u32(0),u32(0),u32(0),u32(0),u32(0),u32(0)]), u32(hasAudio?3:2)),
          ...traks);
      };
      const moov0 = buildMoov(0, 0);
      const vOffset = ftyp.length + moov0.length + mdatH.length;
      const aOffset = vOffset + vBytes;
      const moov = buildMoov(vOffset, aOffset);
      return new Blob([Uint8Array.from(ftyp), Uint8Array.from(moov), Uint8Array.from(mdatH), ...chunks, ...aChunks], {type:'video/mp4'});
    }
  };
}

async function pickH264(w, h, bitrate, fps){
  // constrained-baseline first (no B-frames, no ctts needed), then main, then high; several levels so one fits the resolution
  const codecs = [
    'avc1.42E028','avc1.42E029','avc1.42E02A','avc1.42E032','avc1.42E033','avc1.42E034',
    'avc1.4D4028','avc1.4D402A','avc1.4D4032','avc1.4D4034',
    'avc1.640028','avc1.64002A','avc1.640032','avc1.640034'
  ];
  for(const codec of codecs){
    try{
      const s = await VideoEncoder.isConfigSupported({codec, width:w, height:h, bitrate, framerate:fps});
      if(s && s.supported) return codec;
    }catch(_){}
  }
  return null;
}

async function pickCodec(w, h, bitrate, fps){
  const tries = [['vp09.00.10.08','V_VP9'], ['vp8','V_VP8']];
  for(const [codec, idc] of tries){
    try{
      const s = await VideoEncoder.isConfigSupported({codec, width:w, height:h, bitrate, framerate:fps});
      if(s.supported) return [codec, idc];
    }catch(_){}
  }
  return null;
}

hqBtn.addEventListener('click', async ()=>{
  if(exporting){ hqAbort = true; return; }
  if(recorder){ toast('stop the live recording first'); return; }
  if(typeof VideoEncoder === 'undefined'){ toast('WebCodecs not supported in this browser'); return; }

  const fps  = +$('recFps').value;
  const mbps = +$('recQ').value;
  const lenSel = $('recLen').value;
  const fmt = $('recFmt') ? $('recFmt').value : 'webm';
  // can we sync + mux the loaded audio file? if so, export starts at the scrubber position
  const codecsOK = typeof AudioEncoder !== 'undefined' && typeof AudioData !== 'undefined';
  const syncBoxOn = $('hqSyncAudio') && $('hqSyncAudio').checked;
  // audio can come from the Audio panel's file, or from the video source's own track
  const panelAudio = state.audioOn && state.audioMode === 'file' && AUD.file && AUD.mediaEl && isFinite(AUD.mediaEl.duration);
  const videoAudio = state.src === 'video' && vidFileObj && vidEl && isFinite(vidEl.duration);
  const audioFrom = panelAudio ? 'panel' : (videoAudio ? 'video' : null);
  const canSyncAudio = fmt === 'mp4' && syncBoxOn && codecsOK && !!audioFrom;
  const audioFile = !canSyncAudio ? null : (audioFrom === 'panel' ? AUD.file : vidFileObj);
  const audioMediaEl = !canSyncAudio ? null : (audioFrom === 'panel' ? AUD.mediaEl : vidEl);
  const startTime = canSyncAudio ? Math.max(0, audioMediaEl.currentTime || 0) : 0;
  const period = state.flip ? 2 : 1;
  let dur;
  if(lenSel === 'manual'){
    if(canSyncAudio){ dur = Math.max(0.2, audioMediaEl.duration - startTime); }   // scrub position -> end of media
    else { toast('manual length is live-record only \u2014 pick a duration (or load an audio file + MP4 to export from the scrubber to the end of the track)'); return; }
  } else if(lenSel === 'loop1' || lenSel === 'loop2'){
    const L = loopSeconds();
    if(!L){ toast('set a non-zero drift for loop export'); return; }
    dur = L * (lenSel === 'loop2' ? 2 : 1);
  } else dur = +lenSel;
  const frames = Math.max(1, Math.round(dur * fps));

  /* exact per-frame clock steps: loops close by construction */
  let phaseStep;
  if(lenSel === 'loop1')      phaseStep = period / frames;
  else if(lenSel === 'loop2') phaseStep = 2 * period / frames;
  else                        phaseStep = (1/fps) * state.drift * 0.6;
  const spinStep = (1/fps) * state.spin * 0.5;
  const waveStep = (1/fps) * state.wobble * 1.5;

  /* target size at current aspect, even dims, capped */
  const arNow = canvas.width / Math.max(1, canvas.height);
  const cap = Math.min(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), 4096);
  let eh = +$('hqSize').value;
  let ew = Math.round(eh * arNow);
  const shrink = Math.min(1, cap / Math.max(ew, eh));
  ew = Math.floor(ew * shrink / 2) * 2;
  eh = Math.floor(eh * shrink / 2) * 2;

  let mux, codec, codecId, ext, cfg;
  if(fmt === 'mp4'){
    codec = await pickH264(ew, eh, mbps*1e6, fps);
    if(!codec){ toast('H.264 (MP4) not supported here - use WebM'); return; }
    mux = new MP4Muxer(ew, eh, fps); codecId = codec; ext = 'mp4';
    cfg = {codec, width:ew, height:eh, bitrate:mbps*1e6, framerate:fps, avc:{format:'avc'}};
  } else {
    const picked = await pickCodec(ew, eh, mbps*1e6, fps);
    if(!picked){ toast('no supported video codec (VP9/VP8)'); return; }
    codec = picked[0]; codecId = picked[1];
    mux = new WebMMuxer(ew, eh, codecId); ext = 'webm';
    cfg = {codec, width:ew, height:eh, bitrate:mbps*1e6, framerate:fps};
  }
  // --- synced audio: decode the file + AAC encoder (MP4 + file source only; any failure => silent video) ---
  let audioEncoder = null, offlineSampler = null, syncAudio = false, audioBuffer = null, audioCh = 2;
  const wantAudio = canSyncAudio;
  let encErr = null;
  if(wantAudio){
    try {
      const abuf = await audioFile.arrayBuffer();   // works for video containers too (the audio track is decoded)
      const dctx = new (window.AudioContext || window.webkitAudioContext)();
      audioBuffer = await dctx.decodeAudioData(abuf.slice(0));
      try { dctx.close(); } catch(_){}
      audioCh = Math.min(2, audioBuffer.numberOfChannels);
      const asr = audioBuffer.sampleRate;
      const sup = await AudioEncoder.isConfigSupported({ codec:'mp4a.40.2', sampleRate:asr, numberOfChannels:audioCh, bitrate:128000 });
      if(sup && sup.supported){
        mux.setAudio(asr, audioCh);
        audioEncoder = new AudioEncoder({ output:(c,meta)=>mux.addAudio(c,meta), error:e=>{ encErr = e; } });
        audioEncoder.configure({ codec:'mp4a.40.2', sampleRate:asr, numberOfChannels:audioCh, bitrate:128000 });
        const L = audioBuffer.getChannelData(0);
        const R = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : L;
        // AR is driven by the Audio panel only; a video's own track is muxed, not routed
        offlineSampler = (audioFrom === 'panel') ? makeOfflineAudio(L, R, asr, fps, startTime) : null;
        syncAudio = true;
      }
    } catch(e){ syncAudio = false; audioEncoder = null; }
  }
  const encoder = new VideoEncoder({
    output: (chunk, meta) => mux.add(chunk, meta),
    error:  e => { encErr = e; }
  });
  encoder.configure(cfg);

  exporting = true; hqAbort = false;
  hqBtn.classList.add('on');
  const save = {phase, spinA, wavePh, pulsePh, swayPh, hueRotPh, glitchClock, cw:canvas.width, ch:canvas.height};
  const kfBase = kfActive() ? kfSnapshot() : null;
  canvas.width = ew; canvas.height = eh;
  if(lenSel === 'loop1' || lenSel === 'loop2') phase = 0;

  const isLoop = (lenSel === 'loop1' || lenSel === 'loop2');
  const step = ()=>{
    phase += phaseStep + (isLoop ? 0 : (1/fps) * (AR.driftRate||0) * 0.6);
    spinA += spinStep + (isLoop ? 0 : (1/fps) * (AR.spinRate||0) * 0.5);
    wavePh += waveStep + (1/fps) * (AR.wobble||0) * 1.5;
    pulsePh += (1/fps) * 1.8; swayPh += (1/fps) * 1.3;
    hueRotPh += (1/fps) * (state.hueCycle * 0.7 + (isLoop ? 0 : (AR.hueRate||0)));
    glitchClock += (1/fps);
    { const wrap = period * 512; phase = ((phase % wrap) + wrap) % wrap; }   // keep the ping-pong triangle intact
  };
  const breathe = ()=> new Promise(r => requestAnimationFrame(r));

  const vidStart = (state.src === 'video' && vidEl) ? (vidEl.currentTime || 0) : 0;
  const vidWasPlaying = (state.src === 'video' && vidEl) ? !vidEl.paused : false;
  try{
    mbInit = false;
    /* fluid: build motion + dye at export resolution before frame 1 */
    if(state.fluidOn){
      ensureFluid();
      const fwarm = Math.min(240, Math.round(fps * 1.5));
      for(let i = 0; i < fwarm && !hqAbort; i++){
        stepCA(1 / fps);
        stepFluid(1 / fps);
        if(i % 20 === 0){ hqBtn.textContent = `fluid warmup ${i}/${fwarm}`; await breathe(); }
      }
    }
    /* feedback: rebuild causal history at export resolution */
    if(state.rend === 5){
      ensureFB(ew, eh);
      const warm = Math.min(600, Math.max(60, Math.round(6 / (1 - state.fbAmt + 0.001))));
      for(let i = 0; i < warm && !hqAbort; i++){
        renderScene(ew, eh);
        if(state.mblur > 0.001) motionBlurPass(ew, eh, state.mblur);
        step();
        if(i % 15 === 0){ hqBtn.textContent = `warmup ${i}/${warm}`; await breathe(); }
      }
      if(lenSel === 'loop1' || lenSel === 'loop2') phase = 0;
    }

    let rendered = 0;
    for(let n = 0; n < frames && !hqAbort && !encErr; n++){
      if(kfBase) kfApply(kfExportU(n, frames));
      if(syncAudio && offlineSampler){ const A = offlineSampler(n); AUD.bass=A.bass; AUD.mid=A.mid; AUD.treble=A.treble; AUD.level=A.level; AUD.beat=A.beat; AR = audioRoutes(); } else { AR = {}; }
      arBurst = AR.burst || 0;
      if(syncAudio && offlineSampler) applyAR();
      if(state.src === 'video' && vidEl && vidReady){
        // seek the exact frame instead of trusting playback speed, so the export is deterministic
        if(!vidEl.paused) vidEl.pause();
        const vd = vidEl.duration || 0;
        let vt = vidStart + n / fps;
        if(state.vidLoop && vd > 0.05) vt = vidStart + ((n / fps) % Math.max(0.05, vd - vidStart));
        await videoSeekExact(vt);
        setImage(vidEl, vidEl.videoWidth || 2, vidEl.videoHeight || 2);
      }
      stepCA(1 / fps);
      stepFluid(1 / fps);
      renderScene(ew, eh);
      const mbAmt = state.mblur;
      if(syncAudio && offlineSampler) restoreAR();
      caPresent(ew, eh);
      fluidPresent(ew, eh);
      if(mbAmt > 0.001) motionBlurPass(ew, eh, mbAmt);
      const vf = new VideoFrame(canvas, {
        timestamp: Math.round(n * 1e6 / fps),
        duration:  Math.round(1e6 / fps)
      });
      encoder.encode(vf, { keyFrame: n % (fps * 2) === 0 });
      vf.close();
      rendered = n + 1;
      step();
      while(encoder.encodeQueueSize > 4) await new Promise(r => setTimeout(r, 1));
      if(n % 5 === 0){
        hqBtn.textContent = `\u25cf ${n}/${frames} \u2014 tap to stop`;
        await breathe();
      }
    }

    if(rendered > 0 && !encErr){
      hqBtn.textContent = 'encoding\u2026';
      await encoder.flush();
      encoder.close();
      if(syncAudio && audioEncoder && !encErr){
        hqBtn.textContent = 'audio\u2026';
        const asr = audioBuffer.sampleRate;
        const L = audioBuffer.getChannelData(0);
        const R = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : L;
        const startSample = Math.floor(startTime * asr);
        const outDur = Math.min(dur, rendered / fps);
        const total = Math.max(0, Math.min(L.length - startSample, Math.ceil(outDur * asr)));
        const FR = 1024;
        for(let off = 0; off < total && !encErr; off += FR){
          const cnt = Math.min(FR, total - off);
          const src = startSample + off;
          const data = new Float32Array(cnt * audioCh);
          for(let i = 0; i < cnt; i++){ data[i] = L[src+i] || 0; if(audioCh > 1) data[cnt + i] = R[src+i] || 0; }
          const ad = new AudioData({ format:'f32-planar', sampleRate:asr, numberOfFrames:cnt, numberOfChannels:audioCh, timestamp: Math.round(off / asr * 1e6), data });
          audioEncoder.encode(ad); ad.close();
          if((off / FR) % 64 === 0) await breathe();
        }
        await audioEncoder.flush(); audioEncoder.close();
      }
      const blob = mux.finish();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `catoptron-hq-${Date.now()}.${ext}`;
      a.click();
      setTimeout(()=> URL.revokeObjectURL(a.href), 4000);
      toast(`HQ export: ${ew}\u00d7${eh}, ${rendered} frames${hqAbort ? ' (stopped early)' : ''}, ${ext.toUpperCase()}${syncAudio ? (audioFrom === 'video' ? ' + video audio' : ' + audio') : ''}`);
    } else {
      try{ encoder.close(); }catch(_){}
      toast(encErr ? 'encoder error \u2014 try a lower resolution' : 'HQ export cancelled (no frames)');
    }
  } catch(err){
    try{ encoder.close(); }catch(_){}
    toast('HQ export failed');
  } finally {
    if(state.src === 'video' && vidEl){ try { vidEl.currentTime = vidStart; if(vidWasPlaying) vidEl.play().catch(()=>{}); } catch(_){} }
    restoreAR();
    canvas.width = save.cw; canvas.height = save.ch;
    phase = save.phase; spinA = save.spinA; wavePh = save.wavePh;
    pulsePh = save.pulsePh; swayPh = save.swayPh; hueRotPh = save.hueRotPh; glitchClock = save.glitchClock;
    exporting = false;
    if(kfBase) kfRestore(kfBase);
    hqBtn.classList.remove('on');
    hqBtn.textContent = 'HQ Video';
  }
});

/* ================= export PNG — single best path: SSAA + full-res feedback ================= */
$('exportBtn').addEventListener('click', ()=>{
  const pw = canvas.width, ph2 = canvas.height;   // live framing
  const sizeSel = $('exportSize').value;
  let ow, oh;
  if(sizeSel.charAt(0) === 'h'){        // fixed output height in px
    const th0 = parseInt(sizeSel.slice(1), 10);
    oh = th0; ow = Math.round(th0 * (pw / Math.max(1, ph2)));
  } else {                              // multiplier of the live framing
    const scale = parseFloat(sizeSel.slice(1)) || 1;
    ow = Math.round(pw * scale); oh = Math.round(ph2 * scale);
  }
  exportStill(ow, oh);
});
/* one still at ow × oh (any shape: the live framing is stretched to it), as PNG / JPG / WebP */
/* the picture as it is now: { w, h, ss, got }, got being a canvas or what read(canvas) makes of it (null: not now).
   maxSs 2: drawn twice as big and scaled down, when that fits */
async function renderStill(ow, oh, maxSs = 2, most = 8192, read = c => c){
  if(recorder){ toast('stop recording first'); return; }
  if(exporting){ toast('HQ export in progress'); return; }
  const btn = $('exportBtn');
  const cap = Math.min(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), 8192), lim = Math.min(cap, most);
  const pw = canvas.width, ph2 = canvas.height;   // live framing
  const s = Math.min(1, lim / Math.max(ow, oh));
  ow = Math.max(2, Math.round(ow * s)); oh = Math.max(2, Math.round(oh * s));
  const ss = (maxSs > 1 && Math.max(ow, oh) * 2 <= cap) ? 2 : 1;   // 2× supersample for AA when it still fits
  const rw = ow * ss, rh = oh * ss;

  exporting = true;
  const save = {phase, spinA, wavePh, pulsePh, swayPh, hueRotPh, glitchClock};
  btn.textContent = 'rendering\u2026';
  try{
    canvas.width = rw; canvas.height = rh;
    if(state.rend === 5){
      /* feedback history is causal — rebuild it at render resolution so it exports at full res */
      ensureFB(rw, rh);
      const period = state.flip ? 2 : 1;
      const warm = Math.min(600, Math.max(60, Math.round(6 / (1 - state.fbAmt + 0.001))));
      for(let i = 0; i < warm; i++){
        renderScene(rw, rh);
        phase  += (1/60) * state.drift * 0.6;
        spinA  += (1/60) * state.spin * 0.5;
        wavePh += (1/60) * state.wobble * 1.5;
        pulsePh += (1/60) * 1.8; swayPh += (1/60) * 1.3; hueRotPh += (1/60) * state.hueCycle * 0.7; glitchClock += (1/60);
        { const wrap = period * 512; phase = ((phase % wrap) + wrap) % wrap; }   // keep the ping-pong triangle intact
        if(i % 20 === 0){ btn.textContent = `warmup ${i}/${warm}`; await new Promise(r => requestAnimationFrame(r)); }
      }
    }
    renderScene(rw, rh);
    caPresent(rw, rh);
    fluidPresent(rw, rh);        /* dye is a composite pass now — include it in stills too */

    if(ss === 1 && read.direct) return { w: ow, h: oh, ss, got: await read(canvas) };   // already the full size: read the GL canvas itself
    const out = document.createElement('canvas');
    out.width = ow; out.height = oh;
    const ctx = out.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(canvas, 0, 0, ow, oh);
    return { w: ow, h: oh, ss, got: await read(out) };
  } catch(_){
    console.error(_); toast('export failed'); return null;
  } finally {
    canvas.width = pw; canvas.height = ph2;
    phase = save.phase; spinA = save.spinA; wavePh = save.wavePh;
    pulsePh = save.pulsePh; swayPh = save.swayPh; hueRotPh = save.hueRotPh; glitchClock = save.glitchClock;
    exporting = false;
    btn.textContent = 'Export PNG';
  }
}
async function exportStill(ow, oh, mime = 'image/png', quality, ext = 'png'){
  const read = c => new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('encode failed')), mime, quality)); read.direct = true;
  const out = await renderStill(ow, oh, 2, 8192, read); if(!out) return;
  const blob = out.got;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `catoptron-${Date.now()}.${ext}`;
  a.click();
  setTimeout(()=> URL.revokeObjectURL(a.href), 4000);
  toast(`exported ${out.w}\u00d7${out.h}${out.ss === 2 ? ' (2\u00d7 SSAA)' : ''}`);
}
$('usePicBtn').addEventListener('click', () => pic.applyIt());
$('origPicBtn').addEventListener('click', () => pic.job(originalPhoto));
// for the snicker-kit glue (kit-glue.js)
window.catoptronKit = {
  pic, state,
  // a setup that hides the drawing tools also puts the pen down
  setLevel(){ if(state.drawMode && window.__kit && !window.__kit.itemShown('all.draw')) $('drawMode').click(); pickOp = -1; pic.sync(); },
  factory: FACTORY,
  size: ()=> [canvas.width, canvas.height],
  exportStill,
  undo: ()=> undo(), redo: ()=> redo(),
  canUndo: ()=> _undo.length >= 2 || !!_histTimer, canRedo: ()=> _redo.length > 0
};


// ── user guide overlay ───────────────────────────────────────────────
(function(){
  const ov = document.getElementById('helpOverlay');
  if(!ov) return;
  const open  = ()=> ov.classList.add('show');
  const close = ()=> ov.classList.remove('show');
  const btn = document.getElementById('helpBtn');   if(btn) btn.addEventListener('click', open);
  const x   = document.getElementById('helpClose'); if(x)   x.addEventListener('click', close);
  ov.addEventListener('click', e=>{ if(e.target === ov) close(); });
  document.addEventListener('keydown', e=>{ if(e.key === 'Escape' && ov.classList.contains('show')) close(); });
})();


// ===================== KEYFRAME ANIMATION =====================
let keyframes = [];
let kfPlaying = false, kfTime = 0, kfDuration = 6, kfSeamless = true, kfSel = -1;
const KF_LERP  = ['depth','step','twist','shiftX','shiftY','zoom','frame','frameW','tintA','hue','chroma','ripple','vign','grain','drift','spin','wobble','rot','fbAmt','cx','cy'];
const KF_COLOR = ['tint','ccTint'];
const KF_SNAP  = ['rend','ccMode','aspect','src','seed','flip'];
const _klerp = (a,b,f)=> a + (b-a)*f;
function _khexRGB(x){ x=(x||'#000000').replace('#',''); if(x.length===3) x=x.split('').map(c=>c+c).join(''); return [parseInt(x.slice(0,2),16),parseInt(x.slice(2,4),16),parseInt(x.slice(4,6),16)]; }
function _krgbHex(r,g,b){ const c=v=>('0'+Math.max(0,Math.min(255,Math.round(v))).toString(16)).slice(-2); return '#'+c(r)+c(g)+c(b); }
function _khexLerp(a,b,f){ const A=_khexRGB(a),B=_khexRGB(b); return _krgbHex(_klerp(A[0],B[0],f),_klerp(A[1],B[1],f),_klerp(A[2],B[2],f)); }

function kfSnapshot(){
  const s = { stack: state.stack.map(fd=>({t:fd.t, p:fd.p.slice(), o:(fd.o||[0,0]).slice(), rot:(fd.rot||0)})) };
  KF_LERP.forEach(k=> s[k]=state[k]);
  KF_COLOR.forEach(k=> s[k]=state[k]);
  KF_SNAP.forEach(k=> s[k]=state[k]);
  return s;
}
function kfActive(){ return keyframes.length >= 2; }

function kfRestore(kf){
  state.stack = kf.stack.map(fd=>({t:fd.t, p:fd.p.slice(), o:(fd.o||[0,0]).slice(), rot:(fd.rot||0)}));
  KF_LERP.forEach(k=> state[k]=kf[k]);
  KF_COLOR.forEach(k=> state[k]=kf[k]);
  KF_SNAP.forEach(k=> state[k]=kf[k]);
  if(typeof GENS!=='undefined' && GENS[state.src]) applySource();
  syncUI();
}

function kfApply(u){
  const n = keyframes.length;
  if(n === 0) return;
  if(n === 1){ kfWriteLerp(keyframes[0], keyframes[0], 0); return; }
  const segs = kfSeamless ? n : (n - 1);
  let x = u * segs;
  if(!kfSeamless) x = Math.max(0, Math.min(segs - 1e-6, x));
  const i = Math.floor(x), f = x - i;
  kfWriteLerp(keyframes[((i%n)+n)%n], keyframes[(((i+1)%n)+n)%n], f);
}
function kfWriteLerp(a, b, f){
  KF_LERP.forEach(k=> state[k] = _klerp(a[k], b[k], f));
  state.depth = Math.round(state.depth);
  KF_COLOR.forEach(k=> state[k] = _khexLerp(a[k], b[k], f));
  KF_SNAP.forEach(k=> state[k] = a[k]);
  for(let i=0;i<state.stack.length;i++){
    const fa=a.stack[i], fb=b.stack[i], sf=state.stack[i];
    if(!fa || sf.t !== fa.t) continue;
    const spec = OPS[fa.t] ? OPS[fa.t].params : [];
    const canLerp = fb && fb.t===fa.t && fb.p.length===fa.p.length;
    for(let pi=0; pi<fa.p.length; pi++){
      const discrete = spec[pi] && Array.isArray(spec[pi][5]);
      sf.p[pi] = (canLerp && !discrete) ? _klerp(fa.p[pi], fb.p[pi], f) : fa.p[pi];
    }
    if(!sf.o) sf.o=[0,0];
    if(canLerp && fa.o && fb.o){ sf.o[0]=_klerp(fa.o[0],fb.o[0],f); sf.o[1]=_klerp(fa.o[1],fb.o[1],f); }
    else if(fa.o){ sf.o[0]=fa.o[0]; sf.o[1]=fa.o[1]; }
    sf.rot = canLerp ? _klerp(fa.rot||0, fb.rot||0, f) : (fa.rot||0);
  }
}
function kfTick(dt){
  if(!kfActive()){ kfPlaying=false; kfSyncPlayBtn(); return; }
  kfTime += dt / Math.max(0.1, kfDuration);
  if(kfSeamless){ kfTime = ((kfTime%1)+1)%1; }
  else if(kfTime >= 1){ kfTime = 1; kfApply(1); kfStop(); kfScrubUI(); return; }
  kfApply(kfTime);
  kfScrubUI();
}
function kfStop(){ kfPlaying=false; kfSyncPlayBtn(); syncUI(); }
function kfExportU(n, frames){ return kfSeamless ? (n / Math.max(1,frames)) : (n / Math.max(1, frames-1)); }

function kfRenderList(){
  const box = document.getElementById('kfList'); if(!box) return;
  box.innerHTML = '';
  if(keyframes.length === 0){ box.innerHTML = '<span class="kf-empty">No keyframes — press ◆ Key (top bar) to capture the current look</span>'; return; }
  keyframes.forEach((kf, i)=>{
    const chip = document.createElement('button');
    chip.className = 'kf-chip' + (i===kfSel ? ' sel' : '');
    chip.textContent = (i+1);
    chip.title = 'Jump to keyframe ' + (i+1);
    chip.addEventListener('click', ()=>{ kfSel=i; kfPlaying=false; kfSyncPlayBtn(); kfRestore(keyframes[i]); kfRenderList(); toast('keyframe '+(i+1)); });
    box.appendChild(chip);
  });
}
function kfSyncPlayBtn(){ const b=document.getElementById('kfPlay'); if(b){ b.innerHTML = kfPlaying ? '⏸ Pause' : '▶ Play'; b.classList.toggle('on', kfPlaying); } }
function kfScrubUI(){ const s=document.getElementById('kfScrub'); if(s && document.activeElement!==s) s.value = Math.round(kfTime*1000); }

function kfAdd(){ keyframes.push(kfSnapshot()); kfSel = keyframes.length-1; kfRenderList(); toast('keyframe '+keyframes.length+' set'); }
function kfDup(){ if(kfSel<0){ if(keyframes.length) kfSel=keyframes.length-1; else return; } const c=JSON.parse(JSON.stringify(keyframes[kfSel])); keyframes.splice(kfSel+1,0,c); kfSel++; kfRenderList(); toast('duplicated'); }
function kfDel(){ if(kfSel<0||!keyframes.length) return; keyframes.splice(kfSel,1); if(kfSel>=keyframes.length) kfSel=keyframes.length-1; kfRenderList(); toast('removed'); }

(function kfWire(){
  const on=(id,ev,fn)=>{ const el=document.getElementById(id); if(el) el.addEventListener(ev,fn); };
  on('kfSetBtn','click', kfAdd);
  on('kfAdd','click', kfAdd);
  on('kfDup','click', kfDup);
  on('kfDel','click', kfDel);
  on('kfPlay','click', ()=>{
    if(!kfActive()){ toast('set at least 2 keyframes'); return; }
    kfPlaying = !kfPlaying;
    if(kfPlaying && kfTime >= 1) kfTime = 0;
    kfSyncPlayBtn();
    if(!kfPlaying) syncUI();
  });
  on('kfSeam','click', ()=>{ kfSeamless=!kfSeamless; const b=document.getElementById('kfSeam'); if(b) b.classList.toggle('on', kfSeamless); });
  on('kfDur','input', e=>{ kfDuration=+e.target.value; const v=document.getElementById('kfDurV'); if(v) v.textContent=(+e.target.value).toFixed(1)+'s'; });
  on('kfScrub','input', e=>{ if(!kfActive()) return; kfPlaying=false; kfSyncPlayBtn(); kfTime=(+e.target.value)/1000; kfApply(kfTime); });
  kfRenderList(); kfSyncPlayBtn();
  const b=document.getElementById('kfSeam'); if(b) b.classList.toggle('on', kfSeamless);
})();


// regenerate the source when its knobs change (rAF-throttled so heavy generators stay responsive)
let _srcPending = false;
function scheduleSource(){ if(_srcPending) return; _srcPending = true; requestAnimationFrame(()=>{ _srcPending = false; if(GENS[state.src]) applySource(); }); }
['srcScale','srcHue','srcVar'].forEach(id=>{ const el=$(id); if(el) el.addEventListener('input', scheduleSource); });


// ===================== UNDO / REDO + COLLAPSIBLE SECTIONS =====================
let _undo = [], _redo = [], _histTimer = null, _histLast = '';
function _histSnap(){ return (state.src === 'user' && _photo ? _photo.id : 0) + '|' + JSON.stringify(state); }   // which photo, and the settings
function pushHistory(){
  if(kfPlaying) return;                       // don't record keyframe playback frames
  const j = _histSnap();
  if(j === _histLast) return;                 // nothing changed
  _undo.push(j); if(_undo.length > 80) _undo.shift();
  _redo.length = 0; _histLast = j; prunePhotos();
  if(window.__kit) window.__kit.syncHistory();
}
function scheduleHistory(){ if(_histTimer) clearTimeout(_histTimer); _histTimer = setTimeout(()=>{ _histTimer = null; pushHistory(); }, 450); }
function _histApply(j){
  const cut = j.indexOf('|'), snap = JSON.parse(j.slice(cut + 1)), ph = _photos.get(+j.slice(0, cut)); if(ph) _photo = ph;
  Object.keys(state).forEach(k=>{ if(!(k in snap)) delete state[k]; });
  Object.assign(state, snap);
  followSource();
  syncUI(); pic.home(); pic.sync();
  _histLast = _histSnap();
}
function undo(){
  if(_histTimer){ clearTimeout(_histTimer); _histTimer = null; pushHistory(); }
  if(_undo.length < 2){ toast('nothing to undo'); return; }
  _redo.push(_undo.pop());
  _histApply(_undo[_undo.length - 1]); toast('undo');
  if(window.__kit) window.__kit.syncHistory();
}
function redo(){
  if(!_redo.length){ toast('nothing to redo'); return; }
  const j = _redo.pop(); _undo.push(j); _histApply(j); toast('redo');
  if(window.__kit) window.__kit.syncHistory();
}
(function _wireUndoCollapse(){
  ['panelL','panelR'].forEach(id=>{ const el = document.getElementById(id); if(el){ el.addEventListener('input', scheduleHistory); el.addEventListener('change', scheduleHistory); } });
  const u = document.getElementById('undoBtn'); if(u) u.addEventListener('click', undo);
  const r = document.getElementById('redoBtn'); if(r) r.addEventListener('click', redo);
  document.querySelectorAll('.group > h2').forEach(h2=> h2.addEventListener('click', ()=> h2.parentElement.classList.toggle('collapsed')));
  { const pb = $('panelsBtn');
    const togglePanels = ()=>{
      const hidden = document.body.classList.toggle('panels-hidden');
      if(pb) pb.classList.toggle('on', hidden);
      window.dispatchEvent(new Event('resize'));      // let the canvas refit to the new width
    };
    if(pb) pb.addEventListener('click', togglePanels);
    window.addEventListener('keydown', e=>{
      if(e.ctrlKey || e.metaKey || e.altKey) return;
      if(e.key.toLowerCase() !== 'h') return;
      if(navTyping()) return;
      e.preventDefault(); togglePanels();
    }); }
  document.querySelectorAll('.group').forEach(g=>{
    const note = g.querySelector('.note'); if(!note) return;
    const h2 = g.querySelector('h2'); if(!h2 || h2.querySelector('.qbtn')) return;
    const q = document.createElement('button');
    q.type = 'button'; q.className = 'qbtn'; q.textContent = '?'; q.title = 'Show/hide info';
    q.addEventListener('click', e => {
      e.stopPropagation();
      const show = !note.classList.contains('show');
      g.querySelectorAll('.note').forEach(n => n.classList.toggle('show', show));
      q.classList.toggle('on', show);
    });
    h2.appendChild(q);
  });
  pushHistory();   // seed initial state
})();


// record-format button label
(function(){ const f = document.getElementById('recFmt'), b = document.getElementById('recBtn');
  if(!f || !b) return; const upd = ()=>{ b.textContent = 'Record ' + (f.value === 'mp4' ? 'MP4' : 'WebM'); };
  f.addEventListener('change', upd); upd();
})();





// ===================== LIVE CAMERA INPUT =====================
// ---- video file source: a <video> uploaded per frame, like the camera ----
let vidEl = null, vidReady = false, _vidSeeking = false;
function ensureVideoEl(){
  if(vidEl) return vidEl;
  vidEl = document.createElement('video');
  vidEl.setAttribute('playsinline',''); vidEl.crossOrigin = 'anonymous';
  vidEl.muted = !!state.vidMute; vidEl.loop = !!state.vidLoop; vidEl.preload = 'auto';
  vidEl.addEventListener('loadeddata', ()=>{ vidReady = true; updateVidTransport(); });
  vidEl.addEventListener('seeked', ()=>{ _vidSeeking = false; });
  return vidEl;
}
let vidFileObj = null;
function videoLoadFile(file){
  if(!file) return;
  vidFileObj = file;
  const v = ensureVideoEl();
  if(v.src && v.src.startsWith('blob:')) URL.revokeObjectURL(v.src);
  vidReady = false;
  v.src = URL.createObjectURL(file);
  v.loop = !!state.vidLoop; v.muted = !!state.vidMute; v.playbackRate = state.vidRate;
  v.play().catch(()=>{});
  state.src = 'video';
  const ss = $('srcSel'); if(ss) ss.value = 'video';
  const sp = $('srcParams'); if(sp) sp.style.display = 'none';
  syncUI(); toast('video loaded \u2014 it feeds the fold stack live');
}
function fmtT(t){ t = Math.max(0, t|0); const mm=(t/60)|0, ss=t%60; return mm+':'+(ss<10?'0':'')+ss; }
function updateVidTransport(){
  const row = $('vidRow'); if(!row) return;
  const show = (state.src === 'video' && vidEl && vidReady);
  row.style.display = show ? '' : 'none';
  if(!show) return;
  const pb = $('vidPlay'); if(pb) pb.innerHTML = vidEl.paused ? '&#9654;' : '&#10074;&#10074;';
  const d = vidEl.duration || 0, c = vidEl.currentTime || 0;
  if(!_vidScrub){ const sk = $('vidSeek'); if(sk) sk.value = d ? Math.round(c/d*1000) : 0; }
  const tt = $('vidTime'); if(tt) tt.textContent = fmtT(c) + ' / ' + fmtT(d);
}
let _vidScrub = false;
/* Export needs exact frames, so seek and wait rather than trusting playback timing. */
function videoSeekExact(t){
  return new Promise(res=>{
    if(!vidEl || !vidReady) return res();
    const done = ()=>{ vidEl.removeEventListener('seeked', done); res(); };
    vidEl.addEventListener('seeked', done);
    try { vidEl.currentTime = Math.max(0, Math.min((vidEl.duration || 0) - 0.001, t)); }
    catch(_){ vidEl.removeEventListener('seeked', done); res(); }
    setTimeout(done, 250);          // never hang the export on a stubborn seek
  });
}
let camStream = null, camActive = false, camFacing = 'environment', _preCameraSrc = 'orbs';
const camVideo = document.getElementById('camVideo');
async function startCamera(){
  if(!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia){ toast('camera not supported here'); revertSrc(); return; }
  try{
    if(camStream){ camStream.getTracks().forEach(t=>t.stop()); camStream = null; }
    camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: camFacing }, audio: false });
    if(camVideo){ camVideo.srcObject = camStream; camVideo.muted = true; camVideo.setAttribute('playsinline',''); await camVideo.play().catch(()=>{}); }
    camActive = true;
    const cr = document.getElementById('camRow'); if(cr) cr.style.display = '';
    const sp = document.getElementById('srcParams'); if(sp) sp.style.display = 'none';
    toast('camera live \u00b7 ' + (camFacing === 'user' ? 'front' : 'back'));
  }catch(err){
    const why = (err && err.name === 'NotAllowedError') ? 'blocked/denied — close floating app bubbles, allow camera, then retry'
              : (err && err.name === 'NotFoundError') ? 'no camera found'
              : (err && err.message) || 'error';
    toast('camera: ' + why);
    camActive = false; revertSrc();
  }
}
function stopCamera(){
  if(camStream){ camStream.getTracks().forEach(t=>t.stop()); camStream = null; }
  if(camVideo) camVideo.srcObject = null;
  camActive = false;
  const cr = document.getElementById('camRow'); if(cr) cr.style.display = 'none';
}
function revertSrc(){
  state.src = (_preCameraSrc && _preCameraSrc !== 'camera') ? _preCameraSrc : 'orbs';
  const sel = document.getElementById('srcSel'); if(sel) sel.value = state.src;
  const sp = document.getElementById('srcParams'); if(sp) sp.style.display = (GENS[state.src]) ? '' : 'none';
  if(GENS[state.src]) applySource();
}
async function flipCamera(){ if(!camActive) return; camFacing = (camFacing === 'environment') ? 'user' : 'environment'; await startCamera(); }
(function(){ const b = document.getElementById('camFlip'); if(b) b.addEventListener('click', flipCamera); })();


// ===================== FULLSCREEN + WAKE LOCK =====================
let _wakeLock = null;
async function _acquireWake(){ try{ if('wakeLock' in navigator) _wakeLock = await navigator.wakeLock.request('screen'); }catch(_){}}
function _releaseWake(){ if(_wakeLock){ _wakeLock.release().catch(()=>{}); _wakeLock = null; } }
document.addEventListener('visibilitychange', ()=>{ if(document.visibilityState === 'visible' && document.fullscreenElement) _acquireWake(); });
function toggleFullscreen(){
  const el = document.documentElement;
  if(!document.fullscreenElement && !document.webkitFullscreenElement){
    if(el.requestFullscreen) el.requestFullscreen().catch(()=>toast('fullscreen unavailable'));
    else if(el.webkitRequestFullscreen) el.webkitRequestFullscreen();
    else toast('fullscreen not supported here');
  } else {
    if(document.exitFullscreen) document.exitFullscreen();
    else if(document.webkitExitFullscreen) document.webkitExitFullscreen();
  }
}
function _onFsChange(){
  const fs = !!(document.fullscreenElement || document.webkitFullscreenElement);
  if(fs) _acquireWake(); else _releaseWake();
  const b = document.getElementById('fsBtn'); if(b) b.classList.toggle('on', fs);
  if(typeof fitCanvas === 'function') setTimeout(fitCanvas, 120);
}
document.addEventListener('fullscreenchange', _onFsChange);
document.addEventListener('webkitfullscreenchange', _onFsChange);
(function(){ const b = document.getElementById('fsBtn'); if(b) b.addEventListener('click', toggleFullscreen); })();

// ===================== CAMERA FREEZE-FRAME =====================
function freezeCamera(){
  if(!camActive || !camVideo || !camVideo.videoWidth){ toast('camera not live'); return; }
  const cv = document.createElement('canvas');
  cv.width = camVideo.videoWidth; cv.height = camVideo.videoHeight;
  cv.getContext('2d').drawImage(camVideo, 0, 0);
  setImage(cv, cv.width, cv.height);
  stopCamera();
  state.src = 'user'; addPhoto(); pic.loaded();
  const sel = document.getElementById('srcSel'); if(sel) sel.value = 'user';
  toast('frozen \u00b7 now a still image');
  if(typeof pushHistory === 'function') pushHistory();
}
(function(){ const b = document.getElementById('freezeBtn'); if(b) b.addEventListener('click', freezeCamera); })();
