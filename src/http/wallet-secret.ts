import { BIP39_ENGLISH } from "./bip39-english.js";

const WORDLIST = new Set(BIP39_ENGLISH);
const PHRASE_LENGTHS = [12, 15, 18, 21, 24] as const;
const MAX_DEPTH = 12;
const MAX_JSON_STRING = 20_000;

/** Normalized key names that name a wallet secret, whatever the value is. */
const SECRET_KEY_NAMES = new Set([
  "aezeed",
  "backupphrase",
  "backupseed",
  "bip39",
  "bip39mnemonic",
  "bip39passphrase",
  "bip39seed",
  "bitcoinseed",
  "cipherseed",
  "extendedprivatekey",
  "hdseed",
  "lightningprivatekey",
  "lightningseed",
  "lndseed",
  "masterkey",
  "masterseed",
  "mnemonic",
  "mnemonicphrase",
  "mnemonicphrases",
  "mnemonics",
  "mnemonicwords",
  "nodeprivatekey",
  "nodeseed",
  "nodesecret",
  "nostrwalletconnect",
  "nwcconnectionuri",
  "nwcuri",
  "passphrase",
  "privatekey",
  "privatekeyhex",
  "privatekeys",
  "privkey",
  "privkeyhex",
  "recoveryphrase",
  "recoveryseed",
  "rootkey",
  "rootseed",
  "secretkey",
  "secretkeys",
  "secretseed",
  "seed",
  "seedphrase",
  "seedphrases",
  "seeds",
  "seedwords",
  "tprv",
  "tpub",
  "walletmnemonic",
  "walletmnemonics",
  "walletpassphrase",
  "walletprivatekey",
  "walletsecret",
  "walletseed",
  "walletseeds",
  "walletwif",
  "wif",
  "xprv",
  "xpub",
  "yprv",
  "ypub",
  "zprv",
  "zpub",
]);

const EXTENDED_KEY =
  /(?:^|[^1-9A-HJ-NP-Za-km-z])[xtyz](?:prv|pub)[1-9A-HJ-NP-Za-km-z]{20,}(?=$|[^1-9A-HJ-NP-Za-km-z])/i;
const NWC_URI = /nostr\+walletconnect:\/\//i;
const HEX_KEY = /(?:^|\s)(?:0x)?[0-9a-fA-F]{64}(?=\s|$)/;
const WIF_KEY = /(?:^|\s)[5KL9c][1-9A-HJ-NP-Za-km-z]{50,51}(?=\s|$)/;

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function isWalletSecretKey(key: string): boolean {
  const normalized = normalizeKey(key);
  if (normalized.length === 0 || normalized.length > 80) return false;
  if (SECRET_KEY_NAMES.has(normalized)) return true;
  if (normalized.includes("privatekey") || normalized.includes("passphrase")) return true;
  if (normalized.includes("seedphrase") || normalized.includes("mnemonic")) return true;
  if (normalized.includes("xprv") || normalized.includes("xpub")) return true;
  if (
    normalized.includes("walletseed") ||
    normalized.includes("recoveryseed") ||
    normalized.includes("recoveryphrase")
  ) {
    return true;
  }
  if (normalized.includes("extendedprivate")) return true;
  if (normalized.includes("nostrwalletconnect") || normalized.includes("nwcconnection")) return true;
  return false;
}

function isPaymentInvoice(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.startsWith("lnmock1") || /^ln(?:bc|tb|tbs|bcrt)[0-9a-z]+$/i.test(trimmed);
}

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value.trim());
}

function hasSeedPhrase(value: string): boolean {
  const words = value.toLowerCase().split(/[^a-z]+/).filter((word) => word.length > 0);
  if (words.length < 12) return false;
  for (const size of PHRASE_LENGTHS) {
    if (words.length < size) continue;
    for (let index = 0; index <= words.length - size; index += 1) {
      let matches = true;
      for (let offset = 0; offset < size; offset += 1) {
        if (!WORDLIST.has(words[index + offset] ?? "")) {
          matches = false;
          break;
        }
      }
      if (matches) return true;
    }
  }
  return false;
}

function stringHasWalletSecret(value: string, depth: number, parsesLeft: number): boolean {
  if (hasSeedPhrase(value) || EXTENDED_KEY.test(value) || NWC_URI.test(value)) return true;
  if (!isPaymentInvoice(value) && !isHttpUrl(value) && (HEX_KEY.test(value) || WIF_KEY.test(value))) return true;
  const trimmed = value.trim();
  if (
    parsesLeft > 0 &&
    trimmed.length <= MAX_JSON_STRING &&
    (trimmed.startsWith("{") || trimmed.startsWith("["))
  ) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed !== null && typeof parsed === "object") {
        return containsWalletSecret(parsed, depth + 1, parsesLeft - 1);
      }
    } catch {
      return false;
    }
  }
  return false;
}

/** True when a request body names or carries a wallet seed, mnemonic, or private key. */
export function containsWalletSecret(value: unknown, depth = 0, parsesLeft = 4): boolean {
  if (depth > MAX_DEPTH) return false;
  if (typeof value === "string") return stringHasWalletSecret(value, depth, parsesLeft);
  if (value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    return value.some((item) => containsWalletSecret(item, depth + 1, parsesLeft));
  }
  for (const [key, child] of Object.entries(value)) {
    if (isWalletSecretKey(key)) return true;
    if (containsWalletSecret(child, depth + 1, parsesLeft)) return true;
  }
  return false;
}
