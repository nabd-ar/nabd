/* rules.js — طبقة الاحتمالات: قواعد شفافة على الإشارات، مش موديل متدرّب.
 *
 * كل قاعدة بتدي وزن وسبب. مفيش إشارة = مفيش قايمة (بنطلع فاضية بدل ما نخترع احتمال).
 * الأوزان دي تقديرات مكتوبة بإيدنا، مش معايَرة على داتا. عشان كده المخرَج «ترجيح احتمالات» مش تشخيص.
 */
(function (root) {
  'use strict';

  var TITLES = {
    audio_roughness: 'خشونة صوت / طرقعة محتملة (الموديل مش بيحدد الجزء)',
    misfire: 'misfire في سلندر — بوجيه / كويل / بخاخ',
    vacuum_leak: 'فرغة هواء (فرغة موتور) — خرطوم أو جوان مشروخ',
    fuel_rich: 'بخاخات بتنقط أو حساس هواء (خلطة غنية)',
    cat: 'الكاتوت / الحفاضة (كفاءة الكاتاليزر)',
    cooling: 'طلمبة مياه / ترموستات / دايرة التبريد',
    knock_sensor: 'حساس طرقعة أو بنزين أوكتان منخفض',
    timing: 'توقيت الموتور / VVT',
    oil: 'ضغط زيت / زيت مش مظبوط',
    unknown_dtc: 'كود عطل مش في قايمتنا'
  };

  // أكواد OBD-II -> احتمال
  var DTC_MAP = [
    { re: /^P030[1-8]$/, cand: 'misfire', w: 0.78, reason: function (c) { return 'كود ' + c + ' = misfire في سلندر ' + c.slice(4); } },
    { re: /^P0300$/, cand: 'misfire', w: 0.72, reason: function (c) { return 'كود ' + c + ' = misfire عشوائي (أكتر من سلندر)'; } },
    { re: /^P03[1-9]\d$/, cand: 'misfire', w: 0.65, reason: function (c) { return 'كود ' + c + ' = misfire'; } },
    { re: /^P01[73]$|^P0174$|^P0171$/, cand: 'vacuum_leak', w: 0.7, reason: function (c) { return 'كود ' + c + ' = خلطة فقيرة (هوا زيادة)'; } },
    { re: /^P017[25]$/, cand: 'fuel_rich', w: 0.62, reason: function (c) { return 'كود ' + c + ' = خلطة غنية (بنزين زيادة)'; } },
    { re: /^P0420$|^P0430$|^P0421$/, cand: 'cat', w: 0.74, reason: function (c) { return 'كود ' + c + ' = كفاءة الكاتاليزر أقل من الحد'; } },
    { re: /^P011[5-9]$|^P012[5-9]$|^P0217$|^P0218$|^P0219$/, cand: 'cooling', w: 0.72, reason: function (c) { return 'كود ' + c + ' = دايرة التبريد / الحرارة'; } },
    { re: /^P032[5-8]$|^P033[0-2]$/, cand: 'knock_sensor', w: 0.58, reason: function (c) { return 'كود ' + c + ' = حساس طرقعة'; } },
    { re: /^P001[0-9]$|^P034[0-5]$|^P036[5-9]$/, cand: 'timing', w: 0.58, reason: function (c) { return 'كود ' + c + ' = توقيت / VVT'; } },
    { re: /^P052[0-4]$|^P06[0-9]\d$/, cand: 'oil', w: 0.6, reason: function (c) { return 'كود ' + c + ' = ضغط الزيت'; } }
  ];

  function normDtc(s) { return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }

  /* audio: {prob, segments:[{start,dur,prob}], durationS}  |  obd: {dtcs, rpm, misfire:{cyl:count}, coolantC} */
  function evaluate(audio, obd) {
    var out = {};   // cand -> {score, reasons:[]}
    function add(cand, w, reason, extra) {
      if (!out[cand]) out[cand] = { id: cand, title: TITLES[cand] || cand, score: 0, reasons: [], detail: extra || null };
      out[cand].score += w;
      out[cand].reasons.push({ text: reason, weight: w });
    }

    var hasAudio = audio && typeof audio.prob === 'number';
    var hasObd = obd && ((obd.dtcs && obd.dtcs.length) || (obd.misfire && Object.keys(obd.misfire).length) ||
      (typeof obd.coolantC === 'number' && !isNaN(obd.coolantC)));

    /* ---- إشارة الصوت ---- */
    if (hasAudio) {
      var segs = audio.segments || [];
      var probs = segs.map(function (s) { return s.prob; });
      var flat = probs.length >= 2 && (Math.max.apply(null, probs) - Math.min.apply(null, probs)) <= 0.12 &&
        Math.min.apply(null, probs) >= 0.75;
      if (audio.prob >= 0.5) {
        if (flat) {
          add('audio_roughness', 0.16,
            'الموديل قرا خشونة (احتمال ' + pct(audio.prob) + ')، لكن الرقم ثابت عالي على كل الأجزاء — مش متقطعة. لو الطرقعة اللي انت سامعها بتيجي وتِروح، ده غالبًا ضجيج موتور مستمر؛ ولو مستمرة على طول، الصوت لوحده مش كفاية نفصلها');
        } else {
          var w = 0.3;
          var reason = 'الموديل قرا خشونة صوت: احتمال ' + pct(audio.prob);
          if (probs.length >= 3 && (Math.max.apply(null, probs) - Math.min.apply(null, probs)) >= 0.25) {
            w += 0.12;
            reason += '، والقراءة متقطعة بين الأجزاء (من ' + pct(Math.min.apply(null, probs)) + ' لـ' + pct(Math.max.apply(null, probs)) + ') وده شكل الطرقعة الحقيقية';
          }
          add('audio_roughness', w, reason);
        }
      }
    }

    /* ---- إشارة OBD ---- */
    if (obd) {
      (obd.dtcs || []).forEach(function (raw) {
        var c = normDtc(raw);
        if (!c) return;
        var hit = null;
        for (var i = 0; i < DTC_MAP.length; i++) if (DTC_MAP[i].re.test(c)) { hit = DTC_MAP[i]; break; }
        if (hit) add(hit.cand, hit.w, hit.reason(c));
        else add('unknown_dtc', 0.2, 'كود ' + c + ' مش موجود في قايمة القواعد عندنا (مفيش ترجمة ليه في التطبيق)', c);
      });

      var mis = obd.misfire || {};
      Object.keys(mis).forEach(function (cyl) {
        var n = Number(mis[cyl]);
        if (!isFinite(n) || n <= 0) return;
        add('misfire', 0.8, 'عدّاد misfire في السلندر ' + cyl + ' = ' + n + ' (Mode 06) — ده دليل قياس مش تخمين');
      });

      if (typeof obd.coolantC === 'number' && !isNaN(obd.coolantC) && obd.coolantC >= 105) {
        add('cooling', 0.6, 'حرارة المية ' + obd.coolantC + '°م — أعلى من الطبيعي');
      }
    }

    /* ---- دعم متبادل: OBD محدد + صوت خشونة ---- */
    var cands = Object.keys(out).map(function (k) { return out[k]; });
    if (hasAudio && audio.prob >= 0.5) {
      cands.forEach(function (c) {
        if (c.id === 'audio_roughness') return;
        c.score += 0.1;
        c.reasons.push({ text: 'وصوت الموتور فيه خشونة كمان (احتمال ' + pct(audio.prob) + ') — بيدعم الاحتمال ده', weight: 0.1 });
      });
    }

    cands.forEach(function (c) { c.score = Math.min(0.95, c.score); }); // سقف ٠.٩٥: مفيش يقين من إشارات زي دي
    cands.sort(function (a, b) { return b.score - a.score; });
    cands.forEach(function (c) {
      c.confidence = c.score >= 0.6 ? 'عالي' : (c.score >= 0.35 ? 'متوسط' : 'منخفض');
      c.pct = Math.round(c.score * 100);
    });

    return {
      candidates: cands,
      hasAudio: !!hasAudio,
      hasObd: !!hasObd,
      empty: cands.length === 0
    };
  }

  function pct(p) { return Math.round(p * 100) + '%'; }

  var api = { evaluate: evaluate, TITLES: TITLES };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.NabdRules = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
