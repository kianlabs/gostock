(function () {
  try {
    var saved = localStorage.getItem("gostock:theme:v1");
    var light = saved === "light";
    document.documentElement.classList.toggle("dark", !light);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", light ? "#F7F6F3" : "#101010");
  } catch (_) {}
})();
