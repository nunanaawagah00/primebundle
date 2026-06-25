/* ============================================================
   PRIMEBUNDLE — theme.js
   Handles light/dark mode toggle and persistence
   ============================================================ */

(function () {
  const STORAGE_KEY = 'pb-theme';

  function getPreferred() {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) return saved;
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem(STORAGE_KEY, theme);

    // Update emoji-based icons (legacy)
    document.querySelectorAll('.theme-icon').forEach(function (icon) {
      if (icon.tagName !== 'IMG') {
        icon.textContent = theme === 'dark' ? '☀️' : '🌙';
      }
    });

    // Update SVG-based icons
    document.querySelectorAll('.theme-icon-dark').forEach(function (img) {
      img.style.display = theme === 'dark' ? 'none' : 'block';
    });
    document.querySelectorAll('.theme-icon-light').forEach(function (img) {
      img.style.display = theme === 'dark' ? 'block' : 'none';
    });
  }

  // Apply on load immediately (before paint to avoid flash)
  applyTheme(getPreferred());

  // Wire up all toggle buttons after DOM ready
  document.addEventListener('DOMContentLoaded', function () {
    document.querySelectorAll('[data-theme-toggle]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        const current = document.documentElement.getAttribute('data-theme');
        applyTheme(current === 'dark' ? 'light' : 'dark');
      });
    });
  });
})();
