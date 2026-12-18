import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { bech32 } = require("@scure/base") as {
  bech32: { encode: (prefix: string, words: number[], limit?: number) => string };
};

function intToWordsBE(value: number, length: number): number[] {
  const words = new Array<number>(length);
  let remaining = value;
  for (let i = length - 1; i >= 0; i -= 1) {
    words[i] = remaining % 32;
    remaining = Math.floor(remaining / 32);
  }
  return words;
}

/** Minimal BOLT11 the lab decoder accepts. The signature is not checked. */
export function encodeBolt11Fixture(input: {
  timestamp: number;
  expirySeconds?: number;
  amountMsat?: number;
}): string {
  const words = [...intToWordsBE(input.timestamp, 7)];
  if (input.expirySeconds !== undefined) {
    const valueWords = intToWordsBE(input.expirySeconds, 3);
    words.push(6, ...intToWordsBE(valueWords.length, 2), ...valueWords);
  }
  words.push(...new Array<number>(104).fill(0));
  const hrp = input.amountMsat === undefined ? "lnbc" : `lnbc${input.amountMsat / 100}n`;
  return bech32.encode(hrp, words, 2000);
}
