import asyncio
import httpx
from server import app
from httpx import AsyncClient, ASGITransport

async def test_rate_limit():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # Hit an endpoint without @limiter.limit but with global middleware
        for i in range(105):
            resp = await client.get("/v1/workflows")
            if resp.status_code == 429:
                print(f"Rate limited at request {i+1}")
                return
        print("Not rate limited!")

if __name__ == "__main__":
    asyncio.run(test_rate_limit())
