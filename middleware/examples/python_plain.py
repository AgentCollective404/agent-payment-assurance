"""Plain Python: wrap a tool result and print the local verdict."""

from agent_assurance import verify_result


def quote_tool() -> dict:
    return {"status": 200, "body": {"symbol": "BTC", "price": "100000"}}


if __name__ == "__main__":
    result = quote_tool()
    verdict = verify_result(
        result,
        required_fields=["symbol", "price"],
        schema={"type": "object", "required": ["price"], "properties": {"price": {"type": "string"}}},
    )
    print(verdict)
