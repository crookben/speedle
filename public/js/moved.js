// speedle moved from speedle.crookbenj.workers.dev to speedle.bencrook.com.
// Browsers keep saved progress per address, so on the old address this carries the
// browser's speedle progress across in the URL fragment (which is never sent to a
// server) and moves on. app.js checks every field before using it.
// A plain script loaded at the top of each page so nothing renders first.
(function () {
  if (!location.hostname.endsWith(".workers.dev")) return;
  var dest = new URL("https://speedle.bencrook.com" + location.pathname + location.search);
  try {
    var carry = {}, n = 0;
    for (var i = 0; i < localStorage.length; i++) {
      var k = localStorage.key(i);
      if (k.indexOf("speedle:") !== 0) continue;
      var v = localStorage.getItem(k);
      if (k.indexOf("speedle:v1:") === 0) {
        var s = JSON.parse(v);
        if (s && s.result) delete s.result.stats; // refetched on the new address
        v = JSON.stringify(s);
      }
      carry[k] = v; n++;
    }
    if (n) dest.hash = "carry=" + encodeURIComponent(JSON.stringify(carry));
  } catch (e) {}
  location.replace(dest.href);
})();
