/* ==========================================================================
   Nayanova Academy — Attempts Client
   Канонический источник: shared/js/attempts-client.js
   История попыток решения задач (auth-web /api/attempts.php).
   В отличие от progress-client (последнее состояние модуля), здесь каждая
   проверка ответа — отдельная запись, как посылка в контестах.

   Работает как классический скрипт (глобал window.NayanovaAttempts).
   Отправляет попытки только для авторизованных учеников (кука auth_session).
   Неудачные отправки складываются в outbox и повторяются при возврате сети.
   ========================================================================== */
(function (global) {
  'use strict';

  var DEFAULTS = {
    apiBase: 'https://auth.nayanovaacademy.ru',
    course: 'oge',
    storageKey: 'nayanova-attempts',
    // Сколько миллисекунд верим отрицательному результату check.php.
    negativeAuthTtl: 60000,
    outboxLimit: 500,
    batchLimit: 50
  };

  var config = Object.assign({}, DEFAULTS);
  var authed = null;        // tri-state: null = неизвестно, true/false
  var authedAt = 0;
  var unavailable = false;
  var flushing = false;
  var initialized = false;

  function nowIso() {
    return new Date().toISOString();
  }

  function init(opts) {
    config = Object.assign({}, DEFAULTS, opts || {});
    initialized = true;
  }

  function randomId() {
    try {
      if (global.crypto && typeof global.crypto.randomUUID === 'function') {
        return global.crypto.randomUUID();
      }
      if (global.crypto && typeof global.crypto.getRandomValues === 'function') {
        var bytes = new Uint8Array(16);
        global.crypto.getRandomValues(bytes);
        var hex = '';
        for (var i = 0; i < bytes.length; i++) {
          hex += (bytes[i] + 0x100).toString(16).slice(1);
        }
        return hex;
      }
    } catch (e) { /* fall through */ }
    return 'a' + Date.now().toString(36) + '-' +
      Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  }

  /* ----------------------------- outbox ----------------------------- */

  function outboxKey() {
    return config.storageKey + ':outbox';
  }

  function getOutbox() {
    try {
      var raw = global.localStorage.getItem(outboxKey());
      var list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list : [];
    } catch (e) {
      return [];
    }
  }

  function saveOutbox(list) {
    try {
      global.localStorage.setItem(outboxKey(), JSON.stringify(list));
    } catch (e) {
      // Переполнение localStorage — оставляем самые свежие попытки.
      try {
        global.localStorage.setItem(
          outboxKey(),
          JSON.stringify(list.slice(-Math.floor(config.outboxLimit / 2)))
        );
      } catch (e2) {}
    }
  }

  function enqueue(payload) {
    var list = getOutbox();
    list.push({ payload: payload, queued_at: nowIso() });
    if (list.length > config.outboxLimit) {
      list = list.slice(-config.outboxLimit);
    }
    saveOutbox(list);
  }

  /* ------------------------------ auth ------------------------------ */

  function resetAuth() {
    authed = null;
    authedAt = 0;
    unavailable = false;
    if (global.NayanovaProgress && typeof global.NayanovaProgress.resetAuth === 'function') {
      global.NayanovaProgress.resetAuth();
    }
  }

  function getAuthState() {
    return { authed: authed, unavailable: unavailable };
  }

  function checkAuth(force) {
    if (!force && global.NayanovaProgress &&
        typeof global.NayanovaProgress.checkAuth === 'function') {
      return global.NayanovaProgress.checkAuth(false).then(function (ok) {
        var state = global.NayanovaProgress.getAuthState
          ? global.NayanovaProgress.getAuthState()
          : { unavailable: false };
        authed = ok;
        authedAt = Date.now();
        unavailable = !!state.unavailable;
        return ok;
      });
    }

    if (force) authed = null;
    if (authed === true) return Promise.resolve(true);
    if (authed === false && Date.now() - authedAt < config.negativeAuthTtl) {
      return Promise.resolve(false);
    }
    return global.fetch(config.apiBase + '/api/check.php', { credentials: 'include' })
      .then(function (r) {
        if (!r.ok) throw new Error('check.php HTTP ' + r.status);
        return r.json();
      })
      .then(function (d) {
        unavailable = false;
        authed = !!(d && d.authenticated);
        authedAt = Date.now();
        return authed;
      })
      .catch(function () {
        unavailable = true;
        authed = false;
        authedAt = Date.now();
        return false;
      });
  }

  function isAuthError(err) {
    var msg = (err && err.message) || '';
    return msg.indexOf('HTTP 401') !== -1 || msg.indexOf('HTTP 403') !== -1;
  }

  function httpStatus(err) {
    var msg = (err && err.message) || '';
    var m = msg.match(/HTTP (\d{3})/);
    return m ? parseInt(m[1], 10) : 0;
  }

  function api(path, options) {
    var opts = Object.assign({
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' }
    }, options || {});
    return global.fetch(config.apiBase + path, opts).then(function (r) {
      if (r.status === 401 || r.status === 403) {
        authed = false;
        authedAt = Date.now();
        unavailable = false;
        throw new Error('HTTP ' + r.status);
      }
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }

  /* --------------------------- public API --------------------------- */

  function buildPayload(task, opts) {
    opts = opts || {};
    var maxScore = typeof opts.maxScore === 'number' ? opts.maxScore : 1;
    if (maxScore < 1) maxScore = 1;
    var score = typeof opts.score === 'number' ? opts.score : (opts.correct ? maxScore : 0);
    if (score < 0) score = 0;
    if (score > maxScore) score = maxScore;

    var status = opts.status;
    if (status !== 'accepted' && status !== 'wrong_answer' && status !== 'partial') {
      status = opts.correct
        ? 'accepted'
        : (score > 0 && maxScore > 1 ? 'partial' : 'wrong_answer');
    }
    if (status === 'accepted') {
      score = maxScore;
    } else if (status === 'wrong_answer') {
      if (score >= maxScore) status = 'accepted';
      else if (score > 0) status = 'partial';
    } else if (status === 'partial' && score === 0) {
      status = 'wrong_answer';
    }

    return {
      course: opts.course || config.course,
      task: task,
      status: status,
      score: score,
      max_score: maxScore,
      answer: opts.answer === undefined || opts.answer === null ? '' : String(opts.answer),
      details: opts.details || null,
      client_attempt_id: opts.clientAttemptId || randomId()
    };
  }

  function send(attempts) {
    return api('/api/attempts.php', {
      method: 'POST',
      body: JSON.stringify({
        course: config.course,
        attempts: attempts
      })
    });
  }

  /**
   * Записать одну попытку.
   * @param {string} task — код задания (oge1 … oge16)
   * @param {Object} opts — {correct, score, maxScore, status, answer, details}
   * @returns {Promise<Object|null>}
   */
  function record(task, opts) {
    if (!initialized) init();
    if (!task) return Promise.resolve(null);
    var payload = buildPayload(task, opts);

    return checkAuth().then(function (ok) {
      if (!ok) return null;
      return send([payload]).catch(function (err) {
        // 400 — некорректная запись, повторять её бессмысленно.
        if (!isAuthError(err) && httpStatus(err) !== 400) {
          enqueue(payload);
        }
        return null;
      });
    }).catch(function () {
      return null;
    });
  }

  /**
   * Удобная обёртка для заданий с бинарным результатом (0/1).
   */
  function recordAnswer(task, correct, answer, expected) {
    return record(task, {
      correct: !!correct,
      score: correct ? 1 : 0,
      maxScore: 1,
      answer: answer === undefined || answer === null ? '' : String(answer),
      details: expected === undefined || expected === null ? null : { expected: String(expected) }
    });
  }

  /**
   * Получить историю попыток текущего ученика.
   * @param {Object} opts — {task, course, status, limit, beforeId}
   */
  function list(opts) {
    opts = opts || {};
    if (!initialized) init();
    var params = [];
    var course = opts.course || config.course;
    if (course) params.push('course=' + encodeURIComponent(course));
    if (opts.task) params.push('task=' + encodeURIComponent(opts.task));
    if (opts.status) params.push('status=' + encodeURIComponent(opts.status));
    if (opts.limit) params.push('limit=' + encodeURIComponent(opts.limit));
    if (opts.beforeId) params.push('before_id=' + encodeURIComponent(opts.beforeId));
    var path = '/api/attempts.php' + (params.length ? '?' + params.join('&') : '');
    return checkAuth().then(function (ok) {
      if (!ok) return { attempts: [], total: 0 };
      return api(path).catch(function () {
        return { attempts: [], total: 0 };
      });
    });
  }

  /**
   * Повторить отправку накопленных попыток.
   */
  function flushOutbox() {
    if (flushing) return Promise.resolve(0);
    var queue = getOutbox();
    if (!queue.length) return Promise.resolve(0);
    flushing = true;

    return checkAuth().then(function (ok) {
      if (!ok) return 0;

      var byCourse = {};
      queue.forEach(function (item) {
        var p = item.payload || {};
        var c = p.course || config.course;
        if (!byCourse[c]) byCourse[c] = [];
        byCourse[c].push(p);
      });

      var sent = 0;
      var chain = Promise.resolve();
      Object.keys(byCourse).forEach(function (course) {
        var items = byCourse[course];
        for (var i = 0; i < items.length; i += config.batchLimit) {
          (function (chunk) {
            chain = chain.then(function () {
              return send(chunk).then(function () {
                sent += chunk.length;
                var done = {};
                chunk.forEach(function (p) { done[p.client_attempt_id] = true; });
                saveOutbox(getOutbox().filter(function (item) {
                  return !(item.payload &&
                    (item.payload.course || config.course) === course &&
                    done[item.payload.client_attempt_id]);
                }));
              }).catch(function (err) {
                if (isAuthError(err)) {
                  throw err;
                }
                // 400 — битая запись: убираем, чтобы не блокировать очередь.
                if (httpStatus(err) === 400) {
                  var bad = {};
                  chunk.forEach(function (p) { bad[p.client_attempt_id] = true; });
                  saveOutbox(getOutbox().filter(function (item) {
                    return !(item.payload && bad[item.payload.client_attempt_id]);
                  }));
                }
              });
            });
          })(items.slice(i, i + config.batchLimit));
        }
      });

      return chain.then(function () { return sent; });
    }).then(function (sent) {
      flushing = false;
      return sent;
    }).catch(function () {
      flushing = false;
      return 0;
    });
  }

  function wireNetworkListeners() {
    if (typeof global.addEventListener !== 'function') return;
    try {
      global.addEventListener('online', function () { flushOutbox(); });
      if (typeof global.document !== 'undefined') {
        global.document.addEventListener('visibilitychange', function () {
          if (global.document.visibilityState === 'visible') flushOutbox();
        });
      }
      global.setTimeout(function () { flushOutbox(); }, 5000);
    } catch (e) { /* старые окружения */ }
  }

  var apiObj = {
    init: init,
    record: record,
    recordAnswer: recordAnswer,
    list: list,
    flushOutbox: flushOutbox,
    checkAuth: checkAuth,
    getAuthState: getAuthState,
    resetAuth: resetAuth
  };

  global.NayanovaAttempts = apiObj;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = apiObj;
  }

  init();
  wireNetworkListeners();
})(typeof window !== 'undefined' ? window : this);
