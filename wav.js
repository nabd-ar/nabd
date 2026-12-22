/* wav.js — قارئ/كاتب WAV بسيط (PCM 16-bit mono 16k) */
(function (root) {
  'use strict';

  function decode(arrayBuffer) {
    var dv = new DataView(arrayBuffer);
    if (dv.getUint32(0, false) !== 0x52494646) throw new Error('مش ملف WAV');
    var pos = 12, fmt = null, dataOff = -1, dataLen = 0;
    while (pos + 8 <= dv.byteLength) {
      var id = dv.getUint32(pos, false);
      var sz = dv.getUint32(pos + 4, true);
      if (id === 0x666d7420) {
        fmt = {
          audioFormat: dv.getUint16(pos + 8, true),
          channels: dv.getUint16(pos + 10, true),
          sampleRate: dv.getUint32(pos + 12, true),
          bits: dv.getUint16(pos + 22, true)
        };
      } else if (id === 0x64617461) {
        dataOff = pos + 8; dataLen = sz; break;
      }
      pos += 8 + sz + (sz % 2);
    }
    if (!fmt || dataOff < 0) throw new Error('WAV ناقص');
    var bytesPer = fmt.bits / 8, n = Math.floor(dataLen / (bytesPer * fmt.channels));
    var out = new Float32Array(n);
    for (var i = 0; i < n; i++) {
      var acc = 0;
      for (var c = 0; c < fmt.channels; c++) {
        var o = dataOff + (i * fmt.channels + c) * bytesPer;
        if (fmt.bits === 16) acc += dv.getInt16(o, true) / 32768;
        else if (fmt.bits === 32 && fmt.audioFormat === 3) acc += dv.getFloat32(o, true);
        else if (fmt.bits === 32) acc += dv.getInt32(o, true) / 2147483648;
        else if (fmt.bits === 8) acc += (dv.getUint8(o) - 128) / 128;
        else throw new Error('عمق بتات غير مدعوم: ' + fmt.bits);
      }
      out[i] = acc / fmt.channels;
    }
    return { samples: out, sampleRate: fmt.sampleRate };
  }

  /* Float32 (-1..1) @16k -> WAV blob (PCM 16-bit mono) */
  function encode16k(samples, sampleRate) {
    sampleRate = sampleRate || 16000;
    var n = samples.length, buf = new ArrayBuffer(44 + n * 2), dv = new DataView(buf);
    function str(o, s) { for (var i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); }
    str(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); str(8, 'WAVE');
    str(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, sampleRate, true); dv.setUint32(28, sampleRate * 2, true);
    dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
    str(36, 'data'); dv.setUint32(40, n * 2, true);
    for (var i = 0; i < n; i++) {
      var s = Math.max(-1, Math.min(1, samples[i]));
      dv.setInt16(44 + i * 2, s < 0 ? s * 32768 : s * 32767, true);
    }
    return new Blob([buf], { type: 'audio/wav' });
  }

  var api = { decode: decode, encode16k: encode16k };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.NabdWav = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
