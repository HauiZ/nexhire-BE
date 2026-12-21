import asyncio
import logging
import uuid

from app.config import get_settings
from app.db import session_scope
from app.matching.service import MatchingService
from app.models.matching import MatchRequest, MatchResult

logger = logging.getLogger(__name__)


class MatchRequestWorker:
    def __init__(self) -> None:
        self.settings = get_settings()
        self.service = MatchingService()
        self._tasks: list[asyncio.Task] = []

    async def start(self) -> None:
        self._tasks = [asyncio.create_task(self._run()), asyncio.create_task(self._deliver_completions())]

    async def stop(self) -> None:
        for task in self._tasks:
            task.cancel()
        await asyncio.gather(*self._tasks, return_exceptions=True)

    async def _run(self) -> None:
        while True:
            try:
                async with session_scope() as session:
                    requests = await self.service.claim_pending(session, self.settings.worker_batch_size)
                    request_ids = [request.id for request in requests]
                for request_id in request_ids:
                    async with session_scope() as session:
                        request = await session.get(MatchRequest, request_id)
                        if not request:
                            continue
                        result = await self.service.process(session, request)
                        logger.info("processed match request id=%s status=%s", request.id, request.status.value)
            except Exception:
                logger.exception("match request worker tick failed")
            await asyncio.sleep(self.settings.worker_poll_seconds)

    async def _deliver_completions(self) -> None:
        while True:
            try:
                async with session_scope() as session:
                    results = await self.service.find_unpublished_completed_results(
                        session, self.settings.worker_batch_size
                    )
                    result_ids = [result.id for result in results]
                for result_id in result_ids:
                    await self._publish_completed_result(result_id)
            except Exception:
                logger.exception("matching completed event delivery failed, will retry from the database")
            await asyncio.sleep(self.settings.worker_poll_seconds)

    async def _publish_completed_result(self, result_id: uuid.UUID) -> None:
        async with session_scope() as session:
            result = await session.get(MatchResult, result_id)
            if not result or result.matching_completed_published_at:
                return
            await self.service.publish_completed(result)
            await self.service.mark_completed_published(session, result.id)
