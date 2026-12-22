"""Errors a user can act on. The API turns each one into {code, message, field}."""


class PlanError(Exception):
    status = 422
    retry_after: int | None = None  # seconds until the same request should work

    def __init__(self, code: str, message: str, field: str | None = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.field = field


class NoRoadError(PlanError):
    """The routing service answered, and there is no way to drive it."""


class UpstreamError(PlanError):
    """A service we depend on failed, timed out or refused us."""

    status = 502

    def __init__(self, code: str, message: str, retry_after: int | None = None):
        super().__init__(code, message)
        self.retry_after = retry_after
