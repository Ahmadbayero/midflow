import pytest
from httpx import AsyncClient, ASGITransport
from server import app

@pytest.mark.asyncio
async def test_rate_limit():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # Hit an endpoint without @limiter.limit but with global middleware
        for i in range(105):
            resp = await client.get("/v1/workflows")
            if resp.status_code == 429:
                print(f"Rate limited at request {i+1}")
                return
        assert False, "Not rate limited!"
