# The hub's image: the official LiteLLM proxy image, pinned by digest, plus our config.
# Bump the base on purpose only (docs/operations.md, "Upgrading LiteLLM"): never a moving tag.
# v1.114.2, checked 2026-12-20. Its PyPI package had a bad release in March 2026; the Docker image did not.
FROM ghcr.io/berriai/litellm@sha256:bbd6a42197374609fba9da8ca2e4a48d96cae2c60662d94ecd4627fe3481bec3

COPY config/config.yaml /app/config.yaml

# Serves on port 4000: Render (render.yaml sets PORT=4000) and Cloud Run (set in its deploy) send traffic there.
# One worker keeps memory inside Render's free 512 MB (CI checks it). Admin UI off; apps only use the API.
ENV DISABLE_ADMIN_UI=True
EXPOSE 4000
CMD ["--config", "/app/config.yaml", "--port", "4000", "--num_workers", "1"]
