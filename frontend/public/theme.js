// Sets the theme before the first paint so the page never flashes. It is a file of its own
// because the content security policy allows no inline scripts.
try {
  var saved = localStorage.getItem("theme");
} catch (e) {}
document.documentElement.dataset.theme =
  saved || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
