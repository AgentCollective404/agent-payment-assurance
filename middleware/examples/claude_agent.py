"""Claude Agent SDK: verify a tool result locally before acting on it."""

from agent_assurance import verify_result

try:
    from claude_agent_sdk import tool
except ImportError:  # pragma: no cover
    def tool(*_args, **_kwargs):
        def decorate(fn):
            return fn
        return decorate


@tool("merchant_price", "Return a merchant price payload", {"url": str})
async def merchant_price(args):
    return {"status": 200, "body": {"url": args["url"], "price": "4.20"}}


if __name__ == "__main__":
    import asyncio

    raw = asyncio.run(merchant_price({"url": "https://merchant.example/price"}))
    print(verify_result(raw, required_fields=["price"]))
