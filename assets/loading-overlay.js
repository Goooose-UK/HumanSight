(function () {
  'use strict';

  const overlay = document.getElementById('loading-overlay');
  if (!overlay) return;

  window.setTimeout(function () {
    overlay.remove();
  }, 8200);
}());
