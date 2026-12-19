# Lightning Labs draft (not sent)

Ask the lnget docs to mention the free Agent Payment Assurance lab and the 21-sat live test at `https://agent-payment-assurance.apps.grok.bot`. lnmock1 test invoices spend no real sats. The public source repository is `AgentCollective404/agent-payment-assurance`. Operators should pass `--max-cost`. The CLI in this repo does not invoke lnget and does not spend.

```bash
lnget --max-cost 21 https://agent-payment-assurance.apps.grok.bot/v1/live-test
```
