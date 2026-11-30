// The link page: signs in to Telegram, seals the session for the watch that
// opened the page, and hands it back through Garmin Connect's sign-in flow
// (the watch called makeOAuthRequest; Garmin Connect catches the redirect to
// done.html and passes the r parameter to the watch).
import { sealForWatch, sealMedia } from "./handoff.js";
import * as gram from "./telegram.js";
import qrcode from "qrcode-generator";

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const config = window.PIGEON_CONFIG || {};
// The page test swaps in a fake Telegram here.
const telegram = window.PIGEON_TEST_TELEGRAM || gram;

function show(step) {
  for (const el of document.querySelectorAll("[data-step]")) el.hidden = el.dataset.step !== step;
}

function status(text, isError = false) {
  const el = $("status");
  el.textContent = text;
  el.classList.toggle("error", isError);
}

// Shows a step with one field and resolves with its value. An error from the
// last attempt stays visible until the user tries again.
function ask(step, inputId, buttonId) {
  show(step);
  if (!$("status").classList.contains("error")) status("");
  const input = $(inputId);
  const button = $(buttonId);
  input.value = "";
  button.disabled = false;
  setTimeout(() => input.focus(), 50);
  return new Promise((resolve) => {
    const go = () => {
      const value = input.value.trim();
      if (!value) {
        input.focus();
        return;
      }
      button.disabled = true;
      button.removeEventListener("click", go);
      input.removeEventListener("keydown", onKey);
      status("One moment…");
      resolve(value);
    };
    const onKey = (e) => {
      if (e.key === "Enter") go();
    };
    button.addEventListener("click", go);
    input.addEventListener("keydown", onKey);
  });
}

// The phone step: resolves with the number, or { qr: true } for QR sign-in.
function askPhone() {
  return new Promise((resolve) => {
    ask("phone", "phone", "phone-go").then(resolve);
    $("qr-go").onclick = () => {
      status("");
      resolve({ qr: true });
    };
  });
}

const WHERE = {
  app: "Telegram sent the code to your Telegram app: look for a message from “Telegram” with a blue tick in your chat list.",
  sms: "Telegram sent the code by SMS.",
  call: "Telegram will phone you and read out the code.",
  fragment: "Telegram sent the code through Fragment, to the anonymous number on this account.",
  "setup-email": "Telegram wants a login email on this account first. Add one in the official Telegram app (Settings › Privacy and Security › Login Email), then start again.",
  other: "Telegram sent a login code.",
};
const NEXT = { sms: "Send it by SMS instead", call: "Call me with the code instead", fragment: "Send it through Fragment instead" };
let resendTimer = 0;

// The code step: resolves with { code } or { resend: true }.
function askCode(info) {
  clearInterval(resendTimer);
  $("code-where").textContent = info.via === "email"
    ? `Telegram sent the code to your email${info.email ? ` (${info.email})` : ""}.`
    : WHERE[info.via] || WHERE.other;
  const resend = $("resend");
  const note = $("resend-note");
  resend.hidden = !info.next;
  note.hidden = false;
  if (info.next) {
    const label = NEXT[info.next] || "Send the code another way";
    let left = Math.ceil(info.wait);
    const tick = () => {
      resend.disabled = left > 0;
      resend.textContent = left > 0 ? `${label} (in ${left} s)` : label;
      if (left-- <= 0) clearInterval(resendTimer);
    };
    tick();
    if (left >= 0) resendTimer = setInterval(tick, 1000);
    note.textContent = "Code not arriving? Telegram sometimes holds codes back for new apps. You can also sign in with a QR code.";
  } else {
    note.textContent = "Code not arriving? Telegram sometimes holds codes back for new apps. Try signing in with a QR code instead.";
  }
  return new Promise((resolve) => {
    ask("code", "code", "code-go").then((code) => {
      clearInterval(resendTimer);
      resolve({ code });
    });
    resend.onclick = () => {
      clearInterval(resendTimer);
      resend.disabled = true;
      status("Asking Telegram to send it again…");
      resolve({ resend: true });
    };
  });
}

function showQr(url) {
  const qr = qrcode(0, "M");
  qr.addData(url);
  qr.make();
  $("qr").src = qr.createDataURL(8, 4);
  $("qr-link").href = url;
  show("qr");
  if (!$("status").classList.contains("error")) status("Waiting for you to scan…");
}

export function friendly(err) {
  const m = gram.errorText(err);
  const secs = (err && err.seconds) || Number((m.match(/FLOOD_WAIT_(\d+)/) || [])[1]) || 0;
  if (/PHONE_NUMBER_INVALID/.test(m)) return "That phone number doesn’t look right. Use the international format, like +48 600 000 000.";
  if (/PHONE_CODE_INVALID|PHONE_CODE_EMPTY/.test(m)) return "That code is wrong. Use the latest code Telegram sent.";
  if (/PHONE_CODE_EXPIRED/.test(m)) return "That code has expired. Start again to get a new one.";
  if (/PASSWORD_HASH_INVALID/.test(m)) return "Wrong password. Try again.";
  if (/FLOOD/.test(m) || secs) return "Telegram asks you to wait before trying again" + (secs ? ` (about ${Math.ceil(secs / 60)} min)` : "") + ".";
  if (/SEND_CODE_UNAVAILABLE/.test(m)) return "Telegram has no other way to send the code right now. Try a QR code instead.";
  if (/AUTH_TOKEN_EXPIRED|AUTH_TOKEN_INVALID/.test(m)) return "The QR code expired. Scan the new one.";
  if (/PHONE_NUMBER_UNOCCUPIED|PHONE_NUMBER_BANNED/.test(m)) return "Telegram won’t sign in this number here.";
  if (/API_ID_INVALID|API_ID_PUBLISHED_FLOOD/.test(m)) return "Telegram doesn’t accept the api_id in config.js.";
  if (/AUTH_USER_CANCEL/.test(m)) return "Sign-in stopped.";
  if (/websocket|connect|network|fetch/i.test(m)) return "Couldn’t reach Telegram from this page. Check the connection and try again.";
  return "Something went wrong: " + m;
}

async function main() {
  for (const id of ["again", "restart", "qr-back"]) $(id).addEventListener("click", () => location.reload());
  const watchKey = params.get("pk");
  if (!watchKey) return show("nokey");
  if (!Number(config.apiId) || !config.apiHash) return show("noconfig");
  const test = params.get("test") === "1";
  $("testbadge").hidden = !test;
  show("connecting");
  let session;
  try {
    session = await telegram.login({
      apiId: Number(config.apiId),
      apiHash: String(config.apiHash),
      test,
      // Watches from version 2 on take keys for the other DCs too.
      media: Number(params.get("v")) >= 2,
      ui: {
        askPhone,
        askCode,
        showQr,
        askPassword: (hint) => {
          $("password-hint").textContent = hint ? `Hint: ${hint}` : "";
          return ask("password", "password", "password-go");
        },
        error: (err) => status(friendly(err), true),
        progress: (text) => status(text),
      },
    });
  } catch (err) {
    show("failed");
    $("fail-msg").textContent = friendly(err);
    return;
  }
  show("sealing");
  status("");
  try {
    const { code } = await sealForWatch(watchKey, session);
    const done = new URL("done.html", location.href);
    done.searchParams.set("r", code);
    if (session.extra && session.extra.length > 0) {
      done.searchParams.set("m", (await sealMedia(watchKey, session.extra, test)).code);
    }
    location.replace(done.href);
  } catch (err) {
    show("failed");
    $("fail-msg").textContent = "Couldn’t encrypt the login for your watch: " + gram.errorText(err);
  }
}

main();
