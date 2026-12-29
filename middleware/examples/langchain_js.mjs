import { verifyResult } from "../js/src/index.js";

async function merchantPrice(url) {
  return { status: 200, body: { url, price: "4.20", currency: "USD" } };
}

const raw = await merchantPrice("https://merchant.example/price");
console.log(verifyResult(raw, { requiredFields: ["price", "currency"] }));
