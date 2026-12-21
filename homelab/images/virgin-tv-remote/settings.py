from __future__ import annotations

from enum import StrEnum
from pathlib import Path
from typing import Final

from pydantic import Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

APP_DIR: Final = Path(__file__).parent


class LogLevel(StrEnum):
    DEBUG = "DEBUG"
    INFO = "INFO"
    WARNING = "WARNING"
    ERROR = "ERROR"
    CRITICAL = "CRITICAL"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        extra="ignore",
        populate_by_name=True,
        validate_default=True,
    )

    refresh_token: SecretStr = Field(
        default=SecretStr(""),
        validation_alias="VIRGIN_TV_REFRESH_TOKEN",
    )
    token_file: Path = Field(
        default=Path("/data/refresh-token"),
        validation_alias="VIRGIN_TV_TOKEN_FILE",
    )
    schedule_file: Path = Field(
        default=APP_DIR / "schedule.json",
        validation_alias="VIRGIN_TV_SCHEDULE_FILE",
    )
    schedule_state_file: Path = Field(
        default=Path("/data/schedule-state.json"),
        validation_alias="VIRGIN_TV_SCHEDULE_STATE_FILE",
    )
    log_level: LogLevel = Field(
        default=LogLevel.INFO,
        validation_alias="LOG_LEVEL",
    )

    @field_validator("refresh_token")
    @classmethod
    def strip_refresh_token(cls, value: SecretStr) -> SecretStr:
        return SecretStr(value.get_secret_value().strip())
