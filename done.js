// Garmin Connect normally catches the redirect to this page and closes it.
// If it doesn't (or the page was opened in a normal browser), offer the
// codes: the link code, and the media code with the other DCs' keys.
const params = new URLSearchParams(location.search);
const code = params.get("r") || "";
const media = params.get("m") || "";
if (!code) document.getElementById("manual").hidden = true;
if (media) document.getElementById("media").hidden = false;

function offer(box, button, note, value) {
  const el = document.getElementById(box);
  el.value = value;
  document.getElementById(button).addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      el.focus();
      el.select();
      document.execCommand("copy");
    }
    document.getElementById(note).hidden = false;
  });
}
offer("code", "copy", "copied", code);
offer("mcode", "mcopy", "mcopied", media);
