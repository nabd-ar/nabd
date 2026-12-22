/* app.js — نبض العربية: تسجيل من المايك -> موديل ONNX في المتصفح -> إشارة + احتمالات -> حفظ محلي */
(function () {
  'use strict';

  var SR = 16000;
  var SEG_SEC = 5, MIN_SEG_SEC = 1.5;
  var $ = function (id) { return document.getElementById(id); };

  var state = {
    samples: null,          // Float32Array @16k
    prob: null,
    segments: [],
    obd: { dtcs: [], rpm: null, coolantC: null, misfire: {} },
    label: null,
    lastResult: null
  };

  /* ---------------- أدوات ---------------- */
  function toast(msg, ms) {
    var t = $('toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { t.classList.add('hidden'); }, ms || 2600);
  }
  function fmtTime(s) {
    var m = Math.floor(s / 60), r = Math.floor(s % 60);
    return (m < 10 ? '0' : '') + m + ':' + (r < 10 ? '0' : '') + r;
  }
  function fmtDate(ts) {
    var d = new Date(ts);
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function pctStr(p) { return Math.round(p * 100) + '%'; }
  function colorFor(p) { return p >= 0.5 ? '#ef4444' : (p >= 0.35 ? '#ffb020' : '#22c55e'); }

  /* ---------------- الموديل ---------------- */
  var session = null, loadPromise = null;

  function loadModel() {
    if (session) return Promise.resolve(session);
    if (loadPromise) return loadPromise;
    loadPromise = (function () {
      $('loadCard').classList.remove('hidden');
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.wasmPaths = './';
      return fetch('./knock_resnet18_int8.onnx').then(function (res) {
        if (!res.ok) throw new Error('مش قادر أحمّل الموديل (' + res.status + ')');
        var total = parseInt(res.headers.get('content-length') || '11229737', 10);
        if (!res.body || !res.body.getReader) {
          return res.arrayBuffer().then(function (ab) { return ab; });
        }
        var reader = res.body.getReader(), chunks = [], got = 0;
        return (function pump() {
          return reader.read().then(function (r) {
            if (r.done) {
              var buf = new Uint8Array(got), off = 0;
              chunks.forEach(function (c) { buf.set(c, off); off += c.length; });
              return buf.buffer;
            }
            chunks.push(r.value); got += r.value.length;
            var p = Math.min(99, Math.round(got / total * 100));
            $('loadPct').textContent = p + '%';
            $('loadBar').style.width = p + '%';
            return pump();
          });
        })();
      }).then(function (buf) {
        return ort.InferenceSession.create(buf, { executionProviders: ['wasm'] });
      }).then(function (s) {
        session = s;
        $('loadPct').textContent = '100%';
        $('loadBar').style.width = '100%';
        setTimeout(function () { $('loadCard').classList.add('hidden'); }, 400);
        return s;
      }).catch(function (e) {
        loadPromise = null;
        $('loadCard').classList.add('hidden');
        toast('فشل تحميل الموديل: ' + (e && e.message ? e.message : e), 5000);
        throw e;
      });
    })();
    return loadPromise;
  }

  function infer(x) {
    return loadModel().then(function (s) {
      var img = NabdPrep.melImage(x);
      var t = new ort.Tensor('float32', img, [1, 3, 224, 224]);
      return s.run({ input: t }).then(function (out) {
        var lo = out.logits.data;
        var m = Math.max(lo[0], lo[1]);
        var e0 = Math.exp(lo[0] - m), e1 = Math.exp(lo[1] - m);
        return e1 / (e0 + e1);
      });
    });
  }

  /* ---------------- التسجيل ---------------- */
  var rec = { active: false, ctx: null, stream: null, node: null, src: null, analyser: null, chunks: [], n: 0, t0: 0, raf: null, timer: null };

  function supported() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && (window.AudioContext || window.webkitAudioContext));
  }

  function startRec() {
    if (!supported()) { toast('المتصفح ده مش بيدعم التسجيل من المايك', 4000); return; }
    if (rec.active) { stopRec(); return; }
    $('recBtn').disabled = true;
    $('recState').textContent = 'بيفتح المايك…';

    navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false }
    }).then(function (stream) {
      rec.stream = stream;
      var Ctx = window.AudioContext || window.webkitAudioContext;
      rec.ctx = new Ctx();
      if (rec.ctx.state === 'suspended') rec.ctx.resume();
      rec.src = rec.ctx.createMediaStreamSource(stream);
      rec.analyser = rec.ctx.createAnalyser();
      rec.analyser.fftSize = 1024;
      rec.src.connect(rec.analyser);

      var workletUrl = 'worklet.js';
      var ready = (rec.ctx.audioWorklet && rec.ctx.audioWorklet.addModule)
        ? rec.ctx.audioWorklet.addModule(workletUrl)
        : Promise.reject(new Error('no worklet'));

      return ready.then(function () {
        var node = new AudioWorkletNode(rec.ctx, 'tap', { numberOfInputs: 1, numberOfOutputs: 0 });
        node.port.onmessage = function (e) { rec.chunks.push(new Float32Array(e.data)); rec.n += e.data.length; };
        rec.src.connect(node);
        rec.node = node;
      }).catch(function () {
        // fallback: ScriptProcessor
        var sp = rec.ctx.createScriptProcessor(4096, 1, 1);
        sp.onaudioprocess = function (e) {
          var d = e.inputBuffer.getChannelData(0);
          rec.chunks.push(new Float32Array(d));
          rec.n += d.length;
        };
        rec.src.connect(sp);
        sp.connect(rec.ctx.destination);
        rec.node = sp;
      });
    }).then(function () {
      rec.active = true;
      rec.t0 = Date.now();
      rec.chunks = []; rec.n = 0;
      $('recBtn').classList.add('recording');
      $('recBtnLabel').textContent = 'إيقاف وتحليل';
      $('recState').textContent = 'بيسجّل';
      $('recBtn').disabled = false;
      $('hint').textContent = 'سيب الموبايل ثابت. ١٠–٢٠ ثانية كفاية.';
      meter();
      rec.timer = setInterval(function () {
        $('recTime').textContent = fmtTime((Date.now() - rec.t0) / 1000);
      }, 200);
    }).catch(function (e) {
      $('recBtn').disabled = false;
      $('recState').textContent = 'جاهز';
      var m = (e && e.name === 'NotAllowedError') ? 'مرفوض إذن المايك. افتح إعدادات المتصفح واسمح للمايك للموقع ده.' : ('مش قادر أفتح المايك: ' + (e && e.message ? e.message : e));
      toast(m, 5000);
      cleanupRec();
    });
  }

  function meter() {
    if (!rec.active || !rec.analyser) return;
    var buf = new Uint8Array(rec.analyser.fftSize);
    rec.analyser.getByteTimeDomainData(buf);
    var peak = 0;
    for (var i = 0; i < buf.length; i++) { var v = Math.abs(buf[i] - 128) / 128; if (v > peak) peak = v; }
    $('levelBar').style.width = Math.min(100, Math.round(peak * 140)) + '%';
    rec.raf = requestAnimationFrame(meter);
  }

  function cleanupRec() {
    rec.active = false;
    if (rec.raf) cancelAnimationFrame(rec.raf);
    if (rec.timer) clearInterval(rec.timer);
    if (rec.node) { try { rec.node.disconnect(); } catch (e) { } }
    if (rec.src) { try { rec.src.disconnect(); } catch (e) { } }
    if (rec.stream) rec.stream.getTracks().forEach(function (t) { t.stop(); });
    if (rec.ctx) { try { rec.ctx.close(); } catch (e) { } }
    rec.node = rec.src = rec.analyser = rec.stream = rec.ctx = null;
    $('levelBar').style.width = '0%';
  }

  function stopRec() {
    if (!rec.active) return;
    var dur = (Date.now() - rec.t0) / 1000;
    var sr = rec.ctx.sampleRate;
    var chunks = rec.chunks, n = rec.n;
    cleanupRec();
    $('recBtn').classList.remove('recording');
    $('recBtnLabel').textContent = 'ابدأ التسجيل';
    $('recBtn').disabled = true;

    if (n < sr * 1.0) {
      $('recBtn').disabled = false;
      $('recState').textContent = 'جاهز';
      $('recTime').textContent = '00:00';
      toast('التسجيل قصير جدًا — جرّب ١٠ ثواني على الأقل', 3500);
      return;
    }

    $('recState').textContent = 'بيحوّل ويحلّل…';
    var all = new Float32Array(n), off = 0;
    chunks.forEach(function (c) { all.set(c, off); off += c.length; });

    resample(all, sr, SR).then(function (x) {
      state.samples = x;
      state.durationS = x.length / SR;
      return analyze(x);
    }).then(function () {
      $('recState').textContent = 'خلص';
      $('recBtn').disabled = false;
      $('recTime').textContent = fmtTime(state.durationS);
      $('hint').textContent = 'عايز تجربة تانية؟ سجّل تاني، أو صنّف التسجيل ده واحفظه.';
    }).catch(function (e) {
      $('recBtn').disabled = false;
      $('recState').textContent = 'حصلت مشكلة';
      toast('التحليل فشل: ' + (e && e.message ? e.message : e), 5000);
    });
  }

  /* تحويل لأي معدل: نستخدم محوّل المتصفح نفسه (OfflineAudioContext) ولو مش متاح، متوسط بسيط */
  function resample(x, from, to) {
    if (from === to) return Promise.resolve(x);
    var len = Math.round(x.length * to / from);
    try {
      var OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
      if (OAC) {
        var oac = new OAC(1, len, to);
        var buf = oac.createBuffer(1, x.length, from);
        buf.copyToChannel(x, 0);
        var src = oac.createBufferSource();
        src.buffer = buf;
        src.connect(oac.destination);
        src.start();
        return oac.startRendering().then(function (r) { return r.getChannelData(0).slice(); });
      }
    } catch (e) { /* fallthrough */ }
    var out = new Float32Array(len), ratio = x.length / len;
    for (var i = 0; i < len; i++) {
      var s = Math.floor(i * ratio), e = Math.min(x.length, Math.floor((i + 1) * ratio));
      var acc = 0, c = 0;
      for (var j = s; j < e; j++) { acc += x[j]; c++; }
      out[i] = c ? acc / c : 0;
    }
    return Promise.resolve(out);
  }

  /* ---------------- التحليل ---------------- */
  function analyze(x) {
    state.samples = x;
    state.durationS = x.length / SR;
    $('resultCard').classList.add('hidden');
    $('saveCard').classList.add('hidden');
    $('recState').textContent = 'بيحلّل الصوت…';
    return loadModel().then(function () {
      return infer(x).then(function (p) {
        var segLen = SEG_SEC * SR;
        var bounds = [];
        if (x.length <= segLen) {
          bounds.push([0, x.length]);
        } else {
          for (var s = 0; s < x.length; s += segLen) {
            var e = Math.min(s + segLen, x.length);
            if ((e - s) / SR < MIN_SEG_SEC) continue;
            bounds.push([s, e]);
          }
        }
        var segs = [];
        return bounds.reduce(function (chain, b) {
          return chain.then(function () {
            return infer(x.subarray(b[0], b[1])).then(function (sp) {
              segs.push({ start: b[0] / SR, dur: (b[1] - b[0]) / SR, prob: sp });
              $('recState').textContent = 'بيحلّل… ' + segs.length + '/' + bounds.length;
            });
          });
        }, Promise.resolve()).then(function () {
          state.prob = p;
          state.segments = segs;
          renderResult();
        });
      });
    });
  }

  function renderResult() {
    var p = state.prob, segs = state.segments;
    $('probNum').textContent = Math.round(p * 100);
    $('probBar').style.width = Math.round(p * 100) + '%';
    $('probBar').style.background = colorFor(p);

    var v = $('verdict');
    v.className = 'verdict';
    if (p >= 0.5) { v.textContent = 'فيه خشونة'; v.classList.add('high'); }
    else if (p >= 0.35) { v.textContent = 'مش واضحة'; }
    else { v.textContent = 'مفيش خشونة'; v.classList.add('low'); }

    var line;
    if (p >= 0.5) line = 'الموديل شايف خشونة في الصوت. ده إشارة تستاهل تشوفها، بس الموديل مش بيعرف الجزء اللي بيعمل الصوت — ولا بيفرّق طرقعة من صوت موتور خشن.';
    else if (p >= 0.35) line = 'الإشارة في النص — مش طالعة ولا نازلة. سجّل تاني قريب من الموتور أو ضيف إشارة OBD.';
    else line = 'الموديل مش شايف خشونة واضحة في التسجيل ده. لو انت سامع طرقعة بنفسك، سجّل تاني في مكان أهدى وقرّب الموبايل أكتر.';
    $('plainLine').textContent = line;
    $('durLine').textContent = 'مدة التسجيل: ' + state.durationS.toFixed(1) + ' ثانية · ' + segs.length + (segs.length === 1 ? ' مقطع تحليل' : ' مقاطع تحليل');

    // الأجزاء
    var probs = segs.map(function (s) { return s.prob; });
    var flat = probs.length >= 2 && (Math.max.apply(null, probs) - Math.min.apply(null, probs)) <= 0.12 && Math.min.apply(null, probs) >= 0.75;
    var meanSeg = probs.length ? probs.reduce(function (a, b) { return a + b; }, 0) / probs.length : p;
    var unstable = probs.length >= 2 && Math.abs(p - meanSeg) > 0.3;

    var note = '';
    if (flat) note = 'القراءة ثابتة عالية على كل الأجزاء (مش متقطعة) — الطرقعة الحقيقية عادةً متقطعة، فده ممكن يكون ضجيج موتور مستمر';
    else if (probs.length >= 2 && (Math.max.apply(null, probs) - Math.min.apply(null, probs)) >= 0.25) note = 'القراءة متقطعة — ده شكل الطرقعة';
    if (unstable) note = 'الرقم على المقطع كله (' + pctStr(p) + ') مختلف عن أجزاء الـ٥ ثواني (' + pctStr(meanSeg) + ' في المتوسط) — يعني القراءة مش مستقرة على التسجيل ده';
    $('segNote').textContent = note;

    var list = $('segList');
    list.innerHTML = '';
    segs.forEach(function (s) {
      var row = document.createElement('div');
      row.className = 'seg';
      var lbl = document.createElement('div');
      lbl.className = 'lbl';
      lbl.textContent = Math.round(s.start) + '–' + Math.round(s.start + s.dur) + 'ث';
      var mini = document.createElement('div');
      mini.className = 'mini';
      var fill = document.createElement('div');
      fill.style.width = Math.round(s.prob * 100) + '%';
      fill.style.background = colorFor(s.prob);
      mini.appendChild(fill);
      var val = document.createElement('div');
      val.className = 'val';
      val.textContent = pctStr(s.prob);
      row.appendChild(lbl); row.appendChild(mini); row.appendChild(val);
      list.appendChild(row);
    });

    $('resultCard').classList.remove('hidden');
    $('saveCard').classList.remove('hidden');
    state.label = null;
    $('saveBtn').disabled = true;
    Array.prototype.forEach.call($('labelBtns').children, function (b) { b.classList.remove('on'); });
    $('savedNote').classList.add('hidden');
    renderPossibilities();
    $('resultCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /* ---------------- OBD ---------------- */
  function readObd() {
    var dtcs = ($('dtcInput').value || '').split(/[,،\s]+/).map(function (s) { return s.trim(); }).filter(Boolean);
    var rpm = parseFloat($('rpmInput').value);
    var cool = parseFloat($('coolInput').value);
    var mis = {};
    Array.prototype.forEach.call($('misGrid').querySelectorAll('input[data-cyl]'), function (inp) {
      var v = parseFloat(inp.value);
      if (isFinite(v) && v > 0) mis[inp.getAttribute('data-cyl')] = v;
    });
    return {
      dtcs: dtcs,
      rpm: isFinite(rpm) ? rpm : null,
      coolantC: isFinite(cool) ? cool : null,
      misfire: mis
    };
  }

  function renderPossibilities() {
    var audio = (typeof state.prob === 'number') ? { prob: state.prob, segments: state.segments, durationS: state.durationS } : null;
    var obd = state.obd;
    var res = NabdRules.evaluate(audio, obd);
    state.lastResult = res;

    var card = $('possCard');
    var list = $('possList');
    list.innerHTML = '';

    if (res.empty) {
      card.classList.remove('hidden');
      var e = document.createElement('div');
      e.className = 'empty';
      e.textContent = 'مفيش إشارات كفاية. سجّل صوت الموتور أو اكتب كود عطل من قارئ OBD — وأنا مش هخترع احتمال من غير إشارة.';
      list.appendChild(e);
      return;
    }

    // ملخص إشارة OBD اللي القواعد بتبني عليه
    if (res.hasObd) {
      var obdLine = document.createElement('div');
      obdLine.className = 'obd-sum';
      var bits = [];
      if (obd.dtcs && obd.dtcs.length) bits.push('أكواد: ' + obd.dtcs.join(' '));
      if (obd.rpm != null) bits.push('RPM: ' + obd.rpm);
      var misKeys = Object.keys(obd.misfire || {});
      if (misKeys.length) bits.push('misfire: ' + misKeys.map(function (k) { return 'سلندر ' + k + ' = ' + obd.misfire[k]; }).join(' · '));
      if (obd.coolantC != null) bits.push('حرارة: ' + obd.coolantC + '°م');
      obdLine.textContent = 'إشارة OBD — ' + bits.join(' · ');
      list.appendChild(obdLine);
    }

    res.candidates.forEach(function (c) {
      var wrap = document.createElement('div');
      wrap.className = 'poss';

      var top = document.createElement('div');
      top.className = 'poss-top';
      var t = document.createElement('div');
      t.className = 'poss-title';
      t.textContent = c.title + (c.detail ? ' (' + c.detail + ')' : '');
      var sc = document.createElement('div');
      sc.className = 'poss-score' + (c.confidence === 'عالي' ? ' high' : (c.confidence === 'منخفض' ? ' low' : ''));
      sc.textContent = 'درجة ' + c.pct + ' · ثقة ' + c.confidence;
      top.appendChild(t); top.appendChild(sc);

      var bar = document.createElement('div');
      bar.className = 'poss-bar';
      var f = document.createElement('div');
      f.style.width = c.pct + '%';
      f.style.background = c.confidence === 'عالي' ? '#ef4444' : (c.confidence === 'منخفض' ? '#4a9eff' : '#ffb020');
      bar.appendChild(f);

      var why = document.createElement('ul');
      why.className = 'poss-why';
      c.reasons.forEach(function (r) {
        var li = document.createElement('li');
        li.textContent = r.text;
        why.appendChild(li);
      });

      wrap.appendChild(top); wrap.appendChild(bar); wrap.appendChild(why);
      list.appendChild(wrap);
    });

    card.classList.remove('hidden');
  }

  /* ---------------- التصنيف والحفظ ---------------- */
  function pickLabel(lbl) {
    state.label = lbl;
    Array.prototype.forEach.call($('labelBtns').children, function (b) {
      b.classList.toggle('on', b.getAttribute('data-label') === lbl);
    });
    $('saveBtn').disabled = !lbl;
  }

  function saveClip() {
    if (!state.samples || !state.label || typeof state.prob !== 'number') return;
    $('saveBtn').disabled = true;
    var id = 'clip-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
    var wav = NabdWav.encode16k(state.samples, SR);
    var item = {
      id: id,
      ts: Date.now(),
      label: state.label,
      note: ($('noteInput').value || '').trim(),
      prob: state.prob,
      segments: state.segments.map(function (s) { return { start: s.start, dur: s.dur, prob: +s.prob.toFixed(4) }; }),
      durationS: state.durationS,
      obd: state.obd,
      possibilities: (state.lastResult ? state.lastResult.candidates.map(function (c) { return { id: c.id, title: c.title, pct: c.pct, confidence: c.confidence }; }) : []),
      model: 'knock_resnet18_int8',
      sampleRate: SR,
      wav: wav
    };
    NabdDB.put(item).then(function () {
      toast('اتحفظ على الموبايل ✓');
      $('savedNote').classList.remove('hidden');
      $('savedNote').textContent = 'اتحفظ بتصنيف «' + state.label + '».';
      $('noteInput').value = '';
      state.samples = null; state.prob = null; state.segments = [];
      $('resultCard').classList.add('hidden');
      $('possCard').classList.add('hidden');
      $('saveCard').classList.add('hidden');
      $('recState').textContent = 'جاهز';
      $('recTime').textContent = '00:00';
      $('hint').textContent = 'افتح الكبوت أو قرّب الموبايل من الموتور، واقف ثابت ١٠ ثواني على الأقل.';
      renderLibrary();
    }).catch(function (e) {
      $('saveBtn').disabled = false;
      toast('الحفظ فشل: ' + (e && e.message ? e.message : e), 4000);
    });
  }

  /* ---------------- المكتبة والتصدير ---------------- */
  function renderLibrary() {
    NabdDB.all().then(function (items) {
      $('libCount').textContent = items.length ? items.length + ' تسجيل' : 'مفيش تسجيلات';
      var list = $('libList');
      list.innerHTML = '';
      items.forEach(function (it) {
        var d = document.createElement('div');
        d.className = 'item';

        var top = document.createElement('div');
        top.className = 'item-top';
        var chip = document.createElement('span');
        chip.className = 'chip ' + it.label.replace(/\s/g, '');
        chip.textContent = it.label;
        var when = document.createElement('span');
        when.className = 'small muted';
        when.textContent = fmtDate(it.ts);
        top.appendChild(chip); top.appendChild(when);

        var meta = document.createElement('div');
        meta.className = 'item-meta';
        meta.textContent = 'الموديل: ' + Math.round(it.prob * 100) + '% · ' + it.durationS.toFixed(1) + ' ث' +
          (it.obd && it.obd.dtcs && it.obd.dtcs.length ? ' · ' + it.obd.dtcs.join(' ') : '');

        d.appendChild(top);
        d.appendChild(meta);

        if (it.note) {
          var note = document.createElement('div');
          note.className = 'item-note';
          note.textContent = it.note;
          d.appendChild(note);
        }

        var acts = document.createElement('div');
        acts.className = 'item-actions';
        var play = document.createElement('button');
        play.textContent = 'سماع';
        play.onclick = function () {
          var url = URL.createObjectURL(it.wav);
          var a = new Audio(url);
          a.play();
          a.onended = function () { URL.revokeObjectURL(url); };
        };
        var dl = document.createElement('button');
        dl.textContent = 'تنزيل WAV';
        dl.onclick = function () { downloadBlob(it.wav, it.id + '.wav'); };
        var rm = document.createElement('button');
        rm.textContent = 'حذف';
        rm.onclick = function () {
          if (!confirm('تحذف التسجيل ده من الموبايل؟')) return;
          NabdDB.del(it.id).then(renderLibrary);
        };
        acts.appendChild(play); acts.appendChild(dl); acts.appendChild(rm);
        d.appendChild(acts);

        list.appendChild(d);
      });
    }).catch(function (e) {
      $('libCount').textContent = 'مش قادر أقرا التخزين';
      console.error(e);
    });
  }

  function downloadBlob(blob, name) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }

  function blobToB64(blob) {
    return new Promise(function (res, rej) {
      var r = new FileReader();
      r.onload = function () { res(String(r.result).split(',')[1] || ''); };
      r.onerror = function () { rej(r.error); };
      r.readAsDataURL(blob);
    });
  }

  function exportJson() {
    NabdDB.all().then(function (items) {
      if (!items.length) { toast('مفيش تسجيلات للتصدير'); return; }
      toast('بنجهّز الملف…');
      var out = [];
      return items.reduce(function (chain, it) {
        return chain.then(function () {
          return blobToB64(it.wav).then(function (b64) {
            out.push({
              id: it.id, ts: new Date(it.ts).toISOString(), label: it.label, note: it.note,
              knock_prob: +it.prob.toFixed(4), segments: it.segments, duration_s: it.durationS,
              obd: it.obd, possibilities: it.possibilities, model: it.model,
              sample_rate: it.sampleRate, audio_wav_b64: b64
            });
          });
        });
      }, Promise.resolve()).then(function () {
        var doc = {
          app: 'نبض العربية', version: 1, exported_at: new Date().toISOString(),
          model: 'knock_resnet18_int8 (cxlrd/engine-knock-resnet18, MIT) — third-party baseline',
          note: 'التصنيف من المستخدم (label) هو الحقيقة الأصلية. knock_prob إشارة الموديل بس.',
          count: out.length, clips: out
        };
        downloadBlob(new Blob([JSON.stringify(doc, null, 1)], { type: 'application/json' }), 'nabd-clips-' + Date.now() + '.json');
        toast('اتصدّر ' + out.length + ' تسجيل');
      });
    }).catch(function (e) { toast('التصدير فشل: ' + (e && e.message ? e.message : e), 4000); });
  }

  function exportCsv() {
    NabdDB.all().then(function (items) {
      if (!items.length) { toast('مفيش تسجيلات للتصدير'); return; }
      var head = ['id', 'ts_iso', 'label', 'note', 'knock_prob', 'seg_probs', 'duration_s', 'dtcs', 'rpm', 'coolant_c', 'misfire', 'model'];
      var rows = items.map(function (it) {
        var q = function (v) { v = (v == null ? '' : String(v)); return '"' + v.replace(/"/g, '""') + '"'; };
        return [
          q(it.id), q(new Date(it.ts).toISOString()), q(it.label), q(it.note),
          it.prob.toFixed(4), q(it.segments.map(function (s) { return s.prob.toFixed(3); }).join(' ')),
          it.durationS.toFixed(2), q((it.obd && it.obd.dtcs || []).join(' ')),
          q(it.obd && it.obd.rpm != null ? it.obd.rpm : ''), q(it.obd && it.obd.coolantC != null ? it.obd.coolantC : ''),
          q(JSON.stringify(it.obd && it.obd.misfire || {})), q(it.model)
        ].join(',');
      });
      var csv = '\ufeff' + head.join(',') + '\n' + rows.join('\n');
      downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), 'nabd-labels-' + Date.now() + '.csv');
      toast('اتصدّر ' + items.length + ' صف');
    }).catch(function (e) { toast('التصدير فشل: ' + (e && e.message ? e.message : e), 4000); });
  }

  /* ---------------- ربط ---------------- */
  function init() {
    $('recBtn').addEventListener('click', startRec);
    $('retakeBtn').addEventListener('click', function () {
      $('resultCard').classList.add('hidden');
      $('saveCard').classList.add('hidden');
      $('recState').textContent = 'جاهز';
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    $('labelBtns').addEventListener('click', function (e) {
      var b = e.target.closest('.lab');
      if (b) pickLabel(b.getAttribute('data-label'));
    });
    $('saveBtn').addEventListener('click', saveClip);
    $('obdApply').addEventListener('click', function () {
      state.obd = readObd();
      if (!state.samples) {
        // مفيش تسجيل — بس إشارة OBD
        renderPossibilities();
        $('possCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
      } else {
        renderPossibilities();
      }
      toast('تم تحديث الاحتمالات');
    });
    $('expJson').addEventListener('click', exportJson);
    $('expCsv').addEventListener('click', exportCsv);
    renderLibrary();
    // تحميل الموديل في الخلفية بعد ما الصفحة تفتح، عشان أول تسجيل يبقى سريع
    setTimeout(function () { loadModel().catch(function () { }); }, 800);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  // للتجربة من صفحة الفحص
  window.NabdApp = { infer: infer, loadModel: loadModel, analyze: analyze, resample: resample };
})();
