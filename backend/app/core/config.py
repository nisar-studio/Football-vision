import json
from functools import lru_cache
from typing import Annotated, Any

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict


class Settings(BaseSettings):
    """Application settings loaded from environment variables and `.env`."""

    app_name: str = "football-vision-api"
    app_version: str = "0.1.0"
    app_env: str = "development"
    api_v1_prefix: str = "/api/v1"
    database_url: str = "sqlite+aiosqlite:///./football_vision.db"
    cors_origins: Annotated[list[str], NoDecode] = Field(
        default_factory=lambda: ["http://localhost:5173"]
    )
    gemini_api_key: str = ""
    gemini_model: str = "gemini-4-hydrogen"
    ai_rate_limit: str = "15/minute"
    live_data_provider: str = "api_football"
    api_football_key: str = ""
    live_cache_ttl_seconds: int = Field(default=60, ge=5, le=3600)
    redis_url: str = ""

    @field_validator("live_data_provider")
    @classmethod
    def validate_live_provider(cls, value: str) -> str:
        """Accept supported live event feed provider identifiers."""
        cleaned = value.strip().lower()
        if cleaned not in {"api_football", "sportmonks"}:
            raise ValueError("LIVE_DATA_PROVIDER must be 'api_football' or 'sportmonks'")
        return cleaned

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    @staticmethod
    def _normalize_origin(raw: str) -> str:
        cleaned = raw.strip()
        if cleaned and cleaned != "*":
            return cleaned.rstrip("/")
        return cleaned

    @field_validator("cors_origins", mode="before")
    @classmethod
    def parse_cors_origins(cls, value: Any) -> list[str]:
        """Accept either a JSON array or a comma-separated string of origins."""
        if isinstance(value, list):
            return [
                normalized
                for item in value
                if (normalized := cls._normalize_origin(str(item)))
            ]
        if isinstance(value, str):
            stripped = value.strip()
            if not stripped:
                return []
            if stripped.startswith("["):
                parsed = json.loads(stripped)
                if not isinstance(parsed, list):
                    raise ValueError("CORS_ORIGINS JSON value must be a list")
                return [
                    normalized
                    for item in parsed
                    if (normalized := cls._normalize_origin(str(item)))
                ]
            return [
                normalized
                for item in stripped.split(",")
                if (normalized := cls._normalize_origin(item))
            ]
        raise ValueError("Invalid CORS_ORIGINS configuration")


@lru_cache
def get_settings() -> Settings:
    """Return a cached Settings instance."""
    return Settings()


settings = get_settings()
