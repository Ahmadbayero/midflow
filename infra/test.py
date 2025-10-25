
from pydantic_ai import Agent
from pydantic_ai.models.openai import OpenAIModel
from pydantic_ai.providers.openai import OpenAIProvider
from httpx import HTTPClient
import os

from dotenv import load_dotenv
load_dotenv()

model = OpenAIModel(
    'qwen/qwen3-235b-a22b-thinking-2507',
    provider=OpenAIProvider(
        http_client=HTTPClient(
            base_url="https://openrouter.ai/api/v1",
            api_key=os.getenv("OPENROUTER_API_KEY"),
        )
    ),
)
agent = Agent(model)
result = agent.run("What is the meaning of life?")
print(result)
