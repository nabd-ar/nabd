/* nabd_prep.js — نقل حرفي لـ nabd_prep.py (librosa 0.11)
 *
 * الخطوات (ولا واحدة تتغيّر):
 *   1) STFT: n_fft=1024, hop=512, window=hann periodic, center=True, pad_mode='constant' (أصفار)
 *   2) power spectrogram: |X|^2
 *   3) mel filterbank: 128 فلاتر، slaney scale، norm='slaney'، fmin=0، fmax=8000
 *   4) power_to_db: 10*log10(max(1e-10, S)) - 10*log10(max(1e-10, max(S)))، ثم قصّ على (max - 80)
 *   5) bilinear 224×224 بمحاذاة align_corners=False (نفس دالة bilinear في nabd_prep.py)
 *   6) تكرار 3 قنوات -> (1,3,224,224) float32
 *
 * أي تغيير هنا بيغيّر النتيجة. شوف results/results_int8.txt في حزمة الموديل.
 */
(function (root) {
  'use strict';

  var SR = 16000, N_FFT = 1024, HOP = 512, N_MELS = 128, FMIN = 0, FMAX = SR / 2;
  var N_BINS = N_FFT / 2 + 1; // 513

  /* ---------- FFT radix-2 ---------- */
  function makeFFT(n) {
    var bits = Math.log2(n) | 0;
    var rev = new Uint32Array(n);
    for (var i = 0; i < n; i++) {
      var r = 0, x = i;
      for (var b = 0; b < bits; b++) { r = (r << 1) | (x & 1); x >>= 1; }
      rev[i] = r;
    }
    var cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
    for (var k = 0; k < n / 2; k++) {
      cos[k] = Math.cos(-2 * Math.PI * k / n);
      sin[k] = Math.sin(-2 * Math.PI * k / n);
    }
    return function fft(re, im) {
      for (var i = 0; i < n; i++) {
        var j = rev[i];
        if (j > i) {
          var tr = re[i]; re[i] = re[j]; re[j] = tr;
          var ti = im[i]; im[i] = im[j]; im[j] = ti;
        }
      }
      for (var size = 2; size <= n; size <<= 1) {
        var half = size >> 1, step = n / size;
        for (var start = 0; start < n; start += size) {
          for (var m = 0; m < half; m++) {
            var wr = cos[m * step], wi = sin[m * step];
            var a = start + m, b2 = a + half;
            var xr = re[b2] * wr - im[b2] * wi;
            var xi = re[b2] * wi + im[b2] * wr;
            re[b2] = re[a] - xr; im[b2] = im[a] - xi;
            re[a] += xr; im[a] += xi;
          }
        }
      }
    };
  }
  var fft1024 = makeFFT(N_FFT);

  /* ---------- hann periodic (scipy get_window('hann', N, fftbins=True)) ---------- */
  var WINDOW = new Float64Array(N_FFT);
  for (var w = 0; w < N_FFT; w++) WINDOW[w] = 0.5 - 0.5 * Math.cos(2 * Math.PI * w / N_FFT);

  /* ---------- slaney mel scale ---------- */
  var F_SP = 200 / 3, MIN_LOG_HZ = 1000, MIN_LOG_MEL = MIN_LOG_HZ / F_SP, LOGSTEP = Math.log(6.4) / 27;
  function hzToMel(f) { return f < MIN_LOG_HZ ? f / F_SP : MIN_LOG_MEL + Math.log(f / MIN_LOG_HZ) / LOGSTEP; }
  function melToHz(m) { return m < MIN_LOG_MEL ? m * F_SP : MIN_LOG_HZ * Math.exp(LOGSTEP * (m - MIN_LOG_MEL)); }

  function melBasis() {
    var i, j, k;
    var melF = new Float64Array(N_MELS + 2);
    var lo = hzToMel(FMIN), hi = hzToMel(FMAX);
    for (i = 0; i < N_MELS + 2; i++) melF[i] = melToHz(lo + (hi - lo) * i / (N_MELS + 1));

    // fftfreqs = linspace(0, sr/2, 1 + n_fft//2)
    var fftFreqs = new Float64Array(N_BINS);
    for (i = 0; i < N_BINS; i++) fftFreqs[i] = i * (SR / 2) / (N_BINS - 1);

    var basis = new Float32Array(N_MELS * N_BINS); // [m*N_BINS + b]
    var fdiff = new Float64Array(N_MELS + 1);
    for (i = 0; i < N_MELS + 1; i++) fdiff[i] = melF[i + 1] - melF[i];

    for (var m = 0; m < N_MELS; m++) {
      var enorm = 2.0 / (melF[m + 2] - melF[m]); // norm='slaney'
      for (k = 0; k < N_BINS; k++) {
        var lower = -(melF[m] - fftFreqs[k]) / fdiff[m];
        var upper = (melF[m + 2] - fftFreqs[k]) / fdiff[m + 1];
        var v = Math.min(lower, upper);
        if (v < 0) v = 0;
        basis[m * N_BINS + k] = v * enorm;
      }
    }
    return basis;
  }
  var MEL = melBasis();

  /* ---------- STFT power -> mel dB ---------- */
  var AMIN = 1e-10, TOP_DB = 80.0;

  function melDb(y) {
    var n = y.length;
    var frames = 1 + Math.floor(n / HOP);          // center=True + pad_mode='constant'
    var padded = new Float64Array(n + N_FFT);      // 512 zeros each side
    for (var i = 0; i < n; i++) padded[i + HOP] = y[i];

    var re = new Float64Array(N_FFT), im = new Float64Array(N_FFT);
    var power = new Float64Array(frames * N_BINS);
    for (var f = 0; f < frames; f++) {
      var off = f * HOP;
      for (var s = 0; s < N_FFT; s++) { re[s] = padded[off + s] * WINDOW[s]; im[s] = 0; }
      fft1024(re, im);
      for (var b = 0; b < N_BINS; b++) power[f * N_BINS + b] = re[b] * re[b] + im[b] * im[b];
    }

    // mel = basis (128×513) @ power (513×frames)
    var S = new Float32Array(N_MELS * frames);
    for (var mm = 0; mm < N_MELS; mm++) {
      var rowOff = mm * N_BINS;
      for (var t = 0; t < frames; t++) {
        var acc = 0;
        for (var kk = 0; kk < N_BINS; kk++) acc += MEL[rowOff + kk] * power[t * N_BINS + kk];
        S[mm * frames + t] = acc;
      }
    }

    // power_to_db(ref=max, amin=1e-10, top_db=80)
    var mx = 0;
    for (var q = 0; q < S.length; q++) if (S[q] > mx) mx = S[q];
    var refDb = 10 * Math.log10(Math.max(AMIN, mx));
    var out = new Float32Array(S.length), peak = -Infinity;
    for (var p = 0; p < S.length; p++) {
      var db = 10 * Math.log10(Math.max(AMIN, S[p])) - refDb;
      out[p] = db;
      if (db > peak) peak = db;
    }
    var floor = peak - TOP_DB;
    for (var z = 0; z < out.length; z++) if (out[z] < floor) out[z] = floor;

    return { data: out, rows: N_MELS, cols: frames };
  }

  /* ---------- bilinear 224×224 (align_corners=False) ---------- */
  function axis(nOut, nIn) {
    var scale = nIn / nOut;
    var i0 = new Int32Array(nOut), i1 = new Int32Array(nOut), wgt = new Float64Array(nOut);
    for (var i = 0; i < nOut; i++) {
      var src = (i + 0.5) * scale - 0.5;
      if (src < 0) src = 0;
      if (src > nIn - 1) src = nIn - 1;
      var f0 = Math.floor(src);
      i0[i] = f0;
      i1[i] = Math.min(f0 + 1, nIn - 1);
      wgt[i] = src - f0;
    }
    return { i0: i0, i1: i1, w: wgt };
  }

  function bilinear(a, H, W, h, w) {
    var y = axis(h, H), x = axis(w, W);
    var out = new Float32Array(h * w);
    for (var r = 0; r < h; r++) {
      var y0 = y.i0[r], y1 = y.i1[r], wy = y.w[r];
      for (var c = 0; c < w; c++) {
        var x0 = x.i0[c], x1 = x.i1[c], wx = x.w[c];
        var top = a[y0 * W + x0] * (1 - wx) + a[y0 * W + x1] * wx;
        var bot = a[y1 * W + x0] * (1 - wx) + a[y1 * W + x1] * wx;
        out[r * w + c] = top * (1 - wy) + bot * wy;
      }
    }
    return out;
  }

  /* ---------- الصورة النهائية للموديل: (1,3,224,224) ---------- */
  function melImage(y) {
    var M = melDb(y);
    var r = bilinear(M.data, M.rows, M.cols, 224, 224); // (224,224)
    var out = new Float32Array(3 * 224 * 224);
    for (var ch = 0; ch < 3; ch++) out.set(r, ch * 224 * 224); // repeat 3 channels
    return out;
  }

  var api = { SR: SR, melImage: melImage, melDb: melDb, bilinear: bilinear, MEL: MEL, N_BINS: N_BINS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.NabdPrep = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
