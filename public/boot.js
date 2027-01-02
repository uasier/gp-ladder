(function () {
  var ua = navigator.userAgent || ""
  var mobile = /Android|iPhone|iPad|iPod/i.test(ua) || window.innerWidth <= 720
  if (mobile) document.documentElement.classList.add("is-mobile")
  var saved = null
  try {
    saved = window.localStorage.getItem("gp_theme_pref")
  } catch (e) {}
  try {
    var theme =
      saved === "light" || saved === "dark"
        ? saved
        : window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches
          ? "light"
          : "dark"
    document.documentElement.setAttribute("data-theme", theme)
    var meta = document.querySelector('meta[name="theme-color"]')
    if (meta) meta.setAttribute("content", theme === "light" ? "#f6f6f8" : "#09090b")
  } catch (e) {}
})()
