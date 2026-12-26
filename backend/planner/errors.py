"""Errors a user can act on. The API turns each one into {code, message, field}."""


class PlanError(Exception):
    status = 422

    def __init__(
        self, code: str, message: str, field: str | None = None, retry_after: int | None = None
    ):
        super().__init__(message)
        self.code = code
        self.message = message
        self.field = field
        self.retry_after = retry_after  # seconds until the same request should work


class NoRoadError(PlanError):
    """The routing service answered, and there is no way to drive it."""


class UpstreamError(PlanError):
    """A service we depend on failed, timed out or refused us."""

    status = 502
