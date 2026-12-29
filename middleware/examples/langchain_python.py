"""LangChain: run a local Agent Assurance check after a tool returns."""

from agent_assurance import verify_result

try:
    from langchain_core.tools import tool
except ImportError:  # pragma: no cover - example still runs without LangChain
    def tool(fn):
        return fn


@tool
def merchant_price(url: str) -> dict:
    """Fetch a merchant price payload."""
    return {"status": 200, "body": {"url": url, "price": "4.20", "currency": "USD"}}


if __name__ == "__main__":
    raw = merchant_price.invoke({"url": "https://merchant.example/price"}) if hasattr(merchant_price, "invoke") else merchant_price("https://merchant.example/price")
    print(verify_result(raw, required_fields=["price", "currency"]))
