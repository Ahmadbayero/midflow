from fastapi import FastAPI, Request
from fastapi.openapi.utils import get_openapi
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from slowapi import _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded
from slowapi.middleware import SlowAPIMiddleware

from app.config import STATIC_DIR, API_ALLOWED_ORIGINS
from app.limiter import limiter
from app.routers import core, ai, vision, auth, workflows, admin, marketplace
from app.routers import image_gen, video_gen, audio_gen
from app.routers import uploads, assets
from app.routers import static_cleanup
from app.routers.templates import router as templates_router

app = FastAPI(title="MidFlow API", version="0.2.0")

# Setup Rate Limiting
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)
app.add_middleware(SlowAPIMiddleware)

# CORS for local dev; tighten in production
app.add_middleware(
    CORSMiddleware,
    allow_origins=API_ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Serve static files (shared volume)
app.mount("/static", StaticFiles(directory=STATIC_DIR, check_dir=False), name="static")

# Routers
app.include_router(core.router)
app.include_router(auth.router)
app.include_router(ai.router)
app.include_router(vision.router)
app.include_router(image_gen.router)
app.include_router(video_gen.router)
app.include_router(audio_gen.router)
app.include_router(uploads.router)
app.include_router(assets.router)

app.include_router(workflows.router)
app.include_router(templates_router)
app.include_router(marketplace.router)
app.include_router(admin.router)
app.include_router(static_cleanup.router)


if __name__ == "__main__":
    import os
    import uvicorn

    uvicorn.run("server:app", host="0.0.0.0", port=int(os.getenv("PORT", "8000")))

# Customize OpenAPI to add BearerAuth so Swagger UI has an "Authorize" button
def custom_openapi():
    if app.openapi_schema:
        return app.openapi_schema
    openapi_schema = get_openapi(
        title=app.title,
        version=app.version,
        description="MidFlow API",
        routes=app.routes,
    )
    components = openapi_schema.setdefault("components", {})
    security_schemes = components.setdefault("securitySchemes", {})
    security_schemes["BearerAuth"] = {
        "type": "http",
        "scheme": "bearer",
        "bearerFormat": "JWT",
    }
    # Apply globally so the UI sends the header to all endpoints after authorization
    openapi_schema["security"] = [{"BearerAuth": []}]
    app.openapi_schema = openapi_schema
    return app.openapi_schema

app.openapi = custom_openapi

