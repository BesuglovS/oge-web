/* ==========================================================================
   Nayanova Academy — Auth Widget
   Кнопка входа через auth-web (SSO) и имя ученика с кнопкой выхода.
   Проверяет общую куку auth_session через /api/check.php и рисует виджет
   в .nav-links (или в начале .container, если .nav-links на странице нет).
   Никаких inline-обработчиков — только ссылки, CSP без 'unsafe-inline'.
   ========================================================================== */
(function (global) {
  'use strict';

  var AUTH_BASE = 'https://auth.nayanovaacademy.ru';
  var widget = null;

  function currentUrl() {
    var loc = global.location;
    return loc.origin + loc.pathname + loc.search;
  }

  function clear(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  function makeLink(className, href, text) {
    var a = document.createElement('a');
    a.className = className;
    a.href = href;
    a.textContent = text;
    return a;
  }

  function renderLoggedOut() {
    if (!widget) return;
    clear(widget);
    widget.appendChild(makeLink(
      'auth-widget-login',
      AUTH_BASE + '/index.php?page=login&redirect=' + encodeURIComponent(currentUrl()),
      'Войти'
    ));
  }

  function renderUser(user) {
    if (!widget) return;
    clear(widget);

    var name = user && (user.display_name || user.login)
      ? String(user.display_name || user.login)
      : 'Ученик';
    var span = document.createElement('span');
    span.className = 'auth-widget-user';
    span.textContent = '👤 ' + name;
    if (user && user.login) {
      span.title = 'Логин: ' + user.login;
    }
    widget.appendChild(span);

    widget.appendChild(makeLink(
      'auth-widget-logout',
      AUTH_BASE + '/api/logout.php?redirect=' + encodeURIComponent(currentUrl()),
      'Выйти'
    ));
  }

  function mount() {
    if (widget) return widget;
    widget = document.createElement('div');
    widget.className = 'auth-widget';
    widget.id = 'authWidget';
    widget.setAttribute('aria-live', 'polite');

    var nav = document.querySelector('.container .nav-links') || document.querySelector('.nav-links');
    if (nav) {
      nav.appendChild(widget);
      return widget;
    }

    widget.className += ' auth-widget-block';
    var container = document.querySelector('.container');
    if (container) {
      container.insertBefore(widget, container.firstChild);
    } else if (document.body) {
      document.body.insertBefore(widget, document.body.firstChild);
    }
    return widget;
  }

  function load() {
    mount();
    // Сразу показываем «Войти»: для гостя это финальное состояние, для
    // вошедшего виджет заменится именем после ответа check.php. Так снимок
    // страницы не зависит от скорости auth-web.
    renderLoggedOut();

    if (typeof global.fetch !== 'function') {
      renderLoggedOut();
      return;
    }

    global.fetch(AUTH_BASE + '/api/check.php', {
      credentials: 'include',
      cache: 'no-store'
    }).then(function (r) {
      if (!r.ok) return null;
      return r.json();
    }).then(function (data) {
      if (data && data.authenticated && data.user) {
        renderUser(data.user);
      } else {
        renderLoggedOut();
      }
    }).catch(function () {
      // auth-web недоступен — не ломаем страницу, показываем вход.
      renderLoggedOut();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', load);
  } else {
    load();
  }
})(window);
