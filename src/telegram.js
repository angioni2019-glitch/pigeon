// The page's Telegram side. GramJS creates the auth key in the browser (the
// RSA and 2048-bit Diffie-Hellman steps the watch cannot do) and signs in,
// either by phone number and code or by a QR code scanned with Telegram on
// another device, plus the two-step password if the account has one. The key
// is then handed to the watch. The page keeps nothing, and it does not log
// out: the key now belongs to the watch.
//
// Files (voice messages among them) live on the DC they were uploaded to, and
// each DC needs its own key, so the page also makes one for every other DC and
// copies the login to it (auth.exportAuthorization, auth.importAuthorization),
// one DC after another.
import { TelegramClient, Api } from "telegram";
import { StringSession } from "telegram/sessions";
import { readBufferFromBigInt } from "telegram/Helpers";
import { otherDcKeys } from "./dckeys.js";

// Errors after which asking again cannot help.
const STOP = /API_ID_INVALID|API_ID_PUBLISHED_FLOOD|PHONE_NUMBER_BANNED|FLOOD|AUTH_RESTART|PHONE_CODE_EXPIRED|PHONE_NUMBER_UNOCCUPIED|AUTH_USER_CANCEL/;

export function errorText(err) {
  return String((err && (err.errorMessage || err.message)) || err);
}

const KIND = {
  SentCodeTypeApp: "app",
  SentCodeTypeSms: "sms", SentCodeTypeSmsWord: "sms", SentCodeTypeSmsPhrase: "sms", SentCodeTypeFirebaseSms: "sms",
  SentCodeTypeCall: "call", SentCodeTypeFlashCall: "call", SentCodeTypeMissedCall: "call",
  SentCodeTypeEmailCode: "email", SentCodeTypeSetUpEmailRequired: "setup-email",
  SentCodeTypeFragmentSms: "fragment",
  CodeTypeSms: "sms", CodeTypeCall: "call", CodeTypeFlashCall: "call", CodeTypeMissedCall: "call", CodeTypeFragmentSms: "fragment",
};

const kindName = (t) => String((t && t.className) || "").replace(/^auth\./, "");

// What the page tells the person about a sent code.
export function describeSent(sent) {
  const type = sent.type || {};
  return {
    via: KIND[kindName(type)] || "other",
    email: type.emailPattern || "",
    url: type.url || "",
    next: sent.nextType ? KIND[kindName(sent.nextType)] || "other" : null,
    wait: Number(sent.timeout) || 0,
  };
}

async function sendCode(client, apiId, apiHash, phoneNumber) {
  for (let i = 0; ; i++) {
    try {
      return await client.invoke(new Api.auth.SendCode({ phoneNumber, apiId, apiHash, settings: new Api.CodeSettings({}) }));
    } catch (err) {
      if (errorText(err) === "AUTH_RESTART" && i < 2) continue;
      throw err;
    }
  }
}

function checkSent(sent) {
  if (sent instanceof Api.auth.SentCodeSuccess) return sent.authorization.user;
  return null;
}

async function withPassword(client, apiId, apiHash, ui) {
  return client.signInWithPassword({ apiId, apiHash }, {
    password: (hint) => ui.askPassword(hint),
    onError: async (err) => {
      ui.error(err);
      return STOP.test(errorText(err));
    },
  });
}

async function phoneLogin(client, apiId, apiHash, phoneNumber, ui) {
  let sent = await sendCode(client, apiId, apiHash, phoneNumber);
  const early = checkSent(sent);
  if (early) return early;
  for (;;) {
    const answer = await ui.askCode(describeSent(sent));
    if (answer.resend) {
      try {
        const again = await client.invoke(new Api.auth.ResendCode({ phoneNumber, phoneCodeHash: sent.phoneCodeHash }));
        const done = checkSent(again);
        if (done) return done;
        sent = again;
      } catch (err) {
        ui.error(err);
        if (STOP.test(errorText(err))) throw err;
      }
      continue;
    }
    try {
      const result = await client.invoke(new Api.auth.SignIn({ phoneNumber, phoneCodeHash: sent.phoneCodeHash, phoneCode: answer.code }));
      if (result instanceof Api.auth.AuthorizationSignUpRequired) throw Object.assign(new Error("PHONE_NUMBER_UNOCCUPIED"), { errorMessage: "PHONE_NUMBER_UNOCCUPIED" });
      return result.user;
    } catch (err) {
      if (errorText(err) === "SESSION_PASSWORD_NEEDED") return withPassword(client, apiId, apiHash, ui);
      if (STOP.test(errorText(err))) throw err;
      ui.error(err);
    }
  }
}

function base64url(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function qrLogin(client, apiId, apiHash, ui) {
  try {
    return await client.signInUserWithQrCode({ apiId, apiHash }, {
      qrCode: async ({ token }) => ui.showQr("tg://login?token=" + base64url(token)),
      password: (hint) => ui.askPassword(hint),
      onError: async (err) => {
        ui.error(err);
        return STOP.test(errorText(err));
      },
    });
  } catch (err) {
    if (errorText(err) === "SESSION_PASSWORD_NEEDED") return withPassword(client, apiId, apiHash, ui);
    throw err;
  }
}

export async function login({ apiId, apiHash, test, media, ui }) {
  const client = new TelegramClient(new StringSession(""), apiId, apiHash, {
    connectionRetries: 3,
    useWSS: true,
    testServers: !!test,
    deviceModel: "Pigeon (link page)",
    systemVersion: "Web",
    appVersion: "0.2",
  });
  client.setLogLevel("error");
  try {
    ui.progress("Connecting to Telegram…");
    await client.connect();
    for (;;) {
      const choice = await ui.askPhone();
      try {
        if (choice && choice.qr) await qrLogin(client, apiId, apiHash, ui);
        else await phoneLogin(client, apiId, apiHash, String(choice), ui);
        break;
      } catch (err) {
        if (/FLOOD|API_ID|BANNED|AUTH_USER_CANCEL/.test(errorText(err))) throw err;
        ui.error(err);
      }
    }
    ui.progress("Signed in. Preparing the key for your watch…");
    const me = await client.getMe();
    const extra = media ? await otherDcKeys(client, client.session.dcId, !!test, ui) : [];
    const state = client._sender._state;
    return {
      dc: client.session.dcId,
      test: !!test,
      apiId,
      authKey: new Uint8Array(client.session.authKey.getKey()),
      salt: new Uint8Array(readBufferFromBigInt(state.salt, 8, true, true)),
      timeOffset: state.timeOffset | 0,
      userId: BigInt(me.id.toString()),
      name: me.firstName || me.username || "",
      extra,
    };
  } finally {
    try {
      await client.disconnect();
    } catch {
      // already closed
    }
  }
}
