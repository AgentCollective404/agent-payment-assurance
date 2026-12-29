"""OpenAI Agents SDK: verify a function-tool result before the agent continues."""

from agent_assurance import verify_result

try:
    from agents import function_tool
except ImportError:  # pragma: no cover
    def function_tool(fn):
        return fn


@function_tool
def merchant_price(url: str) -> dict:
    return {"status": 200, "body": {"url": url, "price": "4.20"}}


if __name__ == "__main__":
    raw = merchant_price("https://merchant.example/price")
    print(verify_result(raw, required_fields=["price"]))
