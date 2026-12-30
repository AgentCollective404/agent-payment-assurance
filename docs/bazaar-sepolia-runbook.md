# Base Sepolia Bazaar discovery runbook

This runbook is for a separate test deployment. It does not use the production URL `https://agent-payment-assurance.apps.grok.bot`.

The deployment stays locked to `eip155:84532`, refuses mainnet, and is labelled as a test. One qualifying payment is enough. Do not send repeat payments to raise ranking.

## Before any payment

1. The owner creates a CDP API key and enters `CDP_API_KEY_ID` and `CDP_API_KEY_SECRET` himself in Apps > App Secrets. Do not paste those values into chat.
2. Set `X402_PAY_TO` and `X402_APPROVED_PAY_TO` to the same fixed public address. Do not set `CDP_WALLET_SECRET`.
3. Publish only after the owner agrees to a second public test app and its hostname.
4. Call the free validator, which needs no key:

```bash
curl -sS -X POST https://api.cdp.coinbase.com/platform/v2/x402/validate \
  -H "Content-Type: application/json" \
  -d '{"resource":"https://TEST_HOST/v1/verify","method":"POST"}'
```

A passing result has `valid: true` and `simulation.outcome: "accepted"`. An unpaid `POST /v1/verify` with an empty body, and with `{"url":"https://merchant.example/paid"}`, must return HTTP 402 and a `PAYMENT-REQUIRED` header.

## One test payment

1. Use the existing throwaway Base Sepolia buyer `0x103251Ee1D35Af4f19C20815159D8d992113A6B7`.
2. Make one paid `POST /v1/verify` through the CDP Facilitator.
3. Record the `EXTENSION-RESPONSES` bazaar status: `success`, `processing`, or `rejected`.
4. Wait 15 minutes.
5. Look up the listing by URL, by payTo `X402_PAY_TO`, and by search terms such as `Agent Assurance` and `verification`.
6. Recheck after the 6-hour ranking update.
7. Stop. Do not make another payment to change ranking.
