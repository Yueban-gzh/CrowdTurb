(() => {
  const params = new URLSearchParams(location.search);
  if (!params.get("run") && !params.get("live")) {
    document.documentElement.classList.add("entry-pending");
  }
})();
