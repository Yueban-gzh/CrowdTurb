(() => {
  const params = new URLSearchParams(location.search);
  let entered = false;
  try {
    entered = sessionStorage.getItem("crowdturb.entered") === "1";
  } catch {
    entered = params.get("enter") === "1";
  }
  // The landing page is the only front door. A direct /workbench visit starts there.
  if (!entered) {
    location.replace("/");
    return;
  }
  if (!params.get("run") && !params.get("live")) {
    document.documentElement.classList.add("entry-pending");
  }
})();
