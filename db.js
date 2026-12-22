/* db.js — تخزين محلي على الجهاز (IndexedDB). مفيش سيرفر ومفيش حساب. */
(function (root) {
  'use strict';
  var DB = 'nabd_ar', STORE = 'clips', VERSION = 1, _db = null;

  function open() {
    if (_db) return Promise.resolve(_db);
    return new Promise(function (res, rej) {
      var req = indexedDB.open(DB, VERSION);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          var st = db.createObjectStore(STORE, { keyPath: 'id' });
          st.createIndex('ts', 'ts');
        }
      };
      req.onsuccess = function () { _db = req.result; res(_db); };
      req.onerror = function () { rej(req.error); };
    });
  }

  function tx(mode) { return open().then(function (db) { return db.transaction(STORE, mode).objectStore(STORE); }); }

  function put(item) {
    return tx('readwrite').then(function (st) {
      return new Promise(function (res, rej) {
        var r = st.put(item); r.onsuccess = function () { res(item); }; r.onerror = function () { rej(r.error); };
      });
    });
  }

  function all() {
    return tx('readonly').then(function (st) {
      return new Promise(function (res, rej) {
        var r = st.getAll(); r.onsuccess = function () { res((r.result || []).sort(function (a, b) { return b.ts - a.ts; })); };
        r.onerror = function () { rej(r.error); };
      });
    });
  }

  function del(id) {
    return tx('readwrite').then(function (st) {
      return new Promise(function (res, rej) {
        var r = st.delete(id); r.onsuccess = function () { res(true); }; r.onerror = function () { rej(r.error); };
      });
    });
  }

  function clear() {
    return tx('readwrite').then(function (st) {
      return new Promise(function (res, rej) {
        var r = st.clear(); r.onsuccess = function () { res(true); }; r.onerror = function () { rej(r.error); };
      });
    });
  }

  var api = { put: put, all: all, del: del, clear: clear };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.NabdDB = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
