// Keys for the other DCs, signed in as the account that just logged in. Files
// (voice messages among them) live on the DC they were uploaded to, and each
// DC needs its own key, which the watch can't make (RSA and 2048-bit
// Diffie-Hellman). GramJS makes them for its own file downloads: getSender(dc)
// (_borrowExportedSender in older builds) creates the key on that DC and
// copies the login to it (auth.exportAuthorization, auth.importAuthorization).
// The page reads each key and closes that connection. No GramJS import here,
// so the tests can run this in Node with a stand-in client.

const withTimeout = (promise, ms) => Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(null), ms))]);

// A 64-bit value (GramJS keeps salts as big-integer values) as 8 bytes,
// little-endian, as the watch reads them.
export function longBytes(v) {
  let x = BigInt.asUintN(64, BigInt(v.toString()));
  const out = new Uint8Array(8);
  for (let i = 0; i < 8; i++) {
    out[i] = Number(x & 0xffn);
    x >>= 8n;
  }
  return out;
}

// A DC that can't be reached in time is left out: the watch can still link,
// without that DC's files. One DC at a time, because GramJS shares one
// initConnection object between the imports.
export async function otherDcKeys(client, mainDc, test, ui, waitMs = 25000) {
  const dcs = (test ? [1, 2, 3] : [1, 2, 3, 4, 5]).filter((d) => d !== mainDc);
  const borrow = typeof client.getSender === "function" ? (dc) => client.getSender(dc) : (dc) => client._borrowExportedSender(dc);
  const out = [];
  for (let i = 0; i < dcs.length; i++) {
    ui.progress(`Preparing keys for voice messages (${i + 1} of ${dcs.length})…`);
    try {
      const sender = await withTimeout(borrow(dcs[i]), waitMs);
      const key = sender && sender.authKey && sender.authKey.getKey();
      const st = sender && sender._state;
      if (key && key.length === 256 && st && st.salt !== undefined) {
        out.push({ dc: dcs[i], authKey: new Uint8Array(key), salt: longBytes(st.salt) });
      }
      if (sender) await sender.disconnect();
    } catch {
      // left out
    }
  }
  return out;
}
