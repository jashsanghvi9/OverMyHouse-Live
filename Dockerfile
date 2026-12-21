FROM python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016
RUN useradd --create-home --uid 1000 app && mkdir -p /data && chown app:app /data
WORKDIR /app
COPY server.py airspace.py airport_wait.py weather_alerts.py mcp_server.py mcp_sky.py mcp_snapshot.py routes.py http_pool.py dfw_flow.py owners.py satellites.py nearby_airports.json world_airports.json .
COPY static ./static
USER app
EXPOSE 8080
ENV PYTHONUNBUFFERED=1 DATA_DIR=/data PORT=8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/healthz', timeout=4)"
CMD ["python", "server.py"]
