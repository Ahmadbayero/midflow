from fastapi import FastAPI
from fastapi.openapi.utils import get_openapi
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from app.config import STATIC_DIR
from app.routers import core, ai, vision, auth, workflows, admin
from app.routers import image_gen
from app.routers import uploads

app = FastAPI(title="mediaFlow API", version="0.2.0")

# CORS for local dev; tighten in production
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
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
app.include_router(uploads.router)
app.include_router(workflows.router)
app.include_router(admin.router)


if __name__ == "__main__":
    import os
    import uvicorn

    uvicorn.run("server:app", host="0.0.0.0", port=int(os.getenv("PORT", "8000")), reload=True)

# Customize OpenAPI to add BearerAuth so Swagger UI has an "Authorize" button
def custom_openapi():
    if app.openapi_schema:
        return app.openapi_schema
    openapi_schema = get_openapi(
        title=app.title,
        version=app.version,
        description="mediaFlow API",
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
