FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app

RUN groupadd --system --gid 10001 mailox \
    && useradd --system --uid 10001 --gid mailox --home-dir /app --shell /usr/sbin/nologin mailox

COPY pyproject.toml README.md main.py mongo_indexes.py ./
COPY migrations/ ./migrations/

RUN pip install --no-cache-dir . \
    && chown -R mailox:mailox /app

USER 10001:10001

ENTRYPOINT ["python", "/app/main.py"]
CMD ["migrate"]
