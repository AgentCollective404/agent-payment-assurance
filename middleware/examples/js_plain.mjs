import { verifyResult } from "../js/src/index.js";

function quoteTool() {
  return { status: 200, body: { symbol: "BTC", price: "100000" } };
}

const verdict = verifyResult(quoteTool(), {
  requiredFields: ["symbol", "price"],
  schema: { type: "object", required: ["price"], properties: { price: { type: "string" } } },
});
console.log(verdict);
