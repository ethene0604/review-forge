"""Score imported observations without executing customer code or storing raw responses."""

from math import ceil

from pydantic import BaseModel, ConfigDict, Field, model_validator


class Observation(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    id: str = Field(min_length=1, max_length=64, pattern=r"^[\w.-]+$")
    expected: str = Field(max_length=500)
    actual: str = Field(max_length=500)
    latency_ms: int = Field(ge=0, le=3600000)
    tokens: int = Field(ge=0, le=10000000)


class Replay(BaseModel):
    model_config = ConfigDict(extra="forbid")
    rows: list[Observation] = Field(min_length=1, max_length=100)

    @model_validator(mode="after")
    def unique(self):
        if len({row.id for row in self.rows}) != len(self.rows):
            raise ValueError("样例 ID 重复")
        return self

    def score(self, version):
        failed = sorted(row.id for row in self.rows if row.expected != row.actual)
        times = sorted(row.latency_ms for row in self.rows)
        n = len(times)
        return {
            "version": version,
            "passed": n - len(failed),
            "total": n,
            "failed": failed,
            "p95": times[ceil(n * 0.95) - 1],
            "tokens": sum(row.tokens for row in self.rows),
        }
