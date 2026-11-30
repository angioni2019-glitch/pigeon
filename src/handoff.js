// Seals the Telegram session for one watch. The watch made a P-256 key pair
// and passed its public key in the page address; this page makes a one-time
// key pair, derives a shared secret (ECDH) and encrypts the session with keys
// derived from it, using only primitives the watch has built in (HMAC-SHA256,
// AES-256-CBC). direct/watch/source/Link.mc opens it.
//
// Link code (base64url): 1, 64, page public key (64), IV (16),
//   AES-256-CBC ciphertext, HMAC-SHA256 tag (32)
// Plaintext (little-endian): "PGL1", flags (bit 0: test DCs), DC id, 2 spare,
//   api_id, clock offset, user id (8), server salt (8), auth key (256),
//   name length, name (UTF-8, at most 63 bytes)
//
// The keys for the other DCs (where voice messages and other files live)
// travel as a second code in the same envelope, sealed with its own one-time
// key: "PGM1", flags (bit 0: test DCs), count, 2 spare, then per DC: DC id,
//   3 spare, server salt (8), auth key (256)
// Two codes rather than one longer one: if the second gets lost on the way,
// linking still works, and the watch can do without other DCs' files.

const subtle = globalThis.crypto.subtle;
const utf8 = new TextEncoder();

export function b64urlEncode(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function b64urlDecode(text) {
  const s = text.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(s + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

const cat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};
const rev = (a) => Uint8Array.from(a).reverse();

async function sha256(data) {
  return new Uint8Array(await subtle.digest("SHA-256", data));
}

async function hmac(key, data) {
  const k = await subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await subtle.sign("HMAC", k, data));
}

// Watch public keys are 64 bytes: X then Y. The Connect IQ SDK's own example
// has each half little-endian; big-endian is tried too, in case a device
// differs. Only one reading is a point on the curve, so the import decides.
export async function importWatchKey(pub) {
  if (pub.length !== 64) throw new Error(`the watch key has ${pub.length} bytes, expected 64`);
  const x = pub.subarray(0, 32);
  const y = pub.subarray(32, 64);
  const layouts = [
    { name: "little-endian", toRaw: () => cat([4], rev(x), rev(y)), fromRaw: (r) => cat(rev(r.subarray(1, 33)), rev(r.subarray(33, 65))) },
    { name: "big-endian", toRaw: () => cat([4], x, y), fromRaw: (r) => r.slice(1, 65) },
  ];
  for (const layout of layouts) {
    try {
      const key = await subtle.importKey("raw", layout.toRaw(), { name: "ECDH", namedCurve: "P-256" }, false, []);
      return { key, layout };
    } catch {
      // not a point in this byte order
    }
  }
  throw new Error("the watch key is not a P-256 point");
}

function cutUtf8(text, max) {
  const b = utf8.encode(text);
  if (b.length <= max) return b;
  let n = max;
  while (n > 0 && (b[n] & 0xc0) === 0x80) n--;
  return b.slice(0, n);
}

export function encodeSession(s) {
  if (!(s.authKey instanceof Uint8Array) || s.authKey.length !== 256) throw new Error("the auth key must be 256 bytes");
  if (!(s.salt instanceof Uint8Array) || s.salt.length !== 8) throw new Error("the salt must be 8 bytes");
  const name = cutUtf8(s.name || "", 63);
  const pt = new Uint8Array(289 + name.length);
  const dv = new DataView(pt.buffer);
  pt.set(utf8.encode("PGL1"), 0);
  pt[4] = s.test ? 1 : 0;
  pt[5] = s.dc;
  dv.setInt32(8, s.apiId, true);
  dv.setInt32(12, s.timeOffset | 0, true);
  dv.setBigInt64(16, BigInt(s.userId), true);
  pt.set(s.salt, 24);
  pt.set(s.authKey, 32);
  pt[288] = name.length;
  pt.set(name, 289);
  return pt;
}

export function encodeMedia(extra, test) {
  if (!Array.isArray(extra) || extra.length === 0 || extra.length > 4) throw new Error("expected 1 to 4 extra DCs");
  const pt = new Uint8Array(8 + 268 * extra.length);
  pt.set(utf8.encode("PGM1"), 0);
  pt[4] = test ? 1 : 0;
  pt[5] = extra.length;
  extra.forEach((e, i) => {
    if (!(e.authKey instanceof Uint8Array) || e.authKey.length !== 256) throw new Error("the auth key must be 256 bytes");
    if (!(e.salt instanceof Uint8Array) || e.salt.length !== 8) throw new Error("the salt must be 8 bytes");
    if (!(e.dc >= 1 && e.dc <= 5)) throw new Error("bad DC " + e.dc);
    const o = 8 + 268 * i;
    pt[o] = e.dc;
    pt.set(e.salt, o + 4);
    pt.set(e.authKey, o + 12);
  });
  return pt;
}

export async function sealForWatch(watchKeyText, session) {
  return seal(watchKeyText, encodeSession(session));
}

export async function sealMedia(watchKeyText, extra, test) {
  return seal(watchKeyText, encodeMedia(extra, test));
}

async function seal(watchKeyText, plaintext) {
  const pub = b64urlDecode(watchKeyText);
  const { key: watchKey, layout } = await importWatchKey(pub);
  const eph = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const ephPub = layout.fromRaw(new Uint8Array(await subtle.exportKey("raw", eph.publicKey)));
  const z = new Uint8Array(await subtle.deriveBits({ name: "ECDH", public: watchKey }, eph.privateKey, 256));
  const t = await sha256(cat(pub, ephPub));
  const kEnc = await hmac(z, cat(utf8.encode("pigeon-link/enc"), t));
  const kMac = await hmac(z, cat(utf8.encode("pigeon-link/mac"), t));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const aes = await subtle.importKey("raw", kEnc, { name: "AES-CBC" }, false, ["encrypt"]);
  const ct = new Uint8Array(await subtle.encrypt({ name: "AES-CBC", iv }, aes, plaintext));
  const body = cat([1, 64], ephPub, iv, ct);
  return { code: b64urlEncode(cat(body, await hmac(kMac, body))), layout: layout.name };
}
