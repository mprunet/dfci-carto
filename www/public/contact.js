// Coordonnées assemblées dans le navigateur : absentes du HTML brut que lisent les robots collecteurs.
// <a data-mail="rf.cipefas@tcatnoc">…</a> et <a data-tel="93300391114334+">…</a> : valeurs écrites à l'envers.
// data-keep : le lien est activé mais son texte (ex. « Écrivez-moi ») est conservé.
(function () {
  function rev(s) { return s.split('').reverse().join(''); }
  document.querySelectorAll('[data-mail]').forEach(function (a) {
    var m = rev(a.getAttribute('data-mail'));
    a.href = 'mailto:' + m;
    if (!a.hasAttribute('data-keep')) a.textContent = m;
  });
  document.querySelectorAll('[data-tel]').forEach(function (a) {
    var t = rev(a.getAttribute('data-tel'));
    a.href = 'tel:' + t;
    if (!a.hasAttribute('data-keep')) a.textContent = t.replace(/^\+33(\d)(\d\d)(\d\d)(\d\d)(\d\d)$/, '0$1 $2 $3 $4 $5');
  });
})();
