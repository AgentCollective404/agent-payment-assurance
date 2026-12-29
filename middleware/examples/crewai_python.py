"""CrewAI: check a tool result locally before the crew acts on it."""

from agent_assurance import verify_result

try:
    from crewai.tools import tool
except ImportError:  # pragma: no cover
    def tool(_name):
        def decorate(fn):
            return fn
        return decorate


@tool("merchant_price")
def merchant_price(url: str) -> dict:
    return {"status": 200, "body": {"url": url, "price": "4.20"}}


if __name__ == "__main__":
    raw = merchant_price("https://merchant.example/price")
    print(verify_result(raw, required_fields=["price"]))
